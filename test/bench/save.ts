// Saves one bench trial for the grade job (bench.yml of factory-bench). Test support only, never bundled.
import { copyFileSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scrubSecrets, scrubValuesAndTokens } from '../../src/evidence/scrub.js';

/** Text files are scrubbed of the credential values and token patterns (code = true: no header-syntax rules, so the tip still runs); a file that is not text is left. */
export function scrubTree(dir: string, secrets: string[], code = false): void {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const f = join(dir, e.name);
    if (e.isDirectory()) scrubTree(f, secrets, code);
    else if (e.isFile()) {
      const buf = readFileSync(f);
      if (buf.includes(0)) continue;
      const text = buf.toString('utf8');
      const clean = code ? scrubValuesAndTokens(text, secrets) : scrubSecrets(text, secrets);
      if (clean !== text) writeFileSync(f, clean);
    }
  }
}

const SKIP_TIP = new Set(['.git', 'node_modules']);

/**
 * Copies the regular files and directories of `src` to `dst` (made if missing). A symlink, a device, a socket or a fifo
 * is never followed and never copied; a hard link is copied as a file of its own (same bytes, no shared inode). Returns the
 * number of entries left out.
 */
export function copyRegular(src: string, dst: string, skip: Set<string> = new Set()): number {
  let dropped = 0;
  mkdirSync(dst, { recursive: true });
  for (const e of readdirSync(src)) {
    if (skip.has(e)) continue;
    const s = join(src, e);
    const st = lstatSync(s);
    if (st.isDirectory()) dropped += copyRegular(s, join(dst, e), skip);
    else if (st.isFile()) copyFileSync(s, join(dst, e));
    else dropped++;
  }
  return dropped;
}

/**
 * What the grade job needs from one trial, in `<out>/runs/<id>-<trial>/`: `run.json`, `results/run-N.json` (the agent
 * runs' own result files) and `tip/` (the branch tip, no `.git`, no `node_modules`, scrubbed). The tip is agent-written
 * code and is only ever executed by the grade job, as its own account.
 */
export function saveRun(out: string, id: string, trial: number, r: { stage: string; jobs: number; ended: string; resultFiles: string[]; tipDir: string }, meta: Record<string, unknown>, secrets: string[]): number {
  const dir = join(out, 'runs', `${id}-${trial}`);
  mkdirSync(join(dir, 'results'), { recursive: true });
  let dropped = 0;
  const results: string[] = [];
  for (const f of r.resultFiles) {
    // A result file is the agent's: a link or a special file is dropped, never followed.
    if (!lstatSync(f).isFile()) {
      dropped++;
      continue;
    }
    const name = `run-${results.length + 1}.json`;
    copyFileSync(f, join(dir, 'results', name));
    results.push(name);
  }
  dropped += copyRegular(r.tipDir, join(dir, 'tip'), SKIP_TIP);
  scrubTree(join(dir, 'tip'), secrets, true);
  scrubTree(join(dir, 'results'), secrets);
  writeFileSync(join(dir, 'run.json'), JSON.stringify({ id, trial, stage: r.stage, jobs: r.jobs, ended: r.ended, results, dropped, ...meta }, null, 2));
  return dropped;
}
