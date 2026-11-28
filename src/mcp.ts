import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { z } from 'zod';
import { storeDirectory } from './store.js';
import { errorMessage, safeText } from './text.js';
import { version } from './version.js';
import type { ToolDefinition } from './types.js';

const serverSchema = z.union([
  z.object({ command: z.string().min(1), args: z.array(z.string()).optional(), env: z.record(z.string(), z.string()).optional(), cwd: z.string().optional(), disabled: z.boolean().optional() }),
  z.object({ url: z.string().url(), type: z.enum(['http', 'sse', 'streamable-http']).optional(), headers: z.record(z.string(), z.string()).optional(), disabled: z.boolean().optional() }),
]);
export type McpServerConfig = z.infer<typeof serverSchema>;
const fileSchema = z.object({ mcpServers: z.record(z.string(), z.unknown()).default({}) });

export type McpScope = 'user' | 'project' | 'plugin';
export interface McpServerState {
  name: string; scope: McpScope; status: 'connecting' | 'connected' | 'failed' | 'untrusted' | 'disabled';
  error?: string; tools: { name: string; description: string; readOnly: boolean }[]; target: string;
}

interface Connection { client: Client; tools: Map<string, { server: string; tool: string; readOnly: boolean; definition: ToolDefinition }> }

export function userMcpFile(): string { return path.join(storeDirectory(), 'mcp.json'); }
export function projectMcpFile(cwd: string): string { return path.join(cwd, '.mcp.json'); }

/** ${VAR} and ${VAR:-default} expand from the user's environment, so secrets can stay out of config files. */
function expand(value: string): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_match, name: string, fallback?: string) => process.env[name] ?? fallback ?? '');
}

export function mcpToolName(server: string, tool: string): string {
  const clean = (value: string) => value.replace(/[^A-Za-z0-9_-]/g, '_');
  const name = `mcp__${clean(server)}__${clean(tool)}`;
  // Function names are limited to 64 characters; a short hash keeps truncated names unique.
  return name.length <= 64 ? name : `${name.slice(0, 55)}_${createHash('sha256').update(name).digest('hex').slice(0, 8)}`;
}

async function readServers(file: string): Promise<{ raw: string; servers: Record<string, unknown> } | undefined> {
  let raw: string;
  try { raw = await readFile(file, 'utf8'); } catch { return undefined; }
  try { return { raw, servers: fileSchema.parse(JSON.parse(raw)).mcpServers }; }
  catch (error) { throw new Error(`${file} is not valid MCP JSON: ${errorMessage(error)}`, { cause: error }); }
}

export function projectTrustKey(cwd: string, raw: string): string {
  return createHash('sha256').update(`${path.resolve(cwd)}\0${raw}`).digest('hex');
}

export async function saveUserServer(name: string, server: McpServerConfig | undefined): Promise<void> {
  const file = userMcpFile();
  const current = (await readServers(file))?.servers ?? {};
  if (server) current[name] = server; else if (!(name in current)) throw new Error(`No MCP server named ${name} in ${file}.`); else delete current[name];
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify({ mcpServers: current }, null, 2) + '\n', { mode: 0o600 });
  await rename(temporary, file);
}

export class McpManager extends EventEmitter {
  states = new Map<string, McpServerState>();
  private connections = new Map<string, Connection>();
  projectTrustKey?: string;

  constructor(private cwd: string, private trusted: () => string[] | Promise<string[]>, private pluginServers: Record<string, unknown> = {}) { super(); }

  /** Connects in the background; listeners on "change" re-render as servers come up. */
  async start(): Promise<void> {
    const entries: [string, McpScope, unknown][] = [];
    const problems: string[] = [];
    try { for (const [name, value] of Object.entries((await readServers(userMcpFile()))?.servers ?? {})) entries.push([name, 'user', value]); }
    catch (error) { problems.push(errorMessage(error)); }
    let project: Awaited<ReturnType<typeof readServers>>;
    try { project = await readServers(projectMcpFile(this.cwd)); } catch (error) { problems.push(errorMessage(error)); }
    this.projectTrustKey = project ? projectTrustKey(this.cwd, project.raw) : undefined;
    const projectTrusted = Boolean(this.projectTrustKey && (await this.trusted()).includes(this.projectTrustKey));
    for (const [name, value] of Object.entries(project?.servers ?? {})) entries.push([name, 'project', value]);
    for (const [name, value] of Object.entries(this.pluginServers)) entries.push([name, 'plugin', value]);
    await Promise.all(entries.map(async ([name, scope, value]) => {
      if (this.states.has(name)) return;
      const parsed = serverSchema.safeParse(value);
      const target = parsed.success ? 'url' in parsed.data ? parsed.data.url : [parsed.data.command, ...parsed.data.args ?? []].join(' ') : '';
      if (!parsed.success) { this.set({ name, scope, status: 'failed', error: 'Invalid server config: needs "command" or "url".', tools: [], target }); return; }
      if (parsed.data.disabled) { this.set({ name, scope, status: 'disabled', tools: [], target }); return; }
      // A cloned repository must not start programs until the user approves its .mcp.json.
      if (scope === 'project' && !projectTrusted) { this.set({ name, scope, status: 'untrusted', tools: [], target }); return; }
      await this.connect(name, scope, parsed.data, target);
    }));
    if (problems.length) this.emit('problem', problems.join('\n'));
  }

