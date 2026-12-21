import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { reviewE2e } from '../src/cli/review.js';
import { installDeps, runCheck, startApp, stopApp, type AppSpawn, type FetchFn } from '../src/review/e2e.js';
import { alive } from './helpers/process.js';
import { withoutAiOff } from './helpers/fresh-fixture.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'e2e-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const waitFor = async (f: () => boolean, ms = 5000): Promise<void> => {
  const end = Date.now() + ms;
  while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
};

describe('startApp', () => {
  it('is ok when ready answers 200 on the 3rd poll', async () => {
    let calls = 0;
    // The first call is the probe before the spawn: nothing answers yet.
    const fetchImpl: FetchFn = async () => { if (++calls === 1) throw new Error('refused'); return { status: calls < 4 ? 503 : 200 }; };
    const r = await startApp({ cmd: 'sleep 60', ready: 'http://localhost:9/', timeoutMs: 10_000, cwd: dir, env: process.env, fetchImpl, pollMs: 20 });
    expect(r.ok).toBe(true);
    expect(calls).toBe(4);
    if (r.ok) {
      expect(alive(r.pid)).toBe(true);
      stopApp(r.pid, 300);
      await waitFor(() => !alive(r.pid));
      expect(alive(r.pid)).toBe(false);
    }
  });

  it('gives one high finding with the scrubbed last 40 log lines when never ready, without hanging', async () => {
    const cmd = 'for i in $(seq 1 60); do echo "line $i"; done; echo "token=SEEDED-SECRET-VALUE"; sleep 60';
    const fetchImpl: FetchFn = async () => { throw new Error('refused'); };
    const t0 = Date.now();
    const r = await startApp({ cmd, ready: 'http://127.0.0.1:9/', timeoutMs: 2000, cwd: dir, env: { ...process.env, MY_SECRET: 'SEEDED-SECRET-VALUE' }, fetchImpl });
    expect(Date.now() - t0).toBeLessThan(6000);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      const f = r.finding;
      expect(f).toMatchObject({ id: 'e2e-app-start', severity: 'high', file: 'PR description', title: 'the app did not start', status: 'open' });
      expect(f.body).toContain('line 60');
      expect(f.body).toContain('line 22');
      expect(f.body).not.toContain('line 21\n');
      expect(f.body).not.toContain('SEEDED-SECRET-VALUE');
    }
  });

  it('reports an app that exits early at once', async () => {
    const fetchImpl: FetchFn = async () => { throw new Error('refused'); };
    const t0 = Date.now();
    const r = await startApp({ cmd: 'echo boom; exit 3', ready: 'http://localhost:9/', timeoutMs: 20_000, cwd: dir, env: process.env, fetchImpl, pollMs: 50 });
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.finding.body).toContain('boom');
  });

  it('does not start the app when ready already answers: one high finding, the command never runs, the origin is blocked', async () => {
    const fetchImpl: FetchFn = async () => ({ status: 503 });
    const marker = join(dir, 'ran');
    const r = await startApp({ cmd: `touch ${marker}`, ready: 'http://localhost:8787/health', timeoutMs: 2000, cwd: dir, env: process.env, fetchImpl, pollMs: 20 });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.finding).toMatchObject({ id: 'e2e-port-in-use', severity: 'high', file: 'PR description', title: "The app's port was already in use", status: 'open' });
      expect(r.finding.body).toContain('http://localhost:8787');
      expect(r.finding.body).toContain('before the app was started');
    }
    await new Promise((res) => setTimeout(res, 300));
    expect(existsSync(marker)).toBe(false);
  });

  it('refuses a ready URL that is not local http', async () => {
    await expect(startApp({ cmd: 'true', ready: 'http://example.com/', timeoutMs: 1000, cwd: dir, env: process.env })).rejects.toThrow(/localhost/);
  });

  it('starts the process with a minimal environment and its own process group', async () => {
    let seen: { env: Record<string, string>; detached: boolean } | undefined;
    const spawnImpl: AppSpawn = (_c, _a, opts) => {
      seen = { env: opts.env, detached: opts.detached };
      return { pid: undefined, on: () => undefined, unref: () => undefined };
    };
    await startApp({
      cmd: 'x', ready: 'http://localhost:9/', timeoutMs: 100, cwd: dir, spawnImpl,
      env: { ...process.env, GH_TOKEN: 'a', GITHUB_TOKEN: 'b', ANTHROPIC_API_KEY: 'c' },
    });
    expect(seen!.detached).toBe(true);
    expect(Object.keys(seen!.env).sort()).toEqual(['CI', 'HOME', 'LANG', 'PATH', 'TMPDIR']);
  });

  it('really runs the app without the tokens', async () => {
    const out = join(dir, 'env.txt');
    const fetchImpl: FetchFn = async () => { if (!existsSync(out)) throw new Error('refused'); return { status: 200 }; };
    const r = await startApp({
      cmd: `echo "[$GH_TOKEN][$GITHUB_TOKEN][$ANTHROPIC_API_KEY]" > ${out}; sleep 60`, ready: 'http://localhost:9/', timeoutMs: 5000, cwd: dir,
      env: { ...process.env, GH_TOKEN: 'a', GITHUB_TOKEN: 'b', ANTHROPIC_API_KEY: 'c' }, fetchImpl, pollMs: 20,
    });
    expect(r.ok).toBe(true);
    expect(readFileSync(out, 'utf8').trim()).toBe('[][][]');
    if (r.ok) stopApp(r.pid, 300);
  });
});

