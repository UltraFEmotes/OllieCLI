/* eslint-disable no-control-regex -- Removing terminal control bytes is the purpose of these expressions. */
// Strip terminal control sequences from provider output and workspace content.
export function safeText(value: string): string {
  return value
    .replace(/\x1b\][\s\S]*?(?:\x07|\x1b\\|$)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[ -/]*[@-~]/g, '')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export function graphemes(text: string): string[] {
  return [...segmenter.segment(text)].map(part => part.segment);
}

export function estimateTokens(text: string): number {
  return text ? Math.max(1, Math.ceil(Buffer.byteLength(text, 'utf8') / 4)) : 0;
}

export function duration(ms: number): string {
  return ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60_000)}m ${Math.floor(ms / 1000) % 60}s`;
}

export function count(value: number): string {
  return value >= 10_000 ? `${(value / 1000).toFixed(1)}k` : value.toLocaleString('en-US');
}

export function errorMessage(error: unknown): string {
  return safeText(error instanceof Error ? error.message : String(error));
}
