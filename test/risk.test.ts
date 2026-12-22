import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config/load.js';
import type { FactoryConfig } from '../src/config/schema.js';
import { classifyRisk, raiseOnly } from '../src/risk/tier.js';
import { highRiskPaths } from '../src/install/risk.js';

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

describe('highRiskPaths', () => {
  it('finds the risky folders at any depth, shallowest first', () => {
    expect(highRiskPaths([
      'src/auth/login.ts', 'src/payments/card.ts', 'billing/a.py', 'db/migrations/001.sql', 'infra/main.tf', 'README.md',
    ])).toEqual(['billing/**', 'infra/**', 'db/migrations/**', 'src/auth/**', 'src/payments/**']);
    expect(highRiskPaths(['a/security/x', 'deploy/terraform/x'])).toEqual(['a/security/**', 'deploy/terraform/**']);
  });

  it('counts folders only, with the whole name', () => {
    expect(highRiskPaths(['auth', 'src/auth.ts', 'src/authors/a.ts', 'src/oauth/a.ts'])).toEqual([]);
  });

  it('skips test, vendor, build and node_modules folders', () => {
    expect(highRiskPaths([
      'test/auth/a.ts', 'tests/billing/a.py', 'src/__tests__/auth/a.ts', 'spec/payments/a.rb', 'testdata/auth/a', 'test/fixtures/security/a',
      'vendor/auth/a.go', 'node_modules/x/auth/a.js', 'build/auth/a', 'dist/billing/a.js',
    ])).toEqual([]);
    // Inside a risky folder, its tests are covered like the rest of it.
    expect(highRiskPaths(['auth/tests/a.ts'])).toEqual(['auth/**']);
  });

  it('covers a nested match by its parent, once', () => {
    expect(highRiskPaths(['auth/security/a.ts', 'auth/b.ts', 'auth/infra/c.ts'])).toEqual(['auth/**']);
  });

  it('ignores the case of a name and keeps the folder as written', () => {
    expect(highRiskPaths(['src/Auth/a.cs', 'Migrations/1.cs', 'Tests/Billing/a.cs'])).toEqual(['Migrations/**', 'src/Auth/**']);
  });

  it('gives at most six', () => {
    const files = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((x) => `${x}/auth/x.ts`);
    expect(highRiskPaths(files)).toHaveLength(6);
  });

  it('escapes glob characters, so a pattern matches its folder and no other', () => {
    for (const folder of ['app/[locale]/auth', '(shop)/payments', '!x/auth', 'a*b/billing', '{a,b}/infra', 'packages/@acme/auth', 'x+(y)/security', 'a?|b/auth']) {
      const [pattern] = highRiskPaths([`${folder}/a.ts`]);
      const c = cfg({ default: 'medium', rules: [{ tier: 'high', paths: [pattern!] }] });
      expect([pattern, classifyRisk(c, { changedPaths: [`${folder}/deep/b.ts`], labels: [] })]).toEqual([pattern, 'high']);
      expect(classifyRisk(c, { changedPaths: ['app/l/auth/b.ts', 'shop/payments/b.ts', 'aXb/billing/b.ts', 'a/infra/b.ts'], labels: [] })).toBe('medium');
    }
  });

  it('leaves out a folder whose name has a control character', () => {
    expect(highRiskPaths(['a\nb/auth/x.ts'])).toEqual([]);
  });
});
