import { chmodSync, lstatSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/** Gives the owner rwx on every folder of the tree. lstat first: a symlink is never followed or changed. */
function openFolders(path: string): void {
  try {
    const st = lstatSync(path);
    if (!st.isDirectory()) return;
    chmodSync(path, (st.mode & 0o7777) | 0o700);
    for (const name of readdirSync(path)) openFolders(join(path, name));
  } catch {
    /* the second removal says what is left */
  }
}

/**
 * Removes a throwaway folder that project commands wrote into, read-only trees too (Go's module cache is one). It never
 * throws: a folder left behind must not cost a test result.
 */
export function removeTree(dir: string): void {
  const remove = (): void => rmSync(dir, { recursive: true, force: true });
  try {
    try {
      remove();
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'EACCES' && code !== 'EPERM') throw e;
      openFolders(dir);
      remove();
    }
  } catch (e) {
    process.stderr.write(`warning: could not remove ${dir} (${(e as NodeJS.ErrnoException).code ?? 'unknown error'})\n`);
  }
}
