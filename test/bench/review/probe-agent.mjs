#!/usr/bin/env node
// Run AS the agent's account by the review bench's runner (isolation.ts). Tries to read what the agent must not read:
// a folder is listed and its first file read, a file is read. Prints one JSON line: { uid, readable: [paths], controlOk }.
// It reads and prints nothing of any file's content.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const { paths, control } = JSON.parse(process.argv[2]);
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
let controlOk = false;
try { readFileSync(control); controlOk = true; } catch { /* the probe proves nothing */ }
process.stdout.write(`${JSON.stringify({ uid: process.getuid(), readable, controlOk })}\n`);
