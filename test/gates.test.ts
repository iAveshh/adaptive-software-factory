import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { factoryConfigSchema } from '../src/config/schema.js';
import {
  humanReviewerRequired,
  nextStage,
  requiredGates,
  type RunFacts,
} from '../src/gates/gates.js';

const path = fileURLToPath(new URL('./fixtures/factory.valid.yaml', import.meta.url));
const config = factoryConfigSchema.parse(parse(readFileSync(path, 'utf8')));

const fresh: RunFacts = {
  specDrafted: false,
  planDrafted: false,
  built: false,
  verified: false,
  deployed: false,
};
const bots = ['factory-bot'];
const human = { gate: 'spec' as const, actor: 'alice' };
const planHuman = { gate: 'plan' as const, actor: 'alice' };

describe('requiredGates', () => {
  it('returns the config table', () => {
    expect(requiredGates(config, 'low')).toEqual(['spec']);
    expect(requiredGates(config, 'medium')).toEqual(['spec', 'plan', 'deploy']);
    expect(requiredGates(config, 'high')).toEqual(['spec', 'plan', 'deploy']);
  });
  it('humanReviewerRequired only for high', () => {
    expect(humanReviewerRequired('high')).toBe(true);
    expect(humanReviewerRequired('medium')).toBe(false);
    expect(humanReviewerRequired('low')).toBe(false);
  });
});

describe('nextStage', () => {
  const med = ['spec', 'plan', 'deploy'] as const;
  const low = ['spec'] as const;

  it('fresh run => draft-spec', () => {
    expect(nextStage([...med], [], bots, fresh)).toBe('draft-spec');
  });
  it('spec drafted, no approval => await-spec-approval', () => {
    expect(nextStage([...med], [], bots, { ...fresh, specDrafted: true })).toBe('await-spec-approval');
  });
  it('bot approvals are ignored', () => {
    expect(
      nextStage([...med], [{ gate: 'spec', actor: 'factory-bot' }], bots, { ...fresh, specDrafted: true }),
    ).toBe('await-spec-approval');
  });
  it('spec approved by human => draft-plan', () => {
    expect(nextStage([...med], [human], bots, { ...fresh, specDrafted: true })).toBe('draft-plan');
  });
  it('low tier: draft-plan then build, skipping plan approval', () => {
    const f = { ...fresh, specDrafted: true };
    expect(nextStage([...low], [human], bots, f)).toBe('draft-plan');
    expect(nextStage([...low], [human], bots, { ...f, planDrafted: true })).toBe('build');
  });
  it('medium waits at await-plan-approval until plan approved', () => {
    const f = { ...fresh, specDrafted: true, planDrafted: true };
    expect(nextStage([...med], [human], bots, f)).toBe('await-plan-approval');
    expect(nextStage([...med], [human, { gate: 'plan', actor: 'factory-bot' }], bots, f)).toBe('await-plan-approval');
    expect(nextStage([...med], [human, planHuman], bots, f)).toBe('build');
  });
  it('idempotency: re-trigger with specDrafted and approved returns draft-plan, never draft-spec', () => {
    const stage = nextStage([...med], [human], bots, { ...fresh, specDrafted: true });
    expect(stage).toBe('draft-plan');
    expect(stage).not.toBe('draft-spec');
  });
  it('built but not verified => verify', () => {
    const f = { ...fresh, specDrafted: true, planDrafted: true, built: true };
    expect(nextStage([...med], [human, planHuman], bots, f)).toBe('verify');
  });
  it('verified + medium => deploy', () => {
    const f = { specDrafted: true, planDrafted: true, built: true, verified: true, deployed: false };
    expect(nextStage([...med], [human, planHuman], bots, f)).toBe('deploy');
  });
  it('verified + low => done', () => {
    const f = { specDrafted: true, planDrafted: true, built: true, verified: true, deployed: false };
    expect(nextStage([...low], [human], bots, f)).toBe('done');
  });
  it('deployed => done', () => {
    const f = { specDrafted: true, planDrafted: true, built: true, verified: true, deployed: true };
    expect(nextStage([...med], [human, planHuman], bots, f)).toBe('done');
  });

  it('bot comparison is case-insensitive', () => {
    expect(
      nextStage([...med], [{ gate: 'spec', actor: 'Factory-Bot' }], bots, { ...fresh, specDrafted: true }),
    ).toBe('await-spec-approval');
  });
  it('deployed but not verified => verify', () => {
    const f = { specDrafted: true, planDrafted: true, built: true, verified: false, deployed: true };
    expect(nextStage([...med], [human, planHuman], bots, f)).toBe('verify');
  });
  it('config where low requires plan => await-plan-approval', () => {
    const c = factoryConfigSchema.parse({
      ...parse(readFileSync(path, 'utf8')),
      gates: { low: ['spec', 'plan'] },
    });
    const f = { ...fresh, specDrafted: true, planDrafted: true };
    expect(nextStage(requiredGates(c, 'low'), [human], bots, f)).toBe('await-plan-approval');
  });
  it('plan approval before spec approval => await-spec-approval', () => {
    const f = { ...fresh, specDrafted: true, planDrafted: true };
    expect(nextStage([...med], [planHuman], bots, f)).toBe('await-spec-approval');
  });
});

