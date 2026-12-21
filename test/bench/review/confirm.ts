// The confirm step of the review bench (design D, round 3): the keywords are a pre-filter, the figures the owner reads
// come from findings a person or a judge has confirmed. Test support, never bundled. Counts only; no percent sign.
//
// After a pass the runner writes, in the pass folder:
//  - to-confirm.json: one entry per candidate, sorted by `ref`, so the cells are mixed and the judge cannot tell which
//    cell, model or repeat produced a finding;
//  - confirm-map.json: ref -> { cell, case, trial, id, floor }, kept apart from the judge.
// The judge writes verdicts.json: a list of { ref, verdict } with verdict `bug`, `other-real` or `not`, and
// `confirmSummary(passDir, verdicts)` (npm run bench:review:confirm -- <passDir> <verdicts.json>) writes
// summary-confirmed.json and summary-confirmed.md next to each cell's own summary, and the same two files for the pass.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RANK, type Severity } from '../../../src/review/findings.js';
import type { CaseKey, KeyRegion } from './match.js';
import type { ReviewSummary, ReviewTrialJson } from './record.js';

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
export interface MapEntry { cell: string; case: string; trial: number; id: string; floor: 'low' | 'medium' | 'high' | null }

export const TO_CONFIRM_FILE = 'to-confirm.json';
export const CONFIRM_MAP_FILE = 'confirm-map.json';

/** An opaque id: a hash of the cell, case, trial and finding id with a salt that is new for each pass. */
export const refOf = (salt: string, cell: string, c: string, trial: number, id: string): string =>
  createHash('sha256').update(`${salt}\0${cell}\0${c}\0${trial}\0${id}`).digest('hex').slice(0, 12);

const gradedTrials = (trials: ReviewTrialJson[]): (ReviewTrialJson & { grade: NonNullable<ReviewTrialJson['grade']> })[] =>
  trials.filter((t): t is ReviewTrialJson & { grade: NonNullable<ReviewTrialJson['grade']> } => t.ended === 'done' && t.grade !== null && !t.grade.leak);

/**
 * The candidates of a pass: every finding graded `hit` or `near` in a graded bug-case trial, and every open high or
 * medium finding of a clean case (to confirm it is a false alarm and not a real defect). A trial that leaked an answer
 * key is in no rate and gives no candidate. `keys` holds the key of each bug case (id -> key).
 */
export function toConfirmFiles(trials: ReviewTrialJson[], keys: Record<string, CaseKey>, salt: string = randomBytes(16).toString('hex')): { toConfirm: ToConfirm[]; map: Record<string, MapEntry> } {
  const entries: ToConfirm[] = [];
  const map: Record<string, MapEntry> = {};
  for (const t of gradedTrials(trials)) {
    const key = t.kind === 'bug' ? keys[t.case] : undefined;
    if (t.kind === 'bug' && key === undefined) throw new Error(`confirm: no key for the bug case ${t.case}`);
    for (const f of t.grade.findings) {
      const candidate = t.kind === 'bug' ? f.match === 'hit' || f.match === 'near' : f.match === 'false-alarm' && (f.severity === 'high' || f.severity === 'medium');
      if (!candidate) continue;
      const ref = refOf(salt, t.cell.name, t.case, t.trial, f.id);
      if (map[ref] !== undefined) throw new Error(`confirm: the ref ${ref} is used twice`);
      map[ref] = { cell: t.cell.name, case: t.case, trial: t.trial, id: f.id, floor: key?.severityFloor ?? null };
      entries.push({
        ref, case: t.case, title: f.title, body: f.body, evidence: f.evidence ?? null, file: f.file, line: f.line ?? null, severity: f.severity,
        key: key === undefined ? null : { note: key.note, regions: key.regions },
      });
    }
  }
  entries.sort((a, b) => a.ref.localeCompare(b.ref));
  return { toConfirm: entries, map };
}

/** Writes to-confirm.json and confirm-map.json into the pass folder. Returns how many candidates there are. */
export function writeToConfirm(passDir: string, trials: ReviewTrialJson[], keys: Record<string, CaseKey>, salt?: string): number {
  const { toConfirm, map } = toConfirmFiles(trials, keys, salt);
  writeFileSync(join(passDir, TO_CONFIRM_FILE), `${JSON.stringify(toConfirm, null, 2)}\n`);
  writeFileSync(join(passDir, CONFIRM_MAP_FILE), `${JSON.stringify(map, null, 2)}\n`);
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
}
export interface ConfirmedPass { passDir: string; allowedIncomplete: boolean; incompleteReasons: string[]; cells: ConfirmedCell[] }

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
export function confirmSummary(passDir: string, verdicts: VerdictEntry[], opts: { allowIncomplete?: boolean } = {}): ConfirmedPass {
  const toConfirm = readJson<ToConfirm[]>(join(passDir, TO_CONFIRM_FILE));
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
    cells.push(cellFigures(name, trials, summary.incomplete, map, verdictOf));
  }
  if (reasons.length > 0 && opts.allowIncomplete !== true) throw new Error(`confirm: the pass is INCOMPLETE, so no figure is a result (pass allowIncomplete to see them anyway): ${reasons.join('; ')}`);
  for (const [ref, v] of verdictOf) if (map[ref]!.floor === null && v === 'bug') throw new Error(`confirm: ${ref} is a finding of a clean case; it cannot be the seeded bug`);
  const result: ConfirmedPass = { passDir, allowedIncomplete: reasons.length > 0, incompleteReasons: reasons, cells };
  for (const c of cells) {
    writeFileSync(join(passDir, c.cell, 'summary-confirmed.json'), `${JSON.stringify({ ...c, incompleteReasons: reasons }, null, 2)}\n`);
    writeFileSync(join(passDir, c.cell, 'summary-confirmed.md'), confirmedMarkdown({ ...result, cells: [c] }));
  }
  writeFileSync(join(passDir, 'summary-confirmed.json'), `${JSON.stringify(result, null, 2)}\n`);
  writeFileSync(join(passDir, 'summary-confirmed.md'), confirmedMarkdown(result));
  return result;
}

