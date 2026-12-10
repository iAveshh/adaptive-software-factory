import { z } from 'zod';

export type Harness = 'claude-code' | 'copilot' | 'cursor';
export type Tier = 'low' | 'medium' | 'high';
export type Gate = 'spec' | 'plan' | 'deploy';
export type AuthKind = 'anthropic-key' | 'openrouter-key' | 'openai-compatible' | 'claude-licence' | 'copilot-org' | 'copilot-licence';

/** One agent: the harness that runs and how it signs in. */
export interface AgentEntry {
  harness: Harness;
  auth: AuthKind;
  model?: string;
  version?: string;
  baseUrl?: string;
  secret?: string;
}

const harness = z.enum(['claude-code', 'copilot', 'cursor']);
/** Every harness id the config accepts (implemented or not; see IMPLEMENTED_HARNESSES in src/harness/index.ts). */
export const HARNESS_IDS = harness.options;
const tier = z.enum(['low', 'medium', 'high']);
const gate = z.enum(['spec', 'plan', 'deploy']);

export const thirdPartyEntry = z.strictObject({
  name: z.string().min(1),
  version: z.string().min(1),
  license: z.string().min(1),
  reviewedAt: z.string().min(1),
  source: z.string().min(1),
});

/** Exact semver (no ranges, no `v` prefix, no build metadata): safe to interpolate into a shell line. */
export const EXACT_SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/;

const exactVersion = z.string().regex(EXACT_SEMVER, 'must be an exact semver version such as 1.2.3 (no ranges, no v prefix)');
const secretName = (example: string) => z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/, `must be an environment variable name such as ${example}`);

/**
 * The agent's `secret` is sent to the configured endpoint, so it may not name a GitHub, Actions, runner or loader
 * variable (that would hand, for example, the job token to a third party) or one the shell or Node reads.
 */
const RESERVED_SECRET = /^(?:(?:GITHUB_|GH_|ACTIONS_|RUNNER_|LD_)|(?:PATH|HOME|SHELL|BASH_ENV|ENV|NODE_OPTIONS)$)/;

const agentEntry = z.strictObject({
  harness,
  auth: z.enum(['anthropic-key', 'openrouter-key', 'openai-compatible', 'claude-licence', 'copilot-org', 'copilot-licence']),
  /** `model` and `baseUrl` are interpolated into the workflow, so their characters are restricted. */
  model: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/, 'must be a model id of letters, digits and . _ : / - starting with a letter or digit (128 at most)').optional(),
  version: exactVersion.optional(),
  baseUrl: z.string().regex(/^https:\/\/[A-Za-z0-9._:/-]+$/, 'must be an https URL of letters, digits and . _ : / -').optional(),
  /** Name of the secret that holds the endpoint's key (openai-compatible only). */
  secret: secretName('LLM_API_KEY')
    .refine((n) => !RESERVED_SECRET.test(n), 'is a reserved variable name; store the endpoint key under its own name such as LLM_API_KEY')
    .optional(),
});

/** Sign-in options each harness supports. cursor has none: it is accepted only through the legacy `harness:` key. */
const AUTH_BY_HARNESS: Record<Harness, readonly AuthKind[]> = {
  'claude-code': ['anthropic-key', 'claude-licence', 'openrouter-key'],
  copilot: ['copilot-licence', 'copilot-org', 'openrouter-key', 'openai-compatible'],
  cursor: [],
};

