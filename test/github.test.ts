import { describe, it, expect, vi, afterEach } from 'vitest';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../src/cli/main.js';
import { GhCliClient, approvalsFromEvents, type CommandRunner, type LabelEvent } from '../src/github/client.js';
import { nextStage } from '../src/gates/gates.js';
import { signed } from '../src/github/signature.js';

function fake(stdout: string, exitCode = 0) {
  const calls: { cmd: string; args: string[] }[] = [];
  const run: CommandRunner = async (cmd, args) => {
    calls.push({ cmd, args });
    return { stdout, exitCode };
  };
  return { run, calls };
}

const ev = (action: 'labeled' | 'unlabeled', label: string, actor: string): LabelEvent => ({ label, actor, action });

describe('GhCliClient', () => {
  it('branchActivity reads every page, newest first; a page that fails rejects', async () => {
    const e = (n: number, actor: { login: string } | null) => ({ before: String(n).repeat(40), after: String(n + 1).repeat(40), timestamp: `2026-12-24T10:00:0${n}Z`, actor });
    const { run, calls } = fake(JSON.stringify([[e(3, { login: 'alice' })], [e(1, null)]]));
    expect(await new GhCliClient(run, 'o/r').branchActivity('zforge/issue-1')).toEqual([
      { actor: 'alice', at: '2026-12-24T10:00:03Z', before: '3'.repeat(40), after: '4'.repeat(40) },
      { actor: null, at: '2026-12-24T10:00:01Z', before: '1'.repeat(40), after: '2'.repeat(40) },
    ]);
    expect(calls[0]!.args).toEqual(['api', 'repos/o/r/activity?ref=refs/heads/zforge/issue-1&per_page=100', '--paginate', '--slurp']);
    await expect(new GhCliClient(fake(JSON.stringify([[e(3, null)]]), 1).run, 'o/r').branchActivity('zforge/issue-1')).rejects.toThrow();
    await expect(new GhCliClient(fake(JSON.stringify([[{ timestamp: 'x' }]])).run, 'o/r').branchActivity('zforge/issue-1')).rejects.toThrow();
    await expect(new GhCliClient(fake('[[]]').run, 'o/r').branchActivity('a&b')).rejects.toThrow();
  });

  it('branchPull gives the open pull request of the branch, else the newest closed one; forks do not count', async () => {
    const p = (number: number, state: string, repo = 'o/r', merged = false) => ({ number, state, merged_at: merged ? '2026-12-24T10:00:00Z' : null, head: { sha: 'a'.repeat(40), repo: { full_name: repo } }, base: { ref: 'main' } });
    const { run, calls } = fake(JSON.stringify([[p(9, 'open', 'fork/r'), p(3, 'open')], [p(7, 'closed', 'o/r', true)]]));
    expect(await new GhCliClient(run, 'o/r').branchPull('zforge/issue-1')).toEqual({ number: 3, open: true, merged: false, head: 'a'.repeat(40), base: 'main' });
    expect(calls[0]!.args).toEqual(['api', 'repos/o/r/pulls?head=o%3Azforge%2Fissue-1&state=all&per_page=100', '--paginate', '--slurp']);
    expect(await new GhCliClient(fake(JSON.stringify([[p(7, 'closed', 'o/r', true), p(5, 'closed')]])).run, 'o/r').branchPull('zforge/x')).toMatchObject({ number: 7, open: false, merged: true });
    expect(await new GhCliClient(fake('[[]]').run, 'o/r').branchPull('zforge/x')).toBeNull();
    await expect(new GhCliClient(fake('', 1).run, 'o/r').branchPull('zforge/x')).rejects.toThrow();
  });

  describe('reviews: an approval that GitHub dismissed because of a push', () => {
    const rest = (id: number, state: string, login = 'rev1', at = id) => ({ id, user: { login }, state, submitted_at: `2026-12-24T10:00:0${at}Z`, commit_id: 'a'.repeat(40) });
    const dismissal = (id: number, review_id: number, o: { commit?: string | null; state?: string } = {}) => ({
      id, event: 'review_dismissed', actor: { login: 'x' }, created_at: `2026-12-24T11:00:0${id}Z`,
      dismissed_review: { review_id, state: o.state ?? 'approved', dismissal_message: null, ...(o.commit === null ? {} : { dismissal_commit_id: o.commit ?? 'b'.repeat(40) }) },
    });
    const states = async (reviews: unknown[], events: unknown[] | 'down'): Promise<string[]> => {
      const run: CommandRunner = async (_c, args) => (args[1]!.endsWith('/reviews') ? { stdout: JSON.stringify([reviews]), exitCode: 0 }
        : events === 'down' ? { stdout: '', exitCode: 1 } : { stdout: JSON.stringify([events]), exitCode: 0 });
      return (await new GhCliClient(run, 'o/r').reviews(4)).map((r) => r.state);
    };

    it('counts as the approval it was', async () => {
      expect(await states([rest(1, 'DISMISSED')], [dismissal(2, 1)])).toEqual(['APPROVED']);
    });

    it('a dismissal by a person holds, also after one by a push', async () => {
      expect(await states([rest(1, 'DISMISSED')], [dismissal(2, 1, { commit: null })])).toEqual(['DISMISSED']);
      expect(await states([rest(1, 'DISMISSED')], [dismissal(2, 1), dismissal(3, 1, { commit: null })])).toEqual(['DISMISSED']);
    });

    it('stays dismissed: events that cannot be read, no event, another review\'s event, or not an approval', async () => {
      expect(await states([rest(1, 'DISMISSED')], 'down')).toEqual(['DISMISSED']);
      expect(await states([rest(1, 'DISMISSED')], [])).toEqual(['DISMISSED']);
      expect(await states([rest(1, 'DISMISSED')], [dismissal(2, 9)])).toEqual(['DISMISSED']);
      expect(await states([rest(1, 'DISMISSED')], [dismissal(2, 1, { state: 'changes_requested' })])).toEqual(['DISMISSED']);
    });

    it('not when the same reviewer decided again later; a comment and another reviewer change nothing', async () => {
      expect(await states([rest(1, 'DISMISSED'), rest(2, 'CHANGES_REQUESTED')], [dismissal(3, 1)])).toEqual(['DISMISSED', 'CHANGES_REQUESTED']);
      expect(await states([rest(1, 'DISMISSED'), rest(2, 'COMMENTED'), rest(3, 'CHANGES_REQUESTED', 'rev2')], [dismissal(4, 1)])).toEqual(['APPROVED', 'COMMENTED', 'CHANGES_REQUESTED']);
    });
  });

  it('mergeMethods reads what the repository allows, null where it does not say', async () => {
    const { run } = fake(JSON.stringify({ allow_merge_commit: false, allow_squash_merge: true, allow_rebase_merge: false }));
    expect(await new GhCliClient(run, 'o/r').mergeMethods()).toEqual({ merge: false, squash: true, rebase: false });
    expect(await new GhCliClient(fake('{}').run, 'o/r').mergeMethods()).toEqual({ merge: null, squash: null, rebase: null });
    await expect(new GhCliClient(fake('null').run, 'o/r').mergeMethods()).rejects.toThrow();
  });

  it('mergePull merges one commit, and gives the reason of a refusal in one line', async () => {
    let input: unknown;
    let answer = { stdout: JSON.stringify({ merged: true, sha: 'b'.repeat(40) }), exitCode: 0 };
    const calls: string[][] = [];
    const run: CommandRunner = async (_c, args) => {
      calls.push(args);
      input = JSON.parse(readFileSync(args[args.indexOf('--input') + 1]!, 'utf8'));
      return answer;
    };
    const gh = new GhCliClient(run, 'o/r');
    expect(await gh.mergePull(7, { sha: 'a'.repeat(40), method: 'squash' })).toEqual({ merged: true, sha: 'b'.repeat(40) });
    expect(calls[0]!.slice(0, 4)).toEqual(['api', '-X', 'PUT', 'repos/o/r/pulls/7/merge']);
    expect(input).toEqual({ sha: 'a'.repeat(40), merge_method: 'squash' });
    answer = { stdout: JSON.stringify({ message: `Required status check\n"test" is expected. ${'x'.repeat(400)}`, status: '405' }), exitCode: 1 };
    const no = await gh.mergePull(7, { sha: 'a'.repeat(40), method: 'merge' });
    expect(no.merged).toBe(false);
    expect((no as { reason: string }).reason).toMatch(/^Required status check "test" is expected\. x+$/);
    expect((no as { reason: string }).reason).toHaveLength(300);
    // Not an answer about the merge: the caller cannot tell, so it fails.
    for (const stdout of ['', JSON.stringify({ message: 'Server Error', status: '502' })]) {
      answer = { stdout, exitCode: 1 };
      await expect(gh.mergePull(7, { sha: 'a'.repeat(40), method: 'merge' })).rejects.toThrow();
    }
    answer = { stdout: JSON.stringify({ message: 'API rate limit exceeded', status: '403' }), exitCode: 1 };
    await expect(gh.mergePull(7, { sha: 'a'.repeat(40), method: 'merge' })).rejects.toThrow(/rate limit/);
    await expect(gh.mergePull(7, { sha: 'main', method: 'merge' })).rejects.toThrow();
  });

  it('issueComments gives the update time and the link of each comment', async () => {
    const page = [
      { id: 5, body: '/dismiss h1 x', user: { login: 'alice', type: 'User' }, created_at: '2026-12-20T10:00:00Z', updated_at: '2026-12-20T10:00:00Z', html_url: 'https://github.com/o/r/pull/7#issuecomment-5' },
      { id: 6, body: 'old api', user: { login: 'bob' }, created_at: '2026-12-20T10:01:00Z' },
    ];
    const { run } = fake(JSON.stringify([page]));
    expect(await new GhCliClient(run, 'o/r').issueComments(7)).toEqual([
      { id: 5, login: 'alice', at: '2026-12-20T10:00:00Z', body: '/dismiss h1 x', updatedAt: '2026-12-20T10:00:00Z', url: 'https://github.com/o/r/pull/7#issuecomment-5' },
      { id: 6, login: 'bob', at: '2026-12-20T10:01:00Z', body: 'old api' },
    ]);
  });

  it('listReviewComments gives the update time; a comment without one has no updatedAt key', async () => {
    const page = [
      { id: 1, pull_request_review_id: 9, user: { login: 'a' }, created_at: '2026-12-20T10:00:00Z', updated_at: '2026-12-20T10:00:00Z', body: 'x', path: 'p', line: 3 },
      { id: 2, in_reply_to_id: 1, user: { login: 'b' }, created_at: '2026-12-20T10:01:00Z', body: 'y', path: 'p' },
      { id: 3, in_reply_to_id: 1, user: { login: 'c' }, created_at: '2026-12-20T10:02:00Z', updated_at: 5, body: 'z', path: 'p' },
    ];
    const { run } = fake(JSON.stringify([page]));
    const out = await new GhCliClient(run, 'o/r').listReviewComments(7);
    expect(out[0]).toEqual({ id: 1, reviewId: 9, login: 'a', at: '2026-12-20T10:00:00Z', updatedAt: '2026-12-20T10:00:00Z', body: 'x', path: 'p', line: 3 });
    expect('updatedAt' in out[1]!).toBe(false);
    expect('updatedAt' in out[2]!).toBe(false);
  });

  it('labelEvents parses actor and action from paginated gh api output', async () => {
    const pages = [
      [
        { event: 'labeled', label: { name: 'zforge:spec-approved' }, actor: { login: 'alice' } },
        { event: 'commented', actor: { login: 'x' } },
      ],
      [{ event: 'unlabeled', label: { name: 'zforge:spec-approved' }, actor: { login: 'bob' } }],
    ];
    const { run, calls } = fake(JSON.stringify(pages));
    const events = await new GhCliClient(run, 'o/r').labelEvents(7);
    expect(events).toEqual([
      { label: 'zforge:spec-approved', actor: 'alice', action: 'labeled' },
      { label: 'zforge:spec-approved', actor: 'bob', action: 'unlabeled' },
    ]);
    expect(calls[0]).toEqual({ cmd: 'gh', args: ['api', 'repos/o/r/issues/7/events', '--paginate', '--slurp'] });
  });

  it('addLabel uses gh issue edit --add-label (issues and pull requests alike)', async () => {
    const { run, calls } = fake('');
    await new GhCliClient(run, 'o/r').addLabel(5, 'zforge:local');
    expect(calls[0]).toEqual({ cmd: 'gh', args: ['issue', 'edit', '5', '--repo', 'o/r', '--add-label', 'zforge:local'] });
  });

  it('issueText reads title, body and author login', async () => {
    const { run, calls } = fake(JSON.stringify({ title: 'T', body: null, author: { login: 'al' } }));
    expect(await new GhCliClient(run, 'o/r').issueText(5)).toEqual({ title: 'T', body: '', author: 'al' });
    expect(calls[0]).toEqual({ cmd: 'gh', args: ['issue', 'view', '5', '--repo', 'o/r', '--json', 'title,body,author'] });
    const { run: r2 } = fake(JSON.stringify({ title: 'T', body: 'b', author: null }));
    expect((await new GhCliClient(r2, 'o/r').issueText(5)).author).toBe('unknown');
  });

  /** A runner that also reads the --body-file while gh would (its text and mode), then answers `stdout`. */
  function bodyFake(stdout: string) {
    const calls: { cmd: string; args: string[]; body: string; mode: number }[] = [];
    const run: CommandRunner = async (cmd, args) => {
      const f = args[args.indexOf('--body-file') + 1]!;
      calls.push({ cmd, args, body: readFileSync(f, 'utf8'), mode: statSync(f).mode & 0o777 });
      return { stdout, exitCode: 0 };
    };
    return { run, calls };
  }

  it('openPr uses gh pr create with the body in a private file and returns the number from the URL it prints', async () => {
    const big = '\u{1F600}'.repeat(40_000);
    const { run, calls } = bodyFake('https://github.com/o/r/pull/42\n');
    expect(await new GhCliClient(run, 'o/r').openPr({ head: 'zforge/x', base: 'main', title: 'T', body: big })).toBe(42);
    const f = calls[0]!.args[calls[0]!.args.indexOf('--body-file') + 1]!;
    expect(calls[0]!.args).toEqual(['pr', 'create', '--repo', 'o/r', '--head', 'zforge/x', '--base', 'main', '--title', 'T', '--body-file', f]);
    expect(calls[0]!.args).not.toContain('--body');
    expect(calls[0]!.body).toBe(big);
    expect(calls[0]!.mode).toBe(0o600);
    expect(existsSync(f)).toBe(false);
    const { run: bad } = fake('no url');
    await expect(new GhCliClient(bad, 'o/r').openPr({ head: 'h', base: 'b', title: 't', body: 'b' })).rejects.toThrow();
  });

  it('editPr sets the title and body with argv and a private body file, removed afterwards', async () => {
    const { run, calls } = bodyFake('');
    await new GhCliClient(run, 'o/r').editPr(7, { title: 'T $(x)', body: 'B\n@​a' });
    const f = calls[0]!.args[calls[0]!.args.indexOf('--body-file') + 1]!;
    expect(calls[0]!.args).toEqual(['pr', 'edit', '7', '--repo', 'o/r', '--title', 'T $(x)', '--body-file', f]);
    expect(calls[0]!.body).toBe('B\n@​a');
    expect(calls[0]!.mode).toBe(0o600);
    expect(existsSync(f)).toBe(false);
  });

  it('prForBranch uses gh pr list --head --state open, only a pull request of this repository; null when there is none', async () => {
    const { run, calls } = fake(JSON.stringify([{ number: 8, isCrossRepository: true }, { number: 9, isCrossRepository: false }]));
    expect(await new GhCliClient(run, 'o/r').prForBranch('zforge/x')).toBe(9);
    expect(calls[0]).toEqual({ cmd: 'gh', args: ['pr', 'list', '--repo', 'o/r', '--head', 'zforge/x', '--state', 'open', '--limit', '1000', '--json', 'number,isCrossRepository'] });
    const { run: none } = fake('[]');
    expect(await new GhCliClient(none, 'o/r').prForBranch('zforge/x')).toBeNull();
    const { run: fork } = fake(JSON.stringify([{ number: 8, isCrossRepository: true }]));
    expect(await new GhCliClient(fork, 'o/r').prForBranch('zforge/x')).toBeNull();
  });

  it('issueInfo reads the REST issue; an unexpected answer throws', async () => {
    const { run, calls } = fake(JSON.stringify({
      number: 4, title: 'T', body: null, user: { login: 'amy' }, labels: [{ name: 'zforge' }, { name: 'ui' }], assignees: [{ login: 'bo' }],
      updated_at: '2026-01-02T00:00:00Z', state: 'open',
    }));
    expect(await new GhCliClient(run, 'o/r').issueInfo(4)).toEqual({
      number: 4, title: 'T', body: '', author: 'amy', labels: ['zforge', 'ui'], assignees: ['bo'], updatedAt: '2026-01-02T00:00:00Z', state: 'open', isPr: false,
    });
    expect(calls[0]!.args).toEqual(['api', 'repos/o/r/issues/4']);
    await expect(new GhCliClient(fake(JSON.stringify({ number: 5, title: 'T', updated_at: '2026-01-02T00:00:00Z' })).run, 'o/r').issueInfo(4)).rejects.toThrow();
  });

  it('pullsByHead pins the head owner and keeps the head repository; staleReviewDismissal reads both sources', async () => {
    const { run, calls } = fake(JSON.stringify([[{ number: 3, state: 'closed', merged_at: '2026-01-01T00:00:00Z', head: { repo: { full_name: 'o/r' } } }, { number: 6, state: 'closed', merged_at: null, head: { repo: null } }]]));
    expect(await new GhCliClient(run, 'o/r').pullsByHead('zforge/issue-4')).toEqual([
      { number: 3, state: 'closed', merged: true, headRepo: 'o/r' }, { number: 6, state: 'closed', merged: false, headRepo: '' },
    ]);
    expect(calls[0]!.args).toEqual(['api', 'repos/o/r/pulls?head=o:zforge/issue-4&state=all&per_page=100', '--paginate', '--slurp']);
    const answers: Record<string, { stdout: string; exitCode: number }> = {
      'repos/o/r/branches/main/protection': { stdout: '{"message":"Not Found"}', exitCode: 1 },
      'repos/o/r/rules/branches/main': { stdout: JSON.stringify([[{ type: 'pull_request', parameters: { dismiss_stale_reviews_on_push: true } }]]), exitCode: 0 },
    };
    const r2: CommandRunner = async (_c, args) => answers[args[1]!]!;
    expect(await new GhCliClient(r2, 'o/r').staleReviewDismissal('main')).toEqual({ classic: 'unreadable', rules: 'yes' });
    answers['repos/o/r/branches/main/protection'] = { stdout: JSON.stringify({ required_pull_request_reviews: { dismiss_stale_reviews: false } }), exitCode: 0 };
    answers['repos/o/r/rules/branches/main'] = { stdout: '[[]]', exitCode: 0 };
    expect(await new GhCliClient(r2, 'o/r').staleReviewDismissal('main')).toEqual({ classic: 'no', rules: 'no' });
  });

  it('changedPaths reads the PR files API: both names of a rename, names as they are', async () => {
    const out = ['["src/util/login.ts","src/auth/login.ts"]', '["src/auth/caf\u00e9.ts",null]', '["b/c.ts",null]'].join('\n') + '\n';
    const { run, calls } = fake(out);
    expect(await new GhCliClient(run, 'o/r').changedPaths(3)).toEqual(['src/util/login.ts', 'src/auth/login.ts', 'src/auth/caf\u00e9.ts', 'b/c.ts']);
    expect(calls[0]).toEqual({ cmd: 'gh', args: ['api', 'repos/o/r/pulls/3/files?per_page=100', '--paginate', '--jq', '.[] | [.filename, .previous_filename] | @json'] });
  });

  it('changedPaths cannot tell at the 3000 files the API stops at (null)', async () => {
    const files = (n: number): string => Array.from({ length: n }, (_, i) => `["f${i}",null]`).join('\n') + '\n';
    expect(await new GhCliClient(fake(files(2999)).run, 'o/r').changedPaths(3)).toHaveLength(2999);
    expect(await new GhCliClient(fake(files(3000)).run, 'o/r').changedPaths(3)).toBeNull();
  });

  it('labels uses gh pr view --json labels', async () => {
    const { run, calls } = fake(JSON.stringify({ labels: [{ name: 'a' }, { name: 'b' }] }));
    expect(await new GhCliClient(run, 'o/r').labels(3)).toEqual(['a', 'b']);
    expect(calls[0]).toEqual({ cmd: 'gh', args: ['pr', 'view', '3', '--repo', 'o/r', '--json', 'labels'] });
  });

  it('reviews uses the REST reviews endpoint (paginated) and keeps each review commit_id', async () => {
    const A = 'a'.repeat(40);
    const pages = [[{ user: { login: 'rev1' }, state: 'APPROVED', submitted_at: '2026-01-01T00:00:00Z', commit_id: A }], [{ user: null, state: 'COMMENTED', commit_id: 'not-a-sha' }]];
    const { run, calls } = fake(JSON.stringify(pages));
    expect(await new GhCliClient(run, 'o/r').reviews(4)).toEqual([
      { login: 'rev1', state: 'APPROVED', submittedAt: '2026-01-01T00:00:00Z', commitId: A },
      { login: '', state: 'COMMENTED' },
    ]);
    expect(calls[0]).toEqual({ cmd: 'gh', args: ['api', 'repos/o/r/pulls/4/reviews', '--paginate', '--slurp'] });
  });

  it('comment uses gh pr comment --body', async () => {
    const { run, calls } = fake('');
    await new GhCliClient(run, 'o/r').comment(3, 'hi');
    expect(calls[0]).toEqual({ cmd: 'gh', args: ['pr', 'comment', '3', '--repo', 'o/r', '--body', signed('hi')] });
  });

  it('non-zero exit throws an error containing the command', async () => {
    const { run } = fake('boom', 1);
    await expect(new GhCliClient(run, 'o/r').labels(3)).rejects.toThrow(/gh pr view 3/);
  });
});

