import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { shellDescription, executeTool, workspacePath } from '../src/tools.js';
import { defaultConfig, defaultModel, loadConfig, loadSession, newSession, saveConfig, saveSession } from '../src/store.js';
import { safeText } from '../src/text.js';

test('workspace tools reject parent traversal, secret paths and symlink escapes, including new files', async t => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'ollie-paths-')); t.after(() => rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  await symlink(tmpdir(), path.join(cwd, 'outside'));
  await assert.rejects(() => workspacePath(cwd, '../outside.txt'), /inside/);
  await assert.rejects(() => workspacePath(cwd, '.env', true), /excluded/);
  await assert.rejects(() => workspacePath(cwd, 'outside/new/deep.txt', true), /Symlink/);
  await writeFile(path.join(cwd, '.env'), 'secret');
  await symlink(path.join(cwd, '.env'), path.join(cwd, 'alias.txt'));
  await assert.rejects(() => workspacePath(cwd, 'alias.txt'), /excluded/);
});

test('plan mode rejects writes; declining a command prevents execution; approved replacements are literal', async t => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'ollie-tools-')); t.after(() => rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const options = { cwd, mode: 'plan' as const, signal: new AbortController().signal, approve: async () => { throw new Error('must not ask'); } };
  assert.match(await executeTool('write_file', '{"path":"x","content":"x"}', options), /unavailable in plan/);
  await writeFile(path.join(cwd, 'hello.txt'), 'before target after');
  assert.match(await executeTool('run_command', '{"command":"exit 99"}', { ...options, mode: 'agent', approve: async () => false }), /declined/);
  await executeTool('replace_text', JSON.stringify({ path: 'hello.txt', old_text: 'target', new_text: '$& $`' }), { ...options, mode: 'agent', approve: async () => true });
  assert.equal(await readFile(path.join(cwd, 'hello.txt'), 'utf8'), 'before $& $` after');
});

test('config and conversations round-trip with private file permissions, without an API key value', async t => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'ollie-store-'));
  const previous = process.env.OLLIECHAT_HOME; process.env.OLLIECHAT_HOME = cwd;
  t.after(async () => { if (previous) process.env.OLLIECHAT_HOME = previous; else delete process.env.OLLIECHAT_HOME; await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  await saveConfig(defaultConfig); assert.deepEqual(await loadConfig(), defaultConfig);
  assert.equal((await stat(path.join(cwd, 'config.json'))).mode & 0o777, 0o600);
  // Opening and quitting without sending anything leaves nothing behind in /resume.
  await saveSession(newSession(cwd, 'model'));
  await assert.rejects(() => loadSession('latest'), /No saved conversation/);
  await mkdir(path.join(cwd, 'sessions'));
  await writeFile(path.join(cwd, 'sessions', '00000000-0000-4000-8000-000000000000.json'), JSON.stringify({ ...newSession(cwd, 'model'), id: '00000000-0000-4000-8000-000000000000' }));
  await assert.rejects(() => loadSession('latest'), /No saved conversation/);
  const session = newSession(cwd, 'model'); session.title = 'Saved work';
  session.messages.push({ role: 'user', content: 'hello' });
  await saveSession(session);
  assert.equal((await loadSession(session.id.slice(0, 8))).title, 'Saved work');
  assert.equal((await loadSession('latest')).id, session.id);
  assert.doesNotMatch(await readFile(path.join(cwd, 'config.json'), 'utf8'), /"apiKey"/);
  // Configs from 0.1 pointed at other providers; they migrate to OllieChat with its default model.
  await writeFile(path.join(cwd, 'config.json'), JSON.stringify({ version: 1, effort: 'high', mode: 'chat', systemPrompt: 'x',
    connection: { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1', apiKeyEnv: 'OPENAI_API_KEY', streamUsage: true } }));
  const migrated = await loadConfig();
  assert.deepEqual(migrated.connection, { model: defaultModel, streamUsage: true });
  assert.match(migrated.clientId, /^[0-9a-f-]{36}$/);
});

test('terminal output cannot set the title, clear the screen, or inject control bytes', () => {
  assert.equal(safeText('\x1b]0;malicious title\x07Hello\x1b[2J\x00\nworld'), 'Hello\nworld');
});

test('the agent is told which shell run_command uses, so Windows gets cmd.exe commands', () => {
  assert.match(shellDescription('win32'), /Windows.*cmd\.exe/);
  assert.match(shellDescription('darwin'), /macOS.*\/bin\/sh/);
  assert.match(shellDescription('linux'), /Linux/);
});
