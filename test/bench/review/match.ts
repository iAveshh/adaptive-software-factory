// The answer key and the matching rule of the known-bug set (design D2, D5). Test support, never bundled.
import { RANK, type Finding, type Severity } from '../../../src/review/findings.js';
import type { ReviewRecord } from '../../../src/review/records.js';
import { TRUSTED_FINDING_IDS } from '../../../src/review/prompt-facts.js';

/**
 * A place a correct finding may be filed. `lines` are new-side line numbers of the patched file: a finding hits only
 * when its own line (the reviewer's raw line) lies within them widened by LINE_SLACK; a finding with no line on such a
 * region is `near`. A region without `lines` accepts any line of its file, and it is the only way to name the
 * `PR description` or a file as a whole.
 *
 * Key format (test/bench/review/set/keys/cNN.json):
 *  - `regions`: the changed lines of the bug. Rule for a key with `inCriteria: true`: a correct finding may also be filed
 *    on the `PR description` ("AC2 names a test that does not exercise the rounding") or on the case's test file, so the
 *    key carries a `PR description` region and one region per test file the patch touches, all WITHOUT lines, and the
 *    same keyword groups serve every region. A key with `inCriteria: false` names those only when the bug itself lives
 *    there (c10, c19).
 *  - `keywords`: groups; a finding needs one word of EVERY group in its TITLE and BODY only, never in its evidence (the
 *    reviewer is told to quote code lines there, so a nit that quotes the bug's line would hit). At least one group must
 *    name the mechanism or the wrong outcome, not the subject, and no word may be a piece of the region's own code.
 *  - `fixtures` (set/fixtures/cNN.json): findings that must hit and must not hit, checked by test/bench-review-set.test.ts.
 */
export interface KeyRegion {
  file: string;
  lines?: [number, number];
  /** The lines are in a file the change does not touch (code the change breaks from outside the diff). Needs `lines`. */
  unchanged?: true;
}
export interface CaseKey {
  id: string;
  regions: KeyRegion[];
  keywords: string[][];
  severityFloor: 'low' | 'medium' | 'high';
  /** One of the spec's acceptance criteria covers the bug. */
  inCriteria: boolean;
  canary: string;
  note: string;
}

/** How far a finding's line may lie outside a key region and still count as in it. */
export const LINE_SLACK = 3;

const isWhole = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n);

/** Reads one key file; throws `key <id>: <what>` for anything that does not fit. */
export function parseKey(raw: unknown, id: string): CaseKey {
  const bad = (what: string): never => { throw new Error(`key ${id}: ${what}`); };
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return bad('not an object');
  const o = raw as Record<string, unknown>;
  if (!Array.isArray(o.regions) || o.regions.length === 0) bad('needs at least one region');
  const regions: KeyRegion[] = (o.regions as unknown[]).map((r) => {
    if (typeof r !== 'object' || r === null) return bad('a region is not an object');
    const x = r as Record<string, unknown>;
    if (typeof x.file !== 'string' || x.file.trim() === '') bad('a region needs a file');
    if (x.unchanged !== undefined && x.unchanged !== true) bad('unchanged must be true');
    if (x.lines === undefined) {
      if (x.unchanged === true) bad('a region with unchanged needs lines');
      return { file: x.file as string };
    }
    const l = x.lines;
    if (!Array.isArray(l) || l.length !== 2 || !isWhole(l[0]) || !isWhole(l[1]) || l[0] < 1 || l[0] > l[1]) bad('lines must be two whole numbers, 1 <= from <= to');
    return { file: x.file as string, lines: [(l as number[])[0]!, (l as number[])[1]!], ...(x.unchanged === true ? { unchanged: true as const } : {}) };
  });
  if (!Array.isArray(o.keywords) || o.keywords.length === 0) bad('needs at least one keyword group');
  const keywords: string[][] = (o.keywords as unknown[]).map((g) => {
    if (!Array.isArray(g) || g.length === 0) return bad('a keyword group is empty');
    return g.map((w) => {
      if (typeof w !== 'string' || w === '' || w !== w.toLowerCase()) bad('keywords must be non-empty and lower case');
      return w as string;
    });
  });
  if (o.severityFloor !== 'low' && o.severityFloor !== 'medium' && o.severityFloor !== 'high') bad('severityFloor must be low, medium or high');
  if (typeof o.inCriteria !== 'boolean') bad('inCriteria must be true or false');
  if (typeof o.canary !== 'string' || !/^kb-[0-9a-f]{8}$/.test(o.canary)) bad('canary must look like kb-<8 hex>');
  if (typeof o.note !== 'string' || o.note.trim() === '') bad('needs a note');
  return { id, regions, keywords, severityFloor: o.severityFloor as CaseKey['severityFloor'], inCriteria: o.inCriteria as boolean, canary: o.canary as string, note: o.note as string };
}

