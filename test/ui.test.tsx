import React from 'react';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { render } from 'ink-testing-library';
import { App } from '../src/ui/app.js';
import { defaultConfig, newSession, loadConfig, saveSession, loadSession, listSessions } from '../src/store.js';
import { stripVTControlCharacters } from 'node:util';
import { eventually, mockApi, stream, delta } from './helpers.js';
import { mouse } from '../src/ui/mouse.js';
import stringWidth from 'string-width';
import { loadExtensions } from '../src/extensions.js';

// In a real terminal Ink renders colour, which splits words with escape codes.
const frame = (app: { lastFrame: () => string | undefined }) => stripVTControlCharacters(app.lastFrame() ?? '');

test('welcome, slash completion, and effort picker work through real keyboard events', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'ollie-ui-'));
  const previous = process.env.OLLIECHAT_HOME; process.env.OLLIECHAT_HOME = directory;
  t.after(async () => { if (previous) process.env.OLLIECHAT_HOME = previous; else delete process.env.OLLIECHAT_HOME; await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  const app = render(<App initialConfig={structuredClone(defaultConfig)} initialSession={newSession(process.cwd(), 'preview')} initialDemo />);
  t.after(() => { app.unmount(); app.cleanup(); });
  await eventually(() => Boolean(frame(app).includes('OllieChat AI')));
  assert.match(frame(app), /LOCAL PREVIEW/);
  await new Promise(resolve => setTimeout(resolve, 60));
  app.stdin.write('/ef');
  await eventually(() => Boolean(frame(app).includes('Set reasoning effort')));
  app.stdin.write('\t');
  await eventually(() => Boolean(frame(app).includes('/effort ')));
  app.stdin.write('\r');
  await eventually(() => Boolean(frame(app).includes('Reasoning effort')));
  app.stdin.write('high'); await new Promise(resolve => setTimeout(resolve, 60)); app.stdin.write('\r');
  await eventually(() => Boolean(frame(app).includes('Effort → high')));
  assert.equal((await loadConfig()).effort, 'high');
  app.stdin.write('\x1b[200~line1\nline2\nline3\nline4\nline5\nline6👩‍💻\x1b[201~');
  await eventually(() => Boolean(frame(app).includes('line6👩‍💻')));
  assert.doesNotMatch(frame(app), /line1/);
  app.stdin.write('\x7f');
  await eventually(() => !frame(app).includes('👩‍💻'));
  assert.match(frame(app), /line6/);
  Object.defineProperty(app.stdout, 'columns', { value: 55, configurable: true });
  Object.defineProperty(app.stdout, 'rows', { value: 20, configurable: true });
  app.stdout.emit('resize');
  await eventually(() => Boolean(frame(app).includes('line6')) && frame(app).split('\n').length <= 20);
  assert.match(frame(app), /local-preview/);
});

test('/resume latest restores history, saves the current conversation, and rebuilds prompt history', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'ollie-resume-ui-'));
  const previous = process.env.OLLIECHAT_HOME; process.env.OLLIECHAT_HOME = directory;
  t.after(async () => { if (previous) process.env.OLLIECHAT_HOME = previous; else delete process.env.OLLIECHAT_HOME; await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  const saved = newSession(process.cwd(), 'saved-model');
  saved.title = 'Earlier work';
  saved.messages = [{ role: 'user', content: 'earlier prompt' }, { role: 'assistant', content: 'earlier answer' }];
  saved.entries = [{ id: 'old-user', kind: 'user', text: 'earlier prompt' }, { id: 'old-answer', kind: 'assistant', text: 'earlier answer' }];
  await saveSession(saved);
  const current = newSession(process.cwd(), 'current-model');
  current.messages = [{ role: 'user', content: 'working prompt' }];
  current.entries = [{ id: 'working-user', kind: 'user', text: 'working prompt' }];
  const app = render(<App initialConfig={structuredClone(defaultConfig)} initialSession={current} initialDemo />);
  t.after(() => { app.unmount(); app.cleanup(); });
  await new Promise(resolve => setTimeout(resolve, 60));
  app.stdin.write('/resume latest');
  await eventually(() => Boolean(frame(app).includes('/resume latest')));
  app.stdin.write('\r');
  await eventually(() => Boolean(frame(app).includes(saved.id)));
  assert.match(frame(app), /earlier answer/);
  assert.equal((await loadSession(current.id)).messages[0]?.content, 'working prompt');
  app.stdin.write('\x1b[A');
  await eventually(() => Boolean(frame(app).includes('❯ earlier prompt')));
  app.stdin.write('\x0b');
  await new Promise(resolve => setTimeout(resolve, 40));
  app.stdin.write('/resume missing-id'); await new Promise(resolve => setTimeout(resolve, 40)); app.stdin.write('\r');
  await eventually(() => Boolean(frame(app).includes('No saved conversation found')));
  assert.match(frame(app), /earlier answer/);
  app.stdin.write('/resume ' + saved.id.slice(0, 8)); await new Promise(resolve => setTimeout(resolve, 40)); app.stdin.write('\r');
  await eventually(() => Boolean(frame(app).includes('Already in session')));
});

