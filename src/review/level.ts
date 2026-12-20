import type { FactoryConfig } from '../config/schema.js';

type Ai = FactoryConfig['aiReview'];

export type ReviewLevel = 'low' | 'balanced' | 'max';
export const REVIEW_LEVELS: readonly ReviewLevel[] = ['low', 'balanced', 'max'];

/** The second look's agent run may spend at most this much (USD). */
export const SECOND_LOOK_BUDGET_USD = 5;

/** True when factory.yaml sets `aiReview.level` or `aiReview.levels`. */
export function levelsInUse(ai: Ai): boolean {
  return ai.level !== undefined || ai.levels !== undefined;
}

/** The level of every review: `level`, else `max` for the old `depth: thorough`, else `balanced`. Config only. */
export function reviewLevel(ai: Ai): ReviewLevel {
  return ai.level ?? (ai.depth === 'thorough' ? 'max' : 'balanced');
}

/** The reviewer's model at a level: `levels[level].model`, else `aiReview.model`, else none. */
export function levelModel(ai: Ai, level: ReviewLevel): string | undefined {
  return ai.levels?.[level]?.model ?? ai.model;
}

/** The level whose model the second look uses: `secondLook.level`, else the level of the review. */
export function secondLookLevel(ai: Ai): ReviewLevel {
  return ai.secondLook?.level ?? reviewLevel(ai);
}

/** The record's `depth` for a level: `thorough` for `max`, else `balanced`. */
export function depthOf(level: ReviewLevel): 'balanced' | 'thorough' {
  return level === 'max' ? 'thorough' : 'balanced';
}
