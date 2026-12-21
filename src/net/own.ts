import { randomBytes } from 'node:crypto';
import { accessSync, closeSync, constants, fchmodSync, fstatSync, lstatSync, openSync, readdirSync, readSync, renameSync, unlinkSync, writeSync, type Stats } from 'node:fs';

/**
 * `factory net own` (docs/superpowers/plans/2026-12-22-app-under-review-sandbox.md, decision 3): the take-back of the work
 * tree skips a file with more than one hard link (its inode may be shared with a file outside), so such a file can stay
 * writable to a network account. Harmless while the account is dead, not when the app under AI review runs as it beside
 * the reviewer. Every such file that is not ours, or that group or others may write, gets a new inode with the same content
 * and executable bit; then the whole tree is checked. No link is followed, one file system, no root.
 */
export interface OwnResult {
  replaced: number;
  /** Paths (relative to the tree, '.' for the tree) that are still not ours, writable by group or others, or unreadable. */
  bad: string[];
}

const SLASH = Buffer.from('/');
const under = (dir: Buffer, name: Buffer): Buffer => Buffer.concat([dir, SLASH, name]);

/** Every entry of the tree, the tree itself first. Links are entries and are never entered; neither is another file system. */
function walk(tree: Buffer, visit: (path: Buffer, st: Stats) => void, failed: (path: Buffer) => void): void {
  const dev = lstatSync(tree).dev;
  const todo: Buffer[] = [tree];
  visit(tree, lstatSync(tree));
  for (let dir = todo.pop(); dir !== undefined; dir = todo.pop()) {
    let names: Buffer[];
    try {
      names = readdirSync(dir, { encoding: 'buffer' });
    } catch {
      failed(dir);
      continue;
    }
    for (const name of names) {
      const path = under(dir, name);
      let st: Stats;
      try {
        st = lstatSync(path);
      } catch {
        failed(path);
        continue;
      }
      visit(path, st);
      if (st.isDirectory() && st.dev === dev) todo.push(path);
    }
  }
}

/** A new file with the content of `path`, in its place (an exclusive temporary file beside it, then a rename). */
function replace(dir: Buffer, path: Buffer): void {
  const from = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  const tmp = under(dir, Buffer.from(`.fx-own-${randomBytes(12).toString('hex')}`));
  let to: number | undefined;
  try {
    const st = fstatSync(from);
    if (!st.isFile()) throw new Error('not a regular file');
    to = openSync(tmp, 'wx', 0o600);
    const buf = Buffer.alloc(1 << 16);
    for (let n = readSync(from, buf, 0, buf.length, null); n > 0; n = readSync(from, buf, 0, buf.length, null)) {
      for (let done = 0; done < n;) done += writeSync(to, buf, done, n - done);
    }
    // Not the umask's: the content's readers and the executable bit stay, writing by others and setuid go.
    fchmodSync(to, st.mode & 0o755);
    renameSync(tmp, path);
  } catch (e) {
    if (to !== undefined) {
      try {
        unlinkSync(tmp);
      } catch {
        /* renamed or never there */
      }
    }
    throw e;
  } finally {
    closeSync(from);
    if (to !== undefined) closeSync(to);
  }
}

const foreign = (st: Stats, uid: number): boolean => st.uid !== uid || (st.mode & 0o022) !== 0;

export function ownTree(tree: string, uid: number = process.getuid!()): OwnResult {
  const root = Buffer.from(tree);
  if (!lstatSync(root).isDirectory()) throw new Error(`${tree} is not a folder`);
  // Collected before anything changes: two names of one file in the tree would else leave the second with one link.
  const shared: Buffer[] = [];
  walk(root, (path, st) => { if (st.isFile() && st.nlink > 1 && foreign(st, uid)) shared.push(path); }, () => undefined);
  let replaced = 0;
  for (const path of shared) {
    try {
      replace(path.subarray(0, path.lastIndexOf(SLASH)), path);
      replaced++;
    } catch {
      /* the check below reports it */
    }
  }
  const bad: string[] = [];
  const name = (p: Buffer): string => (p.length === root.length ? '.' : p.subarray(root.length + 1).toString('utf8'));
  walk(root, (path, st) => {
    if (st.isSymbolicLink()) return;
    let ok = !foreign(st, uid);
    if (ok && st.isFile()) {
      try {
        accessSync(path, constants.R_OK);
      } catch {
        ok = false;
      }
    }
    if (!ok) bad.push(name(path));
  }, (path) => bad.push(name(path)));
  return { replaced, bad };
}
