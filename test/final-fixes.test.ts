import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshFixture } from './helpers/fresh-fixture.js';

/** Final-review fix wave: CLI-level tests (the end-to-end proof is the test/workflow-exec-pipeline-*.test.ts files). */
const CLI = resolve('src/cli.ts');
let dir: string;

function run(args: string[], opts: { env?: Record<string, string | undefined>; input?: string } = {}) {
  const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), CLI, ...args], {
    cwd: dir, encoding: 'utf8', input: opts.input ?? '', env: { ...process.env, ...opts.env },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
const ev = (id: string, f: string) => join(dir, 'zforge-evidence', id, f);
const meta = (id: string) => JSON.parse(readFileSync(ev(id, 'meta.json'), 'utf8')) as Record<string, unknown>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zforge-final-'));
  const p = freshFixture(dir);
  // a label rule and a low default so raise/label behaviour is observable
  writeFileSync(p, readFileSync(p, 'utf8').replace('tiers:\n  rules:', 'tiers:\n  rules:\n    - tier: high\n      labels: ["risk:high"]'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A stub gh answering from a JSON map of "args" -> stdout; unknown calls exit 9. */
function stubGh(map: Record<string, string>): string {
  const d = join(dir, 'ghbin');
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'map.json'), JSON.stringify(map));
  writeFileSync(join(d, 'gh'), `#!/usr/bin/env node
const m = JSON.parse(require('fs').readFileSync(${JSON.stringify(join(d, 'map.json'))}, 'utf8'));
const k = process.argv.slice(2).join(' ');
if (k in m) { process.stdout.write(m[k]); process.exit(0); }
process.stderr.write('unexpected: ' + k + '\\n'); process.exit(9);
`);
  chmodSync(join(d, 'gh'), 0o755);
  return `${d}:${process.env['PATH']}`;
}

const files = (pr: number): string => `api repos/o/r/pulls/${pr}/files?per_page=100 --paginate --jq .[] | [.filename, .previous_filename] | @json`;

describe('A1 evidence raise-tier', () => {
  it('raises the tier and rewrites gates from the config; refuses lowering or equal', () => {
    expect(run(['evidence', 'init', '--change', 'r1', '--tier', 'low']).code).toBe(0);
    expect(meta('r1')).toMatchObject({ tier: 'low', gates: ['spec'] });
    const r = run(['evidence', 'raise-tier', '--change', 'r1', '--tier', 'high']);
    expect(r.code, r.err).toBe(0);
    expect(meta('r1')).toMatchObject({ tier: 'high', gates: ['spec', 'plan', 'deploy'], harness: 'claude-code' });
    expect(run(['evidence', 'raise-tier', '--change', 'r1', '--tier', 'medium']).code).toBe(1);
    expect(run(['evidence', 'raise-tier', '--change', 'r1', '--tier', 'high']).code).toBe(1);
    expect(meta('r1')['tier']).toBe('high');
  });
  it('refuses an uninitialised change and a bad tier', () => {
    expect(run(['evidence', 'raise-tier', '--change', 'nope', '--tier', 'high']).code).toBe(1);
    expect(run(['evidence', 'raise-tier', '--change', 'nope', '--tier', 'huge']).code).toBe(2);
  });
  it('meta.json stays reserved for evidence write', () => {
    run(['evidence', 'init', '--change', 'r2', '--tier', 'medium']);
    expect(run(['evidence', 'write', '--change', 'r2', '--name', 'meta.json'], { input: '{"tier":"low"}' }).code).toBe(1);
  });
});

describe('A1 classify from trusted sources', () => {
  it('--issue reads the issue labels (bootstrap)', () => {
    const PATH = stubGh({ 'issue view 4 --repo o/r --json labels': '{"labels":[{"name":"risk:high"}]}' });
    const r = run(['classify', '--issue', '4', '--repo', 'o/r'], { env: { PATH } });
    expect(r.out, r.err).toBe('high\n');
  });
  it('--pr unions current labels with every label ever added, plus --issue labels and --floor', () => {
    const events = [[{ id: 1, event: 'labeled', label: { name: 'risk:high' }, actor: { login: 'alice' }, created_at: '2026-01-01T00:00:00Z' },
      { id: 2, event: 'unlabeled', label: { name: 'risk:high' }, actor: { login: 'github-actions[bot]' }, created_at: '2026-01-02T00:00:00Z' }]];
    const PATH = stubGh({
      [files(7)]: '["README.md",null]\n',
      'pr view 7 --repo o/r --json labels': '{"labels":[]}',
      'api repos/o/r/issues/7/events --paginate --slurp': JSON.stringify(events),
      'issue view 4 --repo o/r --json labels': '{"labels":[]}',
    });
    expect(run(['classify', '--pr', '7', '--repo', 'o/r'], { env: { PATH } }).out).toBe('high\n');
    expect(run(['classify', '--pr', '7', '--issue', '4', '--repo', 'o/r', '--floor', 'low'], { env: { PATH } }).out).toBe('high\n');
  });
  const withFiles = (out: string, more: Record<string, string> = {}): string => stubGh({
    ...more,
    [files(8)]: out,
    'pr view 8 --repo o/r --json labels': '{"labels":[]}',
    'api repos/o/r/issues/8/events --paginate --slurp': '[[]]',
  });
  it('a file renamed out of a high-risk folder keeps the high tier', () => {
    const PATH = withFiles('["src/util/pay.ts","src/payments/pay.ts"]\n', { 'pr diff 8 --repo o/r --name-only': 'src/util/pay.ts\n' });
    expect(run(['classify', '--pr', '8', '--repo', 'o/r', '--floor', 'low'], { env: { PATH } }).out).toBe('high\n');
  });
  it('a change of more than 300 files is classified (gh pr diff fails with 406 there)', () => {
    const PATH = withFiles(Array.from({ length: 301 }, (_, i) => `["docs/f${i}.md",null]`).join('\n') + '\n');
    const r = run(['classify', '--pr', '8', '--repo', 'o/r'], { env: { PATH } });
    expect(r.out, r.err).toBe('medium\n');
  });
  it('a change at the 3000 files limit of the API is high: the rest is unknown', () => {
    const PATH = withFiles(Array.from({ length: 3000 }, (_, i) => `["docs/f${i}.md",null]`).join('\n') + '\n');
    const r = run(['classify', '--pr', '8', '--repo', 'o/r'], { env: { PATH } });
    expect(r.out, r.err).toBe('high\n');
  });
  it('a path rule applies once the PR exists; --floor never lowers', () => {
    const PATH = stubGh({
      [files(8)]: '["src/payments/pay.ts",null]\n',
      'pr view 8 --repo o/r --json labels': '{"labels":[]}',
      'api repos/o/r/issues/8/events --paginate --slurp': '[[]]',
    });
    expect(run(['classify', '--pr', '8', '--repo', 'o/r', '--floor', 'low'], { env: { PATH } }).out).toBe('high\n');
  });
});

describe('A1 facts --tier is a floor over meta.json', () => {
  it('an agent lowering meta.json does not lower the tier facts verify against', () => {
    run(['evidence', 'init', '--change', 'f1', '--tier', 'medium']);
    writeFileSync(ev('f1', 'meta.json'), JSON.stringify({ zforgeVersion: '1', harness: 'claude-code', tier: 'low', gates: ['spec'] }));
    const r = run(['facts', '--change', 'f1', '--tier', 'medium']);
    expect(r.code, r.err).toBe(0);
    expect(JSON.parse(r.out)['verified']).toBe(false);
    expect(run(['facts', '--change', 'f1', '--tier', 'x']).code).toBe(2);
  });
});

// ---------------------------------------------------------------- A2 run-tests
describe('A2 run-tests (trusted test run with a minimal env)', () => {
  const setStack = (test: string, build?: string) => {
    const p = join(dir, 'zforge.yaml');
    let y = readFileSync(p, 'utf8').replace('testCommand: npm test', `testCommand: ${test}`);
    y = build === undefined ? y.replace(/  buildCommand: .*\n/, '') : y.replace(/buildCommand: .*/, `buildCommand: ${build}`);
    writeFileSync(p, y);
  };
  it('passes: writes test-output.txt and test-result.json, child env has no token', () => {
    writeFileSync(join(dir, 't.js'), "require('fs').writeFileSync('env.json', JSON.stringify(process.env)); console.log('ok ' + (process.env.GH_TOKEN || 'none'))");
    setStack('node t.js');
    run(['evidence', 'init', '--change', 't1', '--tier', 'low']);
    const r = run(['run-tests', '--change', 't1'], { env: { GH_TOKEN: 'ghs_secret_token_value_123456', ANTHROPIC_API_KEY: 'sk-ant-zzzzzzzzzzzz', MY_SECRET: 'hunter2hunter2' } });
    expect(r.code, r.err).toBe(0);
    const env = JSON.parse(readFileSync(join(dir, 'env.json'), 'utf8')) as Record<string, string>;
    expect(Object.keys(env).filter((k) => !['PATH', 'HOME', 'TMPDIR', 'CI', 'LANG', 'PWD', 'SHLVL', '_'].includes(k))).toEqual([]);
    expect(env['CI']).toBe('1');
    expect(JSON.stringify(env)).not.toMatch(/ghs_secret|sk-ant|hunter2/);
    expect(readFileSync(ev('t1', 'test-output.txt'), 'utf8')).toContain('ok none');
    const rec = JSON.parse(readFileSync(ev('t1', 'test-result.json'), 'utf8'));
    expect(rec).toMatchObject({ command: 'node t.js', exitCode: 0 });
    expect(typeof rec.durationMs).toBe('number');
    expect(typeof rec.at).toBe('string');
  });
  it('forwards the listed local-resource variables to the test command, and still no token', () => {
    writeFileSync(join(dir, 't.js'), "require('fs').writeFileSync('env.json', JSON.stringify(process.env))");
    setStack('node t.js');
    run(['evidence', 'init', '--change', 'tf', '--tier', 'low']);
    const r = run(['run-tests', '--change', 'tf'], { env: { ZFORGE_ENV_NAMES: 'ZFORGE_DB_URL', ZFORGE_DB_URL: 'postgres://x', GH_TOKEN: 'ghs_secret_token_value_123456' } });
    expect(r.code, r.err).toBe(0);
    const env = JSON.parse(readFileSync(join(dir, 'env.json'), 'utf8')) as Record<string, string>;
    expect(env['ZFORGE_DB_URL']).toBe('postgres://x');
    expect(env['ZFORGE_ENV_NAMES']).toBeUndefined();
    expect(JSON.stringify(env)).not.toMatch(/ghs_secret/);
  });
  it('a secret split by the collection cut leaves no fragment in the evidence', () => {
    // 997 characters, printed over and over: wherever the 256 KiB collection buffer is cut, it is inside a copy.
    const secret = Array.from({ length: 997 }, (_, i) => String.fromCharCode(97 + ((i * 7 + (i >> 5)) % 26))).join('');
    writeFileSync(join(dir, 'leak.js'), `const s=Array.from({length:997},(_,i)=>String.fromCharCode(97+((i*7+(i>>5))%26))).join('');process.stdout.write(s.repeat(2000))`);
    setStack('node leak.js');
    run(['evidence', 'init', '--change', 't9', '--tier', 'low']);
    const r = run(['run-tests', '--change', 't9'], { env: { LEAK_TOKEN: secret } });
    expect(r.code, r.err).toBe(0);
    const out = readFileSync(ev('t9', 'test-output.txt'), 'utf8');
    for (let i = 0; i + 24 <= secret.length; i += 12) expect(out, `secret bytes at ${i}`).not.toContain(secret.slice(i, i + 24));
    expect(out).toContain('[output truncated]');
  });
  it('a secret is not split in the evidence by the other stream writing in the middle of it', () => {
    writeFileSync(join(dir, 'split.js'), "const s='first-half-AAAA-second-half-BBBB';process.stdout.write(s.slice(0,16));setTimeout(()=>{process.stderr.write('warn\\n');setTimeout(()=>process.stdout.write(s.slice(16)+'\\n'),150)},150)");
    setStack('node split.js');
    run(['evidence', 'init', '--change', 't10', '--tier', 'low']);
    const r = run(['run-tests', '--change', 't10'], { env: { LEAK_TOKEN: 'first-half-AAAA-second-half-BBBB' } });
    expect(r.code, r.err).toBe(0);
    const out = readFileSync(ev('t10', 'test-output.txt'), 'utf8');
    expect(out).not.toContain('first-half');
    expect(out).not.toContain('second-half');
    expect(out).toContain('warn');
  });
  it('a failing test exits 1 and verify reports test-result.json (failed); a failing build after passing tests too', () => {
    writeFileSync(join(dir, 'fail.js'), 'process.exit(3)');
    setStack('node fail.js');
    run(['evidence', 'init', '--change', 't2', '--tier', 'low']);
    expect(run(['run-tests', '--change', 't2']).code).toBe(1);
    expect(JSON.parse(readFileSync(ev('t2', 'test-result.json'), 'utf8')).exitCode).toBe(3);
    expect(run(['evidence', 'verify', '--change', 't2']).err).toContain('test-result.json (failed)');
    setStack('true', 'false');
    run(['evidence', 'init', '--change', 't3', '--tier', 'low']);
    expect(run(['run-tests', '--change', 't3']).code).toBe(1);
  });
  it('test-result.json is reserved for evidence write', () => {
    run(['evidence', 'init', '--change', 't4', '--tier', 'low']);
    expect(run(['evidence', 'write', '--change', 't4', '--name', 'test-result.json'], { input: '{"exitCode":0}' }).code).toBe(1);
  });
  it('--redact-fd: NUL-terminated values from the pipe are masked, multi-line ones included', () => {
    writeFileSync(join(dir, 't.js'), "console.log('v=' + ['plain-value', 'one'].join('-') + ' m=first-part' + String.fromCharCode(10) + 'second-part')");
    setStack('node t.js');
    run(['evidence', 'init', '--change', 't6', '--tier', 'low']);
    const r = redact('t6', 'plain-value-one\0\0first-part\nsecond-part\0');
    expect(r.status, r.stderr).toBe(0);
    const out = readFileSync(ev('t6', 'test-output.txt'), 'utf8');
    expect(out).toContain('v=[REDACTED] m=[REDACTED]');
    expect(out).not.toMatch(/plain-value|first-part\n|second-part\n\[/);
  });
  it('--redact-fd fails without running the tests when the values cannot be read completely', () => {
    writeFileSync(join(dir, 't.js'), "require('fs').writeFileSync('ran', '')");
    setStack('node t.js');
    run(['evidence', 'init', '--change', 't7', '--tier', 'low']);
    // fd 3 not open; a stream cut off before its terminating NUL; an empty stream; not a descriptor number.
    for (const r of [redact('t7', null), redact('t7', 'cut-off-val'), redact('t7', ''), redact('t7', 'x\0', 'x')]) {
      expect(r.status, r.stderr).not.toBe(0);
      expect(r.stderr).toContain('--redact-fd');
      expect(r.stderr).not.toContain('Unknown option');
    }
    expect(existsSync(join(dir, 'ran'))).toBe(false);
    expect(existsSync(ev('t7', 'test-result.json'))).toBe(false);
  });
  /** `run-tests --redact-fd <flag>` with fd 3 fed from `data` (null: fd 3 not open). */
  const redact = (id: string, data: string | null, flag = '3') => {
    const args = [process.execPath, '--import', import.meta.resolve('tsx'), CLI, 'run-tests', '--change', id, '--redact-fd', flag];
    writeFileSync(join(dir, 'redact.bin'), data ?? '');
    const redirect = data === null ? '3<&-' : '3< <(cat redact.bin)';
    return spawnSync('bash', ['-c', `exec "$@" ${redirect}`, 'bash', ...args], { cwd: dir, encoding: 'utf8' });
  };
  it('scrubs secret values from the output', () => {
    writeFileSync(join(dir, 't.js'), "console.log('token ghp_abcdefghijklmnopqrstuvwxyz0123')");
    setStack('node t.js');
    run(['evidence', 'init', '--change', 't5', '--tier', 'low']);
    run(['run-tests', '--change', 't5']);
    expect(readFileSync(ev('t5', 'test-output.txt'), 'utf8')).not.toContain('ghp_abcdef');
  });
});

// ---------------------------------------------------------------- item 9: retries and the baseline
describe('run-tests retries a failing test command once and measures a baseline', () => {
  const setStack = (lines: string) => {
    const p = join(dir, 'zforge.yaml');
    writeFileSync(p, readFileSync(p, 'utf8').replace(/  testCommand: .*\n/, `  testCommand: node t.js\n${lines}`).replace(/  buildCommand: .*\n/, ''));
  };
  /** A test that fails on its first run only (a counter file), or always, or sleeps past the timeout. */
  const FLAKY = "const fs=require('fs');const n=fs.existsSync('n')?Number(fs.readFileSync('n','utf8')):0;fs.writeFileSync('n',String(n+1));console.log('run '+n);process.exit(n===0?4:0)";
  it('flaky: the second run passes; both exits are recorded and the result passes', () => {
    writeFileSync(join(dir, 't.js'), FLAKY);
    setStack('');
    run(['evidence', 'init', '--change', 'k1', '--tier', 'low']);
    const r = run(['run-tests', '--change', 'k1']);
    expect(r.code, r.err).toBe(0);
    expect(JSON.parse(readFileSync(ev('k1', 'test-result.json'), 'utf8'))).toMatchObject({ exitCode: 0, exitCodes: [4, 0], flaky: true });
    const out = readFileSync(ev('k1', 'test-output.txt'), 'utf8');
    expect(out).toContain('run 0');
    expect(out).toContain('run 1');
    expect(out).toContain('the test command failed; running it once more');
  });
  it('a retry that fails with another code is a failure, not flaky', () => {
    writeFileSync(join(dir, 't.js'), "const fs=require('fs');const n=fs.existsSync('n2')?1:0;fs.writeFileSync('n2','x');process.exit(n===0?4:5)");
    setStack('');
    run(['evidence', 'init', '--change', 'k7', '--tier', 'low']);
    expect(run(['run-tests', '--change', 'k7']).code).toBe(1);
    const rec = JSON.parse(readFileSync(ev('k7', 'test-result.json'), 'utf8'));
    expect(rec).toMatchObject({ exitCode: 5, exitCodes: [4, 5] });
    expect(rec.flaky).toBeUndefined();
  });
  it('a test that fails twice the same way is not flaky; testRetries: 0 runs it once', () => {
    writeFileSync(join(dir, 't.js'), "require('fs').appendFileSync('ran','x');process.exit(3)");
    setStack('');
    run(['evidence', 'init', '--change', 'k2', '--tier', 'low']);
    expect(run(['run-tests', '--change', 'k2']).code).toBe(1);
    const rec = JSON.parse(readFileSync(ev('k2', 'test-result.json'), 'utf8'));
    expect(rec).toMatchObject({ exitCode: 3, exitCodes: [3, 3] });
    expect(rec.flaky).toBeUndefined();
    expect(readFileSync(join(dir, 'ran'), 'utf8')).toBe('xx');
    rmSync(join(dir, 'ran'));
    setStack('  testRetries: 0\n');
    run(['evidence', 'init', '--change', 'k3', '--tier', 'low']);
    expect(run(['run-tests', '--change', 'k3']).code).toBe(1);
    expect(JSON.parse(readFileSync(ev('k3', 'test-result.json'), 'utf8')).exitCodes).toBeUndefined();
    expect(readFileSync(join(dir, 'ran'), 'utf8')).toBe('x');
  });
  it('no retry after a timeout', () => {
    writeFileSync(join(dir, 't.js'), "require('fs').appendFileSync('ran','x');setTimeout(()=>{},60000)");
    setStack('');
    run(['evidence', 'init', '--change', 'k4', '--tier', 'low']);
    expect(run(['run-tests', '--change', 'k4', '--timeout-ms', '800']).code).toBe(1);
    expect(readFileSync(join(dir, 'ran'), 'utf8')).toBe('x');
    expect(JSON.parse(readFileSync(ev('k4', 'test-result.json'), 'utf8')).exitCodes).toBeUndefined();
  });
  it('--baseline writes baseline.json (never the test records) and exits 1 when red', () => {
    writeFileSync(join(dir, 't.js'), "console.log('base ghp_abcdefghijklmnopqrstuvwxyz0123');process.exit(2)");
    setStack('');
    run(['evidence', 'init', '--change', 'k5', '--tier', 'low']);
    expect(run(['run-tests', '--change', 'k5', '--baseline']).code).toBe(1);
    expect(existsSync(ev('k5', 'test-result.json'))).toBe(false);
    expect(existsSync(ev('k5', 'test-output.txt'))).toBe(false);
    const b = JSON.parse(readFileSync(ev('k5', 'baseline.json'), 'utf8'));
    expect(b).toMatchObject({ measured: true, command: 'node t.js', exitCode: 2 });
    expect(b.outputTail).toContain('base');
    expect(b.outputTail).not.toContain('ghp_abcdef');
    writeFileSync(join(dir, 't.js'), 'process.exit(0)');
    expect(run(['run-tests', '--change', 'k5', '--baseline']).code).toBe(0);
    expect(JSON.parse(readFileSync(ev('k5', 'baseline.json'), 'utf8'))).toMatchObject({ measured: true, exitCode: 0 });
  });
  it('baseline.json is reserved for evidence write', () => {
    run(['evidence', 'init', '--change', 'k6', '--tier', 'low']);
    for (const n of ['baseline.json', 'ticket.md', 'network.json']) expect(run(['evidence', 'write', '--change', 'k6', '--name', n], { input: '{}' }).code, n).toBe(1);
  });
});

describe('A2 render: stack commands become allow prefixes; metacharacters are refused; deps step has no secrets', async () => {
  const { zforgeConfigSchema } = await import('../src/config/schema.js');
  const { renderWorkflow, stackCommandPrefixes } = await import('../src/ci/workflow.js');
  const { getAdapter } = await import('../src/harness/index.js');
  const { parse: parseYaml } = await import('yaml');
  const base = { client: 'c', harness: 'claude-code', codeHost: { kind: 'github', defaultBranch: 'main' }, deploy: { adapter: 'command', command: 'echo', environment: 'staging', secrets: ['DEPLOY_TOKEN'] } };
  const cfg = (stack: Record<string, string>) => zforgeConfigSchema.parse({ ...base, stack: { language: 'ts', ...stack } });
  it('derives prefixes and passes them to both adapters', () => {
    const c = cfg({ testCommand: 'npm test', buildCommand: 'npm run build', installCommand: 'npm ci' });
    expect(stackCommandPrefixes(c)).toEqual(['npm test', 'npm run build', 'npm ci']);
    const wf = renderWorkflow(c, getAdapter('claude-code'));
    expect(wf).toContain('Bash(npm run build *)');
    expect(wf).toContain('Bash(npm ci *)');
  });
  it.each(['npm test; curl x', 'npm test && rm -rf /', 'npm test | tee', 'echo $HOME', 'npm test `x`', 'a > b', 'npm(test)', 'npm *', 'a,b', 'npm test\nrm'])('refuses %j', (bad) => {
    expect(() => renderWorkflow(cfg({ testCommand: bad }), getAdapter('claude-code'))).toThrow(/shell metacharacters/);
  });
  it('deps step runs installCommand before the harness in both jobs with no env (no secrets, no token)', () => {
    const wf = parseYaml(renderWorkflow(cfg({ testCommand: 'npm test', installCommand: 'npm ci' }), getAdapter('claude-code'))) as Record<string, any>;
    for (const job of ['run', 'deploy']) {
      const steps = wf['jobs'][job].steps as Record<string, any>[];
      const i = steps.findIndex((s) => s['id'] === 'deps');
      expect(i, job).toBeGreaterThan(-1);
      // run job: before the agent. deploy job: after the agent step (so the agent cannot alter the installed
      // dependencies the deploy uses) and before the trusted deploy step.
      if (job === 'run') expect(i).toBeLessThan(steps.findIndex((s) => s['id'] === 'harness'));
      else {
        expect(i).toBeGreaterThan(steps.findIndex((s) => s['id'] === 'harness'));
        expect(i).toBeLessThan(steps.findIndex((s) => s['id'] === 'deploy'));
      }
      expect(steps[i]!['env']).toBeUndefined();
      expect(steps[i]!['run']).toContain('npm ci');
    }
    const none = parseYaml(renderWorkflow(cfg({ testCommand: 'npm test' }), getAdapter('claude-code'))) as Record<string, any>;
    expect((none['jobs']['run'].steps as Record<string, any>[]).some((s) => s['id'] === 'deps')).toBe(false);
  });
  it('A5: deploy.secrets reach ONLY the trusted deploy step; the artifact step uploads the staged evidence (no secrets)', () => {
    const wf = parseYaml(renderWorkflow(cfg({ testCommand: 'npm test' }), getAdapter('claude-code'), { inlinePrelude: true })) as Record<string, any>;
    const text = JSON.stringify(wf);
    expect(text.match(/secrets\.DEPLOY_TOKEN/g)).toHaveLength(1);
    const deploy = (wf['jobs']['deploy'].steps as Record<string, any>[]).find((s) => s['id'] === 'deploy')!;
    expect(deploy['env']['DEPLOY_TOKEN']).toBe('${{ secrets.DEPLOY_TOKEN }}');
    expect(deploy['run']).toContain('ZFORGE_DEPLOY_ALLOWED=1 tcli deploy');
    expect(deploy['run']).toContain('unset GH_TOKEN');
    const agent = (wf['jobs']['deploy'].steps as Record<string, any>[]).find((s) => s['id'] === 'harness')!;
    expect(agent['if']).toContain("steps.predeploy.outputs.need_agent == '1'");
    expect(JSON.stringify(agent)).not.toContain('DEPLOY_TOKEN');
    expect(JSON.stringify(agent)).not.toContain('ZFORGE_DEPLOY_ALLOWED');
    const ids = (wf['jobs']['deploy'].steps as Record<string, any>[]).map((s) => s['id'] ?? s['name']);
    expect(ids.indexOf('predeploy')).toBeLessThan(ids.indexOf('harness'));
    expect(ids.indexOf('harness')).toBeLessThan(ids.indexOf('deploy'));
    // M-1: a trusted restore step right after the agent step (and before deps) rewrites the tree and requires that
    // no untracked or ignored file is left; it never sees deploy secrets.
    expect(ids.indexOf('restore')).toBe(ids.indexOf('harness') + 1);
    const restore = (wf['jobs']['deploy'].steps as Record<string, any>[]).find((s) => s['id'] === 'restore')!;
    expect(restore['run']).toContain('restore_tree');
    expect(restore['run']).toContain('deploy_tree_ok strict');
    expect(JSON.stringify(restore)).not.toContain('DEPLOY_TOKEN');
    // B: the deploy step gets the tip predeploy verified; deps runs AFTER the agent step, right before the deploy.
    expect(deploy['env']['ZFORGE_VERIFIED_TIP']).toBe('${{ steps.predeploy.outputs.tip }}');
    // W3: the run job outputs the verified CODE SIG; predeploy, restore and deploy refuse any other code.
    expect(wf['jobs']['run']['outputs']['code']).toBe('${{ steps.harness.outputs.code }}');
    for (const st of (wf['jobs']['deploy'].steps as Record<string, any>[]).filter((x) => ['predeploy', 'restore', 'deploy'].includes(x['id']))) {
      expect(st['env']['ZFORGE_VERIFIED_CODE'], st['id']).toBe('${{ needs.run.outputs.code }}');
    }
    expect(restore['run']).toContain('the code on the remote tip is not the code the run job verified');
    expect(deploy['run']).toContain('--commit "$DEPLOY_TIP"');
    for (const job of ['run', 'deploy']) {
      const art = (wf['jobs'][job].steps as Record<string, any>[]).find((s) => typeof s['uses'] === 'string' && s['uses'].startsWith('actions/upload-artifact'))!;
      expect(art['if']).toBe('always()');
      expect(art['env']).toBeUndefined();
      expect(art['with']['path']).toBe('${{ runner.temp }}/zforge-evidence-artifact');
    }
  });
});

// ---------------------------------------------------------------- A4 reviewers and await-review
describe('A4 high-tier human reviewer', async () => {
  const { nextStage, STAGES } = await import('../src/gates/gates.js');
  const { reviewApproved } = await import('../src/github/client.js');
  const facts = { specDrafted: true, planDrafted: true, built: true, verified: true, deployed: false };
  it('await-review is a stage between verify and deploy; only the high tier needs it', () => {
    // The AI review stages (when enabled) come between verify and await-review.
    expect(STAGES.indexOf('await-review')).toBeGreaterThan(STAGES.indexOf('verify'));
    expect(STAGES.indexOf('await-review')).toBeLessThan(STAGES.indexOf('deploy'));
    const ap = [{ gate: 'spec' as const, actor: 'a' }, { gate: 'plan' as const, actor: 'a' }];
    const gates = ['spec', 'plan', 'deploy'] as ('spec' | 'plan' | 'deploy')[];
    expect(nextStage(gates, ap, [], facts, 'high')).toBe('await-review');
    expect(nextStage(gates, ap, [], { ...facts, reviewApproved: true }, 'high')).toBe('deploy');
    expect(nextStage(gates, ap, [], facts, 'medium')).toBe('deploy');
    expect(nextStage(gates, ap, [], { ...facts, verified: false }, 'high')).toBe('verify');
  });
  it('reviewApproved: configured non-bot reviewer, last decisive state wins, changes-requested blocks', () => {
    const r = (login: string, state: string, at: string) => ({ login, state, submittedAt: `2026-01-0${at}T00:00:00Z` });
    expect(reviewApproved([r('rev1', 'APPROVED', '1')], ['rev1'])).toBe(true);
    expect(reviewApproved([r('REV1', 'APPROVED', '1')], ['rev1'])).toBe(true);
    expect(reviewApproved([r('alice', 'APPROVED', '1')], ['rev1'])).toBe(false);
    expect(reviewApproved([r('rev1[bot]', 'APPROVED', '1')], ['rev1[bot]'])).toBe(false);
    expect(reviewApproved([r('rev1', 'APPROVED', '1'), r('rev1', 'DISMISSED', '2')], ['rev1'])).toBe(false);
    expect(reviewApproved([r('rev1', 'APPROVED', '1'), r('rev1', 'COMMENTED', '2')], ['rev1'])).toBe(true);
    expect(reviewApproved([r('rev1', 'APPROVED', '2'), r('rev2', 'CHANGES_REQUESTED', '1')], ['rev1', 'rev2'])).toBe(false);
    expect(reviewApproved([], ['rev1'])).toBe(false);
  });
  it('W3 reviewApproved with current commits: only an approval of the current code counts; a stale one is ignored (neither approves nor clears a block)', () => {
    const A = 'a'.repeat(40);
    const B = 'b'.repeat(40);
    const cur = new Set([A]);
    const r = (login: string, state: string, at: string, commitId?: string) => ({ login, state, submittedAt: `2026-01-0${at}T00:00:00Z`, ...(commitId ? { commitId } : {}) });
    expect(reviewApproved([r('rev1', 'APPROVED', '1', A)], ['rev1'], cur)).toBe(true);
    expect(reviewApproved([r('rev1', 'APPROVED', '1', B)], ['rev1'], cur)).toBe(false);
    expect(reviewApproved([r('rev1', 'APPROVED', '1')], ['rev1'], cur)).toBe(false);
    expect(reviewApproved([r('rev1', 'APPROVED', '1', A)], ['rev1'], new Set())).toBe(false);
    // A stale approval does not turn the reviewer's earlier changes-requested into an approval...
    expect(reviewApproved([r('rev1', 'CHANGES_REQUESTED', '1', B), r('rev1', 'APPROVED', '2', B)], ['rev1'], cur)).toBe(false);
    // ...and (M-6) does not clear it either: rev2's changes-requested still blocks rev1's current approval.
    expect(reviewApproved([r('rev2', 'CHANGES_REQUESTED', '1', B), r('rev2', 'APPROVED', '2', B), r('rev1', 'APPROVED', '3', A)], ['rev1', 'rev2'], cur)).toBe(false);
    // A CURRENT approval by rev2 does clear it.
    expect(reviewApproved([r('rev2', 'CHANGES_REQUESTED', '1', B), r('rev2', 'APPROVED', '2', A), r('rev1', 'APPROVED', '3', A)], ['rev1', 'rev2'], cur)).toBe(true);
    expect(reviewApproved([r('rev2', 'CHANGES_REQUESTED', '1', B), r('rev1', 'APPROVED', '3', A)], ['rev1', 'rev2'], cur)).toBe(false);
  });
  it('validate-config fails when the high tier is configured and reviewers is empty', () => {
    const p = join(dir, 'zforge.yaml');
    expect(run(['validate-config']).code).toBe(0);
    writeFileSync(p, readFileSync(p, 'utf8').replace('reviewers:\n  - octocat\n', ''));
    const r = run(['validate-config']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('reviewers');
    const noHigh = readFileSync(p, 'utf8').replace(/tiers:\n  rules:[\s\S]*?(?=\nthirdParty:)/, 'tiers:\n  rules: []');
    writeFileSync(p, noHigh);
    expect(run(['validate-config']).code, run(['validate-config']).err).toBe(0);
    writeFileSync(p, noHigh.replace('tiers:\n', 'tiers:\n  default: high\n'));
    expect(run(['validate-config']).code).toBe(1);
  });
  it('validate-config --deploy-approval prints the deploy approval mode', () => {
    expect(run(['validate-config', '--deploy-approval']).out).toBe('environment\n');
    const p = join(dir, 'zforge.yaml');
    writeFileSync(p, readFileSync(p, 'utf8').replace(/^deploy:\n/m, 'deploy:\n  approval: label\n'));
    expect(run(['validate-config', '--deploy-approval']).out).toBe('label\n');
  });
  it('validate-config --reviewers prints the logins; bad logins are schema errors', () => {
    expect(run(['validate-config', '--reviewers']).out).toBe('octocat\n');
    const p = join(dir, 'zforge.yaml');
    writeFileSync(p, readFileSync(p, 'utf8').replace('  - octocat', '  - "bad login;"'));
    expect(run(['validate-config']).code).toBe(1);
  });
  it('facts --pr computes reviewApproved from the configured reviewers', () => {
    run(['evidence', 'init', '--change', 'v1', '--tier', 'high']);
    const PATH = stubGh({ 'api repos/o/r/pulls/9/reviews --paginate --slurp': JSON.stringify([[{ user: { login: 'octocat' }, state: 'APPROVED', submitted_at: '2026-01-01T00:00:00Z', commit_id: 'a'.repeat(40) }]]), 'api repos/o/r/issues/9/comments --paginate --slurp': '[[]]' });
    const r = run(['facts', '--change', 'v1', '--pr', '9', '--repo', 'o/r'], { env: { PATH } });
    expect(r.code, r.err).toBe(0);
    // W3 (M-5): without --review-commits no approval counts (fail closed).
    expect(JSON.parse(r.out)['reviewApproved']).toBe(false);
    // W3: with --review-commits only an approval of a listed commit (same CODE SIG as the tip) counts.
    const f = (rc: string) => run(['facts', '--change', 'v1', '--pr', '9', '--repo', 'o/r', '--review-commits', rc], { env: { PATH } });
    expect(JSON.parse(f('a'.repeat(40)).out)['reviewApproved']).toBe(true);
    expect(JSON.parse(f(`${'b'.repeat(40)},${'a'.repeat(40)}`).out)['reviewApproved']).toBe(true);
    expect(JSON.parse(f('').out)['reviewApproved']).toBe(false);
    expect(JSON.parse(f('b'.repeat(40)).out)['reviewApproved']).toBe(false);
    expect(f('nope').code).toBe(2);
  });
  it('m-1: facts --pr treats approvals older than the newest workflow revocation marker as stale (spec and plan)', () => {
    run(['evidence', 'init', '--change', 'v2', '--tier', 'medium']);
    const comments = (login: string) => JSON.stringify([[
      { body: 'hello', user: { login: 'github-actions[bot]' }, created_at: '2030-01-01T00:00:00Z' },
      { body: 'x <!-- zforge:revoke-approvals --> y', user: { login }, created_at: '2029-06-01T00:00:00Z' },
    ]]);
    const map = (login: string) => ({
      'api repos/o/r/pulls/9/reviews --paginate --slurp': '[[]]',
      'api repos/o/r/issues/9/comments --paginate --slurp': comments(login),
    });
    const r = run(['facts', '--change', 'v2', '--pr', '9', '--repo', 'o/r'], { env: { PATH: stubGh(map('github-actions[bot]')) } });
    expect(r.code, r.err).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({ specUpdatedAt: '2029-06-01T00:00:00.000Z', planUpdatedAt: '2029-06-01T00:00:00.000Z' });
    // Only the workflow's own markers count (anyone else's comment cannot block approvals).
    const o = JSON.parse(run(['facts', '--change', 'v2', '--pr', '9', '--repo', 'o/r'], { env: { PATH: stubGh(map('mallory')) } }).out);
    expect(o['specUpdatedAt']).toBeUndefined();
  });
});

// ---------------------------------------------------------------- A5 deploy refusal and hook
describe('A5 deploy hardening', async () => {
  const { invokesDeploy } = await import('../src/cli/hook.js');
  it('deploy refuses without ZFORGE_DEPLOY_ALLOWED=1', () => {
    run(['evidence', 'init', '--change', 'd1', '--tier', 'low']);
    const r = run(['deploy', '--change', 'd1'], { env: { ZFORGE_DEPLOY_ALLOWED: undefined } });
    expect(r.code).toBe(1);
    expect(r.err).toContain('ZFORGE_DEPLOY_ALLOWED');
    expect(run(['deploy', '--change', 'd1'], { env: { ZFORGE_DEPLOY_ALLOWED: 'yes' } }).err).toContain('ZFORGE_DEPLOY_ALLOWED');
  });
  it('B: deploy --commit must be a 40-hex commit SHA', () => {
    run(['evidence', 'init', '--change', 'd2', '--tier', 'low']);
    const r = run(['deploy', '--change', 'd2', '--commit', 'HEAD'], { env: { ZFORGE_DEPLOY_ALLOWED: '1' } });
    expect(r.code).not.toBe(0);
    expect(r.err).toContain('--commit');
  });
  it('the pre-deploy hook matcher sees through a backslash-newline continuation', () => {
    expect(invokesDeploy('node .zforge/zforge.mjs \\\ndeploy --change x')).toBe(true);
    expect(invokesDeploy('node .zforge/zforge.mjs \\\r\n  deploy --change x')).toBe(true);
    expect(invokesDeploy('node .zforge/zforge.mjs evidence verify \\\n --change x')).toBe(false);
  });
});

// ---------------------------------------------------------------- A6 approver authority
describe('A6 approver authority', async () => {
  const { authorisedApprovals, GhCliClient } = await import('../src/github/client.js');
  const fake = (answers: Record<string, { stdout: string; exitCode: number }>) => {
    const calls: string[] = [];
    const runner = async (_c: string, args: string[]) => { calls.push(args.join(' ')); return answers[args.join(' ')] ?? { stdout: '', exitCode: 1 }; };
    return { runner, calls };
  };
  it('GhCliClient.permission reads role_name (else permission); failures are null', async () => {
    const { runner } = fake({
      'api repos/o/r/collaborators/w/permission': { stdout: '{"permission":"write","role_name":"write"}', exitCode: 0 },
      'api repos/o/r/collaborators/m/permission': { stdout: '{"permission":"write","role_name":"maintain"}', exitCode: 0 },
      'api repos/o/r/collaborators/t/permission': { stdout: '{"permission":"read","role_name":"triage"}', exitCode: 0 },
      'api repos/o/r/collaborators/x/permission': { stdout: 'not json', exitCode: 0 },
    });
    const gh = new GhCliClient(runner, 'o/r');
    expect(await gh.permission('w')).toBe('write');
    expect(await gh.permission('m')).toBe('maintain');
    expect(await gh.permission('t')).toBe('triage');
    expect(await gh.permission('x')).toBeNull();
    expect(await gh.permission('gone')).toBeNull();
    expect(await gh.permission('bad/login')).toBeNull();
  });
  it('authorisedApprovals: bots ([bot] and --bots) ignored, triage/read ignored, write/maintain/admin count, one lookup per login', async () => {
    const roles: Record<string, string> = { w: 'write', m: 'maintain', a: 'admin', t: 'triage', r: 'read' };
    const asked: string[] = [];
    const perm = async (l: string) => { asked.push(l); return roles[l] ?? null; };
    const ap = (actor: string) => ({ gate: 'spec' as const, actor });
    const out = await authorisedApprovals([ap('w'), ap('m'), ap('a'), ap('t'), ap('r'), ap('nobody'), ap('dependabot[bot]'), ap('mybot'), ap('w')], perm, ['mybot']);
    expect(out.map((x) => x.actor)).toEqual(['w', 'm', 'a', 'w']);
    expect(asked).toEqual(['w', 'm', 'a', 't', 'r', 'nobody']);
  });
  it('authorisedApprovals with a reviewer list: only spec and plan are limited to it, in any letter case, on top of the other checks', async () => {
    const roles: Record<string, string> = { dev: 'write', alice: 'write', reader: 'read', 'ci-bot': 'write' };
    const asked: string[] = [];
    const perm = async (l: string) => { asked.push(l); return roles[l.toLowerCase()] ?? null; };
    const all = (actor: string) => (['spec', 'plan', 'deploy'] as const).map((gate) => ({ gate, actor }));
    const gates = async (actor: string, approvers?: string[], extra: string[] = []) => (await authorisedApprovals(all(actor), perm, extra, approvers)).map((a) => a.gate);
    expect(await gates('dev')).toEqual(['spec', 'plan', 'deploy']);
    expect(await gates('dev', ['alice'])).toEqual(['deploy']);
    expect(await gates('Alice', ['aLICE'])).toEqual(['spec', 'plan', 'deploy']);
    expect(await gates('reader', ['reader'])).toEqual([]);
    expect(await gates('ci-bot', ['ci-bot'], ['ci-bot'])).toEqual([]);
    expect(await gates('renovate[bot]', ['renovate[bot]'])).toEqual([]);
    expect(await gates('dev', [])).toEqual(['deploy']);
    // Nobody is looked up for a gate the list already refuses.
    asked.length = 0;
    await authorisedApprovals([{ gate: 'spec', actor: 'dev' }], perm, [], ['alice']);
    expect(asked).toEqual([]);
  });
  it('next-stage --pr with approvals.reviewersOnly: a writer outside reviewers does not count; a newer add by one voids a reviewer approval', () => {
    writeFileSync(join(dir, 'zforge.yaml'), `${readFileSync(join(dir, 'zforge.yaml'), 'utf8').replace(/^reviewers:.*\n(?: +- .*\n)*/m, '')}\nreviewers: [Alice]\napprovals:\n  reviewersOnly: true\n`);
    const facts = '{"specDrafted":true,"planDrafted":false,"built":false,"verified":false,"deployed":false}';
    const add = (id: number, login: string) => ({ id, event: 'labeled', label: { name: 'zforge:spec-approved' }, actor: { login }, created_at: `2026-01-0${id}T00:00:00Z` });
    const stage = (...events: object[]) => {
      const write = '{"permission":"write","role_name":"write"}';
      const PATH = stubGh({ 'api repos/o/r/issues/7/events --paginate --slurp': JSON.stringify([events]), 'api repos/o/r/collaborators/dev/permission': write, 'api repos/o/r/collaborators/alice/permission': write });
      return run(['next-stage', '--tier', 'medium', '--facts', facts, '--pr', '7', '--repo', 'o/r'], { env: { PATH } });
    };
    expect(stage(add(1, 'dev')).out).toBe('await-spec-approval\n');
    expect(stage(add(1, 'alice')).out).toBe('draft-plan\n');
    expect(stage(add(1, 'alice'), add(2, 'dev')).out).toBe('await-spec-approval\n');
  });
  it('next-stage --pr ignores a triage-role approver and counts a maintainer', () => {
    run(['evidence', 'init', '--change', 'n1', '--tier', 'medium']);
    const facts = '{"specDrafted":true,"planDrafted":false,"built":false,"verified":false,"deployed":false}';
    const ev1 = (login: string) => JSON.stringify([[{ id: 1, event: 'labeled', label: { name: 'zforge:spec-approved' }, actor: { login }, created_at: '2026-01-01T00:00:00Z' }]]);
    let PATH = stubGh({ 'api repos/o/r/issues/7/events --paginate --slurp': ev1('tri'), 'api repos/o/r/collaborators/tri/permission': '{"permission":"read","role_name":"triage"}' });
    expect(run(['next-stage', '--tier', 'medium', '--facts', facts, '--pr', '7', '--repo', 'o/r'], { env: { PATH } }).out).toBe('await-spec-approval\n');
    PATH = stubGh({ 'api repos/o/r/issues/7/events --paginate --slurp': ev1('mai'), 'api repos/o/r/collaborators/mai/permission': '{"permission":"write","role_name":"maintain"}' });
    expect(run(['next-stage', '--tier', 'medium', '--facts', facts, '--pr', '7', '--repo', 'o/r'], { env: { PATH } }).out).toBe('draft-plan\n');
  });
});

// ---------------------------------------------------------------- A2/A4 scaffold, A3 registry
describe('scaffold and registry for the new config fields', async () => {
  const { installZforge } = await import('../src/install/install.js');
  const { freshRegistry } = await import('./helpers/fresh-fixture.js');
  const { PINNED_ACTIONS } = await import('../src/ci/workflow.js');
  it('scaffolds installCommand npm ci and an empty reviewers list that validate-config rejects until set (high example rule)', () => {
    const t = join(dir, 'target');
    mkdirSync(t);
    spawnSync('git', ['init', '-q', t]);
    // An npm project: the installer takes its commands from the files it finds.
    writeFileSync(join(t, 'package.json'), '{}');
    writeFileSync(join(t, 'package-lock.json'), '{}');
    const cli = join(dir, 'zforge.mjs');
    writeFileSync(cli, '// cli');
    const r = installZforge({ target: t, harness: 'claude-code', client: 'acme', cliPath: cli, registryPath: freshRegistry(dir) });
    const y = readFileSync(join(t, 'zforge.yaml'), 'utf8');
    expect(y).toContain('installCommand: npm ci');
    expect(y).toMatch(/reviewers: \[\]/);
    expect(r.warnings.join('\n')).toMatch(/reviewers/);
    expect(readFileSync(join(t, '.github/workflows/zforge.yml'), 'utf8')).toContain('id: deps');
    const v = run(['validate-config', '--config', join(t, 'zforge.yaml')]);
    expect(v.code).toBe(1);
    expect(v.err).toContain('reviewers');
  });
  it('third-party.json records every pinned action, incl. actions/upload-artifact', () => {
    const reg = JSON.parse(readFileSync(resolve('third-party.json'), 'utf8')) as { name: string; version: string; license: string }[];
    for (const ref of Object.values(PINNED_ACTIONS)) {
      const [name, version] = ref.split('@');
      expect(reg.find((e) => e.name === name && e.version === version), ref).toBeDefined();
    }
    expect(reg.find((e) => e.name === 'actions/upload-artifact')?.license).toBe('MIT');
  });
});

// ---------------------------------------------------------------- docs guards (B3, B4, B6, C2, A5d)
describe('docs stay honest', () => {
  const doc = (p: string) => readFileSync(resolve(p), 'utf8');
  it('C2: docs/status.md names the commands and records no hard-coded test counts', () => {
    const st = doc('docs/status.md');
    expect(st).toContain('npm test');
    expect(st).toContain('npx tsc --noEmit');
    expect(st).toContain('npm run bundle');
    expect(st).not.toMatch(/\b\d+ (tests|test files)\b/);
    expect(st).toContain('## Deviations from the spec');
  });
  it('B6: the set-up guide lists every PROTECTED_OWNED_PATHS entry for CODEOWNERS', async () => {
    const { PROTECTED_OWNED_PATHS } = await import('../src/install/install.js');
    const ob = doc('docs/guides/set-up-by-hand.md');
    for (const p of PROTECTED_OWNED_PATHS) expect(ob, p).toContain(`\`${p}\``);
  });
  it('A5d/B3: no doc claims a non-forgeable evidence gate; stale approvals are described by the trusted commit date', () => {
    const guides = readdirSync('docs/guides').map((f) => `docs/guides/${f}`);
    const pages = ['README.md', 'docs/cli.md', 'docs/workflow.md', 'docs/onboarding.md', 'docs/status.md', 'docs/get-started.md', 'docs/daily-use.md', 'docs/how-it-works.md', 'docs/security.md', ...guides];
    for (const p of pages) expect(doc(p), p).not.toMatch(/non-forgeable/i);
    expect(doc('docs/workflow.md')).toContain('## Evidence records versus security gates');
    expect(doc('docs/workflow.md')).toMatch(/TRUSTED timestamp/);
    expect(doc('docs/daily-use.md')).toMatch(/trusted persisted commit date/);
  });
  it('A (wave 2): the trusted test run is documented as a quality control, not a security gate, with its honest limits', () => {
    for (const p of ['docs/workflow.md', 'docs/status.md', 'docs/cli.md', 'README.md']) {
      expect(doc(p), p).toMatch(/trusted test run is a QUALITY CONTROL, not a security gate/);
      expect(doc(p), p).not.toMatch(/security gates? (are|is)[^.]*trusted test run/i);
    }
    const wfd = doc('docs/workflow.md');
    expect(wfd).toMatch(/\/proc\/<pid>\/environ/);
    expect(wfd).toMatch(/daemon/);
    expect(wfd).toMatch(/deploy\.secrets[^.]*reach agent-authored code/);
    expect(doc('README.md')).toMatch(/deploy\.secrets[^.]*reach agent-authored code/);
    expect(doc('acceptance/phase1b.md')).toMatch(/deploy\.secrets[^.]*reach agent-authored code/);
    // I-2: no overclaim; install scripts with passwordless sudo can overwrite system binaries within the job.
    expect(wfd).toMatch(/passwordless `sudo`, so they CAN overwrite system binaries/);
    expect(wfd).not.toMatch(/still cannot plant/);
  });
  it('B4: the guides cover the PR-creation setting, GITHUB_TOKEN not triggering CI, and deploy secrets', () => {
    const ob = doc('docs/guides/set-up-by-hand.md');
    expect(ob).toContain('Allow GitHub Actions to create and approve pull requests');
    expect(ob).toMatch(/do NOT trigger the client's own CI/);
    expect(ob).toMatch(/RECOMMENDED: \(a\)/);
    expect(ob).toContain('deploy.secrets');
    for (const p of ['docs/guides/sign-in.md', 'docs/guides/copilot.md']) expect(doc(p), p).toMatch(/NO repository permissions beyond Copilot Requests/);
  });
});

// ---------------------------------------------------------------- B1 clock
describe('B1 the 180-day rule is clock-injectable and committed fixtures never depend on the wall clock', async () => {
  const { validateConfigProblems } = await import('../src/cli/stage.js');
  const { loadConfig } = await import('../src/config/load.js');
  const DAY = 86_400_000;
  it('fresh fixtures pass today and fail 400 days later (the failure mode is understood)', () => {
    const cfg = loadConfig(join(dir, 'zforge.yaml'));
    expect(validateConfigProblems(cfg, new Date())).toEqual([]);
    const later = validateConfigProblems(cfg, new Date(Date.now() + 400 * DAY));
    expect(later.length).toBeGreaterThan(0);
    expect(later.every((p) => p.startsWith('thirdParty: '))).toBe(true);
  });
  it('the committed fixture passes at its own review date and fails 400 days after it', () => {
    const cfg = loadConfig(resolve('test/fixtures/zforge.valid.yaml'));
    const at = Date.parse(cfg.thirdParty[0]!.reviewedAt);
    expect(validateConfigProblems(cfg, new Date(at + DAY))).toEqual([]);
    expect(validateConfigProblems(cfg, new Date(at + 400 * DAY)).length).toBeGreaterThan(0);
  });
  it('freshFixture refuses to silently replace nothing', async () => {
    const src = readFileSync(resolve('test/helpers/fresh-fixture.ts'), 'utf8');
    expect(src).toContain("throw new Error('freshFixture: no reviewedAt replaced");
    expect(src).toContain("throw new Error('freshRegistry: no reviewedAt to replace");
  });
  it('no test copies the committed fixture into a place where validate-config or install reads it', () => {
    const files = ['test/helpers/workflow-exec.ts', ...readdirSync('test').filter((n) => n.startsWith('workflow-exec-') && n.endsWith('.test.ts')).map((n) => `test/${n}`)];
    expect(files.length).toBeGreaterThan(4);
    for (const f of files) expect(readFileSync(resolve(f), 'utf8'), f).not.toMatch(/copyFileSync\(ZFORGE_YAML/);
  });
});

// ---------------------------------------------------------------- B2
describe('B2 README, decisions and spec status', () => {
  it('README links the docs and acceptance; decisions.md has every ruling and the owner decisions; spec status updated', () => {
    const rd = readFileSync(resolve('README.md'), 'utf8');
    for (const l of ['docs/get-started.md', 'docs/guides/set-up-by-hand.md', 'docs/workflow.md', 'docs/cli.md', 'docs/status.md', 'acceptance/', 'npm run bundle', 'npm test']) expect(rd, l).toContain(l);
    const dec = readFileSync(resolve('docs/decisions.md'), 'utf8');
    for (const k of ['Approach C', 'API key', 'TypeScript', 'Cursor adapter DEFERRED', '~/.local', 'Cost']) expect(dec, k).toContain(k);
    expect((dec.match(/^\d+\. /gm) ?? []).length).toBeGreaterThanOrEqual(30);
    expect(readFileSync(resolve('docs/superpowers/specs/2026-12-09-adaptive-software-factory-design.md'), 'utf8')).toContain('Status: approved; implemented in Phase 1/1b (see docs/status.md)');
  });
});

// ---------------------------------------------------------------- B6
describe('B6 hygiene', () => {
  it('Node 22 everywhere: workflow setup-node, bundle target, engines', async () => {
    const { renderWorkflow } = await import('../src/ci/workflow.js');
    const { getAdapter } = await import('../src/harness/index.js');
    const { loadConfig } = await import('../src/config/load.js');
    const wf = renderWorkflow(loadConfig(join(dir, 'zforge.yaml')), getAdapter('claude-code'));
    expect(wf).toContain('node-version: 22');
    expect(wf).not.toContain('node-version: 20');
    expect(readFileSync(resolve('scripts/bundle.mjs'), 'utf8')).toContain("target: 'node22'");
    for (const p of ['package.json', 'sample-app/package.json']) expect(JSON.parse(readFileSync(resolve(p), 'utf8')).engines.node, p).toBe('>=22');
  });
  it('package.json has a typecheck script and no empty author/keywords leftovers', () => {
    const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
    expect(pkg.scripts.typecheck).toBe('tsc --noEmit');
    expect(pkg.author).toBeUndefined();
    expect(pkg.keywords.length).toBeGreaterThan(0);
  });
  it('no committed absolute local path or personal identifier outside the ledger', () => {
    const r = spawnSync('git', ['grep', '-n', '-I', '-E', '/home/admin1|imishravesh|@gmail', '--', '.', ':!.superpowers', ':!test/final-fixes.test.ts'], { encoding: 'utf8' });
    expect(r.stdout).toBe('');
  });
  it('src/version.ts points at the test that asserts it; sample-app/zforge.yaml has no unresolved TODO', () => {
    const v = readFileSync(resolve('src/version.ts'), 'utf8');
    const m = /asserted in (test\/[\w.-]+)/.exec(v)!;
    expect(readFileSync(resolve(m[1]!), 'utf8')).toContain('ZFORGE_VERSION');
    expect(readFileSync(resolve('sample-app/zforge.yaml'), 'utf8')).not.toContain('TODO');
  });
  it('no skill or doc says deploy happens after merge', () => {
    for (const p of ['core/skills/zforge-deploy/SKILL.md', 'docs/guides/deploy.md', 'docs/guides/set-up-by-hand.md', 'docs/workflow.md']) expect(readFileSync(resolve(p), 'utf8'), p).not.toMatch(/merged zforge change/i);
  });
});
