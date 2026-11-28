import { useEffect, useState } from 'react';
import { Box, Text } from 'ink';
import stringWidth from 'string-width';
import { count, duration, estimateTokens, graphemes, safeText } from '../text.js';
import { toolBody, toolPhase } from '../tool-preview.js';
import type { Config, Entry, LiveTurn, TurnMetrics } from '../types.js';
import { theme as t } from './theme.js';
import { renderTorus } from './torus.js';
import { Clickable } from './clickable.js';

export function useFrame(enabled = true, interval = 100): number {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    if (!enabled || process.env.OLLIECHAT_REDUCED_MOTION === '1' || process.env.INK_SCREEN_READER === 'true') return;
    const timer = setInterval(() => setFrame(value => value + 1), interval);
    return () => clearInterval(timer);
  }, [enabled, interval]);
  return frame;
}

export function Orbit({ small = false, width = 20, height = 9 }: { small?: boolean; width?: number; height?: number }) {
  const frame = useFrame(true, small ? 100 : 50);
  if (small) return <Text color={frame % 2 ? t.purple : t.blue}>{['◐', '◓', '◑', '◒'][frame % 4]}</Text>;
  const pixels = renderTorus(0.4 + frame * 0.065, width, height);
  return <Box flexDirection="column" width={width} flexShrink={0}>
    {pixels.map((row, y) => <Text key={y}>{row.map((pixel, x) => <Text key={x} color={pixel.color}>{pixel.character}</Text>)}</Text>)}
  </Box>;
}

export function Brand() {
  return <Text bold><Text color={t.purple}>Ollie</Text><Text color={t.blue}>Chat</Text><Text color={t.text}> AI</Text></Text>;
}

export function Welcome({ config, demo, width, compact, height = 20, info, onAction }: { config: Config; demo: boolean; width: number; compact: boolean; height?: number;
  info?: string; onAction?: (action: 'models' | 'mode' | 'help') => void }) {
  const ringHeight = height < 12 ? 5 : width < 65 ? 7 : 9;
  return <Box flexDirection="column" paddingTop={compact ? 0 : 2} paddingX={width > 85 ? 4 : 0}>
    <Box alignItems="center" gap={width < 65 ? 1 : 3}>
      <Orbit width={ringHeight * 2 + 2} height={ringHeight} />
      <Box flexDirection="column" gap={compact ? 0 : 1} flexGrow={1} flexShrink={1}>
        <Brand />
        <Text color={t.text}>A little more possibility.</Text>
        {height >= 12 && <Text color={t.muted}>Free models. No keys. Your terminal.</Text>}
      </Box>
    </Box>
    {height >= 12 && <Box marginTop={compact ? 1 : 2} flexDirection="column">
      <Text color={t.faint}>{'─'.repeat(Math.max(1, Math.min(width - 12, 66)))}</Text>
      <Text color={t.muted}>{demo ? 'LOCAL PREVIEW  ·  Responses are simulated.' : `OllieChat  ·  ${safeText(config.connection.model) || 'Choose a model with /models'}  ·  no API key needed`}</Text>
      {info && <Text color={t.faint} wrap="truncate-end">{safeText(info)}</Text>}
    </Box>}
    {!compact && <Box gap={width < 76 ? 2 : 5} marginTop={2}>
      <Clickable flexDirection="column" onClick={() => onAction?.('models')}><Text color={t.purple}>01  Pick a model</Text><Text color={t.muted}>/models  ·  click</Text></Clickable>
      <Clickable flexDirection="column" onClick={() => onAction?.('mode')}><Text color={t.blue}>02  Choose a mode</Text><Text color={t.muted}>shift+tab  ·  {config.mode}</Text></Clickable>
      <Clickable flexDirection="column" onClick={() => onAction?.('help')}><Text color={t.cyan}>03  Start something</Text><Text color={t.muted}>Ask below  ·  /help</Text></Clickable>
    </Box>}
  </Box>;
}

