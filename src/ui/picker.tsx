import { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import TextInput from 'ink-text-input';
import { safeText } from '../text.js';
import { theme as t } from './theme.js';

export interface Choice { value: string; label: string; description?: string }

export function Picker({ title, items, initialQuery = '', height, onSelect, onClose }: {
  title: string; items: Choice[]; initialQuery?: string; height: number;
  onSelect: (value: string) => void; onClose: () => void;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [index, setIndex] = useState(0);
  const filtered = items.filter(item => `${item.label} ${item.description ?? ''}`.toLowerCase().includes(query.toLowerCase()));
  const selected = Math.min(index, Math.max(0, filtered.length - 1));
  const size = Math.max(1, height - 7);
  const start = Math.max(0, selected - size + 1);
  useInput((_input, key) => {
    if (key.escape) onClose();
    if (key.upArrow) setIndex(value => Math.max(0, value - 1));
    if (key.downArrow || key.tab) setIndex(value => Math.min(filtered.length - 1, value + 1));
  });
  return <Box flexDirection="column" borderStyle="round" borderColor={t.purple} paddingX={2} paddingY={1} height={height}>
    <Text bold color={t.purple}>{title}<Text color={t.muted}>  {filtered.length}/{items.length}</Text></Text>
    <Box marginTop={1}><Text color={t.blue}>⌕ </Text><TextInput value={query} onChange={value => { setQuery(value); setIndex(0); }} placeholder="Type to filter…" onSubmit={() => { if (filtered[selected]) onSelect(filtered[selected]!.value); }} /></Box>
    <Box marginTop={1} flexDirection="column" flexGrow={1} overflow="hidden">
      {filtered.slice(start, start + size).map((item, i) => <Text key={item.value} wrap="truncate-end" color={start + i === selected ? t.text : t.muted}>
        <Text color={t.blue}>{start + i === selected ? '› ' : '  '}</Text>{safeText(item.label)}{item.description ? <Text color={t.faint}>  {safeText(item.description)}</Text> : ''}
      </Text>)}
      {!filtered.length && <Text color={t.muted}>No matches. Escape to close. Use /model ID for an unlisted model.</Text>}
    </Box>
    <Text color={t.faint}>↑ ↓ navigate   enter select   esc back</Text>
  </Box>;
}