test('OllieChat models list only chat models, chat needs no key, and /permissions toggles approvals', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'ollie-models-ui-'));
  const previous = process.env.OLLIECHAT_HOME; process.env.OLLIECHAT_HOME = directory;
  t.after(async () => { if (previous) process.env.OLLIECHAT_HOME = previous; else delete process.env.OLLIECHAT_HOME; await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  const api = await mockApi((request, response) => {
    assert.equal(request.headers.authorization, undefined);
    if (request.method === 'GET') { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ data: [{ id: 'test-model', name: 'Test Model', modality: 'chat', tools: true }, { id: 'picture-model', modality: 'image' }] })); }
    else stream(response, [delta({ content: 'Keyless answer.' }, 'stop'), { choices: [], usage: { prompt_tokens: 3, completion_tokens: 2 } }]);
  }); t.after(api.close);
  const app = render(<App initialConfig={structuredClone(defaultConfig)} initialSession={newSession(process.cwd(), 'test-model')} />);
  t.after(() => { app.unmount(); app.cleanup(); });
  await new Promise(resolve => setTimeout(resolve, 60));
  const enter = async (text: string) => { app.stdin.write(text); await new Promise(resolve => setTimeout(resolve, 40)); app.stdin.write('\r'); };
  await enter('/models');
  await eventually(() => Boolean(frame(app).includes('Choose an OllieChat model')));
  assert.match(frame(app), /Test Model/);
  assert.doesNotMatch(frame(app), /picture-model/);
  await new Promise(resolve => setTimeout(resolve, 60));
  app.stdin.write('\r');
  await eventually(() => Boolean(frame(app).includes('Model → test-model')));
  await enter('hello');
  await eventually(() => Boolean(frame(app).includes('Keyless answer.')));
  await eventually(async () => (await listSessions()).length === 1);
  for (let i = 0; i < 40; i++) await enter('/attachments');
  await eventually(() => !frame(app).includes('Keyless answer.'));
  mouse.emit('scroll', -1); mouse.emit('scroll', -1); mouse.emit('scroll', -1);
  await eventually(() => frame(app).includes('lines above latest'));
  for (let i = 0; i < 30; i++) mouse.emit('scroll', 1);
  await eventually(() => !frame(app).includes('lines above latest'));
  await enter('/permissions off');
  await eventually(() => Boolean(frame(app).includes('approvals off')));
  await enter('/connect');
  await eventually(() => Boolean(frame(app).includes('Unknown command /connect')));
});

