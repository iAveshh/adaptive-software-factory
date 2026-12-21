import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { factoryConfigSchema } from '../src/config/schema.js';
import type { ChecksClient } from '../src/github/client.js';
import type { CheckReport, RequiredCheck } from '../src/checks/state.js';
import { readCi } from '../src/checks/read.js';
import { ciFacts } from '../src/gates/facts.js';
import { ciResultsCmd, ciWaitCmd } from '../src/cli/ci.js';
import { CI_RESULTS_HEADER } from '../src/checks/results.js';

const FIXTURE = resolve('test/fixtures/factory.valid.yaml');
const raw = parse(readFileSync(FIXTURE, 'utf8')) as Record<string, unknown>;
const cfgOf = (ci: unknown) => factoryConfigSchema.parse({ ...raw, ci });
const S1 = '1'.repeat(40);
const S2 = '2'.repeat(40);
const rep = (name: string, result: CheckReport['result'], extra: Partial<CheckReport> = {}): CheckReport => ({ name, result, conclusion: result === 'pass' ? 'success' : result === 'fail' ? 'failure' : 'in_progress', at: '2026-12-20T10:00:00Z', source: 'check-run', ...extra });

/** A fake client: `script[sha]` is a list of answers, one per read (the last repeats); an Error rejects. */
function fakeGh(script: Record<string, (CheckReport[] | Error)[]>, required: RequiredCheck[] | null = ['build'], annotations: Record<number, { path: string; line: number; level: string; message: string }[]> = {}) {
  const calls = { reports: [] as string[], required: 0, annotations: [] as number[] };
  const n: Record<string, number> = {};
  const gh: ChecksClient = {
    async checkReports(sha) {
      calls.reports.push(sha);
      const list = script[sha] ?? [[]];
      const i = Math.min(n[sha] ?? 0, list.length - 1);
      n[sha] = (n[sha] ?? 0) + 1;
      const a = list[i]!;
      if (a instanceof Error) throw a;
      return a;
    },
    async annotations(id) { calls.annotations.push(id); return annotations[id] ?? []; },
    async requiredChecks() { calls.required++; return required; },
  };
  return { gh, calls };
}
function clock() {
  let t = 0;
  const slept: number[] = [];
  return { now: () => t, sleep: async (ms: number) => { slept.push(ms); t += ms; }, slept };
}
function capture() {
  const w = process.stdout.write.bind(process.stdout);
  let out = '';
  process.stdout.write = ((s: string | Uint8Array) => { out += String(s); return true; }) as typeof process.stdout.write;
  return { text: () => out, restore: () => { process.stdout.write = w; } };
}

describe('readCi', () => {
  it('reads required from the config when set, from GitHub otherwise', async () => {
    const a = fakeGh({ [S1]: [[rep('build', 'pass')]] });
    expect((await readCi(a.gh, cfgOf({ enabled: true, requiredChecks: ['build'] }), [S1])).state).toBe('green');
    expect(a.calls.required).toBe(0);
    const b = fakeGh({ [S1]: [[rep('build', 'pass')]] });
    expect((await readCi(b.gh, cfgOf({ enabled: true }), [S1])).state).toBe('green');
    expect(b.calls.required).toBe(1);
  });
  it('a throwing read is unknown, never green', async () => {
    const a = fakeGh({ [S1]: [new Error('HTTP 403 rate limit')] });
    expect((await readCi(a.gh, cfgOf({ enabled: true }), [S1])).state).toBe('unknown');
  });
  it('no commits or no required list is unknown', async () => {
    expect((await readCi(fakeGh({}).gh, cfgOf({ enabled: true }), [])).state).toBe('unknown');
    expect((await readCi(fakeGh({}, null).gh, cfgOf({ enabled: true }), [S1])).state).toBe('unknown');
  });
});

describe('readCi: a required name that is a job of the factory\'s own workflow', () => {
  it.each(['gate', 'run', 'deploy'])('%s from the branch rules is unknown, never green, even when a check run of that name passed', async (name) => {
    const a = fakeGh({ [S1]: [[rep(name, 'pass'), rep('build', 'pass')]] }, ['build', name]);
    expect((await readCi(a.gh, cfgOf({ enabled: true }), [S1])).state).toBe('unknown');
  });
  it('the same from ci.requiredChecks (object form too)', async () => {
    const a = fakeGh({ [S1]: [[rep('gate', 'pass')]] });
    expect((await readCi(a.gh, cfgOf({ enabled: true, requiredChecks: [{ name: 'gate' }] }), [S1])).state).toBe('unknown');
  });
});