export function Metrics({ metrics, live = false }: { metrics: TurnMetrics; live?: boolean }) {
  const speed = metrics.output / Math.max(0.1, metrics.elapsedMs / 1000);
  return <Text color={t.muted} wrap="truncate-end">
    {duration(metrics.elapsedMs)}<Text color={t.faint}> · </Text>
    {metrics.estimated ? '~' : ''}{count(metrics.output)} tok out<Text color={t.faint}> · </Text>
    {metrics.estimated ? '~' : ''}{count(metrics.input)} in<Text color={t.faint}> · </Text>
    {speed.toFixed(1)} tok/s{!live && <><Text color={t.faint}> · </Text>{duration(metrics.thinkingMs)} pre-answer</>}
    {metrics.reasoning > 0 && <><Text color={t.faint}> · </Text>{metrics.estimated ? '~' : ''}{count(metrics.reasoning)} reasoning</>}
  </Text>;
}

export function Inline({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g);
  return <>{parts.map((part, index) => part.startsWith('**') && part.endsWith('**')
    ? <Text bold color={t.text} key={index}>{part.slice(2, -2)}</Text>
    : part.startsWith('`') && part.endsWith('`') ? <Text color={t.cyan} key={index}>{part.slice(1, -1)}</Text>
    : /^\[/.test(part) ? <Text color={t.blue} key={index}>{part.replace(/^\[([^\]]+)\]\(([^)]+)\)$/, '$1 ($2)')}</Text>
    : <Text key={index}>{part}</Text>)}</>;
}

type LineKind = 'text' | 'heading' | 'code' | 'muted' | 'user' | 'tool' | 'error' | 'added' | 'removed';
/** entryId marks a line that toggles that tool entry's full output when clicked. */
export interface TranscriptLine { text: string; kind: LineKind; entryId?: string }

const failedTool = /^(Tool error|MCP tool error|User declined|Exit: (?!0\b))/;
const lineColor: Record<LineKind, string> = { text: t.text, heading: t.purple, code: t.cyan, muted: t.muted, user: t.blue, tool: t.green, error: t.red, added: t.green, removed: t.red };

export function wrapLine(text: string, width: number): string[] {
  width = Math.max(1, width);
  const output: string[] = [];
  let current = '';
  let size = 0;
  for (const character of graphemes(text.replaceAll('\t', '  '))) {
    const columns = stringWidth(character);
    if (size + columns > width && current) { output.push(current); current = ''; size = 0; }
    current += character; size += columns;
  }
  output.push(current);
  return output;
}

