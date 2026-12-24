import { describe, expect, it } from 'vitest';
import type { LabelEvent, RestReview } from '../../src/github/client.js';
import type { RawComment, RawRun } from '../../src/status-app/change.js';
import { buildTimeline, MARKERS, rowOfRun, type Row } from '../../src/status-app/timeline.js';
import { commitsListing, type EvidenceCommit } from '../../src/status-app/trailers.js';

const T = (hhmm: string) => `2026-12-15T${hhmm}:00Z`;
const NOW = Date.parse(T('12:00'));
const ALL: Row[] = ['spec', 'plan', 'build', 'verify', 'deploy'];
/** The rows of a repository with the AI reviewer on. */
const WITH_REVIEW: Row[] = ['spec', 'plan', 'build', 'verify', 'review', 'deploy'];

let n = 0;
const commit = (at: string, ...changed: string[]): EvidenceCommit => ({
  sha: String(++n).padStart(40, '0'),
  at: T(at),
  subject: 'zforge: evidence for issue-1',
  changed,
  verifiedCode: null,
  verifiedTrailer: true,
  localRun: false,
});
/** A local run's evidence commit (a `Zforge-Local-Run:` line, no verified trailer). */
const localCommit = (at: string, ...changed: string[]): EvidenceCommit => ({ ...commit(at, ...changed), verifiedTrailer: false, localRun: true });
const run = (from: string, to: string, over: Partial<RawRun> = {}): RawRun => ({
  id: ++n,
  status: 'completed',
  conclusion: 'success',
  run_started_at: T(from),
  updated_at: T(to),
  triggering_actor: { login: 'sam' },
  ...over,
});
const labeled = (label: string, at: string, actor = 'sam'): LabelEvent => ({ label, actor, action: 'labeled', createdAt: T(at) });

type Input = Parameters<typeof buildTimeline>[0];
const input = (over: Partial<Input> = {}): Input => ({
  commits: [],
  runs: [],
  labelEvents: [],
  reviews: [] as RestReview[],
  comments: [] as RawComment[],
  stage: 'draft-spec',
  status: 'agent',
  waitingSince: null,
  reviewers: ['kim'],
  needed: new Set(ALL),
  local: false,
  updatedAt: T('11:00'),
  now: NOW,
  ...over,
});
const row = (r: ReturnType<typeof buildTimeline>, name: Row) => r.timeline.find((e) => e.row === name)!;

describe('commitsListing', () => {
  it('gives every commit that lists the file, oldest first', () => {
    const a = commit('10:00', 'spec.md');
    const b = commit('10:05', 'plan.md');
    const c = commit('10:10', 'meta.json', 'spec.md');
    expect(commitsListing([c, b, a], 'spec.md')).toEqual([a, c]);
  });
});

describe('rowOfRun', () => {
  it('maps a run to the stage whose evidence was committed within two minutes of its end', () => {
    const r = { from: T('10:00'), to: T('10:05') };
    expect(rowOfRun(r, [commit('10:06', 'spec.md')])).toBe('spec');
    expect(rowOfRun(r, [commit('10:08', 'spec.md')])).toBeNull();
  });

  it('a run that writes several stages goes to the latest of them', () => {
    const r = { from: T('10:00'), to: T('10:20') };
    expect(rowOfRun(r, [commit('10:05', 'plan.md'), commit('10:15', 'test-output.txt')])).toBe('build');
  });
});

