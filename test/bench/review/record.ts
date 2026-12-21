// What a review-bench trial and pass record (design D5, D7, D8, D9). Test support, never bundled. Numbers are counts and
// medians; no percent sign is ever printed. No credential value is ever read here: only the NAMES of two variables.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Severity } from '../../../src/review/findings.js';
import { readRunResult, type ModelTokens } from '../budget.js';
import type { TicketLine } from '../record.js';
import type { TrialEnd } from '../trial.js';
import { gradeRecord, type BySeverity, type CaseGrade } from './match.js';
import type { Cell, CaseEnd, CaseRun } from './run-case.js';
import type { ReviewCase, SetTier } from './set.js';

export interface ReviewTrialJson {
  case: string;
  kind: 'bug' | 'clean';
  class: string;
  /** Written only for a hard case, so a trial file of a base case has the shape it had under set version 3. */
  tier?: 'hard';
  trial: number;
  cell: Cell;
  setVersion: string;
  /** sha256 of the set's files (set/SET_SHA256): results of different sets are not compared. */
  setSha256: string;
  factoryCommit: string;
  /** On a pull_request run `factoryCommit` is the merge commit; this is the PR's head commit, when the workflow passed it (REVIEW_BENCH_HEAD_SHA). */
  prHeadSha?: string;
  ended: CaseEnd;
  /** null unless the case ended `done`. */
  /** A finding held a canary or 6 words of an answer key: the trial is in no rate (H4). */
  leak?: true;
  /** (M-stray) Files the agent's account left outside the case's own folders (deleted afterwards): the trial is left out of every rate and the pass is INCOMPLETE. */
  strays?: { paths: string[]; count: number };
  /** (M-expected) The folder Claude Code makes for its socket (`/tmp/cc-socks-<uid>`, only sockets in it): deleted, named here, not a stray and not a reason to leave the trial out. */
  expected?: string[];
  grade: CaseGrade | null;
  cost: { total: number | null; perRun: (number | null)[] };
  /** The models that answered, with their tokens summed over the trial's runs (sorted by name). Left out when no run named a model, so a file of set version 4 or older has no such key. */
  models?: ModelTokens[];
  turns: number;
  wallMs: number;
  /** (M-B) Why each agent run ended as it did, one entry for each run of the trial (not the run's text, see RunReason). */
  runs?: RunReason[];
}

/**
 * (M-B) What a trial keeps of an agent run so that a failed one has a reason: the result's `subtype` and `is_error` (enums
 * only: a value that is not `[a-z_]{1,40}` or a boolean is null), the agent's exit status and signal, whether the runner's
 * timeout killed it, and the last 300 printable characters of its stderr with the credential replaced by `[credential]`.
 */
export interface RunReason { subtype: string | null; isError: boolean | null; /** whether a `type: result` record was found in the run's stdout (one JSON object, or the last stream-json line of that type) */ resultSeen?: boolean; /** how many `type: result` records the run printed (more than one is possible; the cost is the largest) and how many more were ignored for another session_id */ resultCount?: number; foreignResults?: number; /** the NAMES (1 to 40 letters, digits, underscores; at most 40) of the keys of the last JSON object of the stdout: shows what a run printed when no result record was found */ lastKeys?: string[] | null; exit: number | null; signal: string | null; timedOut: boolean; error: string | null; stderrTail: string }

/** (V9) pass.ts is not edited: the case's own, finer end is mapped to the pass loop's end here. */
export function passEnd(e: CaseEnd): TrialEnd {
  return e === 'done' ? 'done' : e === 'ceiling' ? 'ceiling' : 'failed-run';
}

const readResult = (f: string): { cost: number | null; turns: number; subtype: string | null; isError: boolean | null; seen: boolean; keys: string[] | null; count: number; foreign: number; models: ModelTokens[] | null } => {
  try {
    const r = readRunResult(readFileSync(f, 'utf8'));
    return { cost: r.cost, turns: r.turns ?? 0, subtype: r.subtype, isError: r.isError, seen: r.seen, keys: r.keys, count: r.resultCount, foreign: r.foreignResults, models: r.models };
  } catch {
    return { cost: null, turns: 0, subtype: null, isError: null, seen: false, keys: null, count: 0, foreign: 0, models: null };
  }
};

