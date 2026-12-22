// Network limits: before any code of the pull request runs, the accounts lose write on every folder the tools come from
// (a hosted runner's tool cache is world-writable). The rendered function is run with real find, chmod and a fake sudo:
// `-u <account>` answers as an account that owns nothing (other-write instead of -writable).
import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { netSetupScript } from '../src/ci/script.js';

const root = mkdtempSync(join(tmpdir(), 'net-tools-'));
afterAll(() => {
  spawnSync('chmod', ['-R', 'u+rwx', root]);
  rmSync(root, { recursive: true, force: true });
});

const SUDO = `#!/bin/bash
echo "$*" >> "$SUDO_LOG"
shift
if [ "$1" = -u ]; then
  [ -z "\${FAKE_NO_ACCOUNT:-}" ] || exit 1
  shift 3
  s="$3"; shift 3
  exec sh -c "\${s//-writable/-perm -o=w}" "$@"
fi
if [ "$1" = find ] && [ -n "\${FAKE_NO_CHMOD:-}" ]; then exit 0; fi
exec "$@"
`;

function box() {
  const dir = mkdtempSync(join(root, 'b-'));
  const fakes = join(dir, 'fakes');
  const rt = join(dir, 'rt');
  mkdirSync(fakes);
  mkdirSync(rt);
  writeFileSync(join(fakes, 'sudo'), SUDO, { mode: 0o755 });
  const log = join(dir, 'sudo.log');
  writeFileSync(log, '');
  // The prelude reads the repository it runs in.
  const git = spawnSync('bash', ['-c', 'git init -q --bare -b main origin.git && git init -q -b main && git remote add origin "$PWD/origin.git" && mkdir .factory && echo x > .factory/factory.mjs && echo x > factory.yaml && git add .factory factory.yaml && git -c user.email=a@b -c user.name=n commit -q -m init && git push -q origin main && git fetch -q origin'], { cwd: dir, encoding: 'utf8' });
  if (git.status !== 0) throw new Error(git.stderr);
  const dirs = (...names: string[]): void => { for (const n of names) mkdirSync(join(dir, n), { recursive: true }); };
  const file = (name: string, mode: number): void => { writeFileSync(join(dir, name), 'x\n'); chmodSync(join(dir, name), mode); };
  const mode = (name: string): number => statSync(join(dir, name)).mode & 0o7777;
  const run = (env: NodeJS.ProcessEnv) => {
    const script = netSetupScript();
    if (!script.endsWith('\nnet_setup\n')) throw new Error('the set-up step changed');
    const step = join(dir, 'step.sh');
    // The prelude resets PATH to the trusted one; the test's own is set after it, so only these folders are looked at.
    writeFileSync(step, `${script.slice(0, -'net_setup\n'.length)}PATH="${fakes}:/usr/bin:/bin"\nnet_lock_tools\necho LOCKED\n`);
    const sum = spawnSync('bash', ['-c', `sha256sum -- /usr/bin/true /usr/bin/git /usr/bin/true | cut -d' ' -f1 | tr '\\n' ' '`], { encoding: 'utf8' }).stdout;
    const r = spawnSync('bash', [step], {
      cwd: dir, encoding: 'utf8',
      env: {
        PATH: '/usr/bin:/bin', HOME: join(dir, 'home'), RUNNER_TEMP: rt, SUDO_LOG: log,
        FACTORY_GH: '/usr/bin/true', FACTORY_GIT: '/usr/bin/git', FACTORY_NODE: '/usr/bin/true', FACTORY_TOOL_SUMS: sum,
        FACTORY_TRUSTED_PATH: `${fakes}:/usr/bin:/bin`, DEFAULT_BRANCH: 'main', FACTORY_CHANGE_ID: 'issue-1', GITHUB_REPOSITORY: 'o/r', ...env,
      },
    });
    return { status: r.status, out: r.stdout + r.stderr };
  };
  return { dir, dirs, file, mode, run, log: () => readFileSync(log, 'utf8') };
}

/** A tool cache version folder, all world-writable: a bin with a link into lib/node_modules, as `npm install -g` leaves it. */
function cache(b: ReturnType<typeof box>): void {
  b.dirs('cache/node/22/x64/bin', 'cache/node/22/x64/lib/node_modules/claude');
  b.file('cache/node/22/x64/bin/node', 0o777);
  b.file('cache/node/22/x64/lib/node_modules/claude/cli.js', 0o777);
  symlinkSync('../lib/node_modules/claude/cli.js', join(b.dir, 'cache/node/22/x64/bin/claude'));
  for (const d of ['cache', 'cache/node', 'cache/node/22', 'cache/node/22/x64', 'cache/node/22/x64/bin', 'cache/node/22/x64/lib', 'cache/node/22/x64/lib/node_modules', 'cache/node/22/x64/lib/node_modules/claude']) chmodSync(join(b.dir, d), 0o777);
}
const WRITABLE = (dir: string): string => spawnSync('find', [dir, '!', '-type', 'l', '-perm', '/022'], { encoding: 'utf8' }).stdout;

