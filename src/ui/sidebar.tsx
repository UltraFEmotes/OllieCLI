import { Box, Text } from 'ink';
import { safeText } from '../text.js';
import type { McpServerState } from '../mcp.js';
import type { Mode, Todo } from '../types.js';
import { Clickable } from './clickable.js';
import { theme as t } from './theme.js';

export const sidebarWidth = 34;

export const modeStyle: Record<Mode, { label: string; color: string; hint: string }> = {
  agent: { label: '⏵⏵ agent', color: t.green, hint: 'edits & commands' },
  plan: { label: '⏸ plan', color: t.cyan, hint: 'read-only' },
  chat: { label: '◇ chat', color: t.blue, hint: 'no tools' },
};

export function contextColor(ratio: number): string {
  return ratio >= 0.8 ? t.red : ratio >= 0.6 ? t.amber : t.green;
}

function Section({ title, children, onClick }: { title: string; children?: React.ReactNode; onClick?: () => void }) {
  const body = <><Text color={t.faint} bold>{title}</Text>{children}</>;
  // Sections never shrink: on short terminals the panel clips at the bottom instead of overlapping lines.
  return onClick ? <Clickable flexDirection="column" marginBottom={1} flexShrink={0} onClick={onClick}>{body}</Clickable>
    : <Box flexDirection="column" marginBottom={1} flexShrink={0}>{body}</Box>;
}

export interface SidebarProps {
  height: number; title: string; mode: Mode; effort: string; model: string; branch?: string;
  contextTokens: number; contextWindow: number; todos: Todo[]; files: string[];
  servers: McpServerState[]; skills: number; commands: number; plugins: number; instructions: number;
  skipPermissions: boolean;
  onAction: (action: 'mode' | 'models' | 'compact' | 'mcp' | 'skills' | 'plugins' | 'memory' | 'permissions') => void;
}

export function Sidebar(props: SidebarProps) {
  const inner = sidebarWidth - 4;
  const ratio = Math.min(1, props.contextTokens / props.contextWindow);
  const filled = Math.round(ratio * (inner - 6));
  const done = props.todos.filter(todo => todo.status === 'completed').length;
  const style = modeStyle[props.mode];
  return <Box flexDirection="column" width={sidebarWidth} height={props.height} borderStyle="round" borderColor={t.faint} paddingX={1} overflow="hidden" flexShrink={0}>
    <Section title="SESSION">
      <Text color={t.text} wrap="truncate-end">{safeText(props.title)}</Text>
      {props.branch && <Text color={t.muted} wrap="truncate-end">⎇ {safeText(props.branch)}</Text>}
    </Section>
    <Section title="MODE · shift+tab" onClick={() => props.onAction('mode')}>
      <Text wrap="truncate-end"><Text color={style.color} bold>{style.label}</Text><Text color={t.faint}>  {style.hint}</Text></Text>
    </Section>
    <Clickable flexDirection="column" marginBottom={1} flexShrink={0} onClick={() => props.onAction('models')}>
      <Text color={t.faint} bold>MODEL</Text>
      <Text color={t.muted} wrap="truncate-end">{safeText(props.model) || 'choose with /models'}<Text color={t.faint}> · {props.effort}</Text></Text>
    </Clickable>
    <Section title="CONTEXT · click to compact" onClick={() => props.onAction('compact')}>
      <Text><Text color={contextColor(ratio)}>{'█'.repeat(filled)}</Text><Text color={t.faint}>{'░'.repeat(Math.max(0, inner - 6 - filled))}</Text><Text color={t.muted}> {Math.round(ratio * 100)}%</Text></Text>
      <Text color={t.faint}>~{Math.round(props.contextTokens / 1000)}k of {Math.round(props.contextWindow / 1000)}k tokens</Text>
    </Section>
    {props.todos.length > 0 && <Section title={`TASKS ${done}/${props.todos.length}`}>
      {props.todos.slice(0, 8).map((todo, index) => <Text key={index} wrap="truncate-end" color={todo.status === 'completed' ? t.faint : todo.status === 'in_progress' ? t.text : t.muted} strikethrough={todo.status === 'completed'}>
        <Text color={todo.status === 'completed' ? t.green : todo.status === 'in_progress' ? t.amber : t.faint}>{todo.status === 'completed' ? '✓ ' : todo.status === 'in_progress' ? '▶ ' : '○ '}</Text>{safeText(todo.content)}
      </Text>)}
      {props.todos.length > 8 && <Text color={t.faint}>+{props.todos.length - 8} more</Text>}
    </Section>}
    <Section title={`MCP · ${props.servers.filter(server => server.status === 'connected').length}/${props.servers.length}`} onClick={() => props.onAction('mcp')}>
      {props.servers.length ? props.servers.slice(0, 6).map(server => <Text key={server.name} wrap="truncate-end">
        <Text color={server.status === 'connected' ? t.green : server.status === 'connecting' ? t.amber : server.status === 'failed' ? t.red : t.faint}>{server.status === 'connected' ? '● ' : server.status === 'connecting' ? '◌ ' : '○ '}</Text>
        <Text color={t.muted}>{safeText(server.name)}</Text><Text color={t.faint}> {server.status === 'connected' ? `${server.tools.length} tools` : server.status}</Text>
      </Text>) : <Text color={t.faint}>none · /mcp to learn how</Text>}
    </Section>
    <Box flexDirection="column" marginBottom={1} flexShrink={0}>
      <Text color={t.faint} bold>EXTENSIONS</Text>
      <Clickable onClick={() => props.onAction('memory')}><Text color={t.muted} wrap="truncate-end"><Text color={props.instructions ? t.green : t.faint}>{props.instructions ? '✓' : '○'}</Text> AGENTS.md{props.instructions > 1 ? ` ×${props.instructions}` : ''}</Text></Clickable>
      <Clickable onClick={() => props.onAction('skills')}><Text color={t.muted}>✦ {props.skills} skill{props.skills === 1 ? '' : 's'} · {props.commands} command{props.commands === 1 ? '' : 's'}</Text></Clickable>
      <Clickable onClick={() => props.onAction('plugins')}><Text color={t.muted}>⧉ {props.plugins} plugin{props.plugins === 1 ? '' : 's'}</Text></Clickable>
    </Box>
    {props.files.length > 0 && <Section title={`CHANGED · ${props.files.length}`}>
      {props.files.slice(-6).map(file => <Text key={file} color={t.muted} wrap="truncate-start">{safeText(file)}</Text>)}
    </Section>}
    <Box flexGrow={1} />
    <Clickable flexShrink={0} onClick={() => props.onAction('permissions')}>
      <Text color={props.skipPermissions ? t.amber : t.faint}>{props.skipPermissions ? '▲ approvals off · click to restore' : '● approvals on'}</Text>
    </Clickable>
  </Box>;
}