describe('hardening', () => {
  it('null actor on a labeled event yields no approval nextStage accepts', async () => {
    const page = [[{ event: 'labeled', label: { name: 'zforge:spec-approved' }, actor: null }]];
    const events = await new GhCliClient(fake(JSON.stringify(page)).run, 'o/r').labelEvents(1);
    const approvals = approvalsFromEvents(events);
    const facts = { specDrafted: true, planDrafted: false, built: false, verified: false, deployed: false };
    expect(nextStage(['spec'], approvals, ['github-actions[bot]'], facts)).toBe('await-spec-approval');
  });

  it('orders events by createdAt, not input order', () => {
    const events: LabelEvent[] = [
      { label: 'zforge:spec-approved', actor: 'a', action: 'unlabeled', createdAt: '2026-01-02T00:00:00Z' },
      { label: 'zforge:spec-approved', actor: 'a', action: 'labeled', createdAt: '2026-01-01T00:00:00Z' },
    ];
    expect(approvalsFromEvents(events)).toEqual([]);
  });

  it('rejects an invalid repo', () => {
    expect(() => new GhCliClient(fake('').run, 'bad repo; rm')).toThrow(/invalid repo/);
  });

  it('does not echo the comment body in errors', async () => {
    const err = await new GhCliClient(fake('', 1).run, 'o/r').comment(3, 'SECRET-BODY').catch((e) => e);
    expect(String(err.message)).toContain('gh pr comment 3');
    expect(String(err.message)).not.toContain('SECRET-BODY');
  });
});

