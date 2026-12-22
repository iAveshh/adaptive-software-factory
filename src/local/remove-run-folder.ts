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

const exists = (path: string): Promise<boolean> => lstat(path).then(() => true, () => false);

/**
 * Removes a run's worktree. Never throws.
 *
 * On Windows git does not remove it: `git worktree remove --force` may follow a junction and delete files outside the
 * folder. fs rm removes it (it unlinks links, and handles paths over 260 characters), then git forgets the worktree.
 * Elsewhere git removes it, and fs rm removes what git left.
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
  if (await exists(o.path)) o.warn(`warning: could not remove the run folder ${o.path} (${code}). It is a throwaway copy of the branch: it is safe to delete.`);
  await o.git(['worktree', 'prune']).catch(() => undefined);
}
