// The body of the grade phase (grade.bench.ts is a thin wrapper): reads what the run job saved, grades it, writes the results.
// Test support, never bundled.
//
// `run.json` is written by the agent's job, so nothing in it is trusted: every field is checked against a fixed value or
// pattern before any of it is used as a path or recorded. An invalid one makes a failed trial with the reason; nothing of
// that trial is copied. The results are written here, by the process that runs this (the runner's user in CI); the
// account that runs the tip's commands (`as`) is never given the results folder.
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { grade, gradeStage, parseTicketMeta, safeName, type GradeAs, type GradeResult } from './grade.js';
import { printSummary, summaryJson, trialJson, writeTrialFolder, type TrialJson } from './record.js';
import type { TrialEnd, TrialRun } from './trial.js';

export const MAX_OUTPUT = 20_000;
const ENDS: readonly TrialEnd[] = ['done', 'wait', 'failed-run', 'guard-stop', 'max-jobs', 'ceiling'];

export interface RunJson {
  id: string; trial: number; stage: string; jobs: number; ended: TrialEnd; results: string[];
  model: string; factoryCommit: string; harnessVersion: string; wallMs: number; reviewer: 'on' | 'off'; network: 'model-only' | 'open';
}

const isDirNoLink = (p: string): boolean => {
  try { const s = lstatSync(p); return s.isDirectory() && !s.isSymbolicLink(); } catch { return false; }
};
const inside = (parent: string, child: string): boolean => child === parent || child.startsWith(parent + sep);

/** The fields of an agent-written run.json, checked against fixed values and patterns. Pure: reads only the trial folder. */
export function validateRunJson(dir: string, rj: unknown, id: string, trial: number): { ok: true; rj: RunJson; resultFiles: string[] } | { ok: false; reason: string } {
  const bad = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });
  if (typeof rj !== 'object' || rj === null || Array.isArray(rj)) return bad('run.json is not an object');
  const o = rj as Record<string, unknown>;
  const str = (k: string, re: RegExp): string | null => (typeof o[k] === 'string' && re.test(o[k] as string) ? (o[k] as string) : null);
  if (o['id'] !== id) return bad('id is not the id of this trial');
  if (o['trial'] !== trial) return bad('trial is not the number of this trial');
  const stage = str('stage', /^[a-z][a-z0-9-]{0,31}$/);
  if (stage === null) return bad('stage is not a plain stage name');
  if (!Number.isInteger(o['jobs']) || (o['jobs'] as number) < 0 || (o['jobs'] as number) > 1000) return bad('jobs is not a count');
  if (typeof o['ended'] !== 'string' || !ENDS.includes(o['ended'] as TrialEnd)) return bad('ended is not a known end');
  if (str('model', /^[A-Za-z0-9._-]{1,64}$/) === null) return bad('model is not a plain model name');
  if (str('factoryCommit', /^([0-9a-f]{40}|unknown)$/) === null) return bad('factoryCommit is not a full commit');
  if (str('harnessVersion', /^(stub|unknown|\d+\.\d+\.\d+( \(Claude Code\))?)$/) === null) return bad('harnessVersion is not a version');
  if (typeof o['wallMs'] !== 'number' || !Number.isFinite(o['wallMs']) || o['wallMs'] < 0 || o['wallMs'] > 1e10) return bad('wallMs is not a duration');
  if (o['reviewer'] !== 'on' && o['reviewer'] !== 'off') return bad('reviewer is not on or off');
  if (o['network'] !== 'model-only' && o['network'] !== 'open') return bad('network is not model-only or open');
  if (!Array.isArray(o['results']) || o['results'].length > 64) return bad('results is not a short list');
  const names = o['results'] as unknown[];
  if (new Set(names).size !== names.length) return bad('results holds a name twice');
  const resultsDir = join(dir, 'results');
  const tipDir = join(dir, 'tip');
  if (!isDirNoLink(tipDir)) return bad('tip is not a folder');
  const resultFiles: string[] = [];
  let realResults: string | null = null;
  if (names.length > 0) {
    if (!isDirNoLink(resultsDir)) return bad('results is not a folder');
    realResults = realpathSync(resultsDir);
  }
  for (const n of names) {
    if (typeof n !== 'string' || !/^run-\d+\.json$/.test(n)) return bad('a result name is not run-N.json');
    const f = join(resultsDir, n);
    let st;
    try { st = lstatSync(f); } catch { return bad(`result ${n} is missing`); }
    if (!st.isFile()) return bad(`result ${n} is not a regular file`);
    if (!inside(realResults!, realpathSync(f))) return bad(`result ${n} is outside the results folder`);
    resultFiles.push(f);
  }
  return { ok: true, rj: o as unknown as RunJson, resultFiles };
}

