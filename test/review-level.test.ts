import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AI_OFF, freshFixture } from './helpers/fresh-fixture.js';
import { factoryConfigSchema, type FactoryConfig } from '../src/config/schema.js';
import { commandsFingerprint } from '../src/ci/sign-in.js';
import { reviewerCommand } from '../src/cli/harness-args.js';
import { aiReviewProblems, tierLevelWarnings } from '../src/cli/stage.js';
import { depthOf, levelModel, levelsInUse, reviewLevel, secondLookLevel, tierLevelInUse, runModel, SECOND_LOOK_BUDGET_USD } from '../src/review/level.js';

const cfg = (aiReview: Record<string, unknown> = {}, agent: Record<string, unknown> = { harness: 'claude-code', auth: 'anthropic-key' }): FactoryConfig => factoryConfigSchema.parse({
  client: 'c', agents: [agent], stack: { language: 'ts', testCommand: 'npm test' }, codeHost: { kind: 'github', defaultBranch: 'main' },
  deploy: { adapter: 'command', command: 'echo', environment: 'staging' }, aiReview: { enabled: true, ...aiReview },
});
const LEVELS = { levels: { balanced: { model: 'm-bal' }, max: { model: 'm-max' } } };
const model = (c: FactoryConfig, o: Record<string, unknown> = {}): string | undefined => {
  const { args } = reviewerCommand(c, 'claude-code', { prompt: 'p', cwd: '.', browser: false, ...o });
  const i = args.indexOf('--model');
  return i < 0 ? undefined : args[i + 1];
};
const arg = (args: string[], name: string): string => args[args.indexOf(name) + 1]!;

describe('runModel: the model a run gets', () => {
  it('is the review level\'s model for a review and its second look, else the agent entry\'s', () => {
    const c = cfg({ level: 'max', ...LEVELS, secondLook: { enabled: true, level: 'balanced' } }, { harness: 'claude-code', auth: 'anthropic-key', model: 'm-agent' });
    expect(runModel(c, 'claude-code', 'ai-review')).toBe('m-max');
    expect(runModel(c, 'claude-code', 'second-look')).toBe('m-bal');
    for (const stage of ['draft-spec', 'build', 'verify', 'ai-fix', 'deploy']) expect(runModel(c, 'claude-code', stage), stage).toBe('m-agent');
    expect(runModel(cfg(), 'claude-code', 'build')).toBeUndefined();
    expect(runModel(cfg(), 'claude-code', 'ai-review')).toBeUndefined();
  });
});

describe('the aiReview level settings (B2, B3, C1)', () => {
  it('parses a config without them to the same aiReview as before', () => {
    const ai = cfg().aiReview;
    expect([ai.level, ai.levels, ai.secondLook]).toEqual([undefined, undefined, undefined]);
    expect(levelsInUse(ai)).toBe(false);
  });
  it('accepts every level, a model per level and the second look', () => {
    const ai = cfg({ level: 'low', levels: { low: { model: 'claude-haiku-5-5' }, balanced: { model: 'openai/gpt-x:1' }, max: { model: 'claude-opus-5-5' } }, secondLook: { enabled: true, level: 'max' } }).aiReview;
    expect(ai.levels?.balanced?.model).toBe('openai/gpt-x:1');
    expect(ai.secondLook).toEqual({ enabled: true, level: 'max' });
    expect(cfg({ secondLook: {} }).aiReview.secondLook).toEqual({ enabled: false });
    for (const part of [{ level: 'max' }, LEVELS]) expect(levelsInUse(cfg(part).aiReview), JSON.stringify(part)).toBe(true);
    expect(levelsInUse(cfg({ secondLook: { enabled: true } }).aiReview)).toBe(false);
    expect(levelsInUse(cfg({ depth: 'thorough', model: 'm-old' }).aiReview)).toBe(false);
  });
  it('refuses an unknown level or key (also levelByTier), an entry without a model and a model id with other characters', () => {
    for (const bad of [
      { level: 'thorough' }, { level: 'medium' }, { levels: { medium: { model: 'x' } } }, { levels: { low: {} } }, { levels: { low: { model: 'bad id!' } } },
      { levels: { low: { model: 'x', effort: 'high' } } }, { levelByTier: { urgent: 'max' } }, { levelByTier: { high: 'thorough' } }, { levelByTier: 'max' },
      { secondLook: { enabled: 'yes' } }, { secondLook: { on: true } }, { secondLook: true }, { secondLook: { enabled: true, level: 'fast' } },
    ]) expect(() => cfg(bad), JSON.stringify(bad)).toThrow();
  });
});

