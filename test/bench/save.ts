// Saves one bench trial for the grade job (bench.yml of factory-bench). Test support only, never bundled.
import { copyFileSync, cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scrubSecrets } from '../../src/evidence/scrub.js';

/** Text files of a tip are scrubbed of the credential values and of token patterns; a file that is not text is left. */
export function scrubTree(dir: string, secrets: string[]): void {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const f = join(dir, e.name);
    if (e.isDirectory()) scrubTree(f, secrets);
    else if (e.isFile()) {
      const buf = readFileSync(f);
      if (buf.includes(0)) continue;
      const text = buf.toString('utf8');
      const clean = scrubSecrets(text, secrets);
      if (clean !== text) writeFileSync(f, clean);
    }
  }
}

/**
 * What the grade job needs from one trial, in `<out>/runs/<id>-<trial>/`: `run.json`, `results/run-N.json` (the agent
 * runs' own result files) and `tip/` (the branch tip, no `.git`, no `node_modules`, scrubbed). The tip is agent-written
 * code and is only ever executed by the grade job, as its own account.
 */
export function saveRun(out: string, id: string, trial: number, r: { stage: string; jobs: number; ended: string; resultFiles: string[]; tipDir: string }, meta: Record<string, unknown>, secrets: string[]): void {
  const dir = join(out, 'runs', `${id}-${trial}`);
  mkdirSync(join(dir, 'results'), { recursive: true });
  const results = r.resultFiles.map((f, i) => {
    const name = `run-${i + 1}.json`;
    copyFileSync(f, join(dir, 'results', name));
    return name;
  });
  cpSync(r.tipDir, join(dir, 'tip'), { recursive: true, filter: (src) => !/(^|\/)(\.git|node_modules)$/.test(src) });
  scrubTree(join(dir, 'tip'), secrets);
  scrubTree(join(dir, 'results'), secrets);
  writeFileSync(join(dir, 'run.json'), JSON.stringify({ id, trial, stage: r.stage, jobs: r.jobs, ended: r.ended, results, ...meta }, null, 2));
}
