import { spawnSync } from 'node:child_process';
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openOutput } from '../src/review/outputs.js';
import { runCheck, startApp, type FetchFn } from '../src/review/e2e.js';
import { alive } from './helpers/process.js';
import { withoutAiOff } from './helpers/fresh-fixture.js';

// The app under AI review runs as another account in its own copy of the tree (plan 2026-12-22-app-under-review-sandbox,
// Task 1): the outputs are opened by the trusted CLI in a folder only the runner's user can write, without following links.
// The fake `sudo` runs as the same user, so these tests prove argv and paths, not rights (rights: rows N20 to N25).

let dir: string;
let bin: string;
let out: string;
let tree: string;
let rt: string;
let log: string;
const saved = { RUNNER_TEMP: process.env['RUNNER_TEMP'] };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'outputs-'));
  [bin, out, tree, rt] = ['bin', 'out', 'tree', 'rt'].map((d) => join(dir, d)) as [string, string, string, string];
  for (const d of [bin, tree, rt, join(rt, 'home-factory-code')]) mkdirSync(d, { recursive: true });
  mkdirSync(out, { mode: 0o700 });
  log = join(dir, 'sudo.log');
  writeFileSync(log, '');
  // Records every argument. `pkill -s <sid>` is carried out (without -u: there is no such account here), `pkill -u` only
  // recorded; anything else runs what follows `--`.
  writeFileSync(join(bin, 'sudo'), `#!/bin/bash\n{ for a in "$@"; do printf 'ARG:%s\\n' "$a"; done; echo END; } >> "${log}"\nif [ "$2" = pkill ]; then if [ "$4" = -s ]; then pkill "$3" -s "$5"; fi; exit 0; fi\nwhile [ "$1" != -- ]; do shift; done\nshift\nexec "$@"\n`);
  chmodSync(join(bin, 'sudo'), 0o755);
  process.env['RUNNER_TEMP'] = rt;
});
afterEach(() => {
  if (saved.RUNNER_TEMP === undefined) delete process.env['RUNNER_TEMP'];
  else process.env['RUNNER_TEMP'] = saved.RUNNER_TEMP;
  rmSync(dir, { recursive: true, force: true });
});

const calls = (): string[][] => readFileSync(log, 'utf8').split('END\n').filter((c) => c !== '').map((c) => c.split('\n').filter((l) => l !== '').map((l) => l.replace(/^ARG:/, '')));
const other = () => ({ as: { account: 'factory-code', proxy: 'http://127.0.0.1:8899' }, tree, out });
const env = (more: Record<string, string> = {}): NodeJS.ProcessEnv => ({ PATH: `${bin}:${process.env['PATH']}`, GH_TOKEN: 'ghs_canary_token', ...more });
const noAnswer: FetchFn = async () => { throw new Error('refused'); };
const upWhen = (f: string): FetchFn => async () => { if (!existsSync(f)) throw new Error('refused'); return { status: 200 }; };

describe('openOutput', () => {
  it('creates a new file, mode 0600, appending', () => {
    const fd = openOutput(out, 'app.log');
    writeSync(fd, 'a');
    closeSync(fd);
    expect(readFileSync(join(out, 'app.log'), 'utf8')).toBe('a');
    expect(lstatSync(join(out, 'app.log')).mode & 0o777).toBe(0o600);
  });

  it('refuses a link, a dangling link and an existing file, and leaves the link target unchanged (H4)', () => {
    writeFileSync(join(dir, 'canary'), 'keep');
    symlinkSync(join(dir, 'canary'), join(out, 'app.log'));
    symlinkSync(join(dir, 'nothing'), join(out, 'command.txt'));
    writeFileSync(join(out, 'other.txt'), 'mine');
    for (const n of ['app.log', 'command.txt', 'other.txt']) expect(() => openOutput(out, n), n).toThrow();
    expect(readFileSync(join(dir, 'canary'), 'utf8')).toBe('keep');
    expect(existsSync(join(dir, 'nothing'))).toBe(false);
    expect(readlinkSync(join(out, 'app.log'))).toBe(join(dir, 'canary'));
    expect(readFileSync(join(out, 'other.txt'), 'utf8')).toBe('mine');
  });

  it('refuses a folder that is a link, or that group or others may write, or that is not there', () => {
    mkdirSync(join(dir, 'real'), { mode: 0o700 });
    symlinkSync(join(dir, 'real'), join(dir, 'linked'));
    mkdirSync(join(dir, 'open'));
    chmodSync(join(dir, 'open'), 0o777);
    for (const d of ['linked', 'open', 'absent']) expect(() => openOutput(join(dir, d), 'app.log'), d).toThrow();
    expect(readdirSync(join(dir, 'real'))).toEqual([]);
    expect(readdirSync(join(dir, 'open'))).toEqual([]);
  });

  it('refuses a name that is not a plain file name', () => {
    for (const n of ['', '../x', 'a/b', '.hidden', 'A.log', 'x'.repeat(40)]) expect(() => openOutput(out, n), n).toThrow();
  });
});

