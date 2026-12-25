import picomatch from 'picomatch';
import type { ZforgeConfig, Tier } from '../config/schema.js';

export interface ChangeFacts {
  changedPaths: string[];
  labels: string[];
}

const ORDER: Record<Tier, number> = { low: 0, medium: 1, high: 2 };

export function raiseOnly(current: Tier, requested: Tier): Tier {
  return ORDER[requested] > ORDER[current] ? requested : current;
}

export function classifyRisk(config: ZforgeConfig, facts: Omit<ChangeFacts, 'changedPaths'> & { changedPaths: string[] | null }): Tier {
  // The changed paths cannot all be read: a high-risk one may be among the rest.
  const { changedPaths } = facts;
  if (changedPaths === null) return 'high';
  let result: Tier | undefined;
  for (const rule of config.tiers.rules) {
    const paths = rule.paths ?? [];
    const pathHit =
      paths.length > 0 && changedPaths.some((p) => picomatch.isMatch(p, paths, { dot: true }));
    const labelHit = rule.labels?.some((l) => facts.labels.includes(l)) ?? false;
    if (pathHit || labelHit) {
      result = result === undefined ? rule.tier : raiseOnly(result, rule.tier);
    }
  }
  return result ?? config.tiers.default;
}
