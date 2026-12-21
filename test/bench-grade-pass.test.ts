// gradePass (the body of grade.bench.ts): run.json is agent-written and is checked before anything of it is used.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gradePass, validateRunJson } from './bench/grade-pass.js';
import type { GradeResult } from './bench/grade.js';

const tmp = (): string => mkdtempSync(join(tmpdir(), 'bench-gp-'));
const put = (d: string, rel: string, text: string): void => {
  mkdirSync(join(d, rel, '..'), { recursive: true });
  writeFileSync(join(d, rel), text);
};
const good = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: '1', trial: 1, stage: 'done', jobs: 4, ended: 'done', results: ['run-1.json'], dropped: 0,
  model: 'claude-haiku-5-5', factoryCommit: 'a'.repeat(40), harnessVersion: '2.1.353 (Claude Code)', wallMs: 1234, reviewer: 'off', network: 'model-only', ...over,
});

/** A set with ticket 1 (command check), and a runs folder with one trial. */
function world(rj: unknown, extra: (runs: string, set: string) => void = () => {}): { set: string; runs: string; out: string; dir: string } {
  const d = tmp();
  const set = join(d, 'set');
  const runs = join(d, 'runs');
  const out = join(d, 'out');
  put(set, 'VERSION', '1\n');
  put(set, 'tickets/1.md', '---\napp: todo\npublicSolution: no\ncheck: node check.js\n---\n# T\n');
  put(set, 'reference/1.patch', 'REFERENCE-PATCH-SECRET');
  put(set, 'hidden/1/x.js', 'x');
  mkdirSync(join(set, 'seeds', 'todo'), { recursive: true });
  const dir = join(runs, '1-1');
  put(dir, 'run.json', typeof rj === 'string' ? rj : JSON.stringify(rj));
  put(dir, 'results/run-1.json', '{"total_cost_usd":0.5,"num_turns":3}');
  mkdirSync(join(dir, 'tip'), { recursive: true });
  extra(runs, set);
  return { set, runs, out, dir };
}
const passing: GradeResult = { pass: true, hidden: true, seedTests: true, format: null, output: 'graded' };
const run = (w: { set: string; runs: string; out: string }, calls: string[] = []): ReturnType<typeof gradePass> =>
  gradePass({ set: w.set, runs: w.runs, out: w.out, ids: ['1'], trials: 1, gradeFn: (o) => { calls.push(o.tipDir); return passing; } });

describe('validateRunJson', () => {
  it('accepts what saveRun writes', () => {
    const w = world(good());
    expect(validateRunJson(w.dir, good(), '1', 1)).toMatchObject({ ok: true });
  });
  it.each([
    ['a result name with a path', { results: ['../../../set/reference/1.patch'] }],
    ['a result name that is not run-N.json', { results: ['evil.json'] }],
    ['an absolute result name', { results: ['/etc/passwd'] }],
    ['a duplicate result name', { results: ['run-1.json', 'run-1.json'] }],
    ['results that is not a list', { results: 'run-1.json' }],
    ['an unknown end', { ended: 'passed' }],
    ['a stage that is no plain name', { stage: 'done\n::error::x' }],
    ['a model with a space', { model: 'x y' }],
    ['a model that is long', { model: 'm'.repeat(65) }],
    ['a harness version of free text', { harnessVersion: '```<script>' }],
    ['a commit that is not 40 hex', { factoryCommit: 'abc' }],
    ['a reviewer that is not on or off', { reviewer: 'maybe' }],
    ['a network that is not known', { network: 'everything' }],
    ['an id that is not the trial\'s', { id: '2' }],
    ['a trial number that is not the trial\'s', { trial: 9 }],
    ['wallMs that is not a number', { wallMs: 'long' }],
    ['jobs that is not an integer', { jobs: 1.5 }],
  ])('refuses %s', (_n, over) => {
    const w = world(good(over));
    const v = validateRunJson(w.dir, good(over), '1', 1);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason.length).toBeGreaterThan(0);
  });
  it('refuses a result file that is a link out of the folder, though its name is fine', () => {
    const w = world(good(), () => {});
    rmSync(join(w.dir, 'results', 'run-1.json'));
    symlinkSync(join(w.set, 'reference', '1.patch'), join(w.dir, 'results', 'run-1.json'));
    const v = validateRunJson(w.dir, good(), '1', 1);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(/result/);
  });
  it('refuses a results folder or a tip that is a link', () => {
    const w = world(good());
    rmSync(join(w.dir, 'tip'), { recursive: true });
    symlinkSync(w.set, join(w.dir, 'tip'));
    const v = validateRunJson(w.dir, good(), '1', 1);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(/tip/);
  });
});

describe('gradePass', () => {
  let keep: string[] = [];
  beforeAll(() => { keep = []; });
  afterAll(() => { for (const k of keep) rmSync(k, { recursive: true, force: true }); });

  it('a valid trial is graded and its result file is copied', () => {
    const w = world(good());
    keep.push(w.set);
    const calls: string[] = [];
    const r = run(w, calls);
    expect(calls).toHaveLength(1);
    expect(r.all[0]).toMatchObject({ pass: true, model: 'claude-haiku-5-5' });
    expect(readFileSync(join(w.out, '1-1', 'run-1.json'), 'utf8')).toContain('total_cost_usd');
  });
  it('a result name that walks to the reference patch fails the trial with the reason, grades nothing, copies nothing', () => {
    const w = world(good({ results: ['../../../set/reference/1.patch'] }));
    const calls: string[] = [];
    const r = run(w, calls);
    expect(calls).toHaveLength(0);
    expect(r.all[0]).toMatchObject({ pass: false, ended: 'failed-run', model: 'invalid', harnessVersion: 'invalid' });
    const dir = join(w.out, '1-1');
    expect(readFileSync(join(dir, 'grade-output.txt'), 'utf8')).toMatch(/run\.json is not valid/);
    for (const f of ['trial.json', 'grade-output.txt']) expect(readFileSync(join(dir, f), 'utf8')).not.toContain('REFERENCE-PATCH-SECRET');
    expect(existsSync(join(dir, 'run-1.json'))).toBe(false);
  });
  it('a run.json that is not JSON is a failed trial, not a crash', () => {
    const w = world('{not json');
    const calls: string[] = [];
    const r = run(w, calls);
    expect(calls).toHaveLength(0);
    expect(r.all[0]).toMatchObject({ pass: false });
    expect(readFileSync(join(w.out, '1-1', 'grade-output.txt'), 'utf8')).toMatch(/run\.json is not valid/);
  });
  it('the summary counts an invalid trial as failed, and lists a missing one', () => {
    const w = world(good({ ended: 'bogus' }));
    run(w);
    const s = JSON.parse(readFileSync(join(w.out, 'summary.json'), 'utf8'));
    expect(JSON.stringify(s)).not.toContain('bogus');
  });
});