test('thinking and a file being written are visible while they stream', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'ollie-live-ui-'));
  const previous = process.env.OLLIECHAT_HOME; process.env.OLLIECHAT_HOME = directory;
  t.after(async () => { if (previous) process.env.OLLIECHAT_HOME = previous; else delete process.env.OLLIECHAT_HOME; await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  let release!: () => void;
  const finished = new Promise<void>(resolve => { release = resolve; });
  // The mock holds each phase until the test has seen it, so slow machines cannot skip a state.
  let thinkingSeen!: () => void;
  const afterThinking = new Promise<void>(resolve => { thinkingSeen = resolve; });
  const api = await mockApi(async (_request, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (value: Record<string, unknown>) => response.write(`data: ${JSON.stringify(value)}\n\n`);
    send(delta({ reasoning_content: 'I should create the notes file first.' }));
    await afterThinking;
    send(delta({ tool_calls: [{ index: 0, id: 'w1', function: { name: 'write_file', arguments: '{"path":"notes.md","content":"# Notes\\nfirst line\\nsecond' } }] }));
    await finished;
    response.end();
  }); t.after(async () => { thinkingSeen(); release(); await api.close(); });
  const config = structuredClone(defaultConfig); config.mode = 'agent'; config.connection.model = 'test-model';
  const app = render(<App initialConfig={config} initialSession={newSession(directory, 'test-model')} />);
  t.after(() => { app.unmount(); app.cleanup(); });
  await new Promise(resolve => setTimeout(resolve, 60));
  app.stdin.write('make notes'); await new Promise(resolve => setTimeout(resolve, 40)); app.stdin.write('\r');
  await eventually(() => frame(app).includes('✻ Thinking') && frame(app).includes('create the notes file'));
  thinkingSeen();
  await eventually(() => frame(app).includes('✎ Writing notes.md') && frame(app).includes('│ second'));
  assert.match(frame(app), /✻ Thought · /);
  assert.match(frame(app), /Writing notes\.md/);
});

test('queued follow-ups are listed above the composer and Up moves the latest back for editing', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'ollie-queue-ui-'));
  const previous = process.env.OLLIECHAT_HOME; process.env.OLLIECHAT_HOME = directory;
  t.after(async () => { if (previous) process.env.OLLIECHAT_HOME = previous; else delete process.env.OLLIECHAT_HOME; await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  let release!: () => void;
  const finished = new Promise<void>(resolve => { release = resolve; });
  const api = await mockApi(async (_request, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write(`data: ${JSON.stringify(delta({ content: 'Working…' }))}\n\n`);
    await finished;
    response.end(`data: ${JSON.stringify(delta({}, 'stop'))}\n\ndata: [DONE]\n\n`);
  }); t.after(async () => { release(); await api.close(); });
  const app = render(<App initialConfig={structuredClone(defaultConfig)} initialSession={newSession(directory, 'test-model')} />);
  t.after(() => { app.unmount(); app.cleanup(); });
  await new Promise(resolve => setTimeout(resolve, 60));
  const enter = async (text: string) => { app.stdin.write(text); await new Promise(resolve => setTimeout(resolve, 40)); app.stdin.write('\r'); await new Promise(resolve => setTimeout(resolve, 40)); };
  await enter('first question');
  await eventually(() => frame(app).includes('Working…'));
  await enter('second thing'); await enter('third thing');
  await eventually(() => frame(app).includes('↻ queued second thing') && frame(app).includes('↻ queued third thing'));
  assert.match(frame(app), /2 queued/);
  app.stdin.write('\x1b[A');
  await eventually(() => frame(app).includes('❯ third thing') && !frame(app).includes('↻ queued third thing'));
  assert.match(frame(app), /↻ queued second thing/);
});

function locate(app: { lastFrame: () => string | undefined }, text: string) {
  const lines = frame(app).split('\n');
  const y = lines.findIndex(line => line.includes(text));
  assert.ok(y >= 0, `"${text}" is not on screen:\n${frame(app)}`);
  return { x: stringWidth(lines[y]!.slice(0, lines[y]!.indexOf(text))), y };
}