describe('startApp as another account', () => {
  it('sudo is found on the step\'s PATH, never on the stack PATH the app gets', async () => {
    const planted = join(dir, 'planted');
    mkdirSync(planted);
    writeFileSync(join(planted, 'sudo'), `#!/bin/sh\ntouch ${join(dir, 'planted-ran')}\n`);
    chmodSync(join(planted, 'sudo'), 0o755);
    const stack = env({ FACTORY_STACK_HOME: dir, FACTORY_STACK_PATH: `${planted}:${process.env['PATH']}` });
    const r = await startApp({ cmd: 'touch up; sleep 30', ready: 'http://localhost:9/', timeoutMs: 5000, cwd: dir, env: stack, fetchImpl: upWhen(join(tree, 'up')), pollMs: 20, other: other() });
    expect(existsSync(join(dir, 'planted-ran'))).toBe(false);
    expect(r.ok).toBe(true);
    if (r.ok) spawnSync('pkill', ['-KILL', '-s', String(r.pid)]);
  });
  it('runs `sudo -n -u <account> -- env -i <environment> /bin/sh -c ... sh <tree> <cmd>` from /, with no token, and the command unchanged', async () => {
    const cmd = `printf '%s' "$PWD|it's \\$HOME" > seen; touch up; sleep 30`;
    const r = await startApp({ cmd, ready: 'http://localhost:9/', timeoutMs: 5000, cwd: dir, env: env(), fetchImpl: upWhen(join(tree, 'up')), pollMs: 20, other: other() });
    expect(r.ok).toBe(true);
    const a = calls()[0]!;
    expect(a.slice(0, 6)).toEqual(['-n', '-u', 'factory-code', '--', 'env', '-i']);
    expect(a.slice(-6)).toEqual(['/bin/sh', '-c', 'cd -- "$1" && exec /bin/sh -c "$2"', 'sh', tree, cmd]);
    expect(a.join('\n')).not.toContain('ghs_canary_token');
    expect(a).toContain(`HOME=${join(rt, 'home-factory-code')}`);
    expect(a).toContain('HTTPS_PROXY=http://127.0.0.1:8899');
    expect(a).toContain('NO_PROXY=localhost,127.0.0.1');
    expect(readFileSync(join(tree, 'seen'), 'utf8')).toBe(`${tree}|it's $HOME`);
    // The log is the handle in --out; nothing is made under factory-work/.
    expect(existsSync(join(out, 'app.log'))).toBe(true);
    expect(existsSync(join(dir, 'factory-work'))).toBe(false);
    if (r.ok) process.kill(-r.pid, 'SIGKILL');
  });

  it('a start that fails kills the account by user, and the finding has the log tail', async () => {
    const r = await startApp({ cmd: 'echo boom-line; exit 1', ready: 'http://localhost:9/', timeoutMs: 3000, cwd: dir, env: env(), fetchImpl: noAnswer, pollMs: 20, other: other() });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.finding.body).toContain('boom-line');
    expect(calls()).toContainEqual(['-n', 'pkill', '-KILL', '-u', 'factory-code']);
  });

  it('the finding reads only the end of a huge log', async () => {
    const r = await startApp({ cmd: 'echo FIRST-LINE; head -c 600000 /dev/zero | tr "\\0" x; echo; echo LAST-LINE; exit 1', ready: 'http://localhost:9/', timeoutMs: 5000, cwd: dir, env: env(), fetchImpl: noAnswer, pollMs: 20, other: other() });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.finding.body).toContain('LAST-LINE');
    if (!r.ok) expect(r.finding.body).not.toContain('FIRST-LINE');
  });

  it('a check command that times out kills only its own session: the app lives on', async () => {
    const r = await startApp({ cmd: 'touch up; exec sleep 30', ready: 'http://localhost:9/', timeoutMs: 5000, cwd: dir, env: env(), fetchImpl: upWhen(join(tree, 'up')), pollMs: 20, other: other() });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    writeFileSync(log, '');
    // The check command's `sudo` is the one on the step's own PATH (sudoPath), so the fake goes there.
    vi.stubEnv('PATH', env()['PATH']!);
    const c = await runCheck('sleep 30 & echo $! > child; sleep 30', tree, env() as Record<string, string>, 1000, other());
    vi.unstubAllEnvs();
    expect(c.exitCode).toBe(-1);
    expect(c.output).toContain('timed out');
    const kills = calls().filter((a) => a[1] === 'pkill');
    expect(kills).toHaveLength(1);
    expect(kills[0]!.slice(0, 4)).toEqual(['-n', 'pkill', '-KILL', '-s']);
    expect(kills[0]!.slice(5)).toEqual(['-u', 'factory-code']);
    expect(alive(r.pid)).toBe(true);
    const child = Number(readFileSync(join(tree, 'child'), 'utf8'));
    await new Promise((x) => setTimeout(x, 200));
    expect(alive(child)).toBe(false);
    process.kill(-r.pid, 'SIGKILL');
  });
});