describe('approvals vs redraft', () => {
  const med = ['spec', 'plan', 'deploy'] as const;
  const f = { ...fresh, specDrafted: true };
  it('approval older than specUpdatedAt stays at await-spec-approval', () => {
    const a = { ...human, at: '2026-01-01T00:00:00Z' };
    expect(nextStage([...med], [a], bots, { ...f, specUpdatedAt: '2026-01-02T00:00:00Z' })).toBe('await-spec-approval');
  });
  it('approval newer than specUpdatedAt proceeds', () => {
    const a = { ...human, at: '2026-01-03T00:00:00Z' };
    expect(nextStage([...med], [a], bots, { ...f, specUpdatedAt: '2026-01-02T00:00:00Z' })).toBe('draft-plan');
  });
  it('missing at with updatedAt present is stale', () => {
    expect(nextStage([...med], [human], bots, { ...f, specUpdatedAt: '2026-01-02T00:00:00Z' })).toBe('await-spec-approval');
  });
  it('no updatedAt leaves behaviour unchanged', () => {
    expect(nextStage([...med], [human], bots, f)).toBe('draft-plan');
  });
  it('stale plan approval stays at await-plan-approval', () => {
    const g = { ...f, planDrafted: true, planUpdatedAt: '2026-01-02T00:00:00Z' };
    const p = { ...planHuman, at: '2026-01-01T00:00:00Z' };
    expect(nextStage([...med], [human, p], bots, g)).toBe('await-plan-approval');
    // Same second as the redraft: the order is unknowable at second resolution, so fail closed (stale).
    expect(nextStage([...med], [human, { ...p, at: '2026-01-02T00:00:00Z' }], bots, g)).toBe('await-plan-approval');
    expect(nextStage([...med], [human, { ...p, at: '2026-01-02T00:00:01Z' }], bots, g)).toBe('build');
  });
  it('an approval in the same second as the spec redraft is stale (fail closed)', () => {
    expect(nextStage([...med], [{ ...human, at: '2026-01-02T00:00:00Z' }], bots, { ...f, specUpdatedAt: '2026-01-02T00:00:00Z' })).toBe('await-spec-approval');
    expect(nextStage([...med], [{ ...human, at: '2026-01-02T00:00:00Z' }], bots, { ...f, specUpdatedAt: '2026-01-02T00:00:00.500Z' })).toBe('await-spec-approval');
  });
});

describe('deploy approval (label mode)', () => {
  const med = ['spec', 'plan', 'deploy'] as const;
  const T = '2026-01-02T00:00:00Z';
  const ready: RunFacts = { specDrafted: true, planDrafted: true, built: true, verified: true, deployed: false, deployUpdatedAt: T };
  const dep = (at?: string, actor = 'alice') => ({ gate: 'deploy' as const, actor, ...(at === undefined ? {} : { at }) });
  const stage = (deploy: ReturnType<typeof dep>[], f: RunFacts = ready, mode: 'environment' | 'label' = 'label') =>
    nextStage([...med], [human, planHuman, ...deploy], bots, f, 'medium', mode);

  it('no deploy approval => await-deploy-approval', () => {
    expect(stage([])).toBe('await-deploy-approval');
  });
  it('approval later than deployUpdatedAt => deploy', () => {
    expect(stage([dep('2026-01-02T00:00:01Z')])).toBe('deploy');
  });
  it('same second or earlier, undated or unparseable approval waits', () => {
    expect(stage([dep(T)])).toBe('await-deploy-approval');
    expect(stage([dep('2026-01-01T00:00:00Z')])).toBe('await-deploy-approval');
    expect(stage([dep()])).toBe('await-deploy-approval');
    expect(stage([dep('nonsense')])).toBe('await-deploy-approval');
  });
  it('absent or unparseable deployUpdatedAt waits', () => {
    const { deployUpdatedAt: _, ...noTime } = ready;
    expect(stage([dep('2030-01-01T00:00:00Z')], noTime)).toBe('await-deploy-approval');
    expect(stage([dep('2030-01-01T00:00:00Z')], { ...ready, deployUpdatedAt: 'nonsense' })).toBe('await-deploy-approval');
  });
  it('a bot approval waits', () => {
    expect(stage([dep('2026-01-03T00:00:00Z', 'factory-bot')])).toBe('await-deploy-approval');
    expect(stage([dep('2026-01-03T00:00:00Z', 'other[bot]')])).toBe('await-deploy-approval');
  });
  it('a high tier still needs review first', () => {
    const a = [human, planHuman, dep('2026-01-03T00:00:00Z')];
    expect(nextStage([...med], a, bots, ready, 'high', 'label')).toBe('await-review');
    expect(nextStage([...med], a, bots, { ...ready, reviewApproved: true }, 'high', 'label')).toBe('deploy');
  });
  it('a deploy approval does not skip verification', () => {
    expect(stage([dep('2026-01-03T00:00:00Z')], { ...ready, verified: false })).toBe('verify');
  });
  it('environment mode (also the default) ignores the approval: deploy', () => {
    expect(stage([], ready, 'environment')).toBe('deploy');
    expect(nextStage([...med], [human, planHuman], bots, ready, 'medium')).toBe('deploy');
  });
  it('gates without deploy => done, and a deployed change => done', () => {
    expect(nextStage(['spec'], [human], bots, ready, 'low', 'label')).toBe('done');
    expect(stage([], { ...ready, deployed: true })).toBe('done');
  });
});
