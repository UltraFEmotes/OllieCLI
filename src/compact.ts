import { streamChat } from './provider.js';
import { estimateTokens } from './text.js';
import type { Config, Message } from './types.js';

// Images are billed by size class, not by their base64 length; count each as a typical image.
const IMAGE_TOKENS = 1500;

export function contextTokens(messages: Message[]): number {
  let images = 0;
  const text = JSON.stringify(messages, (key, value: unknown) => { if (key === 'images' && Array.isArray(value)) { images += value.length; return undefined; } return value; });
  return estimateTokens(text) + images * IMAGE_TOKENS;
}

/** Compaction starts at 80% of the configured context window, leaving room for the next answer. */
export function needsCompaction(config: Config, messages: Message[], systemPrompt = ''): boolean {
  return config.autoCompact && messages.length > 4 && contextTokens(messages) + estimateTokens(systemPrompt) > config.contextWindow * 0.8;
}

export function isContextError(message: string): boolean {
  return /context (length|window)|maximum context|too many tokens|token limit|prompt is too long|reduce the length|exceeds? the (model'?s? )?(maximum|limit)/i.test(message);
}

const summaryPrompt = `You compress a coding-assistant conversation so work can continue in a fresh context. Write a precise summary that another assistant can continue from without the original messages. Include:
1. The user's goals and explicit instructions or preferences (quote exact requirements).
2. Key decisions, findings, and facts discovered (file paths, function names, commands, errors and their fixes).
3. Files created or changed and what changed in each.
4. Current state: what is done, what is in progress, and the immediate next step.
Be specific and concise. Use Markdown headings and bullet points. Do not add commentary about the summary itself.`;

/** Where the kept tail starts: a user message, so tool calls and their results are never split. */
function tailStart(messages: Message[], budget: number): number {
  const users = messages.flatMap((message, index) => message.role === 'user' ? [index] : []);
  for (const index of users.slice(-3)) if (contextTokens(messages.slice(index)) <= budget) return index;
  return users.at(-1) ?? messages.length;
}

export async function compactMessages(config: Config, messages: Message[], signal: AbortSignal, focus = ''): Promise<{ messages: Message[]; before: number; after: number }> {
  const before = contextTokens(messages);
  const keepFrom = Math.max(1, tailStart(messages, config.contextWindow * 0.25));
  const older = messages.slice(0, keepFrom);
  if (!older.length) throw new Error('Nothing to compact yet.');
  // Tool output dominates long agent sessions; trim each result so the summary request itself fits.
  const transcript = older.map(message => {
    const content = message.role === 'tool' && message.content.length > 4000 ? `${message.content.slice(0, 4000)}\n[tool output trimmed]` : message.content;
    const calls = message.tool_calls?.map(call => `→ ${call.function.name}(${call.function.arguments.slice(0, 1500)})`).join('\n') ?? '';
    return `### ${message.role}\n${content}${message.images?.length ? `\n[${message.images.length} image(s) attached]` : ''}${calls ? `\n${calls}` : ''}`;
  }).join('\n\n');
  const budget = Math.floor(config.contextWindow * 0.6 * 4);
  const request: Message[] = [
    { role: 'system', content: summaryPrompt },
    { role: 'user', content: `${transcript.length > budget ? `[earliest part omitted]\n${transcript.slice(-budget)}` : transcript}\n\n---\nSummarize the conversation above.${focus ? ` Focus especially on: ${focus}` : ''}` },
  ];
  let summary = '';
  for await (const event of streamChat({ ...config, effort: 'auto' }, request, [], signal)) if (event.type === 'text') summary += event.text;
  if (!summary.trim()) throw new Error('The model returned an empty summary; the conversation was left unchanged.');
  const compacted: Message[] = [
    { role: 'user', content: `[Earlier conversation compacted to save context]\n\n${summary.trim()}` },
    { role: 'assistant', content: 'Understood. I have the summary of our earlier work and will continue from it.' },
    ...messages.slice(keepFrom),
  ];
  return { messages: compacted, before, after: contextTokens(compacted) };
}
