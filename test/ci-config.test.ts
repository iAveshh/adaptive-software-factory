import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { parseConfig } from '../src/config/load.js';
import { zforgeConfigSchema, type ZforgeConfig } from '../src/config/schema.js';
import { ZFORGE_JOB_NAMES, renderWorkflow } from '../src/ci/workflow.js';
import { getAdapter } from '../src/harness/index.js';
import { COMMAND_NOTES } from '../src/local/prompt.js';
import { ciEnvironmentWarnings, ciWorkflowPermissionWarnings, ciSecretWarnings, validateConfigProblems } from '../src/cli/stage.js';

const base = {
  client: 'c',
  stack: { language: 'typescript', testCommand: 'npm test' },
  codeHost: { kind: 'github', defaultBranch: 'main' },
  deploy: { adapter: 'command', command: 'echo', environment: 'staging' },
  aiReview: { enabled: false },
};
const mk = (over: Record<string, unknown> = {}): ZforgeConfig => zforgeConfigSchema.parse({ ...base, harness: 'claude-code', ...over });
describe('a zforge.yaml that still sets clientCi', () => {
  const yaml = (extra: Record<string, unknown>): string => JSON.stringify({ ...base, harness: 'claude-code', ...extra });
  it('is refused, naming the key and ci.enabled', () => {
    for (const v of [{ checks: [{ workflow: 'pr.yml', job: 'test' }] }, {}, null]) {
      expect(() => parseConfig(yaml({ clientCi: v }), 'zforge.yaml'), JSON.stringify(v)).toThrow(/clientCi was removed.*delete it.*ci\.enabled.*ci\.requiredChecks/);
    }
    expect(() => parseConfig(yaml({}), 'zforge.yaml')).not.toThrow();
  });
});

describe('ZFORGE_JOB_NAMES', () => {
  it('holds every job key of the widest render', () => {
    const wide = mk({ aiReview: { enabled: true }, jira: { projectKey: 'ABC', tickets: true, email: 'f@acme.example', site: 'acme.atlassian.net' } });
    const doc = renderWorkflow(wide, getAdapter('claude-code'), { inlinePrelude: true });
    const jobs = Object.keys((parse(doc) as { jobs: Record<string, unknown> }).jobs);
    expect(jobs.length).toBeGreaterThanOrEqual(5);
    for (const j of jobs) expect(ZFORGE_JOB_NAMES, j).toContain(j);
    for (const j of ['gate', 'run', 'deploy-check', 'deploy', 'restart', 'health']) expect(ZFORGE_JOB_NAMES).toContain(j);
  });
});

describe('validate-config: secrets in the client\'s workflows (ci.enabled)', () => {
  const on = (): ZforgeConfig => mk({ ci: { enabled: true } });
  const wf = (body: string, name = 'pr.yml'): { name: string; text: string }[] => [{ name, text: `on: pull_request\n${body}` }];
  it('warns on a secret other than GITHUB_TOKEN, and says what a text search cannot tell', () => {
    const w = ciSecretWarnings(on(), wf('env:\n  K: ${{ secrets.DEPLOY_KEY }}\n'));
    expect(w).toHaveLength(1);
    expect(w[0]).toMatch(/^ci\.enabled: pr\.yml /);
    expect(w[0]).toContain('DEPLOY_KEY');
    expect(w[0]).toContain('where a secret is defined');
    expect(w[0]).toContain('another repository');
    expect(w[0]).not.toContain('id-token');
  });
  it.each([
    ["secrets['API_KEY']", 'API_KEY'],
    ['secrets["API_KEY"]', 'API_KEY'],
  ])('finds a secret by bracket form %s', (t, name) => {
    const w = ciSecretWarnings(on(), wf(`env:\n  K: \${{ ${t} }}\n`));
    expect(w).toHaveLength(1);
    expect(w[0]).toContain(name);
  });
  it.each([
    ['toJSON(secrets)', 'x: ${{ toJSON(secrets) }}', 'toJSON(secrets)'],
    ['toJson(secrets)', 'x: ${{ toJson(secrets) }}', 'toJSON(secrets)'],
    ['secrets: inherit', 'jobs:\n  a:\n    uses: ./.github/workflows/x.yml\n    secrets: inherit\n', 'secrets: inherit'],
    ['id-token: write', 'permissions:\n  id-token: write\n', 'id-token: write'],
    ['self-hosted', 'jobs:\n  a:\n    runs-on: [self-hosted, linux]\n', 'self-hosted'],
    ['self-hosted (plain)', 'jobs:\n  a:\n    runs-on: self-hosted\n', 'self-hosted'],
  ])('warns, naming the file, for %s', (_n, text, word) => {
    const w = ciSecretWarnings(on(), wf(text));
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('pr.yml');
    expect(w[0]).toContain(word);
  });
  it('is quiet for GITHUB_TOKEN alone, in either form, and for id-token: none', () => {
    expect(ciSecretWarnings(on(), wf("x: ${{ secrets.GITHUB_TOKEN }} ${{ secrets['GITHUB_TOKEN'] }}\npermissions:\n  id-token: none\n"))).toEqual([]);
  });
  it('several findings in one file are separate sentences; each file is named', () => {
    expect(ciSecretWarnings(on(), wf('runs-on: self-hosted\npermissions:\n  id-token: write\nk: ${{ secrets.ORG_X }}\n'))).toHaveLength(3);
    const two = [...wf('${{ secrets.A }} ${{ secrets.B }}'), ...wf('${{ secrets.C }}', 'e2e.yaml')];
    expect(ciSecretWarnings(on(), two)).toHaveLength(2);
  });
  it('says nothing with ci off, for a workflow with no pull_request trigger, or for zforge\'s own files', () => {
    const body = 'k: ${{ secrets.X }}\n';
    expect(ciSecretWarnings(mk(), wf(body))).toEqual([]);
    expect(ciSecretWarnings(on(), [{ name: 'release.yml', text: `on: workflow_call\n# pull_request\n${body}` }])).toEqual([]);
    expect(ciSecretWarnings(on(), [...wf(body, 'zforge.yml'), ...wf(body, 'zforge.yaml')])).toEqual([]);
  });
});