describe('approvalsFromEvents', () => {
  it('returns spec approval from a labeled event', () => {
    expect(approvalsFromEvents([ev('labeled', 'zforge:spec-approved', 'alice')])).toEqual([
      { gate: 'spec', actor: 'alice' },
    ]);
  });

  it('plan label maps to plan gate; other labels ignored', () => {
    expect(
      approvalsFromEvents([ev('labeled', 'zforge:plan-approved', 'a'), ev('labeled', 'other', 'a')]),
    ).toEqual([{ gate: 'plan', actor: 'a' }]);
  });

  it('a later unlabeled event cancels it', () => {
    expect(
      approvalsFromEvents([
        ev('labeled', 'zforge:spec-approved', 'alice'),
        ev('unlabeled', 'zforge:spec-approved', 'alice'),
      ]),
    ).toEqual([]);
  });

  it('relabel after unlabel counts with the last actor', () => {
    expect(
      approvalsFromEvents([
        ev('labeled', 'zforge:spec-approved', 'alice'),
        ev('unlabeled', 'zforge:spec-approved', 'alice'),
        ev('labeled', 'zforge:spec-approved', 'bob'),
      ]),
    ).toEqual([{ gate: 'spec', actor: 'bob' }]);
  });

  it('bot approval is returned with its actor and ignored by nextStage (Review Focus 2)', () => {
    const approvals = approvalsFromEvents([ev('labeled', 'zforge:spec-approved', 'github-actions[bot]')]);
    expect(approvals).toEqual([{ gate: 'spec', actor: 'github-actions[bot]' }]);
    const facts = { specDrafted: true, planDrafted: false, built: false, verified: false, deployed: false };
    expect(nextStage(['spec', 'plan'], approvals, ['github-actions[bot]'], facts)).toBe('await-spec-approval');
    // A6: any [bot] login is ignored even when it is not in the bots list.
    expect(nextStage(['spec', 'plan'], approvals, [], facts)).toBe('await-spec-approval');
    expect(nextStage(['spec', 'plan'], [{ gate: 'spec', actor: 'alice' }], [], facts)).toBe('draft-plan');
  });
});

