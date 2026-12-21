// The grade phase of a CI bench pass: `npm run bench:grade` (vitest with vitest.bench.config.ts). Run by the grade job of
// factory-bench's bench.yml, as its own account, on the tips that the run job saved (`saveRun` in save.ts). It is not part
// of `npm test`. Inputs from the environment:
//   BENCH_SET      a folder with tickets/, seeds/, hidden/ and VERSION (never on the agent's machine)
//   BENCH_RUNS     the run job's `runs/` folder
//   BENCH_OUT      folder for the results (one folder per trial with trial.json, and summary.json / summary.txt)
//   BENCH_TICKETS, BENCH_TRIALS   the trials the pass meant to run (so a missing one shows in the summary)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { grade, gradeStage, parseTicketMeta, safeName, type GradeResult } from './grade.js';
import { printSummary, summaryJson, trialJson, writeTrialFolder, type TrialJson } from './record.js';
import type { TrialEnd, TrialRun } from './trial.js';

const need = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`bench: ${name} is not set`);
  return v;
};
const MAX_OUTPUT = 20_000;

interface RunJson {
  id: string; trial: number; stage: string; jobs: number; ended: TrialEnd; results: string[];
  model: string; factoryCommit: string; harnessVersion: string; wallMs: number; reviewer: 'on' | 'off'; network: 'model-only' | 'open';
}

describe('bench grade', () => {
  it('grades the saved tips', () => {
    const set = resolve(need('BENCH_SET'));
    const runs = resolve(need('BENCH_RUNS'));
    const out = resolve(need('BENCH_OUT'));
    const ids = need('BENCH_TICKETS').split(',').map((s) => safeName('ticket id', s.trim())).filter(Boolean);
    const trials = Number(need('BENCH_TRIALS'));
    expect(Number.isInteger(trials) && trials > 0).toBe(true);
    mkdirSync(out, { recursive: true });
    const version = readFileSync(join(set, 'VERSION'), 'utf8').trim();
    const all: TrialJson[] = [];
    const expected: { id: string; trial: number }[] = [];
    for (const id of ids) {
      const ticket = parseTicketMeta(id, readFileSync(join(set, 'tickets', `${id}.md`), 'utf8'));
      for (let t = 1; t <= trials; t++) {
        expected.push({ id, trial: t });
        const dir = join(runs, `${id}-${t}`);
        if (!existsSync(join(dir, 'run.json'))) continue; // shows as "not run" in the summary
        const rj = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8')) as RunJson;
        const run: TrialRun = { stage: rj.stage, jobs: rj.jobs, ended: rj.ended, resultFiles: rj.results.map((n) => join(dir, 'results', n)), tipDir: join(dir, 'tip'), refusedGh: [] };
        let g: GradeResult | null = null;
        let output = '';
        if (rj.ended !== 'ceiling') {
          if ('command' in ticket.check) {
            g = grade({ tipDir: run.tipDir, hiddenDir: join(set, 'hidden', id), seedDir: join(set, 'seeds', ticket.app), ticket });
            output = g.output;
          } else {
            const pass = gradeStage(run, ticket);
            g = { pass, hidden: pass, seedTests: true, format: null, output: '' };
          }
        }
        const tj = trialJson({
          ticket: id, publicSolution: ticket.publicSolution, trial: t, factoryCommit: rj.factoryCommit, model: rj.model, harnessVersion: rj.harnessVersion,
          run, grade: g, reviewRounds: null, integrity: null, wallMs: rj.wallMs, reviewer: rj.reviewer, network: rj.network,
        });
        const artifacts: Record<string, string> = { 'grade-output.txt': output.slice(-MAX_OUTPUT) };
        rj.results.forEach((n, i) => { artifacts[`run-${i + 1}.json`] = readFileSync(join(dir, 'results', n), 'utf8'); });
        writeTrialFolder(join(out, `${id}-${t}`), tj, artifacts);
        all.push(tj);
      }
    }
    const s = summaryJson(all, { version, expected });
    writeFileSync(join(out, 'summary.json'), `${JSON.stringify(s, null, 2)}\n`);
    writeFileSync(join(out, 'summary.txt'), printSummary(s));
    expect(all.length > 0, 'no trial was graded').toBe(true);
  });
});
