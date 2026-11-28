import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { streamChat } from './provider.js';
import { executeTool, shellDescription, toolDefinitions } from './tools.js';
import { errorMessage, estimateTokens } from './text.js';
import { toolPhase, toolTarget } from './tool-preview.js';
import { compactMessages, isContextError, needsCompaction } from './compact.js';
import { runtimeInstructions, type Runtime } from './runtime.js';
import type { Approval, AskUser, Config, Entry, LiveTurn, Message, Session, StreamEvent, ToolCall, TurnMetrics, Usage } from './types.js';

export interface TurnOptions {
  config: Config;
  session: Session;
  prompt: string;
  displayPrompt?: string;
  signal: AbortSignal;
  demo?: boolean;
  onEntry: (entry: Entry) => void;
  onLive: (live: LiveTurn | undefined) => void;
  approve: (approval: Approval) => Promise<boolean>;
  runtime?: Runtime;
  /** Image data URLs to send with the prompt. */
  images?: string[];
  /** Interactive question prompt; omitted in headless runs. */
  ask?: AskUser;
}

async function* demoStream(prompt: string, signal: AbortSignal): AsyncGenerator<StreamEvent> {
  const reasoning = 'This is the local interface preview. No model or network request is running. Testing the reasoning animation, elapsed timer, and live output counter.';
  for (const part of reasoning.match(/.{1,13}/g) || []) {
    await pause(65, undefined, { signal });
    yield { type: 'reasoning', text: part };
  }
  await pause(550, undefined, { signal });
  const answer = `## A little more possibility.\n\nWelcome to **OllieChat AI**. This is a local preview of the terminal experience.\n\nYou said: ${prompt.slice(0, 180)}\n\n- Type **/models** to search and switch models.\n- Set **/effort high** for a reasoning-capable model.\n- Use **/mode plan** to let the model read your workspace.\n- Attach a file with **/add src/index.ts**.\n- Switch to **/mode agent** for coding tools with approval.\n\n\`\`\`typescript\nconst possibilities = await ollie.chat(idea);\n\`\`\`\n\nYour sessions save automatically. Pick up where you left off with **/sessions**.\n\n*Preview metrics are estimates. Restart without --demo for real answers.*`;
  for (const part of answer.match(/[\s\S]{1,9}/g) || []) {
    await pause(22, undefined, { signal });
    yield { type: 'text', text: part };
  }
  yield { type: 'finish', reason: 'stop' };
}

