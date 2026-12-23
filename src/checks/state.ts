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
  /** The check suite of a check run: for GitHub Actions, its workflow run. */
  suiteId?: number;
}
export type CiState = 'green' | 'pending' | 'missing' | 'failed' | 'unknown';
export interface CiCheck { name: string; result: CheckResult | 'missing'; conclusion: string; commit?: string; checkRunId?: number }
export interface CiReport { state: CiState; checks: CiCheck[] }
/** A required check: a name, or a name that only one app's check runs may satisfy. */
export type RequiredCheck = string | { name: string; app?: number | undefined };
export const CI_FIX_ROUNDS = 2;

const PASS_CONCLUSIONS = new Set(['success', 'neutral', 'skipped']);
/** The conclusion of a failure this module derived from a skip: the check itself did not run. */
const SKIPPED_AFTER_FAILURE = 'skipped after a failure';

export function fromCheckRun(r: { id: number; name: string; status: string; conclusion: string | null; started_at?: string | null; completed_at?: string | null; app?: { id?: number } | null; check_suite?: { id?: number } | null }): CheckReport {
  const at = r.completed_at ?? r.started_at ?? '';
  const base = { name: r.name, at, checkRunId: r.id, source: 'check-run' as const, ...(typeof r.app?.id === 'number' ? { appId: r.app.id } : {}), ...(typeof r.check_suite?.id === 'number' ? { suiteId: r.check_suite.id } : {}) };
  if (r.status !== 'completed') return { ...base, result: 'pending', conclusion: r.status };
  const conclusion = r.conclusion ?? 'unknown';
  return { ...base, result: PASS_CONCLUSIONS.has(conclusion) ? 'pass' : 'fail', conclusion };
}

export function fromStatus(s: { context: string; state: string; updated_at?: string }): CheckReport {
  const result: CheckResult = s.state === 'success' ? 'pass' : s.state === 'pending' ? 'pending' : 'fail';
  return { name: s.context, result, conclusion: s.state, at: s.updated_at ?? '', source: 'status' };
}

/**
 * GitHub ends a job `skipped` when a job it `needs` failed, so beside a failing run (any conclusion but a passing one) of the
 * same check suite a skip is a failure (the API does not say why a job was skipped). It takes the failed run's id, for its
 * annotations. Beside a pending run of the suite, and none failing, it is pending.
 */
function judgeSkips(reports: readonly CheckReport[]): CheckReport[] {
  const inSuite = (result: CheckResult): Map<number | undefined, number | undefined> =>
    new Map(reports.filter((r) => r.suiteId !== undefined && r.result === result).map((r) => [r.suiteId, r.checkRunId]));
  const broken = inSuite('fail');
  const running = inSuite('pending');
  return reports.map((r) => {
    if (r.conclusion !== 'skipped') return r;
    if (broken.has(r.suiteId)) {
      const id = broken.get(r.suiteId);
      return { ...r, result: 'fail', conclusion: SKIPPED_AFTER_FAILURE, ...(id !== undefined ? { checkRunId: id } : {}) };
    }
    return running.has(r.suiteId) ? { ...r, result: 'pending', conclusion: 'skipped beside a pending run' } : r;
  });
}

const RANK: Record<CheckResult, number> = { fail: 3, pending: 2, pass: 1 };
/**
 * A skip ranks below a real pass, so the worst report of a commit is a skip only when there is nothing else. A failure
 * derived from a skip ranks below a real failure, so a real one on the same commit is the one reported.
 */
const rank = (r: CheckReport): number => (r.conclusion === 'skipped' ? 0 : r.conclusion === SKIPPED_AFTER_FAILURE ? 2.5 : RANK[r.result]);

/** How far ahead of the reading clock a report's date may be (clock skew between GitHub and the runner). */
export const CLOCK_SKEW_MS = 60_000;

/**
 * One name on one commit: the worst of ALL check runs, and the latest status; the worst of the two counts. Check runs are
 * not replaced by a re-run, and a forged one (code in the client's job holds the job token) gets a higher id than the real
 * one, so a failed run is never cleared by a later success on the same commit: a new commit is needed. A commit status
 * is replaced by GitHub per context, so the latest by date counts. Reports from an app other than the required one are
 * dropped, and so is any report dated after the time of reading (whoever creates a report sets its dates).
 */