describe('net_lock_tools', () => {
  it('takes group and other write off a world-writable tool folder, its install and the folders above, and keeps the owner', () => {
    const b = box();
    cache(b);
    const owner = statSync(join(b.dir, 'cache')).uid;
    const r = b.run({ FACTORY_STACK_PATH: `${join(b.dir, 'cache/node/22/x64/bin')}:/usr/bin` });
    expect(r.status, r.out.slice(-3000)).toBe(0);
    expect(r.out).toContain('LOCKED');
    expect(WRITABLE(join(b.dir, 'cache'))).toBe('');
    expect(statSync(join(b.dir, 'cache/node/22/x64/lib/node_modules/claude/cli.js')).uid).toBe(owner);
    expect(b.mode('cache/node/22/x64/bin/node')).toBe(0o755);
    // Both accounts are asked.
    expect(b.log()).toContain('-u factory-code --');
    expect(b.log()).toContain('-u factory-agent --');
  });

  it('covers the declared tool folders, a folder reached by a link, and what a link in a PATH folder leads to', () => {
    const b = box();
    b.dirs('tools/py/bin', 'tools/py/lib', 'elsewhere/real', 'short/bin', 'opt/venv/bin', 'opt/venv/lib');
    b.file('tools/py/lib/site.py', 0o666);
    b.file('elsewhere/real/git', 0o777);
    b.file('opt/venv/bin/az', 0o777);
    b.file('opt/venv/lib/az.py', 0o666);
    for (const d of ['elsewhere', 'elsewhere/real', 'opt', 'opt/venv', 'opt/venv/bin', 'opt/venv/lib']) chmodSync(join(b.dir, d), 0o777);
    symlinkSync(join(b.dir, 'elsewhere/real/git'), join(b.dir, 'short/bin/git'));
    symlinkSync(join(b.dir, 'opt/venv/bin/az'), join(b.dir, 'short/bin/az'));
    symlinkSync(join(b.dir, 'tools/py'), join(b.dir, 'py'));
    const r = b.run({ FACTORY_TOOL_DIRS: join(b.dir, 'py/bin'), FACTORY_STACK_PATH: join(b.dir, 'short/bin') });
    expect(r.status, r.out.slice(-3000)).toBe(0);
    for (const d of ['tools', 'elsewhere', 'opt']) expect(WRITABLE(join(b.dir, d)), d).toBe('');
  });

  it('locks a missing PATH folder from above, and leaves a sticky folder above the tools as it is', () => {
    const b = box();
    b.dirs('shared/open');
    chmodSync(join(b.dir, 'shared'), 0o1777);
    chmodSync(join(b.dir, 'shared/open'), 0o777);
    const r = b.run({ FACTORY_STACK_PATH: join(b.dir, 'shared/open/not/there') });
    expect(r.status, r.out.slice(-3000)).toBe(0);
    expect(b.mode('shared/open')).toBe(0o755);
    expect(b.mode('shared')).toBe(0o1777);
    expect(existsSync(join(b.dir, 'shared/open/not'))).toBe(false);
  });

  it('fails closed when an account can still write a tool', () => {
    const b = box();
    cache(b);
    const r = b.run({ FACTORY_STACK_PATH: join(b.dir, 'cache/node/22/x64/bin'), FAKE_NO_CHMOD: '1' });
    expect(r.status).not.toBe(0);
    expect(r.out).toContain('can still write');
    expect(r.out).not.toContain('LOCKED');
  });

  it('fails closed when the check as an account cannot run, and on a relative PATH entry', () => {
    const b = box();
    for (const env of [{ FAKE_NO_ACCOUNT: '1' }, { FACTORY_STACK_PATH: 'node_modules/.bin' }] as NodeJS.ProcessEnv[]) {
      const r = b.run(env);
      expect(r.status).not.toBe(0);
      expect(r.out).not.toContain('LOCKED');
    }
  });

  it('runs in the set-up before the rules and the proxy', () => {
    const script = netSetupScript();
    const body = script.slice(script.indexOf('\nnet_setup_run() {'));
    const at = body.indexOf('net_lock_tools || return 1');
    expect(at).toBeGreaterThan(body.indexOf('useradd'));
    expect(at).toBeLessThan(body.indexOf('net_rules iptables'));
  });
});
