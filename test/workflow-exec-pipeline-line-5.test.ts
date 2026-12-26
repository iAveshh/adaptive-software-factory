import { describe, expect, it } from 'vitest';
import { agentRuns, bodies, command, dispatched, finish, git, lineState, ok, onMain, onMainNow, read, tipOfBranch, turn, write } from './helpers/merge-line.js';
import { pipeline, usePipelineBundle, type Pipe } from './helpers/workflow-exec-pipeline.js';

usePipelineBundle();

/** rev1's approval is dismissed: by a push (`push`, as GitHub records it then) or by a person. */
const dismiss = (p: Pipe, push: boolean): void => write(p, 1, (s) => {
  const i = s.reviews.length - 1;
  s.reviews[i] = { ...s.reviews[i], id: i + 1, state: 'DISMISSED' };
  s.events.push({
    id: s.events.length + 1, event: 'review_dismissed', actor: { login: 'alice' }, created_at: new Date().toISOString(),
    dismissed_review: { review_id: i + 1, state: 'approved', dismissal_message: null, ...(push ? { dismissal_commit_id: tipOfBranch(p, 1) } : {}) },
  });
});

const approval = (p: Pipe): void => write(p, 1, (s) => {
  s.reviews.push({ author: { login: 'rev1' }, state: 'APPROVED', submittedAt: new Date().toISOString(), commit_id: tipOfBranch(p, 1) });
});

describe('the merge line in the workflow (5)', { timeout: 900_000 }, () => {
  it('a high-risk change joins the line after its deploy, though the deploy record dismissed the approval', () => {
    const p = pipeline('line-dismissed-push');
    finish(p, 1, 'one.js', { high: true });
    dismiss(p, true);
    const m = command(p, 1, '/zforge merge');
    ok(m.run);
    expect(m.run.out).toContain('stage done');
    expect(m.line).toContain('issue-1: merged');
    expect(onMain(p, 'src/one.js')).toBe(true);
  });

  it('an approval a person dismissed stays gone, and the pull request says so and what to do', () => {
    const p = pipeline('line-dismissed-person');
    finish(p, 1, 'one.js', { high: true });
    dismiss(p, false);
    const m = command(p, 1, '/zforge merge');
    ok(m.run);
    expect(m.run.out).toContain('stage await-review');
    expect(onMain(p, 'src/one.js')).toBe(false);
    ok(command(p, 1, '/zforge').run);
    ok(command(p, 1, '/zforge').run);
    const said = bodies(p, 1, 'zforge:approval-lost');
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('The approval of `rev1` no longer counts: the review was dismissed.');
    expect(said[0]).toContain('approves this pull request again, then comment `/zforge`');
  });

  it('a turn that brings in main asks for a new approval, says how, and goes back to the line by itself', () => {
    const p = pipeline('line-turn-approval');
    finish(p, 1, 'one.js', { high: true });
    onMainNow(p, 'src/direct.js', '// direct');
    ok(command(p, 1, '/zforge merge').run);
    expect(dispatched(p)).toHaveLength(1);
    const t = turn(p);
    ok(t.run);
    expect(t.run.out).toContain('stage await-review');
    expect(bodies(p, 1, 'zforge:line-held')[0]).toContain('a named reviewer approves this pull request, then comment `/zforge`');
    const lost = bodies(p, 1, 'zforge:approval-lost');
    expect(lost).toHaveLength(1);
    expect(lost[0]).toContain('it was given on other code');
    approval(p);
    const back = command(p, 1, '/zforge');
    ok(back.run);
    expect(back.run.out).toContain('stage done');
    // The run that did not verify the merged code queues it and gives it a turn, which does.
    expect(back.line).toContain('issue-1: it is its turn');
    const agents = agentRuns(p);
    const second = turn(p);
    ok(second.run);
    expect(agentRuns(p)).toBe(agents + 1);
    expect(second.line).toContain('issue-1: merged');
    expect(lineState(p)).toEqual({ turn: null, entries: {} });
    expect(git(p, 'log -1 --format=%s main')).toBeTruthy();
    expect(read(p, 1).merged).toBe(true);
  });
});