function cellFigures(name: string, trials: ReviewTrialJson[], incomplete: boolean, map: Record<string, MapEntry>, verdictOf: Map<string, Verdict>): ConfirmedCell {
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
    }
  }
  return {
    cell: name,
    incomplete,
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
  };
}

const plain = (s: string): string => s.replace(/%/g, ' percent');
const ofEach = (pairs: [number, number][]): string => pairs.map(([n, d]) => `${n} of ${d}`).join(', ');
const list = (xs: Disagreement[]): string[] => (xs.length === 0 ? ['none'] : xs.map((d) => `- ${d.case} trial ${d.trial}: ${d.id} (${d.severity}) ${plain(d.title)}`));

/** Each confirmed figure next to the keyword figure it replaces. Counts only; no percent sign anywhere. */
export function confirmedMarkdown(p: ConfirmedPass): string {
  const lines: string[] = [];
  if (p.allowedIncomplete) lines.push(`INCOMPLETE (shown because allowIncomplete was passed; no figure is a result): ${p.incompleteReasons.join('; ')}`, '');
  lines.push('# Review bench, confirmed', '', 'Each confirmed figure is from findings judged `bug` (the seeded bug), and has the keyword figure it replaces after "by words".', '');
  for (const c of p.cells) {
    const bugCases = c.cases.filter((k) => k.kind === 'bug').length;
    lines.push(`## ${c.cell}`, '');
    lines.push(`found per repeat, confirmed: ${ofEach(c.perRepeat.map((r) => [r.found, r.bugCases]))}; by words: ${ofEach(c.perRepeat.map((r) => [r.keywordFound, r.bugCases]))}`);
    lines.push(`found at or above the severity floor per repeat, confirmed: ${ofEach(c.perRepeat.map((r) => [r.foundAtFloor, r.bugCases]))}; by words: ${ofEach(c.perRepeat.map((r) => [r.keywordFoundAtFloor, r.bugCases]))}`);
    const every = c.cases.filter((k) => k.kind === 'bug' && k.trials > 0 && k.found === k.trials).length;
    const once = c.cases.filter((k) => k.kind === 'bug' && k.found > 0).length;
    lines.push(`confirmed found every time: ${every} of ${bugCases} cases; at least once: ${once}`);
    lines.push(`where a criterion covers the bug, confirmed: ${c.byCriteria.inCriteria.found} of ${c.byCriteria.inCriteria.runs} runs (by words: ${c.byCriteria.inCriteria.keywordFound}); outside every criterion: ${c.byCriteria.outside.found} of ${c.byCriteria.outside.runs} runs (by words: ${c.byCriteria.outside.keywordFound})`);
    const f = c.falseAlarms;
    lines.push(`false alarms on ${f.cleanRuns} clean runs, confirmed: ${f.confirmedHigh} high, ${f.confirmedMedium} medium; clean runs with one: ${f.confirmedRunsWithSerious} of ${f.cleanRuns} (by words: ${f.keywordHigh} high, ${f.keywordMedium} medium; ${f.keywordRunsWithSerious} runs)`);
    lines.push('', '| class | found, confirmed | found, by words |', '| --- | --- | --- |');
    for (const [k, v] of Object.entries(c.byClass)) lines.push(`| ${k} | ${v.found} of ${v.trials} | ${v.keywordFound} of ${v.trials} |`);
    lines.push('', '| case | class | found, confirmed | found, by words |', '| --- | --- | --- | --- |');
    for (const k of c.cases) if (k.kind === 'bug') lines.push(`| ${k.id} | ${k.class} | ${k.found} of ${k.trials} | ${k.keywordFound} of ${k.trials} |`);
    lines.push('', `set problem: a clean case has a real defect (${c.setProblems.length}):`, ...list(c.setProblems));
    lines.push('', `other real defects on bug cases (${c.otherReal.length}):`, ...list(c.otherReal));
    lines.push('', `keyword hit judged not the bug (${c.keywordHitJudgedNot.length}):`, ...list(c.keywordHitJudgedNot));
    lines.push('', `keyword near judged the bug (${c.keywordNearJudgedBug.length}):`, ...list(c.keywordNearJudgedBug), '');
  }
  return `${lines.join('\n')}\n`;
}
