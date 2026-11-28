import { EventEmitter } from 'node:events';

// SGR mouse reports: ESC [ < button ; column ; row (M press/motion | m release).
const mouseReport = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g; // eslint-disable-line no-control-regex
// 1002 reports motion while a button is held, which is what makes drag-to-select possible.
const enable = '\x1b[?1002h\x1b[?1006h';
const disable = '\x1b[?1002l\x1b[?1000l\x1b[?1006l';

/**
 * Emits `scroll` with -1 (wheel up) or 1 (wheel down), `click` with zero-based (x, y) for a left click without movement,
 * and `select` with (from, to, done) while the left button drags across the screen.
 */
export const mouse = new EventEmitter();

export interface Point { x: number; y: number }

export type MouseEvent = { kind: 'wheel'; direction: -1 | 1 }
  | { kind: 'press' | 'drag' | 'release'; x: number; y: number };

export function wheelDirection(button: number): -1 | 1 | undefined {
  // Bits 4, 8, and 16 carry Shift, Meta, and Ctrl; the remainder identifies the wheel.
  const base = button & ~28;
  return base === 64 ? -1 : base === 65 ? 1 : undefined;
}

export function stripMouseReports(text: string, onEvent: (event: MouseEvent) => void): string {
  return text.replace(mouseReport, (_match, button: string, column: string, row: string, action: string) => {
    const code = Number(button);
    const direction = wheelDirection(code);
    // Terminal coordinates are one-based.
    const point = { x: Number(column) - 1, y: Number(row) - 1 };
    if (direction) onEvent({ kind: 'wheel', direction });
    else if ((code & ~28) === 0) onEvent({ kind: action === 'M' ? 'press' : 'release', ...point });
    // Motion bit (32) with the left button held.
    else if ((code & ~28) === 32 && action === 'M') onEvent({ kind: 'drag', ...point });
    return '';
  });
}

/** Passes wheel events through and turns left-button events into clicks (press and release in place) and selections (press, drag, release). */
export function gestures(emit: (name: 'scroll' | 'click' | 'select', ...args: unknown[]) => void): (event: MouseEvent) => void {
  let start: Point | undefined;
  let dragging = false;
  return event => {
    if (event.kind === 'wheel') { emit('scroll', event.direction); return; }
    if (event.kind === 'press') { start = { x: event.x, y: event.y }; dragging = false; return; }
    if (!start) return;
    const point = { x: event.x, y: event.y };
    if (event.kind === 'drag') {
      if (!dragging && point.x === start.x && point.y === start.y) return;
      dragging = true;
      emit('select', start, point, false);
      return;
    }
    if (dragging) emit('select', start, point, true);
    else emit('click', start.x, start.y);
    start = undefined; dragging = false;
  };
}

/**
 * Captures the mouse so the wheel scrolls the conversation instead of the terminal's own scrollback.
 * Mouse reports are removed from stdin before Ink parses keys, so they never reach the composer or pickers.
 */
export function captureMouse(stdin: NodeJS.ReadStream, stdout: NodeJS.WriteStream): () => void {
  const read = stdin.read.bind(stdin);
  const handle = gestures((name, ...args) => mouse.emit(name, ...args));
  stdin.read = ((size?: number) => {
    const chunk = read(size) as string | Buffer | null;
    if (chunk === null) return chunk;
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    if (!text.includes('\x1b[<')) return chunk;
    const remaining = stripMouseReports(text, handle);
    return typeof chunk === 'string' ? remaining : Buffer.from(remaining);
  }) as typeof stdin.read;
  stdout.write(enable);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    stdin.read = read as typeof stdin.read;
    stdout.write(disable);
  };
  // Never leave the user's shell reporting mouse events, even after a crash.
  process.once('exit', release);
  return release;
}
