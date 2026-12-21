// The PATH rules of the review bench: the runner (which holds the model credential) never resolves a command through a folder
// the agent's account can write. Tests marked "(root only ...)" need root and the account `ubuntu` (or REVIEW_BENCH_TEST_AGENT_USER).
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { agentAccount, agentWritableFolders, cleanAccountFiles, handOver, ISOLATION_FILE, isolationText, killAccountProcesses, liveProcesses, probePaths, runProbe, takeBack, sweepRoots, unreachableProblems } from './bench/review/isolation.js';
import { APP_TEST_ARGS, removeTrustedHome, trustedBinDir, trustedEnv } from './bench/review/run-case.js';
import { resolveTools, RUNNER_COMMANDS, TRUSTED_PATH, TRUSTED_PATH_ENTRIES } from './bench/review/trusted-path.js';
import { reviewSummary, type ReviewTrialJson } from './bench/review/record.js';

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
    for (const f of ['isolation.ts', 'run-case.ts', 'set.ts', 'guard.ts']) {
      const text = src(f);
      expect(text, f).not.toMatch(/process\.env\.PATH|process\.env\[['"]PATH['"]\]/);
    }
    // run.bench.ts never reads it either; it only SETS it (pinPath), to this process's node folder and TRUSTED_PATH
    const bench = src('run.bench.ts');
    expect(bench).not.toMatch(/process\.env\.PATH|=\s*process\.env\[['"]PATH['"]\]|process\.env\[['"]PATH['"]\][^=\n]*[+,]|\$\{process\.env\[['"]PATH/);
    expect([...bench.matchAll(/process\.env\[['"]PATH['"]\]\s*=[^=]/g)].length).toBe(1);
    expect(bench).toContain("process.env['PATH'] = `${probePath()[0]}:${TRUSTED_PATH}`");
    expect(bench).toContain('[dirname(process.execPath), ...TRUSTED_PATH_ENTRIES]');
    // it is the first thing a pass does, and before the probe-only branch spawns anything
    const body = bench.slice(bench.indexOf("it('runs the chosen cases in every cell'"));
    expect(body.indexOf('pinPath();')).toBeGreaterThan(-1);
    expect(body.indexOf('pinPath();')).toBeLessThan(body.indexOf('probeOnly();'));
    expect(body.indexOf('pinPath();')).toBeLessThan(body.indexOf('execFileSync'));
    expect(bench.slice(bench.indexOf('function probeOnly')).indexOf('pinPath();')).toBeLessThan(bench.slice(bench.indexOf('function probeOnly')).indexOf('dryCheck('));
    // the probe tries the PATH folders it pins, the runner's commands, and the npm shim folder as `hidden`
    expect(bench.match(/trustedPath: probePath\(\)/g)?.length).toBe(2);
    expect(bench.match(/resolveTools\(RUNNER_COMMANDS\)/g)?.length).toBe(2);
    expect(bench.match(/hidden/g)!.length).toBeGreaterThanOrEqual(3);
    // the runner's own commands are started with an environment that names TRUSTED_PATH, never with none
    const iso = src('isolation.ts');
    for (const cmd of ['getent', 'pgrep', 'sleep', 'chmod']) expect(iso, cmd).toMatch(new RegExp(`spawnSync\\('${cmd}'.*env: TRUSTED_ENV`));
    expect(iso).toMatch(/\['-n', command, \.\.\.args\], \{ encoding: 'utf8', env: TRUSTED_ENV \}/);
    expect(src('set.ts')).toContain('PATH: TRUSTED_PATH');
    expect(src('run.bench.ts')).toMatch(/execFileSync\('git'.*PATH: TRUSTED_PATH.*GIT_CONFIG_GLOBAL: '\/dev\/null', GIT_CONFIG_NOSYSTEM: '1'/);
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
    spawnSync('/bin/bash', [resolve('.github/review-bench/ci.sh'), 'setup'], { cwd: tmp(), encoding: 'utf8', env: { PATH: '/usr/bin:/bin', BENCH_TOOLS: tools, RUNNER_TEMP: tmpdir(), BENCH_SWEEP_ROOT: tmp(), BENCH_SWEEP_DRY: '1' } }); // a refusal comes before the sweep; if one did not, the sweep still looks only at a throwaway folder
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
  it('probePaths names set/proofs', () => {
    const d = tmp();
    expect(probePaths(d, [])).toContain(join(d, 'proofs'));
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
      // killAccountProcesses is `pkill -KILL -u <uid>`: on the shared test account it would also kill the probe another test file
      // runs as that account at the same moment (the three root-only files run in parallel), so the kill goes to a throwaway one.
      const kill = spawnSync('sh', ['-c', 'command -v useradd && command -v userdel']).status === 0 ? `benchtest-${Math.random().toString(36).slice(2, 8)}` : undefined;
      if (kill !== undefined) {
        expect(spawnSync('useradd', ['-m', '-s', '/usr/sbin/nologin', kill]).status).toBe(0);
        try {
          killAccountProcesses(agentAccount(kill));
        } finally {
          spawnSync('userdel', ['-r', '-f', kill]);
        }
      }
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

describe('the runner\'s commands as probe tools (resolveTools)', () => {
  it('finds the first match in the given folders only, never the inherited PATH', () => {
    const a = tmp();
    const b = tmp();
    for (const d of [a, b]) writeFileSync(join(d, 'sudo'), '#!/bin/sh\n', { mode: 0o755 });
    writeFileSync(join(b, 'git'), '#!/bin/sh\n', { mode: 0o755 });
    writeFileSync(join(a, 'notexec'), 'x', { mode: 0o644 });
    expect(resolveTools(['sudo', 'git', 'notexec', 'nothing'], `${a}:${b}`)).toEqual([join(a, 'sudo'), join(b, 'git')]);
    const before = process.env['PATH'];
    process.env['PATH'] = `${a}:${before}`;
    try {
      expect(resolveTools(['sudo']).every((p) => TRUSTED_PATH_ENTRIES.some((e) => p.startsWith(`${e}/`)))).toBe(true);
    } finally {
      process.env['PATH'] = before;
    }
    expect(RUNNER_COMMANDS).toEqual(['sudo', 'git', 'pgrep', 'pkill', 'find', 'chown', 'chmod', 'getent', 'sleep', 'sh']);
  });
});

describe('the folder the account cannot reach (unreachableProblems, the probe\'s `hidden`)', () => {
  it('a chain owned by the runner or root, not group/other-writable, has no problem; a writable folder above it is named', () => {
    const base = tmp();
    const inner = join(base, 'home', 'bin');
    mkdirSync(inner, { recursive: true });
    chmodSync(inner, 0o755); // mkdirSync follows the umask: 002 (a user with a private group) would leave it group-writable
    chmodSync(join(base, 'home'), 0o700);
    expect(unreachableProblems(inner)).toEqual([]);
    chmodSync(base, 0o775);
    expect(unreachableProblems(inner).join('\n')).toContain(`${base} is writable by group or others (mode 775)`);
    chmodSync(base, 0o755);
    chmodSync(join(base, 'home'), 0o770);
    expect(unreachableProblems(inner).join('\n')).toContain(`${join(base, 'home')} is writable`);
    expect(unreachableProblems(join(base, 'missing'))[0]).toContain('does not exist');
  });
  rootIt('the probe reports the shim folder as not reachable, no tool, and ISOLATION.txt says so; a reachable one fails the probe', () => {
    const acct = agentAccount(TEST_USER);
    const bin = tmp();
    const control = join(bin, 'probe-agent.mjs');
    const home = join(tmp(), 'home');
    mkdirSync(join(home, 'bin'), { recursive: true });
    chmodSync(home, 0o700);
    const ok = runProbe(acct, { binDir: bin, paths: [], control, tools: [join(home, 'bin')].slice(0, 0), hidden: [join(home, 'bin')] });
    expect(ok, JSON.stringify(ok)).toMatchObject({ ok: true, unreachable: [join(home, 'bin')] });
    const text = isolationText({ account: acct, probe: ok });
    expect(text).toContain('Not reachable by the account');
    expect(text).toContain(`- ${join(home, 'bin')}`);
    expect(text.split('Not reachable by the account')[0]).not.toContain(join(home, 'bin')); // it is not among the tools the account was tried to write
    chmodSync(home, 0o755);
    chmodSync(join(home, 'bin'), 0o755);
    const bad = runProbe(acct, { binDir: bin, paths: [], control, hidden: [join(home, 'bin')] });
    expect(bad.ok).toBe(false);
    expect(bad.problem).toContain(`can reach ${join(home, 'bin')}`);
    expect(ISOLATION_FILE).toBe('ISOLATION.txt');
  });
  rootIt('a tool that does not exist yet is judged by the first folder above it that does (ENOENT keeps walking up)', () => {
    const acct = agentAccount(TEST_USER);
    const bin = tmp();
    const control = join(bin, 'probe-agent.mjs');
    const base = tmp();
    chmodSync(base, 0o777);
    const missing = join(base, 'not', 'there', 'node');
    const r = runProbe(acct, { binDir: bin, paths: [], control, tools: [missing], trustedPath: [] });
    expect(r.writable).toContain(base);
    chmodSync(base, 0o755);
    expect(runProbe(acct, { binDir: bin, paths: [], control, tools: [missing], trustedPath: [] }).writable).not.toContain(base);
  });
});

describe('files the account leaves outside its folders (cleanAccountFiles, the summary)', () => {
  rootIt('every file the account owns outside the skipped folder is found, deleted and named; a file of another owner stays', () => {
    // A throwaway search root and a throwaway home: the sweep of a real pass looks at the whole machine, a test never does.
    const acct = { ...agentAccount(TEST_USER, 'root'), home: tmp() };
    const mine = tmp();
    const planted = join(mine, 'planted');
    mkdirSync(planted);
    writeFileSync(join(planted, 'sudo'), 'x');
    writeFileSync(join(mine, 'kept'), 'y');
    const skipped = tmp();
    writeFileSync(join(skipped, 'inside'), 'z');
    spawnSync('chown', ['-R', `${acct.uid}:${acct.gid}`, planted, skipped]);
    spawnSync('chown', [`${acct.uid}`, join(mine, 'planted')]);
    const r = cleanAccountFiles(acct, [skipped], [mine, skipped]);
    expect(r.strays).toEqual(expect.arrayContaining([planted, join(planted, 'sudo')]));
    expect(r.strays.join('\n')).not.toContain(skipped);
    expect(existsSync(planted)).toBe(false);
    expect(existsSync(join(mine, 'kept'))).toBe(true);
    expect(existsSync(join(skipped, 'inside'))).toBe(true);
    expect(cleanAccountFiles(acct, [skipped], [mine, skipped]).count).toBe(0);
  });
  rootIt('(M-expected) the one folder Claude Code makes for its socket is expected, not a stray: only when it is the account\'s real folder that holds nothing but sockets', () => {
    // A throwaway parent stands in for /tmp: a test never touches the real /tmp/cc-socks-<uid>.
    const acct = { ...agentAccount(TEST_USER, 'root'), home: tmp() };
    const parent = tmp();
    const dir = join(parent, `cc-socks-${acct.uid}`);
    const sock = (p: string): void => void spawnSync('python3', ['-I', '-c', 'import socket,sys; s=socket.socket(socket.AF_UNIX); s.bind(sys.argv[1])', p]);
    const give = (...p: string[]): void => void spawnSync('chown', ['-h', `${acct.uid}:${acct.gid}`, ...p]);
    // sockets only: expected, deleted, no stray
    mkdirSync(dir, { mode: 0o700 });
    sock(join(dir, '123.sock'));
    sock(join(dir, '456.sock'));
    give(dir, join(dir, '123.sock'), join(dir, '456.sock'));
    const a = cleanAccountFiles(acct, [], [parent], undefined, parent);
    expect([a.expected, a.strays, a.count, a.remaining, existsSync(dir)]).toEqual([[dir], [], 0, [], false]);
    // empty: expected too
    mkdirSync(dir, { mode: 0o700 });
    give(dir);
    expect(cleanAccountFiles(acct, [], [parent], undefined, parent)).toMatchObject({ expected: [dir], count: 0 });
    // a regular file, or a folder, inside: not expected; the sweep finds it, so it is a stray like any file
    for (const extra of ['file', 'folder']) {
      mkdirSync(dir, { mode: 0o700 });
      sock(join(dir, '1.sock'));
      if (extra === 'file') writeFileSync(join(dir, 'hidden'), 'x');
      else mkdirSync(join(dir, 'deep'));
      give(dir, ...readdirSync(dir).map((n) => join(dir, n)));
      const b = cleanAccountFiles(acct, [], [parent], undefined, parent);
      expect(b.expected, extra).toEqual([]);
      expect(b.strays, extra).toContain(dir);
      expect(b.count, extra).toBeGreaterThan(0);
      expect(existsSync(dir), extra).toBe(false);
    }
    // a link of that name, a folder of another owner, a file: never expected
    const target = join(tmp(), 'elsewhere');
    mkdirSync(target);
    symlinkSync(target, dir);
    give(dir);
    const c = cleanAccountFiles(acct, [], [parent], undefined, parent);
    expect([c.expected, c.strays]).toEqual([[], [dir]]);
    expect(existsSync(target)).toBe(true); // the link was removed, not what it points to
    mkdirSync(dir); // owned by root
    expect(cleanAccountFiles(acct, [], [parent], undefined, parent)).toMatchObject({ expected: [], count: 0 });
    expect(existsSync(dir)).toBe(true);
    // another account's number is another name: the folder of uid+1 is not this account's
    const other = join(parent, `cc-socks-${acct.uid + 1}`);
    mkdirSync(other);
    expect(cleanAccountFiles(acct, [], [parent], undefined, parent).expected).toEqual([]);
    expect(existsSync(other)).toBe(true);
  });
  it('(M-expected) static: the expected folder is built from the uid, in /tmp, and run-case and the trial record carry it apart from strays', () => {
    const iso = src('isolation.ts');
    expect(iso).toContain("join(parent, `cc-socks-${a.uid}`)");
    expect(iso).toContain("export const SOCKETS_PARENT = '/tmp'");
    expect(src('run-case.ts')).toContain('expected.push(...swept.expected');
    expect(src('record.ts')).toContain('expected?: string[]');
  });
  it('(M2) sweepRoots: from the mounted filesystems, always /, never /proc or /sys; the old list without findmnt', () => {
    const r = sweepRoots();
    expect(r).toContain('/');
    expect(r.filter((p) => p === '/proc' || p.startsWith('/proc/') || p === '/sys' || p.startsWith('/sys/'))).toEqual([]);
    expect(sweepRoots('/nonexistent/findmnt')).toEqual(['/', '/tmp', '/var/tmp', '/dev/shm', '/run']);
  });
  rootIt('(M2) agentWritableFolders lists world-writable folders and folders the account owns (not nested ones, not skipped ones); the per-run sweep with `only` looks nowhere else', () => {
    const acct = { ...agentAccount(TEST_USER, 'root'), home: tmp() };
    const root = tmp();
    const open = join(root, 'open');
    const nested = join(open, 'deep');
    const owned = join(root, 'owned');
    const closed = join(root, 'closed');
    const skipped = join(root, 'skipped');
    for (const d of [nested, owned, closed, skipped]) mkdirSync(d, { recursive: true });
    chmodSync(root, 0o755);
    chmodSync(open, 0o1777);
    chmodSync(nested, 0o1777);
    chmodSync(skipped, 0o777);
    spawnSync('chown', [`${acct.uid}:${acct.gid}`, owned]);
    expect(agentWritableFolders(acct, [skipped], [root])).toEqual([open, owned]);
    // the strays are outside the list and the roots of this call: untouched by the quick sweep; inside: found
    writeFileSync(join(open, 'in'), 'x');
    writeFileSync(join(closed, 'out'), 'x');
    spawnSync('chown', [`${acct.uid}`, join(open, 'in'), join(closed, 'out')]);
    const r = cleanAccountFiles(acct, [], undefined, [open, owned]);
    expect(r.strays).toContain(join(open, 'in'));
    expect(existsSync(join(open, 'in'))).toBe(false);
    expect(existsSync(join(closed, 'out'))).toBe(true);
    expect(r.remaining).toEqual([]);
  });
  rootIt('(M3) a file that cannot be deleted comes back in `remaining`, not as a silent 0', () => {
    const acct = { ...agentAccount(TEST_USER, 'root'), home: tmp() };
    const mine = tmp();
    const stuck = join(mine, 'stuck');
    writeFileSync(stuck, 'x');
    spawnSync('chown', [`${acct.uid}`, stuck]);
    if (spawnSync('chattr', ['+i', stuck]).status !== 0) return; // no immutable bit here (some filesystems, some containers): nothing to show
    try {
      const r = cleanAccountFiles(acct, [], [mine]);
      expect(r.count).toBe(1);
      expect(r.remaining).toEqual([stuck]);
    } finally {
      spawnSync('chattr', ['-i', stuck]);
    }
  });
  it('(M3) static: the delete reads its paths from stdin, and a search that fails throws', () => {
    const text = src('isolation.ts');
    expect(text).toContain("'xargs', ['-0', '-r'");
    expect(text).toMatch(/r\.status !== 0 && r\.status !== 1/);
    expect(text).not.toContain('...found.slice(i, i + 500)');
  });
  const Z = (): { high: number; medium: number; low: number; decision: number } => ({ high: 0, medium: 0, low: 0, decision: 0 });
  const trial = (strays?: { paths: string[]; count: number }): ReviewTrialJson => ({
    case: 'c01', kind: 'bug', class: 'logic', trial: 1, cell: { name: 'default', level: 'balanced' }, setVersion: '1', setSha256: 'x', factoryCommit: 'y', ended: 'done',
    grade: { kind: 'bug', hit: true, hitAtFloor: true, near: 0, extra: Z(), falseAlarms: Z(), rejected: 0, rejectedHit: false, leak: false, findings: [] }, cost: { total: 0, perRun: [0] }, turns: 1, wallMs: 1, ...(strays === undefined ? {} : { strays }),
  });
  it('a trial with strays is left out of every rate and makes the pass INCOMPLETE; one without does not', () => {
    const opts = { version: '1', sha256: 'x', cell: { name: 'default', level: 'balanced' as const }, expected: [{ id: 'c01', trial: 1 }] };
    const ok = reviewSummary([trial()], opts);
    expect([ok.incomplete, ok.strayed]).toEqual([false, []]);
    const bad = reviewSummary([trial({ paths: ['/usr/local/bin/sudo'], count: 1 })], opts);
    expect(bad.incomplete).toBe(true);
    expect(bad.strayed).toEqual(['c01-1']);
    expect(bad.missing.join()).toContain('left 1 file(s) outside its folders');
    expect(bad.firstLine).toMatch(/^INCOMPLETE/);
  });
  it('static: run-case records the sweep of every run, run.bench.ts sweeps once more at the end of the pass', () => {
    expect(src('run-case.ts')).toContain('cleanAccountFiles(acct, [o.root], undefined, o.sweepFolders)');
    expect(src('run.bench.ts')).toContain('agentWritableFolders(iso.account)');
    expect(src('run-case.ts')).toContain('strays.count > 0');
    expect(src('run.bench.ts')).toContain('endStrays = cleanAccountFiles(iso.account)');
    expect(src('run.bench.ts')).toContain("'strays.json'");
  });
});

describe('ci.sh final_account_sweep (EXIT trap of pass and stubpass)', () => {
  it('both pass and stubpass run it from an EXIT trap, and it uses absolute commands only', () => {
    const text = ci();
    for (const step of ['stubpass', 'pass']) expect(new RegExp(`\\n  ${step}\\)([\\s\\S]*?)\\n    ;;`).exec(text)![1]!, step).toMatch(/trap '?[^\n]*final_account_sweep'? EXIT/);
    const fn = /\nfinal_account_sweep\(\) \{[\s\S]*?\n\}\n/.exec(text)![0];
    expect(fn).not.toMatch(/(^|[;|&(]\s*|\$\(|\bthen\s+|"\$\{sudo\[@\]\}"\s+)(pkill|find|id|getent|findmnt|cut|sudo|xargs|mktemp|rm)\s/m);
  });
  const canAdd = process.getuid?.() === 0 && spawnSync('sh', ['-c', 'command -v useradd && command -v userdel']).status === 0;
  (canAdd ? it : it.skip)('(root only) kills the account\'s processes and deletes its files outside its home; the home and other owners\' files stay (a throwaway account, never a real one)', () => {
    const name = `benchtest-${Math.random().toString(36).slice(2, 8)}`;
    expect(spawnSync('useradd', ['-m', '-s', '/usr/sbin/nologin', name]).status).toBe(0);
    const sweepRoot = tmp();
    const stray = join(sweepRoot, `final-sweep-${name}`);
    try {
      const uid = Number(spawnSync('id', ['-u', name], { encoding: 'utf8' }).stdout.trim());
      const home = spawnSync('getent', ['passwd', name], { encoding: 'utf8' }).stdout.trim().split(':')[5]!;
      const other = join(tmp(), 'other');
      writeFileSync(other, 'x');
      writeFileSync(stray, 'x');
      writeFileSync(join(home, 'mine'), 'x');
      spawnSync('chown', [`${uid}`, stray, join(home, 'mine')]);
      const sleeper = spawn('setsid', ['-f', '/usr/bin/sudo', '-n', '-u', name, '/bin/sleep', '300'], { stdio: 'ignore' });
      sleeper.unref();
      spawnSync('sleep', ['0.5']);
      const r = spawnSync('/bin/bash', ['-c', `set -euo pipefail; source <(sed -n '/^final_account_sweep()/,/^}/p' "${resolve('.github/review-bench/ci.sh')}"); AGENT_USER=${name}; final_account_sweep`], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', BENCH_SWEEP_ROOT: sweepRoot } }); // the sweep looks only at the throwaway folder, never the disk
      expect(r.status, r.stderr).toBe(0);
      expect(existsSync(stray)).toBe(false);
      expect(existsSync(join(home, 'mine'))).toBe(true);
      expect(existsSync(other)).toBe(true);
      expect(spawnSync('pgrep', ['-u', String(uid)]).status).toBe(1);
    } finally {
      spawnSync('pkill', ['-KILL', '-u', name]);
      spawnSync('userdel', ['-r', '-f', name]);
      rmSync(stray, { force: true });
    }
  });
});

describe('ci.sh closes world-writable folders without the sticky bit (setup, stubsetup)', () => {
  it('both setup and stubsetup call close_world_writable; the find is the one the finding asked for', () => {
    const text = ci();
    for (const step of ['setup', 'stubsetup']) expect(new RegExp(`\\n  ${step}\\)([\\s\\S]*?)\\n    ;;`).exec(text)![1]!, step).toContain('close_world_writable');
    expect(text).toContain('-type d -perm -0002 ! -perm -1000');
    expect(text).toContain('-type f -perm -0002');
    expect(text).toContain('-exec chmod o-w -- {} +');
    expect(text).not.toContain('mapfile -d');
  });
  const sweep = (root: string, env: Record<string, string> = {}): { status: number | null; stdout: string } =>
    spawnSync('/bin/bash', ['-c', `fail() { echo "FAIL: $1"; exit 1; }; source <(sed -n '/^close_world_writable()/,/^}/p' "${resolve('.github/review-bench/ci.sh')}"); close_world_writable`], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', ...env, BENCH_SWEEP_ROOT: root } });
  it('on a throwaway root: world-writable folders lose o-w (and are printed), sticky ones and others stay; a second run finds none', () => {
    const root = tmp();
    for (const d of ['a/b', 'st', 'ok']) mkdirSync(join(root, d), { recursive: true });
    chmodSync(join(root, 'a'), 0o777);
    chmodSync(join(root, 'a/b'), 0o777);
    chmodSync(join(root, 'st'), 0o1777);
    chmodSync(join(root, 'ok'), 0o755);
    chmodSync(root, 0o755);
    writeFileSync(join(root, 'f-open'), 'x');
    chmodSync(join(root, 'f-open'), 0o666);
    writeFileSync(join(root, 'f-ok'), 'x');
    chmodSync(join(root, 'f-ok'), 0o644);
    const r = sweep(root);
    expect(r.status, r.stdout).toBe(0);
    expect(r.stdout).toContain('chmod o-w on 3 world-writable');
    expect(r.stdout).toContain(`  ${join(root, 'a')}\n`);
    expect(r.stdout).toContain(`  ${join(root, 'a/b')}\n`);
    expect(r.stdout).toContain(`  ${join(root, 'f-open')}\n`);
    expect(r.stdout).not.toContain(join(root, 'st'));
    expect(r.stdout).not.toContain(join(root, 'f-ok'));
    expect(statSync(join(root, 'a')).mode & 0o7777).toBe(0o775);
    expect(statSync(join(root, 'f-open')).mode & 0o7777).toBe(0o664);
    expect(statSync(join(root, 'st')).mode & 0o7777).toBe(0o1777);
    expect(sweep(root).stdout).toContain('no world-writable folder');
  });
  it('prints only the count and the first 50 paths of many', () => {
    const root = tmp();
    for (let i = 0; i < 120; i++) writeFileSync(join(root, `f${String(i).padStart(3, '0')}`), 'x', { mode: 0o666 });
    for (let i = 0; i < 120; i++) chmodSync(join(root, `f${String(i).padStart(3, '0')}`), 0o666);
    const r = sweep(root);
    expect(r.status, r.stdout).toBe(0);
    expect(r.stdout).toContain('chmod o-w on 120 world-writable');
    expect(r.stdout.split('\n').filter((l) => l.startsWith('  ')).length).toBe(50);
  });
  it('fails when find fails (an unreadable root), instead of reporting nothing found', () => {
    const r = sweep(join(tmp(), 'does-not-exist'));
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/FAIL: find exited with status/);
  });
  it('outside CI (no GITHUB_ACTIONS) it only prints what it would change: a dry sweep of a throwaway root changes nothing', () => {
    const root = tmp();
    mkdirSync(join(root, 'open'));
    chmodSync(join(root, 'open'), 0o777);
    writeFileSync(join(root, 'f-open'), 'x');
    chmodSync(join(root, 'f-open'), 0o666);
    chmodSync(root, 0o755);
    // GITHUB_ACTIONS is unset on purpose (the tests may themselves run in GitHub Actions); the sweep root is the throwaway folder, never `/`
    const r = sweep(root, { BENCH_SWEEP_DRY: '1' });
    expect(r.status, r.stdout).toBe(0);
    expect(r.stdout).toContain('not on a CI runner, nothing is changed');
    expect(r.stdout).toContain('these 2 folder(s) and file(s) would get chmod o-w');
    expect(r.stdout).toContain(`  ${join(root, 'open')}\n`);
    expect(statSync(join(root, 'open')).mode & 0o7777).toBe(0o777);
    expect(statSync(join(root, 'f-open')).mode & 0o7777).toBe(0o666);
  });
  it('static: the real apply branch (GITHUB_ACTIONS=true, or a test root without the dry flag) is unchanged, and no test sweeps `/`', () => {
    const fn = /\nclose_world_writable\(\) \{[\s\S]*?\n\}\n/.exec(ci())![0];
    expect(fn).toContain('if [ "${GITHUB_ACTIONS:-}" = true ] || [ -n "${BENCH_SWEEP_ROOT:-}" ]; then apply=1; fi');
    expect(fn).toContain('if [ -n "${BENCH_SWEEP_ROOT:-}" ] && [ "${BENCH_SWEEP_DRY:-}" = 1 ]; then apply=0; fi');
  });
});
