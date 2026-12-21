// Local resources (environments), executed: the rendered workflow's steps run against stand-ins. No container is started
// (the services are GitHub's job); these tests prove the variables, the prompt and the fingerprint stop.
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { usePipelineBundle, ISSUE, LABELED, pipeline, sh, toVerified } from './helpers/workflow-exec-pipeline.js';
import type { Pipe } from './helpers/workflow-exec-pipeline.js';

usePipelineBundle();

const D = `sha256:${'a'.repeat(64)}`;
const ENVIRONMENTS = `environments:
  resources:
    db:
      local:
        pack: container@1
        image: postgres:16.4@${D}
        port: 5432
        env: { POSTGRES_PASSWORD: postgres }
        health: pg_isready -U postgres
        outputs: { url: "postgres://postgres:postgres@localhost:{port}/postgres" }
`;
const URL = 'postgres://postgres:postgres@localhost:5432/postgres';
const trustedDumps = (p: Pipe): Record<string, string>[] =>
  sh(p.dir, 'ls test-env-*.json 2>/dev/null || true').split('\n').filter(Boolean)
    .map((d) => JSON.parse(readFileSync(join(p.dir, d), 'utf8')) as Record<string, string>)
    .filter((e) => (e['HOME'] ?? '').includes('factory-tests-'));

describe('local resources (environments), executed', { timeout: 600_000 }, () => {
  it('the trusted tests and the agent see the variables; the token stays out', () => {
    const p = pipeline('env-vars', { environments: ENVIRONMENTS });
    const j = toVerified(p);
    expect(j.rc, j.out).toBe(0);
    const dumps = trustedDumps(p);
    expect(dumps.length).toBeGreaterThanOrEqual(2);
    for (const e of dumps) {
      expect(e['FACTORY_DB_URL']).toBe(URL);
      expect(e['FACTORY_DB_HOST']).toBe('localhost');
      expect(e['FACTORY_DB_PORT']).toBe('5432');
      expect(e['FACTORY_ENV_NAMES']).toBeUndefined();
      expect(JSON.stringify(e)).not.toMatch(/ghs_jobtoken|sk-ant-apikey|dep-secret-value/);
    }
    expect(readFileSync(`${p.log}.agentenv-draft-spec`, 'utf8')).toContain(`FACTORY_DB_URL=${URL}`);
  });

  it('the prompt names the variables', () => {
    const p = pipeline('env-prompt', { environments: ENVIRONMENTS });
    expect(p.job('run', ISSUE).rc).toBe(0);
    expect(readFileSync(`${p.log}.prompt-draft-spec`, 'utf8')).toContain('Local services: the tests run with these variables set: FACTORY_DB_HOST, FACTORY_DB_PORT, FACTORY_DB_URL.');
  });

  it("the deploy job's tests see them too", () => {
    const p = pipeline('env-deploy', { environments: ENVIRONMENTS });
    expect(p.job('run', ISSUE).rc).toBe(0);
    p.approve('spec');
    expect(p.job('run', LABELED).rc).toBe(0);
    p.approve('plan');
    const built = p.job('run', LABELED);
    expect(built.rc, built.out).toBe(0);
    const before = trustedDumps(p).length;
    p.approve('deploy');
    const d = p.job('deploy', LABELED);
    expect(d.rc, d.out).toBe(0);
    const after = trustedDumps(p);
    expect(after.length).toBeGreaterThan(before);
    for (const e of after) expect(e['FACTORY_DB_URL']).toBe(URL);
  });

  it('factory.yaml changed without a new install: the config step stops the run and no test runs', () => {
    const p = pipeline('env-drift', { environments: ENVIRONMENTS });
    expect(p.job('run', ISSUE).rc).toBe(0);
    const ran = trustedDumps(p).length;
    sh(p.dir, `git clone -q "${p.origin}" edit && cd edit && git config user.email h@h && git config user.name human && sed -i 's/port: 5432/port: 5433/' factory.yaml && git commit -qam 'change the port' && git push -q origin main`);
    p.approve('spec');
    const j = p.job('run', LABELED, { PR_BRANCH: 'factory/issue-1' });
    expect(j.rc).not.toBe(0);
    expect(j.out).toContain('--- config');
    expect(p.gh()['comments'].filter((c: string) => c.includes('<!-- factory:old-workflow')).length).toBe(1);
    expect(trustedDumps(p).length).toBe(ran);
    expect(existsSync(join(p.dir, 'deployed.json'))).toBe(false);
  });

  it('a config without environments: no FACTORY_ENV_NAMES anywhere', () => {
    const p = pipeline('env-none');
    expect(JSON.stringify(p.wf)).not.toContain('FACTORY_ENV_NAMES');
    expect(JSON.stringify(p.wf)).not.toContain('"services"');
  });

  it('needs through local-only give the same variables', () => {
    const sha = createHash('sha256').update(readFileSync('core/profiles/local-only.yaml')).digest('hex');
    const p = pipeline('env-needs', { environments: `environments:\n  profile: local-only\n  profileSha256: ${sha}\n  needs:\n    db: { type: postgres }\n` });
    const j = toVerified(p);
    expect(j.rc, j.out).toBe(0);
    const dumps = trustedDumps(p);
    expect(dumps.length).toBeGreaterThanOrEqual(2);
    for (const e of dumps) expect(e['FACTORY_DB_URL']).toBe(URL);
  });
});
