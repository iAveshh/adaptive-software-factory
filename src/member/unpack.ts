// A release's package file is unpacked here, so that no program of the computer takes part. `npm pack` writes plain
// ustar entries, files and folders only: every other entry (a link, a device, a pax or GNU header) is refused.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gunzipSync } from 'node:zlib';

const MAX_MB = 100;
const BLOCK = 512;

interface Entry { path: string[]; folder: boolean; mode: number; body: Buffer }

/** The text of a header field, which ends at its first NUL. */
const field = (h: Buffer, at: number, length: number): string => h.subarray(at, at + length).toString('utf8').split('\0')[0]!;

/** A number field: octal digits, then spaces or NUL; NaN for anything else. */
const octal = (h: Buffer, at: number, length: number): number => {
  const digits = field(h, at, length).trim();
  return /^[0-7]+$/.test(digits) ? parseInt(digits, 8) : NaN;
};

/** The sum of the header's bytes, with its own field (148 to 155) counted as spaces. */
const checksum = (h: Buffer): number => h.reduce((sum, byte, i) => sum + (i >= 148 && i < 156 ? 32 : byte), 0);

/**
 * The entries of a tar file; 'unsafe' when one could be written outside `package/`, 'long' for a pax or GNU header (which
 * `npm pack` writes for a name that a plain entry cannot hold), undefined when it is no tar.
 */
function entries(tar: Buffer): Entry[] | 'unsafe' | 'long' | undefined {
  const out: Entry[] = [];
  // A whole block of zeros ends the file.
  for (let at = 0; at + BLOCK <= tar.length && !tar.subarray(at, at + BLOCK).every((b) => b === 0);) {
    const h = tar.subarray(at, at + BLOCK);
    const size = octal(h, 124, 12);
    const mode = octal(h, 100, 8);
    at += BLOCK;
    if (!field(h, 257, 6).startsWith('ustar') || octal(h, 148, 8) !== checksum(h) || Number.isNaN(mode) || !(at + size <= tar.length)) return undefined;
    const prefix = field(h, 345, 155);
    const name = `${prefix === '' ? '' : `${prefix}/`}${field(h, 0, 100)}`;
    const type = field(h, 156, 1);
    if (['x', 'g', 'L', 'K'].includes(type)) return 'long';
    const path = name.replace(/\/$/, '').split('/');
    const safe = ['', '0', '5'].includes(type) && name.startsWith('package/') && !name.includes('\\') && !path.includes('..');
    if (!safe) return 'unsafe';
    out.push({ path, folder: type === '5', mode, body: tar.subarray(at, at + size) });
    at += Math.ceil(size / BLOCK) * BLOCK;
  }
  return out.length === 0 ? undefined : out;
}

/** Writes the files of the .tgz into the new folder `dir`; why not, as the end of a sentence about the file. */
export function unpack(tgz: Buffer, dir: string): string | undefined {
  const no = 'could not be unpacked';
  try {
    const found = entries(gunzipSync(tgz, { maxOutputLength: MAX_MB * 1024 * 1024 }));
    if (found === 'unsafe') return 'holds a file that could be written outside its folder';
    if (found === 'long') return 'holds a file name that is too long or not plain ASCII, which is not unpacked here';
    if (found === undefined) return no;
    mkdirSync(dir);
    for (const e of found) {
      const to = join(dir, ...e.path);
      mkdirSync(e.folder ? to : dirname(to), { recursive: true });
      // 'wx': a name that comes twice is refused.
      if (!e.folder) writeFileSync(to, e.body, { flag: 'wx', mode: e.mode & 0o777 });
    }
    return undefined;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE' ? `unpacks to more than ${MAX_MB} MB` : no;
  }
}