describe('reviewLevel, levelModel, secondLookLevel (B2, C1)', () => {
  it('takes level, then depth', () => {
    expect(reviewLevel(cfg().aiReview)).toBe('balanced');
    expect(reviewLevel(cfg({ depth: 'thorough' }).aiReview)).toBe('max');
    expect(reviewLevel(cfg({ level: 'low' }).aiReview)).toBe('low');
    expect(reviewLevel(cfg({ level: 'balanced', depth: 'thorough' }).aiReview)).toBe('balanced');
    expect(reviewLevel(cfg({ level: 'max' }).aiReview)).toBe('max');
    expect(reviewLevel(cfg({ level: 'max' }).aiReview, 'low')).toBe('max');
    expect([depthOf('low'), depthOf('balanced'), depthOf('max')]).toEqual(['balanced', 'balanced', 'thorough']);
  });
  it('names the model of the level, else aiReview.model, else none', () => {
    const ai = cfg({ ...LEVELS, model: 'm-old' }).aiReview;
    expect([levelModel(ai, 'max'), levelModel(ai, 'balanced'), levelModel(ai, 'low')]).toEqual(['m-max', 'm-bal', 'm-old']);
    expect(levelModel(cfg(LEVELS).aiReview, 'low')).toBeUndefined();
    expect(levelModel(cfg().aiReview, 'balanced')).toBeUndefined();
  });
  it('gives the second look its own level, else the level of the review', () => {
    expect(secondLookLevel(cfg({ level: 'low', secondLook: { enabled: true } }).aiReview)).toBe('low');
    expect(secondLookLevel(cfg({ depth: 'thorough', secondLook: { enabled: true } }).aiReview)).toBe('max');
    expect(secondLookLevel(cfg({ level: 'low', secondLook: { enabled: true, level: 'balanced' } }).aiReview)).toBe('balanced');
  });
});

describe('the reviewer command gets the model of the level (B4)', () => {
  const AGENT = { harness: 'claude-code', auth: 'anthropic-key', model: 'm-agent' };
  it('with nothing set uses what it used before', () => {
    expect(model(cfg())).toBeUndefined();
    expect(model(cfg({}, AGENT))).toBe('m-agent');
    expect(model(cfg({ model: 'm-old' }, AGENT))).toBe('m-old');
  });
  it('uses the model of the configured level, and --model wins', () => {
    expect(model(cfg({ ...LEVELS, level: 'balanced' }, AGENT))).toBe('m-bal');
    expect(model(cfg({ ...LEVELS, level: 'max' }, AGENT))).toBe('m-max');
    expect(model(cfg({ ...LEVELS, depth: 'thorough' }, AGENT))).toBe('m-max');
    expect(model(cfg({ ...LEVELS, level: 'max' }, AGENT), { model: 'm-flag' })).toBe('m-flag');
    // Level low names no model here: aiReview.model, then the agent entry's.
    expect(model(cfg({ ...LEVELS, level: 'low', model: 'm-old' }, AGENT))).toBe('m-old');
    expect(model(cfg({ ...LEVELS, level: 'low' }, AGENT))).toBe('m-agent');
  });
  it('builds the second look with the reviewer\'s allowance, its level\'s model and a lower budget', () => {
    const c = cfg({ ...LEVELS, level: 'balanced', secondLook: { enabled: true, level: 'max' } });
    const review = reviewerCommand(c, 'claude-code', { prompt: 'p', cwd: '.', browser: false });
    const second = reviewerCommand(c, 'claude-code', { prompt: 'p', cwd: '.', browser: false, secondLook: true });
    expect(arg(second.args, '--model')).toBe('m-max');
    expect(arg(second.args, '--allowedTools')).toBe(arg(review.args, '--allowedTools'));
    expect(arg(second.args, '--disallowedTools')).toBe(arg(review.args, '--disallowedTools'));
    expect(arg(second.args, '--max-budget-usd')).toBe(String(SECOND_LOOK_BUDGET_USD));
    expect(SECOND_LOOK_BUDGET_USD).toBe(5);
    expect(arg(review.args, '--max-budget-usd')).toBe('10');
    expect(second.env).toEqual(review.env);
    expect(model(cfg({ ...LEVELS, secondLook: { enabled: true } }), { secondLook: true })).toBe('m-bal');
  });
});

