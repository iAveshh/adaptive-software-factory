import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { factoryConfigSchema, type FactoryConfig } from '../src/config/schema.js';
import { commandsFingerprint } from '../src/ci/sign-in.js';
import { FACTORY_JOB_NAMES, renderWorkflow } from '../src/ci/workflow.js';
import { getAdapter } from '../src/harness/index.js';
import { clientCiSecretWarnings, validateConfigProblems } from '../src/cli/stage.js';

const base = {
  client: 'c',
  stack: { language: 'typescript', testCommand: 'npm test' },
  codeHost: { kind: 'github', defaultBranch: 'main' },
  deploy: { adapter: 'command', command: 'echo', environment: 'staging' },
  aiReview: { enabled: false },
};
const mk = (over: Record<string, unknown> = {}): FactoryConfig => factoryConfigSchema.parse({ ...base, harness: 'claude-code', ...over });
const ci = (checks: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ clientCi: { checks, ...extra } });
const ok = [{ workflow: 'pr.yml', job: 'test' }];

describe('clientCi section of factory.yaml', () => {
  it('is optional; present, reenter stays unset', () => {
    expect(mk().clientCi).toBeUndefined();
    expect(mk(ci(ok)).clientCi).toEqual({ checks: ok });
    expect(mk(ci(ok, { reenter: true })).clientCi?.reenter).toBe(true);
  });
  it('needs 1 to 20 checks', () => {
    expect(() => mk(ci([]))).toThrow();
    expect(() => mk({ clientCi: {} })).toThrow();
    const many = (n: number): unknown[] => Array.from({ length: n }, (_, i) => ({ workflow: 'pr.yml', job: `j${i}` }));
    expect(() => mk(ci(many(20)))).not.toThrow();
    expect(() => mk(ci(many(21)))).toThrow();
  });
  it('workflow is a plain file name under .github/workflows', () => {
    for (const w of ['ci.yml', 'my-ci_2.yaml', 'a.b.yml']) expect(() => mk(ci([{ workflow: w, job: 'x' }])), w).not.toThrow();
    for (const w of ['', 'ci', 'ci.json', '../ci.yml', '.github/workflows/ci.yml', 'a/b.yml', 'ci.yml\n', 'a b.yml', 'ci.yml ']) {
      expect(() => mk(ci([{ workflow: w, job: 'x' }])), JSON.stringify(w)).toThrow();
    }
  });
  it('job is 1 to 100 characters with no control character', () => {
    expect(() => mk(ci([{ workflow: 'ci.yml', job: 'x'.repeat(100) }]))).not.toThrow();
    expect(() => mk(ci([{ workflow: 'ci.yml', job: 'test (node 22, ubuntu)' }]))).not.toThrow();
    for (const j of ['', 'x'.repeat(101), 'a\nb', 'a\u0000b', 'a\u001b[31m', 'a\u007f']) expect(() => mk(ci([{ workflow: 'ci.yml', job: j }])), JSON.stringify(j)).toThrow();
  });
  it('refuses unknown keys', () => {
    expect(() => mk(ci(ok, { start: 'dispatch' }))).toThrow();
    expect(() => mk(ci([{ workflow: 'pr.yml', job: 'test', required: true }]))).toThrow();
  });
});

describe('clientCi fingerprint', () => {
  it('absent: the value from before (Review Focus 1)', () => {
    expect(commandsFingerprint(mk())).toBe(createHash('sha256').update(JSON.stringify(['npm test', null, null])).digest('hex'));
  });
  it('present: changes with a check and with reenter, not with their absence', () => {
    const fp = (c: Record<string, unknown>): string => commandsFingerprint(mk(c));
    const a = fp(ci(ok));
    expect(a).not.toBe(commandsFingerprint(mk()));
    expect(fp(ci([{ workflow: 'pr.yml', job: 'lint' }]))).not.toBe(a);
    expect(fp(ci([{ workflow: 'ci.yml', job: 'test' }]))).not.toBe(a);
    expect(fp(ci([...ok, { workflow: 'pr.yml', job: 'lint' }]))).not.toBe(a);
    expect(fp(ci(ok, { reenter: true }))).not.toBe(a);
    expect(fp(ci(ok, { reenter: false }))).toBe(a);
    expect(fp(ci(ok))).toBe(a);
  });
  it('is independent of the network section', () => {
    expect(commandsFingerprint(mk({ ...ci(ok), network: { mode: 'report' } }))).not.toBe(commandsFingerprint(mk(ci(ok))));
  });
});

