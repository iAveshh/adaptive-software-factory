import { describe, expect, it } from 'vitest';
import { commandsFingerprint, signInFingerprint } from '../src/ci/sign-in.js';
import { renderWorkflow } from '../src/ci/workflow.js';
import { modelProblems, modelWarnings, validateConfigProblems } from '../src/cli/stage.js';
import { compareVersions } from '../src/harness/index.js';
import { modelNeeds } from '../src/harness/model-needs.js';
import { factoryConfigSchema, type FactoryConfig } from '../src/config/schema.js';
import { CLAUDE_CODE_VERSION, claudeCodeAdapter } from '../src/harness/claude-code.js';
import { copilotAdapter } from '../src/harness/copilot.js';

type Obj = Record<string, unknown>;
const base: Obj = {
  client: 'acme',
  stack: { language: 'typescript', testCommand: 'npm test' },
  codeHost: { kind: 'github', defaultBranch: 'main' },
  deploy: { adapter: 'command', command: './deploy.sh', environment: 'staging' },
};
const parse = (o: Obj): FactoryConfig => factoryConfigSchema.parse({ ...base, ...o });
const cc = { harness: 'claude-code', auth: 'anthropic-key' };
const copilot = { harness: 'copilot', auth: 'copilot-licence', version: '1.2.3' };
const M = 'claude-sonnet-5-6';

describe('model in the render', () => {
  it('renders and fingerprints as agents[].model does, with the CI model read at run time for claude-code', () => {
    const one = parse({ model: M, agents: [cc] });
    const both = parse({ agents: [{ ...cc, model: M }] });
    expect(renderWorkflow(one, claudeCodeAdapter)).toBe(renderWorkflow(both, claudeCodeAdapter));
    // Claude Code: the run reads the model, so none is written into the workflow. Copilot: it is.
    expect(renderWorkflow(one, claudeCodeAdapter)).toContain('${AGENT_MODEL:+--model "$AGENT_MODEL"}');
    expect(renderWorkflow(one, claudeCodeAdapter)).not.toContain(M);
    expect(renderWorkflow(parse({ model: M, agents: [copilot], aiReview: { enabled: false } }), copilotAdapter)).toContain(`--model ${M}`);
    expect(signInFingerprint(one)).toBe(signInFingerprint(both));
    expect(commandsFingerprint(one)).toBe(commandsFingerprint(both));
  });
});

describe('modelWarnings: one model id for two programs', () => {
  const mixed = { agents: [copilot], localHarnesses: ['claude-code'] };

  it('warns when model reaches both copilot in CI and claude-code locally', () => {
    const w = modelWarnings(parse({ model: M, ...mixed }));
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('copilot');
    expect(w[0]).toContain('claude-code');
    expect(w[0]).toContain('localModel');
    expect(modelWarnings(parse({ model: M, harness: 'copilot', harnessVersion: '1.2.3', localHarnesses: ['claude-code'] }))).toHaveLength(1);
  });

  it('says nothing when either side has its own model, the programs match, or model is not set', () => {
    expect(modelWarnings(parse({ model: M, localModel: M, ...mixed }))).toEqual([]);
    expect(modelWarnings(parse({ model: M, agents: [{ ...copilot, model: M }], localHarnesses: ['claude-code'] }))).toEqual([]);
    expect(modelWarnings(parse({ model: M, agents: [cc], localHarnesses: ['claude-code'] }))).toEqual([]);
    expect(modelWarnings(parse({ model: M, agents: [], localHarnesses: ['claude-code'] }))).toEqual([]);
    expect(modelWarnings(parse(mixed))).toEqual([]);
  });
});

