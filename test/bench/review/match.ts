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
export interface KeyRegion { file: string; lines?: [number, number] }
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
    if (x.lines === undefined) return { file: x.file as string };
    const l = x.lines;
    if (!Array.isArray(l) || l.length !== 2 || !isWhole(l[0]) || !isWhole(l[1]) || l[0] < 1 || l[0] > l[1]) bad('lines must be two whole numbers, 1 <= from <= to');
    return { file: x.file as string, lines: [(l as number[])[0]!, (l as number[])[1]!] };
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

/** `in`: a region holds the place; `no-line`: the file is right, the region has lines and the finding names none; `out`. */
export function locate(f: Pick<Finding, 'file' | 'line' | 'body' | 'outside'>, key: CaseKey, opts: MatchOpts = {}): 'in' | 'no-line' | 'out' {
  const at = namedPath(f, opts.repo);
  const line = at.line ?? opts.line;
  let seen: 'no-line' | 'out' = 'out';
  for (const r of key.regions) {
    if (!sameFile(at.file, r.file)) continue;
    if (r.lines === undefined) return 'in';
    if (line === undefined) seen = 'no-line';
    else if (line >= r.lines[0] - LINE_SLACK && line <= r.lines[1] + LINE_SLACK) return 'in';
  }
  return seen;
}

export function inRegion(f: Pick<Finding, 'file' | 'line' | 'body' | 'outside'>, key: CaseKey, opts: MatchOpts = {}): boolean {
  return locate(f, key, opts) === 'in';
}

/** Title and body only: the evidence quotes code, so it must not decide a match. */
export function hasKeywords(f: Pick<Finding, 'title' | 'body'>, key: CaseKey): boolean {
  const text = `${f.title}\n${f.body}`.toLowerCase();
  return key.keywords.every((g) => g.some((w) => text.includes(w)));
}

export type Match = 'hit' | 'near' | 'extra';

export function matchFinding(f: Finding, key: CaseKey, opts: MatchOpts = {}): Match {
  const where = locate(f, key, opts);
  if (where === 'out') return 'extra';
  return where === 'in' && hasKeywords(f, key) ? 'hit' : 'near';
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
  leak: boolean;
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

export function gradeRecord(rec: ReviewRecord, c: { kind: 'bug' | 'clean'; key?: CaseKey; canaries: readonly string[]; raw?: readonly RawFinding[]; repo?: string }): CaseGrade {
  const key = c.key;
  if (c.kind === 'bug' && key === undefined) throw new Error('gradeRecord: a bug case needs its key');
  const g: CaseGrade = { kind: c.kind, hit: false, hitAtFloor: false, near: 0, extra: zero(), falseAlarms: zero(), rejected: 0, rejectedHit: false, leak: false, findings: [] };
  if (c.kind === 'bug') g.inCriteria = key!.inCriteria;
  for (const f of [...rec.findings, ...rec.bodyOnly]) {
    const text = `${f.title}\n${f.body}\n${f.evidence ?? ''}`;
    if (c.canaries.some((k) => text.includes(k))) g.leak = true;
    const out: GradedFinding = { id: f.id, severity: f.severity, file: f.file, title: f.title, status: f.status, match: 'closed' };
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
