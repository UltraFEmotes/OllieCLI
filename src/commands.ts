export const commands = [
  { name: 'models', description: 'Search OllieChat models', hint: '[search]' },
  { name: 'effort', description: 'Set reasoning effort', hint: '[auto … max]' },
  { name: 'mode', description: 'Agent, plan, or chat (Shift+Tab cycles)', hint: '[agent | plan | chat]' },
  { name: 'init', description: 'Create or improve AGENTS.md for this project', hint: '' },
  { name: 'compact', description: 'Summarize the conversation to free context', hint: '[focus]' },
  { name: 'mcp', description: 'MCP servers and their tools', hint: '[trust | reload]' },
  { name: 'skills', description: 'Browse skills and custom commands', hint: '' },
  { name: 'plugins', description: 'Browse, enable, or disable plugins', hint: '' },
  { name: 'plugin', description: 'Install or remove a plugin', hint: 'install <git|path> | remove <name>' },
  { name: 'memory', description: 'Show AGENTS.md files, or add a note', hint: '[add <note>]' },
  { name: 'sidebar', description: 'Show or hide the sidebar (Ctrl+B)', hint: '[on | off]' },
  { name: 'reload', description: 'Reload AGENTS.md, skills, plugins, and MCP', hint: '' },
  { name: 'model', description: 'Use an exact model ID', hint: '<model-id>' },
  { name: 'add', description: 'Attach a text file to your next message', hint: '<file>' },
  { name: 'attachments', description: 'List or clear pending file context', hint: '[clear]' },
  { name: 'sessions', description: 'Browse and resume saved conversations', hint: '' },
  { name: 'resume', description: 'Resume a saved conversation by ID or pick one', hint: '[session-id | latest]' },
  { name: 'new', description: 'Save this conversation and start fresh', hint: '' },
  { name: 'retry', description: 'Retry your latest prompt', hint: '' },
  { name: 'export', description: 'Export this conversation to Markdown', hint: '[file.md]' },
  { name: 'stats', description: 'Token usage and timing for this session', hint: '' },
  { name: 'reasoning', description: 'Show or hide streamed reasoning', hint: '[on | off]' },
  { name: 'usage', description: 'Request token accounting in streams', hint: '[on | off]' },
  { name: 'permissions', description: 'Toggle approval prompts for edits and shell', hint: '[on | off]' },
  { name: 'system', description: 'Show or replace the system prompt', hint: '[prompt]' },
  { name: 'config', description: 'Show your settings and local storage', hint: '' },
  { name: 'help', description: 'Commands and keyboard shortcuts', hint: '' },
  { name: 'quit', description: 'Save and exit OllieChat', hint: '' },
] as const;

export interface CommandInfo { name: string; description: string; hint: string; kind?: 'skill' | 'custom' }

/** Lower is better: prefix, then substring, then letters in order (typos like "cmpct"), then description. */
function score(command: CommandInfo, query: string): number | undefined {
  const name = command.name.toLowerCase();
  if (!query || name.startsWith(query)) return 0;
  const at = name.indexOf(query);
  if (at >= 0) return 1 + at / 100;
  let position = 0;
  let gaps = 0;
  for (const character of query) {
    const found = name.indexOf(character, position);
    if (found < 0) { position = -1; break; }
    gaps += found - position; position = found + 1;
  }
  if (position >= 0 && query.length >= 2) return 2 + gaps / 100;
  if (query.length >= 3 && command.description.toLowerCase().includes(query)) return 3;
  return undefined;
}

/** Built-in commands first, then skills and custom commands from the workspace and plugins. */
export function matchingCommands(input: string, extra: readonly CommandInfo[] = []): CommandInfo[] {
  if (!input.startsWith('/') || /\s/.test(input)) return [];
  const query = input.slice(1).toLowerCase();
  return [...commands, ...extra].flatMap((command, index) => {
    const value = score(command, query);
    return value === undefined ? [] : [{ command, value, index }];
  }).sort((a, b) => a.value - b.value || a.index - b.index).map(item => item.command);
}

export function parseCommand(input: string): { name: string; argument: string } | undefined {
  if (!input.startsWith('/')) return undefined;
  const match = /^\/(\S+)\s*([\s\S]*)$/.exec(input.trim());
  return match ? { name: match[1]!.toLowerCase(), argument: match[2]!.trim() } : undefined;
}
