#!/usr/bin/env node
import React from 'react';
import { parseArgs } from 'node:util';
import { realpath, stat } from 'node:fs/promises';
import { render } from 'ink';
import { App } from './ui/app.js';
import { captureMouse } from './ui/mouse.js';
import { runTurn } from './engine.js';
import { loadConfig, loadSession, newSession, saveSession } from './store.js';
import { installPlugin, loadExtensions, removePlugin } from './extensions.js';
import { McpManager, projectMcpFile, saveUserServer, userMcpFile, type McpServerConfig } from './mcp.js';
import type { Runtime } from './runtime.js';
import { readFile } from 'node:fs/promises';
import { version } from './version.js';
import { efforts, type Config } from './types.js';
import { errorMessage } from './text.js';
import { resumeCommand, savedSessionSummary, type SessionExit } from './session-output.js';

const subcommandHelp = `
olliecli mcp list
olliecli mcp add NAME [--env KEY=VALUE ...] -- COMMAND [ARGS...]
olliecli mcp add NAME --url URL [--header "Name: value" ...] [--sse]
olliecli mcp remove NAME
olliecli plugin list
olliecli plugin install OWNER/REPO | GIT_URL | FOLDER
olliecli plugin remove NAME
`;

const help = `
OllieChat AI  v${version}
A little more possibility. Free OllieChat models in your terminal. No API key.

Usage: olliecli [options]
       olliecli resume [session-id|latest] [options]

  --model, -m <id>           Model ID (browse with /models)
  --effort <level>           auto, none, minimal, low, medium, high, xhigh, max
  --mode <mode>              agent (default), plan, or chat
  --skip-permissions         Run agent edits and shell commands without asking
                             (alias: --skip-perms). Use only in trusted workspaces.
  --cwd <directory>          Workspace directory (default: current directory)
  --resume <id|latest>       Resume saved conversation, using current workspace
  --print, -p <prompt>       Stream an answer without the interactive UI
  --json                     Print a JSON result (with --print or piped input)
  --no-usage                 Omit stream_options from requests
  --demo                     Local UI preview; no network requests
  --no-motion                Disable decorative animation
  --no-mouse                 Let the terminal handle the mouse (native text
                             selection; the wheel won't scroll the chat)
  --help, -h                 Show help
  --version, -v              Show version

Examples:
  olliecli
  olliecli -m gpt-oss-120b --mode agent
  olliecli resume latest
  olliecli -p "Explain this repo" --mode plan
  cat question.txt | olliecli --json

In the app, type / to browse commands and Shift+Tab to switch modes.
Try /models, /init, /mcp, /skills, /plugins, /compact, and /help.

Extensions:
${subcommandHelp.replace(/^\n/, '').split('\n').map(line => line && `  ${line}`).join('\n')}
`;


