import picomatch from 'picomatch';
import type { FactoryConfig, Tier } from '../config/schema.js';

export interface ChangeFacts {
  changedPaths: string[];
  labels: string[];
}

const ORDER: Record<Tier, number> = { low: 0, medium: 1, high: 2 };

export function raiseOnly(current: Tier, requested: Tier): Tier {
  return ORDER[requested] > ORDER[current] ? requested : current;
}

export function classifyRisk(config: FactoryConfig, facts: ChangeFacts): Tier {
  let result: Tier | undefined;
  for (const rule of config.tiers.rules) {
    const pathHit =
      rule.paths !== undefined &&
      rule.paths.length > 0 &&
      facts.changedPaths.some((p) => picomatch.isMatch(p, rule.paths!, { dot: true }));
    const labelHit = rule.labels?.some((l) => facts.labels.includes(l)) ?? false;
    if (pathHit || labelHit) {
      result = result === undefined ? rule.tier : raiseOnly(result, rule.tier);
    }
  }
  return result ?? config.tiers.default;
}
