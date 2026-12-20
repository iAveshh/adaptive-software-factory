export type CheckResult = 'pass' | 'fail' | 'pending';
export interface CheckReport {
  name: string;
  result: CheckResult;
  conclusion: string;
  at: string;
  checkRunId?: number;
  /** The app (integration id) that made a check run. Absent for a commit status. */
  appId?: number;
  source?: 'check-run' | 'status';
}
export type CiState = 'green' | 'pending' | 'missing' | 'failed' | 'unknown';
export interface CiCheck { name: string; result: CheckResult | 'missing'; conclusion: string; commit?: string; checkRunId?: number }
export interface CiReport { state: CiState; checks: CiCheck[] }
/** A required check: a name, or a name that only one app's check runs may satisfy. */
export type RequiredCheck = string | { name: string; app?: number | undefined };
export const CI_FIX_ROUNDS = 2;

const PASS_CONCLUSIONS = new Set(['success', 'neutral', 'skipped']);

export function fromCheckRun(r: { id: number; name: string; status: string; conclusion: string | null; started_at?: string | null; completed_at?: string | null; app?: { id?: number } | null }): CheckReport {
  const at = r.completed_at ?? r.started_at ?? '';
  const base = { name: r.name, at, checkRunId: r.id, source: 'check-run' as const, ...(typeof r.app?.id === 'number' ? { appId: r.app.id } : {}) };
  if (r.status !== 'completed') return { ...base, result: 'pending', conclusion: r.status };
  const conclusion = r.conclusion ?? 'unknown';
  return { ...base, result: PASS_CONCLUSIONS.has(conclusion) ? 'pass' : 'fail', conclusion };
}

export function fromStatus(s: { context: string; state: string; updated_at?: string }): CheckReport {
  const result: CheckResult = s.state === 'success' ? 'pass' : s.state === 'pending' ? 'pending' : 'fail';
  return { name: s.context, result, conclusion: s.state, at: s.updated_at ?? '', source: 'status' };
}

const RANK: Record<CheckResult, number> = { fail: 2, pending: 1, pass: 0 };

/**
 * One name on one commit: the latest check run and the latest status; the worst of the two counts, so a status cannot
 * hide a failed check run (a forged success). Reports from an app other than the required one are dropped.
 */
function worstOnCommit(reports: readonly CheckReport[], app: number | undefined): CheckReport | undefined {
  const usable = reports.filter((r) => app === undefined || (r.source === 'check-run' && r.appId === app));
  const latest = (src: 'check-run' | 'status'): CheckReport | undefined =>
    usable.filter((r) => (r.source ?? 'check-run') === src).reduce<CheckReport | undefined>((best, r) => {
      if (best === undefined) return r;
      const t = Date.parse(r.at) - Date.parse(best.at);
      return t > 0 || (Number.isNaN(t) && RANK[r.result] > RANK[best.result]) ? r : best;
    }, undefined);
  const cands = [latest('check-run'), latest('status')].filter((r): r is CheckReport => r !== undefined);
  return cands.reduce<CheckReport | undefined>((w, r) => (w === undefined || RANK[r.result] > RANK[w.result] ? r : w), undefined);
}

/** `commits` newest first. Per required name the newest commit that has a report for it decides. */
export function ciReport(required: readonly RequiredCheck[] | null, commits: readonly { sha: string; reports: readonly CheckReport[] }[]): CiReport {
  if (required === null || required.length === 0) return { state: 'unknown', checks: [] };
  const checks: CiCheck[] = required.map((req) => {
    const name = typeof req === 'string' ? req : req.name;
    const app = typeof req === 'string' ? undefined : req.app;
    for (const c of commits) {
      const w = worstOnCommit(c.reports.filter((r) => r.name === name), app);
      if (w !== undefined) return { name, result: w.result, conclusion: w.conclusion, commit: c.sha, ...(w.checkRunId !== undefined ? { checkRunId: w.checkRunId } : {}) };
    }
    return { name, result: 'missing', conclusion: 'missing' };
  });
  const has = (r: CiCheck['result']): boolean => checks.some((c) => c.result === r);
  const state: CiState = has('fail') ? 'failed' : has('pending') ? 'pending' : has('missing') ? 'missing' : 'green';
  return { state, checks };
}
