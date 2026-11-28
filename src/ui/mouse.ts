import { EventEmitter } from 'node:events';

// SGR mouse reports: ESC [ < button ; column ; row (M press | m release).
const mouseReport = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g; // eslint-disable-line no-control-regex
const enable = '\x1b[?1000h\x1b[?1006h';
const disable = '\x1b[?1000l\x1b[?1006l';

/** Emits `scroll` with -1 (wheel up) or 1 (wheel down), and `click` with zero-based { x, y } for a left click. */
export const mouse = new EventEmitter();

export type MouseEvent = { kind: 'wheel'; direction: -1 | 1 } | { kind: 'click'; x: number; y: number };

export function wheelDirection(button: number): -1 | 1 | undefined {
  // Bits 4, 8, and 16 carry Shift, Meta, and Ctrl; the remainder identifies the wheel.
  const base = button & ~28;
  return base === 64 ? -1 : base === 65 ? 1 : undefined;
}

export function stripMouseReports(text: string, onEvent: (event: MouseEvent) => void): string {
  return text.replace(mouseReport, (_match, button: string, column: string, row: string, action: string) => {
    const code = Number(button);
    const direction = wheelDirection(code);
    if (direction) onEvent({ kind: 'wheel', direction });
    // Left button press (no motion bit); terminal coordinates are one-based.
    else if ((code & ~28) === 0 && action === 'M') onEvent({ kind: 'click', x: Number(column) - 1, y: Number(row) - 1 });
    return '';
  });
}

/**
 * Captures the mouse wheel so it scrolls the conversation instead of the terminal's own scrollback.
 * Mouse reports are removed from stdin before Ink parses keys, so they never reach the composer or pickers.
 */
export function captureMouse(stdin: NodeJS.ReadStream, stdout: NodeJS.WriteStream): () => void {
  const read = stdin.read.bind(stdin);
  stdin.read = ((size?: number) => {
    const chunk = read(size) as string | Buffer | null;
    if (chunk === null) return chunk;
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    if (!text.includes('\x1b[<')) return chunk;
    const remaining = stripMouseReports(text, event => event.kind === 'wheel' ? mouse.emit('scroll', event.direction) : mouse.emit('click', event.x, event.y));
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
