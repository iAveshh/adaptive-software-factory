import type { FactoryConfig, Gate, Tier } from '../config/schema.js';

export interface Approval {
  gate: 'spec' | 'plan';
  actor: string;
  /** ISO timestamp of the approval; compared against the artifact's updatedAt. */
  at?: string;
}

export interface RunFacts {
  specDrafted: boolean;
  planDrafted: boolean;
  built: boolean;
  verified: boolean;
  deployed: boolean;
  /** ISO time the spec/plan was last (re)drafted; approvals older than this are stale. */
  specUpdatedAt?: string;
  planUpdatedAt?: string;
}

export const STAGES = [
  'draft-spec',
  'await-spec-approval',
  'draft-plan',
  'await-plan-approval',
  'build',
  'verify',
  'deploy',
  'done',
] as const;
export type Stage = (typeof STAGES)[number];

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
  const bots = new Set(botActors.map((b) => b.toLowerCase()));
  const approved = (gate: 'spec' | 'plan'): boolean => {
    const updatedAt = gate === 'spec' ? facts.specUpdatedAt : facts.planUpdatedAt;
    return approvals.some((a) => {
      if (a.gate !== gate || bots.has(a.actor.toLowerCase())) return false;
      if (updatedAt === undefined) return true;
      // Fail closed: an approval with no timestamp cannot prove it post-dates the redraft.
      return a.at !== undefined && Date.parse(a.at) >= Date.parse(updatedAt);
    });
  };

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
