import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runTurn } from '../src/engine.js';
import { newSession } from '../src/store.js';
import { mockApi, delta, stream } from './helpers.js';

test('agent completes a real two-request tool loop and totals provider usage', async t => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'ollie-agent-')); t.after(() => rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  let requests = 0;
  const api = await mockApi((_request, response, body) => {
    requests++;
    if (requests === 1) {
      assert.equal(body.tools.length, 10);
      stream(response, [delta({ tool_calls: [{ index: 0, id: 'tool-1', function: { name: 'write_file', arguments: '{"path":"hello.txt",' } }] }),
        delta({ tool_calls: [{ index: 0, function: { arguments: '"content":"hello"}' } }] }, 'tool_calls'),
        { choices: [], usage: { prompt_tokens: 20, completion_tokens: 10 } }]);
    } else {
      assert.equal(body.messages.at(-1).tool_call_id, 'tool-1');
      assert.match(body.messages.at(-1).content, /Saved hello.txt/);
      stream(response, [delta({ content: 'Created the file.' }, 'stop'), { choices: [], usage: { prompt_tokens: 40, completion_tokens: 5 } }]);
    }
  }); t.after(api.close); api.config.mode = 'agent';
  const session = newSession(cwd, 'test-model');
  let approvals = 0;
  const result = await runTurn({ config: api.config, session, prompt: 'Create hello.txt', signal: new AbortController().signal,
    onEntry: () => {}, onLive: () => {}, approve: async proposed => { approvals++; assert.equal(proposed.preview, '+ hello'); assert.equal(proposed.diff, true); return true; } });
  assert.equal(result.status, 'complete'); assert.equal(approvals, 1); assert.equal(await readFile(path.join(cwd, 'hello.txt'), 'utf8'), 'hello');
  const final = session.entries.at(-1)!;
  assert.equal(final.metrics?.input, 60); assert.equal(final.metrics?.output, 15); assert.equal(final.metrics?.estimated, false);
  assert.equal(session.messages.filter(message => message.role === 'tool').length, 1);
});

test('cancel after a text delta retains partial output and leaves valid message history', async t => {
  const controller = new AbortController();
  const api = await mockApi((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write(`data: ${JSON.stringify(delta({ content: 'Keep me' }))}\n\n`);
  }); t.after(api.close);
  const session = newSession(process.cwd(), 'test-model');
  const result = await runTurn({ config: api.config, session, prompt: 'Hi', signal: controller.signal,
    onEntry: () => {}, onLive: live => { if (live?.text) controller.abort(); }, approve: async () => false });
  assert.equal(result.status, 'cancelled');
  assert.equal(session.messages.at(-1)?.content, 'Keep me');
  assert.equal(session.entries.find(entry => entry.kind === 'assistant')?.status, 'cancelled');
});

test('plan mode explicitly enables automatic tool choice and reads the workspace without requesting write approval', async t => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'ollie-plan-')); t.after(() => rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const { writeFile } = await import('node:fs/promises');
  await writeFile(path.join(cwd, 'readme.txt'), 'Workspace content');
  let requests = 0;
  const api = await mockApi((_request, response, body) => {
    requests++;
    assert.equal(body.tool_choice, 'auto');
    assert.equal(body.tools.length, 7);
    assert.equal(body.tools.some((tool: { function: { name: string } }) => tool.function.name === 'run_command'), false);
    assert.match(body.messages[0].content, /Selected model ID: "openai\/gpt-oss-20b"/);
    if (requests === 1) stream(response, [delta({ tool_calls: [{ index: 0, id: 'read1', function: { name: 'read_file', arguments: '{"path":"readme.txt"}' } }] }, 'tool_calls')]);
    else {
      assert.match(body.messages.at(-1).content, /Workspace content/);
      stream(response, [delta({ content: 'I read the workspace file.' }, 'stop')]);
    }
  }); t.after(api.close); api.config.mode = 'plan'; api.config.connection.model = 'openai/gpt-oss-20b';
  const session = newSession(cwd, 'openai/gpt-oss-20b');
  const result = await runTurn({ config: api.config, session, prompt: 'Read readme.txt', signal: new AbortController().signal,
    onEntry: () => {}, onLive: () => {}, approve: async () => { assert.fail('Read-only tools must not request write approval.'); } });
  assert.equal(result.status, 'complete'); assert.equal(requests, 2);
  assert.equal(session.entries.at(-1)?.text, 'I read the workspace file.');
});

test('the exact streamed tool-choice error includes mode-switch and retry instructions', async t => {
  const api = await mockApi((_request, response, body) => {
    assert.equal(body.tool_choice, 'none'); assert.equal(body.tools, undefined);
    assert.match(body.messages[0].content, /no tools or automatic workspace access/);
    stream(response, [{ error: { message: 'Tool choice is none, but model called a tool' } }]);
  }); t.after(api.close); api.config.mode = 'chat';
  const session = newSession(process.cwd(), 'test-model');
  const result = await runTurn({ config: api.config, session, prompt: 'Can you read the workspace?', signal: new AbortController().signal,
    onEntry: () => {}, onLive: () => {}, approve: async () => false });
  assert.equal(result.status, 'error'); assert.match(result.error!, /\/mode plan/); assert.match(result.error!, /\/retry/);
});

test('unexpected tool calls in chat mode stop immediately without executing or inserting dangling tool messages', async t => {
  let requests = 0;
  const api = await mockApi((_request, response) => {
    requests++;
    stream(response, [delta({ tool_calls: [{ index: 0, id: 'unexpected1', function: { name: 'list_files', arguments: '{}' } }] }, 'tool_calls')]);
  }); t.after(api.close); api.config.mode = 'chat';
  const session = newSession(process.cwd(), 'test-model');
  const result = await runTurn({ config: api.config, session, prompt: 'List files', signal: new AbortController().signal,
    onEntry: () => {}, onLive: () => {}, approve: async () => { assert.fail('Chat must not execute tools.'); } });
  assert.equal(result.status, 'error'); assert.equal(requests, 1);
  assert.equal(session.messages.some(message => message.tool_calls || message.role === 'tool'), false);
});
