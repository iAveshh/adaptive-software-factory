/** Claude Code zeroes the figures of a result after a crash: that 0 says nothing about what was used. */
const zeroedCrash = (r: Record<string, unknown>): boolean => r['subtype'] === 'error_during_execution' && r['total_cost_usd'] === 0;

/** Reads `total_cost_usd` (UNVERIFIED(cc-cost-field) field name; confirm in Phase 1 acceptance). */
export function extractCost(runJson: unknown): number | null {
  if (typeof runJson !== 'object' || runJson === null) return null;
  if (zeroedCrash(runJson as Record<string, unknown>)) return null;
  const v = (runJson as Record<string, unknown>)['total_cost_usd'];
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

export interface Tokens { input: number; cacheWrite: number; cacheRead: number; output: number }
/** Who is billed: an API key (or a cloud provider) or a Claude licence. */
export type Billing = 'api' | 'licence';

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Each field of `Tokens` and its name in Claude Code's `modelUsage`. */
const USAGE_FIELDS = [['input', 'inputTokens'], ['cacheWrite', 'cacheCreationInputTokens'], ['cacheRead', 'cacheReadInputTokens'], ['output', 'outputTokens']] as const;

/**
 * The run's tokens: `modelUsage` summed over the models (`usage` leaves the subagents out). Null (unknown, never 0)
 * when it is absent, empty or malformed.
 */
export function extractTokens(runJson: unknown): Tokens | null {
  if (!isObject(runJson) || zeroedCrash(runJson)) return null;
  const usage = runJson['modelUsage'];
  if (!isObject(usage) || Object.keys(usage).length === 0) return null;
  const sum: Tokens = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
  for (const model of Object.values(usage)) {
    if (!isObject(model)) return null;
    for (const [key, name] of USAGE_FIELDS) {
      const n = model[name];
      if (!isCount(n) || !isCount(sum[key] + n)) return null;
      sum[key] += n;
    }
  }
  return sum;
}

/**
 * One agent run: its stage, the model really passed to it (null: none) and its cost (null: not reported). `tokens` and
 * `billing` are absent when unknown (and in older evidence).
 */
export interface RunCost { stage: string; model: string | null; costUsd: number | null; tokens?: Tokens; billing?: Billing; failed?: boolean }
/** cost.json: the total, `reported: false` while no run reported a cost, and the runs (absent in older evidence). */
export interface CostRecord { costUsd: number; reported?: false; runs?: RunCost[] }

const isCost = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

const isTokens = (v: unknown): v is Tokens => isObject(v) && USAGE_FIELDS.every(([key]) => isCount(v[key]));

function isRun(r: unknown): r is RunCost {
  if (typeof r !== 'object' || r === null) return false;
  const { stage, model, costUsd, tokens, billing, failed } = r as Record<string, unknown>;
  return typeof stage === 'string' && stage !== '' && (model === null || typeof model === 'string') && (costUsd === null || isCost(costUsd))
    && (tokens === undefined || isTokens(tokens)) && (billing === undefined || billing === 'api' || billing === 'licence')
    && (failed === undefined || typeof failed === 'boolean');
}

/** Throws Error('cost.json is corrupt') on any other shape. A file without `runs` is valid. */
export function parseCost(text: string): CostRecord {
  let c: { costUsd?: unknown; reported?: unknown; runs?: unknown } | null | undefined;
  try {
    c = JSON.parse(text) as typeof c;
  } catch {
    c = undefined;
  }
  const costUsd = c?.costUsd;
  const reported = c?.reported;
  const runs = c?.runs;
  if (!isCost(costUsd) || (reported !== undefined && typeof reported !== 'boolean') || (runs !== undefined && !(Array.isArray(runs) && runs.every(isRun)))) {
    throw new Error('cost.json is corrupt');
  }
  return { costUsd, ...(reported === false ? { reported } : {}), ...(runs === undefined ? {} : { runs }) };
}

/** Adds the runs to the total and to the list. `prior` null: the first record. */
export function addRuns(prior: CostRecord | null, runs: RunCost[], reports: boolean): CostRecord {
  const added = reports ? runs.reduce((sum, r) => sum + (r.costUsd ?? 0), 0) : 0;
  const costUsd = Math.round(((prior?.costUsd ?? 0) + added) * 1e6) / 1e6;
  const reported = reports || (prior !== null && prior.reported !== false);
  const list = [...(prior?.runs ?? []), ...runs];
  return { costUsd, ...(reported ? {} : { reported: false as const }), ...(list.length === 0 ? {} : { runs: list }) };
}
