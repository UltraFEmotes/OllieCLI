// Tool arguments stream as incomplete JSON. These helpers read what has arrived so far,
// so the UI can show which file is being written and its content while the model is still producing it.

export function partialField(json: string, field: string): string | undefined {
  const match = new RegExp(`"${field}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)(\\\\?)`).exec(json);
  if (!match) return undefined;
  const raw = match[1]!;
  try { return JSON.parse(`"${raw}"`) as string; }
  catch {
    // A partially received \u escape is not valid JSON yet; decode the common escapes instead.
    return raw.replace(/\\u[0-9a-fA-F]{0,3}$/, '').replace(/\\(["\\/bfnrt])/g, (_match, character: string) =>
      ({ b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' } as Record<string, string>)[character] ?? character);
  }
}

const verbs: Record<string, string> = {
  list_files: 'Listing', read_file: 'Reading', search_files: 'Searching',
  write_file: 'Writing', replace_text: 'Editing', run_command: 'Preparing command',
};

/** The tool's main target: a path, search query, or shell command. */
export function toolTarget(name: string, args: string): string {
  if (name === 'run_command') return partialField(args, 'command')?.replace(/\s+/g, ' ') ?? '';
  if (name === 'search_files') return partialField(args, 'query') ?? '';
  return partialField(args, 'path') ?? (name === 'list_files' ? '.' : '');
}

export function toolPhase(name: string, args: string): string {
  const target = toolTarget(name, args);
  return `${verbs[name] ?? `Preparing ${name || 'tool'}`}${target ? ` ${target}` : ''}`;
}

/** Content being produced for a write or edit, if any has arrived. */
export function toolBody(name: string, args: string): string | undefined {
  if (name === 'write_file') return partialField(args, 'content');
  if (name === 'replace_text') return partialField(args, 'new_text');
  return undefined;
}