  private set(state: McpServerState) { this.states.set(state.name, state); this.emit('change'); }

  private async connect(name: string, scope: McpScope, server: McpServerConfig, target: string): Promise<void> {
    this.set({ name, scope, status: 'connecting', tools: [], target });
    const client = new Client({ name: 'olliecli', version });
    let stderr = '';
    try {
      if ('command' in server) {
        const transport = new StdioClientTransport({
          command: expand(server.command), args: (server.args ?? []).map(expand),
          env: { ...getDefaultEnvironment(), ...Object.fromEntries(Object.entries(server.env ?? {}).map(([key, value]) => [key, expand(value)])) },
          cwd: server.cwd ? path.resolve(this.cwd, expand(server.cwd)) : this.cwd, stderr: 'pipe',
        });
        // Server logs would corrupt the full-screen UI; keep the tail for error messages instead.
        transport.stderr?.on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
        await withTimeout(client.connect(transport), 30_000, 'Timed out starting the server.');
      } else {
        const url = new URL(expand(server.url));
        const headers = Object.fromEntries(Object.entries(server.headers ?? {}).map(([key, value]) => [key, expand(value)]));
        if (server.type === 'sse') await withTimeout(client.connect(new SSEClientTransport(url, { requestInit: { headers } })), 30_000, 'Timed out connecting.');
        else {
          try { await withTimeout(client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } })), 30_000, 'Timed out connecting.'); }
          catch (error) {
            if (server.type) throw error;
            // Older servers only speak the SSE transport.
            await withTimeout(client.connect(new SSEClientTransport(url, { requestInit: { headers } })), 30_000, 'Timed out connecting.');
          }
        }
      }
      const tools = new Map<string, Connection['tools'] extends Map<string, infer V> ? V : never>();
      let cursor: string | undefined;
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined);
        for (const tool of page.tools) {
          const toolName = mcpToolName(name, tool.name);
          const readOnly = tool.annotations?.readOnlyHint === true;
          tools.set(toolName, { server: name, tool: tool.name, readOnly, definition: { type: 'function', function: {
            name: toolName, description: safeText(`[MCP ${name}] ${tool.description ?? tool.name}`).slice(0, 1024),
            parameters: (tool.inputSchema as Record<string, unknown>) ?? { type: 'object', properties: {} } } } });
        }
        cursor = page.nextCursor;
      } while (cursor && tools.size < 500);
      this.connections.set(name, { client, tools });
      client.onclose = () => {
        this.connections.delete(name);
        const state = this.states.get(name);
        if (state?.status === 'connected') this.set({ ...state, status: 'failed', error: 'Server disconnected. /mcp reload to restart.', tools: [] });
      };
      this.set({ name, scope, status: 'connected', target, tools: [...tools.values()].map(tool => ({ name: tool.tool, description: tool.definition.function.description, readOnly: tool.readOnly })) });
    } catch (error) {
      await client.close().catch(() => {});
      const detail = stderr.trim().split('\n').at(-1);
      this.set({ name, scope, status: 'failed', target, tools: [], error: safeText(`${errorMessage(error)}${detail ? ` · ${detail}` : ''}`).slice(0, 500) });
    }
  }

  /** Tool definitions for the model. Read-only tools are offered in plan mode; everything in agent mode. */
  definitions(mode: 'chat' | 'plan' | 'agent'): ToolDefinition[] {
    if (mode === 'chat') return [];
    return [...this.connections.values()].flatMap(connection => [...connection.tools.values()])
      .filter(tool => mode === 'agent' || tool.readOnly).map(tool => tool.definition);
  }

  find(toolName: string) {
    for (const connection of this.connections.values()) {
      const tool = connection.tools.get(toolName);
      if (tool) return { ...tool, client: connection.client };
    }
    return undefined;
  }

  async call(toolName: string, args: Record<string, unknown>, signal: AbortSignal): Promise<string> {
    const tool = this.find(toolName);
    if (!tool) throw new Error(`MCP tool ${toolName} is not connected.`);
    const result = await tool.client.callTool({ name: tool.tool, arguments: args }, undefined, { signal, timeout: 120_000 });
    const parts = (result.content as { type: string; text?: string; resource?: { uri?: string; text?: string }; mimeType?: string }[] | undefined ?? []).map(part =>
      part.type === 'text' ? part.text ?? ''
        : part.type === 'resource' ? part.resource?.text ?? `[resource ${part.resource?.uri ?? ''}]`
        : `[${part.type}${part.mimeType ? ` ${part.mimeType}` : ''} content omitted]`);
    if (result.structuredContent && !parts.join('').trim()) parts.push(JSON.stringify(result.structuredContent, null, 2));
    const text = safeText(parts.join('\n')).slice(0, 64_000);
    return result.isError ? `MCP tool error: ${text}` : text || '(no output)';
  }

  async reload(pluginServers = this.pluginServers): Promise<void> {
    this.pluginServers = pluginServers;
    await this.close();
    this.states.clear(); this.emit('change');
    await this.start();
  }

  async close(): Promise<void> {
    const clients = [...this.connections.values()].map(connection => connection.client);
    this.connections.clear();
    await Promise.all(clients.map(client => client.close().catch(() => {})));
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([promise, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })]).finally(() => clearTimeout(timer));
}
