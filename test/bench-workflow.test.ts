// Row T5 (the part that needs no runner): the shape of factory-bench's .github/workflows/bench.yml. The file lives in the
// factory-bench checkout, never in this repository; the tests are skipped where it is not there. What only a real runner can
// show (the accounts, the rules, the proxy, the model host) is NOT covered here: see acceptance/test-ticket-set.md, T5.
import { spawnSync } from 'node:child_process';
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

  it('both jobs install pnpm (a runner image has none; the trial-app seeds need it) before any account or firewall rule', () => {
    const { wf } = load();
    for (const [n, j] of Object.entries(wf.jobs)) {
      const at = j.steps.findIndex((s) => /npm install -g "?pnpm@10\.\d+\.\d+/.test(s.run ?? ''));
      expect(at, n).toBeGreaterThanOrEqual(0);
      expect(at, n).toBeLessThan(j.steps.findIndex((s) => /^Account bench-/.test(s.name ?? '')));
    }
  });

  it('is started by hand with the inputs and a stub input that defaults to true', () => {
    const { wf } = load();
    expect(Object.keys(wf.on)).toEqual(['workflow_dispatch']);
    const inputs = wf.on.workflow_dispatch.inputs;
    for (const n of ['factory_commit', 'model', 'tickets', 'trials', 'ceiling', 'stub', 'credential']) expect(inputs[n], n).toBeDefined();
    expect(inputs['stub']!.default).toBe(true);
  });

  it('job run checks out neither hidden/ nor reference/, and only the requested tickets\' seeds; job grade does check them out', () => {
    const { wf } = load();
    const run = checkouts(wf.jobs['run']!);
    expect(run).toHaveLength(2);
    const list = (s: Step): string[] => String(s.with?.['sparse-checkout'] ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
    // First: what picks the seeds, no seed. Second: the list the pick step printed, nothing else.
    expect(list(run[0]!)).toEqual(['/tickets/', '/exposed.json', '/.github/']);
    expect(run[0]!.with?.['path']).toBe('pick');
    expect(list(run[1]!)).toEqual(['${{ steps.pick.outputs.sparse }}']);
    for (const c of run) expect(c.with?.['sparse-checkout-cone-mode']).toBe(false);
    const steps = wf.jobs['run']!.steps;
    const pick = steps.find((s) => s.name === 'Pick the requested tickets and seeds')!;
    expect(pick.run).toContain('bench-pick.sh');
    expect(pick.run).toMatch(/rm -rf "\$GITHUB_WORKSPACE\/pick"/);
    expect(steps.indexOf(run[0]!)).toBeLessThan(steps.indexOf(pick));
    expect(steps.indexOf(pick)).toBeLessThan(steps.indexOf(run[1]!));
    const grade = String(checkouts(wf.jobs['grade']!)[0]!.with?.['sparse-checkout'] ?? '');
    expect(grade).toMatch(/\/hidden\//);
    expect(grade).toMatch(/\/reference\//);
    // Job run never copies them; its only mention is the check that they are absent.
    for (const st of wf.jobs['run']!.steps) expect(st.run ?? '', st.name).not.toMatch(/\b(cp|mv|rsync|tar)\b[^\n]*(hidden|reference)/);
  });

  it('bench-pick.sh lists only the requested tickets and seeds, and refuses a dispatch whose seeds hold a requested solution', () => {
    const set = join(dirname(FILE), '..', '..');
    const pick = (ids: string) => bash(`bash "${join(GH, '..', 'bench-pick.sh')}" "${set}" "${ids}"`);
    const ok = pick('1,2,4');
    expect(ok.status, ok.out + ok.err).toBe(0);
    const lines = ok.out.trim().split('\n');
    expect(lines.filter((l) => l.startsWith('/seeds/')).sort()).toEqual(['/seeds/pastebin-4/', '/seeds/todo-api/']);
    expect(lines.filter((l) => l.startsWith('/tickets/')).sort()).toEqual(['/tickets/1.md', '/tickets/2.md', '/tickets/4.md']);
    expect(lines.join('\n')).not.toMatch(/hidden|reference/);
    for (const ids of ['4,5', '10,4', '5,10', '1,4,10']) {
      const r = pick(ids);
      expect(r.status, ids).not.toBe(0);
      expect(r.out + r.err, ids).toMatch(/::error::.*separate dispatch/);
    }
    expect(pick('99').status).not.toBe(0);
    expect(pick('../x').status).not.toBe(0);
  });

  it('every checkout has persist-credentials: false', () => {
    const { wf } = load();
    const all = Object.values(wf.jobs).flatMap(checkouts);
    expect(all).toHaveLength(3);
    for (const c of all) expect(c.with?.['persist-credentials']).toBe(false);
  });

  it('job grade holds no model key, in any form', () => {
    const { wf } = load();
    const text = JSON.stringify(wf.jobs['grade']);
    expect(text).not.toContain('BENCH_ANTHROPIC_API_KEY');
    expect(text).not.toMatch(/BENCH_CLAUDE_CODE_OAUTH_TOKEN\b(?![ ;])/);
    expect(text).not.toMatch(/secrets\./);
  });

  it('secrets appear only where they are needed: no read key (the factory is public, fetched over https), each model credential in exactly one paid step', () => {
    const { wf, text } = load();
    const uses = Object.entries(wf.jobs).flatMap(([jn, j]) => j.steps.flatMap((s) => Object.entries(s.env ?? {}).filter(([, v]) => /secrets\./.test(String(v))).map(([k, v]) => ({ jn, step: s, k, v: String(v) }))));
    expect(uses.map((u) => `${u.jn}:${u.k}`).sort()).toEqual(['run:BENCH_ANTHROPIC_API_KEY', 'run:BENCH_CLAUDE_CODE_OAUTH_TOKEN']);
    // No expression with secrets outside an env mapping of a step (not in a run script, not in `with`, not in a job env).
    expect((text.match(/\$\{\{\s*secrets\./g) ?? []).length).toBe(2);
    const key = uses.find((u) => u.k === 'BENCH_ANTHROPIC_API_KEY')!;
    const lic = uses.find((u) => u.k === 'BENCH_CLAUDE_CODE_OAUTH_TOKEN')!;
    expect(key.step).not.toBe(lic.step);
    expect(key.step.if).toMatch(/!inputs\.stub/);
    expect(key.step.if).toMatch(/inputs\.credential == 'api-key'/);
    expect(lic.step.if).toMatch(/!inputs\.stub/);
    expect(lic.step.if).toMatch(/inputs\.credential == 'licence'/);
    // Each paid step names only its own secret anywhere (env, script), and hands it on by name only.
    const body = (s: Step): string => `${s.run ?? ''}${JSON.stringify(s.env ?? {})}`;
    expect(body(key.step)).not.toMatch(/OAUTH_TOKEN/);
    expect(body(lic.step)).not.toMatch(/ANTHROPIC_API_KEY/);
    expect(key.step.run).toMatch(/--preserve-env=BENCH_ANTHROPIC_API_KEY\b(?!,)/);
    expect(lic.step.run).toMatch(/--preserve-env=BENCH_CLAUDE_CODE_OAUTH_TOKEN\b(?!,)/);
    for (const s of [key.step, lic.step]) {
      expect(s.run).toMatch(/GITHUB_ACTIONS=true/);
      expect(s.run).toMatch(/BENCH_PAID=1/);
    }
    // An empty chosen secret fails with a clear error.
    expect(key.step.run).toMatch(/::error::[^\n]*BENCH_ANTHROPIC_API_KEY/);
    expect(lic.step.run).toMatch(/\[ -n "\$\{BENCH_CLAUDE_CODE_OAUTH_TOKEN:-\}" \]/);
    expect(lic.step.run).toMatch(/::error::[^\n]*BENCH_CLAUDE_CODE_OAUTH_TOKEN/);
    // The stub path (and every other step) sees neither secret nor any paid-only variable.
    for (const s of wf.jobs['run']!.steps) {
      if (s === key.step || s === lic.step) continue;
      expect(body(s), s.name).not.toMatch(/--preserve-env|GITHUB_ACTIONS=true|BENCH_PAID=1/);
      if (s.name !== 'Check, before any trial') expect(body(s), s.name).not.toMatch(/OAUTH_TOKEN|ANTHROPIC_API_KEY/);
    }
    // By name only: the value is never expanded onto a command line.
    expect(text).not.toMatch(/BENCH_ANTHROPIC_API_KEY="\$/);
    expect(text).not.toMatch(/ANTHROPIC_API_KEY="\$\{?BENCH_ANTHROPIC_API_KEY/);
    expect(text).not.toMatch(/OAUTH_TOKEN="\$/);
    expect(text).not.toMatch(/echo[^\n]*(ANTHROPIC_API_KEY|OAUTH_TOKEN|FACTORY_READ_KEY)\b(?!.*is)/);
  });

  it('has a credential input (choice: api-key default, licence), checked with the other inputs', () => {
    const { wf } = load();
    const c = wf.on.workflow_dispatch.inputs['credential'] as { default?: unknown; type?: string; options?: string[]; required?: boolean };
    expect(c.type).toBe('choice');
    expect(c.options).toEqual(['api-key', 'licence']);
    expect(c.default).toBe('api-key');
    const chk = wf.jobs['run']!.steps.find((s) => s.name === 'Check the inputs')!;
    expect(chk.env?.['IN_CREDENTIAL']).toBe('${{ inputs.credential }}');
    expect(chk.run).toMatch(/IN_CREDENTIAL/);
  });

  it('the licence token is checked as a name that must not be in the agent environment before the trial, and the grade job holds none', () => {
    const { wf } = load();
    const step = wf.jobs['run']!.steps.find((s) => /^Check, before any trial/.test(s.name ?? ''))!;
    for (const n of ['CLAUDE_CODE_OAUTH_TOKEN', 'BENCH_CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'BENCH_ANTHROPIC_API_KEY']) expect(step.run, n).toContain(n);
    const gstep = wf.jobs['grade']!.steps.find((x) => /^Check, before the grade/.test(x.name ?? ''))!;
    for (const n of ['CLAUDE_CODE_OAUTH_TOKEN', 'BENCH_CLAUDE_CODE_OAUTH_TOKEN']) expect(gstep.run, n).toContain(n);
    for (const st of wf.jobs['grade']!.steps) expect(JSON.stringify(st.env ?? {}), st.name).not.toMatch(/OAUTH|secrets\./);
  });

  it('bench-as.sh hands the licence token on as CLAUDE_CODE_OAUTH_TOKEN, never with ANTHROPIC_API_KEY, and refuses both secrets together', () => {
    const run = (env: Record<string, string>): { status: number | null; out: string } => {
      const r = bash(`bash "${AS}" "" env`, env);
      return { status: r.status, out: r.out };
    };
    const names = (o: string): string[] => o.split('\n').map((l) => l.split('=')[0]!).filter(Boolean);
    const lic = run({ BENCH_CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-testtesttest', ANTHROPIC_API_KEY: 'x' });
    expect(lic.status).toBe(0);
    expect(lic.out).toMatch(/^CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-testtesttest$/m);
    expect(names(lic.out)).not.toContain('BENCH_CLAUDE_CODE_OAUTH_TOKEN');
    expect(names(lic.out)).not.toContain('ANTHROPIC_API_KEY');
    expect(names(lic.out)).not.toContain('BENCH_ANTHROPIC_API_KEY');
    const key = run({ BENCH_ANTHROPIC_API_KEY: 'sk-ant-api03-testtesttest', CLAUDE_CODE_OAUTH_TOKEN: 'x' });
    expect(key.status).toBe(0);
    expect(key.out).toMatch(/^ANTHROPIC_API_KEY=sk-ant-api03-testtesttest$/m);
    expect(names(key.out)).not.toContain('CLAUDE_CODE_OAUTH_TOKEN');
    expect(names(key.out)).not.toContain('BENCH_ANTHROPIC_API_KEY');
    const none = run({});
    expect(names(none.out)).not.toEqual(expect.arrayContaining(['CLAUDE_CODE_OAUTH_TOKEN']));
    const both = run({ BENCH_CLAUDE_CODE_OAUTH_TOKEN: 'a', BENCH_ANTHROPIC_API_KEY: 'b' });
    expect(both.status).not.toBe(0);
    expect(both.out).not.toMatch(/ANTHROPIC_API_KEY|OAUTH/);
  });

  it('bench_key_scan finds a licence token (sk-ant-oat01-) in a file', () => {
    const d = mkdtempSync(join(tmpdir(), 'bench-oat-'));
    writeFileSync(join(d, 'a.txt'), 'x sk-ant-oat01-AbCdEfGhIjKlMnOp y');
    expect(bash(`source "${CLEAN}"; bench_key_scan "${d}"`).status).toBe(1);
  });

  it('the factory is fetched over https with no key and no secret, once per job', () => {
    const { wf, text } = load();
    expect(text).not.toMatch(/FACTORY_READ_KEY="|printf '%s\\n' "\$FACTORY_READ_KEY"|git@github\.com/);
    for (const j of Object.values(wf.jobs)) {
      const fetchers = j.steps.filter((s) => s.name === 'Fetch the factory at the input commit');
      expect(fetchers).toHaveLength(1);
      expect(JSON.stringify(fetchers[0]!.env ?? {})).not.toMatch(/secrets\./);
      expect(fetchers[0]!.run).toMatch(/fetch -q --depth 1 https:\/\/github\.com\/iAveshh\/adaptive-software-factory\.git "\$IN_COMMIT"/);
      expect(fetchers[0]!.run).toMatch(/rev-parse HEAD\)" = "\$IN_COMMIT"/);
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

  it('actions are tag-pinned only (no SHA pin could be verified offline): the README says so', () => {
    const readme = readFileSync(join(GH, '..', '..', 'README.md'), 'utf8');
    expect(readme).toMatch(/tag-pinned, not SHA-pinned/);
    for (const topic of ['model key is readable', 'encoded key', 'owner-only', 'registry is closed while the checks run', 'run.json` is agent-written']) expect(readme, topic).toContain(topic);
  });
});
