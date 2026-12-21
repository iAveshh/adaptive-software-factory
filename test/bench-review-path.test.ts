// The PATH rules of the review bench: the runner (which holds the model credential) never resolves a command through a folder
// the agent's account can write. Tests marked "(root only ...)" need root and the account `ubuntu` (or REVIEW_BENCH_TEST_AGENT_USER).
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { agentAccount, handOver, killAccountProcesses, liveProcesses, probePaths, runProbe, takeBack } from './bench/review/isolation.js';
import { APP_TEST_ARGS, removeTrustedHome, trustedBinDir, trustedEnv } from './bench/review/run-case.js';
import { TRUSTED_PATH, TRUSTED_PATH_ENTRIES } from './bench/review/trusted-path.js';

const TEST_USER = process.env['REVIEW_BENCH_TEST_AGENT_USER'] ?? 'ubuntu';
const CAN = process.getuid?.() === 0 && spawnSync('getent', ['passwd', TEST_USER]).status === 0;
const rootIt = (title: string, fn: () => void | Promise<void>, ms = 60_000): void => {
  it(CAN ? `(root only) ${title}` : `(root only: NOT RUN, this process is not root or ${TEST_USER} does not exist) ${title}`, async () => {
    if (!CAN) return;
    await fn();
  }, ms);
};
const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'path-test-'));
  dirs.push(d);
  chmodSync(d, 0o755);
  return d;
};
afterAll(() => {
  for (const d of dirs) {
    spawnSync('chmod', ['-R', 'u+rwX', d]);
    rmSync(d, { recursive: true, force: true });
  }
});
const src = (f: string): string => readFileSync(resolve('test/bench/review', f), 'utf8');
const ci = (): string => readFileSync(resolve('.github/review-bench/ci.sh'), 'utf8');

