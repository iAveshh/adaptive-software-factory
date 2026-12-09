import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Gate, Tier } from '../config/schema.js';
import type { EvidenceFolder } from './folder.js';
import { missingCheckpoints, requiredCheckpointsBefore } from '../checkpoints/checkpoints.js';
import type { DeployRecord } from '../deploy/adapter.js';

const RANK: Record<Tier, number> = { low: 0, medium: 1, high: 2 };

export function requiredEvidence(tier: Tier, gates: Gate[]): string[] {
  const out = ['meta.json', 'spec.md', 'plan.md', 'test-output.txt', 'test-result.json', 'review.md', 'cost.json', 'checkpoints.json'];
  if (tier !== 'low') out.push('security.md');
  if (gates.includes('deploy')) out.push('deploy.json');
  return out;
}

/** Returns file text, or undefined when absent, unreadable, or empty (0 bytes). */
function readNonEmpty(folder: EvidenceFolder, name: string): string | undefined {
  const p = join(folder.root, name);
  try {
    if (!existsSync(p) || statSync(p).size === 0) return undefined;
    const text = readFileSync(p, 'utf8');
    return text.trim() === '' ? undefined : text;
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
    return typeof v?.costUsd === 'number' && Number.isFinite(v.costUsd) && v.costUsd >= 0;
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
  for (const n of exclude) {
    if (n !== 'deploy.json') throw new Error(`verifyEvidence: only 'deploy.json' may be excluded, got '${n}'`);
  }
  const missing = new Set<string>();

  // Never trust the caller's tier alone: meta.json records the tier the change
  // was created with. Verify against the stricter of the two.
  let allGates: Gate[] = gates;
  const metaText = readNonEmpty(folder, 'meta.json');
  if (metaText !== undefined) {
    let metaTier: Tier | undefined;
    try {
      const parsed = JSON.parse(metaText) as { tier?: unknown; gates?: unknown } | null;
      const t = parsed?.tier;
      const g = parsed?.gates;
      if (g !== undefined) {
        const valid = (x: unknown): x is Gate => x === 'spec' || x === 'plan' || x === 'deploy';
        if (!Array.isArray(g) || !g.every(valid)) {
          metaTier = undefined;
          throw new Error('malformed meta.gates'); // fail closed: reported as unreadable below
        }
        // Gates recorded at init can never be dropped by the caller: require the union.
        if (g.some((x) => !gates.includes(x))) missing.add('meta.json (gates mismatch)');
        allGates = [...new Set([...gates, ...g])];
      }
      if (t === 'low' || t === 'medium' || t === 'high') metaTier = t;
    } catch {
      /* fall through */
    }
    if (metaTier === undefined) {
      missing.add('meta.json (unreadable)');
    } else if (metaTier !== tier) {
      missing.add('meta.json (tier mismatch)');
      if (RANK[metaTier] > RANK[tier]) tier = metaTier;
    }
  }

  for (const name of requiredEvidence(tier, allGates)) {
    if (exclude.has(name)) continue;
    const text = readNonEmpty(folder, name);
    if (text === undefined) {
      missing.add(name);
      continue;
    }
    if (name === 'cost.json' && !costOk(text)) missing.add(name);
    if (name === 'test-result.json') {
      // Written only by the trusted `run-tests`: the test (and build) command must have exited 0.
      try {
        const rec = JSON.parse(text) as { exitCode?: unknown } | null;
        if (rec?.exitCode !== 0) missing.add('test-result.json (failed)');
      } catch {
        missing.add('test-result.json (unreadable)');
      }
    }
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
