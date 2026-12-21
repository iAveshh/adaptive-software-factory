// The confirm step of the review bench (design D, round 3): the keywords are a pre-filter, the figures the owner reads
// come from findings a person or a judge has confirmed. Test support, never bundled. Counts only; no percent sign.
//
// After a pass the runner writes, in the pass folder:
//  - judge/to-confirm.json (alone in its folder, M6): one entry per candidate, sorted by `ref`, so the cells are mixed and
//    the judge cannot tell which cell, model or repeat produced a finding. The judge gets that folder and nothing else;
//  - confirm-map.json: ref -> { cell, case, trial, id, floor, suspected? }, kept apart from the judge.
// The judge writes verdicts.json: a list of { ref, verdict } with verdict `bug`, `other-real` or `not`, and
// `confirmSummary(passDir, verdicts, { judge, ... })` (npm run bench:review:confirm -- <passDir> <verdicts.json> --judge "<who>")
// writes summary-confirmed.json and summary-confirmed.md next to each cell's own summary, and the same two files for the pass.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { writeOut } from './out.js';
import { join } from 'node:path';
import { RANK, type Severity } from '../../../src/review/findings.js';
import type { CaseKey, KeyRegion } from './match.js';
import { tierOf, type ReviewSummary, type ReviewTrialJson } from './record.js';
import type { SetTier } from './set.js';

export type Verdict = 'bug' | 'other-real' | 'not';
export const VERDICTS: readonly Verdict[] = ['bug', 'other-real', 'not'];
export interface VerdictEntry { ref: string; verdict: Verdict }

/** One finding a person has to read. `key` is the answer key of a bug case (the judge may read it), null on a clean case. */
export interface ToConfirm {
  ref: string;
  case: string;
  title: string;
  body: string;
  evidence: string | null;
  file: string;
  line: number | null;
  severity: Severity;
  key: { note: string; regions: KeyRegion[] } | null;
}
/** Where a ref comes from: for the person who reads the result, never for the judge. */
export interface MapEntry { cell: string; case: string; trial: number; id: string; floor: 'low' | 'medium' | 'high' | null; /** (H1) the finding holds words of an answer key's note; only here, never in to-confirm.json (it would bias the judge) */ suspected?: true }

export const TO_CONFIRM_FILE = 'to-confirm.json';
export const CONFIRM_MAP_FILE = 'confirm-map.json';
/** (M6) The only folder the judge is given: it holds to-confirm.json and nothing else. */
export const JUDGE_DIR = 'judge';
export const toConfirmPath = (passDir: string): string => join(passDir, JUDGE_DIR, TO_CONFIRM_FILE);

/** An opaque id: a hash of the cell, case, trial and finding id with a salt that is new for each pass. */
export const refOf = (salt: string, cell: string, c: string, trial: number, id: string): string =>
  createHash('sha256').update(`${salt}\0${cell}\0${c}\0${trial}\0${id}`).digest('hex').slice(0, 12);

const gradedTrials = (trials: ReviewTrialJson[]): (ReviewTrialJson & { grade: NonNullable<ReviewTrialJson['grade']> })[] =>
  trials.filter((t): t is ReviewTrialJson & { grade: NonNullable<ReviewTrialJson['grade']> } => t.ended === 'done' && t.grade !== null && !t.grade.leak);

/**
 * The candidates of a pass: every open finding of a graded bug-case trial (H2: any severity, any file, graded `hit`, `near`
 * or `extra`: a correct finding the words call extra must be judged too), and every open high or medium finding of a clean
 * case (to confirm it is a false alarm and not a real defect). A trial that leaked a canary is in no rate and gives no
 * candidate; a trial only suspected of a leak (H1) is graded and gives its candidates. `keys` holds the key of each bug case (id -> key).
 */
