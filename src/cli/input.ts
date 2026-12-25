import { readFileSync, realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { Blocked, UsageError } from './context.js';

export const MAX_INPUT = 5 * 1024 * 1024;
/** A run's output (`--output-format stream-json`): it holds every tool result, so it is far larger than other inputs. */
export const MAX_RUN_OUTPUT = 256 * 1024 * 1024;

function inside(root: string, p: string): string | undefined {
  const rel = relative(root, p);
  if (rel === '' || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) return undefined;
  return rel;
}

/** Reads a --from file: regular file inside cwd, tmpdir or extraRoots, no dot-components, not in the evidence dir, <= `max` bytes (5 MiB). */
export function readFromFile(path: string, evidenceRoot: string, extraRoots: string[] = [], max = MAX_INPUT): string {
  let real: string;
  try {
    real = realpathSync(resolve(path));
  } catch (e) {
    throw new Blocked(`cannot read --from file: ${(e as Error).message}`);
  }
  const roots = [process.cwd(), tmpdir(), ...extraRoots].map((r) => {
    try {
      return realpathSync(r);
    } catch {
      return r;
    }
  });
  let rel: string | undefined;
  for (const r of roots) {
    rel = inside(r, real);
    if (rel !== undefined) break;
  }
  if (rel === undefined) throw new Blocked('--from must be a file inside the working directory or the temp directory');
  if (rel.split(sep).some((c) => c.startsWith('.'))) throw new Blocked('--from may not use hidden paths or .git');
  let evReal: string;
  try {
    evReal = realpathSync(evidenceRoot);
  } catch {
    evReal = resolve(evidenceRoot);
  }
  if (inside(evReal, real) !== undefined) throw new Blocked('--from may not be inside the evidence directory');
  const st = statSync(real);
  if (!st.isFile()) throw new Blocked('--from must be a regular file');
  if (st.size > max) throw new Blocked(`--from file exceeds ${max / (1024 * 1024)} MiB`);
  return readFileSync(real, 'utf8');
}

export async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) throw new UsageError('no --from given and stdin is a terminal; pipe content or pass --from');
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of process.stdin) {
    const b = c as Buffer;
    n += b.length;
    if (n > MAX_INPUT) throw new Blocked('stdin exceeds 5 MiB');
    chunks.push(b);
  }
  return Buffer.concat(chunks).toString('utf8');
}