test('Shift+Tab cycles modes, the sidebar appears on wide terminals, and clicks drive the footer and tool output', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'ollie-click-ui-'));
  const previous = process.env.OLLIECHAT_HOME; process.env.OLLIECHAT_HOME = directory;
  t.after(async () => { if (previous) process.env.OLLIECHAT_HOME = previous; else delete process.env.OLLIECHAT_HOME; await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  const session = newSession(directory, 'test-model');
  session.entries = [{ id: 'u1', kind: 'user', text: 'run it' }, { id: 'tool1', kind: 'tool', text: `run_command npm test\nExit: 0\n${Array.from({ length: 10 }, (_, index) => `line ${index}`).join('\n')}` }];
  session.todos = [{ content: 'Write the tests', status: 'completed' }, { content: 'Ship it', status: 'in_progress' }];
  const app = render(<App initialConfig={structuredClone(defaultConfig)} initialSession={session} />);
  t.after(() => { app.unmount(); app.cleanup(); });
  Object.defineProperty(app.stdout, 'columns', { value: 130, configurable: true });
  Object.defineProperty(app.stdout, 'rows', { value: 40, configurable: true });
  app.stdout.emit('resize');
  await eventually(() => frame(app).includes('CONTEXT') && frame(app).includes('TASKS 1/2'));
  assert.match(frame(app), /⏵⏵ agent \(shift\+tab\)/);
  assert.match(frame(app), /▶ Ship it/);
  await new Promise(resolve => setTimeout(resolve, 60));
  app.stdin.write('\x1b[Z');
  await eventually(() => frame(app).includes('⏸ plan (shift+tab)'));
  assert.equal((await loadConfig()).mode, 'plan');
  const chip = locate(app, '⏸ plan (shift+tab)');
  mouse.emit('click', chip.x + 1, chip.y);
  await eventually(() => frame(app).includes('◇ chat (shift+tab)'));
  assert.match(frame(app), /● run_command npm test {2}▸/);
  assert.doesNotMatch(frame(app), /line 9/);
  const more = locate(app, '7 more lines · click to expand');
  mouse.emit('click', more.x + 2, more.y);
  await eventually(() => frame(app).includes('line 9'));
  app.stdin.write('\x02');
  await eventually(() => !frame(app).includes('TASKS 1/2'));
  assert.equal((await loadConfig()).sidebar, false);
});

test('the command popup ranks fuzzy matches and runs project skills as prompts', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'ollie-skill-ui-'));
  const previous = process.env.OLLIECHAT_HOME; process.env.OLLIECHAT_HOME = path.join(directory, 'home');
  t.after(async () => { if (previous) process.env.OLLIECHAT_HOME = previous; else delete process.env.OLLIECHAT_HOME; await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  const { mkdir: makeDirectory, writeFile } = await import('node:fs/promises');
  await makeDirectory(path.join(directory, '.olliecli', 'skills', 'greeting'), { recursive: true });
  await writeFile(path.join(directory, '.olliecli', 'skills', 'greeting', 'SKILL.md'), '---\nname: greeting\ndescription: Greet people warmly\n---\nAlways say hello like a pirate.');
  let received = '';
  const api = await mockApi((_request, response, body) => {
    received = body.messages.at(-1).content;
    stream(response, [delta({ content: 'Ahoy!' }, 'stop')]);
  }); t.after(api.close);
  const runtime = { extensions: await loadExtensions(directory) };
  const app = render(<App initialConfig={structuredClone(defaultConfig)} initialSession={newSession(directory, 'test-model')} runtime={runtime} />);
  t.after(() => { app.unmount(); app.cleanup(); });
  await eventually(() => frame(app).includes('1 skill'));
  await new Promise(resolve => setTimeout(resolve, 60));
  app.stdin.write('/grtng');
  await eventually(() => frame(app).includes('✦ skill') && frame(app).includes('Greet people warmly'));
  assert.match(frame(app), /enter run/);
  app.stdin.write('\r');
  await eventually(() => frame(app).includes('Ahoy!'));
  assert.match(received, /<skill name="greeting">\nAlways say hello like a pirate\.\n<\/skill>/);
});

