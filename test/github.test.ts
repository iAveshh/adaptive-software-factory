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
    expect(nextStage(['spec', 'plan'], approvals, [], facts)).toBe('draft-plan');
  });
});