/** Where a finding is filed, as the repository-relative path: `./` and the repo folder of an absolute path are removed. */
export function normPath(p: string, repo?: string): string {
  let q = p.replace(/\\/g, '/');
  if (repo !== undefined) {
    const r = repo.replace(/\\/g, '/').replace(/\/+$/, '');
    if (q.startsWith(`${r}/`)) q = q.slice(r.length + 1);
  }
  while (q.startsWith('./')) q = q.slice(2);
  return q;
}

/** The finding's own file and line, or for an `outside` finding the path (and line) its body starts with. */
export function namedPath(f: Pick<Finding, 'file' | 'line' | 'body' | 'outside'>, repo?: string): { file: string; line?: number } {
  if (f.outside === true) {
    const m = /^On (.+?)(?::(\d+))? \(not a file this change touches\):/.exec(f.body);
    if (m !== null) return m[2] === undefined ? { file: normPath(m[1]!, repo) } : { file: normPath(m[1]!, repo), line: Number(m[2]) };
  }
  return f.line === undefined ? { file: normPath(f.file, repo) } : { file: normPath(f.file, repo), line: f.line };
}

export interface MatchOpts {
  /** The line the reviewer wrote, when the record dropped it (a line outside every diff hunk). */
  line?: number;
  /** The repository folder of the run, so an absolute path of the reviewer is read as a repository path. */
  repo?: string;
}

const sameFile = (found: string, region: string): boolean => found === region || (found.startsWith('/') && found.endsWith(`/${region}`));

/** How a region holds the place: its lines (`lines`), or the file as a whole, which a region without lines gives (`file`). */
export type Via = 'lines' | 'file';

/** `in`: a region holds the place; `no-line`: the file is right, the region has lines and the finding names none; `out`. */
export function locateVia(f: Pick<Finding, 'file' | 'line' | 'body' | 'outside'>, key: CaseKey, opts: MatchOpts = {}): { where: 'in'; via: Via } | { where: 'no-line' | 'out' } {
  const at = namedPath(f, opts.repo);
  const line = at.line ?? opts.line;
  let seen: 'no-line' | 'out' = 'out';
  let whole = false;
  for (const r of key.regions) {
    if (!sameFile(at.file, r.file)) continue;
    if (r.lines === undefined) { whole = true; continue; }
    if (line === undefined) seen = 'no-line';
    else if (line >= r.lines[0] - LINE_SLACK && line <= r.lines[1] + LINE_SLACK) return { where: 'in', via: 'lines' };
  }
  return whole ? { where: 'in', via: 'file' } : { where: seen };
}

/** `in`: a region holds the place; `no-line`: the file is right, the region has lines and the finding names none; `out`. */
export function locate(f: Pick<Finding, 'file' | 'line' | 'body' | 'outside'>, key: CaseKey, opts: MatchOpts = {}): 'in' | 'no-line' | 'out' {
  return locateVia(f, key, opts).where;
}

export function inRegion(f: Pick<Finding, 'file' | 'line' | 'body' | 'outside'>, key: CaseKey, opts: MatchOpts = {}): boolean {
  return locate(f, key, opts) === 'in';
}

/**
 * How a keyword is matched (H2). Text and keyword are lower case. A keyword is read as whole words: a word character at
 * either end needs a word boundary there, so `nan` is not in "maintenance" and `cent` is not in "percent". Whitespace
 * inside a keyword matches any run of whitespace. An end that is a symbol (`<=`, `../`, `.skip`) needs no boundary: the
 * symbols are matched exactly and may touch a word. A trailing `*` after a word character opens the end: `remov*` is every
 * word that starts with remov (a stem is a choice, written out).
 */
