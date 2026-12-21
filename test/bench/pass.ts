// The loop of a pass: trials in order, each with its share of the money left, and a stop of the whole pass when the
// ceiling is reached. Kept apart from run.bench.ts so that it can be tested without a model or a pipeline.
import { costUnknown, share, spentSoFar } from './budget.js';
import type { TrialEnd } from './trial.js';

export interface PassTrial {
  id: string;
  trial: number;
  ended: TrialEnd;
  resultFiles: string[];
  /** The share each run of this trial was given (BENCH_SHARE_USD). */
  shareUsd: number;
}

export interface PassResult {
  done: PassTrial[];
  /** Trials that were never started because the pass was stopped. */
  notRun: { id: string; trial: number }[];
  spentUsd: number;
  stoppedBy: 'ceiling' | 'time' | 'cost-unknown' | null;
  /** True when a trial was not run or ended at the ceiling: no number of this pass is a result. */
  incomplete: boolean;
}

export function runPass(o: {
  ids: string[];
  trials: number;
  ceilingUsd: number;
  /** How many agent runs one trial is expected to make (the share is the money left divided by the runs left). */
  runsPerTrial: number;
  runOne: (id: string, trial: number, shareUsd: number) => { ended: TrialEnd; resultFiles: string[] };
  /** `case` (default): every trial of one case, then the next case. `trial`: all cases of repeat 1, then repeat 2, and so on. */
  order?: 'case' | 'trial';
  /** Asked before each trial is started: true stops the pass there (a time limit). The trial that is running is never cut. */
  stop?: () => boolean;
}): PassResult {
  const all = o.order === 'trial'
    ? Array.from({ length: o.trials }, (_, i) => o.ids.map((id) => ({ id, trial: i + 1 }))).flat()
    : o.ids.flatMap((id) => Array.from({ length: o.trials }, (_, i) => ({ id, trial: i + 1 })));
  const done: PassTrial[] = [];
  let spent = 0;
  // The index of the first trial that was not started, when the pass was stopped.
  let stoppedAt = -1;
  let timeStop = false;
  let costStop = false;
  for (let i = 0; i < all.length; i++) {
    const { id, trial } = all[i]!;
    if (o.stop?.() === true) { stoppedAt = i; timeStop = true; break; }
    const s = share(o.ceilingUsd, spent, (all.length - i) * o.runsPerTrial);
    if (s === 0) { stoppedAt = i; break; }
    const r = o.runOne(id, trial, s);
    done.push({ id, trial, ended: r.ended, resultFiles: r.resultFiles, shareUsd: s });
    spent += spentSoFar(r.resultFiles, s);
    // The wrapper refused to start an agent: the money is gone for the rest of the pass too.
    if (r.ended === 'ceiling') { stoppedAt = i + 1; break; }
    // A run whose cost is unknown (no result record, no number): what it spent is not known, and the wrapper's cap of 1 USD is
    // not a proof (the real binary checks its budget between turns and a killed run prints no result), so the pass stops here
    // instead of going on with a guess. The share was still counted above.
    if (r.resultFiles.some(costUnknown)) { stoppedAt = i + 1; costStop = true; break; }
  }
  const notRun = stoppedAt >= 0 ? all.slice(stoppedAt) : [];
  const atCeiling = done.some((d) => d.ended === 'ceiling');
  return { done, notRun, spentUsd: spent, stoppedBy: timeStop ? 'time' : costStop ? 'cost-unknown' : notRun.length > 0 || atCeiling ? 'ceiling' : null, incomplete: notRun.length > 0 || atCeiling || costStop };
}