describe('FACTORY_JOB_NAMES', () => {
  it('holds every job key of the widest render', () => {
    const wide = mk({ aiReview: { enabled: true }, jira: { projectKey: 'ABC', tickets: true, email: 'f@acme.example', site: 'acme.atlassian.net' } });
    const doc = renderWorkflow(wide, getAdapter('claude-code'), { inlinePrelude: true });
    const jobs = Object.keys((parse(doc) as { jobs: Record<string, unknown> }).jobs);
    expect(jobs.length).toBeGreaterThanOrEqual(5);
    for (const j of jobs) expect(FACTORY_JOB_NAMES, j).toContain(j);
    for (const j of ['gate', 'run', 'deploy', 'restart', 'health']) expect(FACTORY_JOB_NAMES).toContain(j);
  });
});

describe('validate-config: clientCi', () => {
  it('refuses the factory own workflow file and its job names, each with the entry named', () => {
    for (const w of ['factory.yml', 'factory.yaml']) {
      expect(validateConfigProblems(mk(ci([{ workflow: w, job: 'test' }]))).join('\n')).toContain(w);
    }
    for (const j of ['gate', 'run', 'deploy', 'restart', 'health']) {
      const p = validateConfigProblems(mk(ci([{ workflow: 'pr.yml', job: j }])));
      expect(p.join('\n'), j).toContain(`"${j}"`);
    }
    expect(validateConfigProblems(mk(ci([{ workflow: 'pr.yml', job: 'test' }, { workflow: 'pr.yml', job: 'lint' }])))).toEqual([]);
  });
  it('Claude Code only: a copilot CI agent or local harness is refused, with exact words', () => {
    const msg = 'clientCi works with Claude Code only for now; remove clientCi or use claude-code';
    const cp = { harness: undefined, agents: [{ harness: 'copilot', auth: 'copilot-licence', version: '1.2.3' }] };
    expect(validateConfigProblems(mk({ ...cp, ...ci(ok) }))).toContain(msg);
    expect(validateConfigProblems(mk({ localHarnesses: ['claude-code', 'copilot'], ...ci(ok) }))).toContain(msg);
    expect(validateConfigProblems(mk(cp))).toEqual([]);
    expect(validateConfigProblems(mk(ci(ok)))).toEqual([]);
  });
});

describe('validate-config: secrets in a named workflow file', () => {
  const read = (files: Record<string, string>) => (name: string): string | null => files[name] ?? null;
  it('warns on a secret other than GITHUB_TOKEN, and says what it cannot see', () => {
    const w = clientCiSecretWarnings(mk(ci(ok)), read({ 'pr.yml': 'env:\n  K: ${{ secrets.DEPLOY_KEY }}\n' }));
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('pr.yml');
    expect(w[0]).toContain('secrets: inherit');
    expect(w[0]).toContain('self-hosted');
  });
  it('is quiet for GITHUB_TOKEN only, for a missing file, and when clientCi is absent', () => {
    expect(clientCiSecretWarnings(mk(ci(ok)), read({ 'pr.yml': 'env:\n  T: ${{ secrets.GITHUB_TOKEN }}\n' }))).toEqual([]);
    expect(clientCiSecretWarnings(mk(ci(ok)), read({}))).toEqual([]);
    expect(clientCiSecretWarnings(mk(), read({ 'pr.yml': 'secrets.X' }))).toEqual([]);
  });
  it('names each file once, whatever the number of jobs', () => {
    const c = mk(ci([{ workflow: 'pr.yml', job: 'a' }, { workflow: 'pr.yml', job: 'b' }]));
    expect(clientCiSecretWarnings(c, read({ 'pr.yml': '${{ secrets.A }} ${{ secrets.B }}' }))).toHaveLength(1);
  });
});