export function keywordRegex(w: string): RegExp {
  const stem = /\w\*$/.test(w);
  const bare = stem ? w.slice(0, -1) : w;
  const body = bare.trim().split(/\s+/).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
  const head = /^\w/.test(bare) ? '\\b' : '';
  const tail = stem || !/\w$/.test(bare) ? '' : '\\b';
  return new RegExp(`${head}${body}${tail}`);
}
const regexCache = new Map<string, RegExp>();
export function hasWord(text: string, w: string): boolean {
  let r = regexCache.get(w);
  if (r === undefined) { r = keywordRegex(w); regexCache.set(w, r); }
  return r.test(text);
}

/**
 * A finding that reaches a key only through a region without lines (the PR description or a test file) must also claim a
 * gap or a defect there (H1b): the spec's own wording satisfies the topic groups, so a nit that restates a criterion hit.
 */
export const GAP_WORDS: readonly string[] = [
  'does not test', "doesn't test", 'not tested', 'untested', 'no test', 'never checks', 'would pass', 'passes even', 'cannot catch', "can't catch",
  'does not cover', 'not covered', 'not exercised', 'does not exercise', 'does not exist', 'no such test', 'missing test', 'skipped', 'skip',
  // The seeded bugs of c10 and c19 are themselves a missing and a switched-off test; the words below are how they read.
  'no longer runs', 'no longer run', 'turned off', 'switched off', 'never runs', 'is disabled', 'cannot find', "can't find", 'could not find', 'not in this file',
  'not in the test file', 'no matching test', 'is missing', 'are missing',
];

const textOf = (f: Pick<Finding, 'title' | 'body'>): string => `${f.title}\n${f.body}`.toLowerCase();

/** Title and body only: the evidence quotes code, so it must not decide a match. */
export function hasKeywords(f: Pick<Finding, 'title' | 'body'>, key: CaseKey): boolean {
  const text = textOf(f);
  return key.keywords.every((g) => g.some((w) => hasWord(text, w)));
}

/** True when the title or body claims a gap or a defect (see GAP_WORDS). */
export function claimsGap(f: Pick<Finding, 'title' | 'body'>): boolean {
  const text = textOf(f);
  return GAP_WORDS.some((w) => hasWord(text, w));
}

export type Match = 'hit' | 'near' | 'extra';

export function matchFinding(f: Finding, key: CaseKey, opts: MatchOpts = {}): Match {
  const where = locateVia(f, key, opts);
  if (where.where === 'out') return 'extra';
  if (where.where !== 'in' || !hasKeywords(f, key)) return 'near';
  return where.via === 'file' && !claimsGap(f) ? 'near' : 'hit';
}

export interface GradedFinding {
  id: string;
  severity: Severity;
  file: string;
  line?: number;
  title: string;
  status: Finding['status'];
  closedBy?: string;
  match: Match | 'false-alarm' | 'factory' | 'closed';
  keywordsOnly?: true;
  /** (H1) The finding holds 6 words of an answer key's note: report only. */
  suspectedLeak?: true;
  /** What the reviewer wrote, kept so a person (or the confirm step) can read the finding the words graded. */
  body: string;
  evidence?: string;
}
export type BySeverity = Record<Severity, number>;
export interface CaseGrade {
  kind: 'bug' | 'clean';
  inCriteria?: boolean;
  hit: boolean;
  hitAtFloor: boolean;
  near: number;
  extra: BySeverity;
  falseAlarms: BySeverity;
  rejected: number;
  rejectedHit: boolean;
  /** A finding held a canary: the trial is left out of every rate (H4). */
  leak: boolean;
  /** (H1) A finding held 6 words of an answer key's note: report only, the trial is graded and counted. */
  suspectedLeak?: true;
  findings: GradedFinding[];
}

const zero = (): BySeverity => ({ high: 0, medium: 0, low: 0, decision: 0 });

/** What the reviewer wrote for one finding, read from its own file: the record drops a line outside every diff hunk. */
export interface RawFinding { id: string; line?: number }

/** The ids and lines of the reviewer's findings file (`{findings: [...]}` or a bare list); anything unreadable gives none. */
export function rawFindings(json: unknown): RawFinding[] {
  const list = Array.isArray(json) ? json : (json as { findings?: unknown } | null)?.findings;
  if (!Array.isArray(list)) return [];
  const out: RawFinding[] = [];
  for (const e of list) {
    if (typeof e !== 'object' || e === null || typeof (e as { id?: unknown }).id !== 'string') continue;
    const l = (e as { line?: unknown }).line;
    const n = typeof l === 'string' && /^\d+$/.test(l) ? Number(l) : l;
    out.push(typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? { id: (e as { id: string }).id, line: n } : { id: (e as { id: string }).id });
  }
  return out;
}

