import type { Stage } from '../gates/gates.js';

/** How the run job ended, as `needs.run.result` gives it to the restart job (`skipped` never reaches the decision). */
export type JobOutcome = 'success' | 'failure' | 'cancelled';

/**
 * Whether the restart job starts the next run of the change itself (workflow_dispatch). Only when the AI reviewer is on,
 * the run job succeeded, the review round is still open (`stage` is `ai-review` or `ai-fix`) and the loop stopped
 * because it ran out of iterations or of time. Never at a human wait, after a failed or cancelled job, or when off.
 */
export function shouldRestart(o: {
  stage: Stage; jobOutcome: JobOutcome; aiReviewEnabled: boolean; iterationsUsed: number; maxIterations: number; outOfTime?: boolean;
}): boolean {
  if (!o.aiReviewEnabled || o.jobOutcome !== 'success') return false;
  if (o.stage !== 'ai-review' && o.stage !== 'ai-fix') return false;
  return o.iterationsUsed >= o.maxIterations || o.outOfTime === true;
}

/** `gh` arguments of the restart: the factory workflow on the change's branch, with the change id as its input. */
export function dispatchArgs(change: string): string[] {
  return ['workflow', 'run', 'factory.yml', '-f', `change=${change}`, '--ref', `factory/${change}`];
}
