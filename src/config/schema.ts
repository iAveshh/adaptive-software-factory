import { z } from 'zod';

export type Harness = 'claude-code' | 'copilot' | 'cursor';
export type Tier = 'low' | 'medium' | 'high';
export type Gate = 'spec' | 'plan' | 'deploy';

const harness = z.enum(['claude-code', 'copilot', 'cursor']);
const tier = z.enum(['low', 'medium', 'high']);
const gate = z.enum(['spec', 'plan', 'deploy']);

const thirdPartyEntry = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
  license: z.string().min(1),
  reviewedAt: z.string().min(1),
  source: z.string().min(1),
});

export const factoryConfigSchema = z.object({
  client: z.string().min(1),
  harness,
  stack: z.object({
    language: z.string().min(1),
    testCommand: z.string().min(1),
    buildCommand: z.string().min(1).optional(),
  }),
  codeHost: z.object({
    kind: z.literal('github'),
    defaultBranch: z.string().min(1),
  }),
  deploy: z.object({
    adapter: z.literal('command'),
    command: z.string().min(1),
    timeoutSeconds: z.number().int().positive().default(600),
    environment: z.string().min(1),
  }),
  tiers: z
    .object({
      default: tier.default('medium'),
      rules: z
        .array(
          z.object({
            tier,
            paths: z.array(z.string()).optional(),
            labels: z.array(z.string()).optional(),
          }),
        )
        .default([]),
    })
    .prefault({}),
  gates: z
    .object({
      low: z.array(gate).default(['spec']),
      medium: z.array(gate).default(['spec', 'plan', 'deploy']),
      high: z.array(gate).default(['spec', 'plan', 'deploy']),
    })
    .prefault({}),
  advisor: z
    .object({
      enabled: z.boolean().default(true),
      model: z.string().optional(),
    })
    .prefault({}),
  telemetry: z.object({ optIn: z.boolean().default(false) }).prefault({}),
  thirdParty: z.array(thirdPartyEntry).default([]),
});

export type ThirdPartyEntry = z.infer<typeof thirdPartyEntry>;
export type FactoryConfig = z.infer<typeof factoryConfigSchema>;
