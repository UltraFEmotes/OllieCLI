import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mockApi, stream, delta } from './helpers.js';

async function cli(args: string[], directory: string) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/cli.tsx', ...args], {
    cwd: process.cwd(), env: { ...process.env, OLLIECHAT_HOME: directory }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = ''; let stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
  const code = await new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  return { stdout, stderr, code };
}

test('headless CLI streams exactly once, returns structured JSON, and fails closed when a tool needs approval', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'ollie-cli-')); t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const api = await mockApi((_request, response, body) => {
    if (body.messages.at(-1).role === 'tool') stream(response, [delta({ content: 'Done.' }, 'stop')]);
    else if (body.messages.some((message: { content: string }) => message.content === 'edit')) {
      stream(response, [delta({ tool_calls: [{ index: 0, id: 'edit1', function: { name: 'write_file', arguments: '{"path":"file.txt","content":"text"}' } }] }, 'tool_calls')]);
    } else {
      if (body.messages.at(-1).content === 'continue') {
        assert.equal(body.messages.length, 4);
        assert.equal(body.messages[1].content, 'hi');
        assert.equal(body.messages[2].content, 'Hello terminal.');
      }
      stream(response, [delta({ content: 'Hello ' }), delta({ content: 'terminal.' }, 'stop'), { choices: [], usage: { prompt_tokens: 9, completion_tokens: 3 } }]);
    }
  }); t.after(api.close);
  const common = ['--model', 'test'];
  const plain = await cli([...common, '-p', 'hi'], directory);
  assert.equal(plain.code, 0); assert.equal(plain.stdout, 'Hello terminal.\n');
  const savedId = /Session saved: ([a-f0-9-]{36})/.exec(plain.stderr)?.[1];
  assert.ok(savedId); assert.match(plain.stderr, new RegExp(`Resume: olliecli resume ${savedId}`));
  const resumed = await cli([...common, 'resume', savedId.slice(0, 8), '-p', 'continue', '--json'], directory);
  assert.equal(resumed.code, 0);
  assert.equal(JSON.parse(resumed.stdout).sessionId, savedId);
  assert.equal(JSON.parse(resumed.stdout).resumeCommand, `olliecli resume ${savedId}`);
  const structured = await cli([...common, '-p', 'hi', '--json'], directory);
  assert.equal(structured.code, 0);
  assert.equal(JSON.parse(structured.stdout).entries.at(-1).metrics.output, 3);
  const approval = await cli([...common, '-p', 'edit', '--mode', 'agent', '--json'], directory);
  assert.equal(approval.code, 2); assert.equal(JSON.parse(approval.stdout).status, 'input_required');
  const workspace = await mkdtemp(path.join(tmpdir(), 'ollie-skip-')); t.after(() => rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const skipped = await cli([...common, '-p', 'edit', '--mode', 'agent', '--skip-perms', '--cwd', workspace, '--json'], directory);
  assert.equal(skipped.code, 0); assert.equal(JSON.parse(skipped.stdout).status, 'complete');
  assert.equal(await readFile(path.join(workspace, 'file.txt'), 'utf8'), 'text');
  const conflicting = await cli(['resume', savedId, '--resume', 'latest', '-p', 'hi'], directory);
  assert.equal(conflicting.code, 1); assert.match(conflicting.stderr, /either the resume command or --resume/);
});