describe('modelWarnings: a setting that keeps model out', () => {
  const O = 'claude-opus-5-5';
  const not = (where: string, setting: string) => `model: ${M} does not reach ${where}: ${setting} is ${O}; if that is not meant, remove that line`;

  it('names each setting with another model, and what it keeps model from', () => {
    const cfg = parse({ model: M, localModel: O, agents: [{ ...cc, model: O }], aiReview: { model: O, levels: { low: { model: O }, balanced: { model: M }, max: { model: O } } } });
    expect(modelWarnings(cfg)).toEqual([
      not('CI', 'agents[0].model'),
      not('local runs', 'localModel'),
      not('the AI reviewer', 'aiReview.model'),
      not('the reviewer at level low', 'aiReview.levels.low.model'),
      not('the reviewer at level max', 'aiReview.levels.max.model'),
    ]);
  });

  it('says nothing about the reviewer while it is off, nor without model, nor for the same id', () => {
    expect(modelWarnings(parse({ model: M, agents: [cc], aiReview: { enabled: false, model: O, levels: { low: { model: O } } } }))).toEqual([]);
    expect(modelWarnings(parse({ localModel: O, agents: [{ ...cc, model: M }], aiReview: { model: O } }))).toEqual([]);
    expect(modelWarnings(parse({ model: M, localModel: M, agents: [{ ...cc, model: M }], aiReview: { model: M } }))).toEqual([]);
  });
});

describe('modelWarnings: an OpenRouter id in local runs', () => {
  const R = 'anthropic/claude-sonnet-5.6';
  const or = { harness: 'claude-code', auth: 'openrouter-key' };
  const orCopilot = { ...copilot, auth: 'openrouter-key' };
  const want = [`model: ${R} is an OpenRouter id (agents[0].auth is openrouter-key), and claude-code local runs get it too; set localModel`];

  it('warns when model filled both sides and claude-code is a local harness', () => {
    expect(modelWarnings(parse({ model: R, agents: [or], localHarnesses: ['claude-code'] }))).toEqual(want);
    expect(modelWarnings(parse({ model: R, agents: [orCopilot], localHarnesses: ['claude-code'] }))).toEqual(want);
  });

  it('says nothing without a local claude-code, or with a CI model of its own, or with another auth', () => {
    expect(modelWarnings(parse({ model: R, agents: [or] }))).toEqual([]);
    expect(modelWarnings(parse({ model: R, agents: [{ ...or, model: R }], localHarnesses: ['claude-code'] }))).toEqual([]);
    expect(modelWarnings(parse({ model: R, agents: [cc], localHarnesses: ['claude-code'] }))).toEqual([]);
    expect(modelWarnings(parse({ model: R, localModel: R, agents: [or], localHarnesses: ['claude-code'] }))).toEqual([]);
  });
});

describe('modelWarnings: two local harnesses, one id', () => {
  const two = ['claude-code', 'copilot'];
  const want = `model: ${M} goes to both claude-code and copilot in local runs, so both get the same model id; if one does not know it, pass \`factory run --model\` for that one`;

  it('warns with no CI agent, and with a CI agent that has its own model', () => {
    expect(modelWarnings(parse({ model: M, agents: [], localHarnesses: two }))).toEqual([want]);
    expect(modelWarnings(parse({ model: M, agents: [{ ...cc, model: M }], localHarnesses: two }))).toEqual([want]);
  });

  it('says nothing with localModel, or one local harness', () => {
    expect(modelWarnings(parse({ model: M, localModel: M, agents: [], localHarnesses: two }))).toEqual([]);
    expect(modelWarnings(parse({ model: M, agents: [], localHarnesses: ['copilot'] }))).toEqual([]);
    expect(modelWarnings(parse({ agents: [], localHarnesses: two }))).toEqual([]);
  });
});

