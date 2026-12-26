// What a bench trial and a bench pass record. Test support, never bundled. Numbers are counts and medians; no
// percentage is ever printed.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { integrityCounts, testIntegrity, type IntegrityCounts } from '../../src/evidence/test-integrity.js';
import { scrubSecrets } from '../../src/evidence/scrub.js';
import { readRunResult } from './budget.js';
import type { GradeResult } from './grade.js';
import type { TrialEnd, TrialRun } from './trial.js';

export interface TrialJson {
  ticket: string;
  publicSolution: 'yes' | 'pr-only' | 'no';
  trial: number;
  zforgeCommit: string;
  model: string;
  harnessVersion: string;
  /** null when the trial was not graded (it ended at the ceiling, or in a crash of the grade phase). */
  pass: boolean | null;
  parts: { hidden: boolean; seedTests: boolean; format: boolean | null } | null;
  stage: string;
  cost: { total: number | null; perRun: (number | null)[] };
  turns: number;
  reviewRounds: number | null;
  integrity: IntegrityCounts | null;
  wallMs: number;
  jobs: number;
  ended: TrialEnd;
  reviewer: 'on' | 'off';
  network: 'model-only' | 'open';
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
// One JSON object or stream-json lines.
const readResult = (f: string): { cost: number | null; turns: number } => {
  try {
    const r = readRunResult(readFileSync(f, 'utf8'));
    return { cost: r.cost, turns: num(r.turns) ?? 0 };
  } catch {
    return { cost: null, turns: 0 };
  }
};

/** The counts of the four test-integrity facts of a final diff (null when the diff is unknown). */
export const integrityOf = (diff: string | null): IntegrityCounts | null => integrityCounts(testIntegrity(diff));

export function trialJson(o: {
  ticket: string;
  publicSolution: TrialJson['publicSolution'];
  trial: number;
  zforgeCommit: string;
  model: string;
  harnessVersion: string;
  run: TrialRun;
  /** The grade; null when the trial was not graded. */
  grade: GradeResult | null;
  /** The final cost.json total, when it is known; else the sum of the runs' own costs (null if any is unknown). */
  costJsonTotal?: number | null;
  reviewRounds: number | null;
  integrity: IntegrityCounts | null;
  wallMs: number;
  reviewer: 'on' | 'off';
  network: 'model-only' | 'open';
}): TrialJson {
  const results = o.run.resultFiles.map(readResult);
  const perRun = results.map((r) => r.cost);
  const total = o.costJsonTotal ?? (perRun.every((c) => c !== null) ? perRun.reduce<number>((a, c) => a + (c ?? 0), 0) : null);
  return {
    ticket: o.ticket,
    publicSolution: o.publicSolution,
    trial: o.trial,
    zforgeCommit: o.zforgeCommit,
    model: o.model,
    harnessVersion: o.harnessVersion,
    pass: o.grade ? o.grade.pass : null,
    parts: o.grade ? { hidden: o.grade.hidden, seedTests: o.grade.seedTests, format: o.grade.format } : null,
    stage: o.run.stage,
    cost: { total, perRun },
    turns: results.reduce((a, r) => a + r.turns, 0),
    reviewRounds: o.reviewRounds,
    integrity: o.integrity,
    wallMs: o.wallMs,
    jobs: o.run.jobs,
    ended: o.run.ended,
    reviewer: o.reviewer,
    network: o.network,
  };
}

/** The exact text of a `trial.json` file; its sha256 is what the summary lists. */
export const trialFileText = (t: TrialJson): string => `${JSON.stringify(t, null, 2)}\n`;
export const trialSha256 = (t: TrialJson): string => createHash('sha256').update(trialFileText(t)).digest('hex');

export interface TicketLine { id: string; publicSolution: TrialJson['publicSolution']; passes: number; trials: number }
export interface SummaryJson {
  setVersion: string;
  incomplete: boolean;
  /** The first line of the printed summary: "INCOMPLETE ..." when `incomplete`. */
  firstLine: string;
  /** Expected trials that are missing, or ended at the ceiling or were not graded. */
  missing: string[];
  tickets: TicketLine[];
  /** pass^k: tickets that passed in every trial. pass@k: tickets that passed in at least one. */
  passEvery: number;
  passAtLeastOnce: number;
  medians: { costUsd: number | null; turns: number | null; reviewRounds: number | null; wallMs: number | null };
  /** How many trials each median is over (trials whose value is unknown are left out of it). */
  medianN: { costUsd: number; turns: number; reviewRounds: number; wallMs: number };
  byPublicSolution: Record<'yes' | 'pr-only' | 'no', { tickets: number; passes: number; trials: number }>;
  reviewer: 'on' | 'off' | 'mixed';
  trialSha256: Record<string, string>;
}

const median = (xs: number[]): number | null => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const key = (id: string, trial: number): string => `${id}-${trial}`;

/**
 * The summary of a pass. `expected` is required: it lists every trial the pass meant to run, so a ticket that never
 * ran shows as missing (taking the trials seen as the expected ones would hide it). Incomplete when an expected trial
 * is missing, ended at the ceiling, or was not graded: then no number is a result.
 */
export function summaryJson(trials: TrialJson[], set: { version: string; expected: { id: string; trial: number }[] }): SummaryJson {
  if (!Array.isArray(set.expected)) throw new Error('bench: summaryJson needs the list of expected trials (expected)');
  const seen = new Map(trials.map((t) => [key(t.ticket, t.trial), t]));
  const ids = [...new Set(trials.map((t) => t.ticket))].sort();
  const expected = set.expected;
  const missing: string[] = [];
  for (const e of expected) {
    const t = seen.get(key(e.id, e.trial));
    if (!t) missing.push(`${e.id} trial ${e.trial}: not run`);
    else if (t.ended === 'ceiling') missing.push(`${e.id} trial ${e.trial}: ended at the ceiling`);
    else if (t.pass === null) missing.push(`${e.id} trial ${e.trial}: not graded`);
  }
  const incomplete = missing.length > 0 || trials.length === 0;
  const tickets: TicketLine[] = [...new Set([...ids, ...expected.map((e) => e.id)])].sort().map((id) => {
    const ts = trials.filter((t) => t.ticket === id);
    return { id, publicSolution: ts[0]?.publicSolution ?? 'no', passes: ts.filter((t) => t.pass === true).length, trials: ts.length };
  });
  const by = { yes: { tickets: 0, passes: 0, trials: 0 }, 'pr-only': { tickets: 0, passes: 0, trials: 0 }, no: { tickets: 0, passes: 0, trials: 0 } };
  for (const t of tickets) {
    by[t.publicSolution].tickets += 1;
    by[t.publicSolution].passes += t.passes;
    by[t.publicSolution].trials += t.trials;
  }
  const costs = trials.map((t) => t.cost.total).filter((c): c is number => c !== null);
  const rounds = trials.map((t) => t.reviewRounds).filter((c): c is number => c !== null);
  const turns = trials.map((t) => t.turns);
  const walls = trials.map((t) => t.wallMs);
  const reviewers = new Set(trials.map((t) => t.reviewer));
  const sha: Record<string, string> = {};
  for (const t of trials) sha[key(t.ticket, t.trial)] = trialSha256(t);
  return {
    setVersion: set.version,
    incomplete,
    firstLine: incomplete ? `INCOMPLETE: ${missing.length} of ${expected.length} expected trials are missing or unfinished; no number below is a result` : `Complete: ${trials.length} trials of ${tickets.length} tickets`,
    missing,
    tickets,
    passEvery: tickets.filter((t) => t.trials > 0 && t.passes === t.trials).length,
    passAtLeastOnce: tickets.filter((t) => t.passes > 0).length,
    medians: { costUsd: median(costs), turns: median(turns), reviewRounds: median(rounds), wallMs: median(walls) },
    medianN: { costUsd: costs.length, turns: turns.length, reviewRounds: rounds.length, wallMs: walls.length },
    byPublicSolution: by,
    reviewer: reviewers.size === 1 ? [...reviewers][0]! : 'mixed',
    trialSha256: sha,
  };
}

/** The printed table of a summary: counts only, no percent sign. */
export function printSummary(s: SummaryJson): string {
  const lines = [s.firstLine, `set version ${s.setVersion}; AI reviewer ${s.reviewer}`, ''];
  for (const t of s.tickets) lines.push(`ticket ${t.id}: ${t.passes} of ${t.trials} (public solution: ${t.publicSolution})`);
  lines.push('', `passed every time: ${s.passEvery} of ${s.tickets.length} tickets; at least once: ${s.passAtLeastOnce} of ${s.tickets.length}`);
  const p = s.byPublicSolution;
  lines.push(`by public solution: yes ${p.yes.passes} of ${p.yes.trials}, pr-only ${p['pr-only'].passes} of ${p['pr-only'].trials}, no ${p.no.passes} of ${p.no.trials}`);
  const m = s.medians;
  const n = s.medianN;
  lines.push(`medians: cost ${m.costUsd ?? 'unknown'} USD (n=${n.costUsd}), turns ${m.turns ?? 'unknown'} (n=${n.turns}), review rounds ${m.reviewRounds ?? 'unknown'} (n=${n.reviewRounds}), wall ${m.wallMs ?? 'unknown'} ms (n=${n.wallMs})`);
  for (const m of s.missing) lines.push(`missing: ${m}`);
  return `${lines.join('\n')}\n`;
}

/**
 * Writes one trial's folder: `trial.json` and each artifact (result JSON, transcript, diff, hidden output), the
 * artifacts after the evidence scrubber. Returns the sha256 of `trial.json`.
 */
export function writeTrialFolder(dir: string, t: TrialJson, artifacts: Record<string, string>, secretValues: string[] = []): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'trial.json'), trialFileText(t));
  for (const [name, text] of Object.entries(artifacts)) {
    if (!/^[\w.-]+$/.test(name) || name === '.' || name === '..' || name === 'trial.json') throw new Error(`bench: bad artifact name ${name}`);
    writeFileSync(join(dir, name), scrubSecrets(text, secretValues));
  }
  return trialSha256(t);
}
