import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expandCommand, frontmatter, gitBranch, installPlugin, loadExtensions, readSkill, removePlugin } from '../src/extensions.js';
import { runtimeInstructions, runtimeTools } from '../src/runtime.js';
import { matchingCommands } from '../src/commands.js';

async function sandbox(t: { after: (fn: () => Promise<void>) => void }) {
  const root = await mkdtemp(path.join(tmpdir(), 'ollie-ext-'));
  const previous = process.env.OLLIECHAT_HOME;
  process.env.OLLIECHAT_HOME = path.join(root, 'home');
  t.after(async () => { if (previous) process.env.OLLIECHAT_HOME = previous; else delete process.env.OLLIECHAT_HOME; await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  return root;
}

async function put(file: string, content: string) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
}

test('AGENTS.md loads from the user config and from the repository root down to the workspace, with CLAUDE.md as a fallback', async t => {
  const root = await sandbox(t);
  const repo = path.join(root, 'repo');
  await mkdir(path.join(repo, '.git'), { recursive: true });
  await put(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/feature/login\n');
  await put(path.join(root, 'home', 'AGENTS.md'), 'Global rule');
  await put(path.join(repo, 'AGENTS.md'), 'Repo rule');
  await put(path.join(repo, 'packages', 'web', 'CLAUDE.md'), 'Package rule');
  await put(path.join(root, 'AGENTS.md'), 'Outside the repository');
  const { instructions } = await loadExtensions(path.join(repo, 'packages', 'web'));
  assert.deepEqual(instructions.map(file => file.content), ['Global rule', 'Repo rule', 'Package rule']);
  assert.match(runtimeInstructions({ extensions: { instructions, skills: [], commands: [], plugins: [], pluginMcp: {} } }), /<instructions path=.*Repo rule/s);
  assert.equal(await gitBranch(path.join(repo, 'packages')), 'feature/login');
});

test('skills are discovered with frontmatter, exposed as a tool, and cannot read outside their folder', async t => {
  const root = await sandbox(t);
  const skill = path.join(root, 'work', '.olliecli', 'skills', 'release');
  await put(path.join(skill, 'SKILL.md'), '---\nname: release-notes\ndescription: >\n  Write release notes\n  from git history\n---\n# Steps\nRead the log.');
  await put(path.join(skill, 'templates', 'notes.md'), 'Template body');
  await put(path.join(root, 'work', 'secret.txt'), 'nope');
  const runtime = { extensions: await loadExtensions(path.join(root, 'work')) };
  const [found] = runtime.extensions.skills;
  assert.equal(found?.name, 'release-notes');
  assert.equal(found?.description, 'Write release notes from git history');
  assert.match(runtimeInstructions(runtime), /release-notes: Write release notes/);
  assert.ok(runtimeTools(runtime, 'agent').some(tool => tool.function.name === 'use_skill'));
  assert.equal(runtimeTools(runtime, 'chat').length, 0);
  const body = await readSkill(found!);
  assert.match(body, /# Steps/); assert.doesNotMatch(body, /description:/); assert.match(body, /templates\/notes\.md/);
  assert.equal(await readSkill(found!, 'templates/notes.md'), 'Template body');
  await assert.rejects(() => readSkill(found!, '../../../secret.txt'), /inside the skill|No file/);
});

test('custom commands expand $ARGUMENTS; plugins install from a folder with skills, commands, and MCP servers', async t => {
  const root = await sandbox(t);
  await put(path.join(root, 'home', 'commands', 'review.md'), '---\ndescription: Review a file\n---\nReview $ARGUMENTS carefully.');
  const source = path.join(root, 'my-plugin');
  await put(path.join(source, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'toolkit', version: '1.2.0', description: 'Handy tools' }));
  await put(path.join(source, 'skills', 'deploy', 'SKILL.md'), '---\ndescription: Deploy the app\n---\nRun deploy.');
  await put(path.join(source, 'commands', 'ship.md'), 'Ship it now');
  await put(path.join(source, '.mcp.json'), JSON.stringify({ mcpServers: { echo: { command: 'node', args: ['server.js'] } } }));
  const plugin = await installPlugin(source, root);
  assert.deepEqual([plugin.name, plugin.version, plugin.skills, plugin.commands, plugin.mcpServers], ['toolkit', '1.2.0', 1, 1, 1]);
  const extensions = await loadExtensions(root);
  const review = extensions.commands.find(command => command.name === 'review')!;
  assert.equal(review.description, 'Review a file');
  assert.equal(expandCommand(review, 'src/app.ts'), 'Review src/app.ts carefully.');
  assert.ok(extensions.commands.some(command => command.name === 'toolkit:ship'));
  assert.ok(extensions.skills.some(skill => skill.name === 'toolkit:deploy'));
  assert.deepEqual(Object.keys(extensions.pluginMcp), ['toolkit:echo']);
  const disabled = await loadExtensions(root, ['toolkit']);
  assert.equal(disabled.plugins[0]?.enabled, false);
  assert.equal(disabled.skills.length, 0); assert.deepEqual(disabled.pluginMcp, {});
  await removePlugin('toolkit');
  assert.equal((await loadExtensions(root)).plugins.length, 0);
});

test('frontmatter tolerates quotes and missing blocks; command matching forgives typos', () => {
  assert.deepEqual(frontmatter('---\nname: "x"\n---\nbody'), { data: { name: 'x' }, body: 'body' });
  assert.deepEqual(frontmatter('just text'), { data: {}, body: 'just text' });
  assert.equal(matchingCommands('/comp')[0]?.name, 'compact');
  assert.equal(matchingCommands('/cmpct')[0]?.name, 'compact');
  assert.equal(matchingCommands('/plg')[0]?.name, 'plugins');
  assert.ok(matchingCommands('/').length > 20);
  assert.deepEqual(matchingCommands('/zzzz'), []);
  assert.equal(matchingCommands('/dep', [{ name: 'deploy', description: 'Ship', hint: '', kind: 'skill' }])[0]?.name, 'deploy');
});
