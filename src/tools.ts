import { lstat, readFile, readdir, realpath, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { z } from 'zod';
import type { Approval, AskUser, Mode, Session, ToolDefinition } from './types.js';
import { errorMessage, safeText } from './text.js';
import { lineDiff } from './diff.js';
import { apiUrl } from './provider.js';
import { runtimeTools, useSkill, type Runtime } from './runtime.js';

const ignored = new Set(['.git', 'node_modules', 'dist', 'build', '.next', 'coverage', '.venv', 'vendor', '.ssh', '.aws']);
const sensitive = /(^\.env($|\.)|\.(pem|key|p12|pfx)$|^credentials($|\.)|^id_(rsa|ed25519)$)/i;
const MAX_FILE = 200_000;

export async function workspacePath(cwd: string, input: string, creating = false): Promise<string> {
  const root = await realpath(cwd);
  const target = path.resolve(root, input);
  const inside = (candidate: string) => candidate === root || candidate.startsWith(root + path.sep);
  if (!inside(target)) throw new Error('Path must stay inside the workspace.');
  if (path.relative(root, target).split(path.sep).some(part => ignored.has(part) || sensitive.test(part))) throw new Error('This path is excluded from workspace tools.');
  let existing = target;
  while (true) {
    try {
      const actual = await realpath(existing);
      if (!inside(actual)) throw new Error('Symlink points outside the workspace.');
      if (path.relative(root, actual).split(path.sep).some(part => ignored.has(part) || sensitive.test(part))) throw new Error('Symlink points to an excluded path.');
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || !creating) throw error;
      const parent = path.dirname(existing);
      if (parent === existing) throw error;
      existing = parent;
    }
  }
  return target;
}

const definitions: { name: string; description: string; properties: Record<string, unknown>; required: string[]; write?: boolean }[] = [
  { name: 'list_files', description: 'List workspace directory entries. Excludes dependency, build, and secret paths.', properties: { path: { type: 'string', description: 'Relative directory, default .' } }, required: [] },
  { name: 'read_file', description: 'Read a UTF-8 workspace file with line numbers, up to 200 KB.', properties: { path: { type: 'string' }, start_line: { type: 'integer', minimum: 1 }, end_line: { type: 'integer', minimum: 1 } }, required: ['path'] },
  { name: 'search_files', description: 'Search workspace text files for a literal string, case-insensitive. Returns up to 50 matching lines.', properties: { query: { type: 'string' }, path: { type: 'string', description: 'Relative directory, default .' } }, required: ['query'] },
  { name: 'write_file', description: 'Create or replace a UTF-8 workspace file. Requires user approval of the proposed content.', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'], write: true },
  { name: 'replace_text', description: 'Replace one exact occurrence of old_text in an existing UTF-8 file. Requires user approval.', properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } }, required: ['path', 'old_text', 'new_text'], write: true },
  { name: 'run_command', description: 'Run a shell command in the workspace with user approval. Shell has user account access; it is not sandboxed. Timeout 30s, bounded output.', properties: { command: { type: 'string' } }, required: ['command'], write: true },
  { name: 'web_search', description: 'Search the web. Returns up to 8 results with title, URL, and snippet. Use for current information, documentation, and anything you are unsure about.', properties: { query: { type: 'string' } }, required: ['query'] },
  { name: 'web_fetch', description: 'Fetch a public web page or text URL and return its readable text (up to 40,000 characters).', properties: { url: { type: 'string', description: 'Absolute http(s) URL' } }, required: ['url'] },
  { name: 'ask_user', description: 'Ask the user questions when you need a decision, preference, or information you cannot find yourself. Batch related questions into one call (up to 4). For choices, give 2-5 short options; the user can always type their own answer instead. Do not ask about things you can look up, and do not ask for permission to use tools.', properties: { questions: { type: 'array', minItems: 1, maxItems: 4, items: { type: 'object', properties: {
    question: { type: 'string', description: 'The complete question, ending with "?"' },
    header: { type: 'string', description: 'Very short label shown as a tab, max 16 characters' },
    options: { type: 'array', maxItems: 6, items: { type: 'object', properties: { label: { type: 'string', description: '1-5 words' }, description: { type: 'string', description: 'What this choice means or implies' } }, required: ['label'], additionalProperties: false } },
    multi_select: { type: 'boolean', description: 'Allow choosing several options' },
  }, required: ['question'], additionalProperties: false } } }, required: ['questions'] },
  { name: 'todo_write', description: 'Create or update your task list for multi-step work. Send the complete list every time. Keep exactly one item in_progress while working, and mark items completed as soon as they are done. Shown to the user live.', properties: { todos: { type: 'array', items: { type: 'object', properties: { content: { type: 'string' }, status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] } }, required: ['content', 'status'], additionalProperties: false } } }, required: ['todos'] },
];

