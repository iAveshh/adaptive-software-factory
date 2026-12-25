import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { zforgeConfigSchema } from '../src/config/schema.js';
import { envVarName, RESERVED_RESOURCE_NAMES, RESERVED_VARIABLES } from '../src/env/names.js';

const D = `sha256:${'a'.repeat(64)}`;
const base = { client: 'c', harness: 'claude-code', stack: { language: 'ts', testCommand: 'npm test' }, codeHost: { kind: 'github', defaultBranch: 'main' }, deploy: { adapter: 'command', command: 'echo', environment: 'staging' } };
const parse = (environments: unknown) => zforgeConfigSchema.safeParse({ ...base, environments });
const messages = (r: ReturnType<typeof parse>) => (r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));

describe('environments in zforge.yaml', () => {
  it('accepts a local container resource', () => {
    const r = parse({ resources: { db: { local: { pack: 'container@1', image: `postgres:16.4@${D}`, port: 5432, env: { POSTGRES_PASSWORD: 'postgres' } } } } });
    expect(r.success).toBe(true);
  });
  it('a config without environments has no environments key', () => {
    expect('environments' in zforgeConfigSchema.parse(base)).toBe(false);
  });
  it('refuses a value with an Actions expression, a newline or a control character', () => {
    for (const bad of ['${{ secrets.X }}', 'a\nb', 'a\u0007b']) {
      expect(messages(parse({ resources: { db: { local: { pack: 'container@1', env: { A: bad } } } } })).join()).toMatch(/resources\.db\.local/);
    }
  });
  it('refuses a bad name, a bad pack reference and a reserved name', () => {
    expect(parse({ resources: { Db: { local: { pack: 'container@1' } } } }).success).toBe(false);
    expect(parse({ resources: { db: { local: { pack: 'container' } } } }).success).toBe(false);
    for (const n of ['ticket', 'state', 'change', 'config']) expect(messages(parse({ resources: { [n]: { local: { pack: 'container@1' } } } })).join()).toContain('reserved');
  });
  it('refuses resource and need names whose first - segment is reserved (forwardedEnv drops ZFORGE_TICKET_*)', () => {
    for (const n of ['ticket-db', 'status-api', 'env-x']) {
      expect(messages(parse({ resources: { [n]: { local: { pack: 'container@1' } } } })).join(), n).toContain('reserved');
      expect(messages(parse({ profile: 'p', profileSha256: 'a'.repeat(64), needs: { [n]: { type: 'postgres' } } })).join(), n).toContain('reserved');
    }
    expect(parse({ resources: { 'my-ticket': { local: { pack: 'container@1' } } } }).success).toBe(true);
  });
  it('refuses keys of levels that are not built, naming why', () => {
    expect(messages(parse({ resources: { db: { local: { pack: 'container@1' }, sandbox: { pack: 'neon-branch@1' } } } })).join()).toMatch(/sandbox/);
    for (const k of ['identities', 'allow', 'ledger', 'production', 'policies', 'sandbox', 'iacPaths']) {
      expect(messages(parse({ [k]: {}, resources: {} })).join()).toContain(`environments.${k} is not supported yet`);
    }
  });
  it('envVarName upper-cases and turns - into _', () => {
    expect(envVarName('worker-vm', 'host')).toBe('ZFORGE_WORKER_VM_HOST');
  });
  it('a resource called app is allowed: zforge has no ZFORGE_APP_* variable', () => {
    expect(messages(parse({ resources: { app: { local: { pack: 'container@1' } } } }))).toEqual([]);
  });
  it('a resource called github is allowed: only the variables of zforge\'s GitHub App are zforge\'s', () => {
    for (const n of ['github', 'github-db']) expect(messages(parse({ resources: { [n]: { local: { pack: 'container@1' } } } })), n).toEqual([]);
  });
  it('every ZFORGE_<A>_<B> variable zforge itself uses starts with a reserved name, or is reserved as a whole', () => {
    const src = execFileSync('grep', ['-rhoE', 'ZFORGE_[A-Z0-9]+_[A-Z0-9_]+', 'src', '--include=*.ts', '--include=*.tsx', '--exclude-dir=env'], { encoding: 'utf8' });
    const firsts = new Set(src.split('\n').filter((v) => v !== '' && !RESERVED_VARIABLES.includes(v)).map((v) => v.split('_')[1]!.toLowerCase()));
    for (const f of firsts) expect(RESERVED_RESOURCE_NAMES, f).toContain(f);
  });
});