function markdownLines(text: string, width: number): TranscriptLine[] {
  let code = false;
  const output: TranscriptLine[] = [];
  for (let line of safeText(text).split('\n')) {
    if (line.trimStart().startsWith('```')) {
      code = !code;
      output.push({ text: code ? `┌ ${line.trim().slice(3) || 'code'}` : '└', kind: 'muted' });
      continue;
    }
    const heading = !code && /^#{1,6}\s/.test(line);
    if (heading) line = line.replace(/^#{1,6}\s+/, '');
    const kind = code ? 'code' : heading ? 'heading' : 'text';
    output.push(...wrapLine(code ? `│ ${line}` : line, width).map(text => ({ text, kind } as TranscriptLine)));
  }
  return output;
}

export function transcriptLines(entries: Entry[], live: LiveTurn | undefined, width: number, showReasoning: boolean, expanded: ReadonlySet<string> = new Set()): TranscriptLine[] {
  const lines: TranscriptLine[] = [];
  for (const entry of entries) {
    if (entry.kind === 'user') {
      lines.push({ text: 'YOU', kind: 'user' });
      lines.push(...wrapLine(safeText(entry.text), width).map(text => ({ text, kind: 'text' as const })));
    } else if (entry.kind === 'assistant') {
      lines.push({ text: `◆ OLLIECHAT AI${entry.status === 'cancelled' ? ' · stopped' : ''}`, kind: 'heading' });
      if (showReasoning && entry.reasoning) lines.push(...markdownLines(entry.reasoning, width).map(line => ({ ...line, kind: 'muted' as const })));
      lines.push(...markdownLines(entry.text, width));
      if (entry.metrics) {
        const m = entry.metrics;
        lines.push({ text: `${duration(m.elapsedMs)} · ${m.estimated ? '~' : ''}${count(m.output)} out / ${m.estimated ? '~' : ''}${count(m.input)} in · ${duration(m.thinkingMs)} pre-answer${m.reasoning ? ` · ${m.estimated ? '~' : ''}${count(m.reasoning)} reasoning` : ''}`, kind: 'muted' });
      }
    } else if (entry.kind === 'tool') {
      const [name, ...output] = safeText(entry.text).split('\n');
      const body = output.join('\n');
      const open = expanded.has(entry.id);
      const bodyLines = markdownLines(body.length > 20_000 ? `${body.slice(0, 20_000)}\n[Full tool output is saved in the session.]` : body, width - 2);
      const hidden = open ? 0 : Math.max(0, bodyLines.length - 4);
      lines.push({ text: `● ${name}${bodyLines.length > 4 ? open ? '  ▾' : '  ▸' : ''}`, kind: failedTool.test(body) ? 'error' : 'tool', entryId: entry.id });
      lines.push(...bodyLines.slice(0, open ? undefined : 4).map(line => ({ text: `  ${line.text}`, kind: 'muted' as const })));
      if (hidden) lines.push({ text: `  … ${hidden} more line${hidden === 1 ? '' : 's'} · click to expand`, kind: 'muted', entryId: entry.id });
    } else lines.push(...markdownLines(entry.text, width).map(line => ({ ...line, kind: entry.status === 'error' ? 'error' as const : 'muted' as const })));
    lines.push({ text: '', kind: 'text' });
  }
  if (live) {
    lines.push({ text: '◆ OLLIECHAT AI', kind: 'heading' });
    if (live.reasoning) {
      const thinking = markdownLines(live.reasoning, width - 2).map(line => ({ text: `┊ ${line.text}`, kind: 'muted' as const }));
      // Thinking stays visible while it streams; once the answer starts it folds to one line unless Ctrl+O expands it.
      if (showReasoning) lines.push(...thinking);
      else if (live.text || live.tool) lines.push({ text: `✻ Thought · ${count(estimateTokens(live.reasoning))} tokens · Ctrl+O to expand`, kind: 'muted' });
      else lines.push({ text: '✻ Thinking', kind: 'muted' }, ...thinking.slice(-8));
    }
    if (live.text) lines.push(...markdownLines(live.text + (live.tool ? '' : ' ▍'), width));
    if (live.tool) {
      const body = toolBody(live.tool.name, live.tool.arguments);
      lines.push({ text: `✎ ${toolPhase(live.tool.name, live.tool.arguments)}${body ? ` · ${count(body.length)} chars` : ''}`, kind: 'tool' });
      if (body) lines.push(...body.split('\n').slice(-8).flatMap(line => wrapLine(`│ ${line}`, width)).slice(-8).map(text => ({ text, kind: 'code' as const })), { text: '│ ▍', kind: 'code' });
    }
  }
  return lines;
}

export function Transcript({ lines, height, offset, onToggle }: { lines: TranscriptLine[]; height: number; offset: number; onToggle?: (entryId: string) => void }) {
  const end = Math.max(height, lines.length - offset);
  const visible = lines.slice(Math.max(0, end - height), end);
  return <Box flexDirection="column" height={height} overflow="hidden">
    {visible.map((line, index) => {
      const text = <Text wrap="truncate-end" color={lineColor[line.kind]} bold={line.kind === 'heading' || line.kind === 'user'}>
        {line.kind === 'text' ? <Inline text={line.text} /> : line.text || ' '}
      </Text>;
      return line.entryId && onToggle ? <Clickable key={index} height={1} onClick={() => onToggle(line.entryId!)}>{text}</Clickable> : <Box key={index} height={1}>{text}</Box>;
    })}
  </Box>;
}

/** Colours "+ " and "- " lines of an approval diff. */
export function diffKind(line: string): LineKind {
  return line.startsWith('+ ') ? 'added' : line.startsWith('- ') ? 'removed' : line === '  …' ? 'muted' : 'text';
}
export { lineColor };
