import { missingCheckpoints, requiredCheckpointsBefore } from '../checkpoints/checkpoints.js';
import type { EvidenceFolder } from '../evidence/folder.js';
import { tierFromMeta, UsageError } from './context.js';

/** Missing `checkpoint:<id>` items required before `stage`, using the tier recorded in meta.json. */
export function missingBefore(stage: unknown, folder: EvidenceFolder): string[] {
  if (stage !== 'plan' && stage !== 'build' && stage !== 'done' && stage !== 'deploy') {
    throw new UsageError('--before must be plan, build, done or deploy');
  }
  return missingCheckpoints(folder, requiredCheckpointsBefore(stage, tierFromMeta(folder))).map((id) => `checkpoint:${id}`);
}
