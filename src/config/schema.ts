import { z } from 'zod';

export type Harness = 'claude-code' | 'copilot' | 'cursor';
export type Tier = 'low' | 'medium' | 'high';
export type Gate = 'spec' | 'plan' | 'deploy';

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

export const factoryConfigSchema = z.strictObject({
  client: z.string().min(1),
  harness,
  /** Exact CLI version the CI installs. Required for copilot; optional and ignored for claude-code (its pin is an adapter constant). */
  harnessVersion: z.string().regex(EXACT_SEMVER, 'must be an exact semver version such as 1.2.3 (no ranges, no v prefix)').optional(),
  stack: z.strictObject({
    language: z.string().min(1),
    testCommand: z.string().min(1),
    buildCommand: z.string().min(1).optional(),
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
  telemetry: z.strictObject({ optIn: z.boolean().default(false) }).prefault({}),
  thirdParty: z.array(thirdPartyEntry).default([]),
}).superRefine((c, ctx) => {
  if (c.harness === 'copilot' && c.harnessVersion === undefined) {
    ctx.addIssue({ code: 'custom', path: ['harnessVersion'], message: 'harnessVersion is required when harness is copilot (the exact Copilot CLI version you tested, e.g. 1.2.3)' });
  }
});

export type ThirdPartyEntry = z.infer<typeof thirdPartyEntry>;
export type FactoryConfig = z.infer<typeof factoryConfigSchema>;