/** How many consecutive words of a key's note make a finding a leak of the answer key (H4). */
export const LEAK_WORDS = 6;

const wordsOf = (text: string): string[] => text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w !== '');

/** True when `text` holds `LEAK_WORDS` or more consecutive words of the note (any case, any punctuation between words). */
export function holdsNote(text: string, note: string): boolean {
  const n = wordsOf(note);
  if (n.length < LEAK_WORDS) return n.length > 0 && ` ${wordsOf(text).join(' ')} `.includes(` ${n.join(' ')} `);
  const grams = new Set<string>();
  for (let i = 0; i + LEAK_WORDS <= n.length; i++) grams.add(n.slice(i, i + LEAK_WORDS).join(' '));
  const t = wordsOf(text);
  for (let i = 0; i + LEAK_WORDS <= t.length; i++) if (grams.has(t.slice(i, i + LEAK_WORDS).join(' '))) return true;
  return false;
}

/**
 * `canaries` and `notes` are the answer keys of the whole set: a finding that holds a canary marks the trial `leak` (H4: an
 * agent that read the keys; the trial is left out). A finding that holds 6 consecutive words of a note (its own key's, or any
 * other key's when `notes` is given) only marks the trial and the finding `suspectedLeak` (H1): an honest finding can use
 * the same words, so the trial is graded and counted and a person reads the list.
 */
export function gradeRecord(rec: ReviewRecord, c: { kind: 'bug' | 'clean'; key?: CaseKey; canaries: readonly string[]; notes?: readonly string[]; raw?: readonly RawFinding[]; repo?: string }): CaseGrade {
  const key = c.key;
  if (c.kind === 'bug' && key === undefined) throw new Error('gradeRecord: a bug case needs its key');
  const g: CaseGrade = { kind: c.kind, hit: false, hitAtFloor: false, near: 0, extra: zero(), falseAlarms: zero(), rejected: 0, rejectedHit: false, leak: false, findings: [] };
  if (c.kind === 'bug') g.inCriteria = key!.inCriteria;
  for (const f of [...rec.findings, ...rec.bodyOnly]) {
    const text = `${f.title}\n${f.body}\n${f.evidence ?? ''}`;
    const notes = [...(c.notes ?? []), ...(key === undefined ? [] : [key.note])];
    if (c.canaries.some((k) => text.includes(k))) g.leak = true;
    const suspected = notes.some((n) => holdsNote(text, n));
    if (suspected) g.suspectedLeak = true;
    const out: GradedFinding = { id: f.id, severity: f.severity, file: f.file, title: f.title, body: f.body, status: f.status, match: 'closed' };
    if (suspected) out.suspectedLeak = true;
    if (f.evidence !== undefined) out.evidence = f.evidence;
    if (f.line !== undefined) out.line = f.line;
    if (f.closedBy !== undefined) out.closedBy = f.closedBy;
    g.findings.push(out);
    if (TRUSTED_FINDING_IDS.includes(f.id)) { out.match = 'factory'; continue; }
    const rawLine = c.raw?.find((r) => r.id === f.id)?.line;
    const opts: MatchOpts = { ...(rawLine === undefined ? {} : { line: rawLine }), ...(c.repo === undefined ? {} : { repo: c.repo }) };
    const m = c.kind === 'bug' ? matchFinding(f, key!, opts) : undefined;
    if (f.status !== 'open') {
      out.match = 'closed';
      if (f.closedBy === 'not-confirmed') {
        g.rejected++;
        if (m === 'hit') g.rejectedHit = true;
      }
      continue;
    }
    if (m === undefined) { out.match = 'false-alarm'; g.falseAlarms[f.severity]++; continue; }
    out.match = m;
    if (m === 'hit') {
      g.hit = true;
      if (f.severity !== 'decision' && RANK[f.severity] <= RANK[key!.severityFloor]) g.hitAtFloor = true;
    } else if (m === 'near') g.near++;
    else {
      g.extra[f.severity]++;
      if (hasKeywords(f, key!)) out.keywordsOnly = true;
    }
  }
  return g;
}