describe('validate-config and the install fingerprint (B3, B4, C8)', () => {
  it('reports depth thorough next to level, and a level model that OpenRouter cannot serve', () => {
    expect(aiReviewProblems(cfg({ depth: 'thorough', level: 'max' }))).toContain('aiReview.depth: thorough is the old name of level max; remove depth and set aiReview.level: max');
    expect(aiReviewProblems(cfg({ depth: 'thorough', ...LEVELS }))).toEqual(aiReviewProblems(cfg({ depth: 'thorough' })));
    const router = { harness: 'claude-code', auth: 'openrouter-key', model: 'anthropic/claude-sonnet-5-5' };
    expect(aiReviewProblems(cfg({ levels: { low: { model: 'gpt-x' }, max: { model: 'anthropic/claude-opus-5-5' } } }, router)))
      .toEqual([...aiReviewProblems(cfg({}, router)), 'aiReview.levels.low.model: claude-code on OpenRouter runs Claude models only: set model to an anthropic/ id']);
    expect(aiReviewProblems(cfg(LEVELS))).toEqual(aiReviewProblems(cfg()));
  });
  it('changes the fingerprint only for the second look: a level setting needs no fresh install', () => {
    const base = commandsFingerprint(cfg());
    for (const same of [{ level: 'max' }, LEVELS, { level: 'low', ...LEVELS }, { secondLook: { enabled: false } }, { secondLook: {} }]) expect(commandsFingerprint(cfg(same)), JSON.stringify(same)).toBe(base);
    const second = commandsFingerprint(cfg({ secondLook: { enabled: true } }));
    expect(second).not.toBe(base);
    expect(commandsFingerprint(cfg({ secondLook: { enabled: true, level: 'max' }, ...LEVELS }))).toBe(second);
  });
});

describe('the level of a change by its risk tier (C1)', () => {
  const BY = { level: 'balanced', levelByTier: { low: 'low', high: 'max' } };
  it('takes levelByTier for the tier, else level, else depth', () => {
    const ai = cfg(BY).aiReview;
    expect([reviewLevel(ai, 'low'), reviewLevel(ai, 'medium'), reviewLevel(ai, 'high'), reviewLevel(ai)]).toEqual(['low', 'balanced', 'max', 'balanced']);
    expect(reviewLevel(cfg({ depth: 'thorough', levelByTier: { low: 'low' } }).aiReview, 'medium')).toBe('max');
    expect(reviewLevel(cfg({ levelByTier: {} }).aiReview, 'high')).toBe('balanced');
  });
  it('the second look follows the tier unless it has its own level', () => {
    expect(secondLookLevel(cfg({ ...BY, secondLook: { enabled: true } }).aiReview, 'high')).toBe('max');
    expect(secondLookLevel(cfg({ ...BY, secondLook: { enabled: true, level: 'low' } }).aiReview, 'high')).toBe('low');
  });
  it('counts as a level setting, and as a tier setting only when set', () => {
    expect([levelsInUse(cfg(BY).aiReview), tierLevelInUse(cfg(BY).aiReview), tierLevelInUse(cfg({ levelByTier: {} }).aiReview)]).toEqual([true, true, true]);
    expect([levelsInUse(cfg({ levelByTier: {} }).aiReview), tierLevelInUse(cfg({ level: 'max' }).aiReview), tierLevelInUse(cfg().aiReview)]).toEqual([true, false, false]);
  });
  it('the reviewer command gets the model of the tier level', () => {
    const c = cfg({ ...BY, ...LEVELS, levels: { low: { model: 'm-low' }, balanced: { model: 'm-bal' }, max: { model: 'm-max' } } });
    expect([model(c, { tier: 'low' }), model(c, { tier: 'medium' }), model(c, { tier: 'high' }), model(c)]).toEqual(['m-low', 'm-bal', 'm-max', 'm-bal']);
    expect(model(c, { tier: 'low', secondLook: true })).toBe('m-low');
    expect(model(cfg({ ...LEVELS }), { tier: 'high' })).toBe('m-bal');
  });
  it('the fingerprint gains tier-level only with levelByTier', () => {
    const base = commandsFingerprint(cfg());
    expect(commandsFingerprint(cfg({ level: 'max', ...LEVELS }))).toBe(base);
    expect(commandsFingerprint(cfg(BY))).not.toBe(base);
    expect(commandsFingerprint(cfg({ levelByTier: {} }))).toBe(commandsFingerprint(cfg(BY)));
    expect(commandsFingerprint(cfg({ ...BY, secondLook: { enabled: true } }))).not.toBe(commandsFingerprint(cfg(BY)));
  });
  it('validate-config: depth thorough with levelByTier is the old name', () => {
    expect(aiReviewProblems(cfg({ depth: 'thorough', levelByTier: { high: 'max' } }))).toContain('aiReview.depth: thorough is the old name of level max; remove depth and set aiReview.level: max');
    expect(aiReviewProblems(cfg(BY))).toEqual([]);
  });
});