export function toolDefinitions(mode: Mode, runtime?: Runtime): ToolDefinition[] {
  if (mode === 'chat') return [];
  return [...definitions.filter(tool => mode === 'agent' || !tool.write).map(tool => ({
    type: 'function' as const, function: { name: tool.name, description: tool.description, parameters: { type: 'object', properties: tool.properties, required: tool.required, additionalProperties: false } },
  })), ...runtime ? runtimeTools(runtime, mode) : []];
}

// The OllieChat site hosts the search and page-reader endpoints next to its /v1 API.
function siteUrl(route: string): string {
  return apiUrl('').replace(/\/v1\/?$/, '') + route;
}

async function webJson(route: string, signal: AbortSignal): Promise<Record<string, any>> {
  const response = await fetch(siteUrl(route), { signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) });
  const payload = await response.json().catch(() => ({})) as Record<string, any>;
  if (!response.ok || payload.error) throw new Error(String(payload.error ?? `Web request failed (${response.status}).`));
  return payload;
}

async function textFile(filename: string): Promise<string> {
  const info = await lstat(filename);
  if (!info.isFile()) throw new Error('Path is not a regular file.');
  if (info.size > MAX_FILE) throw new Error('File exceeds the 200 KB context limit.');
  const content = await readFile(filename, 'utf8');
  if (content.includes('\0')) throw new Error('Binary files are not supported.');
  return content;
}

export async function attachFile(cwd: string, input: string): Promise<string> {
  return textFile(await workspacePath(cwd, input));
}

async function walk(directory: string, root: string, signal: AbortSignal, result: string[] = []): Promise<string[]> {
  signal.throwIfAborted();
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (ignored.has(entry.name) || sensitive.test(entry.name) || entry.isSymbolicLink() || result.length >= 2000) continue;
    const filename = path.join(directory, entry.name);
    if (entry.isDirectory()) await walk(filename, root, signal, result);
    else if (entry.isFile()) result.push(path.relative(root, filename));
  }
  return result;
}

export function shellDescription(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') return 'Operating system: Windows. run_command uses cmd.exe, not a Unix shell: use Windows commands (dir, type, copy, del, mkdir without -p) or run PowerShell with powershell -NoProfile -Command "...". Paths use backslashes; forward slashes also work in most tools.';
  return `Operating system: ${platform === 'darwin' ? 'macOS' : platform === 'linux' ? 'Linux' : platform}. run_command uses /bin/sh.`;
}

async function commandOutput(command: string, cwd: string, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(command, { cwd, shell: true, detached: process.platform !== 'win32', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let timedOut = false;
    const kill = () => {
      if (child.pid && process.platform === 'win32') {
        // Killing cmd.exe alone leaves the programs it started running; taskkill /T ends the whole tree.
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).once('error', () => child.kill('SIGKILL'));
      } else if (child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }
      else child.kill('SIGKILL');
    };
    const timer = setTimeout(() => { timedOut = true; kill(); }, 30_000);
    signal.addEventListener('abort', kill, { once: true });
    const collect = (chunk: Buffer) => { if (output.length < 32_000) output += chunk.toString('utf8').slice(0, 32_000 - output.length); };
    child.stdout.on('data', collect); child.stderr.on('data', collect);
    const cleanup = () => { clearTimeout(timer); signal.removeEventListener('abort', kill); };
    child.once('error', error => { cleanup(); reject(error); });
    child.once('close', code => {
      cleanup();
      resolve(`Exit: ${code ?? 'terminated'}${timedOut ? ' (30s timeout)' : ''}${signal.aborted ? ' (cancelled)' : ''}\n${safeText(output)}${output.length >= 32_000 ? '\n[output capped at 32,000 characters]' : ''}`);
    });
  });
}