test('the agent can ask several questions at once and receives every answer', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'ollie-ask-ui-'));
  const previous = process.env.OLLIECHAT_HOME; process.env.OLLIECHAT_HOME = directory;
  t.after(async () => { if (previous) process.env.OLLIECHAT_HOME = previous; else delete process.env.OLLIECHAT_HOME; await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  let toolResult = '';
  const api = await mockApi((_request, response, body) => {
    const last = body.messages.at(-1);
    if (last.role === 'tool') { toolResult = last.content; stream(response, [delta({ content: 'Building it with your choices.' }, 'stop')]); return; }
    stream(response, [delta({ tool_calls: [{ index: 0, id: 'q1', function: { name: 'ask_user', arguments: JSON.stringify({ questions: [
      { question: 'Which database should we use?', header: 'Database', options: [{ label: 'SQLite', description: 'Single file' }, { label: 'Postgres', description: 'Server' }] },
      { question: 'Which features do you want?', header: 'Features', multi_select: true, options: [{ label: 'Auth' }, { label: 'Search' }, { label: 'Billing' }] },
    ] }) } }] }, 'tool_calls')]);
  }); t.after(api.close);
  const app = render(<App initialConfig={structuredClone(defaultConfig)} initialSession={newSession(directory, 'test-model')} />);
  t.after(() => { app.unmount(); app.cleanup(); });
  await new Promise(resolve => setTimeout(resolve, 60));
  app.stdin.write('build me an app'); await new Promise(resolve => setTimeout(resolve, 40)); app.stdin.write('\r');
  await eventually(() => frame(app).includes('Which database should we use?') && frame(app).includes('2 questions'));
  assert.match(frame(app), /1\. SQLite {2}Single file/);
  assert.match(frame(app), /Type something else…/);
  const step = async (keys: string) => { app.stdin.write(keys); await new Promise(resolve => setTimeout(resolve, 50)); };
  // Let the panel's key handler attach before typing.
  await new Promise(resolve => setTimeout(resolve, 100));
  await step('2');
  await eventually(() => frame(app).includes('Which features do you want?'));
  assert.match(frame(app), /✓ Database/);
  await step(' '); await step('\x1b[B'); await step('\x1b[B'); await step(' ');
  await eventually(() => frame(app).includes('[x] Auth') && frame(app).includes('[x] Billing'));
  await step('\r');
  await eventually(() => frame(app).includes('Building it with your choices.'));
  assert.match(toolResult, /1\. Which database should we use\?\n {3}→ Postgres\n2\. Which features do you want\?\n {3}→ Auth, Billing/);
});

test('long pastes collapse to a token, images attach by path, and the model receives the full content', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'ollie-paste-ui-'));
  const previous = process.env.OLLIECHAT_HOME; process.env.OLLIECHAT_HOME = directory;
  t.after(async () => { if (previous) process.env.OLLIECHAT_HOME = previous; else delete process.env.OLLIECHAT_HOME; await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  const { writeFile } = await import('node:fs/promises');
  const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
  await writeFile(path.join(directory, 'shot one.png'), png);
  const bodies: any[] = [];
  const api = await mockApi((_request, response, body) => { bodies.push(body); stream(response, [delta({ content: `Got message ${bodies.length}.` }, 'stop')]); });
  t.after(api.close);
  const app = render(<App initialConfig={structuredClone(defaultConfig)} initialSession={newSession(directory, 'test-model')} />);
  t.after(() => { app.unmount(); app.cleanup(); });
  await new Promise(resolve => setTimeout(resolve, 60));
  const log = Array.from({ length: 20 }, (_, index) => `error line ${index}`).join('\n');
  app.stdin.write(`\x1b[200~${log}\x1b[201~`);
  await eventually(() => frame(app).includes('[Pasted text #1 +20 lines]'));
  assert.doesNotMatch(frame(app), /error line 5/);
  app.stdin.write('\x7f');
  await eventually(() => !frame(app).includes('[Pasted text #1'));
  app.stdin.write('why? ');
  app.stdin.write(`\x1b[200~${log}\x1b[201~`);
  await eventually(() => frame(app).includes('why? [Pasted text #2 +20 lines]'));
  await new Promise(resolve => setTimeout(resolve, 80));
  app.stdin.write('\r');
  await eventually(() => frame(app).includes('Got message 1.'));
  assert.equal(bodies[0].messages.at(-1).content, `why? ${log}`);
  assert.match(frame(app), /why\? \[Pasted text #2 \+20 lines\]/);
  app.stdin.write(`\x1b[200~'${path.join(directory, 'shot one.png')}'\x1b[201~`);
  await eventually(() => frame(app).includes('[Image #3]') && frame(app).includes('Image #3 attached from a file · PNG'));
  app.stdin.write(' what is this?'); await new Promise(resolve => setTimeout(resolve, 40)); app.stdin.write('\r');
  await eventually(() => frame(app).includes('Got message 2.'));
  const sent = bodies[1].messages.at(-1);
  assert.equal(sent.content[0].text, '[Image #3] what is this?');
  assert.equal(sent.content[1].image_url.url, `data:image/png;base64,${png.toString('base64')}`);
});
