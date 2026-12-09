import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config/load.js';
import type { FactoryConfig } from '../src/config/schema.js';
import { classifyRisk, raiseOnly } from '../src/risk/tier.js';

const fixture = fileURLToPath(new URL('./fixtures/factory.valid.yaml', import.meta.url));

function cfg(tiers: FactoryConfig['tiers']): FactoryConfig {
  const base = loadConfig(fixture);
  return { ...base, tiers };
}

const rules: FactoryConfig['tiers']['rules'] = [
  { tier: 'high', paths: ['src/payments/**'] },
  { tier: 'low', labels: ['risk:low'] },
];

describe('classifyRisk', () => {
  it('path rule matches', () => {
    const c = cfg({ default: 'medium', rules });
    expect(classifyRisk(c, { changedPaths: ['src/payments/a.ts'], labels: [] })).toBe('high');
  });
  it('label rule matches', () => {
    const c = cfg({ default: 'medium', rules });
    expect(classifyRisk(c, { changedPaths: ['README.md'], labels: ['risk:low'] })).toBe('low');
  });
  it('highest wins', () => {
    const c = cfg({ default: 'medium', rules });
    expect(classifyRisk(c, { changedPaths: ['src/payments/a.ts'], labels: ['risk:low'] })).toBe('high');
  });
  it('falls back to default when nothing matches', () => {
    const c = cfg({ default: 'medium', rules });
    expect(classifyRisk(c, { changedPaths: ['docs/x.md'], labels: ['other'] })).toBe('medium');
  });
  it('empty facts give default', () => {
    const c = cfg({ default: 'medium', rules });
    expect(classifyRisk(c, { changedPaths: [], labels: [] })).toBe('medium');
  });
});

describe('classifyRisk edge cases', () => {
  it('a rule with neither paths nor labels never matches', () => {
    const c = cfg({ default: 'medium', rules: [{ tier: 'high' }] });
    expect(classifyRisk(c, { changedPaths: ['a.ts'], labels: ['x'] })).toBe('medium');
  });
  it('dotfile paths match dot globs', () => {
    const c = cfg({ default: 'medium', rules: [{ tier: 'high', paths: ['.github/**'] }] });
    expect(classifyRisk(c, { changedPaths: ['.github/workflows/x.yml'], labels: [] })).toBe('high');
  });
  it('nested globs match', () => {
    const c = cfg({ default: 'medium', rules: [{ tier: 'high', paths: ['src/**/secrets/*.ts'] }] });
    expect(classifyRisk(c, { changedPaths: ['src/a/b/secrets/k.ts'], labels: [] })).toBe('high');
  });
  it('returns tiers.default low when nothing matches', () => {
    const c = cfg({ default: 'low', rules });
    expect(classifyRisk(c, { changedPaths: ['docs/x.md'], labels: [] })).toBe('low');
  });
});

describe('raiseOnly', () => {
  it('returns the higher tier', () => {
    expect(raiseOnly('high', 'low')).toBe('high');
    expect(raiseOnly('low', 'medium')).toBe('medium');
  });
});
