import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GOOD_PR, GOOD_SPEC } from './helpers/docs.js';

let CLI: string;
let bundleDir: string;
let stateDir: string;
const FIXTURE = resolve('test/fixtures/factory.valid.yaml');
let dir: string;

function run(args: string[], opts: { env?: Record<string, string | undefined>; input?: string } = {}) {
  const env: Record<string, string | undefined> = { ...process.env, FACTORY_STATE_DIR: stateDir, ...opts.env };
  for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: dir,
    encoding: 'utf8',
    input: opts.input ?? '',
    env: env as NodeJS.ProcessEnv,
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
beforeAll(() => {
  bundleDir = mkdtempSync(join(tmpdir(), 'factory-hookbundle-'));
  CLI = join(bundleDir, 'factory.mjs');
  const r = spawnSync(process.execPath, ['scripts/bundle.mjs', CLI], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`bundle failed: ${r.stderr}`);
}, 120_000);
afterAll(() => rmSync(bundleDir, { recursive: true, force: true }));
beforeEach(() => {
  stateDir = mkdtempSync(join(tmpdir(), 'factory-state-'));
  dir = mkdtempSync(join(tmpdir(), 'factory-hook-'));
  copyFileSync(FIXTURE, join(dir, 'factory.yaml'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(stateDir, { recursive: true, force: true });
});

const meta = (id: string) => join(dir, 'factory-evidence', id, 'meta.json');
const init = (id: string, tier = 'low') => expect(run(['evidence', 'init', '--change', id, '--tier', tier]).code).toBe(0);
const ckpt = (id: string, c: string) =>
  expect(run(['checkpoint', 'record', '--change', id, '--id', c, '--source', 'reviewer-subagent', '--summary', 's']).code).toBe(0);
const hook = (sub: 'stop' | 'pre-deploy', stage: string | undefined, json: unknown, extra: Record<string, string | undefined> = {}) =>
  run(['hook', sub], {
    input: typeof json === 'string' ? json : JSON.stringify(json),
    env: { FACTORY_CHANGE_ID: 'c1', FACTORY_STAGE: stage, ...extra },
  });
const DEPLOY = 'node .factory/factory.mjs deploy --change c1';
const bash = (command: string) => ({ tool_name: 'Bash', tool_input: { command } });

describe('hook stop', () => {
  it('allows when FACTORY_CHANGE_ID is unset, even with garbage stdin', () => {
    const r = run(['hook', 'stop'], { input: 'not json', env: { FACTORY_CHANGE_ID: undefined, FACTORY_STAGE: 'verify' } });
    expect(r.code).toBe(0);
  });

  const cases: [string, string, string[]][] = [
    ['draft-spec', 'low', ['checkpoint:pre-design']],
    ['draft-plan', 'medium', ['checkpoint:pre-design', 'checkpoint:post-plan']],
    ['verify', 'low', ['checkpoint:pre-design', 'checkpoint:pre-done']],
    ['deploy', 'low', ['checkpoint:pre-design', 'checkpoint:pre-done', 'checkpoint:pre-deploy']],
  ];
  for (const [stage, tier, ids] of cases) {
    it(`blocks at ${stage} (${tier}) listing missing checkpoints`, () => {
      init('c1', tier);
      const r = hook('stop', stage, {});
      expect(r.code).toBe(2);
      for (const id of ids) expect(r.err).toContain(id);
    });
  }

  it('build stage requires nothing', () => {
    init('c1');
    expect(hook('stop', 'build', {}).code).toBe(0);
  });

  for (const stage of ['ai-review', 'ai-fix']) {
    it(`${stage} stage requires nothing`, () => {
      init('c1');
      expect(hook('stop', stage, {}).code).toBe(0);
    });
  }

  it('unknown stage fails closed', () => {
    init('c1');
    expect(hook('stop', 'bogus', {}).code).toBe(2);
    expect(hook('stop', 'constructor', {}).code).toBe(2);
    expect(hook('stop', 'toString', {}).code).toBe(2);
    expect(hook('stop', undefined, {}).code).toBe(2);
  });

  it('allows once every required checkpoint is recorded', () => {
    init('c1');
    ckpt('c1', 'pre-design');
    expect(hook('stop', 'draft-spec', {}).code).toBe(0);
  });

  it('an advisor error does not satisfy a checkpoint', () => {
    init('c1');
    run(['checkpoint', 'record', '--change', 'c1', '--id', 'pre-design', '--source', 'advisor', '--advisor-error', 'down']);
    expect(hook('stop', 'draft-spec', {}).code).toBe(2);
  });

  const evDir = () => join(dir, 'factory-evidence', 'c1');
  const counter = (stage: string) => join(stateDir, 'factory-stop-blocks', 'c1', stage);

  it('allows the third attempt after two blocks; counter lives outside the evidence folder', () => {
    init('c1');
    const before = readdirSync(evDir()).sort();
    expect(hook('stop', 'draft-spec', {}).code).toBe(2);
    expect(hook('stop', 'draft-spec', {}).code).toBe(2);
    expect(existsSync(counter('draft-spec'))).toBe(true);
    expect(hook('stop', 'draft-spec', {}).code).toBe(0);
    expect(readdirSync(evDir()).sort()).toEqual(before);
  });

  it('the counter is per stage: two blocks at draft-spec do not allow draft-plan', () => {
    init('c1', 'medium');
    expect(hook('stop', 'draft-spec', {}).code).toBe(2);
    expect(hook('stop', 'draft-spec', {}).code).toBe(2);
    expect(hook('stop', 'draft-plan', {}).code).toBe(2);
  });

  it('satisfied checkpoints reset the counter', () => {
    init('c1');
    expect(hook('stop', 'draft-spec', {}).code).toBe(2);
    expect(existsSync(counter('draft-spec'))).toBe(true);
    ckpt('c1', 'pre-design');
    expect(hook('stop', 'draft-spec', {}).code).toBe(0);
    expect(existsSync(counter('draft-spec'))).toBe(false);
  });

  it('a stale .stop-blocks file inside the evidence folder is ignored', () => {
    init('c1');
    writeFileSync(join(evDir(), '.stop-blocks'), '9');
    expect(hook('stop', 'draft-spec', {}).code).toBe(2);
  });

  it('stop_hook_active true allows immediately without counting', () => {
    init('c1');
    expect(hook('stop', 'draft-spec', { stop_hook_active: true }).code).toBe(0);
    expect(existsSync(counter('draft-spec'))).toBe(false);
  });

  it('malformed stdin fails closed', () => {
    init('c1');
    expect(hook('stop', 'draft-spec', 'nope{').code).toBe(2);
    expect(hook('stop', 'draft-spec', '[1]').code).toBe(2);
    expect(hook('stop', 'draft-spec', '').code).toBe(2);
  });

  it('unreadable meta.json fails closed (exit 2, never 1)', () => {
    init('c1');
    writeFileSync(meta('c1'), '{not json');
    const r = hook('stop', 'draft-spec', {});
    expect(r.code).toBe(2);
    expect(r.err).toContain('meta.json');
  });

  it('missing change folder fails closed', () => {
    expect(hook('stop', 'draft-spec', {}).code).toBe(2);
  });
});

describe('hook pre-deploy', () => {
  it('allows when FACTORY_CHANGE_ID is unset', () => {
    expect(run(['hook', 'pre-deploy'], { input: JSON.stringify(bash(DEPLOY)), env: { FACTORY_CHANGE_ID: undefined } }).code).toBe(0);
  });

  it('allows non-deploy Bash commands', () => {
    init('c1');
    for (const c of ['ls -la', 'git status', 'node .factory/factory.mjs classify --paths a', 'echo deploy', 'node .factory/factory.mjs deployx', 'node .factory/factory.mjs evidence verify --change c1']) {
      expect(hook('pre-deploy', 'deploy', bash(c)).code, c).toBe(0);
    }
    expect(hook('pre-deploy', 'deploy', { tool_name: 'Bash', tool_input: {} }).code).toBe(0);
  });

  it('blocks a deploy with the pre-deploy checkpoint missing', () => {
    init('c1');
    const r = hook('pre-deploy', 'deploy', bash(DEPLOY));
    expect(r.code).toBe(2);
    expect(r.err).toContain('checkpoint:pre-deploy');
    expect(r.err).toContain('spec.md');
  });

  for (const [name, cmd] of [
    ['&&', `cd x && ${DEPLOY}`],
    [';', `echo a; ${DEPLOY}`],
    ['newline', `echo a\n${DEPLOY}\necho b`],
    ['pipe', `true | ${DEPLOY}`],
    ['bash -c', `bash -c 'cd x && ${DEPLOY}'`],
    ['sh -c double quotes', `sh -c "${DEPLOY}"`],
    ['env prefix', `FOO=1 ${DEPLOY}`],
    ['subshell', `(${DEPLOY})`],
    ['$()', `echo $(${DEPLOY})`],
    ['backticks', `echo \`${DEPLOY}\``],
    ['xargs', `echo c1 | xargs node .factory/factory.mjs deploy --change`],
    ['extra spaces', `node    .factory/factory.mjs   deploy  --change c1`],
    ['-- separator', 'node -- .factory/factory.mjs deploy --change c1'],
    ['node flags', 'node --no-warnings .factory/factory.mjs deploy --change c1'],
    ['quoted $PWD path', 'node "$PWD/.factory/factory.mjs" deploy --change c1'],
    ['single-quoted path', "node '.factory/factory.mjs' deploy --change c1"],
    ['direct ./ shebang', './.factory/factory.mjs deploy --change c1'],
    ['direct no ./', '.factory/factory.mjs deploy --change c1'],
    ['absolute path', 'node /work/repo/.factory/factory.mjs deploy --change c1'],
    ['dist bundle', 'node dist/factory.mjs deploy --change c1'],
    ['factory bin', 'factory deploy --change c1'],
    ['variable indirection', 'F=.factory/factory.mjs; node $F deploy --change c1'],
    ['braced variable', 'F=.factory/factory.mjs && node ${F} deploy'],
    ['bash -c with flags', `bash -lc 'node --no-warnings .factory/factory.mjs deploy'`],
    ['deploy + factory words', 'npx run-factory-thing deploy'],
  ] as const) {
    it(`treats a deploy embedded via ${name} as a deploy`, () => {
      init('c1');
      expect(hook('pre-deploy', 'deploy', bash(cmd)).code).toBe(2);
    });
  }

  it('allows when everything is satisfied', () => {
    init('c1');
    for (const [n, c] of [['spec.md', GOOD_SPEC], ['pr.md', GOOD_PR], ['plan.md', 'p'], ['test-output.txt', 't'], ['review.md', 'r'], ['cost.json', '{"costUsd":1}']]) {
      expect(run(['evidence', 'write', '--change', 'c1', '--name', n], { input: c }).code).toBe(0);
    }
    writeFileSync(join(dir, 'factory-evidence', 'c1', 'test-result.json'), '{"exitCode":0}');
    for (const c of ['pre-design', 'pre-done', 'pre-deploy']) ckpt('c1', c);
    expect(hook('pre-deploy', 'deploy', bash(DEPLOY)).code).toBe(0);
  });

  it('malformed stdin or unreadable meta fails closed', () => {
    init('c1');
    expect(hook('pre-deploy', 'deploy', 'nope').code).toBe(2);
    writeFileSync(meta('c1'), 'x');
    expect(hook('pre-deploy', 'deploy', bash(DEPLOY)).code).toBe(2);
  });
});

describe('evidence write / checkpoint record require an initialised change', () => {
  it('refuse with exit 1 and a friendly message', () => {
    const w = run(['evidence', 'write', '--change', 'nope', '--name', 'spec.md'], { input: 'x' });
    expect(w.code).toBe(1);
    expect(w.err).toContain('change not initialised: run evidence init');
    expect(w.err).not.toContain('ENOENT');
    const c = run(['checkpoint', 'record', '--change', 'nope', '--id', 'pre-design', '--source', 'reviewer-subagent', '--summary', 's']);
    expect(c.code).toBe(1);
    expect(c.err).toContain('change not initialised: run evidence init');
    expect(existsSync(join(dir, 'factory-evidence', 'nope'))).toBe(false);
  });
});