describe('ciFacts', () => {
  const on = cfgOf({ enabled: true });
  it('no ci key at all with ci off', async () => {
    expect(await ciFacts(cfgOf({ enabled: false }), { gh: fakeGh({}).gh, commits: [S1], rounds: 0, waited: false })).toBeUndefined();
  });
  it('unknown without the input, or without a commit', async () => {
    expect(await ciFacts(on, undefined)).toEqual({ enabled: true, state: 'unknown', fixRounds: 0, waited: false });
    expect((await ciFacts(on, { gh: fakeGh({}).gh, commits: [], rounds: 1, waited: true }))?.state).toBe('unknown');
  });
  it('green and failed from a fake client; rounds and waited are carried', async () => {
    const g = await ciFacts(on, { gh: fakeGh({ [S1]: [[rep('build', 'pass')]] }).gh, commits: [S1], rounds: 1, waited: true });
    expect(g).toEqual({ enabled: true, state: 'green', fixRounds: 1, waited: true });
    const f = await ciFacts(on, { gh: fakeGh({ [S1]: [[rep('build', 'fail')]] }).gh, commits: [S1], rounds: 0, waited: false });
    expect(f?.state).toBe('failed');
  });
  it('a throwing client is unknown', async () => {
    expect((await ciFacts(on, { gh: fakeGh({ [S1]: [new Error('x')] }).gh, commits: [S1], rounds: 0, waited: false }))?.state).toBe('unknown');
  });
});

describe('ci wait', () => {
  const base = (extra: string[] = []) => ['--repo', 'o/r', '--commits', S1, '--max-seconds', '600', '--grace-seconds', '0', '--config', 'cfg.yaml', ...extra];
  let dir: string;
  let cwd: string;
  beforeEach(() => {
    cwd = process.cwd();
    dir = mkdtempSync(join(tmpdir(), 'ci-wait-'));
    writeFileSync(join(dir, 'cfg.yaml'), stringify({ ...raw, ci: { enabled: true, requiredChecks: ['build'] } }));
    process.chdir(dir);
  });
  afterEach(() => { process.chdir(cwd); rmSync(dir, { recursive: true, force: true }); });
  async function wait(argv: string[], gh: ChecksClient, c = clock()) {
    const cap = capture();
    try { const code = await ciWaitCmd(argv, { gh, sleep: c.sleep, now: c.now }); return { code, out: cap.text().trim(), c }; } finally { cap.restore(); }
  }
  it('pending then pass prints green after two reads and one sleep of 45 seconds', async () => {
    const { gh, calls } = fakeGh({ [S1]: [[rep('build', 'pending')], [rep('build', 'pass')]] });
    const r = await wait(base(), gh);
    expect(r).toMatchObject({ code: 0, out: 'green' });
    expect(calls.reports).toHaveLength(2);
    expect(r.c.slept).toEqual([45_000]);
  });
  it('pending for ever ends at max-seconds with pending', async () => {
    const { gh } = fakeGh({ [S1]: [[rep('build', 'pending')]] });
    const r = await wait(base(['--max-seconds', '200']), gh);
    expect(r.out).toBe('pending');
    expect(r.c.now()).toBeGreaterThanOrEqual(200_000 - 45_000);
    expect(r.c.now()).toBeLessThanOrEqual(200_000 + 45_000);
  });
  it('missing with grace 0 returns at once, without sleeping', async () => {
    const { gh } = fakeGh({ [S1]: [[]] });
    const r = await wait(base(), gh);
    expect(r.out).toBe('missing');
    expect(r.c.slept).toEqual([]);
  });
  it('missing with grace 90 polls until 90 fake seconds', async () => {
    const { gh } = fakeGh({ [S1]: [[]] });
    const r = await wait(base(['--grace-seconds', '90']), gh);
    expect(r.out).toBe('missing');
    expect(r.c.slept).toEqual([45_000, 45_000]);
  });
  it('failed returns at once', async () => {
    const { gh, calls } = fakeGh({ [S1]: [[rep('build', 'fail')]] });
    const r = await wait(base(), gh);
    expect(r.out).toBe('failed');
    expect(calls.reports).toHaveLength(1);
  });
  it('rate limit: required list once per wait; only commits with pending or missing reports are re-read', async () => {
    const cfgPath = join(dir, 'cfg.yaml');
    writeFileSync(cfgPath, stringify({ ...raw, ci: { enabled: true } }));
    const { gh, calls } = fakeGh({
      [S1]: [[rep('build', 'pending')], [rep('build', 'pending')], [rep('build', 'pass')]],
      [S2]: [[rep('build', 'pass')]],
    });
    const r = await wait(['--repo', 'o/r', '--commits', `${S1},${S2}`, '--max-seconds', '600', '--grace-seconds', '0', '--config', 'cfg.yaml'], gh);
    expect(r.out).toBe('green');
    expect(calls.required).toBe(1);
    expect(calls.reports.filter((s) => s === S1)).toHaveLength(3);
    expect(calls.reports.filter((s) => s === S2)).toHaveLength(1);
  });
  it('a read error prints unknown and exits 0', async () => {
    const { gh } = fakeGh({ [S1]: [new Error('HTTP 429')] });
    expect(await wait(base(), gh)).toMatchObject({ code: 0, out: 'unknown' });
  });
  it('bad arguments are usage errors', async () => {
    const { gh } = fakeGh({});
    await expect(wait(base().map((a) => (a === S1 ? 'xyz' : a)), gh)).rejects.toThrow(/--commits/);
    await expect(wait(['--repo', 'o/r', '--commits', S1, '--config', 'cfg.yaml'], gh)).rejects.toThrow(/--max-seconds/);
  });
});

