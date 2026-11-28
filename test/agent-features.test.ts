import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runTurn } from '../src/engine.js';
import { executeTool } from '../src/tools.js';
import { newSession } from '../src/store.js';
import { lineDiff } from '../src/diff.js';
import { isContextError } from '../src/compact.js';
import type { Message } from '../src/types.js';
import { delta, mockApi, stream } from './helpers.js';

const filler = (label: string): Message[] => Array.from({ length: 6 }, (_, index) => ({ role: index % 2 ? 'assistant' as const : 'user' as const, content: `${label} ${index} ${'x'.repeat(6000)}` }));

test('long conversations compact automatically before the next request, keeping the latest prompt', async t => {
  const requests: Message[][] = [];
  const api = await mockApi((_request, response, body) => {
    requests.push(body.messages);
    if (/compress a coding-assistant conversation/.test(body.messages[0].content)) {
      assert.equal(body.tools, undefined);
      stream(response, [delta({ content: '## Goals\n- Build the owl app' }, 'stop')]);
    } else stream(response, [delta({ content: 'Continuing.' }, 'stop')]);
  }); t.after(api.close);
  api.config.contextWindow = 8000; api.config.mode = 'chat';
  const session = newSession(process.cwd(), 'test-model');
  session.messages = filler('old');
  const result = await runTurn({ config: api.config, session, prompt: 'next step please', signal: new AbortController().signal, onEntry: () => {}, onLive: () => {}, approve: async () => false });
  assert.equal(result.status, 'complete');
  assert.equal(requests.length, 2);
  const final = requests[1]!;
  assert.match(final[1]!.content, /^\[Earlier conversation compacted[\s\S]*Build the owl app/);
  assert.equal(final.at(-1)!.content, 'next step please');
  assert.ok(session.entries.some(entry => entry.kind === 'notice' && /Context compacted \(auto\)/.test(entry.text)));
  assert.ok(JSON.stringify(session.messages).length < 20_000);
});

test('a context-length rejection compacts once and retries the same turn', async t => {
  let calls = 0;
  const api = await mockApi((_request, response, body) => {
    calls++;
    if (calls === 1) { response.writeHead(400, { 'content-type': 'application/json' }); response.end('{"error":{"message":"This model\'s maximum context length is 8192 tokens"}}'); return; }
    if (/compress a coding-assistant/.test(body.messages[0].content)) { stream(response, [delta({ content: 'Summary.' }, 'stop')]); return; }
    stream(response, [delta({ content: 'Recovered.' }, 'stop')]);
  }); t.after(api.close);
  api.config.mode = 'chat'; api.config.autoCompact = false;
  const session = newSession(process.cwd(), 'test-model');
  session.messages = [{ role: 'user', content: 'first' }, { role: 'assistant', content: 'reply' }];
  const result = await runTurn({ config: api.config, session, prompt: 'second', signal: new AbortController().signal, onEntry: () => {}, onLive: () => {}, approve: async () => false });
  assert.equal(result.status, 'complete'); assert.equal(calls, 3);
  assert.equal(session.entries.at(-1)?.text, 'Recovered.');
  assert.ok(isContextError('prompt is too long: 200000 tokens > 128000 maximum'));
  assert.ok(!isContextError('rate limited'));
});

test('web search and fetch use the OllieChat site; todo_write updates the session task list', async t => {
  const api = await mockApi((request, response) => {
    response.setHeader('content-type', 'application/json');
    const url = new URL(request.url!, 'http://local');
    if (url.pathname === '/api/search') response.end(JSON.stringify({ results: [{ title: 'Node releases', url: 'https://nodejs.org/releases', snippet: `Query was ${url.searchParams.get('q')}` }] }));
    else if (url.pathname === '/api/fetch') response.end(JSON.stringify({ url: url.searchParams.get('url'), title: 'Example', content: 'Page text', truncated: false }));
    else { response.statusCode = 404; response.end('{}'); }
  }); t.after(api.close);
  const session = newSession(process.cwd(), 'test-model');
  const options = { cwd: process.cwd(), mode: 'plan' as const, signal: new AbortController().signal, approve: async () => false, session };
  assert.match(await executeTool('web_search', '{"query":"node lts"}', options), /1\. Node releases\n {3}https:\/\/nodejs\.org\/releases\n {3}Query was node lts/);
  assert.match(await executeTool('web_fetch', '{"url":"https://example.com"}', options), /# Example\nhttps:\/\/example\.com\n\nPage text/);
  assert.match(await executeTool('web_fetch', '{"url":"file:///etc/passwd"}', options), /Tool error/);
  const todos = '{"todos":[{"content":"Write tests","status":"completed"},{"content":"Ship","status":"in_progress"}]}';
  assert.match(await executeTool('todo_write', todos, options), /1\/2 done[\s\S]*\[x\] Write tests\n\[>\] Ship/);
  assert.deepEqual(session.todos?.map(todo => todo.status), ['completed', 'in_progress']);
});

test('edits to existing files are reviewed as a coloured line diff', async t => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'ollie-diff-')); t.after(() => rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  await writeFile(path.join(cwd, 'app.ts'), 'one\ntwo\nthree\nfour\n');
  let preview = '';
  const result = await executeTool('replace_text', JSON.stringify({ path: 'app.ts', old_text: 'two', new_text: 'TWO\nTWO-B' }),
    { cwd, mode: 'agent', signal: new AbortController().signal, approve: async proposed => { preview = proposed.preview; assert.equal(proposed.diff, true); assert.equal(proposed.summary, 'Edit app.ts'); return true; } });
  assert.match(result, /Saved app\.ts .*3 lines changed/);
  assert.equal(preview, '  one\n- two\n+ TWO\n+ TWO-B\n  three\n  four\n  ');
  assert.equal(await readFile(path.join(cwd, 'app.ts'), 'utf8'), 'one\nTWO\nTWO-B\nthree\nfour\n');
  const long = Array.from({ length: 40 }, (_, index) => `line ${index}`).join('\n');
  const diff = lineDiff(long, long.replace('line 20', 'line twenty'));
  assert.match(diff, /^ {2}…\n {2}line 17\n {2}line 18\n {2}line 19\n- line 20\n\+ line twenty\n {2}line 21/);
});