describe('hardening H1', () => {
  it('approvalsFromEvents populates at from createdAt', () => {
    const e: LabelEvent = { label: 'zforge:spec-approved', actor: 'a', action: 'labeled', createdAt: '2026-01-01T00:00:00Z' };
    expect(approvalsFromEvents([e])).toEqual([{ gate: 'spec', actor: 'a', at: '2026-01-01T00:00:00Z' }]);
  });

  it('error text scrubs secrets from stdout and truncates to 500 chars', async () => {
    const tok = 'ghp_' + 'a'.repeat(30);
    const err = await new GhCliClient(fake(`${tok} ${'z'.repeat(2000)}`, 1).run, 'o/r').labels(3).catch((e) => e);
    expect(err.message).not.toContain(tok);
    expect(err.message).toContain('[REDACTED]');
    expect(err.message).not.toContain('z'.repeat(501));
  });

  it.each(['./x', 'a/..', '../x', 'a/.', './.'])('rejects repo %s', (r) => {
    expect(() => new GhCliClient(fake('').run, r)).toThrow(/invalid repo/);
  });

  it('carries event id and uses it as tie-breaker on equal createdAt', async () => {
    const t = '2026-01-01T00:00:00Z';
    const page = [[
      { id: 2, event: 'unlabeled', label: { name: 'zforge:spec-approved' }, actor: { login: 'a' }, created_at: t },
      { id: 1, event: 'labeled', label: { name: 'zforge:spec-approved' }, actor: { login: 'a' }, created_at: t },
    ]];
    const events = await new GhCliClient(fake(JSON.stringify(page)).run, 'o/r').labelEvents(1);
    expect(events.map((e) => e.id)).toEqual([2, 1]);
    expect(approvalsFromEvents(events)).toEqual([]);
  });

  it('mixed createdAt presence does not throw and keeps equal-time order', () => {
    const t = '2026-01-01T00:00:00Z';
    const events: LabelEvent[] = [
      { label: 'zforge:spec-approved', actor: 'a', action: 'labeled' },
      { label: 'zforge:spec-approved', actor: 'b', action: 'labeled', createdAt: t },
      { label: 'zforge:spec-approved', actor: 'c', action: 'labeled', createdAt: t },
      { label: 'zforge:plan-approved', actor: 'd', action: 'labeled' },
    ];
    expect(() => approvalsFromEvents(events)).not.toThrow();
    // equal-time events keep input order: c is last for spec
    expect(approvalsFromEvents(events).find((a) => a.gate === 'spec')?.actor).toBe('c');
  });

  it('compares createdAt as instants: +00:00 and Z forms are equal, id breaks the tie', () => {
    const events: LabelEvent[] = [
      { label: 'zforge:spec-approved', actor: 'a', action: 'unlabeled', createdAt: '2026-01-01T00:00:00+00:00', id: 2 },
      { label: 'zforge:spec-approved', actor: 'a', action: 'labeled', createdAt: '2026-01-01T00:00:00Z', id: 1 },
    ];
    expect(approvalsFromEvents(events)).toEqual([]);
    const later: LabelEvent[] = [
      { label: 'zforge:spec-approved', actor: 'a', action: 'unlabeled', createdAt: '2026-01-01T01:00:00+00:00' },
      { label: 'zforge:spec-approved', actor: 'a', action: 'labeled', createdAt: '2026-01-01T02:00:00+01:00' },
    ];
    // 02:00+01:00 is 01:00Z: equal instants, input order => labeled last => approved
    expect(approvalsFromEvents(later)).toHaveLength(1);
  });
});

