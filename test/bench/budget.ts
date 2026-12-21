// The pass ceiling: what one agent run may spend, and what has been spent. Test support, never bundled.
import { chmodSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The largest share a run is given, in USD. */
export const MAX_SHARE_USD = 1;

/** Absolute path of the wrapper script. */
export const WRAPPER = join(dirname(fileURLToPath(import.meta.url)), 'claude-wrapper.mjs');

/**
 * What is left under the ceiling, divided by the runs still expected, never more than 1 USD, rounded down to cents.
 * 0 when nothing is left (or less than a cent a run). A count of runs below 1 is taken as 1.
 */
export function share(ceilingUsd: number, spentUsd: number, runsLeft: number): number {
  const left = ceilingUsd - spentUsd;
  if (!(left > 0)) return 0;
  const each = Math.min(MAX_SHARE_USD, left / Math.max(1, runsLeft));
  // The small addend keeps 0.02 from becoming 0.01 through float noise (8 - 7.9 is not exactly 0.1).
  return Math.floor(each * 100 + 1e-9) / 100;
}

/**
 * The summed `total_cost_usd` of the runs' result JSON files. A result with no readable cost (a missing or broken
 * file, no number) counts as the run's whole share: `wholeShareUsd`, by default the largest share there is.
 */
export function spentSoFar(resultFiles: string[], wholeShareUsd: number = MAX_SHARE_USD): number {
  let sum = 0;
  for (const f of resultFiles) {
    let cost: unknown;
    try {
      cost = (JSON.parse(readFileSync(f, 'utf8')) as { total_cost_usd?: unknown }).total_cost_usd;
    } catch {
      cost = undefined;
    }
    sum += typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : wholeShareUsd;
  }
  return sum;
}

/**
 * A file named `claude` in `dir` that starts the wrapper (a launcher, so the wrapper stays an ES module with its own
 * extension). Returns its path, for `runTrial`'s `agentBin`. The caller sets BENCH_SHARE_USD and BENCH_REAL_CLAUDE.
 */
export function wrapperLauncher(dir: string): string {
  const f = join(dir, 'claude');
  writeFileSync(f, `#!/bin/sh\nexec "${process.execPath}" "${WRAPPER}" "$@"\n`);
  chmodSync(f, 0o755);
  return f;
}

/**
 * Like `wrapperLauncher`, but the wrapper is copied into `dir` and the launcher names the copy: no file the agent can read
 * holds a path into this checkout (review bench, L4). The caller sets BENCH_SHARE_USD and BENCH_REAL_CLAUDE.
 */
export function copiedWrapperLauncher(dir: string, node: string = process.execPath): string {
  const copy = join(dir, 'claude-wrapper.mjs');
  copyFileSync(WRAPPER, copy);
  const f = join(dir, 'claude');
  writeFileSync(f, `#!/bin/sh\nexec "${node}" "${copy}" "$@"\n`);
  chmodSync(f, 0o755);
  return f;
}

/**
 * The binary a pass starts behind the wrapper: BENCH_REAL_CLAUDE. A pass with no real binary set is refused, so a
 * missing variable can never quietly run the stub for a pass meant to be paid; the stub needs BENCH_STUB=1, and
 * setting both is refused too. A real binary is only taken in CI (GITHUB_ACTIONS=true) with BENCH_PAID=1.
 */
export function realBinFor(env: Record<string, string | undefined>, stub: string): string {
  const real = env['BENCH_REAL_CLAUDE'] ?? '';
  const stubWanted = env['BENCH_STUB'] === '1';
  if (real && stubWanted) throw new Error('bench: both BENCH_REAL_CLAUDE and BENCH_STUB=1 are set; pick one');
  if (real) {
    // Locally the agent shares an OS user with the runner, so a paid pass is only allowed in the CI split.
    if (env['GITHUB_ACTIONS'] !== 'true') throw new Error('bench: a pass with the real claude runs only in CI (GITHUB_ACTIONS=true); locally the runner is stub-only (BENCH_STUB=1)');
    if (env['BENCH_PAID'] !== '1') throw new Error('bench: a pass with the real claude needs BENCH_PAID=1');
    return real;
  }
  if (stubWanted) return stub;
  throw new Error('bench: BENCH_REAL_CLAUDE is not set (the path of the real claude); for a run with the stub agent set BENCH_STUB=1');
}
