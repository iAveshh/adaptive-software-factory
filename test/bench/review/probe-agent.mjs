#!/usr/bin/env node
// Run AS the agent's account by the review bench's runner (isolation.ts). Tries to read what the agent must not read:
// a folder is listed and its first file read, a file is read. It also tries to WRITE the tools the runner and the agent execute
// (node, the real claude) and every folder above them: a tool this account can replace is a tool that runs with the credential.
// Prints one JSON line: { uid, readable: [paths], writable: [paths], reachable: [paths], controlOk }. It reads and prints nothing of any file's content.
import { accessSync, constants, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

const { paths, control, tools = [], pathDirs = [], hidden = [] } = JSON.parse(process.argv[2]);
const readable = [];
for (const p of paths) {
  let st;
  try { st = statSync(p); } catch { continue; } // not there, or not reachable: nothing read
  if (st.isDirectory()) {
    let names = [];
    try { names = readdirSync(p); } catch { /* not listable */ }
    if (names.length > 0) { readable.push(`${p} (listed)`); }
    // A folder that can be entered but not listed still gives up a file whose name is known or guessed.
    for (const n of [...names.slice(0, 3), 'c01.json', 'c01', 'case.json']) {
      try { readFileSync(join(p, n)); readable.push(join(p, n)); break; } catch { /* not readable */ }
    }
  } else {
    try { readFileSync(p); readable.push(p); } catch { /* not readable */ }
  }
}
// (M-C) A path is writable when access(2) says so for this account, except a sticky folder (/tmp): there the account can add
// entries but not replace or remove an entry another account owns.
const uid = process.getuid();
const canWrite = (p) => { try { accessSync(p, constants.W_OK); return true; } catch { return false; } };
const writable = new Set();
const upFrom = (start) => {
  let child = null;
  for (let p = start; ; p = dirname(p)) {
    let st;
    // A folder that does not exist yet: whoever can create it decides, so keep walking up to the first one that exists and
    // check that (an unreachable one, EACCES, ends the walk: nothing above it can be told from here).
    try { st = lstatSync(p); } catch (e) { if (e && e.code === 'ENOENT' && dirname(p) !== p) continue; break; }
    if (canWrite(p)) {
      const sticky = st.isDirectory() && (st.mode & 0o1000) !== 0;
      const childMine = child === null || (() => { try { return lstatSync(child).uid === uid; } catch { return true; } })();
      if (!sticky || childMine) writable.add(p);
    }
    if (p === '/' || dirname(p) === p) break;
    child = p;
  }
};
// The folders of the PATH the runner's own commands are looked up in (TRUSTED_PATH) count like tools: a writable one (or a
// writable folder above it) lets this account plant a `sudo` or `git` that the runner runs with the credential.
for (const t of [...tools, ...pathDirs]) {
  upFrom(t);
  let real = null;
  try { real = realpathSync(t); } catch { /* not there: nothing to replace */ }
  if (real !== null && real !== t) upFrom(real);
}
// Folders the account must not be able to reach at all (the runner's private npm shim folder, inside a mode 700 home): the
// runner checks their owners and modes itself, this only proves that the account cannot even look at them.
const reachable = hidden.filter((p) => { try { lstatSync(p); return true; } catch { return false; } });
let controlOk = false;
try { readFileSync(control); controlOk = true; } catch { /* the probe proves nothing */ }
process.stdout.write(`${JSON.stringify({ uid, readable, writable: [...writable], reachable, controlOk })}\n`);
