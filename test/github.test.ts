import { describe, it, expect } from 'vitest';
import { GhCliClient, approvalsFromEvents, type CommandRunner, type LabelEvent } from '../src/github/client.js';
import { nextStage } from '../src/gates/gates.js';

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
  it('labelEvents parses actor and action from paginated gh api output', async () => {
    const pages = [
      [
        { event: 'labeled', label: { name: 'factory:spec-approved' }, actor: { login: 'alice' } },
        { event: 'commented', actor: { login: 'x' } },
      ],
      [{ event: 'unlabeled', label: { name: 'factory:spec-approved' }, actor: { login: 'bob' } }],
    ];
    const { run, calls } = fake(JSON.stringify(pages));
    const events = await new GhCliClient(run, 'o/r').labelEvents(7);
    expect(events).toEqual([
      { label: 'factory:spec-approved', actor: 'alice', action: 'labeled' },
      { label: 'factory:spec-approved', actor: 'bob', action: 'unlabeled' },
    ]);
    expect(calls[0]).toEqual({ cmd: 'gh', args: ['api', 'repos/o/r/issues/7/events', '--paginate', '--slurp'] });
  });

  it('changedPaths uses gh pr diff --name-only', async () => {
    const { run, calls } = fake('a.ts\nb/c.ts\n');
    expect(await new GhCliClient(run, 'o/r').changedPaths(3)).toEqual(['a.ts', 'b/c.ts']);
    expect(calls[0]).toEqual({ cmd: 'gh', args: ['pr', 'diff', '3', '--repo', 'o/r', '--name-only'] });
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
    expect(calls[0]).toEqual({ cmd: 'gh', args: ['pr', 'comment', '3', '--repo', 'o/r', '--body', 'hi'] });
  });

  it('non-zero exit throws an error containing the command', async () => {
    const { run } = fake('boom', 1);
    await expect(new GhCliClient(run, 'o/r').labels(3)).rejects.toThrow(/gh pr view 3/);
  });
});

describe('hardening', () => {
  it('null actor on a labeled event yields no approval nextStage accepts', async () => {
    const page = [[{ event: 'labeled', label: { name: 'factory:spec-approved' }, actor: null }]];
    const events = await new GhCliClient(fake(JSON.stringify(page)).run, 'o/r').labelEvents(1);
    const approvals = approvalsFromEvents(events);
    const facts = { specDrafted: true, planDrafted: false, built: false, verified: false, deployed: false };
    expect(nextStage(['spec'], approvals, ['github-actions[bot]'], facts)).toBe('await-spec-approval');
  });

  it('orders events by createdAt, not input order', () => {
    const events: LabelEvent[] = [
      { label: 'factory:spec-approved', actor: 'a', action: 'unlabeled', createdAt: '2026-01-02T00:00:00Z' },
      { label: 'factory:spec-approved', actor: 'a', action: 'labeled', createdAt: '2026-01-01T00:00:00Z' },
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
    expect(approvalsFromEvents([ev('labeled', 'factory:spec-approved', 'alice')])).toEqual([
      { gate: 'spec', actor: 'alice' },
    ]);
  });

  it('plan label maps to plan gate; other labels ignored', () => {
    expect(
      approvalsFromEvents([ev('labeled', 'factory:plan-approved', 'a'), ev('labeled', 'other', 'a')]),
    ).toEqual([{ gate: 'plan', actor: 'a' }]);
  });

  it('a later unlabeled event cancels it', () => {
    expect(
      approvalsFromEvents([
        ev('labeled', 'factory:spec-approved', 'alice'),
        ev('unlabeled', 'factory:spec-approved', 'alice'),
      ]),
    ).toEqual([]);
  });

  it('relabel after unlabel counts with the last actor', () => {
    expect(
      approvalsFromEvents([
        ev('labeled', 'factory:spec-approved', 'alice'),
        ev('unlabeled', 'factory:spec-approved', 'alice'),
        ev('labeled', 'factory:spec-approved', 'bob'),
      ]),
    ).toEqual([{ gate: 'spec', actor: 'bob' }]);
  });

  it('bot approval is returned with its actor and ignored by nextStage (Review Focus 2)', () => {
    const approvals = approvalsFromEvents([ev('labeled', 'factory:spec-approved', 'github-actions[bot]')]);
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
    const e: LabelEvent = { label: 'factory:spec-approved', actor: 'a', action: 'labeled', createdAt: '2026-01-01T00:00:00Z' };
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
      { id: 2, event: 'unlabeled', label: { name: 'factory:spec-approved' }, actor: { login: 'a' }, created_at: t },
      { id: 1, event: 'labeled', label: { name: 'factory:spec-approved' }, actor: { login: 'a' }, created_at: t },
    ]];
    const events = await new GhCliClient(fake(JSON.stringify(page)).run, 'o/r').labelEvents(1);
    expect(events.map((e) => e.id)).toEqual([2, 1]);
    expect(approvalsFromEvents(events)).toEqual([]);
  });

  it('mixed createdAt presence does not throw and keeps equal-time order', () => {
    const t = '2026-01-01T00:00:00Z';
    const events: LabelEvent[] = [
      { label: 'factory:spec-approved', actor: 'a', action: 'labeled' },
      { label: 'factory:spec-approved', actor: 'b', action: 'labeled', createdAt: t },
      { label: 'factory:spec-approved', actor: 'c', action: 'labeled', createdAt: t },
      { label: 'factory:plan-approved', actor: 'd', action: 'labeled' },
    ];
    expect(() => approvalsFromEvents(events)).not.toThrow();
    // equal-time events keep input order: c is last for spec
    expect(approvalsFromEvents(events).find((a) => a.gate === 'spec')?.actor).toBe('c');
  });

  it('compares createdAt as instants: +00:00 and Z forms are equal, id breaks the tie', () => {
    const events: LabelEvent[] = [
      { label: 'factory:spec-approved', actor: 'a', action: 'unlabeled', createdAt: '2026-01-01T00:00:00+00:00', id: 2 },
      { label: 'factory:spec-approved', actor: 'a', action: 'labeled', createdAt: '2026-01-01T00:00:00Z', id: 1 },
    ];
    expect(approvalsFromEvents(events)).toEqual([]);
    const later: LabelEvent[] = [
      { label: 'factory:spec-approved', actor: 'a', action: 'unlabeled', createdAt: '2026-01-01T01:00:00+00:00' },
      { label: 'factory:spec-approved', actor: 'a', action: 'labeled', createdAt: '2026-01-01T02:00:00+01:00' },
    ];
    // 02:00+01:00 is 01:00Z: equal instants, input order => labeled last => approved
    expect(approvalsFromEvents(later)).toHaveLength(1);
  });
});

describe('deploy approval label', () => {
  const L = 'factory:deploy-approved';
  it('maps to the deploy gate with actor and time', () => {
    expect(approvalsFromEvents([{ label: L, actor: 'alice', action: 'labeled', createdAt: '2026-01-01T00:00:00Z' }])).toEqual([
      { gate: 'deploy', actor: 'alice', at: '2026-01-01T00:00:00Z' },
    ]);
  });
  it('honours a later unlabeled', () => {
    expect(approvalsFromEvents([ev('labeled', L, 'alice'), ev('unlabeled', L, 'bob')])).toEqual([]);
  });
});