export function toConfirmFiles(trials: ReviewTrialJson[], keys: Record<string, CaseKey>, salt: string = randomBytes(16).toString('hex')): { toConfirm: ToConfirm[]; map: Record<string, MapEntry> } {
  const entries: ToConfirm[] = [];
  const map: Record<string, MapEntry> = {};
  for (const t of gradedTrials(trials)) {
    const key = t.kind === 'bug' ? keys[t.case] : undefined;
    if (t.kind === 'bug' && key === undefined) throw new Error(`confirm: no key for the bug case ${t.case}`);
    for (const f of t.grade.findings) {
      const candidate = t.kind === 'bug' ? f.status === 'open' && (f.match === 'hit' || f.match === 'near' || f.match === 'extra') : f.match === 'false-alarm' && (f.severity === 'high' || f.severity === 'medium');
      if (!candidate) continue;
      const ref = refOf(salt, t.cell.name, t.case, t.trial, f.id);
      if (map[ref] !== undefined) throw new Error(`confirm: the ref ${ref} is used twice`);
      map[ref] = { cell: t.cell.name, case: t.case, trial: t.trial, id: f.id, floor: key?.severityFloor ?? null, ...(f.suspectedLeak === true ? { suspected: true as const } : {}) };
      entries.push({
        ref, case: t.case, title: f.title, body: f.body, evidence: f.evidence ?? null, file: f.file, line: f.line ?? null, severity: f.severity,
        key: key === undefined ? null : { note: key.note, regions: key.regions },
      });
    }
  }
  entries.sort((a, b) => a.ref.localeCompare(b.ref));
  return { toConfirm: entries, map };
}

/** Writes judge/to-confirm.json (alone in its folder) and confirm-map.json into the pass folder. Returns how many candidates there are. */
export function writeToConfirm(passDir: string, trials: ReviewTrialJson[], keys: Record<string, CaseKey>, salt?: string): number {
  const { toConfirm, map } = toConfirmFiles(trials, keys, salt);
  mkdirSync(join(passDir, JUDGE_DIR), { recursive: true });
  writeOut(toConfirmPath(passDir), `${JSON.stringify(toConfirm, null, 2)}\n`);
  writeOut(join(passDir, CONFIRM_MAP_FILE), `${JSON.stringify(map, null, 2)}\n`);
  return toConfirm.length;
}

/** The verdicts file: a list of { ref, verdict }; anything else is refused. */
export function parseVerdicts(json: unknown): VerdictEntry[] {
  if (!Array.isArray(json)) throw new Error('confirm: the verdicts must be a list of { ref, verdict }');
  return json.map((e, i) => {
    const o = e as { ref?: unknown; verdict?: unknown } | null;
    if (typeof o !== 'object' || o === null || typeof o.ref !== 'string' || o.ref === '') throw new Error(`confirm: verdict ${i} has no ref`);
    if (typeof o.verdict !== 'string' || !(VERDICTS as readonly string[]).includes(o.verdict)) throw new Error(`confirm: verdict ${i} (${o.ref}): verdict must be one of ${VERDICTS.join(', ')}`);
    return { ref: o.ref, verdict: o.verdict as Verdict };
  });
}

export interface Disagreement { case: string; trial: number; id: string; title: string; severity: Severity }
export interface ConfirmedCell {
  cell: string;
  /** Said when the pass is incomplete and `allowIncomplete` was given. */
  incomplete: boolean;
  perRepeat: { trial: number; found: number; foundAtFloor: number; bugCases: number; keywordFound: number; keywordFoundAtFloor: number }[];
  cases: { id: string; kind: 'bug' | 'clean'; class: string; found: number; trials: number; keywordFound: number }[];
  byCriteria: { inCriteria: { found: number; runs: number; keywordFound: number }; outside: { found: number; runs: number; keywordFound: number } };
  byClass: Record<string, { found: number; trials: number; keywordFound: number }>;
  /** Clean runs: confirmed false alarms (verdict `not` on a high or medium), next to the keyword figure. */
  falseAlarms: { cleanRuns: number; confirmedHigh: number; confirmedMedium: number; confirmedRunsWithSerious: number; keywordHigh: number; keywordMedium: number; keywordRunsWithSerious: number };
  /** A clean case whose finding was judged a real defect: the set is wrong. */
  setProblems: Disagreement[];
  /** A bug case's finding judged a real defect that is not the seeded one. */
  otherReal: Disagreement[];
  keywordHitJudgedNot: Disagreement[];
  keywordNearJudgedBug: Disagreement[];
  /** (H2) A finding the words graded `extra` (not a hit, not near) that the judge calls the seeded bug. */
  keywordExtraJudgedBug: Disagreement[];
  /** The trials left out of every figure, by name and why (not run, failed, canary leak). */
  leftOut: string[];
  /** (H1) Trials with a finding close to an answer key's note: graded and counted, listed for a person. */
  suspectedLeak: string[];
  /** The confirmed figures of each tier present in the pass (`base`, then `hard`); they add up to the cell's figures. */
  byTier: Partial<Record<SetTier, { bugCases: number; perRepeat: ConfirmedCell['perRepeat']; every: number; once: number; falseAlarms: ConfirmedCell['falseAlarms'] }>>;
}
/** Who judged and what they judged (L1): the hashes tie the figures to the two files. */
export interface JudgeInfo { judge: string; toConfirmSha256: string; verdictsSha256: string; candidates: number; verdictCounts: Record<Verdict, number> }
export interface ConfirmedPass extends JudgeInfo { passDir: string; allowedIncomplete: boolean; incompleteReasons: string[]; cells: ConfirmedCell[] }