describe('deploy approval label', () => {
  const L = 'zforge:deploy-approved';
  it('maps to the deploy gate with actor and time', () => {
    expect(approvalsFromEvents([{ label: L, actor: 'alice', action: 'labeled', createdAt: '2026-01-01T00:00:00Z' }])).toEqual([
      { gate: 'deploy', actor: 'alice', at: '2026-01-01T00:00:00Z' },
    ]);
  });
  it('honours a later unlabeled', () => {
    expect(approvalsFromEvents([ev('labeled', L, 'alice'), ev('unlabeled', L, 'bob')])).toEqual([]);
  });
});

const rules = (...protection_rules: unknown[]): string => JSON.stringify({ name: 'staging', protection_rules });
const reviewersRule = { type: 'required_reviewers', reviewers: [{ type: 'User', reviewer: { login: 'alice' } }] };

describe('environmentState', () => {
  it.each(['null', '"text"', '7', 'not json'])('an answer %s is unreadable, not ok', async (out) => {
    expect(await new GhCliClient(fake(out).run, 'o/r').environmentState('staging')).toEqual({ state: 'unreadable', reviewers: false });
  });
});

describe('environmentHasReviewers', () => {
  it('is true for a required_reviewers rule with a reviewer, and asks the environments endpoint', async () => {
    const { run, calls } = fake(rules({ type: 'wait_timer', wait_timer: 5 }, reviewersRule));
    expect(await new GhCliClient(run, 'o/r').environmentHasReviewers('staging')).toBe(true);
    expect(calls).toEqual([{ cmd: 'gh', args: ['api', 'repos/o/r/environments/staging'] }]);
  });

  it('encodes the environment name into one path segment', async () => {
    const { run, calls } = fake(rules(reviewersRule));
    await new GhCliClient(run, 'o/r').environmentHasReviewers('eu west/prod');
    expect(calls[0]!.args[1]).toBe('repos/o/r/environments/eu%20west%2Fprod');
  });

  it.each([
    ['empty reviewers', rules({ type: 'required_reviewers', reviewers: [] })],
    ['no reviewers field', rules({ type: 'required_reviewers' })],
    ['only wait_timer', rules({ type: 'wait_timer', wait_timer: 30 })],
    ['another rule type carrying reviewers', rules({ type: 'branch_policy', reviewers: [{}] })],
    ['no rules', rules()],
    ['null rules', JSON.stringify({ protection_rules: [null] })],
    ['no protection_rules', JSON.stringify({ name: 'staging' })],
    ['not an object', 'null'],
  ])('is false for %s', async (_name, body) => {
    expect(await new GhCliClient(fake(body).run, 'o/r').environmentHasReviewers('staging')).toBe(false);
  });

  it('throws on an API error or an unparseable answer (never assumes reviewers)', async () => {
    await expect(new GhCliClient(fake(rules(reviewersRule), 1).run, 'o/r').environmentHasReviewers('staging')).rejects.toThrow(/environments\/staging/);
    await expect(new GhCliClient(fake('<html>').run, 'o/r').environmentHasReviewers('staging')).rejects.toThrow();
  });
});

