// Row T5 (the part that needs no runner): the shape of factory-bench's .github/workflows/bench.yml. The file lives in the
// factory-bench checkout, never in this repository; the tests are skipped where it is not there. What only a real runner can
// show (the accounts, the rules, the proxy, the model host) is NOT covered here: see acceptance/test-ticket-set.md, T5.
import { existsSync, readFileSync } from 'node:fs';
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
