export const efforts = ['auto', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = typeof efforts[number];
export type Mode = 'chat' | 'plan' | 'agent';

export interface Connection {
  model: string;
  streamUsage: boolean;
}

export interface Config {
  version: 2;
  connection: Connection;
  effort: Effort;
  mode: Mode;
  systemPrompt: string;
  clientId: string;
  sidebar: boolean;
  autoCompact: boolean;
  contextWindow: number;
  /** Hashes of project .mcp.json files the user has approved. */
  trustedMcp: string[];
  disabledPlugins: string[];
}

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface Message {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  /** Image data URLs attached to a user message; sent as OpenAI image_url parts. */
  images?: string[];
}

export interface Usage {
  input: number;
  output: number;
  reasoning: number;
  cached: number;
  estimated: boolean;
}

export interface TurnMetrics extends Usage {
  elapsedMs: number;
  thinkingMs: number;
  firstTokenMs?: number;
}

export interface Entry {
  id: string;
  kind: 'user' | 'assistant' | 'notice' | 'tool';
  text: string;
  reasoning?: string;
  metrics?: TurnMetrics;
  status?: 'complete' | 'cancelled' | 'error';
}

export interface Session {
  version: 1;
  id: string;
  title: string;
  cwd: string;
  createdAt: string;
  updatedAt: string;
  model: string;
  messages: Message[];
  entries: Entry[];
  todos?: Todo[];
}

export interface Todo {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
}

export interface Model {
  id: string;
  name?: string;
  tools?: boolean;
  vision?: boolean;
}

export type StreamEvent =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'usage'; usage: Usage }
  | { type: 'tool'; index: number; id?: string; name?: string; arguments?: string }
  | { type: 'finish'; reason: string };

export interface ToolDefinition {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface Question {
  question: string;
  /** Short tab label, e.g. "Database". */
  header?: string;
  options: { label: string; description?: string }[];
  multiSelect: boolean;
}

/** Answers in question order; undefined when the user dismissed the questions. */
export type AskUser = (questions: Question[]) => Promise<string[] | undefined>;

export interface Approval {
  name: string;
  summary: string;
  preview: string;
  /** Preview lines prefixed with "+ ", "- ", or "  " are rendered as a diff. */
  diff?: boolean;
}

export interface LiveTurn {
  text: string;
  reasoning: string;
  phase: string;
  metrics: TurnMetrics;
  /** The tool call whose arguments are currently streaming. */
  tool?: { name: string; arguments: string };
}
