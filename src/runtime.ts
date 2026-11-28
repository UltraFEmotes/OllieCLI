import { readSkill, type Extensions } from './extensions.js';
import type { McpManager } from './mcp.js';
import type { Mode, ToolDefinition } from './types.js';

/** Everything loaded from AGENTS.md, skills, plugins, and MCP servers for one workspace. */
export interface Runtime {
  extensions: Extensions;
  mcp?: McpManager;
}

export const emptyRuntime: Runtime = { extensions: { instructions: [], skills: [], commands: [], plugins: [], pluginMcp: {} } };

export function runtimeInstructions(runtime: Runtime): string {
  const sections: string[] = [];
  const { instructions, skills } = runtime.extensions;
  if (instructions.length) {
    sections.push(`Project instructions (AGENTS.md). Follow them; deeper folders take precedence over parent and user-level files:\n${
      instructions.map(file => `<instructions path=${JSON.stringify(file.path)}>\n${file.content.trim()}\n</instructions>`).join('\n')}`);
  }
  if (skills.length) {
    sections.push(`Skills are packaged instructions for specific tasks. When a request matches a skill's description, call use_skill with its name before starting, then follow it:\n${
      skills.slice(0, 100).map(skill => `- ${skill.name}: ${skill.description}`).join('\n')}`);
  }
  return sections.join('\n\n');
}

export function runtimeTools(runtime: Runtime, mode: Mode): ToolDefinition[] {
  if (mode === 'chat') return [];
  const tools: ToolDefinition[] = [];
  if (runtime.extensions.skills.length) tools.push({ type: 'function', function: {
    name: 'use_skill', description: 'Load a skill\'s instructions (SKILL.md) and its list of bundled files, or read one bundled file with "file".',
    parameters: { type: 'object', properties: { name: { type: 'string', enum: runtime.extensions.skills.map(skill => skill.name) }, file: { type: 'string', description: 'Optional bundled file path from the skill listing' } }, required: ['name'], additionalProperties: false },
  } });
  return [...tools, ...runtime.mcp?.definitions(mode) ?? []];
}

export async function useSkill(runtime: Runtime, args: Record<string, unknown>): Promise<string> {
  const skill = runtime.extensions.skills.find(item => item.name === args.name);
  if (!skill) throw new Error(`Unknown skill ${String(args.name)}. Available: ${runtime.extensions.skills.map(item => item.name).join(', ')}`);
  return readSkill(skill, typeof args.file === 'string' && args.file ? args.file : undefined);
}