describe('factory review e2e --as (CLI)', () => {
  const CLI = join(process.cwd(), 'src/cli.ts');
  const FIXTURE = join(process.cwd(), 'test/fixtures/factory.valid.yaml');
  const cli = (args: string[]) => {
    const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), CLI, 'review', 'e2e', ...args], {
      cwd: dir, encoding: 'utf8', timeout: 60_000, env: { ...process.env, CI: '', PATH: `${bin}:${process.env['PATH']}`, RUNNER_TEMP: rt, FACTORY_REVIEW_LOG: join(dir, 'review-log.jsonl') },
    });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const four = (): string[] => ['--as', 'factory-code', '--proxy', 'http://127.0.0.1:8899', '--tree', tree, '--out', out];
  const yaml = (at: string, e2e: string): void => writeFileSync(join(at, 'factory.yaml'), `${withoutAiOff(readFileSync(FIXTURE, 'utf8'))}aiReview:\n  enabled: true\n  e2e:\n${e2e}`);
  /** factory-work is a link to a folder with canaries: nothing may be written through it. */
  const linkWork = (): string => {
    const target = join(dir, 'canary-dir');
    mkdirSync(join(target, 'e2e'), { recursive: true });
    symlinkSync(target, join(dir, 'factory-work'));
    return target;
  };

  it('command: command.txt goes to --out only, and the factory.yaml in --tree is ignored (H3)', () => {
    yaml(dir, '    command: "echo from-workspace-yaml"\n');
    yaml(tree, '    command: "echo from-tree-yaml"\n');
    const target = linkWork();
    const r = cli(['command', ...four()]);
    expect(r.code, r.err).toBe(0);
    const txt = readFileSync(join(out, 'command.txt'), 'utf8');
    expect(txt).toContain('from-workspace-yaml');
    expect(txt).not.toContain('from-tree-yaml');
    expect(readdirSync(join(target, 'e2e'))).toEqual([]);
    expect(readdirSync(target)).toEqual(['e2e']);
    expect(readFileSync(join(dir, 'review-log.jsonl'), 'utf8')).toContain('"kind":"command"');
  }, 60_000);

  it('start: a failing app prints the finding and writes no START_FINDINGS, no app.pid and nothing under factory-work/', () => {
    yaml(dir, '    start: "exit 1"\n    ready: "http://127.0.0.1:1/"\n    readyTimeoutSeconds: 2\n');
    const target = linkWork();
    const r = cli(['start', ...four()]);
    expect(r.code, r.err).toBe(0);
    expect(r.out.trimEnd().split('\n').at(-1)).toBe('app-started=no');
    expect(r.out).toContain('start-finding=[');
    expect(readdirSync(target)).toEqual(['e2e']);
    expect(readdirSync(join(target, 'e2e'))).toEqual([]);
    expect(readdirSync(out)).toEqual(['app.log']);
  }, 60_000);

  it('some of the four options, stop with any of them, or a relative path are usage errors, and nothing runs', () => {
    yaml(dir, '    command: "echo x"\n');
    for (const args of [
      ['command', ...four().slice(0, 6)], ['command', '--tree', tree], ['command', '--as', 'factory-code'],
      ['stop', ...four()], ['command', ...four().slice(0, 4), '--tree', 'rel', '--out', out], ['command', ...four().slice(0, 6), '--out', 'rel'],
    ]) expect(cli(args).code, args.join(' ')).toBe(2);
    expect(calls()).toEqual([]);
    expect(readdirSync(out)).toEqual([]);
  }, 60_000);
});
