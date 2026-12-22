import { lstat, rm } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';

export interface RemoveRunFolder {
  git: (args: string[]) => Promise<string>;
  /** The worktree this run made, and the temp directory it made it in. */
  path: string;
  tmp: string;
  platform?: NodeJS.Platform;
  rm?: typeof rm;
  warn: (line: string) => void;
}

/** Only ENOENT means gone: after any other error the folder may still be there. */
const exists = (path: string): Promise<boolean> => lstat(path).then(() => true, (e: NodeJS.ErrnoException) => e.code !== 'ENOENT');

/**
 * Removes a run's worktree. Never throws.
 *
 * On Windows git does not remove it: `git worktree remove --force` may follow a junction and delete files outside the
 * folder. fs rm removes it (it unlinks links, and handles paths over 260 characters), then git drops the record of this
 * worktree. Elsewhere git removes it, and fs rm removes what git left.
 *
 * git is asked about a folder only once it is gone, and never with `git worktree prune`, which would also drop the
 * records of the user's other worktrees whose folders are missing for now (on an unplugged drive, say).
 */
export async function removeRunFolder(o: RemoveRunFolder): Promise<void> {
  if (!basename(o.path).startsWith('factory-run-') || resolve(dirname(o.path)) !== resolve(o.tmp)) {
    o.warn(`warning: ${o.path} is not a run folder of this run; it was not removed.`);
    return;
  }
  if ((o.platform ?? process.platform) !== 'win32') {
    await o.git(['worktree', 'remove', '--force', o.path]).catch(() => undefined);
    if (!(await exists(o.path))) return;
  }
  let code = 'unknown error';
  try {
    await (o.rm ?? rm)(o.path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (e) {
    code = (e as NodeJS.ErrnoException).code ?? code;
  }
  if (await exists(o.path)) {
    o.warn(`warning: could not remove the run folder ${o.path} (${code}). It is a throwaway copy of the branch: it is safe to delete.`);
    return;
  }
  // The folder's name has a random part, so it names this worktree when git knows it by another spelling of the path.
  await o.git(['worktree', 'remove', '--force', o.path])
    .catch(() => o.git(['worktree', 'remove', '--force', basename(o.path)]))
    .catch(() => undefined);
}