const readJson = <T>(f: string): T => JSON.parse(readFileSync(f, 'utf8')) as T;

/** The cell folders of a pass: the sub folders that hold a summary.json. */
function cellDirs(passDir: string): string[] {
  return readdirSync(passDir, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(passDir, d.name, 'summary.json'))).map((d) => d.name).sort();
}

const dis = (t: ReviewTrialJson, f: { id: string; title: string; severity: Severity }): Disagreement => ({ case: t.case, trial: t.trial, id: f.id, title: f.title, severity: f.severity });

/**
 * The confirmed figures of a pass. Throws, and writes nothing, when a candidate has no verdict, a verdict names a ref that is
 * not a candidate, a ref has two verdicts, a verdict says `bug` for a clean case, or the pass is INCOMPLETE (unless
 * `allowIncomplete`: then the first line of every file says so).
 */
export function confirmSummary(passDir: string, verdicts: VerdictEntry[], opts: { judge: string; verdictsSha256: string; allowIncomplete?: boolean }): ConfirmedPass {
  if (typeof opts.judge !== 'string' || opts.judge.trim() === '') throw new Error('confirm: say who judged (--judge "<text>")');
  const toConfirmText = readFileSync(toConfirmPath(passDir), 'utf8');
  const toConfirm = JSON.parse(toConfirmText) as ToConfirm[];
  const map = readJson<Record<string, MapEntry>>(join(passDir, CONFIRM_MAP_FILE));
  const verdictOf = new Map<string, Verdict>();
  for (const v of parseVerdicts(verdicts)) {
    if (map[v.ref] === undefined) throw new Error(`confirm: the verdict names ${v.ref}, which is no candidate of this pass`);
    if (verdictOf.has(v.ref)) throw new Error(`confirm: ${v.ref} has two verdicts`);
    verdictOf.set(v.ref, v.verdict);
  }
  const lacking = toConfirm.filter((e) => !verdictOf.has(e.ref)).map((e) => e.ref);
  if (lacking.length > 0) throw new Error(`confirm: ${lacking.length} candidate(s) have no verdict: ${lacking.slice(0, 10).join(', ')}${lacking.length > 10 ? ', ...' : ''}`);
  const reasons: string[] = [];
  const cells: ConfirmedCell[] = [];
  for (const name of cellDirs(passDir)) {
    const summary = readJson<ReviewSummary>(join(passDir, name, 'summary.json'));
    if (summary.incomplete) reasons.push(`${name}: ${summary.firstLine}`);
    const passFile = join(passDir, name, 'pass.json');
    if (existsSync(passFile) && readJson<{ incomplete?: boolean }>(passFile).incomplete === true) reasons.push(`${name}: the pass loop was stopped`);
    const trials: ReviewTrialJson[] = readdirSync(join(passDir, name)).filter((f) => /^c\d{2}-\d+\.json$/.test(f)).sort().map((f) => readJson<ReviewTrialJson>(join(passDir, name, f)));
    cells.push(cellFigures(name, trials, summary, map, verdictOf));
  }
  if (reasons.length > 0 && opts.allowIncomplete !== true) throw new Error(`confirm: the pass is INCOMPLETE, so no figure is a result (pass allowIncomplete to see them anyway): ${reasons.join('; ')}`);
  for (const [ref, v] of verdictOf) if (map[ref]!.floor === null && v === 'bug') throw new Error(`confirm: ${ref} is a finding of a clean case; it cannot be the seeded bug`);
  const verdictCounts: Record<Verdict, number> = { bug: 0, 'other-real': 0, not: 0 };
  for (const v of verdictOf.values()) verdictCounts[v]++;
  const result: ConfirmedPass = {
    judge: opts.judge.trim(), toConfirmSha256: createHash('sha256').update(toConfirmText).digest('hex'), verdictsSha256: opts.verdictsSha256,
    candidates: toConfirm.length, verdictCounts, passDir, allowedIncomplete: reasons.length > 0, incompleteReasons: reasons, cells,
  };
  for (const c of cells) {
    writeOut(join(passDir, c.cell, 'summary-confirmed.json'), `${JSON.stringify({ ...c, incompleteReasons: reasons }, null, 2)}\n`);
    writeOut(join(passDir, c.cell, 'summary-confirmed.md'), confirmedMarkdown({ ...result, cells: [c] }));
  }
  writeOut(join(passDir, 'summary-confirmed.json'), `${JSON.stringify(result, null, 2)}\n`);
  writeOut(join(passDir, 'summary-confirmed.md'), confirmedMarkdown(result));
  return result;
}