export async function runTurn(options: TurnOptions): Promise<{ status: 'complete' | 'cancelled' | 'error'; error?: string }> {
  const { config, session, signal, onLive, onEntry, approve } = options;
  const startedAt = performance.now();
  const user: Entry = { id: randomUUID(), kind: 'user', text: options.displayPrompt ?? options.prompt };
  session.messages.push({ role: 'user', content: options.prompt, ...(options.images?.length ? { images: options.images } : {}) });
  session.entries.push(user); onEntry(user);
  if (session.title === 'New conversation') session.title = (options.displayPrompt ?? options.prompt).replace(/\s+/g, ' ').slice(0, 70);
  session.model = options.demo ? 'local-preview' : config.connection.model;
  const total: Usage = { input: 0, output: 0, reasoning: 0, cached: 0, estimated: false };
  let text = '';
  let reasoning = '';
  let phase = 'Waiting for model';
  let thinkingMs = 0;
  let roundStart = startedAt;
  let roundFirstText: number | undefined;
  let firstTokenMs: number | undefined;
  let roundActive = false;
  let roundText = '';
  let roundReasoning = '';
  let roundUsage: Usage | undefined;
  let roundInput = 0;
  let calls = new Map<number, ToolCall>();
  let roundMessageCommitted = false;
  let liveTool: LiveTurn['tool'];

  const currentUsage = (): Usage => roundActive ? {
    input: total.input + (roundUsage?.input ?? roundInput),
    output: total.output + (roundUsage?.output ?? estimateTokens(roundText + roundReasoning + [...calls.values()].map(call => call.function.arguments).join(''))),
    reasoning: total.reasoning + (roundUsage?.reasoning ?? estimateTokens(roundReasoning)),
    cached: total.cached + (roundUsage?.cached ?? 0),
    estimated: total.estimated || !roundUsage,
  } : { ...total };

  const metrics = (): TurnMetrics => ({ ...currentUsage(), elapsedMs: performance.now() - startedAt,
    thinkingMs: thinkingMs + (roundActive ? (roundFirstText ?? performance.now()) - roundStart : 0), firstTokenMs });
  const publish = () => onLive({ text, reasoning, phase, metrics: metrics(), tool: liveTool });
  const timer = setInterval(publish, 90);
  // Live updates alone must never keep the process running (for example a turn waiting on a closed stream).
  timer.unref();
  const addEntry = (entry: Entry) => { session.entries.push(entry); onEntry(entry); };
  const commitRound = () => {
    if (!roundActive) return;
    const usage = currentUsage();
    Object.assign(total, usage);
    thinkingMs += (roundFirstText ?? performance.now()) - roundStart;
    roundActive = false;
  };
  const commitText = (status: 'complete' | 'cancelled' | 'error') => {
    if (text || reasoning) {
      addEntry({ id: randomUUID(), kind: 'assistant', text, reasoning, metrics: metrics(), status });
      text = ''; reasoning = '';
    }
  };
  const modeInstructions = {
    chat: 'Chat mode: no tools or automatic workspace access are available. Do not call tools. You can use files explicitly attached in user messages. For workspace reads, explain that the user can run /mode plan, or attach a file with /add PATH. For editing and shell commands, suggest /mode agent.',
    plan: 'Plan mode: read-only tools are available: list_files, read_file, search_files, web_search, web_fetch, todo_write, ask_user, and any read-only MCP tools. Investigate, ask the user about open decisions with ask_user, then present a concrete step-by-step plan. Do not claim you can edit files or execute shell commands in this mode; the user can press Shift+Tab to switch to agent mode.',
    agent: 'Agent mode: you are an autonomous coding agent. Inspect the workspace, make edits, run commands, search the web, and verify your work (run tests or the build when relevant). For multi-step tasks, keep a task list with todo_write. If a request is ambiguous or needs a decision only the user can make, ask with ask_user (batch related questions in one call) instead of guessing; otherwise keep working without checking in. Prefer replace_text for small edits to existing files. File writes, shell commands, and non-read-only MCP tools may require user approval; a declined request must not be retried. Use only functions present in the tools parameter.',
  }[config.mode];
  const extra = options.runtime ? runtimeInstructions(options.runtime) : '';
  const runtimePrompt = `${config.systemPrompt}${extra ? `\n\n${extra}` : ''}\n\nRuntime information supplied by OllieChat AI:\nSelected model ID: ${JSON.stringify(config.connection.model)}\nWorkspace: ${JSON.stringify(session.cwd)}\n${config.mode === 'agent' ? `${shellDescription()}\n` : ''}${modeInstructions}\nIf asked which model powers you, report the selected model ID above. Do not guess a different model identity from training or earlier assistant messages. An endpoint model ID can be an alias; do not claim to have independently verified its underlying weights.`;
  let compacted = false;
  const compact = async (reason: string) => {
    phase = 'Compacting conversation'; publish();
    const result = await compactMessages(config, session.messages, signal);
    session.messages = result.messages; compacted = true;
    addEntry({ id: randomUUID(), kind: 'notice', text: `Context compacted (${reason}): ~${Math.round(result.before / 1000)}k → ~${Math.round(result.after / 1000)}k tokens. Earlier messages are summarized for the model; your transcript is unchanged.` });
  };
  try {
    for (let round = 0; round < 40; round++) {
      signal.throwIfAborted();
      if (!options.demo && !compacted && needsCompaction(config, session.messages, runtimePrompt)) await compact('auto');
      roundStart = performance.now(); roundFirstText = undefined; roundText = ''; roundReasoning = ''; roundUsage = undefined; calls = new Map(); roundMessageCommitted = false; liveTool = undefined;
      const messages: Message[] = [{ role: 'system', content: runtimePrompt }, ...session.messages];
      roundInput = estimateTokens(JSON.stringify(messages));
      roundActive = true; phase = options.demo ? 'Preview · simulating reasoning' : 'Waiting for model'; publish();
      const stream = options.demo ? demoStream(options.prompt, signal) : streamChat(config, messages, toolDefinitions(config.mode, options.runtime), signal);
      let finishReason = '';
      try {
      for await (const event of stream) {
        signal.throwIfAborted();
        if (event.type === 'text') {
          roundFirstText ??= performance.now(); firstTokenMs ??= performance.now() - startedAt;
          phase = options.demo ? 'Preview · streaming' : 'Writing';
          roundText += event.text; text += event.text;
        } else if (event.type === 'reasoning') {
          phase = options.demo ? 'Preview · simulating reasoning' : 'Thinking';
          roundReasoning += event.text; reasoning += event.text;
        } else if (event.type === 'usage') roundUsage = event.usage;
        else if (event.type === 'finish') finishReason = event.reason;
        else if (event.type === 'tool') {
          const call = calls.get(event.index) ?? { id: '', type: 'function' as const, function: { name: '', arguments: '' } };
          if (event.id) call.id = event.id;
          if (event.name) call.function.name += event.name;
          if (event.arguments) call.function.arguments += event.arguments;
          calls.set(event.index, call); phase = toolPhase(call.function.name, call.function.arguments);
          liveTool = { name: call.function.name, arguments: call.function.arguments };
        }
        publish();
      }
      } catch (error) {
        // A context-length rejection before any output: compact once and repeat the round.
        if (options.demo || compacted || roundText || calls.size || !isContextError(errorMessage(error))) throw error;
        roundActive = false;
        await compact('context limit reached');
        round--; continue;
      }
      commitRound(); liveTool = undefined;
      const toolCalls = [...calls.values()];
      if (toolCalls.length && config.mode === 'chat') throw new Error('The model requested a tool while Chat mode has tools disabled. Run /mode plan for workspace reads or /mode agent for editing and commands, then /retry.');
      if (toolCalls.some(call => !call.id || !call.function.name)) throw new Error('Provider returned an incomplete tool call.');
      session.messages.push({ role: 'assistant', content: roundText, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) });
      roundMessageCommitted = true;
      if (!toolCalls.length) {
        if (finishReason === 'length') addEntry({ id: randomUUID(), kind: 'notice', text: 'The provider reached its output limit. Ask it to continue.' });
        if (!text && !reasoning) throw new Error('The model returned an empty answer. Choose another model or adjust /effort.');
        commitText('complete');
        return { status: 'complete' };
      }
      commitText('complete');
      for (const call of toolCalls) {
        const target = toolTarget(call.function.name, call.function.arguments);
        phase = `Running ${call.function.name}${target ? ` ${target}` : ''}`; publish();
        const result = signal.aborted ? 'Cancelled before execution.' : await executeTool(call.function.name, call.function.arguments, { cwd: session.cwd, mode: config.mode, signal, approve, session, runtime: options.runtime, ask: options.ask });
        session.messages.push({ role: 'tool', tool_call_id: call.id, content: result });
        addEntry({ id: randomUUID(), kind: 'tool', text: `${call.function.name}${target ? ` ${target.slice(0, 120)}` : ''}\n${result}` });
      }
      signal.throwIfAborted();
    }
    throw new Error('Stopped after 40 tool rounds. Review the results and send "continue" to keep going.');
  } catch (error) {
    commitRound();
    const cancelled = signal.aborted;
    const message = cancelled ? 'Response stopped. Partial output was kept.' : errorMessage(error);
    // An interrupted tool-call delta is never inserted into the API conversation.
    if (roundText && !roundMessageCommitted) session.messages.push({ role: 'assistant', content: roundText });
    commitText(cancelled ? 'cancelled' : 'error');
    addEntry({ id: randomUUID(), kind: 'notice', text: message, status: cancelled ? 'cancelled' : 'error' });
    return { status: cancelled ? 'cancelled' : 'error', error: message };
  } finally { clearInterval(timer); onLive(undefined); }
}
