import { constants, lstatSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { Blocked } from '../cli/context.js';

/**
 * Opens a new output file of the app under AI review (network limits: the app is another account's, see
 * docs/superpowers/plans/2026-12-22-app-under-review-sandbox.md). `dir` must be a real folder of our own that group and
 * others cannot write; `name` a plain file name that does not exist yet. Created exclusively, mode 0600, append only, and
 * no link is followed: nothing another account planted is opened, reused or removed. The caller closes the handle.
 */
export function openOutput(dir: string, name: string): number {
  const fail = (why: string): Blocked => new Blocked(`output ${name} not opened: ${why}`, [`output ${name} not opened: ${why}`]);
  if (!/^[a-z][a-z.-]{0,30}$/.test(name)) throw fail('not a plain file name');
  let st;
  try {
    st = lstatSync(dir);
  } catch {
    throw fail(`${dir} is not there`);
  }
  if (!st.isDirectory() || st.uid !== process.getuid!() || (st.mode & 0o022) !== 0) throw fail(`${dir} is not a folder of our own that only we can write`);
  return openSync(join(dir, name), constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
}
