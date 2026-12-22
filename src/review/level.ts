import type { FactoryConfig, Tier } from '../config/schema.js';

type Ai = FactoryConfig['aiReview'];

export type ReviewLevel = 'low' | 'balanced' | 'max';
export const REVIEW_LEVELS: readonly ReviewLevel[] = ['low', 'balanced', 'max'];

/** The second look's agent run may spend at most this much (USD). */
export const SECOND_LOOK_BUDGET_USD = 5;

/** True when factory.yaml sets `aiReview.levelByTier` (also when empty). */
export function tierLevelInUse(ai: Ai): boolean {
  return ai.levelByTier !== undefined;
}

/** True when factory.yaml sets `aiReview.level`, `aiReview.levels` or `aiReview.levelByTier`. */
export function levelsInUse(ai: Ai): boolean {
  return ai.level !== undefined || ai.levels !== undefined || tierLevelInUse(ai);
}

/** The level of a change: `levelByTier[tier]` when a tier is given, else `level`, else `max` for the old `depth: thorough`, else `balanced`. Config and a trusted tier only. */
export function reviewLevel(ai: Ai, tier?: Tier): ReviewLevel {
  return (tier === undefined ? undefined : ai.levelByTier?.[tier]) ?? ai.level ?? (ai.depth === 'thorough' ? 'max' : 'balanced');
}

/** The reviewer's model at a level: `levels[level].model`, else `aiReview.model`, else none. */
export function levelModel(ai: Ai, level: ReviewLevel): string | undefined {
  return ai.levels?.[level]?.model ?? ai.model;
}

/** The level whose model the second look uses: `secondLook.level`, else the level of the review. */
export function secondLookLevel(ai: Ai, tier?: Tier): ReviewLevel {
  return ai.secondLook?.level ?? reviewLevel(ai, tier);
}

/**
 * The model a run of `stage` gets from factory.yaml: for `ai-review` and `second-look` the model of its review level
 * (else `aiReview.model`), else the harness's agent entry's. Undefined: no model is passed.
 */
export function runModel(cfg: FactoryConfig, harness: string, stage: string, tier?: Tier): string | undefined {
  const level = stage === 'ai-review' ? reviewLevel(cfg.aiReview, tier) : stage === 'second-look' ? secondLookLevel(cfg.aiReview, tier) : undefined;
  return (level === undefined ? undefined : levelModel(cfg.aiReview, level)) ?? cfg.agents?.find((a) => a.harness === harness)?.model;
}

/** As `runModel`, for a member's `factory run` without `--model`: `localModel` comes before the agent entry's. */
export function localRunModel(cfg: FactoryConfig, harness: string, stage: string, tier?: Tier): string | undefined {
  const level = stage === 'ai-review' ? reviewLevel(cfg.aiReview, tier) : stage === 'second-look' ? secondLookLevel(cfg.aiReview, tier) : undefined;
  return (level === undefined ? undefined : levelModel(cfg.aiReview, level)) ?? cfg.localModel ?? cfg.agents.find((a) => a.harness === harness)?.model;
}

/** The record's `depth` for a level: `thorough` for `max`, else `balanced`. */
export function depthOf(level: ReviewLevel): 'balanced' | 'thorough' {
  return level === 'max' ? 'thorough' : 'balanced';
}