export function gradePass(o: {
  set: string; runs: string; out: string; ids: string[]; trials: number;
  /** Default: `grade`. Replaced by tests. */
  gradeFn?: (g: Parameters<typeof grade>[0], hooks?: { as?: GradeAs }) => GradeResult;
  /** Runs the tip's own commands as another account (see GradeAs). Default: in this process's account. */
  as?: GradeAs;
}): { all: TrialJson[] } {
  const set = resolve(o.set);
  const runs = resolve(o.runs);
  const out = resolve(o.out);
  const gradeFn = o.gradeFn ?? grade;
  mkdirSync(out, { recursive: true });
  const version = readFileSync(join(set, 'VERSION'), 'utf8').trim();
  const all: TrialJson[] = [];
  const expected: { id: string; trial: number }[] = [];
  for (const id of o.ids.map((s) => safeName('ticket id', s))) {
    const ticket = parseTicketMeta(id, readFileSync(join(set, 'tickets', `${id}.md`), 'utf8'));
    for (let t = 1; t <= o.trials; t++) {
      expected.push({ id, trial: t });
      const dir = join(runs, `${id}-${t}`);
      if (!existsSync(join(dir, 'run.json'))) continue; // shows as "not run" in the summary
      let parsed: unknown = null;
      let invalid: string | null = null;
      try { parsed = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8')); } catch { invalid = 'run.json is not JSON'; }
      const v = invalid === null ? validateRunJson(dir, parsed, id, t) : null;
      if (v && !v.ok) invalid = v.reason;
      const tdir = join(out, `${id}-${t}`);
      if (invalid !== null || !v || !v.ok) {
        const run: TrialRun = { stage: 'invalid', jobs: 0, ended: 'failed-run', resultFiles: [], tipDir: join(dir, 'tip'), refusedGh: [] };
        const g: GradeResult = { pass: false, hidden: false, seedTests: false, format: null, output: `bench: run.json is not valid, the trial is failed and nothing of it is copied: ${invalid}\n` };
        const tj = trialJson({
          ticket: id, publicSolution: ticket.publicSolution, trial: t, factoryCommit: 'unknown', model: 'invalid', harnessVersion: 'invalid',
          run, grade: g, reviewRounds: null, integrity: null, wallMs: 0, reviewer: 'off', network: 'open',
        });
        writeTrialFolder(tdir, tj, { 'grade-output.txt': g.output });
        all.push(tj);
        continue;
      }
      const rj = v.rj;
      const run: TrialRun = { stage: rj.stage, jobs: rj.jobs, ended: rj.ended, resultFiles: v.resultFiles, tipDir: join(dir, 'tip'), refusedGh: [] };
      let g: GradeResult | null = null;
      let output = '';
      if (rj.ended !== 'ceiling') {
        if ('command' in ticket.check) {
          g = gradeFn({ tipDir: run.tipDir, hiddenDir: join(set, 'hidden', id), seedDir: join(set, 'seeds', ticket.app), ticket }, o.as ? { as: o.as } : {});
          output = g.output;
        } else {
          const pass = gradeStage(run, ticket);
          g = { pass, hidden: pass, seedTests: true, format: null, output: '' };
        }
      }
      const tj = trialJson({
        ticket: id, publicSolution: ticket.publicSolution, trial: t, factoryCommit: rj.factoryCommit, model: rj.model, harnessVersion: rj.harnessVersion,
        run, grade: g, reviewRounds: null, integrity: null, wallMs: rj.wallMs, reviewer: rj.reviewer, network: rj.network,
      });
      const artifacts: Record<string, string> = { 'grade-output.txt': output.slice(-MAX_OUTPUT) };
      v.resultFiles.forEach((f, i) => { artifacts[`run-${i + 1}.json`] = readFileSync(f, 'utf8'); });
      writeTrialFolder(tdir, tj, artifacts);
      all.push(tj);
    }
  }
  const s = summaryJson(all, { version, expected });
  writeFileSync(join(out, 'summary.json'), `${JSON.stringify(s, null, 2)}\n`);
  writeFileSync(join(out, 'summary.txt'), printSummary(s));
  return { all };
}
