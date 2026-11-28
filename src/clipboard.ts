import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

export interface ImageData { mime: string; data: Buffer }

const MAX_IMAGE = 8 * 1024 * 1024;
const imageTypes: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };

function run(command: string, args: string[], encoding: 'buffer' | 'utf8' = 'utf8'): Promise<Buffer | string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { encoding, maxBuffer: 64 * 1024 * 1024, timeout: 10_000, windowsHide: true }, (error, stdout) => error ? reject(error) : resolve(stdout));
  });
}

function sniff(data: Buffer): string | undefined {
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (data[0] === 0xff && data[1] === 0xd8) return 'image/jpeg';
  if (data.subarray(0, 4).toString('latin1') === 'GIF8') return 'image/gif';
  if (data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return undefined;
}

/** Reads an image from the system clipboard, or undefined when it holds none. */
export async function clipboardImage(): Promise<ImageData | undefined> {
  let data: Buffer | undefined;
  try {
    if (process.platform === 'darwin') {
      // AppleScript prints the PNG as «data PNGf<hex>».
      const output = String(await run('osascript', ['-e', 'the clipboard as «class PNGf»']));
      const hex = /«data PNGf([0-9A-Fa-f]+)»/.exec(output)?.[1];
      data = hex ? Buffer.from(hex, 'hex') : undefined;
    } else if (process.platform === 'win32') {
      const script = 'Add-Type -AssemblyName System.Windows.Forms; $i=[Windows.Forms.Clipboard]::GetImage(); if ($i) { $m=New-Object IO.MemoryStream; $i.Save($m,[Drawing.Imaging.ImageFormat]::Png); [Convert]::ToBase64String($m.ToArray()) }';
      const output = String(await run('powershell', ['-NoProfile', '-STA', '-Command', script])).trim();
      data = output ? Buffer.from(output, 'base64') : undefined;
    } else {
      data = await run('wl-paste', ['--no-newline', '--type', 'image/png'], 'buffer').catch(() => run('xclip', ['-selection', 'clipboard', '-t', 'image/png', '-o'], 'buffer')) as Buffer;
    }
  } catch { return undefined; }
  const mime = data && sniff(data);
  if (!data || !mime) return undefined;
  if (data.length > MAX_IMAGE) throw new Error('The clipboard image is larger than 8 MB.');
  return { mime, data };
}

/** A pasted or dragged-in path to an image file, as terminals insert it (quoted or with escaped spaces). */
export async function imageFromPath(text: string, cwd: string): Promise<ImageData | undefined> {
  const trimmed = text.trim();
  if (!trimmed || trimmed.includes('\n') || trimmed.length > 1024) return undefined;
  const unquoted = trimmed.replace(/^(['"])(.*)\1$/, '$2').replace(/\\(.)/g, '$1').replace(/^file:\/\//, '');
  const mime = imageTypes[path.extname(unquoted).toLowerCase()];
  if (!mime) return undefined;
  const file = path.resolve(cwd, unquoted);
  const info = await stat(file).catch(() => undefined);
  if (!info?.isFile()) return undefined;
  if (info.size > MAX_IMAGE) throw new Error(`${path.basename(file)} is larger than 8 MB.`);
  const data = await readFile(file);
  return { mime: sniff(data) ?? mime, data };
}

export function dataUrl(image: ImageData): string {
  return `data:${image.mime};base64,${image.data.toString('base64')}`;
}

function pipe(command: string, args: string[], input: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, { timeout: 5_000, windowsHide: true }, error => error ? reject(error) : resolve());
    child.stdin?.end(input);
  });
}

/**
 * Puts text on the system clipboard. The native tool covers local terminals (including ones without OSC 52, such as
 * Terminal.app); OSC 52 also reaches the user's own clipboard over SSH in terminals that support it.
 */
export async function copyText(text: string, stdout: NodeJS.WriteStream = process.stdout): Promise<boolean> {
  if (stdout.isTTY) stdout.write(`\x1b]52;c;${Buffer.from(text).toString('base64')}\x07`);
  try {
    if (process.platform === 'darwin') await pipe('pbcopy', [], text);
    else if (process.platform === 'win32') await pipe('powershell', ['-NoProfile', '-Command', '$input | Set-Clipboard'], text);
    else await pipe('wl-copy', [], text).catch(() => pipe('xclip', ['-selection', 'clipboard'], text));
    return true;
  } catch { return Boolean(stdout.isTTY); }
}
