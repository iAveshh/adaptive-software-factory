// Network limits: before any code of the pull request runs, the accounts lose "other" write on every file and folder that is
// not theirs (they belong to no group but their own, so "other" is all they have). The rendered function is run with real
// find, chmod, a fake sudo and a fake chown; the roots, the skipped places and the mount table point into a box. `-u
// <account>` answers as an account that owns nothing (other-write instead of -writable).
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
  export FXA="$2"
  shift 3
  args=()
  for a in "$@"; do if [ "$a" = -writable ]; then args+=(-perm -o=w); else args+=("$a"); fi; done
  PATH="$(dirname "$0")/acc:$PATH" exec "\${args[@]}"
fi
if [ "$1" = find ] && [ -n "\${FAKE_NO_CHMOD:-}" ]; then exit 0; fi
exec "$@"
`;

function box() {
  const dir = mkdtempSync(join(root, 'b-'));
  const fakes = join(dir, 'fakes');
  const rt = join(dir, 'rt');
  const fs = join(dir, 'fs');
  for (const d of [fakes, join(fakes, 'acc'), rt, fs]) mkdirSync(d);
  writeFileSync(join(fakes, 'sudo'), SUDO, { mode: 0o755 });
  writeFileSync(join(fakes, 'acc/id'), '#!/bin/sh\necho "${FAKE_GROUPS:-$FXA}"\n', { mode: 0o755 });
  writeFileSync(join(fakes, 'chown'), '#!/bin/sh\necho "$*" >> "$CHOWN_LOG"\n', { mode: 0o755 });
  const log = join(dir, 'sudo.log');
  const chownLog = join(dir, 'chown.log');
  const mounts = join(dir, 'mounts');
  for (const f of [log, chownLog, mounts]) writeFileSync(f, '');
  // The prelude reads the repository it runs in.
  const git = spawnSync('bash', ['-c', 'git init -q --bare -b main origin.git && git init -q -b main && git remote add origin "$PWD/origin.git" && mkdir .factory && echo x > .factory/factory.mjs && echo x > factory.yaml && git add .factory factory.yaml && git -c user.email=a@b -c user.name=n commit -q -m init && git push -q origin main && git fetch -q origin'], { cwd: dir, encoding: 'utf8' });
  if (git.status !== 0) throw new Error(git.stderr);
  const dirs = (...names: string[]): void => { for (const n of names) mkdirSync(join(fs, n), { recursive: true }); };
  const file = (name: string, mode: number): void => { writeFileSync(join(fs, name), 'x\n'); chmodSync(join(fs, name), mode); };
  const chmod = (mode: number, ...names: string[]): void => { for (const n of names) chmodSync(join(fs, n), mode); };
  const mode = (name: string): number => statSync(join(fs, name)).mode & 0o7777;
  const run = (env: NodeJS.ProcessEnv = {}, extra = '') => {
    const script = netSetupScript();
    if (!script.endsWith('\nnet_setup\n')) throw new Error('the set-up step changed');
    const step = join(dir, 'step.sh');
    // The prelude resets PATH to the trusted one; the test's own settings are set after it.
    writeFileSync(step, `${script.slice(0, -'net_setup\n'.length)}PATH="${fakes}:/usr/bin:/bin"
