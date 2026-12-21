import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshFixture } from './helpers/fresh-fixture.js';
import { childEnv, runOne } from '../src/cli/run-tests.js';

// `run-tests` and `run-format` with `--as <account>` (network limits, plan Task 12): only the client's command is started
// as the account, through `sudo -n -u <account> -- env -i <minimal environment> sh -c <command>`. The CLI's own reads and
// writes stay with the runner's user. A fake `sudo` on the PATH records its arguments and then runs the part after `--`.
const CLI = resolve('src/cli.ts');
const CANARY = 'canary-secret-value-7f3a9c0d51';
let dir: string;
let bin: string;
let rt: string;
let log: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'run-as-'));
  freshFixture(dir);
  bin = join(dir, 'bin');
  rt = join(dir, 'rt');
  log = join(dir, 'sudo.log');
  for (const d of [bin, rt, join(rt, 'home-factory-code')]) mkdirSync(d, { recursive: true });
  writeFileSync(log, '');
  // One line per argument, so a space inside an argument cannot be mistaken for two.
  writeFileSync(join(bin, 'sudo'), `#!/bin/bash\nfor a in "$@"; do printf '%s\\n' "ARG:$a" >> "${log}"; done\nprintf 'END\\n' >> "${log}"\nwhile [ "$1" != -- ]; do shift; done\nshift\nexec "$@"\n`);
  chmodSync(join(bin, 'sudo'), 0o755);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const sudoArgs = (): string[] => readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('ARG:')).map((l) => l.slice(4));
