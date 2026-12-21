import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadProfile, expandNeeds } from '../src/env/profile.js';
import { imageEntryKey, resolveEnvironments } from '../src/env/resolve.js';
import { environmentsSchema } from '../src/env/schema.js';

const D = `sha256:${'a'.repeat(64)}`;
const src = { catalogDir: 'core/packs', clientDir: null };
const PROFILE = `name: local-only
version: 1.0.0
types:
  postgres:
    local:
      pack: container@1
      image: postgres:16.4@${D}
      port: 5432
      env: { POSTGRES_PASSWORD: postgres }
      health: pg_isready -U postgres
      outputs: { url: "postgres://postgres:postgres@localhost:{port}/postgres" }
`;
const sha = (t: string): string => createHash('sha256').update(t).digest('hex');
const write = (text: string, name = 'local-only'): string => {
  const dir = mkdtempSync(join(tmpdir(), 'prof-'));
  mkdirSync(join(dir, 'factory-packs', 'profiles'), { recursive: true });
  const p = join(dir, 'factory-packs', 'profiles', `${name}.yaml`);
  writeFileSync(p, text);
  return p;
};
const cfg = (o: Record<string, unknown>) => environmentsSchema.safeParse(o);
const msgs = (r: ReturnType<typeof cfg>): string => (r.success ? '' : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n'));

describe('needs and profiles', () => {
  it('expands a need through the profile', () => {
    const p = loadProfile(write(PROFILE), sha(PROFILE));
    const env = environmentsSchema.parse({ profile: 'local-only', profileSha256: sha(PROFILE), needs: { db: { type: 'postgres' } } });
    const x = expandNeeds(env, p);
    expect(Object.keys(x)).toEqual(['db']);
    expect(x['db']!.local.pack).toBe('container@1');
    const r = resolveEnvironments(env, src, p);
    expect(r.vars['FACTORY_DB_URL']).toBe('postgres://postgres:postgres@localhost:5432/postgres');
    expect(r.services.map((s) => s.id)).toEqual(['fx-db']);
  });
  it('a need whose type the profile lacks', () => {
    const p = loadProfile(write(PROFILE), sha(PROFILE));
    const env = environmentsSchema.parse({ profile: 'local-only', profileSha256: sha(PROFILE), needs: { db: { type: 'oracle' } } });
    expect(() => expandNeeds(env, p)).toThrow(/db: the profile local-only has no type oracle \(it has: postgres\)/);
  });
  it('a name in both needs and resources is refused, not merged', () => {
    const r = cfg({ profile: 'p', profileSha256: 'a'.repeat(64), needs: { db: { type: 'postgres' } }, resources: { db: { local: { pack: 'azurite@1' } } } });
    expect(msgs(r)).toContain('environments: db is in both needs and resources; it is refused, not merged');
  });
  it('needs without a profile, or half a profile pin, is refused', () => {
    expect(msgs(cfg({ needs: { db: { type: 'postgres' } } }))).toMatch(/needs need a profile/);
    expect(msgs(cfg({ profile: 'p', needs: {} }))).toMatch(/profile needs profileSha256/);
    expect(msgs(cfg({ profileSha256: 'a'.repeat(64) }))).toMatch(/profileSha256 needs profile/);
  });
  it('loadProfile refuses changed bytes', () => {
    expect(() => loadProfile(write(PROFILE + '# x\n'), sha(PROFILE))).toThrow(/factory-packs\/profiles\/local-only\.yaml does not match environments\.profileSha256/);
  });
  it('a profile with identities or a sandbox level is refused', () => {
    const a = PROFILE + 'identities: {}\n';
    expect(() => loadProfile(write(a), sha(a))).toThrow(/identities is not supported yet/);
    const b = PROFILE.replace('    local:', '    sandbox: {}\n    local:');
    expect(() => loadProfile(write(b), sha(b))).toThrow(/sandbox is not supported yet/);
  });
  it('a need with size is refused', () => {
    expect(msgs(cfg({ profile: 'p', profileSha256: 'a'.repeat(64), needs: { db: { type: 'postgres', size: 'small' } } }))).toContain('needs.db.size is not supported yet');
  });
  it('a reserved need name is refused', () => {
    expect(msgs(cfg({ profile: 'p', profileSha256: 'a'.repeat(64), needs: { ticket: { type: 'postgres' } } }))).toContain('reserved');
  });
  it('a profile text with an Actions expression is refused', () => {
    const a = PROFILE.replace('postgres }', '"${{ secrets.X }}" }');
    expect(() => loadProfile(write(a), sha(a))).toThrow(/Actions expression/);
  });
  it('a need in the profile resolves into the same collision checks as a resource', () => {
    const p = loadProfile(write(PROFILE), sha(PROFILE));
    const env = environmentsSchema.parse({ profile: 'local-only', profileSha256: sha(PROFILE), needs: { a: { type: 'postgres' }, b: { type: 'postgres' } } });
    expect(() => resolveEnvironments(env, src, p)).toThrow(/host port 5432 is used by a and b/);
  });
});

describe('shipped profiles', () => {
  const TYPES: Record<string, string[]> = { 'local-only': ['postgres', 'redis', 'azure-blob', 's3', 'pubsub'], 'aws-standard': ['postgres', 'redis', 's3', 'sqs'] };
  for (const [name, types] of Object.entries(TYPES)) {
    const file = `core/profiles/${name}.yaml`;
    it(`${name} loads and resolves every type`, () => {
      const p = loadProfile(file, createHash('sha256').update(readFileSync(file)).digest('hex'));
      expect(Object.keys(p.types).sort()).toEqual([...types].sort());
      for (const t of types) {
        const env = environmentsSchema.parse({ profile: name, profileSha256: 'a'.repeat(64), needs: { n: { type: t } } });
        const r = resolveEnvironments(env, src, p);
        expect(Object.keys(r.vars).length, t).toBeGreaterThan(0);
        expect(r.services.length + r.steps.length, t).toBeGreaterThan(0);
      }
    });
  }
  it('every image of core/profiles is in third-party.json', () => {
    const reg = JSON.parse(readFileSync('third-party.json', 'utf8')) as { name: string; version: string }[];
    for (const name of Object.keys(TYPES)) {
      const p = loadProfile(`core/profiles/${name}.yaml`, createHash('sha256').update(readFileSync(`core/profiles/${name}.yaml`)).digest('hex'));
      for (const t of Object.values(p.types)) {
        const image = t.local['image'];
        if (typeof image !== 'string') continue;
        const { name: n, version } = imageEntryKey(image);
        expect(reg.some((x) => x.name === n && x.version === version), image).toBe(true);
      }
    }
  });
});