describe('buildTimeline', () => {
  it('two spec runs give the spec row two agent spans', () => {
    const r = buildTimeline(
      input({
        commits: [commit('10:05', 'spec.md'), commit('11:05', 'spec.md')],
        runs: [run('11:00', '11:05'), run('10:00', '10:05')],
        stage: 'await-spec-approval',
        status: 'waiting',
      }),
    );
    expect(row(r, 'spec').agent).toEqual([
      { from: T('10:00'), to: T('10:05') },
      { from: T('11:00'), to: T('11:05') },
    ]);
  });

  it('a spec approval gives approvedBy and a wait from the spec commit to the label', () => {
    const r = buildTimeline(
      input({
        commits: [commit('10:05', 'spec.md')],
        runs: [run('10:00', '10:05')],
        labelEvents: [labeled('zforge:spec-approved', '10:30', 'sam')],
        stage: 'draft-plan',
      }),
    );
    expect(row(r, 'spec')).toMatchObject({ state: 'done', approvedBy: 'sam', wait: [{ from: T('10:05'), to: T('10:30') }] });
    expect(row(r, 'plan').state).toBe('current');
  });

  it('a change waiting on plan approval waits since the plan commit', () => {
    const r = buildTimeline(
      input({
        commits: [commit('10:05', 'spec.md'), commit('10:40', 'plan.md')],
        labelEvents: [labeled('zforge:spec-approved', '10:30')],
        stage: 'await-plan-approval',
        status: 'waiting',
        waitingSince: T('10:40'),
      }),
    );
    expect(r.timeline.map((e) => e.state)).toEqual(['done', 'current', 'todo', 'todo', 'todo']);
    expect(r.current).toEqual({ kind: 'waiting', since: T('10:40') });
  });

  it('a run in progress is the agent at work in CI since it started', () => {
    const r = buildTimeline(input({ runs: [run('11:50', '11:51', { status: 'in_progress', conclusion: null })], stage: 'build' }));
    expect(r.current).toEqual({ kind: 'agent-ci', since: T('11:50') });
    expect(row(r, 'build').agent).toEqual([{ from: T('11:50'), to: new Date(NOW).toISOString(), open: true }]);
  });

  it('a bot-started run is ignored', () => {
    const r = buildTimeline(
      input({
        commits: [commit('10:05', 'spec.md')],
        runs: [run('10:00', '10:05', { triggering_actor: { login: 'github-actions[bot]' } })],
      }),
    );
    expect(row(r, 'spec').agent).toEqual([]);
  });

  it('a local change at an agent stage with no run in progress is waiting for a local run since the previous row ended', () => {
    const r = buildTimeline(
      input({
        commits: [commit('10:05', 'spec.md'), commit('10:40', 'plan.md')],
        labelEvents: [labeled('zforge:spec-approved', '10:30'), labeled('zforge:plan-approved', '10:50')],
        runs: [run('10:00', '10:05'), run('10:35', '10:40'), run('09:00', '09:10', { conclusion: 'failure' })],
        stage: 'build',
        local: true,
      }),
    );
    expect(r.current).toEqual({ kind: 'waiting-local', since: T('10:50') });
    expect(row(r, 'build')).toMatchObject({ state: 'current', local: true });
  });

  it('waiting for a local run with no earlier span dates from the pull request update', () => {
    const r = buildTimeline(input({ stage: 'build', local: true, updatedAt: T('09:30') }));
    expect(r.current).toEqual({ kind: 'waiting-local', since: T('09:30') });
  });

  it('a deploy the config does not need is not-needed', () => {
    const r = buildTimeline(input({ stage: 'done', status: 'done', needed: new Set<Row>(['spec', 'plan', 'build', 'verify']) }));
    expect(r.timeline.map((e) => e.state)).toEqual(['done', 'done', 'done', 'done', 'not-needed']);
  });

  it('a review approval names the reviewer on the verify row', () => {
    const verified = commit('09:50', 'test-result.json');
    const r = buildTimeline(
      input({
        commits: [verified],
        comments: [{ body: '<!-- zforge:await-review -->', created_at: T('10:00'), user: { login: 'github-actions[bot]' } }],
        reviews: [{ user: { login: 'kim' }, state: 'APPROVED', submitted_at: T('10:20'), commit_id: verified.sha }],
        stage: 'deploy',
      }),
    );
    expect(row(r, 'verify')).toMatchObject({ state: 'done', approvedBy: 'kim', wait: [{ from: T('10:00'), to: T('10:20') }] });
  });

  it('an approval on a commit older than the newest code commit, or on no known commit, names no approver', () => {
    const verified = commit('09:50', 'test-result.json');
    const code: EvidenceCommit = { ...commit('10:30'), subject: 'fix: one more change', verifiedTrailer: false };
    const evidence = commit('10:40', 'checkpoints.json');
    const approve = (commit_id?: string): RestReview[] => [{ user: { login: 'kim' }, state: 'APPROVED', submitted_at: T('10:20'), commit_id }];
    const at = (commits: EvidenceCommit[], reviews: RestReview[]) => row(buildTimeline(input({ commits, reviews, stage: 'deploy' })), 'verify').approvedBy;
    expect(at([verified, code, evidence], approve(verified.sha))).toBeNull();
    expect(at([verified, evidence], approve(verified.sha))).toBe('kim');
    expect(at([verified], approve())).toBeNull();
  });

  it('a review by someone who is not a configured reviewer, or overridden by changes requested, names no approver', () => {
    const marker = [{ body: '<!-- zforge:await-review -->', created_at: T('10:00'), user: { login: 'github-actions[bot]' } }];
    const stranger = buildTimeline(input({ comments: marker, reviews: [{ user: { login: 'pat' }, state: 'APPROVED', submitted_at: T('10:20') }], stage: 'deploy' }));
    expect(row(stranger, 'verify')).toMatchObject({ approvedBy: null, wait: [] });
    const blocked = buildTimeline(
      input({
        comments: marker,
        reviews: [
          { user: { login: 'kim' }, state: 'APPROVED', submitted_at: T('10:20') },
          { user: { login: 'kim' }, state: 'CHANGES_REQUESTED', submitted_at: T('10:30') },
        ],
        stage: 'deploy',
      }),
    );
    expect(row(blocked, 'verify').approvedBy).toBeNull();
  });

  it('an approval label later removed names no approver', () => {
    const r = buildTimeline(
      input({
        labelEvents: [labeled('zforge:spec-approved', '10:30'), { label: 'zforge:spec-approved', actor: 'lee', action: 'unlabeled', createdAt: T('10:35') }],
        stage: 'draft-plan',
      }),
    );
    expect(row(r, 'spec').approvedBy).toBeNull();
  });

  it('an approver is named only once the gate is past', () => {
    const r = buildTimeline(
      input({ commits: [commit('10:05', 'spec.md')], labelEvents: [labeled('zforge:spec-approved', '10:30')], stage: 'draft-spec' }),
    );
    expect(row(r, 'spec').approvedBy).toBeNull();
  });

  it('waiting for a local run after a locally run stage dates from its evidence commit', () => {
    const r = buildTimeline(input({ commits: [commit('10:05', 'spec.md'), commit('10:40', 'plan.md')], stage: 'build', local: true }));
    expect(r.current).toEqual({ kind: 'waiting-local', since: T('10:40') });
  });

  it('a CI run that only checked a local commit is not agent time, and the row is done locally', () => {
    // Spec committed locally at 10:05; CI checks it 10:06-10:07 and stamps spec.md inside the grace window.
    const r = buildTimeline(
      input({
        commits: [localCommit('10:05', 'spec.md'), commit('10:07', 'spec.md')],
        runs: [run('10:06', '10:07')],
        stage: 'await-spec-approval',
        status: 'waiting',
        waitingSince: T('10:07'),
      }),
    );
    expect(row(r, 'spec')).toMatchObject({ agent: [], local: true });
  });

  it('after a checked local commit, a later CI agent run of the next stage and a CI re-run of the same stage still map', () => {
    const r = buildTimeline(
      input({
        commits: [localCommit('10:05', 'spec.md'), commit('10:07', 'spec.md'), commit('10:40', 'plan.md'), commit('11:05', 'spec.md')],
        runs: [run('11:00', '11:05'), run('10:35', '10:40'), run('10:06', '10:07')],
        stage: 'build',
      }),
    );
    expect(row(r, 'plan').agent).toEqual([{ from: T('10:35'), to: T('10:40') }]);
    // The 11:00 re-run follows CI's own spec commit, not the local one: agent time.
    expect(row(r, 'spec').agent).toEqual([{ from: T('11:00'), to: T('11:05') }]);
    expect(row(r, 'plan').local).toBe(false);
  });

  it('a local commit of a stage before an earlier stage changed again does not make a later CI run of it a check', () => {
    // Plan done locally at 10:40, then the spec redone (11:00); the CI plan run at 11:10 is the agent's.
    const r = buildTimeline(
      input({
        commits: [commit('10:05', 'spec.md'), localCommit('10:40', 'plan.md'), commit('11:00', 'spec.md'), commit('11:15', 'plan.md')],
        runs: [run('11:10', '11:15')],
        stage: 'build',
      }),
    );
    expect(row(r, 'plan').agent).toEqual([{ from: T('11:10'), to: T('11:15') }]);
  });

  it('a local commit inside a CI run\'s window does not place that run', () => {
    expect(rowOfRun({ from: T('10:00'), to: T('10:05') }, [commit('10:05', 'spec.md'), localCommit('10:06', 'plan.md')])).toBe('spec');
  });

  it('a pending deployment is an open wait on the deploy row since the run last updated', () => {
    const r = buildTimeline(
      input({ runs: [run('11:00', '11:10', { status: 'waiting', conclusion: null })], stage: 'pending-deployment', status: 'waiting', waitingSince: T('11:10') }),
    );
    expect(row(r, 'deploy')).toMatchObject({ state: 'current', approvedBy: null, wait: [{ from: T('11:10'), to: new Date(NOW).toISOString() }] });
    expect(r.current).toEqual({ kind: 'waiting', since: T('11:10') });
  });

  it('a failed change is failed since its run ended', () => {
    const r = buildTimeline(input({ runs: [run('11:00', '11:10', { conclusion: 'failure' })], stage: 'build', status: 'failed' }));
    expect(r.current).toEqual({ kind: 'failed', since: T('11:10') });
  });

  it('no commits, no runs, first stage: every row todo but the first, and the agent is at work with no start', () => {
    const r = buildTimeline(input());
    expect(r.timeline.map((e) => e.row)).toEqual(ALL);
    expect(r.timeline.map((e) => e.state)).toEqual(['current', 'todo', 'todo', 'todo', 'todo']);
    expect(r.current).toEqual({ kind: 'agent-ci', since: null });
  });

  it('with the AI reviewer on, six rows: review sits between verify and deploy, and is current at ai-review and ai-fix', () => {
    for (const stage of ['ai-review', 'ai-fix'] as const) {
      const r = buildTimeline(input({ stage, needed: new Set(WITH_REVIEW) }));
      expect(r.timeline.map((e) => e.row)).toEqual(['spec', 'plan', 'build', 'verify', 'review', 'deploy']);
      expect(r.timeline.map((e) => e.state), stage).toEqual(['done', 'done', 'done', 'done', 'current', 'todo']);
    }
  });

  it('the AI reviewer at work in CI is ai-review since its run started; the builder fixing findings is agent-ci', () => {
    const running = run('11:30', '11:31', { status: 'in_progress', conclusion: null });
    expect(buildTimeline(input({ stage: 'ai-review', runs: [running] })).current).toEqual({ kind: 'ai-review', since: T('11:30') });
    expect(buildTimeline(input({ stage: 'ai-fix', runs: [running] })).current).toEqual({ kind: 'agent-ci', since: T('11:30') });
  });

  it('await-decision is waiting on a decision; a paused review is waiting on a person', () => {
    const d = buildTimeline(input({ stage: 'await-decision', status: 'waiting', waitingSince: T('11:00'), needed: new Set(WITH_REVIEW) }));
    expect(d.current).toEqual({ kind: 'waiting-decision', since: T('11:00') });
    expect(row(d, 'review')).toMatchObject({ state: 'current', wait: [{ from: T('11:00'), to: new Date(NOW).toISOString() }], approvedBy: null });
    const h = buildTimeline(input({ stage: 'await-ai-review-help', status: 'waiting', waitingSince: T('11:00') }));
    expect(h.current).toEqual({ kind: 'waiting', since: T('11:00') });
  });

  it('with the AI reviewer off there is no review row at all, and the later rows keep their places', () => {
    const r = buildTimeline(input({ stage: 'deploy' }));
    expect(r.timeline.map((e) => e.row)).toEqual(ALL);
    expect(r.timeline.map((e) => e.state)).toEqual(['done', 'done', 'done', 'done', 'current']);
    const on = buildTimeline(input({ stage: 'deploy', needed: new Set(WITH_REVIEW) }));
    expect(on.timeline.map((e) => e.state)).toEqual(['done', 'done', 'done', 'done', 'done', 'current']);
  });

  it('a run that committed the review record goes on the review row', () => {
    expect(rowOfRun({ from: T('10:00'), to: T('10:10') }, [commit('10:04', 'review.md'), commit('10:09', 'ai-review.json')])).toBe('review');
  });
});

describe('the client CI in the timeline', () => {
  it('await-ci has a marker (the zforge comment the wait starts at) and belongs to the verify row', () => {
    expect(MARKERS['await-ci']).toBe('<!-- zforge:await-ci');
  });
});

describe('buildTimeline open spans', () => {
  it('marks the running run and the open wait, whose end is only the time of the read', () => {
    const running = run('11:50', '11:51', { status: 'in_progress', conclusion: null });
    const working = buildTimeline(input({ stage: 'build', runs: [running] }));
    expect(row(working, 'build').agent[0]?.open).toBe(true);
    const waiting = buildTimeline(input({ stage: 'await-spec-approval', status: 'waiting', waitingSince: T('11:00'), runs: [run('10:00', '10:05')], commits: [commit('10:04', 'spec.md')] }));
    expect(row(waiting, 'spec').wait.map((w) => w.open)).toEqual([true]);
    expect(row(waiting, 'spec').agent.map((a) => a.open)).toEqual([undefined]);
  });
});
