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
  it('a failure is cleared only by a report on a commit the factory did not make', () => {
    const A = { sha: 'A', reports: [r('a', 'fail')] };
    const B = { sha: 'B', factory: true, reports: [r('a', 'pass')] };
    const C = { sha: 'C', reports: [r('a', 'pass')] };
    expect(ciReport(['a'], [B, A]).state).toBe('failed');
    expect(ciReport(['a'], [B, A]).checks[0]?.commit).toBe('A');
    expect(ciReport(['a'], [C, B, A]).state).toBe('green');
    // a factory commit's own failure counts; its pending run never hides an older failure
    expect(ciReport(['a'], [{ sha: 'B', factory: true, reports: [r('a', 'fail')] }, { sha: 'A', reports: [r('a', 'pass')] }]).state).toBe('failed');
    expect(ciReport(['a'], [{ sha: 'B', factory: true, reports: [r('a', 'pending')] }, A]).state).toBe('failed');
    // no older failure: the factory commit's own green or pending still counts (the code commit itself is a factory commit)
    expect(ciReport(['a'], [B]).state).toBe('green');
    expect(ciReport(['a'], [{ sha: 'B', factory: true, reports: [r('a', 'pending')] }, { sha: 'A', reports: [] }]).state).toBe('pending');
  });
  it('statuses: the latest by date wins (GitHub replaces a status per context)', () => {
    const reps = [r('a', 'fail', '2026-12-20T10:00:00Z', { source: 'status' }), r('a', 'pass', '2026-12-20T10:05:00Z', { source: 'status' })];
    expect(ciReport(['a'], [{ sha: 's', reports: reps }]).state).toBe('green');
    expect(ciReport(['a'], [{ sha: 's', reports: [...reps].reverse() }]).state).toBe('green');
    expect(ciReport(['a'], [{ sha: 's', reports: [reps[1]!, reps[0]!, r('a', 'fail', '2026-12-20T10:09:00Z', { source: 'status' })] }]).state).toBe('failed');
  });
  it('check runs of a name on one commit: two successes are green', () => {
    const reps = [r('a', 'pass', '2026-12-20T10:00:00Z', { checkRunId: 1, source: 'check-run' }), r('a', 'pass', '2026-12-20T10:05:00Z', { checkRunId: 2, source: 'check-run' })];
    expect(ciReport(['a'], [{ sha: 's', reports: reps }]).state).toBe('green');
  });
  it('a failure then a re-run success on the SAME commit stays failed (a new commit is needed)', () => {
    const reps = [r('a', 'fail', '2026-12-20T10:00:00Z', { checkRunId: 1, source: 'check-run' }), r('a', 'pass', '2026-12-20T10:05:00Z', { checkRunId: 2, source: 'check-run' })];
    expect(ciReport(['a'], [{ sha: 's', reports: reps }]).state).toBe('failed');
    expect(ciReport(['a'], [{ sha: 's', reports: [...reps].reverse() }]).state).toBe('failed');
    // a new commit with a green run counts instead
    expect(ciReport(['a'], [{ sha: 'new', reports: [r('a', 'pass', '2026-12-20T10:09:00Z', { checkRunId: 3, source: 'check-run' })] }, { sha: 's', reports: reps }]).state).toBe('green');
  });
  it('a running check run among successes is pending', () => {
    const reps = [r('a', 'pass', '2026-12-20T10:00:00Z', { checkRunId: 1, source: 'check-run' }), r('a', 'pending', '2026-12-20T10:05:00Z', { checkRunId: 2, source: 'check-run' })];
    expect(ciReport(['a'], [{ sha: 's', reports: reps }]).state).toBe('pending');
  });
  it('a status and a check run with one name: the worst result wins (a forged success cannot hide a failure)', () => {
    const failedRun = r('a', 'fail', '2026-12-20T10:00:00Z', { checkRunId: 7, source: 'check-run' });
    const forged = r('a', 'pass', '2026-12-20T10:09:00Z', { source: 'status' });
    expect(ciReport(['a'], [{ sha: 's', reports: [failedRun, forged] }]).state).toBe('failed');
    expect(ciReport(['a'], [{ sha: 's', reports: [forged, failedRun] }]).state).toBe('failed');
    const pend = r('a', 'pending', '2026-12-20T10:09:00Z', { source: 'status' });
    expect(ciReport(['a'], [{ sha: 's', reports: [r('a', 'pass', '2026-12-20T10:00:00Z', { source: 'check-run' }), pend] }]).state).toBe('pending');
  });
  it('a forged check run with a HIGHER id than the real failure cannot mask it', () => {
    const real = r('a', 'fail', '2026-12-20T10:00:00Z', { checkRunId: 10, source: 'check-run' });
    const forged = r('a', 'pass', '2026-12-20T10:09:00Z', { checkRunId: 11, source: 'check-run' });
    const now = new Date('2026-12-20T12:00:00Z');
    expect(ciReport(['a'], [{ sha: 's', reports: [real, forged] }], now).state).toBe('failed');
    expect(ciReport(['a'], [{ sha: 's', reports: [forged, real] }], now).state).toBe('failed');
  });
  it('a report dated after the time of reading (more than 60 s of skew) does not count', () => {
    const now = new Date('2026-12-20T12:00:00Z');
    const failed = r('a', 'fail', '2026-12-20T11:00:00Z', { checkRunId: 1, source: 'check-run' });
    const future = r('a', 'pass', '2026-12-20T12:30:00Z', { checkRunId: 2, source: 'check-run' });
    expect(ciReport(['a'], [{ sha: 's', reports: [failed, future] }], now).state).toBe('failed');
    // only a future report: nothing counts, so the check is missing, never green
    expect(ciReport(['a'], [{ sha: 's', reports: [future] }], now).state).toBe('missing');
    expect(ciReport(['a'], [{ sha: 's', reports: [r('a', 'pass', '2026-12-20T12:30:00Z', { source: 'status' })] }], now).state).toBe('missing');
    // within 60 s of skew still counts
    expect(ciReport(['a'], [{ sha: 's', reports: [r('a', 'pass', '2026-12-20T12:00:59Z', { checkRunId: 3, source: 'check-run' })] }], now).state).toBe('green');
    expect(ciReport(['a'], [{ sha: 's', reports: [r('a', 'pass', '2026-12-20T12:01:30Z', { checkRunId: 3, source: 'check-run' })] }], now).state).toBe('missing');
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

describe('a skipped check beside a failure (R2)', () => {
  const run = (id: number, name: string, conclusion: string | null, suite: number) =>
    fromCheckRun({ id, name, status: conclusion === null ? 'in_progress' : 'completed', conclusion, completed_at: '2026-12-20T10:00:00Z', app: { id: 15368 }, check_suite: { id: suite } });
  const read = (required: string[], ...reports: CheckReport[]) => ciReport(required, [{ sha: 's', reports }]);
  it.each(['failure', 'cancelled', 'timed_out', 'action_required', 'stale', 'startup_failure'])('is not green when a run of its check suite ended %s', (c) => {
    const rep = read(['after'], run(1, 'build', c, 7), run(2, 'after', 'skipped', 7));
    expect(rep.state).toBe('failed');
    // the check run id is the failed one's, so its annotations reach the builder
    expect(rep.checks[0]).toMatchObject({ result: 'fail', conclusion: 'skipped after a failure', checkRunId: 1 });
  });
  it('stays green with nothing failed beside it (path filter, if: false)', () => {
    expect(read(['off'], run(1, 'build', 'success', 7), run(2, 'off', 'skipped', 7)).state).toBe('green');
  });
  it('is pending while a run of its check suite is pending, and another suite does not count', () => {
    expect(read(['after'], run(1, 'build', null, 7), run(2, 'after', 'skipped', 7)).state).toBe('pending');
    expect(read(['after'], run(1, 'build', null, 8), run(2, 'after', 'skipped', 7)).state).toBe('green');
    expect(read(['after'], run(1, 'build', null, 7), run(3, 'lint', 'failure', 7), run(2, 'after', 'skipped', 7)).state).toBe('failed');
  });
  it('never clears an older failure of the same check, also on a newer commit', () => {
    const at = (sha: string, factory: boolean, ...reports: CheckReport[]) => ({ sha, factory, reports });
    const skip = run(2, 'a', 'skipped', 9);
    const old = at('A', false, run(1, 'a', 'failure', 7));
    for (const factory of [false, true]) {
      const rep = ciReport(['a'], [at('B', factory, skip), old]);
      expect(rep.state).toBe('failed');
      expect(rep.checks[0]?.commit).toBe('A');
    }
    // a real success on the newer commit clears it, also beside a skip of the same name
    expect(ciReport(['a'], [at('B', false, skip, run(3, 'a', 'success', 10)), old]).state).toBe('green');
    expect(ciReport(['a'], [at('B', false, run(3, 'a', 'success', 10), skip), old]).state).toBe('green');
    // with no older failure a skip is still a pass, but an older pending run is waited for
    expect(ciReport(['a'], [at('B', false, skip)]).state).toBe('green');
    expect(ciReport(['a'], [at('B', false, skip), at('A', true, run(1, 'a', null, 7))]).state).toBe('pending');
  });
  it('a clean skip on a newer non-factory commit clears a failure that only came from a skip', () => {
    const at = (sha: string, factory: boolean, ...reports: CheckReport[]) => ({ sha, factory, reports });
    const A = at('A', false, run(1, 'build', 'cancelled', 7), run(2, 'x', 'skipped', 7));
    const clean = [run(3, 'build', 'success', 8), run(4, 'x', 'skipped', 8)];
    const rep = ciReport(['build', 'x'], [at('B', false, ...clean), A]);
    expect(rep.state).toBe('green');
    expect(rep.checks[1]).toMatchObject({ result: 'pass', commit: 'B' });
    // the factory's own commit does not clear it, also when the factory's skip is the newest
    expect(ciReport(['x'], [at('B', true, ...clean), A]).state).toBe('failed');
    expect(ciReport(['x'], [at('C', true, run(6, 'x', 'skipped', 9)), at('B', false, ...clean), A]).state).toBe('green');
  });
  it('a clean skip never clears a real failure of the same check, also behind or beside a derived one', () => {
    const at = (sha: string, ...reports: CheckReport[]) => ({ sha, reports });
    const B = at('B', run(4, 'x', 'skipped', 8));
    const derived = [run(1, 'build', 'cancelled', 7), run(2, 'x', 'skipped', 7)];
    const real = run(5, 'x', 'failure', 6);
    for (const commits of [[B, at('A', real)], [B, at('A', ...derived), at('0', real)], [B, at('A', ...derived, real)]]) {
      const rep = ciReport(['x'], commits);
      expect(rep.state).toBe('failed');
      expect(rep.checks[0]).toMatchObject({ conclusion: 'failure', checkRunId: 5 });
    }
  });
  it('a failure in another check suite (another workflow, the factory\'s own) does not count', () => {
    expect(read(['off'], run(1, 'run', 'failure', 8), run(2, 'off', 'skipped', 7)).state).toBe('green');
  });
  it('a later success beside the failed run does not clear it (worst result counts)', () => {
    expect(read(['after'], run(1, 'build', 'failure', 7), run(3, 'build', 'success', 7), run(2, 'after', 'skipped', 7)).state).toBe('failed');
  });
  it('a required check that ran and passed beside a failure stays green', () => {
    expect(read(['lint'], run(1, 'build', 'failure', 7), run(2, 'lint', 'success', 7)).state).toBe('green');
  });
  it('without a check suite id nothing is guessed', () => {
    const bare = (id: number, name: string, conclusion: string) => fromCheckRun({ id, name, status: 'completed', conclusion });
    expect(read(['off'], bare(1, 'build', 'failure'), bare(2, 'off', 'skipped')).state).toBe('green');
  });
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