const mk = (o: { aiReview?: Record<string, unknown>; tiers?: Record<string, unknown> }): FactoryConfig => factoryConfigSchema.parse({
  client: 'c', agents: [{ harness: 'claude-code', auth: 'anthropic-key' }], stack: { language: 'ts', testCommand: 'npm test' }, codeHost: { kind: 'github', defaultBranch: 'main' },
  deploy: { adapter: 'command', command: 'echo', environment: 'staging' }, aiReview: { enabled: true, ...o.aiReview }, tiers: o.tiers,
});

describe('validate-config: levelByTier.low that can never apply', () => {
  it('warns when levelByTier.low is set, the default is medium and the only low rule has paths', () => {
    const w = tierLevelWarnings(mk({ aiReview: { levelByTier: { low: 'low' } }, tiers: { rules: [{ tier: 'low', paths: ['docs/**'] }] } }));
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('a change normally cannot get the low tier');
    expect(w[0]).toContain('later only raised');
    expect(w[0]).toContain('a path rule for low counts only if a pull request already exists then');
    expect(w[0]).not.toContain('never');
  });
  it('says nothing when tiers.default is low', () => {
    expect(tierLevelWarnings(mk({ aiReview: { levelByTier: { low: 'low' } }, tiers: { default: 'low' } }))).toEqual([]);
  });
  it('says nothing when a low rule has a label (also with paths)', () => {
    for (const rule of [{ tier: 'low', labels: ['docs'] }, { tier: 'low', paths: ['x'], labels: ['docs'] }]) {
      expect(tierLevelWarnings(mk({ aiReview: { levelByTier: { low: 'low' } }, tiers: { rules: [rule] } }))).toEqual([]);
    }
  });
  it('says nothing without levelByTier.low', () => {
    for (const ai of [{ levelByTier: { high: 'max' } }, { levelByTier: {} }, {}]) expect(tierLevelWarnings(mk({ aiReview: ai })), JSON.stringify(ai)).toEqual([]);
  });
  it('is never an error: validate-config prints it on stderr and exits 0', () => {
    const dir = mkdtempSync(join(tmpdir(), 'factory-lvl-'));
    try {
      freshFixture(dir);
      const f = join(dir, 'factory.yaml');
      let y = readFileSync(f, 'utf8').replace(AI_OFF, 'aiReview:\n  enabled: true\n  levelByTier:\n    low: low\n');
      y = y.replace('tiers:\n  rules:\n', 'tiers:\n  rules:\n    - tier: low\n      paths:\n        - "docs/**"\n');
      writeFileSync(f, y);
      const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), resolve('src/cli.ts'), 'validate-config'], { cwd: dir, encoding: 'utf8', input: '' });
      expect(r.status).toBe(0);
      expect(r.stdout.trim()).toBe('ok');
      expect(r.stderr).toContain('warning: aiReview.levelByTier.low is set');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