describe('validate-config: push workflows with secrets (ci.enabled)', () => {
  const on = (): ZforgeConfig => mk({ ci: { enabled: true } });
  const warnings = (trigger: string): string[] => ciSecretWarnings(on(), [{ name: 'release.yml', text: `${trigger}\njobs: {}\nk: \${{ secrets.X }}\n` }]);
  const push = (filter: string): string => `on:\n  push:\n    ${filter}`;
  it.each([
    'on: push',
    'on: [push, workflow_dispatch]',
    'on:\n  push:',
    push("branches: ['**']"),
    push("branches: ['zforge/**']"),
    push("branches: [main, 'zforge/*']"),
    push('branches-ignore: [main]'),
    push("branches: ['**']\n    tags: ['v*']"),
  ])('warns without a condition: %j', (t) => {
    const w = warnings(t);
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('release.yml uses secrets (X)');
    expect(w[0]).not.toContain('if its push filter');
  });
  it.each([
    push('branches: [main]'),
    push("branches: [main, 'releases/**', 'v*', '*', 'mai?n']"),
    push("branches: [main, '!main']"),
    push("branches-ignore: ['zforge/**']"),
    push("branches-ignore: ['**']"),
    push("tags: ['v*']"),
    push("tags-ignore: ['v*']"),
    'on: workflow_dispatch',
    'on: workflow_call',
  ])('is quiet: %j', (t) => {
    expect(warnings(t)).toEqual([]);
  });
  it.each([
    push("branches: ['z*/**']"),
    push('branches: [zforge/issue-1]'),
    push("branches: ['**', '!zforge/**']"),
    push("branches-ignore: ['zfor*/**']"),
    push("paths: ['src/**']"),
    push("branches: ['**']\n    paths-ignore: ['docs/**']"),
    'on: push\n  : [broken',
  ])('warns with a condition when the filter cannot be judged: %j', (t) => {
    const w = warnings(t);
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('if its push filter admits zforge/*');
  });
});

describe('validate-config: other events that run the zforge branch\'s code, with secrets (ci.enabled)', () => {
  const on = (): ZforgeConfig => mk({ ci: { enabled: true } });
  const warnings = (text: string): string[] => ciSecretWarnings(on(), [{ name: 'x.yml', text: `${text}\nk: \${{ secrets.X }}\n` }]);
  const job = (step: string): string => `jobs:\n  a:\n    steps:\n      - ${step}`;
  it.each([
    'on: pull_request_review',
    'on:\n  pull_request_review_comment:',
    'on: create',
    'on: [create]',
    `on: issue_comment\n${job('run: gh pr checkout ${{ github.event.issue.number }}')}`,
    `on:\n  issue_comment:\n${job('run: git fetch origin pull/${{ github.event.issue.number }}/head')}`,
    `on: issue_comment\n${job('uses: actions/checkout@v4\n        with:\n          ref: ${{ steps.pr.outputs.ref }}')}`,
    `on:\n  workflow_run:\n    workflows: [CI]\n${job('uses: actions/checkout@v4\n        with:\n          ref: ${{ github.event.workflow_run.head_sha }}')}`,
    `on: workflow_run\n${job('uses: actions/download-artifact@v4')}`,
  ])('warns: %j', (t) => expect(warnings(t)).toHaveLength(1));
  it.each([
    `on: issue_comment\n${job('uses: actions/checkout@v4')}`,
    `on: workflow_run\n${job('uses: actions/checkout@v4')}`,
    'on: workflow_dispatch\n# gh pr checkout, create',
  ])('is quiet on the default branch\'s code: %j', (t) => expect(warnings(t)).toEqual([]));
});

