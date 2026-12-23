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
    ])).toEqual(['billing/**', 'src/auth/**', 'src/payments/**', '**/migrations/**', 'infra/**', '**/*.tf']);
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
    expect(highRiskPaths(['src/Auth/a.cs', 'Migrations/1.cs', 'Tests/Billing/a.cs'])).toEqual(['src/Auth/**', '**/Migrations/**']);
  });

  it('skips folders for docs, examples, pictures, mocks, end-to-end tests and other people\'s code', () => {
    expect(highRiskPaths([
      'e2e/auth/a.ts', 'cypress/auth/a.ts', '__mocks__/auth/a.ts', 'third_party/x/auth/a.go', 'target/classes/security/A.class', 'out/auth/a', 'coverage/auth/a',
      'docs/security/a.md', 'examples/auth/a.go', 'config/locales/auth/en.yml', 'images/payments/a.png', 'icons/billing/a.svg',
    ])).toEqual([]);
  });

  it('takes pictures and build output for code below the top of the project or of a package', () => {
    for (const name of ['images', 'icons', 'coverage', 'out', 'target']) {
      expect(highRiskPaths([`services/${name}/src/auth/a.ts`])).toEqual([`services/${name}/src/auth/**`]);
      expect(highRiskPaths([`src/${name}/billing/a.ts`])).toEqual([`src/${name}/billing/**`]);
      expect(highRiskPaths([`packages/a/${name}/auth/a`, 'packages/a/package.json'])).toEqual([]);
      expect(highRiskPaths([`m/${name}/auth/a`, 'm/pom.xml'])).toEqual([]);
      expect(highRiskPaths([`src/${name}/main.tf`])).toEqual(['**/*.tf']);
    }
  });

  it('gives one pattern for all migrations, also the ones of Rails', () => {
    expect(highRiskPaths(['services/a/migrations/1.sql', 'services/b/migrations/1.sql', 'db/migrate/1.rb', 'engines/x/db/migrate/2.rb'])).toEqual(['**/migrations/**', '**/db/migrate/**']);
    expect(highRiskPaths(['src/migrate/a.ts'])).toEqual([]);
    const c = cfg({ default: 'medium', rules: [{ tier: 'high', paths: ['**/db/migrate/**', '**/migrations/**'] }] });
    for (const file of ['db/migrate/1.rb', 'a/b/db/migrate/c/1.rb', 'migrations/1.sql', 'a/migrations/1.sql']) expect(classifyRisk(c, { changedPaths: [file], labels: [] })).toBe('high');
  });

  it('puts auth, payments, billing and security before migrations and infrastructure', () => {
    expect(highRiskPaths([
      'infra/a.tf', 'a/terraform/a.tf', 'b/terraform/a.tf', 'c/terraform/a.tf', 'd/terraform/a.tf', 'e/terraform/a.tf', 'db/migrate/1.rb', 'x/migrations/1.sql',
      'apps/users/auth/a.py', 'apps/core/services/payments/a.py',
    ])).toEqual(['apps/users/auth/**', 'apps/core/services/payments/**', '**/migrations/**', '**/db/migrate/**', 'infra/**', '**/*.tf']);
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

describe('highRiskPaths: Terraform', () => {
  it('suggests **/*.tf when the project has .tf files, also when there are six folders already', () => {
    expect(highRiskPaths(['main.tf', 'README.md'])).toEqual(['**/*.tf']);
    expect(highRiskPaths(['vendor/x/a.tf', 'docs/b.tf'])).toEqual([]);
    const many = highRiskPaths(['a/auth/x', 'b/auth/x', 'c/auth/x', 'd/auth/x', 'e/auth/x', 'f/auth/x', 'modules/net.tf']);
    expect(many).toHaveLength(6);
    expect(many.at(-1)).toBe('**/*.tf');
  });
});