export async function executeTool(name: string, rawArguments: string, options: {
  cwd: string; mode: Mode; signal: AbortSignal; approve: (approval: Approval) => Promise<boolean>; session?: Session; runtime?: Runtime; ask?: AskUser;
}): Promise<string> {
  const { cwd, mode, signal, approve, runtime } = options;
  try {
    signal.throwIfAborted();
    if (!toolDefinitions(mode, runtime).some(tool => tool.function.name === name)) throw new Error(`Tool ${name} is unavailable in ${mode} mode.`);
    const args = (rawArguments.trim() ? JSON.parse(rawArguments) : {}) as Record<string, unknown>;
    const filePath = () => z.string().min(1).parse(args.path);
    if (name === 'use_skill' && runtime) return safeText(await useSkill(runtime, args));
    const mcpTool = runtime?.mcp?.find(name);
    if (mcpTool) {
      // Read-only MCP tools run freely; anything else is reviewed like a shell command.
      if (!mcpTool.readOnly && !await approve({ name, summary: `Run MCP tool ${mcpTool.tool} on ${mcpTool.server}`, preview: JSON.stringify(args, null, 2) })) return 'User declined this tool call. Do not retry it.';
      return await runtime!.mcp!.call(name, args, signal);
    }
    if (name === 'web_search') {
      const payload = await webJson(`/api/search?q=${encodeURIComponent(z.string().min(1).max(500).parse(args.query))}`, signal);
      const results = (payload.results ?? []) as { title?: string; url?: string; snippet?: string }[];
      return safeText([payload.abstract, ...results.map((item, index) => `${index + 1}. ${item.title}\n   ${item.url}${item.snippet ? `\n   ${item.snippet}` : ''}`)].filter(Boolean).join('\n')) || 'No results.';
    }
    if (name === 'web_fetch') {
      const url = z.string().url().refine(value => /^https?:/i.test(value), 'Use an http(s) URL').parse(args.url);
      const payload = await webJson(`/api/fetch?url=${encodeURIComponent(url)}`, signal);
      const content = String(payload.content ?? '');
      return safeText(`${payload.title ? `# ${payload.title}\n` : ''}${payload.url ?? url}\n\n${content.slice(0, 40_000)}${content.length > 40_000 || payload.truncated ? '\n[content truncated]' : ''}`);
    }
    if (name === 'ask_user') {
      const questions = z.array(z.object({
        question: z.string().min(1).max(1000), header: z.string().max(40).optional(),
        options: z.array(z.object({ label: z.string().min(1).max(120), description: z.string().max(400).optional() })).max(6).optional(),
        multi_select: z.boolean().optional(),
      })).min(1).max(4).parse(args.questions).map(item => ({ question: safeText(item.question), header: item.header && safeText(item.header).slice(0, 16),
        options: (item.options ?? []).map(option => ({ label: safeText(option.label), description: option.description && safeText(option.description) })), multiSelect: Boolean(item.multi_select) }));
      if (!options.ask) return 'The user cannot be asked in this non-interactive run. Make a reasonable assumption, state it clearly, and continue.';
      const answers = await options.ask(questions);
      if (!answers) return 'The user dismissed the questions without answering. Proceed with your best judgment and state the assumptions you made.';
      return `The user answered:\n${questions.map((item, index) => `${index + 1}. ${item.question}\n   → ${answers[index] || '(no answer)'}`).join('\n')}`;
    }
    if (name === 'todo_write') {
      const todos = z.array(z.object({ content: z.string().min(1).max(500), status: z.enum(['pending', 'in_progress', 'completed']) })).max(50).parse(args.todos);
      if (options.session) options.session.todos = todos;
      const done = todos.filter(todo => todo.status === 'completed').length;
      return `Task list updated (${done}/${todos.length} done):\n${todos.map(todo => `${todo.status === 'completed' ? '[x]' : todo.status === 'in_progress' ? '[>]' : '[ ]'} ${todo.content}`).join('\n')}`;
    }
    if (name === 'run_command') {
      const command = z.string().min(1).max(20_000).parse(args.command);
      if (!await approve({ name, summary: 'Run shell command · has access as your user account', preview: command })) return 'User declined this command. Do not retry it.';
      return await commandOutput(command, cwd, signal);
    }
    if (name === 'list_files') {
      const directory = await workspacePath(cwd, z.string().parse(args.path ?? '.'));
      const entries = await readdir(directory, { withFileTypes: true });
      return safeText(entries.filter(entry => !ignored.has(entry.name) && !sensitive.test(entry.name) && !entry.isSymbolicLink()).slice(0, 300).map(entry => `${entry.isDirectory() ? 'dir ' : 'file'} ${entry.name}`).join('\n')) || '(empty directory)';
    }
    if (name === 'read_file') {
      const content = await textFile(await workspacePath(cwd, filePath()));
      const start = z.number().int().min(1).parse(args.start_line ?? 1);
      const end = z.number().int().min(start).parse(args.end_line ?? start + 299);
      return safeText(content.split('\n').slice(start - 1, Math.min(end, start + 299)).map((line, i) => `${start + i}: ${line}`).join('\n'));
    }
    if (name === 'search_files') {
      const query = z.string().min(1).parse(args.query).toLowerCase();
      const root = await workspacePath(cwd, z.string().parse(args.path ?? '.'));
      const filenames = await walk(root, cwd, signal);
      const matches: string[] = [];
      for (const filename of filenames) {
        signal.throwIfAborted();
        try {
          const content = await textFile(await workspacePath(cwd, filename));
          for (const [index, line] of content.split('\n').entries()) {
            if (line.toLowerCase().includes(query)) matches.push(`${filename}:${index + 1}: ${line.slice(0, 300)}`);
            if (matches.length >= 50) return safeText(matches.join('\n') + '\n[50-match limit reached]');
          }
        } catch { /* Skip unreadable and binary files. */ }
      }
      return safeText(matches.join('\n')) || `No matches in ${filenames.length} files (2,000-file scan limit).`;
    }
    const inputPath = filePath();
    const target = await workspacePath(cwd, inputPath, name === 'write_file');
    let content: string;
    let original: string | undefined;
    if (name === 'write_file') {
      content = z.string().max(MAX_FILE).parse(args.content);
      original = await textFile(target).catch(() => undefined);
    } else {
      const old = z.string().min(1).parse(args.old_text);
      const replacement = z.string().parse(args.new_text);
      original = await textFile(target);
      if (original.split(old).length !== 2) throw new Error('old_text must match exactly once. Read the file and use a unique excerpt.');
      content = original.replace(old, () => replacement);
    }
    if (Buffer.byteLength(content) > MAX_FILE) throw new Error('Result exceeds the 200 KB write limit.');
    const preview = original === undefined ? content.split('\n').map(line => `+ ${line}`).join('\n') : lineDiff(original, content);
    const summary = original === undefined ? `Create ${inputPath}` : `${name === 'write_file' ? 'Overwrite' : 'Edit'} ${inputPath}`;
    if (!await approve({ name, summary, preview: safeText(preview), diff: true })) return 'User declined this file change. Do not retry it.';
    signal.throwIfAborted();
    await workspacePath(cwd, inputPath, true);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, 'utf8');
    const changed = original === undefined ? content.split('\n').length : lineDiff(original, content).split('\n').filter(line => /^[+-] /.test(line)).length;
    return `Saved ${inputPath} (${Buffer.byteLength(content)} bytes, ${original === undefined ? `${changed} lines created` : `${changed} lines changed`}).`;
  } catch (error) { return `Tool error: ${errorMessage(error)}`; }
}