describe('ci results', () => {
  let dir: string;
  let cwd: string;
  beforeEach(() => {
    cwd = process.cwd();
    dir = mkdtempSync(join(tmpdir(), 'ci-res-'));
    writeFileSync(join(dir, 'cfg.yaml'), stringify({ ...raw, ci: { enabled: true, requiredChecks: ['build', 'ci/status'] } }));
    mkdirSync(join(dir, 'out'));
    process.chdir(dir);
  });
  afterEach(() => { process.chdir(cwd); rmSync(dir, { recursive: true, force: true }); });
  async function results(gh: ChecksClient) {
    const cap = capture();
    try { const code = await ciResultsCmd(['--repo', 'o/r', '--commits', S1, '--out', 'out', '--config', 'cfg.yaml'], { gh }); return { code, out: cap.text().trim() }; } finally { cap.restore(); }
  }
  it('writes the file with the header, the failed check and its annotations', async () => {
    const { gh, calls } = fakeGh({ [S1]: [[rep('build', 'fail', { checkRunId: 11 }), rep('ci/status', 'pass', { source: 'status' })]] }, null, { 11: [{ path: 'src/a.ts', line: 4, level: 'failure', message: 'expected 1' }] });
    const r = await results(gh);
    expect(r.out).toBe('failed');
    const text = readFileSync(join(dir, 'out', 'ci-results.md'), 'utf8');
    expect(text.startsWith(CI_RESULTS_HEADER)).toBe(true);
    expect(text).toContain('src/a.ts:4');
    expect(calls.annotations).toEqual([11]);
  });
  it('a failed commit status (no check run id) is listed without annotations', async () => {
    const { gh, calls } = fakeGh({ [S1]: [[rep('build', 'pass'), rep('ci/status', 'fail', { source: 'status' })]] });
    await results(gh);
    expect(readFileSync(join(dir, 'out', 'ci-results.md'), 'utf8')).toContain('- ci/status: failure');
    expect(calls.annotations).toEqual([]);
  });
  it('nothing failed: header and the summary line only', async () => {
    const { gh } = fakeGh({ [S1]: [[rep('build', 'pass'), rep('ci/status', 'pass')]] });
    expect((await results(gh)).out).toBe('green');
    const text = readFileSync(join(dir, 'out', 'ci-results.md'), 'utf8');
    expect(text).toContain('2 other required checks passed');
    expect(text).not.toContain('- build');
  });
});

describe('facts --ci-* flags (CLI)', () => {
  const CLI = resolve('src/cli.ts');
  let dir: string;
  const run = (args: string[]) => {
    const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), CLI, ...args], { cwd: dir, encoding: 'utf8' });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ci-facts-'));
    copyFileSync(FIXTURE, join(dir, 'factory.yaml'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const enable = () => writeFileSync(join(dir, 'factory.yaml'), stringify({ ...raw, ci: { enabled: true } }));
  const init = () => expect(run(['evidence', 'init', '--change', 'c1', '--tier', 'low']).code).toBe(0);
  it('no ci key with ci off; unknown with ci on and no flags', () => {
    init();
    expect(JSON.parse(run(['facts', '--change', 'c1']).out)).not.toHaveProperty('ci');
    enable();
    expect(JSON.parse(run(['facts', '--change', 'c1']).out).ci).toEqual({ enabled: true, state: 'unknown', fixRounds: 0, waited: false });
  });
  it('a bad sha, a bad round count or a bad waited value is a usage error', () => {
    init();
    for (const bad of [['--ci-commits', 'xyz'], ['--ci-rounds', '100'], ['--ci-rounds', '1.5'], ['--ci-waited', 'maybe'], ['--ci-commits', Array(51).fill(S1).join(',')]]) {
      const r = run(['facts', '--change', 'c1', '--pr', '5', '--repo', 'o/r', ...bad]);
      expect(r.code, bad.join(' ')).toBe(2);
    }
    expect(existsSync(join(dir, 'factory-evidence'))).toBe(true);
  });
});
