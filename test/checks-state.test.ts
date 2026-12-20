import { describe, expect, it } from 'vitest';
import { ciReport, fromCheckRun, fromStatus, CI_FIX_ROUNDS, type CheckReport } from '../src/checks/state.js';

const r = (name: string, result: CheckReport['result'], at = '2026-12-20T10:00:00Z', extra: Partial<CheckReport> = {}): CheckReport => ({ name, result, conclusion: result, at, ...extra });

describe('ciReport', () => {
  it('green when every required name passed on a counting commit', () => {
    const rep = ciReport(['a', 'b'], [{ sha: 's1', reports: [r('a', 'pass'), r('b', 'pass'), r('other', 'fail')] }]);
    expect(rep.state).toBe('green');
    expect(rep.checks.map((c) => c.name)).toEqual(['a', 'b']);
  });
  it('the newest commit with a report wins', () => {
    expect(ciReport(['a'], [{ sha: 'new', reports: [r('a', 'fail')] }, { sha: 'old', reports: [r('a', 'pass')] }]).state).toBe('failed');
    expect(ciReport(['a'], [{ sha: 'new', reports: [r('a', 'pass')] }, { sha: 'old', reports: [r('a', 'fail')] }]).state).toBe('green');
    expect(ciReport(['a'], [{ sha: 'new', reports: [] }, { sha: 'old', reports: [r('a', 'pass')] }]).state).toBe('green');
  });
  it('the newest report of a name on one commit wins (a re-run)', () => {
    const reps = [r('a', 'fail', '2026-12-20T10:00:00Z', { checkRunId: 1 }), r('a', 'pass', '2026-12-20T10:05:00Z', { checkRunId: 2 })];
    expect(ciReport(['a'], [{ sha: 's', reports: reps }]).state).toBe('green');
    expect(ciReport(['a'], [{ sha: 's', reports: [...reps].reverse() }]).state).toBe('green');
    const rerunFails = [r('a', 'pass', '2026-12-20T10:00:00Z'), r('a', 'fail', '2026-12-20T10:05:00Z', { checkRunId: 3 })];
    const rep = ciReport(['a'], [{ sha: 's', reports: rerunFails }]);
    expect(rep.state).toBe('failed');
    expect(rep.checks[0]!.checkRunId).toBe(3);
  });
  it('a status and a check run with one name: the worst result wins (a forged success cannot hide a failure)', () => {
    const failedRun = r('a', 'fail', '2026-12-20T10:00:00Z', { checkRunId: 7, source: 'check-run' });
    const forged = r('a', 'pass', '2026-12-20T10:09:00Z', { source: 'status' });
    expect(ciReport(['a'], [{ sha: 's', reports: [failedRun, forged] }]).state).toBe('failed');
    expect(ciReport(['a'], [{ sha: 's', reports: [forged, failedRun] }]).state).toBe('failed');
    const pend = r('a', 'pending', '2026-12-20T10:09:00Z', { source: 'status' });
    expect(ciReport(['a'], [{ sha: 's', reports: [r('a', 'pass', '2026-12-20T10:00:00Z', { source: 'check-run' }), pend] }]).state).toBe('pending');
  });
  it('a name that is not required is ignored, also when it failed', () => {
    expect(ciReport(['a'], [{ sha: 's', reports: [r('a', 'pass'), r('x', 'fail')] }]).state).toBe('green');
  });
  it('a required check with an app counts only check runs from that app', () => {
    const req = [{ name: 'a', app: 15368 }];
    expect(ciReport(req, [{ sha: 's', reports: [r('a', 'pass', undefined, { source: 'status' })] }]).state).toBe('missing');
    expect(ciReport(req, [{ sha: 's', reports: [r('a', 'pass', undefined, { source: 'check-run', appId: 999 })] }]).state).toBe('missing');
    expect(ciReport(req, [{ sha: 's', reports: [r('a', 'pass', undefined, { source: 'check-run', appId: 15368 })] }]).state).toBe('green');
  });
  it('missing when nothing reported; pending when some run; pending when one is missing and one runs', () => {
    expect(ciReport(['a'], [{ sha: 's', reports: [] }]).state).toBe('missing');
    expect(ciReport(['a'], [{ sha: 's', reports: [r('a', 'pending')] }]).state).toBe('pending');
    expect(ciReport(['a', 'b'], [{ sha: 's', reports: [r('a', 'pending')] }]).state).toBe('pending');
    expect(ciReport(['a', 'b'], [{ sha: 's', reports: [r('a', 'pass')] }]).state).toBe('missing');
    expect(ciReport(['a', 'b'], [{ sha: 's', reports: [r('a', 'fail')] }]).state).toBe('failed');
  });
  it('unknown for an empty or null required list, whatever was reported', () => {
    const c = [{ sha: 's', reports: [r('a', 'pass')] }];
    expect(ciReport(null, c).state).toBe('unknown');
    expect(ciReport([], c).state).toBe('unknown');
  });
  it('allows two fix rounds', () => expect(CI_FIX_ROUNDS).toBe(2));
});

describe('fromCheckRun and fromStatus', () => {
  const run = (status: string, conclusion: string | null) => fromCheckRun({ id: 5, name: 'n', status, conclusion, completed_at: '2026-12-20T10:00:00Z', app: { id: 42 } } as never);
  it.each([
    ['success', 'pass'], ['neutral', 'pass'], ['skipped', 'pass'],
    ['failure', 'fail'], ['timed_out', 'fail'], ['cancelled', 'fail'], ['action_required', 'fail'], ['stale', 'fail'], ['startup_failure', 'fail'], ['weird', 'fail'],
  ])('check run conclusion %s is %s', (c, want) => expect(run('completed', c).result).toBe(want));
  it('a check run that is not completed is pending, with its status as the conclusion', () => {
    expect(run('in_progress', null)).toMatchObject({ result: 'pending', conclusion: 'in_progress', checkRunId: 5, appId: 42, source: 'check-run' });
    expect(run('queued', null).result).toBe('pending');
  });
  it.each([['success', 'pass'], ['pending', 'pending'], ['failure', 'fail'], ['error', 'fail'], ['weird', 'fail']])('status %s is %s', (s, want) =>
    expect(fromStatus({ context: 'c', state: s, updated_at: '2026-12-20T10:00:00Z' })).toMatchObject({ name: 'c', result: want, source: 'status' }));
});

describe('commandsFingerprint with ci', () => {
  it('changes only when ci is enabled, not with waitMinutes or requiredChecks', async () => {
    const { readFileSync } = await import('node:fs');
    const { parse } = await import('yaml');
    const { factoryConfigSchema } = await import('../src/config/schema.js');
    const { commandsFingerprint } = await import('../src/ci/sign-in.js');
    const raw = parse(readFileSync(new URL('./fixtures/factory.valid.yaml', import.meta.url), 'utf8')) as Record<string, unknown>;
    const mk = (ci?: unknown) => factoryConfigSchema.parse({ ...raw, ...(ci === undefined ? {} : { ci }) });
    const off = commandsFingerprint(mk());
    expect(commandsFingerprint(mk({ enabled: false, waitMinutes: 3 }))).toBe(off);
    const on = commandsFingerprint(mk({ enabled: true }));
    expect(on).not.toBe(off);
    expect(commandsFingerprint(mk({ enabled: true, waitMinutes: 3, requiredChecks: ['x'] }))).toBe(on);
  });
});
