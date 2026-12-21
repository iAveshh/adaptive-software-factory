// Row T5 (the part that needs no runner): the shape of factory-bench's .github/workflows/bench.yml. The file lives in the
// factory-bench checkout, never in this repository; the tests are skipped where it is not there. What only a real runner can
// show (the accounts, the rules, the proxy, the model host) is NOT covered here: see acceptance/test-ticket-set.md, T5.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const FILE = process.env['BENCH_WORKFLOW'] ?? '/home/user/factory-bench/.github/workflows/bench.yml';
const present = existsSync(FILE);
type Step = { name?: string; uses?: string; if?: string; env?: Record<string, string>; run?: string; with?: Record<string, unknown> };
type Job = { needs?: string; 'timeout-minutes'?: number; permissions?: Record<string, string>; steps: Step[] };
const load = (): { text: string; wf: { permissions: Record<string, string>; on: { workflow_dispatch: { inputs: Record<string, { default?: unknown }> } }; jobs: Record<string, Job> } } => {
  const text = readFileSync(FILE, 'utf8');
  return { text, wf: parse(text) };
};
const checkouts = (j: Job): Step[] => j.steps.filter((s) => s.uses?.startsWith('actions/checkout@'));

describe.skipIf(!present)('bench.yml', () => {
  it('is two jobs, grade after run, each with a timeout, read-only contents', () => {
    const { wf } = load();
    expect(Object.keys(wf.jobs)).toEqual(['run', 'grade']);
    expect(wf.jobs['grade']!.needs).toBe('run');
    expect(wf.jobs['run']!.needs).toBeUndefined();
    for (const j of Object.values(wf.jobs)) expect(j['timeout-minutes']).toBe(120);
    expect(wf.permissions).toEqual({ contents: 'read' });
    for (const j of Object.values(wf.jobs)) expect(j.permissions).toEqual({ contents: 'read' });
  });

  it('is started by hand with the five inputs and a stub input that defaults to true', () => {
    const { wf } = load();
    expect(Object.keys(wf.on)).toEqual(['workflow_dispatch']);
    const inputs = wf.on.workflow_dispatch.inputs;
    for (const n of ['factory_commit', 'model', 'tickets', 'trials', 'ceiling', 'stub']) expect(inputs[n], n).toBeDefined();
    expect(inputs['stub']!.default).toBe(true);
  });

  it('job run checks out neither hidden/ nor reference/ (sparse list), job grade does', () => {
    const { wf } = load();
    const run = checkouts(wf.jobs['run']!);
    expect(run).toHaveLength(1);
    const list = String(run[0]!.with?.['sparse-checkout'] ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
    expect(list.length).toBeGreaterThan(0);
    expect(list).toEqual(expect.arrayContaining(['/tickets/', '/seeds/', '/VERSION']));
    for (const l of list) expect(l, l).not.toMatch(/hidden|reference/);
    expect(run[0]!.with?.['sparse-checkout-cone-mode']).toBe(false);
    const grade = String(checkouts(wf.jobs['grade']!)[0]!.with?.['sparse-checkout'] ?? '');
    expect(grade).toMatch(/\/hidden\//);
    expect(grade).toMatch(/\/reference\//);
    // Job run never copies them; its only mention is the check that they are absent.
    for (const st of wf.jobs['run']!.steps) expect(st.run ?? '', st.name).not.toMatch(/\b(cp|mv|rsync|tar)\b[^\n]*(hidden|reference)/);
  });

  it('every checkout has persist-credentials: false', () => {
    const { wf } = load();
    const all = Object.values(wf.jobs).flatMap(checkouts);
    expect(all).toHaveLength(2);
    for (const c of all) expect(c.with?.['persist-credentials']).toBe(false);
  });

  it('job grade holds no model key, in any form', () => {
    const { wf } = load();
    const text = JSON.stringify(wf.jobs['grade']);
    expect(text).not.toContain('BENCH_ANTHROPIC_API_KEY');
    expect(text).not.toMatch(/secrets\.(?!FACTORY_READ_KEY)/);
  });

  it('secrets appear only where they are needed: the read key in the fetch step of each job, the model key in one paid step', () => {
    const { wf, text } = load();
    const uses = Object.entries(wf.jobs).flatMap(([jn, j]) => j.steps.flatMap((s) => Object.entries(s.env ?? {}).filter(([, v]) => /secrets\./.test(String(v))).map(([k, v]) => ({ jn, step: s, k, v: String(v) }))));
    expect(uses.map((u) => `${u.jn}:${u.k}`).sort()).toEqual(['grade:FACTORY_READ_KEY', 'run:BENCH_ANTHROPIC_API_KEY', 'run:FACTORY_READ_KEY']);
    // No expression with secrets outside an env mapping of a step (not in a run script, not in `with`, not in a job env).
    expect((text.match(/\$\{\{\s*secrets\./g) ?? []).length).toBe(3);
    const paid = uses.find((u) => u.k === 'BENCH_ANTHROPIC_API_KEY')!;
    expect(paid.step.if).toMatch(/!inputs\.stub/);
    // The stub path never sees the key; the paid-only variables are set only in the paid step.
    for (const s of wf.jobs['run']!.steps) {
      const body = `${s.run ?? ''}${JSON.stringify(s.env ?? {})}`;
      if (s !== paid.step) {
        expect(body, s.name).not.toMatch(/--preserve-env|GITHUB_ACTIONS=true|BENCH_PAID=1/);
      }
    }
    expect(paid.step.run).toMatch(/--preserve-env=BENCH_ANTHROPIC_API_KEY/);
    expect(paid.step.run).toMatch(/GITHUB_ACTIONS=true/);
    expect(paid.step.run).toMatch(/BENCH_PAID=1/);
    // By name only: the value is never expanded onto a command line.
    expect(text).not.toMatch(/BENCH_ANTHROPIC_API_KEY="\$/);
    expect(text).not.toMatch(/ANTHROPIC_API_KEY="\$\{?BENCH_ANTHROPIC_API_KEY/);
    expect(text).not.toMatch(/echo[^\n]*(ANTHROPIC_API_KEY|FACTORY_READ_KEY)\b(?!.*is)/);
  });

  it('the read key is written to a 0600 file, removed by trap, and only in the fetch step', () => {
    const { wf } = load();
    for (const j of Object.values(wf.jobs)) {
      const withKey = j.steps.filter((s) => JSON.stringify(s).includes('FACTORY_READ_KEY'));
      const fetchers = withKey.filter((s) => s.env?.['FACTORY_READ_KEY']);
      expect(fetchers).toHaveLength(1);
      const run = fetchers[0]!.run!;
      expect(run).toMatch(/trap 'rm -f "\$keyfile"' EXIT/);
      expect(run).toMatch(/umask 077/);
      expect(run).toMatch(/printf '%s\\n' "\$FACTORY_READ_KEY" >/);
    }
  });

  it('no step has GH_TOKEN, GITHUB_TOKEN or github.token in its environment or text', () => {
    const { wf, text } = load();
    for (const j of Object.values(wf.jobs)) {
      for (const s of j.steps) {
        const keys = Object.keys(s.env ?? {});
        expect(keys, s.name).not.toContain('GH_TOKEN');
        expect(keys, s.name).not.toContain('GITHUB_TOKEN');
        expect(JSON.stringify(s.env ?? {}), s.name).not.toMatch(/github\.token|secrets\.GITHUB_TOKEN/);
        expect(JSON.stringify(s.with ?? {}), s.name).not.toMatch(/github\.token|secrets\.GITHUB_TOKEN|\btoken\b/);
      }
    }
    expect(text).not.toMatch(/\$\{\{\s*github\.token|secrets\.GITHUB_TOKEN/);
  });

  it('inputs reach scripts through env only, never through an expression inside a run script', () => {
    const { wf } = load();
    for (const j of Object.values(wf.jobs)) for (const s of j.steps) expect(s.run ?? '', s.name).not.toMatch(/\$\{\{/);
  });

  it('has the check step before the trials, and the trials run as bench-agent through the proxy', () => {
    const { wf } = load();
    const names = wf.jobs['run']!.steps.map((s) => s.name ?? s.uses ?? '');
    const check = names.findIndex((n) => /^Check, before any trial/.test(n));
    const trials = names.findIndex((n) => /^Trials with/.test(n));
    expect(check).toBeGreaterThan(-1);
    expect(trials).toBeGreaterThan(check);
    const step = wf.jobs['run']!.steps[check]!;
    expect(step.run).toContain('no token, no key');
    for (const n of ['FACTORY_READ_KEY', 'GH_TOKEN', 'GITHUB_TOKEN', 'ACTIONS_RUNTIME_TOKEN']) expect(step.run).toContain(n);
    for (const s of wf.jobs['run']!.steps.filter((x) => /^Trials with/.test(x.name ?? ''))) {
      expect(s.run).toMatch(/-u bench-agent/);
      expect(s.run).toMatch(/HTTPS_PROXY="http:\/\/127\.0\.0\.1:8899"/);
    }
  });
});

const GH = dirname(FILE);
const CLEAN = join(GH, '..', 'bench-clean.sh');
const NET = join(GH, '..', 'bench-net.sh');
const AS = join(GH, '..', 'bench-as.sh');
const bash = (script: string, env: NodeJS.ProcessEnv = {}): { status: number | null; out: string; err: string } => {
  const r = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { PATH: process.env['PATH'], ...env } });
  return { status: r.status, out: r.stdout, err: r.stderr };
};
const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? [join(d, e.name), ...walk(join(d, e.name))] : [join(d, e.name)]));

describe.skipIf(!present)('the shell parts', () => {
  it('bash -n: both scripts and every run block of the workflow', () => {
    for (const f of [CLEAN, NET, AS]) expect(spawnSync('bash', ['-n', f]).status, f).toBe(0);
    const { wf } = load();
    for (const [jn, j] of Object.entries(wf.jobs)) {
      for (const st of j.steps) {
        if (!st.run) continue;
        const r = spawnSync('bash', ['-n'], { input: st.run, encoding: 'utf8' });
        expect(r.status, `${jn}: ${st.name}: ${r.stderr}`).toBe(0);
      }
    }
  });

  it('bench_clean_tree keeps regular files and directories only, counts the rest, never follows or uploads a link', () => {
    const d = mkdtempSync(join(tmpdir(), 'bench-clean-'));
    const src = join(d, 'bench-out');
    const outside = join(d, 'outside.txt');
    writeFileSync(outside, 'outside-secret');
    mkdirSync(join(src, 'runs', '1-1', 'tip'), { recursive: true });
    mkdirSync(join(src, 'empty'));
    writeFileSync(join(src, 'runs', '1-1', 'tip', 'a.js'), 'ok');
    writeFileSync(join(src, '.hidden'), 'dot');
    symlinkSync('/proc/self/environ', join(src, 'env-link'));
    symlinkSync(outside, join(src, 'runs', 'out-link'));
    symlinkSync(d, join(src, 'dir-link'));
    symlinkSync('nowhere', join(src, 'dangling'));
    linkSync(outside, join(src, 'runs', 'hard'));
    const fifo = spawnSync('mkfifo', [join(src, 'fifo')]);
    const dst = join(d, 'clean');
    const r = bash(`source "${CLEAN}"; bench_clean_tree "${src}" "${dst}"`);
    expect(r.status, r.err).toBe(0);
    for (const f of walk(dst)) {
      const st = lstatSync(f);
      expect(st.isSymbolicLink(), f).toBe(false);
      expect(st.isFile() || st.isDirectory(), f).toBe(true);
    }
    expect(readFileSync(join(dst, 'runs', '1-1', 'tip', 'a.js'), 'utf8')).toBe('ok');
    expect(readFileSync(join(dst, '.hidden'), 'utf8')).toBe('dot');
    expect(existsSync(join(dst, 'empty'))).toBe(true);
    for (const n of ['env-link', 'dir-link', 'dangling']) expect(existsSync(join(dst, n)), n).toBe(false);
    expect(lstatSync(join(dst, 'runs', 'out-link'), { throwIfNoEntry: false })).toBeUndefined();
    const h = lstatSync(join(dst, 'runs', 'hard'));
    expect(h.nlink).toBe(1);
    expect(h.ino).not.toBe(lstatSync(outside).ino);
    expect(r.out).toMatch(fifo.status === 0 ? /dropped 5\b/ : /dropped 4\b/);
  });

  it('bench_key_scan finds a key in a dotfile and in a binary, and passes a clean tree', () => {
    const d = mkdtempSync(join(tmpdir(), 'bench-scan-'));
    writeFileSync(join(d, 'a.txt'), 'fine');
    expect(bash(`source "${CLEAN}"; bench_key_scan "${d}"`).status).toBe(0);
    writeFileSync(join(d, '.env'), 'x=sk-ant-abcdefghij1234567890');
    expect(bash(`source "${CLEAN}"; bench_key_scan "${d}"`).status).toBe(1);
    const e = mkdtempSync(join(tmpdir(), 'bench-scan-'));
    writeFileSync(join(e, 'b.bin'), Buffer.concat([Buffer.from([0, 1, 2, 0]), Buffer.from('ghp_abcdefghijklmnopqrstuvwxyz0123')]));
    expect(bash(`source "${CLEAN}"; bench_key_scan "${e}"`).status).toBe(1);
  });

  it('bench_summary_text neutralises code fences and html, strips control characters, caps the size, and is one fenced block', () => {
    const d = mkdtempSync(join(tmpdir(), 'bench-sum-'));
    const f = join(d, 'summary.txt');
    writeFileSync(f, '```\n# injected\n```\n<img src=x onerror=alert(1)> & <script>\n::error::forged\n\u001b[31mred\n' + 'x'.repeat(50_000));
    const r = bash(`source "${CLEAN}"; bench_summary_text "${f}"`);
    expect(r.status, r.err).toBe(0);
    const body = r.out.split('\n').slice(1, -2).join('\n');
    expect(body).not.toContain('`');
    expect(body).not.toMatch(/[<>]/);
    expect(body).not.toContain('\u001b');
    expect(r.out.match(/^```/gm)).toHaveLength(2);
    expect(r.out.length).toBeLessThan(21_000);
    expect(r.out).toMatch(/truncated/);
    expect(r.out).toContain('&lt;script&gt;');
  });

  it('bench_kill repeats pkill by -u and -U, verifies with pgrep -u and -U, and checks crontab and atq', () => {
    const text = readFileSync(NET, 'utf8');
    const fn = /bench_kill\(\) \{[\s\S]*?\n\}/.exec(text)?.[0] ?? '';
    expect(fn).toMatch(/for \w+ in 1 2 3/);
    expect(fn).toMatch(/pkill -KILL -u/);
    expect(fn).toMatch(/pkill -KILL -U/);
    expect(fn).toMatch(/pgrep -u/);
    expect(fn).toMatch(/pgrep -U/);
    expect(fn).toMatch(/crontab -l -u/);
    expect(fn).toMatch(/atq/);
    expect(fn).toMatch(/survived/);
    // Behaviour with fakes: survivors fail it; a clean account passes it; a crontab fails it.
    const d = mkdtempSync(join(tmpdir(), 'bench-kill-'));
    const fake = (name: string, body: string): void => { writeFileSync(join(d, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 }); };
    fake('sudo', 'if [ "$1" = -n ]; then shift; fi; exec "$@"');
    fake('pkill', 'exit 0');
    fake('atq', 'exit 0');
    const run = (pgrep: string, crontab: string): number | null => {
      fake('pgrep', pgrep);
      fake('crontab', crontab);
      return bash(`source "${NET}"; bench_kill bench-x`, { PATH: `${d}:${process.env['PATH']}`, BENCH_KILL_SLEEP: '0' }).status;
    };
    expect(run('exit 1', 'exit 0')).toBe(0);
    expect(run('exit 0', 'exit 0')).not.toBe(0);
    expect(run('exit 1', 'echo "* * * * * x"')).not.toBe(0);
  });

  it('the stop step of each job uses bench_kill; the run job scans and uploads a sanitised copy, never bench-out itself', () => {
    const { wf } = load();
    const stop = wf.jobs['run']!.steps.find((s) => /^Stop the agent's processes/.test(s.name ?? ''))!;
    expect(stop.run).toContain('bench_kill bench-agent');
    expect(stop.run).toContain('bench_clean_tree');
    expect(stop.run).toContain('bench_key_scan');
    expect(stop.run).not.toMatch(/\bgrep -r/);
    const up = wf.jobs['run']!.steps.find((s) => s.uses?.startsWith('actions/upload-artifact@'))!;
    expect(String(up.with?.['path'])).toContain('bench-out-clean');
    expect(String(up.with?.['path'])).not.toMatch(/bench-out$/);
    const sum = wf.jobs['grade']!.steps.find((s) => /^Summary/.test(s.name ?? ''))!;
    expect(sum.run).toContain('bench_kill bench-grade');
    expect(sum.run).toContain('bench_summary_text');
    expect(sum.run).not.toMatch(/\bcat "\$RUNNER_TEMP\/bench-results\/summary\.txt"/);
  });

  it('the run job removes .git and closes the workspace before any account runs, after checking no hidden or reference blob is in it', () => {
    const { wf } = load();
    const steps = wf.jobs['run']!.steps;
    const hold = steps.findIndex((s) => /^Hold-out/.test(s.name ?? ''));
    const account = steps.findIndex((s) => /^Account bench-agent/.test(s.name ?? ''));
    expect(hold).toBeGreaterThan(-1);
    expect(hold).toBeLessThan(account);
    const r = steps[hold]!.run!;
    expect(r).toMatch(/GIT_NO_LAZY_FETCH=1/);
    expect(r).toMatch(/git ls-tree -r HEAD/);
    expect(r).toMatch(/git cat-file -e/);
    expect(r).toMatch(/\^\(hidden\|reference\)\//);
    expect(r.indexOf('cat-file')).toBeLessThan(r.indexOf('rm -rf'));
    expect(r).toMatch(/chmod 700 "\$GITHUB_WORKSPACE"/);
    expect(r).toMatch(/rm -rf "\$GITHUB_WORKSPACE\/\.git"/);
    const check = steps.find((s) => /^Check, before any trial/.test(s.name ?? ''))!.run!;
    expect(check).toMatch(/GITHUB_WORKSPACE/);
    expect(check).toMatch(/\.git/);
    expect(check).toMatch(/cannot read the workspace|can read the workspace/);
  });

  it('the grade job runs the grader as the runner\'s user and only the tip\'s commands as bench-grade', () => {
    const { wf } = load();
    const steps = wf.jobs['grade']!.steps;
    const acct = steps.find((s) => /^Account bench-grade/.test(s.name ?? ''))!.run!;
    expect(acct).not.toMatch(/chown[^\n]*(bench-results|grade-factory)/);
    const g = steps.find((s) => /^Grade the tips/.test(s.name ?? ''))!.run!;
    expect(g).not.toMatch(/sudo/);
    expect(g).toMatch(/BENCH_GRADE_AS=bench-grade/);
    expect(g).toMatch(/BENCH_AS_SCRIPT=/);
    expect(g).toMatch(/BENCH_NET_LIST=/);
    expect(g).toMatch(/npm run bench:grade/);
  });

  it('the fetch of the factory pins GitHub\'s ssh host key (the blob of the key line hashes to the published fingerprint) and never trusts on first use', () => {
    const { wf, text } = load();
    expect(text).not.toMatch(/StrictHostKeyChecking=(no|accept-new)\b/);
    for (const j of Object.values(wf.jobs)) {
      const f = j.steps.find((s) => s.env?.['FACTORY_READ_KEY'])!;
      expect(f.run).toMatch(/StrictHostKeyChecking=yes/);
      expect(f.run).toMatch(/UserKnownHostsFile=/);
    }
    const line = /github\.com (ssh-ed25519 \S+)/.exec(text)![1]!;
    const blob = Buffer.from(line.split(' ')[1]!, 'base64');
    expect(`SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`).toBe('SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU');
  });

  it('actions are tag-pinned only (no SHA pin could be verified offline): the README says so', () => {
    const readme = readFileSync(join(GH, '..', '..', 'README.md'), 'utf8');
    expect(readme).toMatch(/tag-pinned, not SHA-pinned/);
    for (const topic of ['model key is readable', 'encoded key', 'owner-only', 'registry is closed while the checks run', 'run.json` is agent-written']) expect(readme, topic).toContain(topic);
  });
});
