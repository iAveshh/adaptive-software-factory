import type { FactoryConfig, Gate, Tier } from '../config/schema.js';

export interface Approval {
  gate: 'spec' | 'plan';
  actor: string;
}

export interface RunFacts {
  specDrafted: boolean;
  planDrafted: boolean;
  built: boolean;
  verified: boolean;
  deployed: boolean;
}

export type Stage =
  | 'draft-spec'
  | 'await-spec-approval'
  | 'draft-plan'
  | 'await-plan-approval'
  | 'build'
  | 'verify'
  | 'deploy'
  | 'done';

export function requiredGates(config: FactoryConfig, tier: Tier): Gate[] {
  return [...config.gates[tier]];
}

export function humanReviewerRequired(tier: Tier): boolean {
  return tier === 'high';
}

export function nextStage(
  required: Gate[],
  approvals: Approval[],
  botActors: string[],
  facts: RunFacts,
): Stage {
  const approved = (gate: 'spec' | 'plan'): boolean =>
    approvals.some((a) => a.gate === gate && !botActors.includes(a.actor));

  if (!facts.specDrafted) return 'draft-spec';
  if (required.includes('spec') && !approved('spec')) return 'await-spec-approval';
  if (!facts.planDrafted) return 'draft-plan';
  if (required.includes('plan') && !approved('plan')) return 'await-plan-approval';
  if (!facts.built) return 'build';
  if (!facts.verified) return 'verify';
  // The deploy gate is enforced by the CI environment protection rule.
  if (required.includes('deploy') && !facts.deployed) return 'deploy';
  return 'done';
}
