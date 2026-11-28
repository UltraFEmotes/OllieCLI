import { stripVTControlCharacters } from 'node:util';
import type { DOMElement } from 'ink';
import sliceAnsi from 'slice-ansi';
import stringWidth from 'string-width';
import type { Point } from './mouse.js';

type Renderer = (node: DOMElement, screenReader: boolean) => { output: string };

// Ink does not export its frame renderer; load it by file so a selection can read exactly what is on screen.
// If a future Ink moves the file, selection quietly turns off and everything else keeps working.
let renderer: Renderer | undefined;
try {
  renderer = (await import(new URL('./renderer.js', import.meta.resolve('ink')).href) as { default: Renderer }).default;
} catch { renderer = undefined; }

export const selectionAvailable = () => Boolean(renderer);

/** Orders two points so the selection always runs top-left to bottom-right, as a terminal selects. */
export function orderPoints(a: Point, b: Point): [Point, Point] {
  return a.y < b.y || (a.y === b.y && a.x <= b.x) ? [a, b] : [b, a];
}

/** Left and right screen columns [from, to) a selection may cover, such as the conversation beside the side panel. */
export type Bounds = [number, number];

/** Columns [from, to) selected on `row`, or undefined when the row is outside the selection. */
export function rowSpan(row: number, a: Point, b: Point, bounds: Bounds): [number, number] | undefined {
  const [start, end] = orderPoints(a, b);
  if (row < start.y || row > end.y) return undefined;
  const from = Math.max(bounds[0], row === start.y ? start.x : 0);
  const to = Math.min(bounds[1], row === end.y ? end.x + 1 : Number.MAX_SAFE_INTEGER);
  return to > from ? [from, to] : undefined;
}

/** The plain text between two screen points, with trailing spaces removed from each line. */
export function selectedText(lines: string[], a: Point, b: Point, bounds: Bounds = [0, Number.MAX_SAFE_INTEGER]): string {
  const [start, end] = orderPoints(a, b);
  const result: string[] = [];
  for (let row = start.y; row <= end.y; row++) {
    const span = rowSpan(row, a, b, bounds);
    result.push(span ? stripVTControlCharacters(sliceAnsi(lines[row] ?? '', span[0], span[1])).trimEnd() : '');
  }
  return result.join('\n').replace(/^\n+|\n+$/g, '');
}

/** Positions at `row` and draws `content`; erasing the rest only when the row is short, since erasing at the right edge can eat the last cell. */
function paint(row: number, content: string, width: number): string {
  return `\x1b[${row + 1};1H\x1b[0m${content}\x1b[0m${stringWidth(content) < width ? '\x1b[K' : ''}`;
}

function rootOf(node: DOMElement): DOMElement {
  let root = node;
  while (root.parentNode) root = root.parentNode;
  return root;
}

/**
 * Highlights a selection by drawing over the rows Ink has already painted, then repaints them as they were.
 * The cursor is saved and restored around each write so Ink's own incremental updates stay in place.
 */
export class Selection {
  private painted = new Set<number>();
  private anchor: DOMElement | undefined;

  constructor(private stdout: NodeJS.WriteStream) {}

  attach(node: DOMElement | null) { if (node) this.anchor = node; }

  private frame(): string[] | undefined {
    if (!renderer || !this.anchor) return undefined;
    return renderer(rootOf(this.anchor), false).output.split('\n');
  }

  /** Paints the selection from `a` to `b` and returns the selected text. */
  update(a: Point, b: Point, bounds: Bounds = [0, this.stdout.columns || 80]): string {
    const lines = this.frame();
    if (!lines) return '';
    const width = this.stdout.columns || 80;
    const rows = new Set<number>();
    let output = '\x1b7';
    for (let row = Math.min(a.y, b.y); row <= Math.max(a.y, b.y); row++) {
      const span = rowSpan(row, a, b, [bounds[0], Math.min(bounds[1], width)]);
      if (!span) continue;
      rows.add(row);
      const line = lines[row] ?? '';
      const before = sliceAnsi(line, 0, span[0]);
      const middle = stripVTControlCharacters(sliceAnsi(line, span[0], span[1]));
      const end = Math.min(span[1], width);
      // Pad short rows so the highlight starts at the pressed column and reaches the end of the span.
      const content = `${before}\x1b[0m${' '.repeat(Math.max(0, span[0] - stringWidth(before)))}\x1b[7m${middle}${' '.repeat(Math.max(0, end - span[0] - stringWidth(middle)))}\x1b[27m${sliceAnsi(line, span[1])}`;
      output += paint(row, content, width);
    }
    // Rows that left the selection (the drag shrank) go back to normal.
    for (const row of this.painted) if (!rows.has(row)) output += paint(row, lines[row] ?? '', width);
    this.painted = rows;
    this.stdout.write(`${output}\x1b8`);
    return selectedText(lines, a, b, bounds);
  }

  /** Repaints the highlighted rows from the current frame. */
  clear() {
    const lines = this.frame();
    if (!lines || !this.painted.size) { this.painted.clear(); return; }
    let output = '\x1b7';
    for (const row of this.painted) output += paint(row, lines[row] ?? '', this.stdout.columns || 80);
    this.painted.clear();
    this.stdout.write(`${output}\x1b8`);
  }
}
