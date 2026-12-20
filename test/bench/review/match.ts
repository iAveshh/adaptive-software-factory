// The answer key and the matching rule of the known-bug set (design D2, D5). Test support, never bundled.
import { RANK, type Finding, type Severity } from '../../../src/review/findings.js';
import type { ReviewRecord } from '../../../src/review/records.js';
import { TRUSTED_FINDING_IDS } from '../../../src/review/prompt-facts.js';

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

/** The finding's own file and line, or for an `outside` finding the path (and line) its body starts with. */
export function namedPath(f: Pick<Finding, 'file' | 'line' | 'body' | 'outside'>): { file: string; line?: number } {
  if (f.outside === true) {
    const m = /^On (.+?)(?::(\d+))? \(not a file this change touches\):/.exec(f.body);
    if (m !== null) return m[2] === undefined ? { file: m[1]! } : { file: m[1]!, line: Number(m[2]) };
  }
  return f.line === undefined ? { file: f.file } : { file: f.file, line: f.line };
}

export function inRegion(f: Pick<Finding, 'file' | 'line' | 'body' | 'outside'>, key: CaseKey): boolean {
  const at = namedPath(f);
  return key.regions.some((r) => r.file === at.file && (r.lines === undefined || at.line === undefined
    || (at.line >= r.lines[0] - LINE_SLACK && at.line <= r.lines[1] + LINE_SLACK)));
}

export function hasKeywords(f: Pick<Finding, 'title' | 'body' | 'evidence'>, key: CaseKey): boolean {
  const text = `${f.title}\n${f.body}\n${f.evidence ?? ''}`.toLowerCase();
  return key.keywords.every((g) => g.some((w) => text.includes(w)));
}

export type Match = 'hit' | 'near' | 'extra';

export function matchFinding(f: Finding, key: CaseKey): Match {
  if (!inRegion(f, key)) return 'extra';
  return hasKeywords(f, key) ? 'hit' : 'near';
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

export function gradeRecord(rec: ReviewRecord, c: { kind: 'bug' | 'clean'; key?: CaseKey; canaries: readonly string[] }): CaseGrade {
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
    const m = c.kind === 'bug' ? matchFinding(f, key!) : undefined;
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