describe('validate-config: report permissions of the client\'s workflows (ci.enabled)', () => {
  const on = (): ZforgeConfig => mk({ ci: { enabled: true } });
  const files = (f: Record<string, string>): { name: string; text: string }[] => Object.entries(f).map(([name, text]) => ({ name, text }));
  it('says nothing when ci is off, or when every workflow is read-only', () => {
    expect(ciWorkflowPermissionWarnings(mk(), files({ 'pr.yml': 'on: push\n' }))).toEqual([]);
    expect(ciWorkflowPermissionWarnings(on(), files({ 'pr.yml': 'on: push\npermissions:\n  contents: read\n', 'b.yaml': 'permissions: read-all\n' }))).toEqual([]);
  });
  it.each([
    ['checks: write', 'permissions:\n  checks: write\n'],
    ['statuses: write', 'permissions:\n  contents: read\n  statuses: write\n'],
    ['write-all', 'permissions: write-all\n'],
  ])('warns on %s, names the file and the fix', (what, text) => {
    const w = ciWorkflowPermissionWarnings(on(), files({ 'pr.yml': text }));
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('pr.yml');
    expect(w[0]).toContain(what);
    expect(w[0]).toContain('permissions: contents: read');
  });
  it('warns when a workflow has no permissions key at all, but not for a commented one', () => {
    expect(ciWorkflowPermissionWarnings(on(), files({ 'pr.yml': 'on: push\n' }))[0]).toContain('no top-level `permissions:`');
    expect(ciWorkflowPermissionWarnings(on(), files({ 'pr.yml': '# permissions: read-all\non: push\n' }))).toHaveLength(1);
    expect(ciWorkflowPermissionWarnings(on(), files({ 'pr.yml': '# checks: write\npermissions:\n  contents: read\n' }))).toEqual([]);
  });
  it('a permissions key only on a job is not top-level: it warns', () => {
    const t = 'on: push\njobs:\n  test:\n    permissions:\n      contents: read\n    runs-on: ubuntu-latest\n';
    expect(ciWorkflowPermissionWarnings(on(), files({ 'pr.yml': t }))[0]).toContain('no top-level `permissions:`');
  });
  it('skips zforge\'s own workflow files', () => {
    expect(ciWorkflowPermissionWarnings(on(), files({ 'zforge.yml': 'permissions:\n  checks: write\n', 'zforge.yaml': 'on: push\n' }))).toEqual([]);
  });
});

describe('validate-config: ci.requiredChecks and zforge\'s own job names', () => {
  it.each(ZFORGE_JOB_NAMES)('refuses %s', (j) => {
    const p = validateConfigProblems(mk({ ci: { enabled: true, requiredChecks: ['build', j] } }));
    expect(p).toHaveLength(1);
    expect(p[0]).toContain('ci.requiredChecks[1]');
    expect(p[0]).toContain(JSON.stringify(j));
  });
  it('refuses the object form, and accepts other names', () => {
    expect(validateConfigProblems(mk({ ci: { enabled: true, requiredChecks: [{ name: 'gate', app: 1 }] } }))[0]).toContain('ci.requiredChecks[0]');
    expect(validateConfigProblems(mk({ ci: { enabled: true, requiredChecks: ['build', { name: 'test' }] } }))).toEqual([]);
  });
});

describe('ci with environments: the client\'s CI needs the same services', () => {
  const env = { resources: { db: { local: { pack: 'container@1', image: 'postgres:16' } } } };
  it('warns when ci is on and environments has a local resource or a need', () => {
    const w = ciEnvironmentWarnings(mk({ ci: { enabled: true }, environments: env }));
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('your own CI must provide the same services (https://github.com/iAveshh/zenith-forge/blob/main/docs/guides/services.md#services-in-your-own-ci), or tests that need them fail there');
    expect(ciEnvironmentWarnings(mk({ ci: { enabled: true }, environments: { profile: 'owner', profileSha256: 'a'.repeat(64), needs: { cache: { type: 'redis' } } } }))).toHaveLength(1);
  });
  it('says nothing with ci off, no environments, or none of them local', () => {
    expect(ciEnvironmentWarnings(mk({ environments: env }))).toEqual([]);
    expect(ciEnvironmentWarnings(mk({ ci: { enabled: true } }))).toEqual([]);
    expect(ciEnvironmentWarnings(mk({ ci: { enabled: true }, environments: {} }))).toEqual([]);
  });
  it('the ci-fix prompt note says a missing outside service is not fixed by skipping or mocking tests', () => {
    expect(COMMAND_NOTES['ci-fix']).toContain('missing outside service');
    expect(COMMAND_NOTES['ci-fix']).toContain('not fixed by skipping or mocking tests');
    expect(COMMAND_NOTES['ci-fix']).toContain('say so in the output');
  });
});
