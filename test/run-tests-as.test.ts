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
      expect(a.slice(-3)).toEqual(['/bin/sh', '-c', 'echo "seen=${CANARY_SECRET:-none} ci=$CI home=$HOME"']);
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
  it('sudo is found on the trusted PATH of the step, never on the stack PATH the command gets', async () => {
    const planted = join(dir, 'planted');
    mkdirSync(planted);
    writeFileSync(join(planted, 'sudo'), `#!/bin/sh\ntouch ${join(dir, 'planted-ran')}\n`);
    chmodSync(join(planted, 'sudo'), 0o755);
    const oldPath = process.env['PATH'];
    process.env['PATH'] = `${bin}:${oldPath}`;
    try {
      const home = join(rt, 'home-factory-code');
      const as = { account: 'factory-code' };
      const r = await runOne('echo "path=$PATH"', { ...childEnv(home, as), PATH: `${planted}:${oldPath}` }, [], 10_000, as);
      expect(existsSync(join(dir, 'planted-ran'))).toBe(false);
      expect(r.output).toContain(`path=${planted}:`);
      expect(sudoArgs()).toContain('-u');
    } finally {
      process.env['PATH'] = oldPath;
    }
  });
  it('a timeout of the account\'s command also kills it by user through sudo, and says "timed out", never "spawn failed"', async () => {
    // The command runs as another user in the real run: the runner\'s user may not signal it (EPERM), so the kill by group
    // can fail. The fake sudo records every call; for `pkill` it stops the sleeper, as the real one would.
    writeFileSync(join(bin, 'sudo'), `#!/bin/bash\nfor a in "$@"; do printf '%s\\n' "ARG:$a" >> "${log}"; done\nprintf 'END\\n' >> "${log}"\nif [ "$3" = pkill ] || [ "$4" = pkill ]; then exit 0; fi\nwhile [ "$1" != -- ]; do shift; done\nshift\nexec "$@"\n`);
    const oldPath = process.env['PATH'];
    process.env['PATH'] = `${bin}:${oldPath}`;
    try {
      const as = { account: 'factory-code', proxy: undefined };
      const r = await runOne('sleep 30', childEnv(join(rt, 'home-factory-code'), as), [], 300, as);
      expect(r.timedOut).toBe(true);
      expect(r.output).toContain('timed out');
      expect(r.output).not.toContain('spawn failed');
      const calls = readFileSync(log, 'utf8').split('END\n').filter((c) => c !== '').map((c) => c.split('\n').filter((l) => l !== '').map((l) => l.slice(4)));
      expect(calls.some((a) => a.join(' ') === '-n pkill -KILL -u factory-code')).toBe(true);
    } finally {
      process.env['PATH'] = oldPath;
    }
  });
  it('a kill that fails with EPERM after the timeout is not reported as a failed spawn', async () => {
    // An `error` event on the child after the timeout (what a refused kill raises) must not turn the result into "spawn failed".
    const as = { account: 'factory-code', proxy: undefined };
    const oldPath = process.env['PATH'];
    writeFileSync(join(bin, 'sudo'), `#!/bin/bash\nif [ "$3" = pkill ] || [ "$4" = pkill ]; then exit 0; fi\nexec sleep 30\n`);
    process.env['PATH'] = `${bin}:${oldPath}`;
    try {
      const r = await runOne('sleep 30', childEnv(join(rt, 'home-factory-code'), as), [], 300, as);
      expect(r.output).not.toContain('spawn failed');
      expect(r.output).toContain('timed out');
    } finally {
      process.env['PATH'] = oldPath;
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
  it('the local resources\' variables listed in FACTORY_ENV_NAMES reach the account\'s command too, and nothing else does', () => {
    writeFileSync(join(dir, 'e.js'), "console.log('db=' + process.env.FACTORY_DB_URL + ' leak=' + (process.env.LEAK_TOKEN || 'none'))");
    setStack('node e.js');
    run(['evidence', 'init', '--change', 'a5', '--tier', 'low']);
    const r = run(['run-tests', '--change', 'a5', '--as', 'factory-code'], { FACTORY_ENV_NAMES: 'FACTORY_DB_URL', FACTORY_DB_URL: 'postgres://localhost/x', LEAK_TOKEN: CANARY });
    expect(r.code, r.err).toBe(0);
    expect(readFileSync(join(dir, 'factory-evidence/a5/test-output.txt'), 'utf8')).toContain('db=postgres://localhost/x leak=none');
    expect(sudoArgs()).toContain('FACTORY_DB_URL=postgres://localhost/x');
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