export const factoryConfigSchema = z.strictObject({
  client: z.string().min(1),
  /** The single-agent form; `agents` is the other. Exactly one of the two must be given. */
  harness: harness.optional(),
  /** Exact CLI version the CI installs. Required for copilot; optional and ignored for claude-code (its pin is an adapter constant). */
  harnessVersion: exactVersion.optional(),
  agents: z.array(agentEntry).optional(),
  stack: z.strictObject({
    language: z.string().min(1),
    testCommand: z.string().min(1),
    buildCommand: z.string().min(1).optional(),
    /** Dependency install, run by the trusted `deps` workflow step with NO secrets in its env (e.g. `npm ci`). */
    installCommand: z.string().min(1).optional(),
  }),
  codeHost: z.strictObject({
    kind: z.literal('github'),
    defaultBranch: z.string().min(1),
  }),
  deploy: z.strictObject({
    adapter: z.literal('command'),
    command: z.string().min(1),
    timeoutSeconds: z.number().int().positive().default(600),
    environment: z.string().min(1),
    /** How a deploy is approved: the GitHub environment's reviewers, or a label on plans without them. */
    approval: z.enum(['environment', 'label']).default('environment'),
    /** Names of GitHub ENVIRONMENT secrets passed to the trusted deploy step only (never to the agent step). */
    secrets: z.array(secretName('DEPLOY_TOKEN')).default([]),
  }),
  tiers: z
    .strictObject({
      default: tier.default('medium'),
      rules: z
        .array(
          z.strictObject({
            tier,
            paths: z.array(z.string()).optional(),
            labels: z.array(z.string()).optional(),
          }),
        )
        .default([]),
    })
    .prefault({}),
  gates: z
    .strictObject({
      low: z.array(gate).default(['spec']),
      medium: z.array(gate).default(['spec', 'plan', 'deploy']),
      high: z.array(gate).default(['spec', 'plan', 'deploy']),
    })
    .prefault({}),
  advisor: z
    .strictObject({
      enabled: z.boolean().default(true),
      model: z.string().optional(),
    })
    .prefault({}),
  /** GitHub logins of the human reviewers requested for high-tier changes (validate-config requires one when high is configured). */
  reviewers: z.array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/, 'must be a GitHub login')).default([]),
  telemetry: z.strictObject({ optIn: z.boolean().default(false) }).prefault({}),
  thirdParty: z.array(thirdPartyEntry).default([]),
}).superRefine((c, ctx) => {
  const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
  if (c.agents === undefined) {
    if (c.harness === undefined) issue(['harness'], 'set either harness or agents');
    if (c.harness === 'copilot' && c.harnessVersion === undefined) {
      issue(['harnessVersion'], 'harnessVersion is required when harness is copilot (the exact Copilot CLI version you tested, e.g. 1.2.3)');
    }
    return;
  }
  if (c.harness !== undefined || c.harnessVersion !== undefined) {
    issue(['agents'], 'use either harness (with harnessVersion) or agents, not both');
  }
  const [a, ...rest] = c.agents;
  if (a === undefined || rest.length > 0) {
    issue(['agents'], 'agents must have exactly one entry');
    return;
  }
  const at = (key: keyof AgentEntry, message: string) => issue(['agents', 0, key], message);
  if (!AUTH_BY_HARNESS[a.harness].includes(a.auth)) at('auth', `auth ${a.auth} is not supported for harness ${a.harness}`);
  if (a.harness === 'copilot' && a.version === undefined) at('version', 'version is required for copilot (the exact Copilot CLI version you tested, e.g. 1.2.3)');
  if (a.harness === 'claude-code' && a.auth === 'openrouter-key' && !a.model?.startsWith('anthropic/')) {
    at('model', 'claude-code on OpenRouter runs Claude models only: set model to an anthropic/ id');
  }
  if (a.harness === 'copilot' && a.auth === 'openrouter-key' && a.model === undefined) at('model', 'model is required for openrouter-key');
  for (const key of ['baseUrl', 'secret'] as const) {
    if (a.auth === 'openai-compatible' && a[key] === undefined) at(key, `${key} is required for openai-compatible`);
    if (a.auth !== 'openai-compatible' && a[key] !== undefined) at(key, `${key} is only allowed with auth openai-compatible`);
  }
  if (a.auth === 'openai-compatible' && a.model === undefined) at('model', 'model is required for openai-compatible');
}).transform((c) => {
  // The refinement above guarantees that exactly one form is present.
  const legacy = (id: Harness): AgentEntry => ({
    harness: id,
    auth: id === 'copilot' ? 'copilot-licence' : 'anthropic-key',
    ...(c.harnessVersion === undefined ? {} : { version: c.harnessVersion }),
  });
  const agents: AgentEntry[] = c.agents ?? [legacy(c.harness!)];
  const { harness: id, version } = agents[0]!;
  return { ...c, agents, harness: id, harnessVersion: version };
});

export type ThirdPartyEntry = z.infer<typeof thirdPartyEntry>;
export type FactoryConfig = z.infer<typeof factoryConfigSchema>;