async function subcommand(args: string[]): Promise<void> {
  const [group, action, ...rest] = args;
  if (group === 'mcp') {
    if (action === 'list' || !action) {
      for (const [label, file] of [['user', userMcpFile()], ['project', projectMcpFile(process.cwd())]] as const) {
        let servers: Record<string, McpServerConfig> = {};
        try { servers = (JSON.parse(await readFile(file, 'utf8')) as { mcpServers?: Record<string, McpServerConfig> }).mcpServers ?? {}; } catch { /* Missing files list nothing. */ }
        process.stdout.write(`${label} · ${file}
${Object.entries(servers).map(([name, server]) => `  ${name}  ${'url' in server ? server.url : [server.command, ...server.args ?? []].join(' ')}`).join('\n') || '  (none)'}
`);
      }
      return;
    }
    if (action === 'add') {
      const name = rest[0];
      if (!name || !/^[A-Za-z0-9_.-]+$/.test(name)) throw new Error(`Give the server a name (letters, numbers, - _ .).${subcommandHelp}`);
      const separator = rest.indexOf('--');
      const options = rest.slice(1, separator === -1 ? undefined : separator);
      const take = (flag: string) => options.flatMap((value, index) => value === flag && options[index + 1] ? [options[index + 1]!] : []);
      const url = take('--url')[0];
      let server: McpServerConfig;
      if (url) {
        const headers = Object.fromEntries(take('--header').map(header => { const at = header.indexOf(':'); return [header.slice(0, at).trim(), header.slice(at + 1).trim()]; }));
        server = { url, ...(options.includes('--sse') ? { type: 'sse' as const } : {}), ...(Object.keys(headers).length ? { headers } : {}) };
      } else {
        const command = separator === -1 ? [] : rest.slice(separator + 1);
        if (!command.length) throw new Error(`Put the server command after --, or use --url.${subcommandHelp}`);
        const env = Object.fromEntries(take('--env').map(pair => { const at = pair.indexOf('='); return [pair.slice(0, at), pair.slice(at + 1)]; }));
        server = { command: command[0]!, ...(command.length > 1 ? { args: command.slice(1) } : {}), ...(Object.keys(env).length ? { env } : {}) };
      }
      await saveUserServer(name, server);
      process.stdout.write(`Added MCP server ${name} to ${userMcpFile()}. It starts with olliecli.
`);
      return;
    }
    if (action === 'remove' && rest[0]) { await saveUserServer(rest[0], undefined); process.stdout.write(`Removed MCP server ${rest[0]}.
`); return; }
  }
  if (group === 'plugin') {
    if (action === 'list' || !action) {
      const { plugins } = await loadExtensions(process.cwd(), (await loadConfig()).disabledPlugins);
      process.stdout.write(plugins.map(plugin => `${plugin.enabled ? '●' : '○'} ${plugin.name}${plugin.version ? ` ${plugin.version}` : ''} · ${plugin.skills} skills · ${plugin.commands} commands · ${plugin.mcpServers} MCP${plugin.description ? ` · ${plugin.description}` : ''}`).join('\n') || 'No plugins installed.');
      process.stdout.write('\n');
      return;
    }
    if (action === 'install' && rest[0]) {
      const plugin = await installPlugin(rest[0], process.cwd());
      process.stdout.write(`Installed ${plugin.name}: ${plugin.skills} skills, ${plugin.commands} commands, ${plugin.mcpServers} MCP servers.
`);
      return;
    }
    if (action === 'remove' && rest[0]) { await removePlugin(rest[0]); process.stdout.write(`Removed plugin ${rest[0]}.
`); return; }
  }
  throw new Error(`Unknown command.${subcommandHelp}`);
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === 'mcp' || argv[0] === 'plugin') { await subcommand(argv); return; }
  const { values, positionals } = parseArgs({ options: {
    demo: { type: 'boolean' }, model: { type: 'string', short: 'm' }, 'skip-permissions': { type: 'boolean' }, 'skip-perms': { type: 'boolean' },
    effort: { type: 'string' }, mode: { type: 'string' }, cwd: { type: 'string' },
    resume: { type: 'string' }, print: { type: 'string', short: 'p' }, json: { type: 'boolean' }, 'no-usage': { type: 'boolean' },
    'no-motion': { type: 'boolean' }, 'no-mouse': { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
  }, strict: true, allowPositionals: true });
  if (values.help) { process.stdout.write(help); return; }
  if (values.version) { process.stdout.write(`${version}\n`); return; }
  if (positionals.length && (positionals[0] !== 'resume' || positionals.length > 2)) throw new Error('Usage: olliecli resume [session-id|latest] [options]');
  if (positionals.length && values.resume) throw new Error('Use either the resume command or --resume, not both.');
  const resumeId = positionals.length ? positionals[1] || 'latest' : values.resume;
  if (values['no-motion']) process.env.OLLIECHAT_REDUCED_MOTION = '1';
  const config = await loadConfig();
  const skipPermissions = Boolean(values['skip-permissions'] || values['skip-perms']);
  if (values.model) config.connection.model = values.model;
  if (values['no-usage']) config.connection.streamUsage = false;
  if (values.effort) {
    if (!efforts.includes(values.effort as Config['effort'])) throw new Error(`Effort must be one of: ${efforts.join(', ')}`);
    config.effort = values.effort as Config['effort'];
  }
  if (values.mode) {
    if (!['chat', 'plan', 'agent'].includes(values.mode)) throw new Error('Mode must be chat, plan, or agent.');
    config.mode = values.mode as Config['mode'];
  }
  const cwd = await realpath(values.cwd || process.cwd());
  if (!(await stat(cwd)).isDirectory()) throw new Error('--cwd must point to a directory.');
  const session = resumeId ? await loadSession(resumeId) : newSession(cwd, config.connection.model);
  session.cwd = cwd;
  const extensions = await loadExtensions(cwd, config.disabledPlugins);
  const runtime: Runtime = { extensions, mcp: values.demo ? undefined : new McpManager(cwd, async () => (await loadConfig()).trustedMcp, extensions.pluginMcp) };
  let prompt = values.print;
  if (!process.stdin.isTTY && prompt === undefined) {
    let input = '';
    for await (const chunk of process.stdin) {
      input += chunk.toString();
      if (Buffer.byteLength(input) > 400_000) throw new Error('Piped input exceeds 400 KB.');
    }
    prompt = input.trim();
  }
  if (prompt !== undefined) {
    if (!prompt.trim()) throw new Error('Provide a non-empty prompt with --print or piped input.');
    const controller = new AbortController();
    const cancel = () => controller.abort();
    process.once('SIGINT', cancel); process.once('SIGTERM', cancel);
    let printed = '';
    let inputRequired = false;
    await runtime.mcp?.start();
    const result = await runTurn({ config, session, prompt, signal: controller.signal, demo: values.demo, runtime,
      onEntry: entry => { if (entry.kind === 'assistant') printed = ''; },
      onLive: live => {
        if (values.json || !live) return;
        const addition = live.text.slice(printed.length);
        if (addition) process.stdout.write(addition);
        printed = live.text;
      },
      approve: async () => {
        if (skipPermissions) return true;
        inputRequired = true; controller.abort(); return false;
      },
    });
    await saveSession(session);
    await runtime.mcp?.close();
    process.removeListener('SIGINT', cancel); process.removeListener('SIGTERM', cancel);
    if (values.json) process.stdout.write(JSON.stringify({ status: inputRequired ? 'input_required' : result.status, sessionId: session.id,
      resumeCommand: resumeCommand({ sessionId: session.id, preview: Boolean(values.demo) }),
      model: session.model, preview: Boolean(values.demo), entries: session.entries.filter(entry => entry.kind !== 'user'), error: inputRequired ? 'Tool approval requires the interactive app or --skip-permissions.' : result.error }) + '\n');
    else {
      process.stdout.write('\n');
      if (result.error || inputRequired) process.stderr.write(`${inputRequired ? 'Tool approval requires the interactive app or --skip-permissions.' : result.error}\n`);
      process.stderr.write(savedSessionSummary({ sessionId: session.id, preview: Boolean(values.demo) }));
    }
    process.exitCode = inputRequired ? 2 : result.status === 'complete' ? 0 : result.status === 'cancelled' ? 130 : 1;
    return;
  }
  if (values.json) throw new Error('--json requires --print or piped input.');
  if (!process.stdout.isTTY || !process.stdin.isTTY) throw new Error('Interactive mode requires a terminal. Use --print "your prompt" or pipe a prompt into olliecli.');
  const releaseMouse = values['no-mouse'] ? () => {} : captureMouse(process.stdin, process.stdout);
  // MCP servers connect in the background; the sidebar and /mcp show them as they come up.
  void runtime.mcp?.start();
  const app = render(<App initialConfig={config} initialSession={session} initialDemo={values.demo} initialSkipPermissions={skipPermissions} runtime={runtime} />, {
    exitOnCtrlC: false, alternateScreen: true, incrementalRendering: true, maxFps: 20,
  });
  const saved = await app.waitUntilExit().finally(releaseMouse) as SessionExit | undefined;
  await runtime.mcp?.close();
  // Print after Ink restores the primary screen, so the ID remains visible.
  if (saved) process.stdout.write(savedSessionSummary(saved));
}

main().catch(error => {
  process.stderr.write(`OllieChat: ${errorMessage(error)}\n`);
  process.exitCode = 1;
});