describe('installDeps', () => {
  it('runs the command in the cwd with no token or key, and is null on success', async () => {
    const f = await installDeps({ cmd: 'printenv GH_TOKEN ANTHROPIC_API_KEY', cwd: dir, env: { ...process.env, GH_TOKEN: 'a', ANTHROPIC_API_KEY: 'c' } });
    expect(f).not.toBeNull(); // printenv exits 1 when the variables are unset: they never reached the command
    expect(await installDeps({ cmd: 'touch installed', cwd: dir, env: process.env })).toBeNull();
    expect(existsSync(join(dir, 'installed'))).toBe(true);
  });
  it('a failure is one high finding with the scrubbed output; a timeout fails too', async () => {
    const f = await installDeps({ cmd: 'echo token=SEEDED-SECRET-VALUE; factory-missing-tool', cwd: dir, env: { ...process.env, MY_SECRET: 'SEEDED-SECRET-VALUE' } });
    expect(f).toMatchObject({ id: 'e2e-install-failed', severity: 'high', title: 'The dependency install failed', status: 'open' });
    expect(f!.body).toContain('not found');
    expect(f!.body).not.toContain('SEEDED-SECRET-VALUE');
    expect(await installDeps({ cmd: 'sleep 30', cwd: dir, env: process.env, timeoutMs: 300 })).not.toBeNull();
  }, 20_000);
});