describe('deploy-gate', () => {
  const dirs: string[] = [];
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  /** Runs the subcommand with a stub gh (pinned through ZFORGE_GH) that prints `body` and exits `code`. */
  async function gate(body: string, code = 0, approval = '', jobEnv: string | null = 'staging', environment = 'staging'): Promise<{ rc: number; out: string }> {
    const dir = mkdtempSync(join(tmpdir(), 'gate-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'gh'), `#!/bin/sh\ncat <<'EOF'\n${body}\nEOF\nexit ${code}\n`);
    chmodSync(join(dir, 'gh'), 0o755);
    writeFileSync(join(dir, 'zforge.yaml'), `client: acme\nharness: claude-code\nstack:\n  language: ts\n  testCommand: npm test\ncodeHost:\n  kind: github\n  defaultBranch: main\ndeploy:\n  adapter: command\n  command: x\n  environment: ${JSON.stringify(environment)}\n${approval}`);
    vi.stubEnv('ZFORGE_GH', join(dir, 'gh'));
    let out = '';
    const grab = (s: unknown): boolean => { out += String(s); return true; };
    vi.spyOn(process.stdout, 'write').mockImplementation(grab);
    vi.spyOn(process.stderr, 'write').mockImplementation(grab);
    const rc = await main(['deploy-gate', '--repo', 'o/r', '--config', join(dir, 'zforge.yaml'), ...(jobEnv === null ? [] : [`--environment=${jobEnv}`])]);
    vi.restoreAllMocks();
    return { rc, out };
  }

  it('passes when the environment has required reviewers', async () => {
    expect((await gate(rules(reviewersRule))).rc).toBe(0);
  });

  it('blocks without reviewers and names the way out', async () => {
    const r = await gate(rules({ type: 'wait_timer' }));
    expect(r.rc).toBe(1);
    expect(r.out).toContain('"ok":false');
    expect(r.out).toContain('deploy.approval: label');
  });

  it('blocks on an API error', async () => {
    const r = await gate('Not Found', 1);
    expect(r.rc).toBe(1);
    expect(r.out).toContain('"ok":false');
    expect(r.out).toContain('could not read');
  });

  it.each([
    ['another environment (changed in zforge.yaml without a re-install)', 'staging', 'production'],
    ['no --environment', null, 'staging'],
    ['an empty --environment', '', 'staging'],
    ['a different case', 'Staging', 'staging'],
  ])('blocks when the job runs in %s, even though the configured one has reviewers', async (_n, jobEnv, configured) => {
    for (const approval of ['', '  approval: label\n']) {
      const r = await gate(rules(reviewersRule), 0, approval, jobEnv, configured);
      expect(r.rc, r.out).toBe(1);
      expect(r.out).toContain('"ok":false');
      expect(r.out).toContain('re-run the zforge install');
    }
  });

  it('accepts a name with odd characters when it matches', async () => {
    const name = `-eu west/"prod" $(x) 'q' \\ #:`;
    const r = await gate(rules(reviewersRule), 0, '', name, name);
    expect(r.rc, r.out).toBe(0);
  });

  it('label mode passes without calling the API', async () => {
    expect((await gate('Not Found', 1, '  approval: label\n')).rc).toBe(0);
  });
});

describe('GhCliClient: checks', () => {
  const sha = 'a'.repeat(40);
  /** Answers by the path inside the args. */
  function routed(answers: Record<string, string | number>) {
    const calls: string[][] = [];
    const run: CommandRunner = async (_cmd, args) => {
      calls.push(args);
      const key = Object.keys(answers).find((k) => args.some((a) => a.includes(k)));
      const v = key === undefined ? 1 : answers[key]!;
      return typeof v === 'number' ? { stdout: 'HTTP 403', exitCode: v } : { stdout: v, exitCode: 0 };
    };
    return { run, calls };
  }

  it('checkReports reads check runs (paginated) and the combined status, mapped', async () => {
    const runs = [
      { total_count: 2, check_runs: [{ id: 1, name: 'build', status: 'completed', conclusion: 'success', completed_at: '2026-12-20T10:00:00Z', app: { id: 15368 } }] },
      { total_count: 2, check_runs: [{ id: 2, name: 'lint', status: 'in_progress', conclusion: null, started_at: '2026-12-20T10:01:00Z' }] },
    ];
    const status = { statuses: [{ context: 'ci/x', state: 'failure', updated_at: '2026-12-20T10:02:00Z', description: 'SECRET-TEXT' }] };
    const { run, calls } = routed({ 'check-runs?': JSON.stringify(runs), '/status': JSON.stringify(status) });
    const reps = await new GhCliClient(run, 'o/r').checkReports(sha);
    expect(calls[0]).toEqual(['api', `repos/o/r/commits/${sha}/check-runs?per_page=100`, '--paginate', '--slurp']);
    expect(calls[1]).toEqual(['api', `repos/o/r/commits/${sha}/status?per_page=100`]);
    expect(reps).toEqual([
      { name: 'build', result: 'pass', conclusion: 'success', at: '2026-12-20T10:00:00Z', checkRunId: 1, appId: 15368, source: 'check-run' },
      { name: 'lint', result: 'pending', conclusion: 'in_progress', at: '2026-12-20T10:01:00Z', checkRunId: 2, source: 'check-run' },
      { name: 'ci/x', result: 'fail', conclusion: 'failure', at: '2026-12-20T10:02:00Z', source: 'status' },
    ]);
    expect(JSON.stringify(reps)).not.toContain('SECRET-TEXT');
  });

  it('checkReports rejects on an API failure and on a bad sha (the caller fails closed)', async () => {
    await expect(new GhCliClient(routed({ 'check-runs?': 1 }).run, 'o/r').checkReports(sha)).rejects.toThrow();
    await expect(new GhCliClient(routed({ '/status': 1, 'check-runs?': '[]' }).run, 'o/r').checkReports(sha)).rejects.toThrow();
    await expect(new GhCliClient(routed({}).run, 'o/r').checkReports('../x')).rejects.toThrow(/sha/);
  });

  it('annotations keeps only path, line, level and message, first page of 50', async () => {
    const raw = [{ path: 'a.ts', start_line: 3, end_line: 4, annotation_level: 'failure', message: 'bad', title: 'T', raw_details: 'LOG', blob_href: 'x' }];
    const { run, calls } = routed({ annotations: JSON.stringify(raw) });
    expect(await new GhCliClient(run, 'o/r').annotations(9)).toEqual([{ path: 'a.ts', line: 3, level: 'failure', message: 'bad' }]);
    expect(calls[0]).toEqual(['api', 'repos/o/r/check-runs/9/annotations?per_page=50']);
  });

  it('requiredChecks merges rulesets and classic protection without doubles, keeping an app', async () => {
    const rules = [[
      { type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'build', integration_id: 15368 }, { context: 'lint' }] } },
      { type: 'pull_request', parameters: {} },
    ]];
    const classic = { protected: true, protection: { required_status_checks: { contexts: ['lint', 'test'] } } };
    const { run, calls } = routed({ '/rules/branches/main': JSON.stringify(rules), '/branches/main': JSON.stringify(classic) });
    expect(await new GhCliClient(run, 'o/r').requiredChecks('main')).toEqual([{ name: 'build', app: 15368 }, 'lint', 'test']);
    expect(calls[0]).toEqual(['api', 'repos/o/r/rules/branches/main', '--paginate', '--slurp']);
  });

  it('requiredChecks reads classic checks from the branch endpoint (read-only token), not from /protection', async () => {
    const rules = JSON.stringify([[]]);
    const branch = { protected: true, protection: { required_status_checks: { checks: [{ context: 'ci', app_id: 7 }, { context: 'x', app_id: -1 }] } } };
    const { run, calls } = routed({ '/rules/': rules, '/branches/main': JSON.stringify(branch) });
    expect(await new GhCliClient(run, 'o/r').requiredChecks('main')).toEqual([{ name: 'ci', app: 7 }, 'x']);
    expect(calls.some((c) => c.some((a) => a.endsWith('/protection')))).toBe(false);
    expect(calls).toContainEqual(['api', 'repos/o/r/branches/main']);
  });

  it('requiredChecks: an unprotected branch has no classic checks, so the ruleset alone counts', async () => {
    const rules = JSON.stringify([[{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'build' }] } }]]);
    const { run } = routed({ '/rules/': rules, '/branches/main': JSON.stringify({ protected: false }) });
    expect(await new GhCliClient(run, 'o/r').requiredChecks('main')).toEqual(['build']);
  });

  it('requiredChecks: only the explicit "Branch not protected" answer reads as absent; a plain 404 or 403 is unknown (null)', async () => {
    const rules = JSON.stringify([[{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'build' }] } }]]);
    const answer = (out: string): CommandRunner => async (_c, args) => (args.includes('repos/o/r/branches/main') ? { stdout: out, exitCode: 1 } : { stdout: rules, exitCode: 0 });
    expect(await new GhCliClient(answer('{"message":"Branch not protected"} gh: Branch not protected (HTTP 404)'), 'o/r').requiredChecks('main')).toEqual(['build']);
    expect(await new GhCliClient(answer('gh: Not Found (HTTP 404)'), 'o/r').requiredChecks('main')).toBeNull();
    expect(await new GhCliClient(answer('gh: Resource not accessible (HTTP 403)'), 'o/r').requiredChecks('main')).toBeNull();
  });

  it('requiredChecks is null when nothing is required or any read fails', async () => {
    expect(await new GhCliClient(routed({ '/rules/': '[[]]', '/branches/main': JSON.stringify({}) }).run, 'o/r').requiredChecks('main')).toBeNull();
    expect(await new GhCliClient(routed({ '/rules/': 1 }).run, 'o/r').requiredChecks('main')).toBeNull();
    expect(await new GhCliClient(routed({ '/rules/': '[[{"type":"required_status_checks","parameters":{"required_status_checks":[{"context":"a"}]}}]]', '/branches/main': 1 }).run, 'o/r').requiredChecks('main')).toBeNull();
  });
});

describe('closeIssue', () => {
  it('closes the issue as completed', async () => {
    const seen: { args: string[]; input: unknown }[] = [];
    const gh = new GhCliClient(async (_c, args) => {
      seen.push({ args, input: JSON.parse(readFileSync(args[args.indexOf('--input') + 1]!, 'utf8')) });
      return { stdout: '{}', exitCode: 0 };
    }, 'o/r');
    await gh.closeIssue(7);
    expect(seen[0]!.args.slice(0, 4)).toEqual(['api', '-X', 'PATCH', 'repos/o/r/issues/7']);
    expect(seen[0]!.input).toEqual({ state: 'closed', state_reason: 'completed' });
  });
});
