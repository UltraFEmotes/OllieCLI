import type { Config, Message, Model, StreamEvent, ToolDefinition, Usage } from './types.js';
import { safeText } from './text.js';
import { version } from './version.js';

export const ollieApi = 'https://olliechat.onyx-2f0t.workers.dev/v1';

// OLLIECHAT_API_URL exists only so tests can point at a local mock server.
export function apiUrl(route: string): string {
  return `${(process.env.OLLIECHAT_API_URL || ollieApi).replace(/\/+$/, '')}/${route}`;
}

function headers(config: Config): Record<string, string> {
  return { 'Content-Type': 'application/json', 'User-Agent': `olliecli/${version}`, 'X-Ollie-Client-Id': config.clientId };
}

function toolChoiceHint(message: string, toolsEnabled: boolean): string {
  if (!/tool[_ ]choice.{0,30}none.{0,50}(called|call|tool)|tool.{0,20}called.{0,50}none/i.test(message)) return '';
  return toolsEnabled
    ? ' This request enabled tool_choice: auto. Check that your provider supports tool calling for this model and has its tool parser configured.'
    : ' Chat mode disables workspace tools. Run /mode plan for file reads or /mode agent for editing and commands, then /retry.';
}

async function checkResponse(response: Response, toolsEnabled = false): Promise<void> {
  if (response.ok) return;
  let description = (await response.text()).slice(0, 2000);
  try { const payload = JSON.parse(description); description = payload.error?.message || payload.message || description; } catch { /* Plain-text errors are valid. */ }
  const retryAfter = response.headers.get('retry-after');
  const hint = toolChoiceHint(description, toolsEnabled) || (response.status === 429 ? ` OllieChat is busy${retryAfter ? `; try again in ${retryAfter}s` : ''}. /retry when ready, or pick a less busy model with /models.`
    : response.status === 404 ? ' Choose an available model with /models.'
    : response.status === 400 && /image|vision|multimodal|image_url/i.test(description) ? ' This model may not accept images; choose one marked "vision" in /models.'
    : response.status === 400 ? ' Try /effort auto or /usage off if this model rejects optional parameters.' : '');
  throw new Error(`OllieChat returned ${response.status}: ${safeText(description)}${hint}`);
}

export async function listModels(config: Config, signal?: AbortSignal): Promise<Model[]> {
  const response = await fetch(apiUrl('models'), {
    headers: headers(config), signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]),
  });
  await checkResponse(response);
  const payload = await response.json() as { data?: { id?: string; name?: string; modality?: string; tools?: boolean; vision?: boolean }[] };
  if (!Array.isArray(payload.data)) throw new Error('OllieChat did not return a model list. Try again shortly.');
  // Image, video, voice, and embedding models are not usable from a chat terminal.
  return payload.data.filter(item => typeof item.id === 'string' && (!item.modality || item.modality === 'chat'))
    .map(item => ({ id: item.id!, name: item.name, tools: item.tools, vision: item.vision })).sort((a, b) => a.id.localeCompare(b.id));
}

export async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let lines: string[] = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      if (buffer.length + lines.reduce((sum, line) => sum + line.length, 0) > 4_000_000) throw new Error('Provider sent an oversized streaming event.');
      let newline: number;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        if (!line) {
          if (lines.length) yield lines.join('\n');
          lines = [];
        } else if (line.startsWith('data:')) lines.push(line.slice(5).replace(/^ /, ''));
      }
      if (done) {
        if (buffer.startsWith('data:')) lines.push(buffer.slice(5).replace(/^ /, '').replace(/\r$/, ''));
        if (lines.length) yield lines.join('\n');
        break;
      }
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

function usageFrom(value: Record<string, any>): Usage {
  return { input: value.prompt_tokens ?? 0, output: value.completion_tokens ?? 0,
    reasoning: value.completion_tokens_details?.reasoning_tokens ?? 0,
    cached: value.prompt_tokens_details?.cached_tokens ?? 0, estimated: false };
}

function* chunkEvents(payload: Record<string, any>, nonStreaming = false, toolsEnabled = false): Generator<StreamEvent> {
  if (payload.error) {
    const message = String(payload.error.message || JSON.stringify(payload.error));
    throw new Error(safeText(message + toolChoiceHint(message, toolsEnabled)));
  }
  if (payload.usage) yield { type: 'usage', usage: usageFrom(payload.usage) };
  const choice = payload.choices?.[0];
  const delta = (nonStreaming ? choice?.message : choice?.delta) || {};
  const reasoning = delta.reasoning_content || delta.reasoning;
  if (typeof reasoning === 'string') yield { type: 'reasoning', text: safeText(reasoning) };
  if (typeof delta.content === 'string' && delta.content) yield { type: 'text', text: safeText(delta.content) };
  if (delta.refusal) yield { type: 'text', text: safeText(delta.refusal) };
  for (const [index, call] of (delta.tool_calls || []).entries()) {
    yield { type: 'tool', index: call.index ?? index, id: call.id, name: call.function?.name, arguments: call.function?.arguments };
  }
  if (choice?.finish_reason) yield { type: 'finish', reason: choice.finish_reason };
}

// Messages with images use the multi-part content format; everything else is sent unchanged.
function toApiMessage({ images, ...message }: Message): Record<string, unknown> {
  if (!images?.length) return message;
  return { ...message, content: [{ type: 'text', text: message.content }, ...images.map(url => ({ type: 'image_url', image_url: { url } }))] };
}

export async function* streamChat(config: Config, messages: Message[], tools: ToolDefinition[], signal: AbortSignal): AsyncGenerator<StreamEvent> {
  if (!config.connection.model) throw new Error('Choose a model with /models or /model MODEL_ID first.');
  const response = await fetch(apiUrl('chat/completions'), {
    method: 'POST', headers: headers(config), signal: AbortSignal.any([signal, AbortSignal.timeout(600_000)]),
    body: JSON.stringify({
      model: config.connection.model, messages: messages.map(toApiMessage), stream: true,
      ...(config.connection.streamUsage ? { stream_options: { include_usage: true } } : {}),
      ...(config.effort === 'auto' ? {} : { reasoning_effort: config.effort }),
      ...(tools.length ? { tools, tool_choice: 'auto' } : { tool_choice: 'none' }),
    }),
  });
  await checkResponse(response, tools.length > 0);
  if (response.headers.get('content-type')?.includes('application/json')) {
    yield* chunkEvents(await response.json() as Record<string, any>, true, tools.length > 0);
    return;
  }
  if (!response.body) throw new Error('Provider returned no response body.');
  let finished = false;
  for await (const event of sseData(response.body)) {
    if (event.trim() === '[DONE]') { finished = true; break; }
    let payload: Record<string, any>;
    try { payload = JSON.parse(event); }
    catch { throw new Error('Provider sent malformed streaming JSON. The partial response has been kept.'); }
    for (const parsed of chunkEvents(payload, false, tools.length > 0)) {
      if (parsed.type === 'finish') finished = true;
      yield parsed;
    }
  }
  signal.throwIfAborted();
  if (!finished) throw new Error('The provider stream ended unexpectedly. The partial response has been kept.');
}
