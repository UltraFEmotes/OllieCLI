import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { McpManager, mcpToolName, saveUserServer, userMcpFile } from '../src/mcp.js';
import { runTurn } from '../src/engine.js';
import { newSession } from '../src/store.js';
import { emptyRuntime } from '../src/runtime.js';
import { delta, mockApi, stream } from './helpers.js';

const fixture = path.join(import.meta.dirname, 'fixtures', 'mcp-server.mjs');

async function home(t: { after: (fn: () => Promise<void>) => void }) {
  const root = await mkdtemp(path.join(tmpdir(), 'ollie-mcp-'));
  const previous = process.env.OLLIECHAT_HOME;
  process.env.OLLIECHAT_HOME = path.join(root, 'home');
  t.after(async () => { if (previous) process.env.OLLIECHAT_HOME = previous; else delete process.env.OLLIECHAT_HOME; await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  return root;
}

test('a stdio MCP server connects, lists tools by read-only hint, and answers calls', async t => {
  const root = await home(t);
  await saveUserServer('fixture', { command: process.execPath, args: [fixture] });
  assert.match(await readFile(userMcpFile(), 'utf8'), /mcp-server\.mjs/);
  const manager = new McpManager(root, () => []);
  t.after(() => manager.close());
  await manager.start();
  const state = manager.states.get('fixture')!;
  assert.equal(state.status, 'connected', state.error);
  assert.deepEqual(state.tools.map(tool => [tool.name, tool.readOnly]), [['lookup', true], ['save_note', false]]);
  assert.deepEqual(manager.definitions('plan').map(tool => tool.function.name), ['mcp__fixture__lookup']);
  assert.equal(manager.definitions('agent').length, 2);
  assert.equal(manager.definitions('chat').length, 0);
  assert.equal(await manager.call('mcp__fixture__lookup', { word: 'owl' }, new AbortController().signal), 'definition of owl');
  assert.equal(mcpToolName('a'.repeat(40), 'b'.repeat(40)).length, 64);
});

test('project .mcp.json servers wait for trust, and the agent calls MCP tools with approval', async t => {
  const root = await home(t);
  await writeFile(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers: { notes: { command: process.execPath, args: [fixture] } } }));
  const untrusted = new McpManager(root, () => []);
  await untrusted.start();
  assert.equal(untrusted.states.get('notes')?.status, 'untrusted');
  assert.equal(untrusted.definitions('agent').length, 0);
  const manager = new McpManager(root, () => [untrusted.projectTrustKey!]);
  t.after(() => manager.close());
  await manager.start();
  assert.equal(manager.states.get('notes')?.status, 'connected');

  let requests = 0;
  const api = await mockApi((_request, response, body) => {
    requests++;
    if (requests === 1) {
      assert.ok(body.tools.some((tool: { function: { name: string } }) => tool.function.name === 'mcp__notes__save_note'));
      stream(response, [delta({ tool_calls: [{ index: 0, id: 'm1', function: { name: 'mcp__notes__save_note', arguments: '{"text":"buy milk"}' } }] }, 'tool_calls')]);
    } else {
      assert.equal(body.messages.at(-1).content, 'saved: buy milk');
      stream(response, [delta({ content: 'Saved your note.' }, 'stop')]);
    }
  }); t.after(api.close);
  const approvals: string[] = [];
  const result = await runTurn({ config: api.config, session: newSession(root, 'test-model'), prompt: 'Note: buy milk', signal: new AbortController().signal,
    runtime: { ...emptyRuntime, mcp: manager }, onEntry: () => {}, onLive: () => {}, approve: async proposed => { approvals.push(proposed.summary); return true; } });
  assert.equal(result.status, 'complete');
  assert.deepEqual(approvals, ['Run MCP tool save_note on notes']);
});

test('a server that fails to start reports its error instead of crashing', async t => {
  const root = await home(t);
  await saveUserServer('broken', { command: process.execPath, args: ['-e', 'console.error("missing token"); process.exit(1)'] });
  const manager = new McpManager(root, () => []);
  t.after(() => manager.close());
  await manager.start();
  const state = manager.states.get('broken')!;
  assert.equal(state.status, 'failed');
  assert.match(state.error!, /missing token|closed|Connection/i);
});