WORKTREE="${fs}/work"
NET_LOCK_ROOTS=("${fs}")
NET_LOCK_SKIP=("${fs}/tmp" "${fs}/proc")
NET_LOCK_FROM="$(id -u)"
NET_MOUNTS="${mounts}"
${extra}
net_lock_tools
echo LOCKED
`);
    const sum = spawnSync('bash', ['-c', `sha256sum -- /usr/bin/true /usr/bin/git /usr/bin/true | cut -d' ' -f1 | tr '\\n' ' '`], { encoding: 'utf8' }).stdout;
    const r = spawnSync('bash', [step], {
      cwd: dir, encoding: 'utf8',
      env: {
        PATH: '/usr/bin:/bin', HOME: join(dir, 'home'), RUNNER_TEMP: rt, SUDO_LOG: log, CHOWN_LOG: chownLog,
        FACTORY_GH: '/usr/bin/true', FACTORY_GIT: '/usr/bin/git', FACTORY_NODE: '/usr/bin/true', FACTORY_TOOL_SUMS: sum,
        FACTORY_TRUSTED_PATH: `${fakes}:/usr/bin:/bin`, DEFAULT_BRANCH: 'main', FACTORY_CHANGE_ID: 'issue-1', GITHUB_REPOSITORY: 'o/r', ...env,
      },
    });
    return { status: r.status, out: r.stdout + r.stderr };
  };
  return { dir, fs, rt, mounts, dirs, file, chmod, mode, run, log: () => readFileSync(log, 'utf8'), chowned: () => readFileSync(chownLog, 'utf8') };
}

const open = (dir: string): string => spawnSync('find', [dir, '!', '-type', 'l', '-perm', '-o=w'], { encoding: 'utf8' }).stdout;

describe('net_lock_tools', () => {
  it('takes "other" write off everything, on the PATH or not: a fake /opt, a sticky folder, dangling links', () => {
    const b = box();
    b.dirs('opt/pipx_bin', 'opt/pwsh/7', 'usr/share/perl', 'var/crash', 'cache/bin');
    b.file('opt/pwsh/7/pwsh', 0o777);
    b.file('usr/share/perl/strict.pm', 0o666);
    b.file('cache/bin/node', 0o775);
    symlinkSync('/nowhere/at/all', join(b.fs, 'cache/bin/a-dangling'));
    symlinkSync('../opt', join(b.fs, 'cache/z-link'));
    b.chmod(0o777, 'opt', 'opt/pipx_bin', 'opt/pwsh', 'opt/pwsh/7', 'cache', 'cache/bin');
    b.chmod(0o1777, 'var/crash');
    const r = b.run();
    expect(r.status, r.out.slice(-3000)).toBe(0);
    expect(r.out).toContain('LOCKED');
    expect(open(b.fs)).toBe('');
    // Only "other" loses write; group, owner and the sticky bit stay.
    expect(b.mode('opt/pwsh/7/pwsh')).toBe(0o775);
    expect(b.mode('usr/share/perl/strict.pm')).toBe(0o664);
    expect(b.mode('cache/bin/node')).toBe(0o775);
    expect(b.mode('var/crash')).toBe(0o1775);
    // Both accounts are asked.
    expect(b.log()).toContain('-u factory-code --');
    expect(b.log()).toContain('-u factory-agent --');
  });

  it('leaves the skipped places, the account homes and the work tree alone', () => {
    const b = box();
    b.dirs('tmp/x', 'work/src', 'other');
    b.file('tmp/x/f', 0o666);
    b.file('work/src/a', 0o666);
    b.file('other/f', 0o666);
    mkdirSync(join(b.rt, 'home-factory-code'));
    chmodSync(join(b.rt, 'home-factory-code'), 0o777);
    b.chmod(0o1777, 'tmp');
    const r = b.run({}, `NET_LOCK_ROOTS=("${b.fs}" "${b.rt}")`);
    expect(r.status, r.out.slice(-3000)).toBe(0);
    expect(b.mode('tmp/x/f')).toBe(0o666);
    expect(b.mode('tmp')).toBe(0o1777);
    expect(b.mode('work/src/a')).toBe(0o666);
    expect(statSync(join(b.rt, 'home-factory-code')).mode & 0o777).toBe(0o777);
    expect(b.mode('other/f')).toBe(0o664);
  });

  it('gives what root owned to the runner user, so later steps still write there', () => {
    const b = box();
    b.dirs('cache');
    b.file('cache/tool', 0o777);
    b.file('cache/closed', 0o755);
    const r = b.run();
    expect(r.status, r.out.slice(-3000)).toBe(0);
    const me = spawnSync('id', ['-un'], { encoding: 'utf8' }).stdout.trim();
    expect(b.chowned()).toContain(`-h -- ${me} ${join(b.fs, 'cache/tool')}`);
    expect(b.chowned()).not.toContain('closed');
    const c = box();
    c.dirs('cache');
    c.file('cache/tool', 0o777);
    expect(c.run({}, 'NET_LOCK_FROM=4242').status).toBe(0);
    expect(c.chowned()).toBe('');
  });

  it('adds the other writable mounts, and skips read-only and pseudo ones', () => {
    const b = box();
    const out = join(b.dir, 'disk one');
    const ro = join(b.dir, 'ro');
    const pseudo = join(b.dir, 'pseudo');
    for (const d of [out, ro, pseudo]) {
      mkdirSync(d);
      writeFileSync(join(d, 'f'), 'x');
      chmodSync(join(d, 'f'), 0o666);
    }
    writeFileSync(b.mounts, `/dev/sda1 / ext4 rw 0 0\n/dev/sdb1 ${out.replace(/ /g, '\\040')} ext4 rw,relatime 0 0\n/dev/sdc ${ro} squashfs ro,relatime 0 0\nproc ${pseudo} proc rw 0 0\n`);
    const r = b.run();
    expect(r.status, r.out.slice(-3000)).toBe(0);
    expect(statSync(join(out, 'f')).mode & 0o777).toBe(0o664);
    expect(statSync(join(ro, 'f')).mode & 0o777).toBe(0o666);
    expect(statSync(join(pseudo, 'f')).mode & 0o777).toBe(0o666);
  });

  it('fails closed, naming the path, when something stays writable', () => {
    const b = box();
    b.dirs('opt');
    b.file('opt/env', 0o777);
    const r = b.run({ FAKE_NO_CHMOD: '1' });
    expect(r.status).not.toBe(0);
    expect(r.out).toContain(join(b.fs, 'opt/env'));
    expect(r.out).not.toContain('LOCKED');
  });

  it('fails closed when an account is in another group, or the check as an account cannot run', () => {
    const b = box();
    for (const env of [{ FAKE_GROUPS: 'factory-code docker' }, { FAKE_NO_ACCOUNT: '1' }] as NodeJS.ProcessEnv[]) {
      const r = b.run(env);
      expect(r.status).not.toBe(0);
      expect(r.out).not.toContain('LOCKED');
    }
  });

  it('fails closed on a PATH entry that is relative or lies where the accounts write, and on a tool link into such a place', () => {
    const b = box();
    b.dirs('tmp/tools', 'work/node_modules/.bin', 'short/bin');
    symlinkSync(join(b.fs, 'tmp'), join(b.fs, 'short/into-tmp'));
    for (const entry of ['node_modules/.bin', join(b.fs, 'tmp/tools'), join(b.fs, 'tmp/not/there'), join(b.fs, 'work/node_modules/.bin'), join(b.fs, 'short/into-tmp/x')]) {
      const r = b.run({ FACTORY_STACK_PATH: entry });
      expect(r.status, entry).not.toBe(0);
      expect(r.out, entry).not.toContain('LOCKED');
    }
    symlinkSync('/var/tmp/planted', join(b.fs, 'short/bin/env'));
    const r = b.run({ FACTORY_STACK_PATH: join(b.fs, 'short/bin') });
    expect(r.status).not.toBe(0);
    expect(r.out).toContain(join(b.fs, 'short/bin/env'));
  });

  it('accepts a missing PATH folder outside those places', () => {
    const b = box();
    b.dirs('shared');
    b.chmod(0o777, 'shared');
    const r = b.run({ FACTORY_STACK_PATH: join(b.fs, 'shared/not/there') });
    expect(r.status, r.out.slice(-3000)).toBe(0);
    expect(b.mode('shared')).toBe(0o775);
    expect(existsSync(join(b.fs, 'shared/not'))).toBe(false);
  });

  it('looks at the whole machine by default, and runs in the set-up before the rules and the proxy', () => {
    const script = netSetupScript();
    expect(script).toContain('\nNET_LOCK_ROOTS=(/)\n');
    expect(script).toContain('\nNET_LOCK_SKIP=(/proc /sys /dev /tmp /var/tmp /run /var/mail/factory-agent /var/mail/factory-code)\n');
    expect(script).toContain('\nNET_LOCK_FROM=0\n');
    expect(script).toContain('\nNET_MOUNTS=/proc/self/mounts\n');
    const body = script.slice(script.indexOf('\nnet_setup_run() {'));
    const at = body.indexOf('net_lock_tools || return 1');
    expect(at).toBeGreaterThan(body.indexOf('useradd'));
    expect(at).toBeLessThan(body.indexOf('net_rules iptables'));
  });
});