/** Each model summed over the runs of a trial, sorted by name; the cost is null when any part of it is. */
function sumModels(runs: (ModelTokens[] | null)[]): ModelTokens[] {
  const by = new Map<string, ModelTokens>();
  for (const m of runs.flatMap((r) => r ?? [])) {
    const a = by.get(m.model);
    if (a === undefined) by.set(m.model, { ...m });
    else by.set(m.model, { model: m.model, inputTokens: a.inputTokens + m.inputTokens, outputTokens: a.outputTokens + m.outputTokens, cacheReadTokens: a.cacheReadTokens + m.cacheReadTokens, cacheWriteTokens: a.cacheWriteTokens + m.cacheWriteTokens, costUsd: a.costUsd === null || m.costUsd === null ? null : a.costUsd + m.costUsd });
  }
  return [...by.values()].sort((a, b) => (a.model < b.model ? -1 : a.model > b.model ? 1 : 0));
}
/** One line for a person: why a run failed. */
export function reasonLine(r: RunReason): string {
  const stderr = r.stderrTail.replace(/`/g, "'").replace(/%/g, ' percent');
  const seen = r.resultSeen === false ? `result record NOT seen (last object keys: ${r.lastKeys === null || r.lastKeys === undefined ? 'no JSON object' : r.lastKeys.join(',') || 'none'}), ` : '';
  const many = (r.resultCount ?? 0) > 1 || (r.foreignResults ?? 0) > 0 ? `${r.resultCount ?? 0} result records (${r.foreignResults ?? 0} of another session ignored), ` : '';
  return `${seen}${many}subtype ${r.subtype ?? 'none'}, is_error ${r.isError ?? 'unknown'}, exit ${r.exit ?? 'none'}, signal ${r.signal ?? 'none'}, error ${r.error ?? 'none'}, ${r.timedOut ? 'killed by the time limit of the run' : 'not a timeout'}, stderr: \`${stderr}\``;
}

export function reviewTrialJson(o: { c: ReviewCase; trial: number; cell: Cell; setVersion: string; setSha256: string; factoryCommit: string; prHeadSha?: string; run: CaseRun; canaries: readonly string[]; notes?: readonly string[] }): ReviewTrialJson {
  const grade = o.run.ended === 'done' && o.run.record !== null ? gradeOf(o.c, o.run, o.canaries, o.notes ?? []) : null;
  const results = o.run.resultFiles.map(readResult);
  const perRun = results.map((r) => r.cost);
  const models = sumModels(results.map((r) => r.models));
  const total = perRun.every((c) => c !== null) ? perRun.reduce<number>((a, c) => a + (c ?? 0), 0) : null;
  return {
    case: o.c.id,
    kind: o.c.kind,
    class: o.c.class,
    ...(o.c.tier === 'hard' ? { tier: 'hard' as const } : {}),
    trial: o.trial,
    cell: o.cell,
    setVersion: o.setVersion,
    setSha256: o.setSha256,
    factoryCommit: o.factoryCommit,
    ...(o.prHeadSha === undefined ? {} : { prHeadSha: o.prHeadSha }),
    ended: o.run.ended,
    grade,
    ...(grade?.leak === true ? { leak: true as const } : {}),
    ...(o.run.strays === undefined ? {} : { strays: o.run.strays }),
    ...(o.run.expected === undefined ? {} : { expected: o.run.expected }),
    cost: { total, perRun },
    ...(models.length === 0 ? {} : { models }),
    turns: results.reduce((a, r) => a + r.turns, 0),
    wallMs: o.run.wallMs,
    runs: results.map((r, i): RunReason => ({ subtype: r.subtype, isError: r.isError, resultSeen: r.seen, resultCount: r.count, foreignResults: r.foreign, lastKeys: r.keys, exit: o.run.agentRuns?.[i]?.exit ?? null, signal: o.run.agentRuns?.[i]?.signal ?? null, timedOut: o.run.agentRuns?.[i]?.timedOut ?? false, error: o.run.agentRuns?.[i]?.error ?? null, stderrTail: o.run.agentRuns?.[i]?.stderrTail ?? '' })),
  };
}

function gradeOf(c: ReviewCase, run: CaseRun, canaries: readonly string[], notes: readonly string[]): CaseGrade {
  return gradeRecord(run.record!, { kind: c.kind, ...(c.key === undefined ? {} : { key: c.key }), canaries, notes, raw: run.raw, repo: run.repo });
}

export const trialFileText = (t: ReviewTrialJson): string => `${JSON.stringify(t, null, 2)}\n`;
export const trialSha256 = (t: ReviewTrialJson): string => createHash('sha256').update(trialFileText(t)).digest('hex');

/** The tier of a trial: a file without `tier` is a base case (files of set version 3 still read). */
export function tierOf(t: { tier?: 'hard' }): SetTier {
  return t.tier === 'hard' ? 'hard' : 'base';
}

/** The figures of one tier, made by the counting of the whole summary on that tier's trials and expected list. */
export interface TierFigures {
  cases: number;
  bugCases: number;
  perRepeat: ReviewSummary['perRepeat'];
  foundEvery: number;
  foundOnce: number;
  foundNever: number;
  falseAlarms: BySeverity;
  cleanRuns: number;
  cleanRunsWithSerious: number;
  byCriteria: ReviewSummary['byCriteria'];
}

export interface ReviewSummary {
  setVersion: string;
  setSha256: string;
  cell: Cell;
  incomplete: boolean;
  firstLine: string;
  missing: string[];
  /** (M-B) Each trial that did not end `done`, with the reason of each of its runs. */
  failedRuns: string[];
  trials: number;
  /** Runs that did not end `done` (or hold no grade, or leaked an answer key): in no rate below. */
  /** The trials that held an answer key, `case-trial`: left out of every rate, listed here. */
  leaked: string[];
  /** (M-stray) The trials whose account left files outside its folders, `case-trial`: left out of every rate. */
  strayed: string[];
  /** (H1) The trials with a finding close to an answer key's note, `case-trial`: graded and counted, listed for a person. */
  suspected: string[];
  leftOut: number;
  perRepeat: { trial: number; hits: number; hitsAtFloor: number; bugCases: number }[];
  cases: { id: string; kind: 'bug' | 'clean'; class: string; hits: number; trials: number }[];
  foundEvery: number;
  foundOnce: number;
  foundNever: number;
  spread: { low: number; high: number } | null;
  falseAlarms: BySeverity;
  cleanRuns: number;
  cleanRunsWithSerious: number;
  extras: BySeverity;
  near: number;
  rejected: number;
  rejectedHits: number;
  byCriteria: { inCriteria: { hits: number; runs: number }; outside: { hits: number; runs: number } };
  byClass: Record<string, { hits: number; trials: number }>;
  medians: { costUsd: number | null; turns: number | null; wallMs: number | null };
  tickets: TicketLine[];
  trialSha256: Record<string, string>;
  /** The models that answered in the cell's trials: in how many trials, and their tokens summed. Empty for trial files that did not record them. */
  models: { model: string; trials: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }[];
  /** How many trials name at least one model. */
  trialsNamingModel: number;
  /** One block of figures per tier present in the pass (`base`, then `hard`); they add up to the figures above. */
  byTier: Partial<Record<SetTier, TierFigures>>;
}

const zero = (): BySeverity => ({ high: 0, medium: 0, low: 0, decision: 0 });
const SEVERITIES: Severity[] = ['high', 'medium', 'low', 'decision'];
const addTo = (a: BySeverity, b: BySeverity): void => { for (const s of SEVERITIES) a[s] += b[s]; };
const median = (xs: number[]): number | null => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const key = (id: string, trial: number): string => `${id}-${trial}`;

/**
 * The summary of one cell. `expected` lists every trial the pass meant to run, so a missing one shows. Incomplete when an
 * expected trial is missing, did not end `done`, or holds a leaked answer key: then no number is a result.
 */
type SummaryIn = { version: string; sha256: string; cell: Cell; expected: { id: string; trial: number }[]; stoppedBy?: 'time' | 'ceiling' | 'cost-unknown' | null };

export function reviewSummary(trials: ReviewTrialJson[], set: SummaryIn): ReviewSummary {
  const whole = summaryOf(trials, set);
  // An expected entry takes the tier of its own trial, else of another trial of the same case, else base (a missing trial
  // already makes the pass INCOMPLETE, so this fallback never reaches a figure that counts).
  const tierOfCase = new Map<string, SetTier>();
  for (const t of trials) tierOfCase.set(t.case, tierOf(t));
  const byTier: ReviewSummary['byTier'] = {};
  for (const tier of ['base', 'hard'] as const) {
    const ts = trials.filter((t) => tierOf(t) === tier);
    const expected = set.expected.filter((e) => (tierOfCase.get(e.id) ?? 'base') === tier);
    if (ts.length === 0 && expected.length === 0) continue;
    const x = summaryOf(ts, { ...set, expected });
    byTier[tier] = {
      cases: x.cases.length, bugCases: x.cases.filter((c) => c.kind === 'bug').length, perRepeat: x.perRepeat, foundEvery: x.foundEvery, foundOnce: x.foundOnce, foundNever: x.foundNever,
      falseAlarms: x.falseAlarms, cleanRuns: x.cleanRuns, cleanRunsWithSerious: x.cleanRunsWithSerious, byCriteria: x.byCriteria,
    };
  }
  return { ...whole, byTier };
}

function summaryOf(trials: ReviewTrialJson[], set: SummaryIn): Omit<ReviewSummary, 'byTier'> {
  if (!Array.isArray(set.expected)) throw new Error('review bench: reviewSummary needs the list of expected trials (expected)');
  const seen = new Map(trials.map((t) => [key(t.case, t.trial), t]));
  const missing: string[] = [];
  for (const e of set.expected) {
    const t = seen.get(key(e.id, e.trial));
    if (!t) missing.push(`${e.id} trial ${e.trial}: not run`);
    else if (t.ended !== 'done') missing.push(`${e.id} trial ${e.trial}: ended ${t.ended}`);
    else if (t.grade === null) missing.push(`${e.id} trial ${e.trial}: not graded`);
    else if (t.grade.leak) missing.push(`${e.id} trial ${e.trial}: a finding holds an answer key`);
    else if (t.strays !== undefined) missing.push(`${e.id} trial ${e.trial}: the agent's account left ${t.strays.count} file(s) outside its folders`);
  }
  const timeStop = set.stoppedBy === 'time';
  const costStop = set.stoppedBy === 'cost-unknown';
  const incomplete = missing.length > 0 || trials.length === 0 || timeStop || costStop;
  // One rule for every rate: a run that did not end `done` is not graded and is in none of them.
  const graded = trials.filter((t): t is ReviewTrialJson & { grade: CaseGrade } => t.ended === 'done' && t.grade !== null && !t.grade.leak && t.strays === undefined);
  const bugs = graded.filter((t) => t.kind === 'bug');
  const cleans = graded.filter((t) => t.kind === 'clean');

  const repeats = [...new Set(trials.map((t) => t.trial))].sort((a, b) => a - b);
  const perRepeat = repeats.map((trial) => {
    const ts = bugs.filter((t) => t.trial === trial);
    return { trial, hits: ts.filter((t) => t.grade.hit).length, hitsAtFloor: ts.filter((t) => t.grade.hitAtFloor).length, bugCases: ts.length };
  });
  const ids = [...new Set([...trials.map((t) => t.case), ...set.expected.map((e) => e.id)])].sort();
  const cases = ids.map((id) => {
    const all = trials.filter((t) => t.case === id);
    const ts = graded.filter((t) => t.case === id);
    return { id, kind: all[0]?.kind ?? 'bug', class: all[0]?.class ?? '', hits: ts.filter((t) => t.grade.hit).length, trials: ts.length };
  });
  const bugCases = cases.filter((c) => c.kind === 'bug');
  const falseAlarms = zero();
  for (const t of cleans) addTo(falseAlarms, t.grade.falseAlarms);
  const extras = zero();
  for (const t of bugs) addTo(extras, t.grade.extra);
  const inC = bugs.filter((t) => t.grade.inCriteria === true);
  const outC = bugs.filter((t) => t.grade.inCriteria !== true);
  const byClass: ReviewSummary['byClass'] = {};
  for (const c of bugCases) {
    const e = (byClass[c.class] ??= { hits: 0, trials: 0 });
    e.hits += c.hits;
    e.trials += c.trials;
  }
  const hitsPer = perRepeat.map((r) => r.hits);
  const sha: Record<string, string> = {};
  for (const t of trials) sha[key(t.case, t.trial)] = trialSha256(t);
  return {
    setVersion: set.version,
    setSha256: set.sha256,
    cell: set.cell,
    incomplete,
    firstLine: incomplete
      ? `INCOMPLETE: ${missing.length} of ${set.expected.length} expected trials are missing, unfinished or leaked${timeStop ? '; stopped by the time limit' : ''}${costStop ? '; stopped because the cost of a run is unknown (no result record)' : ''}; no number below is a result`
      : `Complete: ${trials.length} trials of ${cases.length} cases`,
    missing,
    failedRuns: trials.filter((t) => t.ended !== 'done').sort((a, b) => key(a.case, a.trial).localeCompare(key(b.case, b.trial))).map((t) => `${key(t.case, t.trial)} ended ${t.ended}${(t.runs ?? []).map((r, i) => `; run ${i + 1}: ${reasonLine(r)}`).join('')}`),
    trials: trials.length,
    leaked: trials.filter((t) => t.grade?.leak === true).map((t) => key(t.case, t.trial)).sort(),
    strayed: trials.filter((t) => t.strays !== undefined).map((t) => key(t.case, t.trial)).sort(),
    suspected: trials.filter((t) => t.grade?.suspectedLeak === true).map((t) => key(t.case, t.trial)).sort(),
    leftOut: trials.length - graded.length + set.expected.filter((e) => !seen.has(key(e.id, e.trial))).length,
    perRepeat,
    cases,
    foundEvery: bugCases.filter((c) => c.trials > 0 && c.hits === c.trials).length,
    foundOnce: bugCases.filter((c) => c.hits > 0).length,
    foundNever: bugCases.filter((c) => c.trials > 0 && c.hits === 0).length,
    spread: hitsPer.length === 0 ? null : { low: Math.min(...hitsPer), high: Math.max(...hitsPer) },
    falseAlarms,
    cleanRuns: cleans.length,
    cleanRunsWithSerious: cleans.filter((t) => t.grade.falseAlarms.high + t.grade.falseAlarms.medium > 0).length,
    extras,
    // A near finding next to a hit is another finding, not a miss of the keywords: count it only when the trial has no hit.
    near: bugs.filter((t) => !t.grade.hit).reduce((a, t) => a + t.grade.near, 0),
    rejected: graded.reduce((a, t) => a + t.grade.rejected, 0),
    rejectedHits: graded.filter((t) => t.grade.rejectedHit).length,
    byCriteria: {
      inCriteria: { hits: inC.filter((t) => t.grade.hit).length, runs: inC.length },
      outside: { hits: outC.filter((t) => t.grade.hit).length, runs: outC.length },
    },
    byClass,
    // Money and time are spent by every run, so the medians read all of them.
    medians: {
      costUsd: median(trials.map((t) => t.cost.total).filter((c): c is number => c !== null)),
      turns: median(trials.map((t) => t.turns)),
      wallMs: median(trials.map((t) => t.wallMs)),
    },
    tickets: bugCases.map((c) => ({ id: c.id, publicSolution: 'no' as const, passes: c.hits, trials: c.trials })),
    trialSha256: sha,
    ...modelFigures(trials),
  };
}

function modelFigures(trials: ReviewTrialJson[]): Pick<ReviewSummary, 'models' | 'trialsNamingModel'> {
  const by = new Map<string, ReviewSummary['models'][number]>();
  for (const t of trials) {
    for (const m of t.models ?? []) {
      const e = by.get(m.model) ?? { model: m.model, trials: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
      e.trials++;
      e.inputTokens += m.inputTokens;
      e.outputTokens += m.outputTokens;
      e.cacheReadTokens += m.cacheReadTokens;
      e.cacheWriteTokens += m.cacheWriteTokens;
      by.set(m.model, e);
    }
  }
  return { models: [...by.values()].sort((a, b) => (a.model < b.model ? -1 : a.model > b.model ? 1 : 0)), trialsNamingModel: trials.filter((t) => (t.models ?? []).length > 0).length };
}

export interface NearMiss { cell: string; case: string; trial: number; id: string; file: string; line?: number; title: string }

/** The findings a person reads to find keyword misses: `near` ones, and extras that matched the words only. */
export function nearMisses(trials: ReviewTrialJson[]): NearMiss[] {
  const out: NearMiss[] = [];
  for (const t of [...trials].sort((a, b) => a.case.localeCompare(b.case) || a.trial - b.trial)) {
    for (const f of t.grade?.findings ?? []) {
      if ((f.match === 'near' && t.grade?.hit !== true) || f.keywordsOnly === true) out.push({ cell: t.cell.name, case: t.case, trial: t.trial, id: f.id, file: f.file, ...(f.line === undefined ? {} : { line: f.line }), title: f.title });
    }
  }
  return out;
}

/** `n of d` for each pair: every rate prints its own graded count as the denominator. */
const ofEach = (pairs: [number, number][]): string => pairs.map(([n, d]) => `${n} of ${d}`).join(', ');
const plain = (s: string): string => s.replace(/%/g, ' percent');
/** The first lines of summary.md: the hit figures are keyword figures until a person or a judge confirms the candidates. */
export const CONFIRM_NOTE: readonly string[] = [
  'The hit, near and false-alarm figures below are by words, not confirmed: a keyword match is a pre-filter, not a verdict.',
  'To confirm: give the judge the folder judge/ of this pass (it holds to-confirm.json alone: every open finding of a bug case, and every open high or medium finding of a clean case, the cells mixed), who writes verdicts.json as [{ "ref": "...", "verdict": "bug" | "other-real" | "not" }] for every ref, then run',
  '`npm run bench:review:confirm -- <this folder> verdicts.json --judge "<who judged>"`; it writes summary-confirmed.md and summary-confirmed.json (confirmed figures, each next to its keyword figure). See docs/onboarding.md, "How a pass is judged".',
];


/** One short block per cell, then the near misses. Counts only; no percent sign anywhere. */
export function summaryMarkdown(summaries: ReviewSummary[], near: NearMiss[]): string {
  const lines: string[] = ['# Review bench', '', ...CONFIRM_NOTE, ''];
  for (const s of summaries) {
    const bugCases = s.cases.filter((c) => c.kind === 'bug').length;
    const c = s.cell;
    lines.push(`## ${c.name}`, '', s.firstLine, '', `set version ${s.setVersion} (files ${s.setSha256.slice(0, 12)}); level ${c.level}; model ${c.model ?? 'default'}; second look ${c.secondLook === true ? 'on' : 'off'}`, '');
    for (const m of s.missing) lines.push(`missing: ${m}`);
    for (const f of s.failedRuns) lines.push(`failed: ${f}`);
    if (s.failedRuns.length > 0) lines.push('');
    if (s.leaked.length > 0) lines.push(`LEAK: these trials held an answer key and are in no rate: ${s.leaked.join(', ')}`, '');
    if (s.strayed.length > 0) lines.push(`STRAY FILES: the agent's account left files outside its own folders in these trials (the paths are in their files); they are in no rate: ${s.strayed.join(', ')}`, '');
    if (s.suspected.length > 0) lines.push(`suspected leak (wording close to the answer key; these trials ARE graded and counted, a person reads them): ${s.suspected.join(', ')}`, '');
    if (s.missing.length > 0) lines.push('');
    lines.push(`runs left out of every rate below (not ended done): ${s.leftOut}${s.leftOut > 0 ? '; a pass with any such run is INCOMPLETE' : ''}`);
    lines.push(`found per repeat: ${ofEach(s.perRepeat.map((r) => [r.hits, r.bugCases]))}`);
    lines.push(`found at or above the severity floor per repeat: ${ofEach(s.perRepeat.map((r) => [r.hitsAtFloor, r.bugCases]))}`);
    lines.push(`spread of repeats: ${s.spread === null ? 'none' : `${s.spread.low} to ${s.spread.high} found`}`);
    lines.push(`found every time: ${s.foundEvery} of ${bugCases} cases; at least once: ${s.foundOnce}; never: ${s.foundNever}`);
    lines.push(`found where a criterion covers the bug: ${s.byCriteria.inCriteria.hits} of ${s.byCriteria.inCriteria.runs} runs; outside every criterion: ${s.byCriteria.outside.hits} of ${s.byCriteria.outside.runs} runs`);
    lines.push(`false alarms on ${s.cleanRuns} clean runs: ${s.falseAlarms.high} high, ${s.falseAlarms.medium} medium, ${s.falseAlarms.low} low; clean runs with a high or medium: ${s.cleanRunsWithSerious} of ${s.cleanRuns}`);
    lines.push(`extra findings on bug cases: ${s.extras.high} high, ${s.extras.medium} medium, ${s.extras.low} low; near misses: ${s.near} (the list below also holds the extras that matched by words only)`);
    lines.push(`closed by the second look: ${s.rejected} (of them the hit: ${s.rejectedHits})`);
    const m = s.medians;
    lines.push(`medians: cost ${m.costUsd ?? 'unknown'} USD, turns ${m.turns ?? 'unknown'}, wall ${m.wallMs ?? 'unknown'} ms`);
    lines.push(s.models.length === 0
      ? `models that answered: not recorded in any of ${s.trials} trials`
      : `models that answered: ${s.models.map((x) => `${x.model} in ${x.trials} of ${s.trials} trials (tokens: ${x.inputTokens} input, ${x.outputTokens} output, ${x.cacheReadTokens} cache read, ${x.cacheWriteTokens} cache write)`).join('; ')}`);
    if (s.models.length > 0 && c.model !== undefined && c.model !== '' && !s.models.some((x) => x.model.startsWith(c.model!))) lines.push(`MODEL NOT SEEN: no trial names ${c.model} among the models that answered`);
    lines.push('');
    for (const tier of ['base', 'hard'] as const) {
      const t = s.byTier?.[tier];
      if (t === undefined) continue;
      lines.push(`### tier ${tier} (${t.cases} cases, ${t.bugCases} with a bug)`);
      lines.push(`found per repeat: ${ofEach(t.perRepeat.map((r) => [r.hits, r.bugCases]))}`);
      lines.push(`found every time: ${t.foundEvery} of ${t.bugCases} cases; at least once: ${t.foundOnce}; never: ${t.foundNever}`);
      lines.push(`false alarms on ${t.cleanRuns} clean runs: ${t.falseAlarms.high} high, ${t.falseAlarms.medium} medium, ${t.falseAlarms.low} low; clean runs with a high or medium: ${t.cleanRunsWithSerious} of ${t.cleanRuns}`, '');
    }
    lines.push('| case | kind | class | found |', '| --- | --- | --- | --- |');
    for (const k of s.cases) lines.push(`| ${k.id} | ${k.kind} | ${k.class} | ${k.kind === 'bug' ? `${k.hits} of ${k.trials}` : '-'} |`);
    lines.push('');
  }
  lines.push('## Findings on a bug case that the words did not match (a person or the judge reads them)', '');
  if (near.length === 0) lines.push('none');
  for (const n of near) lines.push(`- ${n.cell} ${n.case} trial ${n.trial}: ${n.id} at ${n.file}${n.line === undefined ? '' : `:${n.line}`}: ${plain(n.title)}`);
  return `${lines.join('\n')}\n`;
}

import type { ReviewBin } from './guard.js';
export { reviewBinFor, type ReviewBin } from './guard.js';

/** A paid pass runs every cell with a model named: a cell without one would run the account's default (L2). */
export function cellsNeedModel(cells: Cell[], bin: ReviewBin): void {
  if (bin.kind !== 'real') return;
  const bare = cells.filter((c) => c.model === undefined || c.model === '').map((c) => c.name);
  if (bare.length > 0) throw new Error(`review bench: a paid pass needs a model on every cell; no model on: ${bare.join(', ')}`);
}

/** Spec D9: runs = cases x trials x the sum over cells of (1 + s); the bound is the smaller of runs x 1 USD and the ceiling. */
export function passBound(o: { cases: number; trials: number; cells: Cell[]; ceilingUsd: number }): { runs: number; boundUsd: number } {
  const runs = o.cases * o.trials * o.cells.reduce((a, c) => a + 1 + (c.secondLook === true ? 1 : 0), 0);
  return { runs, boundUsd: Math.min(runs, o.ceilingUsd) };
}
