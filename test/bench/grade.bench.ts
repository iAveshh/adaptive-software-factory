// The grade phase of a CI bench pass: `npm run bench:grade` (vitest with vitest.bench.config.ts). Run by the grade job of
// factory-bench's bench.yml, as the runner's user, on the tips that the run job saved (`saveRun` in save.ts). It is not part
// of `npm test`. The grader and the results belong to the runner's user; only the tip's own commands run as the other
// account, through BENCH_GRADE_AS (see grade-as.ts). Inputs from the environment:
//   BENCH_SET      a folder with tickets/, seeds/, hidden/ and VERSION (never on the agent's machine)
//   BENCH_RUNS     the run job's `runs/` folder
//   BENCH_OUT      folder for the results (one folder per trial with trial.json, and summary.json / summary.txt)
//   BENCH_TICKETS, BENCH_TRIALS   the trials the pass meant to run (so a missing one shows in the summary)
//   BENCH_GRADE_AS      (CI) the account that runs the tip's commands; with BENCH_AS_SCRIPT (bench-as.sh) and
//                       BENCH_NET_LIST (the proxy's list file, which the grader switches between install and checks)
import { describe, expect, it } from 'vitest';
import { safeName } from './grade.js';
import { gradeAsFromEnv } from './grade-as.js';
import { gradePass } from './grade-pass.js';

const need = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`bench: ${name} is not set`);
  return v;
};

describe('bench grade', () => {
  it('grades the saved tips', () => {
    const ids = need('BENCH_TICKETS').split(',').map((s) => safeName('ticket id', s.trim())).filter(Boolean);
    const trials = Number(need('BENCH_TRIALS'));
    expect(Number.isInteger(trials) && trials > 0).toBe(true);
    const { all } = gradePass({ set: need('BENCH_SET'), runs: need('BENCH_RUNS'), out: need('BENCH_OUT'), ids, trials, as: gradeAsFromEnv(process.env) });
    expect(all.length > 0, 'no trial was graded').toBe(true);
  });
});