describe('the PATH of the trusted side (the runner)', () => {
  it('TRUSTED_PATH is only system folders, every entry absolute', () => {
    expect(TRUSTED_PATH).toBe('/usr/sbin:/usr/bin:/sbin:/bin');
    expect(TRUSTED_PATH_ENTRIES.every((e) => e.startsWith('/') && !e.startsWith('/opt') && !e.includes('hostedtoolcache'))).toBe(true);
  });
  it('trustedEnv never inherits PATH', () => {
    const before = process.env['PATH'];
    process.env['PATH'] = '/opt/hostedtoolcache/node/22/x64/bin:/opt/pipx_bin:/usr/bin';
    try {
      expect(trustedEnv()['PATH']).toBe(`${trustedBinDir()}:${TRUSTED_PATH}`);
      expect(trustedEnv()['PATH']).not.toMatch(/opt|hostedtoolcache|pipx/);
    } finally {
      process.env['PATH'] = before;
    }
  });
  it('static: no file of the trusted side reads the inherited PATH for a command it starts', () => {
    for (const f of ['isolation.ts', 'run-case.ts', 'run.bench.ts', 'set.ts', 'guard.ts']) {
      const text = src(f);
      expect(text, f).not.toMatch(/process\.env\.PATH|process\.env\[['"]PATH['"]\]/);
    }
    // the runner's own commands are started with an environment that names TRUSTED_PATH, never with none
    const iso = src('isolation.ts');
    for (const cmd of ['getent', 'pgrep', 'sleep', 'chmod']) expect(iso, cmd).toMatch(new RegExp(`spawnSync\\('${cmd}'.*env: TRUSTED_ENV`));
    expect(iso).toMatch(/\['-n', command, \.\.\.args\], \{ encoding: 'utf8', env: TRUSTED_ENV \}/);
    expect(src('set.ts')).toContain('PATH: TRUSTED_PATH');
    expect(src('run.bench.ts')).toMatch(/execFileSync\('git'.*PATH: TRUSTED_PATH/);
  });
  it('(4) run.bench.ts never passes `node:` to establishIsolation or dryCheck (the probe then uses this process\'s own node)', () => {
    const text = src('run.bench.ts');
    const calls = [...text.matchAll(/(establishIsolation|dryCheck)\(([^\n]*)/g)];
    expect(calls.length).toBe(2);
    for (const c of calls) expect(c[2], c[1]).not.toMatch(/\bnode\s*:/);
  });
  it('ci.sh: the PATH of the runner is the safe node folder and the system folders, not the inherited one', () => {
    const text = ci();
    expect(text).toContain('PATH="$TOOLS/node:/usr/sbin:/usr/bin:/sbin:/bin"');
    expect(text).not.toMatch(/PATH="[^"]*:\$PATH"/);
    expect(text).not.toMatch(/PATH="\$PATH/);
    // every step that starts the runner goes through find_node (probe and pass through find_claude)
    for (const step of ['probe', 'stubpass', 'pass']) {
      const body = new RegExp(`\\n  ${step}\\)([\\s\\S]*?)\\n    ;;`).exec(text)![1]!;
      expect(body, step).toMatch(/find_(node|claude)\n/);
    }
    expect(text).toContain('"$REVIEW_BENCH_NODE" node_modules/vitest/vitest.mjs run');
  });
  it('ci.sh find_node: the PATH the runner gets does not hold the inherited folders (a bash probe of the function)', () => {
    const dir = tmp();
    mkdirSync(join(dir, 'node'));
    symlinkSync(process.execPath, join(dir, 'node', 'node'));
    const r = spawnSync('/bin/bash', ['-c', `source <(sed -n '/^find_node()/,/^}/p;/^fail()/p' "${resolve('.github/review-bench/ci.sh')}"); find_node; echo "$PATH"`], { encoding: 'utf8', env: { PATH: '/opt/hostedtoolcache/evil:/usr/bin', BENCH_TOOLS: dir, TOOLS: dir } });
    // TOOLS is a script variable: set it through the sourced text
    const r2 = spawnSync('/bin/bash', ['-c', `TOOLS="${dir}"; source <(sed -n '/^find_node()/,/^}/p;/^fail()/p' "${resolve('.github/review-bench/ci.sh')}"); find_node; echo "$PATH"`], { encoding: 'utf8', env: { PATH: '/opt/hostedtoolcache/evil:/usr/bin' } });
    expect(r.status === 0 || r2.status === 0).toBe(true);
    expect(r2.stdout.trim()).toBe(`${dir}/node:/usr/sbin:/usr/bin:/sbin:/bin`);
  });
});

describe('the runner\'s own npm (the sample app\'s `npm test`, run by the runner)', () => {
  it('the app\'s test script is what the shim runs, so the two cannot drift apart', () => {
    const pkg = JSON.parse(readFileSync(resolve('test/bench/review/set/app/package.json'), 'utf8')) as { scripts: { test: string } };
    expect(pkg.scripts.test).toBe(`node ${APP_TEST_ARGS.map((a) => (a.includes('*') ? `"${a}"` : a)).join(' ')}`);
    expect(readFileSync(resolve('test/bench/review/set/app/factory.yaml'), 'utf8')).toContain('testCommand: npm test');
  });
  it('the shim runs `npm test` with this process\'s node and nothing else; the folder holds only it', () => {
    const dir = trustedBinDir();
    try {
      const app = tmp();
      mkdirSync(join(app, 'test'));
      writeFileSync(join(app, 'test/a.test.ts'), "import { test } from 'node:test';\ntest('x', () => {});\n");
      const env = { PATH: `${dir}:${TRUSTED_PATH}` };
      expect(spawnSync('sh', ['-c', 'npm test'], { cwd: app, env, encoding: 'utf8' }).status).toBe(0);
      expect(spawnSync('sh', ['-c', 'npm install'], { cwd: app, env, encoding: 'utf8' }).status).toBe(127);
      expect(readFileSync(join(dir, 'npm'), 'utf8')).toContain(`'${process.execPath}'`);
    } finally {
      removeTrustedHome();
    }
  });
});

describe('ci.sh check_tools_path (owner, links)', () => {
  const setupWith = (tools: string): { status: number | null; stdout: string } =>
    spawnSync('/bin/bash', [resolve('.github/review-bench/ci.sh'), 'setup'], { cwd: tmp(), encoding: 'utf8', env: { PATH: '/usr/bin:/bin', BENCH_TOOLS: tools, RUNNER_TEMP: tmpdir() } });
  it('(3) refuses a tools path that holds a link, or is not plain', () => {
    const real = tmp();
    const link = join(tmp(), 'tools-link');
    symlinkSync(real, link);
    const r = setupWith(link);
    expect([r.status, r.stdout]).toEqual([1, expect.stringContaining('is not a plain absolute path')]);
    const viaParentLink = join(link, 'tools');
    expect(setupWith(viaParentLink).stdout).toContain('is not a plain absolute path');
    expect(setupWith(`${real}/./tools`).stdout).toContain('is not a plain absolute path');
  });
  it('(2) the static rule: the owner of each folder must be 0 or the runner', () => {
    expect(ci()).toContain('stat -c %u');
    expect(ci()).toContain('neither root nor the runner');
  });
  rootIt('(2) refuses a folder owned by another account, even with mode 755', () => {
    const base = tmp();
    const owned = join(base, 'owned');
    mkdirSync(owned);
    chmodSync(owned, 0o755);
    spawnSync('chown', [`${agentAccount(TEST_USER).uid}`, owned]);
    const r = setupWith(join(owned, 'tools'));
    expect([r.status, r.stdout]).toEqual([1, expect.stringMatching(/owned by uid \d+, which is neither root nor the runner/)]);
  });
});

describe('the probe and the PATH folders', () => {
  rootIt('(4) runProbe without `node` lists this process\'s own node among the tools', () => {
    const acct = agentAccount(TEST_USER);
    const bin = tmp();
    const r = runProbe(acct, { binDir: bin, paths: [], control: join(bin, 'probe-agent.mjs'), tools: [] });
    expect(r.tools).toContain(process.execPath);
  });
  rootIt('every folder of the PATH the trusted side uses, and every folder above it, must not be writable by the account; a writable one refuses the pass and names the path', () => {
    const acct = agentAccount(TEST_USER);
    const bin = tmp();
    const control = join(bin, 'probe-agent.mjs');
    const base = tmp();
    const sysDir = join(base, 'sbin');
    mkdirSync(sysDir);
    chmodSync(sysDir, 0o755);
    const self = join(sysDir, 'node');
    copyFileSync(process.execPath, self);
    chmodSync(self, 0o755);
    const ok = runProbe(acct, { binDir: bin, paths: [], control, node: self, tools: [], trustedPath: [sysDir] });
    expect(ok, JSON.stringify(ok)).toMatchObject({ ok: true, writable: [], pathDirs: [sysDir] });
    chmodSync(sysDir, 0o777);
    const bad = runProbe(acct, { binDir: bin, paths: [], control, node: self, tools: [], trustedPath: [sysDir] });
    expect(bad.ok).toBe(false);
    expect(bad.writable).toEqual([sysDir]);
    expect(bad.problem).toContain(`can write ${sysDir}`);
    chmodSync(sysDir, 0o755);
    // a folder above it
    chmodSync(base, 0o777);
    const up = runProbe(acct, { binDir: bin, paths: [], control, node: self, tools: [], trustedPath: [sysDir] });
    expect(up.writable).toEqual([base]);
    // the real PATH of the trusted side passes on a normal machine
    chmodSync(base, 0o755);
    const real = runProbe(acct, { binDir: bin, paths: probePaths(tmp(), []), control, tools: [] });
    expect(real.pathDirs).toEqual([...TRUSTED_PATH_ENTRIES]);
    expect(real.writable.filter((p) => TRUSTED_PATH_ENTRIES.some((e) => p === e))).toEqual([]);
  });
  rootIt('a planted sudo, pgrep, chown or git in a folder of the inherited PATH is never run by the runner\'s helpers', () => {
    const acct = agentAccount(TEST_USER);
    const evil = tmp();
    const marker = join(tmp(), 'planted-ran');
    for (const c of ['sudo', 'pgrep', 'pkill', 'chown', 'chmod', 'find', 'git', 'getent', 'sleep']) {
      writeFileSync(join(evil, c), `#!/bin/sh\ntouch "${marker}"\nexit 1\n`, { mode: 0o755 });
    }
    const before = process.env['PATH'];
    process.env['PATH'] = `${evil}:${before}`;
    try {
      const a = agentAccount(TEST_USER, 'sudo'); // `sudo -n` way: the sudo and the helpers are looked up too
      expect(liveProcesses(acct)).toBeInstanceOf(Array);
      killAccountProcesses(acct);
      const dir = tmp();
      handOver(acct, [dir]);
      takeBack(acct, [dir]);
      expect(a.name).toBe(TEST_USER);
    } finally {
      process.env['PATH'] = before;
    }
    expect(existsSync(marker)).toBe(false);
  });
});