test('ask_user explains itself in non-interactive runs and validates its questions', async () => {
  const options = { cwd: process.cwd(), mode: 'agent' as const, signal: new AbortController().signal, approve: async () => false };
  assert.match(await executeTool('ask_user', '{"questions":[{"question":"Tabs or spaces?"}]}', options), /cannot be asked in this non-interactive run/);
  assert.match(await executeTool('ask_user', '{"questions":[]}', options), /Tool error/);
  assert.match(await executeTool('ask_user', '{"questions":[{"question":"A?"}]}', { ...options, ask: async () => undefined }), /dismissed/);
  assert.match(await executeTool('ask_user', '{"questions":[{"question":"A?"}]}', { ...options, ask: async () => ['typed answer'] }), /1\. A\?\n {3}→ typed answer/);
});

test('image paths from drag-and-drop resolve with quotes, escapes, and file URLs; non-images are ignored', async t => {
  const { imageFromPath } = await import('../src/clipboard.js');
  const cwd = await mkdtemp(path.join(tmpdir(), 'ollie-img-')); t.after(() => rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
  await writeFile(path.join(cwd, 'my photo.jpg'), jpeg);
  await writeFile(path.join(cwd, 'notes.txt'), 'hi');
  for (const pasted of [`"${path.join(cwd, 'my photo.jpg')}"`, path.join(cwd, 'my\\ photo.jpg'), `file://${path.join(cwd, 'my photo.jpg')}`, 'my photo.jpg']) {
    const image = await imageFromPath(pasted, cwd);
    assert.equal(image?.mime, 'image/jpeg', pasted); assert.deepEqual(image?.data, jpeg);
  }
  assert.equal(await imageFromPath('notes.txt', cwd), undefined);
  assert.equal(await imageFromPath('missing.png', cwd), undefined);
});