describe('stopApp', () => {
  it('kills a child and the grandchild it spawned (process group)', async () => {
    const gc = join(dir, 'gc.pid');
    const fetchImpl: FetchFn = async () => { if (!existsSync(gc)) throw new Error('refused'); return { status: 200 }; };
    const r = await startApp({ cmd: `sh -c 'sleep 300 & echo $! > ${gc}; wait'`, ready: 'http://localhost:9/', timeoutMs: 5000, cwd: dir, env: process.env, fetchImpl, pollMs: 20 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    await waitFor(() => readFileSync(gc, 'utf8').trim() !== '');
    const grandchild = Number(readFileSync(gc, 'utf8').trim());
    expect(alive(grandchild)).toBe(true);
    stopApp(r.pid, 300);
    await waitFor(() => !alive(grandchild));
    expect(alive(grandchild)).toBe(false);
    // The leader is this process's child: it is reaped once the event loop turns.
    await waitFor(() => !alive(r.pid));
    expect(alive(r.pid)).toBe(false);
  });

  it('kills a child that left the app\'s process group (same session)', async () => {
    const gc = join(dir, 'gc2.pid');
    const fetchImpl: FetchFn = async () => { if (!existsSync(gc)) throw new Error('refused'); return { status: 200 }; };
    // setpgrp: the child moves to a process group of its own, still in the app's session.
    const r = await startApp({ cmd: `perl -e "setpgrp(0,0); exec q(sleep), q(300)" & echo $! > ${gc}; wait`, ready: 'http://localhost:9/', timeoutMs: 5000, cwd: dir, env: process.env, fetchImpl, pollMs: 20 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    await waitFor(() => readFileSync(gc, 'utf8').trim() !== '');
    const child = Number(readFileSync(gc, 'utf8').trim());
    expect(alive(child)).toBe(true);
    stopApp(r.pid, 300);
    await waitFor(() => !alive(child));
    expect(alive(child)).toBe(false);
  });

  it('sends SIGKILL to a group that ignores SIGTERM', async () => {
    const mark = join(dir, 'up');
    const fetchImpl: FetchFn = async () => { if (!existsSync(mark)) throw new Error('refused'); return { status: 200 }; };
    const r = await startApp({ cmd: `trap '' TERM; touch ${mark}; while true; do sleep 1; done`, ready: 'http://localhost:9/', timeoutMs: 5000, cwd: dir, env: process.env, fetchImpl, pollMs: 20 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    stopApp(r.pid, 300);
    await waitFor(() => !alive(r.pid));
    expect(alive(r.pid)).toBe(false);
  });
});

describe('runCheck', () => {
  it('scrubs a seeded secret from the output and returns the exit code', async () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'f'), 'x');
    const r = await runCheck('echo "key=SEEDED-SECRET-VALUE"; echo err >&2; exit 4', dir, { PATH: process.env['PATH'], MY_TOKEN: 'SEEDED-SECRET-VALUE' });
    expect(r.exitCode).toBe(4);
    expect(r.output).not.toContain('SEEDED-SECRET-VALUE');
    expect(r.output).toContain('err');
  });
});

describe('factory review e2e (CLI)', () => {
  const CLI = join(process.cwd(), 'src/cli.ts');
  const FIXTURE = join(process.cwd(), 'test/fixtures/factory.valid.yaml');
  const cli = (args: string[]) => {
    const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), CLI, 'review', 'e2e', ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, CI: '' } });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const yaml = (e2e: string) => writeFileSync(join(dir, 'factory.yaml'), `${withoutAiOff(readFileSync(FIXTURE, 'utf8'))}aiReview:\n  enabled: true\n  e2e:\n${e2e}`);

  it('start: an app that is not ready in time leaves the one high finding and no pid (exit 0)', () => {
    yaml('    start: "sleep 30"\n    ready: "http://127.0.0.1:1/"\n    readyTimeoutSeconds: 1\n');
    const r = cli(['start']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('the app did not start');
    // The fact for the shell is the command's own stdout: the finding on one line, then the fixed last line.
    const lines = r.out.trimEnd().split('\n');
    expect(lines[lines.length - 1]).toBe('app-started=no');
    const line = lines.find((l) => l.startsWith('start-finding='))!;
    expect(JSON.parse(line.slice('start-finding='.length))).toMatchObject([{ severity: 'high' }]);
    const f = JSON.parse(readFileSync(join(dir, 'factory-work/review/e2e-start-findings.json'), 'utf8')) as { severity: string; title: string }[];
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ severity: 'high' });
    expect(f[0]!.title).toContain('the app did not start');
    expect(existsSync(join(dir, 'factory-work/e2e/app.pid'))).toBe(false);
  }, 30_000);

  it('stop: without a pid file there is nothing to stop; with one the process group is killed and the file removed', async () => {
    yaml('    start: "sleep 30"\n    ready: "http://127.0.0.1:1/"\n');
    const none = cli(['stop']);
    expect(none.code, none.err).toBe(0);
    expect(none.out).toContain('no app to stop');
    const child = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
    child.unref();
    mkdirSync(join(dir, 'factory-work/e2e'), { recursive: true });
    writeFileSync(join(dir, 'factory-work/e2e/app.pid'), `${child.pid}\n`);
    const r = cli(['stop']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('app stopped');
    await waitFor(() => !alive(child.pid!));
    expect(alive(child.pid!)).toBe(false);
    expect(existsSync(join(dir, 'factory-work/e2e/app.pid'))).toBe(false);
  }, 30_000);

  it('command: the output and exit code go to command.txt; a failing command is data (exit 0)', () => {
    yaml('    command: "echo checked; exit 3"\n');
    const r = cli(['command']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('e2e command exited 3');
    const txt = readFileSync(join(dir, 'factory-work/e2e/command.txt'), 'utf8');
    expect(txt).toContain('$ echo checked; exit 3');
    expect(txt).toContain('checked');
    expect(txt).toContain('[exit 3]');
  }, 30_000);

  it('refuses a ready URL that is not local, and runs nothing without aiReview.e2e', () => {
    yaml('    start: "sleep 30"\n    ready: "http://example.com/"\n');
    expect(cli(['start']).code).toBe(2);
    writeFileSync(join(dir, 'factory.yaml'), readFileSync(FIXTURE, 'utf8'));
    expect(cli(['command']).code).toBe(2);
  }, 30_000);
});

// Network limits (Task 15): the app under review and the e2e command start as factory-code, through sudo, with the account's own home.
describe('the app and the e2e command as another account (--as)', () => {
  const AS = { account: 'factory-code', proxy: 'http://127.0.0.1:8899' };
  const withTemp = async <T>(f: () => Promise<T>): Promise<T> => {
    const before = process.env['RUNNER_TEMP'];
    process.env['RUNNER_TEMP'] = dir;
    mkdirSync(join(dir, 'home-factory-code'), { recursive: true });
    try {
      return await f();
    } finally {
      if (before === undefined) delete process.env['RUNNER_TEMP']; else process.env['RUNNER_TEMP'] = before;
    }
  };
  const fakeSudo = (): { bin: string; log: string } => {
    const bin = join(dir, 'bin');
    mkdirSync(bin, { recursive: true });
    const log = join(dir, 'sudo.log');
    writeFileSync(log, '');
    writeFileSync(join(bin, 'sudo'), `#!/bin/bash\nprintf '%s\\n' "$*" >> "${log}"\n[ "$1 $2" = "-n pkill" ] && exit 0\necho ran-by-sudo\n`, { mode: 0o755 });
    return { bin, log };
  };
  it('startApp: sudo -n -u factory-code -- env -i <minimal env + proxy> sh -c <cmd>; sudo itself gets only a PATH', async () => {
    let seen: { command: string; args: string[]; env: Record<string, string> } | undefined;
    const spawnImpl: AppSpawn = (command, args, opts) => {
      seen = { command, args, env: opts.env };
      return { pid: undefined, on: () => undefined, unref: () => undefined };
    };
    await withTemp(() => startApp({ cmd: 'npm run dev', ready: 'http://localhost:8787/', timeoutMs: 100, cwd: dir, spawnImpl, as: AS, env: { ...process.env, GH_TOKEN: 'canary-gh', ANTHROPIC_API_KEY: 'canary-key' } }));
    expect(seen!.command).toBe('sudo');
    expect(seen!.args.slice(0, 5)).toEqual(['-n', '-u', 'factory-code', '--', 'env']);
    expect(seen!.args[5]).toBe('-i');
    expect(seen!.args.slice(-3)).toEqual(['sh', '-c', 'npm run dev']);
    const kv = seen!.args.slice(6, -3);
    expect(kv).toContain(`HOME=${dir}/home-factory-code`);
    expect(kv).toContain('HTTPS_PROXY=http://127.0.0.1:8899');
    expect(kv).toContain('NO_PROXY=localhost,127.0.0.1');
    expect(kv.join(' ')).not.toContain('canary');
    expect(Object.keys(seen!.env)).toEqual(['PATH']);
  });
  it('startApp --as without the account\'s home does not start anything', async () => {
    const before = process.env['RUNNER_TEMP'];
    process.env['RUNNER_TEMP'] = join(dir, 'nowhere');
    try {
      await expect(startApp({ cmd: 'true', ready: 'http://localhost:9/', timeoutMs: 100, cwd: dir, as: AS, env: process.env })).rejects.toThrow(/does not exist/);
    } finally {
      if (before === undefined) delete process.env['RUNNER_TEMP']; else process.env['RUNNER_TEMP'] = before;
    }
  });
  it('stopApp as an account kills by user through sudo (the runner\'s user may not signal it), and says so once the account has nothing left', () => {
    const { bin, log } = fakeSudo();
    const before = process.env['PATH'];
    process.env['PATH'] = `${bin}:${before}`;
    try {
      stopApp(424242, 100, AS);
    } finally {
      process.env['PATH'] = before;
    }
    const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean);
    expect(calls).toContain('-n pkill -KILL -u factory-code');
  });
  it('runCheck as an account: the command line is the same sudo form, with the output scrubbed', async () => {
    const { bin, log } = fakeSudo();
    const r = await runCheck('npm run e2e', dir, { PATH: `${bin}:${process.env['PATH']}`, HOME: join(dir, 'home-factory-code'), HTTPS_PROXY: AS.proxy }, 5000, AS);
    expect(r.exitCode).toBe(0);
    expect(r.output).toContain('ran-by-sudo');
    const line = readFileSync(log, 'utf8').split('\n').filter(Boolean)[0]!;
    expect(line).toMatch(/^-n -u factory-code -- env -i .*HTTPS_PROXY=http:\/\/127\.0\.0\.1:8899.* sh -c npm run e2e$/);
  });
  it('review e2e takes --as and --proxy, checked as run-tests checks them', async () => {
    await expect(reviewE2e(['start', '--proxy', 'http://127.0.0.1:8899'])).rejects.toThrow(/--proxy only goes with --as/);
    await expect(reviewE2e(['start', '--as', 'Root;x'])).rejects.toThrow(/--as must be an account name/);
    await expect(reviewE2e(['command', '--as', 'factory-code', '--proxy', 'http://example.com:1'])).rejects.toThrow(/--proxy must be http:\/\/127\.0\.0\.1/);
  });
});