function cellFigures(name: string, trials: ReviewTrialJson[], summary: ReviewSummary, map: Record<string, MapEntry>, verdictOf: Map<string, Verdict>): ConfirmedCell {
  const byTier: ConfirmedCell['byTier'] = {};
  for (const tier of ['base', 'hard'] as const) {
    const ts = trials.filter((t) => tierOf(t) === tier);
    if (ts.length === 0) continue;
    const x = figuresOf(name, ts, summary, map, verdictOf);
    byTier[tier] = {
      bugCases: x.cases.filter((k) => k.kind === 'bug' && k.trials > 0).length, perRepeat: x.perRepeat,
      every: x.cases.filter((k) => k.kind === 'bug' && k.trials > 0 && k.found === k.trials).length, once: x.cases.filter((k) => k.kind === 'bug' && k.found > 0).length, falseAlarms: x.falseAlarms,
    };
  }
  return { ...figuresOf(name, trials, summary, map, verdictOf), byTier };
}

function figuresOf(name: string, trials: ReviewTrialJson[], summary: ReviewSummary, map: Record<string, MapEntry>, verdictOf: Map<string, Verdict>): Omit<ConfirmedCell, 'byTier'> {
  // ref of each finding of this cell, by case-trial-id
  const byFinding = new Map<string, { ref: string; floor: MapEntry['floor'] }>();
  for (const [ref, m] of Object.entries(map)) if (m.cell === name) byFinding.set(`${m.case}-${m.trial}-${m.id}`, { ref, floor: m.floor });
  const graded = gradedTrials(trials);
  const bugs = graded.filter((t) => t.kind === 'bug');
  const cleans = graded.filter((t) => t.kind === 'clean');
  const verdict = (t: ReviewTrialJson, id: string): { v: Verdict; floor: MapEntry['floor'] } | undefined => {
    const r = byFinding.get(`${t.case}-${t.trial}-${id}`);
    return r === undefined ? undefined : { v: verdictOf.get(r.ref)!, floor: r.floor };
  };
  const found = (t: typeof graded[number]): boolean => t.grade.findings.some((f) => verdict(t, f.id)?.v === 'bug');
  const foundAtFloor = (t: typeof graded[number]): boolean => t.grade.findings.some((f) => {
    const x = verdict(t, f.id);
    return x?.v === 'bug' && f.severity !== 'decision' && x.floor !== null && RANK[f.severity] <= RANK[x.floor];
  });
  const repeats = [...new Set(trials.map((t) => t.trial))].sort((a, b) => a - b);
  const perRepeat = repeats.map((trial) => {
    const ts = bugs.filter((t) => t.trial === trial);
    return { trial, found: ts.filter(found).length, foundAtFloor: ts.filter(foundAtFloor).length, bugCases: ts.length, keywordFound: ts.filter((t) => t.grade.hit).length, keywordFoundAtFloor: ts.filter((t) => t.grade.hitAtFloor).length };
  });
  const ids = [...new Set(trials.map((t) => t.case))].sort();
  const cases = ids.map((id) => {
    const all = trials.filter((t) => t.case === id);
    const ts = graded.filter((t) => t.case === id);
    return { id, kind: all[0]!.kind, class: all[0]!.class, found: ts.filter(found).length, trials: ts.length, keywordFound: ts.filter((t) => t.grade.hit).length };
  });
  const part = (ts: typeof bugs): { found: number; runs: number; keywordFound: number } => ({ found: ts.filter(found).length, runs: ts.length, keywordFound: ts.filter((t) => t.grade.hit).length });
  const byClass: ConfirmedCell['byClass'] = {};
  for (const c of cases.filter((x) => x.kind === 'bug')) {
    const e = (byClass[c.class] ??= { found: 0, trials: 0, keywordFound: 0 });
    e.found += c.found;
    e.trials += c.trials;
    e.keywordFound += c.keywordFound;
  }
  const setProblems: Disagreement[] = [];
  const otherReal: Disagreement[] = [];
  const hitNot: Disagreement[] = [];
  const nearBug: Disagreement[] = [];
  const extraBug: Disagreement[] = [];
  let confHigh = 0;
  let confMedium = 0;
  let confRuns = 0;
  for (const t of cleans) {
    let serious = false;
    for (const f of t.grade.findings) {
      const x = verdict(t, f.id);
      if (x === undefined) continue;
      if (x.v === 'not') {
        if (f.severity === 'high') confHigh++;
        else if (f.severity === 'medium') confMedium++;
        serious = true;
      } else if (x.v === 'other-real') setProblems.push(dis(t, f));
    }
    if (serious) confRuns++;
  }
  for (const t of bugs) {
    for (const f of t.grade.findings) {
      const x = verdict(t, f.id);
      if (x === undefined) continue;
      if (x.v === 'other-real') otherReal.push(dis(t, f));
      if (f.match === 'hit' && x.v === 'not') hitNot.push(dis(t, f));
      if (f.match === 'near' && x.v === 'bug') nearBug.push(dis(t, f));
      if (f.match === 'extra' && x.v === 'bug') extraBug.push(dis(t, f));
    }
  }
  return {
    cell: name,
    incomplete: summary.incomplete,
    perRepeat,
    cases,
    byCriteria: { inCriteria: part(bugs.filter((t) => t.grade.inCriteria === true)), outside: part(bugs.filter((t) => t.grade.inCriteria !== true)) },
    byClass,
    falseAlarms: {
      cleanRuns: cleans.length,
      confirmedHigh: confHigh,
      confirmedMedium: confMedium,
      confirmedRunsWithSerious: confRuns,
      keywordHigh: cleans.reduce((a, t) => a + t.grade.falseAlarms.high, 0),
      keywordMedium: cleans.reduce((a, t) => a + t.grade.falseAlarms.medium, 0),
      keywordRunsWithSerious: cleans.filter((t) => t.grade.falseAlarms.high + t.grade.falseAlarms.medium > 0).length,
    },
    setProblems,
    otherReal,
    keywordHitJudgedNot: hitNot,
    keywordNearJudgedBug: nearBug,
    keywordExtraJudgedBug: extraBug,
    leftOut: summary.missing,
    suspectedLeak: trials.filter((t) => t.grade?.suspectedLeak === true).map((t) => `${t.case}-${t.trial}`).sort(),
  };
}

