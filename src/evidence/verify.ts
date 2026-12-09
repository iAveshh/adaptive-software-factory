import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Gate, Tier } from '../config/schema.js';
import type { EvidenceFolder } from './folder.js';
import { missingCheckpoints, requiredCheckpointsBefore } from '../checkpoints/checkpoints.js';
import type { DeployRecord } from '../deploy/adapter.js';

export function requiredEvidence(tier: Tier, gates: Gate[]): string[] {
  const out = ['meta.json', 'spec.md', 'plan.md', 'test-output.txt', 'review.md', 'cost.json', 'checkpoints.json'];
  if (tier !== 'low') out.push('security.md');
  if (gates.includes('deploy')) out.push('deploy.json');
  return out;
}

/** Returns file text, or undefined when absent, unreadable, or empty (0 bytes). */
function readNonEmpty(folder: EvidenceFolder, name: string): string | undefined {
  const p = join(folder.root, name);
  try {
    if (!existsSync(p) || statSync(p).size === 0) return undefined;
    return readFileSync(p, 'utf8');
  } catch {
    return undefined;
  }
}

/**
 * cost.json shape: `{ "costUsd": <finite number> }`. `{ "costUsd": null }`
 * (cost unknown) is treated as incomplete, as is any other shape.
 */
function costOk(text: string): boolean {
  try {
    const v = JSON.parse(text) as { costUsd?: unknown } | null;
    return typeof v?.costUsd === 'number' && Number.isFinite(v.costUsd);
  } catch {
    return false;
  }
}

export function verifyEvidence(
  folder: EvidenceFolder,
  tier: Tier,
  gates: Gate[],
  opts?: { exclude?: string[] },
): { complete: boolean; missing: string[] } {
  const exclude = new Set(opts?.exclude ?? []);
  const missing = new Set<string>();

  for (const name of requiredEvidence(tier, gates)) {
    if (exclude.has(name)) continue;
    const text = readNonEmpty(folder, name);
    if (text === undefined) {
      missing.add(name);
      continue;
    }
    if (name === 'cost.json' && !costOk(text)) missing.add(name);
    if (name === 'deploy.json') {
      try {
        const rec = JSON.parse(text) as Partial<DeployRecord> | null;
        if (rec?.success !== true) missing.add('deploy.json (failed)');
      } catch {
        missing.add('deploy.json (unreadable)');
      }
    }
  }

  if (!exclude.has('checkpoints.json') && readNonEmpty(folder, 'checkpoints.json') !== undefined) {
    try {
      for (const id of missingCheckpoints(folder, requiredCheckpointsBefore('done', tier))) {
        missing.add(`checkpoint:${id}`);
      }
    } catch {
      missing.add('checkpoints.json (unreadable)');
    }
  } else if (!exclude.has('checkpoints.json')) {
    for (const id of requiredCheckpointsBefore('done', tier)) missing.add(`checkpoint:${id}`);
  }

  const list = [...missing].sort();
  return { complete: list.length === 0, missing: list };
}