function worstOnCommit(reports: readonly CheckReport[], app: number | undefined, now: Date): CheckReport | undefined {
  const limit = now.getTime() + CLOCK_SKEW_MS;
  const usable = reports.filter((r) => (app === undefined || (r.source === 'check-run' && r.appId === app)) && !(Date.parse(r.at) > limit));
  const worse = (r: CheckReport, w: CheckReport | undefined): CheckReport => (w === undefined || rank(r) > rank(w) ? r : w);
  const runs = usable.filter((r) => r.source !== 'status');
  const statuses = usable.filter((r) => r.source === 'status');
  const latestStatus = statuses.reduce<CheckReport | undefined>((best, r) => {
    if (best === undefined) return r;
    const t = Date.parse(r.at) - Date.parse(best.at);
    return t > 0 || (Number.isNaN(t) && RANK[r.result] > RANK[best.result]) ? r : best;
  }, undefined);
  const cands = [...runs, ...(latestStatus !== undefined ? [latestStatus] : [])];
  return cands.reduce<CheckReport | undefined>((w, r) => worse(r, w), undefined);
}

/** A commit of the change's code. `factory`: the factory made it (a `Factory-*` trailer in its message). */
export interface CiCommit { sha: string; factory?: boolean | undefined }

/** A commit and its reports. `factory`: the factory made the commit (a `Factory-*` trailer in its message). */
export interface CiCommitReports extends CiCommit { reports: readonly CheckReport[] }

/**
 * `commits` newest first (all with the same code). Per required name the newest commit that has a report for it decides,
 * with one rule: a failure is cleared only by a later report on a commit without the factory's marker. In local mode the
 * factory's own claim and evidence commits are pushed with the member's credentials and start the client's CI, so their
 * green run says nothing new about the code. A commit without the marker (a person's, also an empty one) clears a failure
 * as before. The marker is read from the commit message, so a commit the builder agent pushes itself, with no trailer, counts
 * as ordinary. A factory commit's own failure counts, and its pass or pending report counts only when no older commit has a report.
 * A skip (nothing ran) never clears an older failure of the check itself, on any commit: it counts only when no older commit
 * has a report. The one exception: a failure that only came from a skip ('skipped after a failure') is cleared by a clean
 * skip (nothing failed or running in its suite) on a newer commit without the marker.
 */
export function ciReport(required: readonly RequiredCheck[] | null, commits: readonly CiCommitReports[], now: Date = new Date()): CiReport {
  if (required === null || required.length === 0) return { state: 'unknown', checks: [] };
  const read = commits.map((c) => ({ ...c, reports: judgeSkips(c.reports) }));
  const checks: CiCheck[] = required.map((req) => {
    const name = typeof req === 'string' ? req : req.name;
    const app = typeof req === 'string' ? undefined : req.app;
    const make = (c: CiCommitReports, w: CheckReport): CiCheck => ({ name, result: w.result, conclusion: w.conclusion, commit: c.sha, ...(w.checkRunId !== undefined ? { checkRunId: w.checkRunId } : {}) });
    let weak: CiCheck | undefined;
    let skip: CiCheck | undefined;
    let cleanSkip = false;
    for (const c of read) {
      const w = worstOnCommit(c.reports.filter((r) => r.name === name), app, now);
      if (w === undefined) continue;
      if (w.conclusion === 'skipped') {
        skip ??= make(c, w);
        cleanSkip ||= c.factory !== true;
        continue;
      }
      if (w.conclusion === SKIPPED_AFTER_FAILURE && cleanSkip) continue;
      if (c.factory === true && w.result !== 'fail') {
        weak ??= make(c, w);
        continue;
      }
      return make(c, w);
    }
    return weak ?? skip ?? { name, result: 'missing', conclusion: 'missing' };
  });
  const has = (r: CiCheck['result']): boolean => checks.some((c) => c.result === r);
  const state: CiState = has('fail') ? 'failed' : has('pending') ? 'pending' : has('missing') ? 'missing' : 'green';
  return { state, checks };
}