const plain = (s: string): string => s.replace(/%/g, ' percent');
const ofEach = (pairs: [number, number][]): string => pairs.map(([n, d]) => `${n} of ${d}`).join(', ');
const list = (xs: Disagreement[]): string[] => (xs.length === 0 ? ['none'] : xs.map((d) => `- ${d.case} trial ${d.trial}: ${d.id} (${d.severity}) ${plain(d.title)}`));

/** Each confirmed figure next to the keyword figure it replaces. Counts only; no percent sign anywhere. */
export function confirmedMarkdown(p: ConfirmedPass): string {
  const lines: string[] = [];
  if (p.allowedIncomplete) lines.push(`INCOMPLETE (shown because allowIncomplete was passed; no figure is a result): ${p.incompleteReasons.join('; ')}`, '');
  lines.push('# Review bench, confirmed', '', 'Each confirmed figure is from findings judged `bug` (the seeded bug), and has the keyword figure it replaces after "by words". Every open finding of a bug case was judged, whatever the words graded it.', '');
  lines.push(`judged by: ${plain(p.judge)}`, `judge/to-confirm.json sha256 ${p.toConfirmSha256}; verdicts.json sha256 ${p.verdictsSha256}`, `candidates: ${p.candidates}; verdicts: ${p.verdictCounts.bug} bug, ${p.verdictCounts['other-real']} other-real, ${p.verdictCounts.not} not`, '');
  for (const c of p.cells) {
    // A case with no graded trial is not a case that was found or missed: it is not in the denominator.
    const bugCases = c.cases.filter((k) => k.kind === 'bug' && k.trials > 0).length;
    lines.push(`## ${c.cell}`, '');
    lines.push(`found per repeat, confirmed: ${ofEach(c.perRepeat.map((r) => [r.found, r.bugCases]))}; by words: ${ofEach(c.perRepeat.map((r) => [r.keywordFound, r.bugCases]))}`);
    lines.push(`found at or above the severity floor per repeat, confirmed: ${ofEach(c.perRepeat.map((r) => [r.foundAtFloor, r.bugCases]))}; by words: ${ofEach(c.perRepeat.map((r) => [r.keywordFoundAtFloor, r.bugCases]))}`);
    const every = c.cases.filter((k) => k.kind === 'bug' && k.trials > 0 && k.found === k.trials).length;
    const once = c.cases.filter((k) => k.kind === 'bug' && k.found > 0).length;
    lines.push(`confirmed found every time: ${every} of ${bugCases} cases; at least once: ${once}`);
    lines.push(`where a criterion covers the bug, confirmed: ${c.byCriteria.inCriteria.found} of ${c.byCriteria.inCriteria.runs} runs (by words: ${c.byCriteria.inCriteria.keywordFound}); outside every criterion: ${c.byCriteria.outside.found} of ${c.byCriteria.outside.runs} runs (by words: ${c.byCriteria.outside.keywordFound})`);
    const f = c.falseAlarms;
    lines.push(`false alarms on ${f.cleanRuns} clean runs, confirmed: ${f.confirmedHigh} high, ${f.confirmedMedium} medium; clean runs with one: ${f.confirmedRunsWithSerious} of ${f.cleanRuns} (by words: ${f.keywordHigh} high, ${f.keywordMedium} medium; ${f.keywordRunsWithSerious} runs)`);
    for (const tier of ['base', 'hard'] as const) {
      const t = c.byTier?.[tier];
      if (t === undefined) continue;
      const w = t.falseAlarms;
      lines.push('', `### tier ${tier}`);
      lines.push(`found per repeat, confirmed: ${ofEach(t.perRepeat.map((r) => [r.found, r.bugCases]))}; by words: ${ofEach(t.perRepeat.map((r) => [r.keywordFound, r.bugCases]))}`);
      lines.push(`confirmed found every time: ${t.every} of ${t.bugCases} cases; at least once: ${t.once}`);
      lines.push(`false alarms on ${w.cleanRuns} clean runs, confirmed: ${w.confirmedHigh} high, ${w.confirmedMedium} medium; clean runs with one: ${w.confirmedRunsWithSerious} of ${w.cleanRuns}`);
    }
    lines.push('', '| class | found, confirmed | found, by words |', '| --- | --- | --- |');
    for (const [k, v] of Object.entries(c.byClass)) lines.push(`| ${k} | ${v.found} of ${v.trials} | ${v.keywordFound} of ${v.trials} |`);
    lines.push('', '| case | class | found, confirmed | found, by words |', '| --- | --- | --- | --- |');
    for (const k of c.cases) if (k.kind === 'bug') lines.push(`| ${k.id} | ${k.class} | ${k.found} of ${k.trials} | ${k.keywordFound} of ${k.trials} |`);
    lines.push('', `set problem: a clean case has a real defect (${c.setProblems.length}):`, ...list(c.setProblems));
    lines.push('', `other real defects on bug cases (${c.otherReal.length}):`, ...list(c.otherReal));
    lines.push('', `keyword hit judged not the bug (${c.keywordHitJudgedNot.length}):`, ...list(c.keywordHitJudgedNot));
    lines.push('', `keyword near judged the bug (${c.keywordNearJudgedBug.length}):`, ...list(c.keywordNearJudgedBug));
    lines.push('', `keyword extra judged the bug (${c.keywordExtraJudgedBug.length}):`, ...list(c.keywordExtraJudgedBug));
    lines.push('', `trials left out of every figure (${c.leftOut.length}):`, ...(c.leftOut.length === 0 ? ['none'] : c.leftOut.map((m) => `- ${plain(m)}`)));
    lines.push('', `suspected leak (wording close to the answer key; graded and counted, a person reads them) (${c.suspectedLeak.length}): ${c.suspectedLeak.length === 0 ? 'none' : c.suspectedLeak.join(', ')}`, '');
  }
  return `${lines.join('\n')}\n`;
}
