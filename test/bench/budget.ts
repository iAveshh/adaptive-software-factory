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
 * What is read of one agent run's stdout. `seen`: a `result` record was found. `keys`: the names of the keys of the last JSON object of the output (a diagnostic when `seen` is false).
 * `resultCount`: how many `result` records of this run were read (a run can print more than one); `foreignResults`: how many more
 * had a `session_id` other than the init line's and were ignored. `models`: what the last counted result's `modelUsage` names
 * (null when it has none).
 */
export interface RunResult { seen: boolean; cost: number | null; turns: number | null; subtype: string | null; isError: boolean | null; keys: string[] | null; resultCount: number; foreignResults: number; models: ModelTokens[] | null }

/** One model that answered in a run, with its token counts: names and numbers only, nothing of the run's text. */
export interface ModelTokens { model: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; costUsd: number | null }

/** A model name that is kept: no space, no newline, at most 80 characters. Any other key of `modelUsage` is dropped. */
export const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:@\/\[\]-]{0,79}$/;
const MAX_MODELS = 8;
const count = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0);
const modelsOf = (usage: unknown): ModelTokens[] | null => {
  if (typeof usage !== 'object' || usage === null || Array.isArray(usage)) return null;
  const out: ModelTokens[] = [];
  for (const [model, raw] of Object.entries(usage as Record<string, unknown>)) {
    if (!MODEL_NAME.test(model) || out.length >= MAX_MODELS) continue;
    const e = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    out.push({ model, inputTokens: count(e['inputTokens']), outputTokens: count(e['outputTokens']), cacheReadTokens: count(e['cacheReadInputTokens']), cacheWriteTokens: count(e['cacheCreationInputTokens']), costUsd: finiteCost(e['costUSD']) });
  }
  return out;
};

const MAX_SCAN_CHARS = 8 * 1024 * 1024;
const MAX_KEYS = 40;
const KEY_NAME = /^[A-Za-z0-9_]{1,40}$/;
const SUBTYPE_NAME = /^[a-z_]{1,40}$/;
const asObject = (text: string): Record<string, unknown> | null => {
  try {
    const v: unknown = JSON.parse(text);
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};
const finiteCost = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/**
 * The outcome of one agent run from its stdout. `--output-format json` prints ONE object; `stream-json` (what the factory's
 * local runs use: `--output-format stream-json --verbose`) prints one JSON object per line. A reader that parses the whole text
 * as one JSON value reads the first form only (the bug the first paid pilot showed: cost null, turns 0). A run can print more than
 * one `"type":"result"` line (the real record then has `result_index` and `model_usage_since_last_result`): every one is read,
 * the cost is the LARGEST `total_cost_usd` of them (a lower later number can never hide a higher one), and turns, subtype and
 * is_error are the last one's. When the stream has an init line with a `session_id`, a result line with another `session_id` is
 * ignored and counted in `foreignResults`. Only the numbers, the `subtype` enum, `is_error` and the key NAMES (a name that is
 * not 1 to 40 letters, digits or underscores is dropped; at most 40) are returned, never the run's text.
 */
export function readRunResult(text: string): RunResult {
  const none: RunResult = { seen: false, cost: null, turns: null, subtype: null, isError: null, keys: null, resultCount: 0, foreignResults: 0, models: null };
  const whole = asObject(text.trim());
  let last: Record<string, unknown> | null = whole;
  const results: Record<string, unknown>[] = whole !== null && (whole['type'] === 'result' || 'total_cost_usd' in whole) ? [whole] : [];
  let foreign = 0;
  if (whole === null) {
    const tail = text.length > MAX_SCAN_CHARS ? text.slice(text.length - MAX_SCAN_CHARS) : text;
    const lines = tail.split('\n');
    if (tail !== text) lines.shift(); // the first line may be cut
    let session: string | null = null;
    const found: Record<string, unknown>[] = [];
    for (const raw of lines) {
      const line = raw.trim();
      if (line === '') continue;
      const o = asObject(line);
      if (o === null) continue;
      last = o;
      if (session === null && o['type'] === 'system' && o['subtype'] === 'init' && typeof o['session_id'] === 'string' && o['session_id'] !== '') session = o['session_id'];
      if (o['type'] === 'result') found.push(o);
    }
    for (const o of found) {
      if (session !== null && typeof o['session_id'] === 'string' && o['session_id'] !== session) foreign++;
      else results.push(o);
    }
  }
  const keys = last === null ? null : Object.keys(last).filter((k) => KEY_NAME.test(k)).slice(0, MAX_KEYS);
  const result = results.length === 0 ? null : results[results.length - 1]!;
  if (result === null) return { ...none, keys, foreignResults: foreign };
  const costs = results.map((r) => finiteCost(r['total_cost_usd'])).filter((c): c is number => c !== null);
  const turns = result['num_turns'];
  return {
    seen: true,
    cost: costs.length === 0 ? null : Math.max(...costs),
    turns: typeof turns === 'number' && Number.isFinite(turns) && turns >= 0 ? turns : null,
    subtype: typeof result['subtype'] === 'string' && SUBTYPE_NAME.test(result['subtype']) ? result['subtype'] : null,
    isError: typeof result['is_error'] === 'boolean' ? result['is_error'] : null,
    keys,
    resultCount: results.length,
    foreignResults: foreign,
    models: modelsOf(result['modelUsage']),
  };
}

const costOf = (file: string): number | null => {
  try {
    return readRunResult(readFileSync(file, 'utf8')).cost;
  } catch {
    return null;
  }
};

/** True when a run's result file holds no readable cost (a missing or broken file, no result record, no number). */
export const costUnknown = (file: string): boolean => costOf(file) === null;

/**
 * The summed `total_cost_usd` of the runs' result files (one JSON object, or stream-json lines). A result with no readable
 * cost counts as the run's whole share: `wholeShareUsd`, by default the largest share there is. The pass loop (pass.ts) does
 * not rely on that alone: it stops at the first run with an unknown cost, because the share is a ceiling the real binary only
 * checks between turns (an overshoot is possible) and a run that printed no result may have spent anything.
 */
export function spentSoFar(resultFiles: string[], wholeShareUsd: number = MAX_SHARE_USD): number {
  let sum = 0;
  for (const f of resultFiles) sum += costOf(f) ?? wholeShareUsd;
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