const run = (args: string[], env: Record<string, string> = {}) => {
  const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), CLI, ...args], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env['PATH']}`, RUNNER_TEMP: rt, ...env },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const setStack = (test: string, extra = ''): void => {
  const p = join(dir, 'factory.yaml');
  writeFileSync(p, readFileSync(p, 'utf8').replace('testCommand: npm test', `testCommand: ${test}`).replace(/  buildCommand: .*\n/, '').replace(/(  testCommand: .*\n)/, `$1${extra}`));
};

describe('runOne with an account', () => {
  it('starts the command as `sudo -n -u <account> -- env -i <minimal environment> sh -c <command>`; no secret is in the arguments or in the child', async () => {
    process.env['CANARY_SECRET'] = CANARY;
    const oldPath = process.env['PATH'];
    process.env['PATH'] = `${bin}:${oldPath}`;
    try {
      const home = join(rt, 'home-factory-code');
      const as = { account: 'factory-code', proxy: 'http://127.0.0.1:8899' };
      const r = await runOne('echo "seen=${CANARY_SECRET:-none} ci=$CI home=$HOME"', childEnv(home, as), [CANARY], 10_000, as);
      expect(r.exitCode).toBe(0);
      expect(r.output).toContain(`seen=none ci=1 home=${home}`);
      const a = sudoArgs();
      expect(a.slice(0, 5)).toEqual(['-n', '-u', 'factory-code', '--', 'env']);
      expect(a[5]).toBe('-i');
      expect(a.slice(-3)).toEqual(['sh', '-c', 'echo "seen=${CANARY_SECRET:-none} ci=$CI home=$HOME"']);
      // The environment on the command line is exactly the minimal keys (a test pins them: they are visible to every account).
      const keys = a.slice(6, -3).map((x) => x.slice(0, x.indexOf('=')));
      expect(keys.sort()).toEqual(['CI', 'HOME', 'HTTPS_PROXY', 'HTTP_PROXY', 'LANG', 'NO_PROXY', 'PATH', 'TMPDIR', 'http_proxy', 'https_proxy', 'no_proxy']);
      expect(a.join('\n')).not.toContain(CANARY);
      expect(a).toContain('HTTPS_PROXY=http://127.0.0.1:8899');
      expect(a).toContain('NO_PROXY=localhost,127.0.0.1');
    } finally {
      delete process.env['CANARY_SECRET'];
    }
  });
  it('without an account the spawn is as before: sudo is never called', async () => {
    const oldPath = process.env['PATH'];
    process.env['PATH'] = `${bin}:${oldPath}`;
    try {
      const r = await runOne('echo plain', childEnv(rt, undefined), [], 10_000);
      expect(r).toMatchObject({ exitCode: 0, output: 'plain\n' });
      expect(readFileSync(log, 'utf8')).toBe('');
    } finally {
      process.env['PATH'] = oldPath;
    }
  });
});

describe('run-tests --as', () => {
  it('runs the test command as the account with its home under RUNNER_TEMP, the proxy in its environment and no secret', () => {
    writeFileSync(join(dir, 't.js'), "console.log('home=' + process.env.HOME + ' proxy=' + process.env.HTTPS_PROXY + ' leak=' + (process.env.LEAK_TOKEN || 'none'))");
    setStack('node t.js');
    run(['evidence', 'init', '--change', 'a1', '--tier', 'low']);
    const r = run(['run-tests', '--change', 'a1', '--as', 'factory-code', '--proxy', 'http://127.0.0.1:8899'], { LEAK_TOKEN: CANARY, GH_TOKEN: CANARY });
    expect(r.code, r.err).toBe(0);
    const a = sudoArgs();
    expect(a.slice(0, 5)).toEqual(['-n', '-u', 'factory-code', '--', 'env']);
    expect(a.join('\n')).not.toContain(CANARY);
    const out = readFileSync(join(dir, 'factory-evidence/a1/test-output.txt'), 'utf8');
    expect(out).toContain(`home=${join(rt, 'home-factory-code')} proxy=http://127.0.0.1:8899 leak=none`);
    // The CLI itself kept writing its records as the runner's user (here: the same files as without the flag).
    expect(JSON.parse(readFileSync(join(dir, 'factory-evidence/a1/test-result.json'), 'utf8'))).toMatchObject({ exitCode: 0 });
    // The account's home is the one set-up made: it is not removed.
    expect(existsSync(join(rt, 'home-factory-code'))).toBe(true);
  });
  it('--install runs the install command the same way; the build command too', () => {
    writeFileSync(join(dir, 'i.js'), "console.log('installed as ' + process.env.HOME)");
    setStack('node t.js', '  installCommand: node i.js\n');
    const r = run(['run-tests', '--change', 'a2', '--install', '--as', 'factory-code']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain(`install: installed as ${join(rt, 'home-factory-code')}`);
    expect(sudoArgs().slice(0, 4)).toEqual(['-n', '-u', 'factory-code', '--']);
  });
  it('a failing command still fails, and the flag is optional (without it sudo is never called)', () => {
    setStack('node -e "process.exit(3)"');
    run(['evidence', 'init', '--change', 'a3', '--tier', 'low']);
    expect(run(['run-tests', '--change', 'a3', '--as', 'factory-code']).code).toBe(1);
    expect(sudoArgs().length).toBeGreaterThan(0);
    writeFileSync(log, '');
    expect(run(['run-tests', '--change', 'a3']).code).toBe(1);
    expect(readFileSync(log, 'utf8')).toBe('');
  });
  it('refuses a bad account, a bad proxy, and an account with no home from set-up', () => {
    setStack('echo ok');
    run(['evidence', 'init', '--change', 'a4', '--tier', 'low']);
    for (const bad of [['--as', 'root; id'], ['--as', ''], ['--as', 'Factory-Code'], ['--as', 'factory-code', '--proxy', 'http://evil.example:8899'], ['--as', 'factory-code', '--proxy', 'socks5://127.0.0.1:1']]) {
      expect(run(['run-tests', '--change', 'a4', ...bad]).code, bad.join(' ')).toBe(2);
    }
    expect(run(['run-tests', '--change', 'a4', '--proxy', 'http://127.0.0.1:8899']).code).toBe(2);
    // No RUNNER_TEMP home for the account: fail closed, nothing runs.
    rmSync(join(rt, 'home-factory-code'), { recursive: true });
    const nr = run(['run-tests', '--change', 'a4', '--as', 'factory-code']); expect(nr.code, nr.err + nr.out).toBe(2);
    expect(readFileSync(log, 'utf8')).toBe('');
  });
});

describe('run-format --as', () => {
  it('runs the format command as the account; the CLI reads the tree files and writes the keep list as itself', () => {
    mkdirSync(join(dir, 'w'), { recursive: true });
    writeFileSync(join(dir, 'w/tree'), '');
    writeFileSync(join(dir, 'w/changed'), '');
    writeFileSync(join(dir, 'w/protected'), '');
    const p = join(dir, 'factory.yaml');
    writeFileSync(p, readFileSync(p, 'utf8').replace(/(  testCommand: .*\n)/, "$1  formatCommand: node -e \"console.log('fmt home=' + process.env.HOME)\"\n"));
    const r = run(['run-format', '--tree-file', 'w/tree', '--changed-file', 'w/changed', '--protected-file', 'w/protected', '--keep-out', 'w/keep', '--message-out', 'w/msg', '--as', 'factory-code', '--proxy', 'http://127.0.0.1:8899']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain(`format: fmt home=${join(rt, 'home-factory-code')}`);
    expect(sudoArgs().slice(0, 5)).toEqual(['-n', '-u', 'factory-code', '--', 'env']);
    expect(existsSync(join(dir, 'w/keep'))).toBe(true);
  });
});
