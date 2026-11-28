import { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useApp, useInput, usePaste, useStdout, useWindowSize, type DOMElement } from 'ink';
import { randomUUID } from 'node:crypto';
import { appendFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { commands, matchingCommands, parseCommand, type CommandInfo } from '../commands.js';
import { runTurn } from '../engine.js';
import { apiUrl, listModels } from '../provider.js';
import { exportMarkdown, listSessions, loadSession, newSession, saveConfig, saveSession, storeDirectory } from '../store.js';
import { attachFile, workspacePath } from '../tools.js';
import { count, duration, errorMessage, estimateTokens, graphemes, safeText } from '../text.js';
import { efforts, type Approval, type Config, type Entry, type LiveTurn, type Mode, type Question, type Session } from '../types.js';
import { QuestionPanel } from './questions.js';
import { clipboardImage, copyText, dataUrl, imageFromPath, type ImageData } from '../clipboard.js';
import { expandCommand, gitBranch, installPlugin, loadExtensions, readSkill, removePlugin } from '../extensions.js';
import { emptyRuntime, runtimeInstructions, type Runtime } from '../runtime.js';
import { compactMessages, contextTokens } from '../compact.js';
import { Brand, Metrics, Orbit, Transcript, Welcome, diffKind, lineColor, transcriptLines, wrapLine } from './components.js';
import { Picker, type Choice } from './picker.js';
import { theme as t } from './theme.js';
import { ComposerLines, composerLayout } from './composer.js';
import type { SessionExit } from '../session-output.js';
import { version } from '../version.js';
import { mouse, type Point } from './mouse.js';
import { Selection } from './selection.js';
import { Clickable, dispatchClick } from './clickable.js';
import { Sidebar, contextColor, modeStyle, sidebarWidth } from './sidebar.js';

type Modal = { kind: 'picker'; title: string; items: Choice[]; query?: string; select: (value: string) => void };
interface Attachment { path: string; content: string }
interface Draft { text: string; attachments: Attachment[] }
// Long pastes and images live outside the composer text and are referenced by these tokens.
const tokenPattern = /\[(?:Pasted text #(\d+)[^\]]*|Image #(\d+))\]/g;
const tokenAtEnd = /\[(?:Pasted text #\d+[^\]]*|Image #\d+)\]$/;
const imagePathPattern = /\.(png|jpe?g|gif|webp)['"]?\s*$/i;
const modeOrder: Mode[] = ['agent', 'plan', 'chat'];

const initPrompt = `Create or improve an AGENTS.md file at the root of this workspace. It gives AI coding agents the context they need to work in this repository.

1. Explore first: list the top-level files, read the README, package/build manifests, CI config, and a few representative source files.
2. Then write AGENTS.md covering, concisely and specifically:
   - What the project is and how the code is organized (key directories and entry points).
   - Exact commands to install, build, run, lint, and test (including running a single test).
   - Code style and conventions actually used in this codebase.
   - Anything non-obvious: gotchas, required environment, generated files not to edit.
3. If AGENTS.md already exists, improve it rather than replacing useful content.
Keep it under about 150 lines. Do not invent commands you have not verified exist.`;

export function App({ initialConfig, initialSession, initialDemo = false, initialSkipPermissions = false, runtime = emptyRuntime }: {
  initialConfig: Config; initialSession: Session; initialDemo?: boolean; initialSkipPermissions?: boolean; runtime?: Runtime;
}) {
  const { exit } = useApp();
  const { columns = 80, rows = 30 } = useWindowSize();
  const width = Math.max(20, columns - 4);
  const [config, setConfig] = useState(initialConfig);
  const [session, setSession] = useState(initialSession);
  const [entries, setEntries] = useState(initialSession.entries.slice());
  const [demo] = useState(initialDemo);
  const [skipPermissions, setSkipPermissions] = useState(initialSkipPermissions);
  const skipRef = useRef(initialSkipPermissions);
  const [input, setInput] = useState('');
  const [cursor, setCursor] = useState(0);
  // Pastes can arrive before React re-renders after typing; these always hold the latest composer state.
  const inputRef = useRef('');
  const cursorRef = useRef(0);
  inputRef.current = input; cursorRef.current = cursor;
  const [live, setLive] = useState<LiveTurn>();
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState('');
  const [modal, setModal] = useState<Modal>();
  const [approval, setApproval] = useState<Approval>();
  const [approvalOffset, setApprovalOffset] = useState(0);
  const [asking, setAsking] = useState<{ questions: Question[]; resolve: (answers: string[] | undefined) => void }>();
  const askingRef = useRef<typeof asking>(undefined);
  askingRef.current = asking;
  const [showReasoning, setShowReasoning] = useState(false);
  const [offset, setOffset] = useState(0);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [queued, setQueued] = useState<string[]>([]);
  const [suggestion, setSuggestion] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [flash, setFlash] = useState('');
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [branch, setBranch] = useState<string>();
  const [, setRuntimeVersion] = useState(0);
  const sessionRef = useRef(session);
  const configRef = useRef(config);
  const abortRef = useRef<AbortController | undefined>(undefined);
  const approvalRef = useRef<((value: boolean) => void) | undefined>(undefined);
  const alwaysAllowed = useRef(new Set<string>());
  const runningRef = useRef(false);
  const commandRef = useRef(false);
  const exitingRef = useRef(false);
  const queueRef = useRef<{ prompt: string; display: string; draft?: Draft; images?: string[] }[]>([]);
  const pastesRef = useRef(new Map<string, string>());
  const imagesRef = useRef(new Map<string, string>());
  const tokenCounter = useRef(0);
  const history = useRef(initialSession.entries.filter(entry => entry.kind === 'user').map(entry => entry.text));
  const draft = useRef('');

  const { skills, commands: customCommands, plugins, instructions } = runtime.extensions;
  const servers = runtime.mcp ? [...runtime.mcp.states.values()] : [];
  const extraCommands: CommandInfo[] = [
    ...customCommands.map(item => ({ name: item.name, description: item.description, hint: '[args]', kind: 'custom' as const })),
    ...skills.map(item => ({ name: item.name, description: item.description, hint: '[request]', kind: 'skill' as const })),
  ];
  const suggestions = dismissed ? [] : matchingCommands(input, extraCommands);
  const selected = Math.min(suggestion, Math.max(0, suggestions.length - 1));
  const suggestionRows = Math.min(rows < 30 ? 4 : 6, suggestions.length);
  // Border (2) plus the key-hint line.
  const suggestionHeight = suggestionRows ? suggestionRows + 3 : 0;
  const queueRows = queued.length ? Math.min(3, queued.length) + (queued.length > 3 ? 1 : 0) : 0;
  const sidebarShown = config.sidebar && columns >= 110 && rows >= 24;
  const contentWidth = width - (sidebarShown ? sidebarWidth + 1 : 0);
  const sidebarRef = useRef(sidebarShown);
  sidebarRef.current = sidebarShown;
  const layout = useMemo(() => composerLayout(input, cursor, width - 6), [input, cursor, width]);
  const composerRows = Math.min(4, layout.rows.length);
  const viewportHeight = Math.max(4, rows - 9 - composerRows - suggestionHeight - queueRows);
  const historyLines = useMemo(() => transcriptLines(entries, undefined, contentWidth - 2, showReasoning, expanded), [entries, contentWidth, showReasoning, expanded]);
  const liveLines = useMemo(() => transcriptLines([], live, contentWidth - 2, showReasoning), [live, contentWidth, showReasoning]);
  const lines = useMemo(() => [...historyLines, ...liveLines], [historyLines, liveLines]);
  const scrollMax = Math.max(0, lines.length - viewportHeight);
  // Entries change after every message and tool result; session.messages is mutated in place alongside them.
  const usedContext = useMemo(() => contextTokens(session.messages) + estimateTokens(config.systemPrompt + runtimeInstructions(runtime)),
    [entries, session, config.systemPrompt, runtime.extensions]);
  const changedFiles = useMemo(() => [...new Set(entries.flatMap(entry => {
    if (entry.kind !== 'tool') return [];
    const [header, result] = entry.text.split('\n');
    const match = /^(write_file|replace_text) (.+)$/.exec(header ?? '');
    return match && result?.startsWith('Saved ') ? [match[2]!] : [];
  }))], [entries]);

  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => setFlash(''), 5000);
    return () => clearTimeout(timer);
  }, [flash]);
  const unmountedRef = useRef(false);
  // Closing the app stops the current turn and drops queued follow-ups instead of sending them afterwards.
  useEffect(() => () => { unmountedRef.current = true; queueRef.current = []; abortRef.current?.abort(); approvalRef.current?.(false); askingRef.current?.resolve(undefined); }, []);
  useEffect(() => { void gitBranch(session.cwd).then(setBranch, () => setBranch(undefined)); }, [session.cwd]);
  useEffect(() => {
    const manager = runtime.mcp;
    if (!manager) return;
    const onChange = () => setRuntimeVersion(value => value + 1);
    const onProblem = (message: string) => notice(message, true);
    manager.on('change', onChange); manager.on('problem', onProblem);
    return () => { manager.off('change', onChange); manager.off('problem', onProblem); };
  }, [runtime]);
  const scrollMaxRef = useRef(0);
  scrollMaxRef.current = scrollMax;
  const stdout = useStdout().stdout as NodeJS.WriteStream;
  const selection = useMemo(() => new Selection(stdout), [stdout]);
  const scrollTargetRef = useRef<'approval' | 'transcript' | 'none'>('transcript');
  scrollTargetRef.current = approval ? 'approval' : modal || asking ? 'none' : 'transcript';
  useEffect(() => {
    const onScroll = (direction: -1 | 1) => {
      if (scrollTargetRef.current === 'approval') setApprovalOffset(value => Math.max(0, value + direction * 3));
      else if (scrollTargetRef.current === 'transcript') setOffset(value => Math.max(0, Math.min(scrollMaxRef.current, value - direction * 3)));
    };
    const onClick = (x: number, y: number) => { dispatchClick(x, y); };
    // Dragging highlights text on screen; releasing copies it, like a terminal with copy-on-select.
    const onSelect = (from: Point, to: Point, done: boolean) => {
      // With the side panel open, a selection stays on the side it started on, so copying a reply skips the panel.
      const divider = sidebarRef.current ? stdout.columns - 2 - sidebarWidth : undefined;
      const bounds: [number, number] = divider === undefined ? [0, stdout.columns] : from.x < divider ? [0, divider - 1] : [divider, stdout.columns];
      const text = selection.update(from, to, bounds);
      if (!done) return;
      selection.clear();
      if (!text.trim()) return;
      void copyText(text, stdout).then(copied => setFlash(copied ? `Copied ${count(text.length)} characters` : 'Could not reach the clipboard'));
    };
    mouse.on('scroll', onScroll); mouse.on('click', onClick); mouse.on('select', onSelect);
    return () => { mouse.off('scroll', onScroll); mouse.off('click', onClick); mouse.off('select', onSelect); selection.clear(); };
  }, [selection, stdout]);

  function updateInput(value: string, position = graphemes(value).length) {
    inputRef.current = value; cursorRef.current = position;
    setInput(value); setCursor(position); setDismissed(false); setSuggestion(0);
  }

  function notice(text: string, error = false) {
    const entry: Entry = { id: randomUUID(), kind: 'notice', text, ...(error ? { status: 'error' } : {}) };
    sessionRef.current.entries.push(entry);
    setEntries([...sessionRef.current.entries]); setOffset(0);
  }

  async function updateConfig(next: Config) {
    await saveConfig(next);
    configRef.current = next; setConfig(next);
  }

  async function guarded(task: () => Promise<void>) {
    try { await task(); }
    catch (error) { notice(errorMessage(error), true); }
  }

  async function shutdown() {
    abortRef.current?.abort(); approvalRef.current?.(false); askingRef.current?.resolve(undefined); queueRef.current = []; setQueued([]);
    if (runningRef.current) { setFlash('Stopping the response. Press Ctrl+C again after it stops to exit.'); return; }
    if (exitingRef.current) return;
    exitingRef.current = true;
    try {
      await saveSession(sessionRef.current);
      exit(sessionRef.current.messages.length ? { sessionId: sessionRef.current.id, preview: demo } satisfies SessionExit : undefined);
    } catch (error) { exitingRef.current = false; notice(`Could not save before exit: ${errorMessage(error)}`, true); }
  }

  async function startFresh() {
    await saveSession(sessionRef.current);
    const next = newSession(sessionRef.current.cwd, configRef.current.connection.model);
    sessionRef.current = next; setSession(next); setEntries([]); setOffset(0); setAttachments([]); setExpanded(new Set());
  }

  async function resumeSavedSession(id: string) {
    // Resolve "latest" before saving the current session, which changes ordering.
    const restored = await loadSession(id);
    const current = sessionRef.current;
    await saveSession(current);
    if (restored.id === current.id) { setFlash(`Already in session ${current.id}`); return; }
    // Retain the launch workspace: resuming history never silently changes tool access.
    restored.cwd = current.cwd;
    sessionRef.current = restored; setSession(restored); setEntries(restored.entries.slice()); setOffset(0); setAttachments([]);
    history.current = restored.entries.filter(entry => entry.kind === 'user').map(entry => entry.text);
    draft.current = ''; setHistoryIndex(-1);
    setFlash(`Resumed ${restored.id} · ${restored.title}`);
  }

  function syncQueue() { setQueued(queueRef.current.map(item => item.display)); }

  async function send(prompt: string, display: string, draft?: Draft, images?: string[]) {
    if (unmountedRef.current) return;
    if (runningRef.current) { queueRef.current.push({ prompt, display, draft, images }); syncQueue(); return; }
    runningRef.current = true; setBusy(true); setOffset(0);
    const controller = new AbortController(); abortRef.current = controller;
    try {
      await runTurn({ config: structuredClone(configRef.current), session: sessionRef.current, prompt, displayPrompt: display,
        demo, signal: controller.signal, runtime, images,
        onEntry: () => setEntries([...sessionRef.current.entries]), onLive: setLive,
        ask: questions => controller.signal.aborted ? Promise.resolve(undefined) : new Promise(resolve => {
          setAsking({ questions, resolve: answers => { setAsking(undefined); resolve(answers); } });
        }),
        approve: proposed => {
          if (controller.signal.aborted) return Promise.resolve(false);
          if (skipRef.current || alwaysAllowed.current.has(proposed.name)) return Promise.resolve(true);
          return new Promise<boolean>(resolve => {
            setApproval(proposed); setApprovalOffset(0);
            approvalRef.current = allowed => { approvalRef.current = undefined; setApproval(undefined); resolve(allowed); };
          });
        },
      });
      await saveSession(sessionRef.current);
    } catch (error) { notice(`Could not save session: ${errorMessage(error)}`, true); }
    finally {
      abortRef.current = undefined; runningRef.current = false; setBusy(false);
      const next = queueRef.current.shift(); syncQueue();
      if (next) void send(next.prompt, next.display, undefined, next.images);
    }
  }

  function allowAlways() {
    if (!approval) return;
    alwaysAllowed.current.add(approval.name);
    setFlash(`${approval.name} will run without asking for the rest of this session.`);
    approvalRef.current?.(true);
  }

  async function setMode(mode: Mode) {
    await updateConfig({ ...configRef.current, mode });
    setFlash(`Mode → ${modeStyle[mode].label} · ${mode === 'agent' ? 'reads, edits, runs commands' : mode === 'plan' ? 'read-only investigation and planning' : 'conversation only, no tools'}  (Shift+Tab to switch)`);
  }

  function cycleMode() {
    const next = modeOrder[(modeOrder.indexOf(configRef.current.mode) + 1) % modeOrder.length]!;
    void guarded(() => setMode(next));
  }

  async function toggleSidebar(value = !configRef.current.sidebar) {
    await updateConfig({ ...configRef.current, sidebar: value });
    if (value && columns < 110) setFlash('Sidebar on · it appears when the terminal is at least 110 columns wide.');
  }

  async function reloadRuntime() {
    runtime.extensions = await loadExtensions(sessionRef.current.cwd, configRef.current.disabledPlugins);
    await runtime.mcp?.reload(runtime.extensions.pluginMcp);
    setRuntimeVersion(value => value + 1);
  }

  async function compactNow(focus = '') {
    if (demo) throw new Error('Compaction needs a real model; restart without --demo.');
    if (sessionRef.current.messages.length < 3) throw new Error('Nothing to compact yet.');
    setLoading('Compacting conversation');
    const controller = new AbortController(); abortRef.current = controller;
    try {
      const result = await compactMessages(configRef.current, sessionRef.current.messages, controller.signal, focus);
      sessionRef.current.messages = result.messages;
      notice(`Context compacted: ~${Math.round(result.before / 1000)}k → ~${Math.round(result.after / 1000)}k tokens. The model now sees a summary of earlier messages; your transcript is unchanged.`);
      await saveSession(sessionRef.current);
    } finally { abortRef.current = undefined; setLoading(''); }
  }

  async function openModels(query = '') {
    setLoading('Loading models');
    try {
      const models = demo ? [{ id: 'local-preview', name: 'Local interface preview' }] : await listModels(configRef.current);
      if (!models.length) throw new Error('OllieChat returned no chat models. Try again shortly.');
      setModal({ kind: 'picker', title: demo ? 'Preview model · restart without --demo for real models' : 'Choose an OllieChat model', query,
        items: models.map(model => ({ value: model.id, label: model.id, description: [model.name, model.tools === false ? 'chat only, no tools' : '', model.vision ? 'vision' : ''].filter(Boolean).join(' · ') })),
        select: value => { setModal(undefined); if (demo) { setFlash('Preview is active. Restart without --demo to use OllieChat models.'); return; }
          void guarded(async () => { await updateConfig({ ...configRef.current, connection: { ...configRef.current.connection, model: value } }); setFlash(`Model → ${value}`); }); },
      });
    } finally { setLoading(''); }
  }

  function openMcp() {
    const states = runtime.mcp ? [...runtime.mcp.states.values()] : [];
    if (!states.length) {
      notice(`No MCP servers configured.\n\nAdd one from your shell:\n  olliecli mcp add NAME -- COMMAND [ARGS...]\n  olliecli mcp add NAME --url https://example.com/mcp\n\nOr edit ${path.join(storeDirectory(), 'mcp.json')} (all projects) or .mcp.json in this project:\n  { "mcpServers": { "files": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "."] } } }`);
      return;
    }
    setModal({ kind: 'picker', title: 'MCP servers', items: states.map(server => ({ value: server.name, label: `${server.status === 'connected' ? '●' : '○'} ${server.name}`,
      description: `${server.scope} · ${server.status === 'connected' ? `${server.tools.length} tools` : server.status}${server.error ? ` · ${server.error}` : ''}` })),
      select: value => {
        setModal(undefined);
        const server = runtime.mcp?.states.get(value);
        if (!server) return;
        if (server.status === 'untrusted') { notice(`${server.name} comes from this project's .mcp.json and has not been approved.\nCommand: ${server.target}\nRun /mcp trust to allow this project's MCP servers to start.`); return; }
        notice(`${server.name} · ${server.scope} · ${server.status}\n${server.target}${server.error ? `\nError: ${server.error}` : ''}${server.tools.length ? `\n\nTools:\n${server.tools.map(tool => `- ${tool.name}${tool.readOnly ? ' (read-only)' : ''}`).join('\n')}` : ''}`);
      } });
  }

  async function runCustom(name: string, argument: string): Promise<boolean> {
    const custom = customCommands.find(item => item.name === name);
    if (custom) {
      const prompt = expandCommand(custom, argument);
      void send(prompt, `/${name}${argument ? ` ${argument}` : ''}`);
      return true;
    }
    const skill = skills.find(item => item.name.toLowerCase() === name);
    if (skill) {
      const body = await readSkill(skill);
      void send(`<skill name=${JSON.stringify(skill.name)}>\n${body}\n</skill>\n\nApply the ${skill.name} skill above.${argument ? `\n\n${argument}` : ''}`, `/${skill.name}${argument ? ` ${argument}` : ''}`);
      return true;
    }
    return false;
  }

  async function command(name: string, argument: string) {
    const current = configRef.current;
    switch (name) {
      case 'help': notice(commands.map(item => `/${item.name}${item.hint ? ` ${item.hint}` : ''} — ${item.description}`).join('\n')
        + (extraCommands.length ? `\n\nFrom skills, plugins, and your commands folders:\n${extraCommands.map(item => `/${item.name} — ${item.description}`).join('\n')}` : '')
        + '\n\nKeyboard: Shift+Tab switch mode · Tab complete · ↑/↓ commands or history · Shift+Enter newline\nMouse wheel, PgUp/PgDn, or Ctrl+U/Ctrl+D scroll · Ctrl+O reasoning · Ctrl+B sidebar · Ctrl+K clear draft\nCtrl+V (or Alt+V) attach a clipboard image · drag an image file in to attach it · long pastes collapse to [Pasted text]\nEscape stop / dismiss · Ctrl+C stop or save and exit\nClick: mode, model, effort, and context in the footer; tool results to expand them; sidebar sections.\nDuring a response, send another prompt to queue it. Escape also clears the queue.'); break;
      case 'models': await openModels(argument); break;
      case 'model':
        if (!argument) { await openModels(); break; }
        await updateConfig({ ...current, connection: { ...current.connection, model: argument } }); setFlash(`Model → ${argument}`); break;
      case 'effort':
        if (!argument) { setModal({ kind: 'picker', title: 'Reasoning effort', items: efforts.map(value => ({ value, label: value, description: value === 'auto' ? 'Use the provider default; omit reasoning_effort' : value === 'none' ? 'Request no reasoning (if supported)' : 'Requires support from the selected model' })), select: value => { setModal(undefined); void guarded(() => command('effort', value)); } }); break; }
        if (!efforts.includes(argument as Config['effort'])) throw new Error(`Choose: ${efforts.join(', ')}`);
        await updateConfig({ ...current, effort: argument as Config['effort'] }); setFlash(`Effort → ${argument}`); break;
      case 'mode':
        if (!argument) { setModal({ kind: 'picker', title: 'How do you want to work?  (Shift+Tab cycles)', items: [
          { value: 'agent', label: modeStyle.agent.label, description: 'Read, edit, run commands, search the web; approve writes and shell' },
          { value: 'plan', label: modeStyle.plan.label, description: 'Read-only: investigate the workspace and web, then plan' },
          { value: 'chat', label: modeStyle.chat.label, description: 'Conversation only, with attached files' },
        ], select: value => { setModal(undefined); void guarded(() => setMode(value as Mode)); } }); break; }
        if (!modeOrder.includes(argument as Mode)) throw new Error('Choose agent, plan, or chat.');
        await setMode(argument as Mode); break;
      case 'permissions': {
        if (argument && !['on', 'off'].includes(argument)) throw new Error('Usage: /permissions on|off');
        const skip = argument ? argument === 'off' : !skipRef.current;
        skipRef.current = skip; setSkipPermissions(skip);
        if (!skip) alwaysAllowed.current.clear();
        setFlash(skip ? 'Approvals off · agent edits and shell commands run without asking' : 'Approvals on · edits and shell commands ask first'); break;
      }
      case 'init': void send(initPrompt, '/init'); break;
      case 'compact': await compactNow(argument); break;
      case 'mcp':
        if (argument === 'trust') {
          const key = runtime.mcp?.projectTrustKey;
          if (!key) throw new Error('This project has no .mcp.json.');
          await updateConfig({ ...current, trustedMcp: [...new Set([...current.trustedMcp, key])] });
          setLoading('Starting MCP servers'); try { await runtime.mcp?.reload(); } finally { setLoading(''); }
          notice('Project MCP servers trusted and started. If .mcp.json changes, you will be asked again.'); break;
        }
        if (argument === 'reload') { setLoading('Restarting MCP servers'); try { await runtime.mcp?.reload(); } finally { setLoading(''); } setFlash('MCP servers restarted.'); break; }
        openMcp(); break;
      case 'skills': {
        const items: Choice[] = [
          ...skills.map(item => ({ value: item.name, label: `✦ ${item.name}`, description: `${item.source} · ${item.description}` })),
          ...customCommands.map(item => ({ value: item.name, label: `/ ${item.name}`, description: `${item.source} · ${item.description}` })),
        ];
        if (!items.length) {
          notice(`No skills or custom commands yet.\n\nSkills: folders with a SKILL.md (frontmatter "name" and "description") in\n  ${path.join(storeDirectory(), 'skills')}  (all projects)\n  .olliecli/skills, .agents/skills, or .claude/skills  (this project)\nThe agent loads a skill when a task matches its description; /NAME runs one directly.\n\nCommands: Markdown prompts in ${path.join(storeDirectory(), 'commands')} or .olliecli/commands. /NAME sends the file; $ARGUMENTS is replaced by what you type after it.`);
          break;
        }
        setModal({ kind: 'picker', title: 'Skills and commands · enter to run', items, select: value => { setModal(undefined); updateInput(`/${value} `); } });
        break;
      }
      case 'plugins': {
        if (!plugins.length) { notice(`No plugins installed.\n\nInstall one with /plugin install OWNER/REPO, a git URL, or a local folder.\nA plugin is a folder with plugin.json (or .claude-plugin/plugin.json) that can bundle skills/, commands/, and MCP servers (.mcp.json).`); break; }
        setModal({ kind: 'picker', title: 'Plugins · enter toggles', items: plugins.map(plugin => ({ value: plugin.name, label: `${plugin.enabled ? '●' : '○'} ${plugin.name}${plugin.version ? ` ${plugin.version}` : ''}`,
          description: `${plugin.enabled ? 'enabled' : 'disabled'} · ${plugin.skills} skills · ${plugin.commands} commands · ${plugin.mcpServers} MCP${plugin.description ? ` · ${plugin.description}` : ''}` })),
          select: value => { setModal(undefined); void guarded(() => command('plugin', `${plugins.find(plugin => plugin.name === value)?.enabled ? 'disable' : 'enable'} ${value}`)); } });
        break;
      }
      case 'plugin': {
        const [action, ...rest] = argument.split(/\s+/);
        const target = rest.join(' ');
        if (action === 'install' && target) {
          setLoading(`Installing ${target}`);
          try { const plugin = await installPlugin(target, sessionRef.current.cwd); await reloadRuntime(); notice(`Installed plugin ${plugin.name}: ${plugin.skills} skills, ${plugin.commands} commands, ${plugin.mcpServers} MCP servers.`); }
          finally { setLoading(''); }
        } else if (action === 'remove' && target) { await removePlugin(target); await reloadRuntime(); notice(`Removed plugin ${target}.`); }
        else if ((action === 'enable' || action === 'disable') && target) {
          if (!plugins.some(plugin => plugin.name === target)) throw new Error(`No plugin named ${target}.`);
          const disabled = new Set(current.disabledPlugins);
          if (action === 'disable') disabled.add(target); else disabled.delete(target);
          await updateConfig({ ...current, disabledPlugins: [...disabled] });
          await reloadRuntime(); setFlash(`Plugin ${target} ${action}d.`);
        } else throw new Error('Usage: /plugin install <owner/repo | git URL | folder> · /plugin remove <name> · /plugin enable|disable <name>');
        break;
      }
      case 'memory': {
        if (argument.startsWith('add ')) {
          const note = argument.slice(4).trim();
          if (!note) throw new Error('Usage: /memory add <note>');
          const file = path.join(sessionRef.current.cwd, 'AGENTS.md');
          await appendFile(file, `${instructions.some(item => item.path === file) ? '' : '# AGENTS.md\n'}\n- ${note}\n`, 'utf8');
          await reloadRuntime(); setFlash('Added to AGENTS.md · the agent sees it from the next message.'); break;
        }
        notice(instructions.length ? `Instruction files loaded into every request:\n${instructions.map(item => `- ${item.path} (${count(item.content.length)} chars)`).join('\n')}\n\n/memory add <note> appends to ./AGENTS.md · /init writes one from the codebase.`
          : `No AGENTS.md found.\nRun /init to have the agent write one, or /memory add <note> to start one.\nLoaded from ${path.join(storeDirectory(), 'AGENTS.md')} and every folder from the repository root down to here.`);
        break;
      }
      case 'sidebar':
        if (argument && !['on', 'off'].includes(argument)) throw new Error('Usage: /sidebar on|off');
        await toggleSidebar(argument ? argument === 'on' : undefined); break;
      case 'reload': setLoading('Reloading'); try { await reloadRuntime(); } finally { setLoading(''); }
        setFlash(`Reloaded · ${runtime.extensions.instructions.length} AGENTS.md · ${runtime.extensions.skills.length} skills · ${runtime.extensions.plugins.length} plugins`); break;
      case 'add': {
        const filename = argument.replace(/^(["'])([\s\S]*)\1$/, '$2');
        if (!filename) throw new Error('Usage: /add path/to/file');
        const content = await attachFile(sessionRef.current.cwd, filename);
        const next = [...attachments.filter(item => item.path !== filename), { path: filename, content }];
        if (next.reduce((sum, item) => sum + Buffer.byteLength(item.content), 0) > 400_000) throw new Error('Pending file context exceeds 400 KB. Use /attachments clear.');
        setAttachments(next); setFlash(`Attached ${filename} · ${count(Buffer.byteLength(content))} bytes`); break;
      }
      case 'attachments':
        if (argument === 'clear') { setAttachments([]); setFlash('File context cleared.'); }
        else notice(attachments.length ? attachments.map(item => `${item.path} · ${count(Buffer.byteLength(item.content))} bytes`).join('\n') : 'No pending files. Use /add path/to/file.'); break;
      case 'resume': case 'sessions': {
        if (name === 'resume' && argument) { await resumeSavedSession(argument); break; }
        const saved = await listSessions();
        if (!saved.length) { notice('No saved conversations yet. Sessions save after every response.'); break; }
        setModal({ kind: 'picker', title: 'Pick up where you left off', items: saved.map(item => ({ value: item.id, label: item.title, description: `${item.id.slice(0, 8)} · ${new Date(item.updatedAt).toLocaleDateString()}` })),
          select: value => { setModal(undefined); void guarded(() => resumeSavedSession(value)); },
        }); break;
      }
      case 'new': await startFresh(); break;
      case 'retry': {
        const previous = [...sessionRef.current.entries].reverse().find(item => item.kind === 'user');
        if (!previous) throw new Error('No previous prompt to retry.');
        const message = [...sessionRef.current.messages].reverse().find(item => item.role === 'user');
        const lastUserIndex = sessionRef.current.messages.findLastIndex(item => item.role === 'user');
        sessionRef.current.messages = sessionRef.current.messages.slice(0, lastUserIndex);
        void send(message!.content, previous.text, undefined, message!.images); break;
      }
      case 'export': {
        const filename = argument || `olliechat-${sessionRef.current.id.slice(0, 8)}.md`;
        const destination = await workspacePath(sessionRef.current.cwd, filename, true);
        await writeFile(destination, exportMarkdown(sessionRef.current), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
        notice(`Exported ${filename}`); break;
      }
      case 'stats': {
        const metrics = sessionRef.current.entries.flatMap(entry => entry.metrics ? [entry.metrics] : []);
        // Each agent turn stores cumulative metrics on its last assistant entry.
        const lastPerTurn = sessionRef.current.entries.reduce<Entry[]>((result, entry) => {
          if (entry.kind === 'user') result.push(entry);
          if (entry.kind === 'assistant' && entry.metrics) { if (result.at(-1)?.kind === 'assistant') result.pop(); result.push(entry); }
          return result;
        }, []).flatMap(entry => entry.metrics ? [entry.metrics] : []);
        const sum = (key: 'input' | 'output' | 'reasoning' | 'elapsedMs' | 'thinkingMs') => lastPerTurn.reduce((value, metric) => value + metric[key], 0);
        notice(`Session ${sessionRef.current.id.slice(0, 8)}\n${lastPerTurn.length} turns · ${metrics.some(item => item.estimated) ? 'Includes estimated usage' : 'Provider-reported usage'}\nInput ${count(sum('input'))} · Output ${count(sum('output'))} · Reasoning ${count(sum('reasoning'))}\nElapsed ${duration(sum('elapsedMs'))} · Pre-answer ${duration(sum('thinkingMs'))}\nContext now ~${Math.round(usedContext / 1000)}k of ${Math.round(current.contextWindow / 1000)}k tokens${current.autoCompact ? ' · auto-compacts at 80%' : ''}\nPre-answer measures request start to first answer text; providers may keep internal reasoning private.`); break;
      }
      case 'reasoning':
        if (argument && !['on', 'off'].includes(argument)) throw new Error('Usage: /reasoning on|off');
        setShowReasoning(argument ? argument === 'on' : !showReasoning); break;
      case 'usage':
        if (!['on', 'off'].includes(argument)) throw new Error('Usage: /usage on|off');
        await updateConfig({ ...current, connection: { ...current.connection, streamUsage: argument === 'on' } }); setFlash(`Provider usage reporting ${argument}`); break;
      case 'system':
        if (!argument) notice(current.systemPrompt);
        else { await updateConfig({ ...current, systemPrompt: argument }); setFlash('System prompt saved.'); } break;
      case 'config': notice(`Endpoint: ${apiUrl('')}\nModel: ${current.connection.model || '(choose with /models)'}\nMode: ${current.mode} · Effort: ${current.effort}\nApprovals: ${skipRef.current ? 'skipped' : 'required'}\nContext window: ${count(current.contextWindow)} tokens · auto-compact ${current.autoCompact ? 'on' : 'off'}\nWorkspace: ${sessionRef.current.cwd}\nStorage: ${storeDirectory()}\nPreview: ${demo ? 'on' : 'off'}`); break;
      case 'quit': case 'exit': await shutdown(); break;
      default:
        if (!await runCustom(name, argument)) throw new Error(`Unknown command /${name}. Type /help to see commands.`);
    }
  }

  function insertAtCursor(text: string) {
    const position = cursorRef.current;
    const characters = graphemes(inputRef.current); characters.splice(position, 0, text);
    const next = characters.join('').slice(0, 60_000);
    updateInput(next, Math.min(graphemes(next).length, position + graphemes(text).length));
  }

  function attachImage(image: ImageData, source: string) {
    const id = String(++tokenCounter.current);
    imagesRef.current.set(id, dataUrl(image));
    insertAtCursor(`[Image #${id}]`);
    setFlash(`Image #${id} attached from ${source} · ${image.mime.replace('image/', '').toUpperCase()} · ${Math.round(image.data.length / 1024)} KB`);
  }

  async function pasteClipboardImage() {
    const image = await clipboardImage();
    if (image) attachImage(image, 'the clipboard');
    else setFlash(`No image on the clipboard. Copy an image (or a screenshot), then press ${process.platform === 'win32' ? 'Alt+V' : 'Ctrl+V'}. Paste text with ${process.platform === 'darwin' ? 'Cmd+V' : 'Ctrl+Shift+V'}.`);
  }

  function expandTokens(text: string): { text: string; images: string[] } {
    const images: string[] = [];
    const expanded = text.replace(tokenPattern, (token, pasteId?: string, imageId?: string) => {
      if (pasteId) return pastesRef.current.get(pasteId) ?? token;
      const image = imagesRef.current.get(imageId!);
      if (image && !images.includes(image)) images.push(image);
      return token;
    });
    return { text: expanded, images };
  }

  function submit() {
    let value = inputRef.current.trim();
    if (suggestions.length) value = `/${suggestions[selected]!.name}`;
    if (!value || commandRef.current) return;
    updateInput(''); setHistoryIndex(-1);
    const expanded = expandTokens(value);
    const parsed = parseCommand(expanded.text);
    if (parsed) {
      const prompts = extraCommands.some(item => item.name.toLowerCase() === parsed.name) || ['init'].includes(parsed.name);
      // Skills and custom commands are prompts, so they queue like messages; other commands wait for the response.
      if (runningRef.current && !prompts) { setFlash('Let the response finish, or press Escape before using commands.'); return; }
      commandRef.current = true;
      void guarded(() => command(parsed.name, parsed.argument)).finally(() => { commandRef.current = false; });
      return;
    }
    history.current.push(value);
    const prompt = attachments.length ? `${expanded.text}\n\n${attachments.map(item => `<attached_file path=${JSON.stringify(item.path)}>\n${item.content}\n</attached_file>`).join('\n\n')}` : value;
    const display = attachments.length ? `${value}\n\nAttached: ${attachments.map(item => item.path).join(', ')}` : value;
    setAttachments([]); void send(attachments.length ? prompt : expanded.text, display, { text: value, attachments }, expanded.images);
  }

  function runSlash(text: string) {
    if (commandRef.current) return;
    const parsed = parseCommand(text)!;
    commandRef.current = true;
    void guarded(() => command(parsed.name, parsed.argument)).finally(() => { commandRef.current = false; });
  }

  function sidebarAction(action: 'mode' | 'models' | 'compact' | 'mcp' | 'skills' | 'plugins' | 'memory' | 'permissions') {
    if (action === 'mode') { cycleMode(); return; }
    if (runningRef.current && action !== 'permissions') { setFlash('Let the response finish first.'); return; }
    runSlash(`/${action}`);
  }

  usePaste(text => {
    const clean = safeText(text.replace(/\r\n?/g, '\n'));
    // A dragged-in image file arrives as its path.
    if (imagePathPattern.test(clean) && !clean.trim().includes('\n')) {
      void imageFromPath(clean, sessionRef.current.cwd).then(image => image ? attachImage(image, 'a file') : insertAtCursor(clean), error => { setFlash(errorMessage(error)); insertAtCursor(clean); });
      return;
    }
    const lines = clean.split('\n').length;
    if (lines > 8 || clean.length > 1000) {
      const id = String(++tokenCounter.current);
      pastesRef.current.set(id, clean);
      insertAtCursor(`[Pasted text #${id} ${lines > 1 ? `+${lines} lines` : `${count(clean.length)} chars`}]`);
      return;
    }
    insertAtCursor(clean);
  }, { isActive: !modal && !approval && !asking });

  useInput((character, key) => {
    if (key.ctrl && character === 'c') { void shutdown(); return; }
    if (approval) {
      if (key.pageDown) setApprovalOffset(value => value + 5);
      else if (key.pageUp) setApprovalOffset(value => Math.max(0, value - 5));
      else if (character.toLowerCase() === 'y') approvalRef.current?.(true);
      else if (character.toLowerCase() === 'a') allowAlways();
      else if (character.toLowerCase() === 'n' || key.escape || key.return) approvalRef.current?.(false);
      return;
    }
    // The question panel handles its own keys; Escape there skips the questions.
    if (asking) return;
    if (key.tab && key.shift) { cycleMode(); return; }
    if (key.ctrl && character === 'b') { void guarded(() => toggleSidebar()); return; }
    if (modal) return;
    if (key.escape) {
      if (busy) { abortRef.current?.abort(); approvalRef.current?.(false); askingRef.current?.resolve(undefined); queueRef.current = []; setQueued([]); }
      else if (loading) abortRef.current?.abort();
      else { setDismissed(true); setFlash(''); }
      return;
    }
    if (key.pageUp || (key.ctrl && character === 'u')) { setOffset(value => Math.min(scrollMax, value + Math.max(3, viewportHeight - 3))); return; }
    if (key.pageDown || (key.ctrl && character === 'd')) { setOffset(value => Math.max(0, value - Math.max(3, viewportHeight - 3))); return; }
    if (key.ctrl && character === 'o') { setShowReasoning(value => !value); return; }
    if (key.ctrl && character === 'k') { updateInput(''); return; }
    // Ctrl+V reads an image from the clipboard; Windows Terminal keeps Ctrl+V for itself, so Alt+V works too.
    if ((key.ctrl || key.meta) && character === 'v') { void guarded(pasteClipboardImage); return; }
    if (key.ctrl && character === 'a') { setCursor(0); return; }
    if (key.ctrl && character === 'e') { setCursor(graphemes(input).length); return; }
    if (key.return) {
      if (key.shift || key.meta) { const chars = graphemes(input); chars.splice(cursor, 0, '\n'); updateInput(chars.join(''), cursor + 1); }
      else submit();
      return;
    }
    if (key.tab && suggestions.length) { updateInput(`/${suggestions[selected]!.name} `); return; }
    if (key.upArrow && !input && queueRef.current.length) {
      const last = queueRef.current.pop()!; syncQueue();
      updateInput(last.draft?.text ?? last.display); if (last.draft?.attachments.length) setAttachments(last.draft.attachments);
      setFlash('Queued message moved back to the composer for editing.'); return;
    }
    if (key.upArrow || key.downArrow) {
      if (suggestions.length) { setSuggestion(value => (value + (key.upArrow ? -1 : 1) + suggestions.length) % suggestions.length); return; }
      if (layout.rows.length > 1) {
        const target = layout.rows[layout.cursorRow + (key.upArrow ? -1 : 1)];
        const column = layout.rows[layout.cursorRow]!.findIndex(cell => cell.index === cursor);
        if (target?.length) setCursor(target[Math.min(column, target.length - 1)]!.index);
        return;
      }
      if (key.upArrow && historyIndex < history.current.length - 1) {
        if (historyIndex === -1) draft.current = input;
        const next = historyIndex + 1; setHistoryIndex(next); updateInput(history.current[history.current.length - 1 - next]!);
      } else if (key.downArrow && historyIndex >= 0) {
        const next = historyIndex - 1; setHistoryIndex(next); updateInput(next === -1 ? draft.current : history.current[history.current.length - 1 - next]!);
      }
      return;
    }
    const chars = graphemes(input);
    if (key.leftArrow) { setCursor(value => Math.max(0, value - 1)); return; }
    if (key.rightArrow) { setCursor(value => Math.min(chars.length, value + 1)); return; }
    if (key.home) { setCursor(0); return; }
    if (key.end) { setCursor(chars.length); return; }
    if (key.backspace) {
      // Backspace removes a whole [Pasted text …] or [Image …] token at once.
      const before = chars.slice(0, cursor).join('');
      const token = tokenAtEnd.exec(before)?.[0];
      if (token) { const kept = before.slice(0, -token.length); updateInput(kept + chars.slice(cursor).join(''), graphemes(kept).length); return; }
    }
    if (key.backspace || key.delete) {
      const position = key.backspace ? cursor - 1 : cursor;
      if (position >= 0 && position < chars.length) { chars.splice(position, 1); updateInput(chars.join(''), key.backspace ? cursor - 1 : cursor); }
      return;
    }
    if (key.ctrl || key.meta || !character) return;
    const insertion = safeText(character);
    if (input.length + insertion.length <= 60_000) { chars.splice(cursor, 0, insertion); updateInput(chars.join(''), cursor + graphemes(insertion).length); }
  });

  const suggestionStart = Math.max(0, selected - suggestionRows + 1);
  const modalHeight = Math.max(12, viewportHeight + suggestionHeight);
  const visibleSuggestions = suggestions.slice(suggestionStart, suggestionStart + suggestionRows);
  const nameWidth = Math.min(24, Math.max(10, ...visibleSuggestions.map(item => item.name.length + 1)));
  const hintWidth = Math.min(16, Math.max(0, ...visibleSuggestions.map(item => item.hint.length)));
  const approvalLines = approval?.preview.split('\n').flatMap(line => {
    const wrapped = wrapLine(line, contentWidth - 8);
    // Continuation lines keep the diff marker's colour.
    return approval.diff ? wrapped.map((part, index) => index ? `${line.slice(0, 2)}${part}` : part) : wrapped;
  }) ?? [];
  const approvalStart = Math.min(approvalOffset, Math.max(0, approvalLines.length - 1));
  const contextRatio = usedContext / config.contextWindow;
  const style = modeStyle[config.mode];
  const extensionInfo = [
    instructions.length ? `AGENTS.md${instructions.length > 1 ? ` ×${instructions.length}` : ''}` : '',
    skills.length ? `${skills.length} skill${skills.length === 1 ? '' : 's'}` : '',
    servers.length ? `MCP ${servers.filter(server => server.status === 'connected').length}/${servers.length}` : '',
    plugins.length ? `${plugins.length} plugin${plugins.length === 1 ? '' : 's'}` : '',
  ].filter(Boolean).join(' · ');

  if (columns < 45 || rows < 18) return <Box flexDirection="column"><Brand /><Text color={t.muted}>Expand your terminal to at least 45 columns × 18 rows.</Text><Text color={t.faint}>Ctrl+C saves and exits.</Text></Box>;

  const content = asking ? <QuestionPanel key={asking.questions.map(item => item.question).join('|')} questions={asking.questions} height={modalHeight} onDone={asking.resolve} />
    : modal ? <Picker key={modal.title} title={modal.title} items={modal.items} initialQuery={modal.query} height={modalHeight} onSelect={modal.select} onClose={() => setModal(undefined)} />
    : approval ? <Box height={modalHeight} flexDirection="column" borderStyle="round" borderColor={t.amber} paddingX={2} paddingY={1}>
      <Text bold color={t.amber}>{approval.diff ? '✎ Review file change' : '⚠ Review tool request'}</Text><Text color={t.text}>{safeText(approval.summary)}</Text>
      <Box flexDirection="column" flexGrow={1} overflow="hidden" marginTop={1}>
        {approvalLines.slice(approvalStart, approvalStart + modalHeight - 9).map((line, index) => <Text color={approval.diff ? lineColor[diffKind(line)] : t.muted} key={index} wrap="truncate-end">{line || ' '}</Text>)}
      </Box>
      <Text color={t.faint}>{approvalLines.length} lines · wheel or PgUp/PgDn to review</Text>
      <Box gap={2}>
        <Clickable onClick={() => approvalRef.current?.(true)}><Text color="#11131C" backgroundColor={t.green} bold> y  Allow once </Text></Clickable>
        <Clickable onClick={allowAlways}><Text color="#11131C" backgroundColor={t.blue} bold> a  Always allow {approval.name.length > 24 ? 'this tool' : approval.name} </Text></Clickable>
        <Clickable onClick={() => approvalRef.current?.(false)}><Text color="#11131C" backgroundColor={t.red} bold> n  Deny </Text></Clickable>
      </Box>
    </Box>
    : entries.length || live ? <Transcript lines={lines} height={viewportHeight} offset={Math.min(offset, scrollMax)}
      onToggle={id => setExpanded(current => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; })} />
    : <Welcome config={config} demo={demo} width={contentWidth} compact={rows < 30} height={viewportHeight} info={extensionInfo}
      onAction={action => action === 'mode' ? cycleMode() : runSlash(`/${action}`)} />;

  return <Box ref={(node: DOMElement | null) => selection.attach(node)} flexDirection="column" height={rows} paddingX={2}>
    <Box justifyContent="space-between" height={2} flexShrink={0}>
      <Text wrap="truncate-end"><Text color={t.purple}>◉ </Text><Brand /><Text color={t.faint}> / </Text><Text color={t.muted}>{safeText(path.basename(session.cwd))}</Text>{branch && <Text color={t.faint}>  ⎇ {safeText(branch)}</Text>}</Text>
      <Box gap={2}>
        {columns >= 110 && <Clickable onClick={() => void guarded(() => toggleSidebar())}><Text color={t.faint}>{config.sidebar ? '◧ hide panel' : '◨ show panel'}</Text></Clickable>}
        <Text color={t.faint}>{demo ? 'PREVIEW' : `v${version}`}</Text>
      </Box>
    </Box>
    <Box flexGrow={1} overflow="hidden" gap={1}>
      <Box flexDirection="column" flexGrow={1} overflow="hidden">{content}</Box>
      {sidebarShown && <Sidebar height={viewportHeight + suggestionHeight + queueRows + 2} title={session.title} mode={config.mode} effort={config.effort}
        model={demo ? 'local-preview' : config.connection.model} branch={branch} contextTokens={usedContext} contextWindow={config.contextWindow}
        todos={session.todos ?? []} files={changedFiles} servers={servers} skills={skills.length} commands={customCommands.length}
        plugins={plugins.length} instructions={instructions.length} skipPermissions={skipPermissions} onAction={sidebarAction} />}
    </Box>
    <Box height={2} flexDirection="column" flexShrink={0}>
      {live ? <><Text wrap="truncate-end"><Orbit small /> <Text color={t.purple}>{safeText(live.phase)}</Text>{live.phase === 'Waiting for model' && live.metrics.elapsedMs > 6000 && <Text color={t.muted}> · queued or thinking, still working</Text>}<Text color={t.muted}> · {duration(live.metrics.elapsedMs)}{queued.length ? ` · ${queued.length} queued` : ''}</Text><Text color={t.faint}> · esc stop</Text></Text><Metrics metrics={live.metrics} live /></>
        : loading ? <Text><Orbit small /> <Text color={t.muted}>{loading}…</Text><Text color={t.faint}> · esc cancel</Text></Text>
        : <Text color={flash ? t.cyan : t.faint} wrap="truncate-end">{safeText(flash) || (/\[Image #\d+\]/.test(input) ? 'Image attached · sent with your message · backspace removes it' : attachments.length ? `${attachments.length} file${attachments.length === 1 ? '' : 's'} attached · sent with your next message` : offset ? `${Math.min(offset, scrollMax)} lines above latest · PgDn to return` : 'Ready when you are.')}</Text>}
    </Box>
    {!modal && !approval && !asking && suggestionRows > 0 && <Box flexDirection="column" height={suggestionHeight} borderStyle="round" borderColor={t.faint} paddingX={1} flexShrink={0}>
      {visibleSuggestions.map((item, index) => {
        const active = suggestionStart + index === selected;
        const background = active ? '#262B40' : undefined;
        return <Clickable key={item.name} height={1} onClick={() => { updateInput(`/${item.name} `); }}>
          <Text wrap="truncate-end" backgroundColor={background}>
            <Text color={active ? style.color : t.faint}>{active ? '▍' : ' '}</Text>
            <Text color={active ? t.text : t.purple} bold={active}>/{item.name.padEnd(nameWidth - 1)}</Text>
            {hintWidth > 0 && <Text color={t.faint}> {item.hint.slice(0, hintWidth).padEnd(hintWidth)}</Text>}
            {item.kind && <Text color={item.kind === 'skill' ? t.cyan : t.amber}> {item.kind === 'skill' ? '✦ skill' : '⌘ cmd'}</Text>}
            <Text color={active ? t.text : t.muted}>  {safeText(item.description)}</Text>
          </Text>
        </Clickable>;
      })}
      <Box justifyContent="space-between">
        <Text color={t.faint} wrap="truncate-end">↑↓ select · tab complete · enter run · esc close</Text>
        {suggestions.length > suggestionRows && <Text color={t.faint}>{selected + 1}/{suggestions.length}</Text>}
      </Box>
    </Box>}
    {!modal && !approval && queueRows > 0 && <Box flexDirection="column" height={queueRows} paddingX={1} flexShrink={0}>
      {queued.slice(0, 3).map((item, index) => <Text key={index} wrap="truncate-end"><Text color={t.blue}>↻ queued </Text><Text color={t.muted}>{safeText(item.split('\n')[0]!)}</Text>{index === Math.min(3, queued.length) - 1 && <Text color={t.faint}>   ↑ edit · esc clears</Text>}</Text>)}
      {queued.length > 3 && <Text color={t.faint}>  +{queued.length - 3} more queued</Text>}
    </Box>}
    <Box borderStyle="round" borderColor={busy ? t.blue : style.color} height={composerRows + 2} paddingX={1} flexShrink={0} overflow="hidden">
      <Text color={style.color}>❯ </Text>
      <Box flexDirection="column" flexGrow={1} overflow="hidden">
        {input ? <ComposerLines layout={layout} cursor={cursor} active={!modal && !approval && !asking} height={composerRows} />
          : <Text><Text color={t.muted}>{busy ? 'Queue a follow-up…' : config.mode === 'agent' ? 'Ask, build, fix, explore…' : config.mode === 'plan' ? 'What should we investigate or plan?' : 'Ask anything…'}</Text><Text color={t.faint}>  / for commands</Text></Text>}
      </Box>
    </Box>
    <Box height={2} justifyContent="space-between" flexShrink={0}>
      <Box gap={1} overflow="hidden">
        <Clickable onClick={cycleMode}><Text color={style.color} bold>{style.label}</Text><Text color={t.faint}> (shift+tab)</Text></Clickable>
        <Text color={t.faint}>·</Text>
        <Clickable onClick={() => sidebarAction('models')}><Text color={t.muted} wrap="truncate-end">{demo ? 'local-preview' : safeText(config.connection.model) || 'no model'}</Text></Clickable>
        <Text color={t.faint}>·</Text>
        <Clickable onClick={() => !runningRef.current && runSlash('/effort')}><Text color={t.purple}>{config.effort}</Text></Clickable>
        {columns >= 70 && <><Text color={t.faint}>·</Text>
          <Clickable onClick={() => sidebarAction('compact')}><Text color={contextColor(contextRatio)}>ctx {Math.min(100, Math.round(contextRatio * 100))}%</Text></Clickable></>}
        {skipPermissions && <><Text color={t.faint}>·</Text><Clickable onClick={() => sidebarAction('permissions')}><Text color={t.amber}>approvals off</Text></Clickable></>}
      </Box>
      {columns > 90 && <Text color={t.faint}>tab complete · /help</Text>}
    </Box>
  </Box>;
}
