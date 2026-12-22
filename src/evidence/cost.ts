/** Reads `total_cost_usd` (UNVERIFIED(cc-cost-field) field name; confirm in Phase 1 acceptance). */
export function extractCost(runJson: unknown): number | null {
  if (typeof runJson !== 'object' || runJson === null) return null;
  const v = (runJson as Record<string, unknown>)['total_cost_usd'];
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

/** One agent run: its stage, the model really passed to it (null: none) and its cost (null: not reported). */
export interface RunCost { stage: string; model: string | null; costUsd: number | null }
/** cost.json: the total, `reported: false` while no run reported a cost, and the runs (absent in older evidence). */
export interface CostRecord { costUsd: number; reported?: false; runs?: RunCost[] }

const isCost = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

function isRun(r: unknown): r is RunCost {
  if (typeof r !== 'object' || r === null) return false;
  const { stage, model, costUsd } = r as Record<string, unknown>;
  return typeof stage === 'string' && stage !== '' && (model === null || typeof model === 'string') && (costUsd === null || isCost(costUsd));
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
