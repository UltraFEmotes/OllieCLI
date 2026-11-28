import { cp, lstat, mkdir, readFile, readdir, realpath, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { storeDirectory } from './store.js';
import { safeText } from './text.js';

// Project and plugin content is plain text that becomes model context. It never runs code by itself;
// only MCP servers start processes, and project MCP servers require explicit trust (see mcp.ts).

const MAX_INSTRUCTIONS = 32_000;
const MAX_SKILL_FILE = 200_000;

export interface InstructionFile { path: string; content: string }
export interface Skill { name: string; description: string; directory: string; source: string }
export interface CustomCommand { name: string; description: string; body: string; source: string }
export interface Plugin {
  name: string; description: string; version?: string; directory: string; enabled: boolean;
  skills: number; commands: number; mcpServers: number;
}

export function frontmatter(text: string): { data: Record<string, string>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!match) return { data: {}, body: text };
  const data: Record<string, string> = {};
  let key = '';
  for (const line of match[1]!.split(/\r?\n/)) {
    const pair = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (pair) { key = pair[1]!; data[key] = pair[2]!.replace(/^(['"])(.*)\1$/, '$2').replace(/^[>|]-?$/, ''); }
    // Folded or indented continuation lines extend the previous value.
    else if (key && /^\s+\S/.test(line)) data[key] = `${data[key] ? `${data[key]} ` : ''}${line.trim()}`;
  }
  return { data, body: text.slice(match[0].length) };
}

async function readText(file: string, limit: number): Promise<string | undefined> {
  try {
    const info = await stat(file);
    if (!info.isFile()) return undefined;
    const content = await readFile(file, 'utf8');
    return content.length > limit ? `${content.slice(0, limit)}\n[truncated at ${limit} characters]` : content;
  } catch { return undefined; }
}

async function directories(parent: string): Promise<string[]> {
  try { return (await readdir(parent, { withFileTypes: true })).filter(entry => entry.isDirectory() || entry.isSymbolicLink()).map(entry => path.join(parent, entry.name)).sort(); }
  catch { return []; }
}

/** AGENTS.md from the user's config directory, then every folder from the repository root down to the workspace. */
export async function loadInstructions(cwd: string): Promise<InstructionFile[]> {
  const files: InstructionFile[] = [];
  const global = path.join(storeDirectory(), 'AGENTS.md');
  const globalContent = await readText(global, MAX_INSTRUCTIONS);
  if (globalContent?.trim()) files.push({ path: global, content: globalContent });
  const chain: string[] = [];
  const home = path.resolve(homedir());
  let directory = path.resolve(cwd);
  while (true) {
    chain.unshift(directory);
    const isRepositoryRoot = await stat(path.join(directory, '.git')).then(() => true, () => false);
    const parent = path.dirname(directory);
    if (isRepositoryRoot || parent === directory || parent === home || directory === home) break;
    directory = parent;
  }
  for (const folder of chain) {
    // CLAUDE.md is read for compatibility when a folder has no AGENTS.md.
    for (const name of ['AGENTS.md', 'CLAUDE.md']) {
      const file = path.join(folder, name);
      const content = await readText(file, MAX_INSTRUCTIONS);
      if (content?.trim()) { files.push({ path: file, content }); break; }
    }
  }
  return files;
}

export function pluginDirectory(): string { return path.join(storeDirectory(), 'plugins'); }

async function manifest(directory: string): Promise<Record<string, unknown> | undefined> {
  for (const file of ['plugin.json', path.join('.claude-plugin', 'plugin.json')]) {
    const text = await readText(path.join(directory, file), 200_000);
    if (text === undefined) continue;
    try { return JSON.parse(text) as Record<string, unknown>; } catch { return undefined; }
  }
  return undefined;
}

interface PluginSource { name: string; directory: string; data: Record<string, unknown> }

async function pluginSources(): Promise<PluginSource[]> {
  const result: PluginSource[] = [];
  for (const directory of await directories(pluginDirectory())) {
    const data = await manifest(directory);
    if (!data) continue;
    const name = typeof data.name === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(data.name) ? data.name : path.basename(directory);
    result.push({ name, directory, data });
  }
  return result;
}

async function skillsIn(parent: string, source: string, prefix = ''): Promise<Skill[]> {
  const skills: Skill[] = [];
  for (const directory of await directories(parent)) {
    const text = await readText(path.join(directory, 'SKILL.md'), MAX_SKILL_FILE);
    if (!text) continue;
    const { data } = frontmatter(text);
    const name = `${prefix}${(data.name || path.basename(directory)).replace(/[^A-Za-z0-9_.:-]/g, '-')}`;
    skills.push({ name, description: safeText(data.description || 'No description.').slice(0, 400), directory, source });
  }
  return skills;
}

async function commandsIn(parent: string, source: string, prefix = ''): Promise<CustomCommand[]> {
  let names: string[];
  try { names = (await readdir(parent)).filter(name => name.endsWith('.md')).sort(); }
  catch { return []; }
  const commands: CustomCommand[] = [];
  for (const file of names) {
    const text = await readText(path.join(parent, file), 100_000);
    if (!text) continue;
    const { data, body } = frontmatter(text);
    const firstLine = body.split('\n').find(line => line.trim())?.replace(/^#+\s*/, '').trim() ?? '';
    commands.push({ name: `${prefix}${file.slice(0, -3).replace(/[^A-Za-z0-9_.:-]/g, '-')}`.toLowerCase(), description: safeText(data.description || firstLine || 'Custom command').slice(0, 120), body, source });
  }
  return commands;
}

export interface Extensions {
  instructions: InstructionFile[];
  skills: Skill[];
  commands: CustomCommand[];
  plugins: Plugin[];
  /** MCP server configs contributed by enabled plugins, keyed by "plugin:server". */
  pluginMcp: Record<string, unknown>;
}

export async function loadExtensions(cwd: string, disabledPlugins: string[] = []): Promise<Extensions> {
  const store = storeDirectory();
  const [instructions, sources] = await Promise.all([loadInstructions(cwd), pluginSources()]);
  const skills: Skill[] = [
    ...await skillsIn(path.join(store, 'skills'), 'user'),
    ...await skillsIn(path.join(cwd, '.olliecli', 'skills'), 'project'),
    ...await skillsIn(path.join(cwd, '.agents', 'skills'), 'project'),
    ...await skillsIn(path.join(cwd, '.claude', 'skills'), 'project'),
  ];
  const commands: CustomCommand[] = [
    ...await commandsIn(path.join(store, 'commands'), 'user'),
    ...await commandsIn(path.join(cwd, '.olliecli', 'commands'), 'project'),
    ...await commandsIn(path.join(cwd, '.claude', 'commands'), 'project'),
  ];
  const plugins: Plugin[] = [];
  const pluginMcp: Record<string, unknown> = {};
  for (const source of sources) {
    const enabled = !disabledPlugins.includes(source.name);
    const pluginSkills = await skillsIn(path.join(source.directory, 'skills'), `plugin ${source.name}`, `${source.name}:`);
    const pluginCommands = await commandsIn(path.join(source.directory, 'commands'), `plugin ${source.name}`, `${source.name}:`);
    let servers: Record<string, unknown>;
    if (source.data.mcpServers && typeof source.data.mcpServers === 'object') servers = source.data.mcpServers as Record<string, unknown>;
    else {
      const text = await readText(path.join(source.directory, '.mcp.json'), 200_000);
      try { servers = text ? (JSON.parse(text) as { mcpServers?: Record<string, unknown> }).mcpServers ?? {} : {}; } catch { servers = {}; }
    }
    plugins.push({ name: source.name, description: typeof source.data.description === 'string' ? safeText(source.data.description).slice(0, 200) : '',
      version: typeof source.data.version === 'string' ? source.data.version : undefined, directory: source.directory, enabled,
      skills: pluginSkills.length, commands: pluginCommands.length, mcpServers: Object.keys(servers).length });
    if (!enabled) continue;
    skills.push(...pluginSkills);
    commands.push(...pluginCommands);
    for (const [name, server] of Object.entries(servers)) pluginMcp[`${source.name}:${name}`] = { ...(server as object), cwd: (server as { cwd?: string }).cwd ?? source.directory };
  }
  // Earlier sources win on name collisions: user, then project, then plugins.
  const unique = <T extends { name: string }>(items: T[]) => items.filter((item, index) => items.findIndex(other => other.name === item.name) === index);
  return { instructions, skills: unique(skills), commands: unique(commands), plugins, pluginMcp };
}

/** The skill's SKILL.md, or another file bundled with it. Paths cannot leave the skill directory. */
export async function readSkill(skill: Skill, file?: string): Promise<string> {
  const root = await realpath(skill.directory);
  if (!file) {
    const text = await readText(path.join(root, 'SKILL.md'), MAX_SKILL_FILE) ?? '';
    const listing: string[] = [];
    const walk = async (directory: string, depth: number) => {
      for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
        if (listing.length >= 100 || entry.name.startsWith('.')) continue;
        const full = path.join(directory, entry.name);
        if (entry.isDirectory() && depth < 3) await walk(full, depth + 1);
        else if (entry.isFile() && entry.name !== 'SKILL.md') listing.push(path.relative(root, full));
      }
    };
    await walk(root, 0);
    return `${frontmatter(text).body.trim()}${listing.length ? `\n\nBundled files (read with use_skill and "file"):\n${listing.map(item => `- ${item}`).join('\n')}` : ''}`;
  }
  const target = await realpath(path.resolve(root, file)).catch(() => { throw new Error(`No file ${file} in skill ${skill.name}.`); });
  if (target !== root && !target.startsWith(root + path.sep)) throw new Error('Skill files must stay inside the skill directory.');
  const info = await lstat(target);
  if (!info.isFile()) throw new Error('Not a file.');
  const text = await readText(target, MAX_SKILL_FILE);
  if (text === undefined || text.includes('\0')) throw new Error('Binary files are not supported.');
  return text;
}

export function expandCommand(command: CustomCommand, args: string): string {
  return command.body.includes('$ARGUMENTS') ? command.body.replaceAll('$ARGUMENTS', args) : `${command.body.trim()}${args ? `\n\n${args}` : ''}`;
}

function run(command: string, args: string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(new Error(stderr.trim().split('\n').at(-1) || `${command} exited with ${code}`)));
  });
}

/** Installs from a local folder, a git URL, or GitHub "owner/repo" shorthand. */
export async function installPlugin(source: string, cwd: string): Promise<Plugin> {
  const root = pluginDirectory();
  await mkdir(root, { recursive: true });
  const staging = path.join(root, `.install-${process.pid}-${Date.now()}`);
  try {
    const local = path.resolve(cwd, source);
    if (await stat(local).then(info => info.isDirectory(), () => false)) await cp(local, staging, { recursive: true, filter: item => !/[\\/](node_modules|\.git)$/.test(item) });
    else {
      const url = /^[\w.-]+\/[\w.-]+$/.test(source) ? `https://github.com/${source}.git` : source;
      if (!/^(https:\/\/|git@|ssh:\/\/)/.test(url)) throw new Error('Use a local folder, a git URL, or GitHub owner/repo.');
      await run('git', ['clone', '--depth', '1', url, staging], cwd);
      await rm(path.join(staging, '.git'), { recursive: true, force: true });
    }
    const data = await manifest(staging);
    if (!data) throw new Error('No plugin.json (or .claude-plugin/plugin.json) found in that plugin.');
    const name = typeof data.name === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(data.name) ? data.name : path.basename(source).replace(/\.git$/, '');
    const destination = path.join(root, name);
    await rm(destination, { recursive: true, force: true });
    await cp(staging, destination, { recursive: true });
    const installed = (await loadExtensions(cwd)).plugins.find(plugin => plugin.name === name);
    if (!installed) throw new Error('The plugin was copied but could not be loaded.');
    return installed;
  } finally { await rm(staging, { recursive: true, force: true }); }
}

export async function removePlugin(name: string): Promise<void> {
  const plugin = (await pluginSources()).find(item => item.name === name);
  if (!plugin) throw new Error(`No plugin named ${name}.`);
  await rm(plugin.directory, { recursive: true, force: true });
}

/** The current git branch (or short commit) for display; undefined outside a repository. */
export async function gitBranch(cwd: string): Promise<string | undefined> {
  let directory = path.resolve(cwd);
  while (true) {
    const dotGit = path.join(directory, '.git');
    const info = await stat(dotGit).catch(() => undefined);
    if (info) {
      let gitDirectory = dotGit;
      // Worktrees and submodules use a .git file pointing at the real git directory.
      if (info.isFile()) gitDirectory = path.resolve(directory, (await readFile(dotGit, 'utf8')).replace(/^gitdir:\s*/, '').trim());
      const head = (await readFile(path.join(gitDirectory, 'HEAD'), 'utf8').catch(() => '')).trim();
      return head.startsWith('ref: refs/heads/') ? head.slice(16) : head ? head.slice(0, 7) : undefined;
    }
    const parent = path.dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}
