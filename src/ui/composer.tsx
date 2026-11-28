import { Text } from 'ink';
import stringWidth from 'string-width';
import { graphemes } from '../text.js';
import { theme as t } from './theme.js';

interface Cell { text: string; index: number }

export function composerLayout(input: string, cursor: number, width: number) {
  const rows: Cell[][] = [[]];
  const characters = graphemes(input);
  let used = 0;
  for (const [index, text] of [...characters, ' '].entries()) {
    if (text === '\n') {
      rows.at(-1)!.push({ text: ' ', index }); rows.push([]); used = 0;
    } else {
      const size = stringWidth(text);
      if (used + size > width) { rows.push([]); used = 0; }
      rows.at(-1)!.push({ text, index }); used += size;
    }
  }
  const cursorRow = Math.max(0, rows.findIndex(row => row.some(cell => cell.index === cursor)));
  return { rows, cursorRow };
}

export function ComposerLines({ layout, cursor, active, height }: { layout: ReturnType<typeof composerLayout>; cursor: number; active: boolean; height: number }) {
  const start = Math.max(0, layout.cursorRow - height + 1);
  return <>{layout.rows.slice(start, start + height).map((row, index) => <Text key={index} color={t.text} wrap="truncate-end">
    {row.map(cell => <Text key={cell.index} inverse={active && cell.index === cursor}>{cell.text}</Text>)}
  </Text>)}</>;
}
