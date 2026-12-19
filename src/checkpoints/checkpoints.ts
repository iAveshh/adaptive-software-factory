import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Tier } from '../config/schema.js';
import { writeEvidence, type EvidenceFolder } from '../evidence/folder.js';
import { scrubSecrets } from '../evidence/scrub.js';

export const CHECKPOINT_IDS = ['pre-design', 'post-plan', 'stuck', 'pre-done', 'pre-deploy'] as const;
export type CheckpointId = (typeof CHECKPOINT_IDS)[number];

export interface CheckpointRecord {
  id: CheckpointId;
  source: 'advisor' | 'reviewer-subagent';
  advisorError?: string;
  summary: string;
  at: string;
}

const FILE = 'checkpoints.json';

export function requiredCheckpointsBefore(
  stage: 'plan' | 'build' | 'done' | 'deploy',
  tier: Tier,
): CheckpointId[] {
  const out: CheckpointId[] = ['pre-design'];
  if (stage === 'plan') return out;
  if (tier !== 'low') out.push('post-plan');
  if (stage === 'build') return out;
  out.push('pre-done');
  if (stage === 'done') return out;
  out.push('pre-deploy');
  return out;
}

function load(folder: EvidenceFolder): CheckpointRecord[] {
  const path = join(folder.root, FILE);
  if (!existsSync(path)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new Error(`Corrupt ${FILE} at ${path}: ${(e as Error).message}`);
  }
  if (!Array.isArray(parsed)) throw new Error(`${FILE} at ${path} is not an array`);
  return parsed as CheckpointRecord[];
}

// Read-modify-write: assumes checkpoints are recorded sequentially (one CI job at a time).
export function recordCheckpoint(folder: EvidenceFolder, rec: CheckpointRecord): void {
  const records = load(folder);
  records.push({ ...rec, summary: scrubSecrets(rec.summary) });
  writeEvidence(folder, FILE, JSON.stringify(records, null, 2));
}

/** Removes every record of `id` (trusted: before a verify run, see `checkpoint drop`). True when there was one. */
export function dropCheckpoint(folder: EvidenceFolder, id: CheckpointId): boolean {
  const records = load(folder);
  const kept = records.filter((r) => r?.id !== id);
  if (kept.length === records.length) return false;
  writeEvidence(folder, FILE, JSON.stringify(kept, null, 2));
  return true;
}

/** An advisor record with advisorError is a failure, never a satisfaction. */
function satisfies(r: CheckpointRecord): boolean {
  return r.source === 'reviewer-subagent' || (r.source === 'advisor' && r.advisorError === undefined);
}

export function missingCheckpoints(folder: EvidenceFolder, required: CheckpointId[]): CheckpointId[] {
  const done = new Set(load(folder).filter(satisfies).map((r) => r.id));
  return required.filter((id) => !done.has(id));
}

export function fallbackNeeded(rec: CheckpointRecord): boolean {
  return rec.source === 'advisor' && rec.advisorError !== undefined;
}