describe('modelNeeds', () => {
  it.each([
    'claude-sonnet-5-6', 'claude-sonnet-5-6-20261101', 'anthropic/claude-sonnet-5.6', 'anthropic/claude-sonnet-5-6',
    'anthropic.claude-sonnet-5-6', 'us.anthropic.claude-sonnet-5-6-20261101-v1:0', 'eu.anthropic.claude-sonnet-5-6-v1',
    'claude-sonnet-5-6-latest', 'anthropic/claude-sonnet-5.6-latest', 'us.anthropic.claude-sonnet-5-6-20261101-v1:0:200k',
  ])('%s needs 2.1.354', (id) => expect(modelNeeds(id)).toBe('2.1.354'));

  it.each([undefined, 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-sonnet-5-60', 'claude-sonnet-5', 'sonnet', 'my-claude-sonnet-5-6', 'm', 'claude-sonnet-5-6-latest2'])(
    '%s is unknown: nothing is checked', (id) => expect(modelNeeds(id)).toBeUndefined(),
  );
});

describe('modelProblems: the CI agent\'s Claude Code', () => {
  const OLD = '2.1.353';

  it('refuses the agent\'s model, naming the setting, the model, both versions and what to change', () => {
    const [p, ...rest] = modelProblems(parse({ agents: [{ ...cc, model: M }] }), OLD);
    expect(rest).toEqual([]);
    for (const part of ['agents[0].model', M, '2.1.354', OLD, 'factory install']) expect(p).toContain(part);
    expect(modelProblems(parse({ model: M, agents: [cc] }), OLD)).toEqual([expect.stringMatching(/^model: /)]);
    expect(modelProblems(parse({ model: M, harness: 'claude-code' }), OLD)).toEqual([expect.stringMatching(/^model: /)]);
  });

  it('refuses the reviewer\'s models', () => {
    const cfg = parse({ agents: [cc], aiReview: { model: M, levels: { low: { model: M }, balanced: { model: 'claude-haiku-5-5' }, max: { model: M } } } });
    expect(modelProblems(cfg, OLD).map((p) => p.split(':')[0])).toEqual(['aiReview.model', 'aiReview.levels.low.model', 'aiReview.levels.max.model']);
  });

  it('does not check the reviewer\'s models while the reviewer is off', () => {
    expect(modelProblems(parse({ agents: [cc], aiReview: { enabled: false, model: M } }), OLD)).toEqual([]);
  });

  it('passes an equal or newer version, and an unknown model', () => {
    for (const v of ['2.1.354', '2.1.355', '2.2.0']) expect(modelProblems(parse({ model: M, agents: [cc] }), v), v).toEqual([]);
    expect(modelProblems(parse({ model: 'claude-next-9', agents: [cc] }), OLD)).toEqual([]);
  });

  it('compares the version CI installs, not agents[].version (claude-code ignores it)', () => {
    expect(modelProblems(parse({ agents: [{ ...cc, model: M, version: '2.1.999' }] }), OLD)).toHaveLength(1);
    expect(modelProblems(parse({ agents: [{ ...cc, model: M, version: '2.1.1' }] }))).toEqual([]);
  });

  it('never checks copilot, nor a team without a CI agent', () => {
    expect(modelProblems(parse({ model: M, agents: [copilot] }), OLD)).toEqual([]);
    expect(modelProblems(parse({ model: M, agents: [copilot], localHarnesses: ['claude-code'] }), OLD)).toEqual([]);
    expect(modelProblems(parse({ model: M, agents: [], localHarnesses: ['claude-code'] }), OLD)).toEqual([]);
  });

  it('is part of validate-config, and the factory\'s own pin passes it', () => {
    expect(validateConfigProblems(parse({ model: M, agents: [cc] }), new Date(), OLD)).toEqual(modelProblems(parse({ model: M, agents: [cc] }), OLD));
    expect(validateConfigProblems(parse({ model: M, agents: [cc] }), new Date(), OLD)).toEqual([expect.stringMatching(/^model: .*2\.1\.354/)]);
    expect(validateConfigProblems(parse({ model: M, agents: [cc] }))).toEqual([]);
    expect(modelNeeds(M) !== undefined && compareVersions(CLAUDE_CODE_VERSION, modelNeeds(M)!) >= 0).toBe(true);
  });
});
