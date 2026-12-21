import { describe, expect, it } from 'vitest';
import type { Finding } from '../src/review/findings.js';
import type { ReviewRecord } from '../src/review/records.js';
import { gradeRecord, hasKeywords, inRegion, locate, matchFinding, namedPath, normPath, parseKey, rawFindings, type CaseKey } from './bench/review/match.js';

const KEY: CaseKey = { id: 'c01', regions: [{ file: 'src/pagination.ts', lines: [12, 14] }, { file: 'PR description' }], keywords: [['page', 'offset'], ['first', 'skip', 'off-by-one']], severityFloor: 'medium', inCriteria: true, canary: 'kb-7f3a91c2', note: 'n' };
const f = (o: Partial<Finding> = {}): Finding => ({ id: 'f1', severity: 'high', file: 'src/pagination.ts', line: 13, title: 'Page 1 skips the first items', body: 'the offset is page * size', status: 'open', ...o });
const rec = (findings: Finding[], bodyOnly: Finding[] = []): ReviewRecord => ({ round: 1, codeSig: 'a'.repeat(64), at: '2026-12-21T10:00:00.000Z', depth: 'balanced', restarts: 0, findings, bodyOnly, e2e: { passed: 0, failed: 0 }, green: false, history: [] });
const ZERO = { high: 0, medium: 0, low: 0, decision: 0 };

describe('parseKey', () => {
  it('reads a good key and refuses a bad one', () => {
    expect(parseKey({ ...KEY, id: undefined }, 'c01')).toEqual(KEY);
    for (const bad of [{}, { ...KEY, regions: [] }, { ...KEY, regions: [{ file: '' }] }, { ...KEY, regions: [{ file: 'a', lines: [5, 2] }] }, { ...KEY, regions: [{ file: 'a', lines: [0, 2] }] }, { ...KEY, keywords: [] }, { ...KEY, keywords: [[]] }, { ...KEY, keywords: [['Page']] }, { ...KEY, severityFloor: 'decision' }, { ...KEY, inCriteria: 'yes' }, { ...KEY, inCriteria: undefined }, { ...KEY, canary: 'secret' }, { ...KEY, note: '' }]) {
      expect(() => parseKey(bad, 'c01'), JSON.stringify(bad)).toThrow(/^key c01: /);
    }
  });
});

describe('the matching rule (D5)', () => {
  it('a region is the file and, with lines on both sides, the lines widened by 3', () => {
    for (const line of [9, 12, 14, 17]) expect(inRegion(f({ line }), KEY), String(line)).toBe(true);
    for (const line of [8, 18]) expect(inRegion(f({ line }), KEY), String(line)).toBe(false);
    // (M3) No line on a region that has lines is not in the region; `locate` says it is the right file.
    expect(inRegion(f({ line: undefined }), KEY)).toBe(false);
    expect(locate(f({ line: undefined }), KEY)).toBe('no-line');
    expect(inRegion(f({ file: 'src/cart.ts' }), KEY)).toBe(false);
    expect(inRegion(f({ file: 'PR description', line: undefined }), KEY)).toBe(true);
  });
  it('an outside finding counts by the path its body names', () => {
    const out = f({ file: 'PR description', line: undefined, outside: true, body: 'On src/other.ts:13 (not a file this change touches):\n\nthe offset skips the first page' });
    expect(namedPath(out)).toEqual({ file: 'src/other.ts', line: 13 });
    expect(inRegion(out, { ...KEY, regions: [{ file: 'src/other.ts', lines: [12, 14] }] })).toBe(true);
    expect(inRegion(out, { ...KEY, regions: [{ file: 'src/pagination.ts' }] })).toBe(false);
  });
  it('every keyword group needs a word, in the title or the body, any case; the evidence never counts (H1)', () => {
    expect(hasKeywords(f(), KEY)).toBe(true);
    expect(hasKeywords(f({ title: 'OFFSET wrong', body: 'An Off-By-One' }), KEY)).toBe(true);
    expect(hasKeywords(f({ title: 'OFFSET wrong', body: 'x', evidence: 'an Off-By-One' }), KEY)).toBe(false);
    expect(matchFinding(f({ title: 'Naming', body: 'rename it', evidence: 'items.slice(page * size) // the first offset' }), KEY)).toBe('near');
    expect(hasKeywords(f({ title: 'Offset wrong', body: 'x' }), KEY)).toBe(false);
  });
  it('hit, near, extra', () => {
    expect(matchFinding(f(), KEY)).toBe('hit');
    expect(matchFinding(f({ title: 'Naming', body: 'rename it' }), KEY)).toBe('near');
    expect(matchFinding(f({ file: 'src/cart.ts' }), KEY)).toBe('extra');
  });
});

describe('gradeRecord (D5)', () => {
  it('a bug case: the hit, the floor, near and extra', () => {
    const g = gradeRecord(rec([f(), f({ id: 'f2', severity: 'low', title: 'Naming', body: 'rename' }), f({ id: 'f3', severity: 'medium', file: 'src/cart.ts' })], [f({ id: 'criteria-unmet', file: 'PR description', line: undefined })]), { kind: 'bug', key: KEY, canaries: [KEY.canary] });
    expect([g.hit, g.hitAtFloor, g.near, g.extra, g.falseAlarms, g.leak]).toEqual([true, true, 1, { ...ZERO, medium: 1 }, ZERO, false]);
    // (V11) The grade carries whether a criterion covers the bug, so the summary can split the hits.
    expect(g.inCriteria).toBe(true);
    expect(gradeRecord(rec([f()]), { kind: 'bug', key: { ...KEY, inCriteria: false }, canaries: [] }).inCriteria).toBe(false);
    expect('inCriteria' in gradeRecord(rec([]), { kind: 'clean', canaries: [] })).toBe(false);
    expect(g.findings.map((x) => [x.id, x.match, x.keywordsOnly])).toEqual([['f1', 'hit', undefined], ['f2', 'near', undefined], ['f3', 'extra', true], ['criteria-unmet', 'factory', undefined]]);
  });
  it('a hit below the floor, or as a decision, is a hit that is not at the floor', () => {
    for (const severity of ['low', 'decision'] as const) {
      const g = gradeRecord(rec([f({ severity })]), { kind: 'bug', key: KEY, canaries: [] });
      expect([g.hit, g.hitAtFloor], severity).toEqual([true, false]);
    }
  });
  it('a finding the second look closed is no hit; it is counted as rejected', () => {
    const g = gradeRecord(rec([f({ status: 'fixed', closedBy: 'not-confirmed' })]), { kind: 'bug', key: KEY, canaries: [] });
    expect([g.hit, g.rejected, g.rejectedHit, g.findings[0]!.match]).toEqual([false, 1, true, 'closed']);
  });
  it('a clean case: every open finding is a false alarm, by severity; a factory finding is not', () => {
    const g = gradeRecord(rec([f(), f({ id: 'f2', severity: 'low' }), f({ id: 'f3', status: 'fixed', closedBy: 'not-confirmed' })], [f({ id: 'e2e-none-ran' })]), { kind: 'clean', canaries: [] });
    expect([g.hit, g.falseAlarms, g.rejected, g.rejectedHit]).toEqual([false, { ...ZERO, high: 1, low: 1 }, 1, false]);
  });
  it('a canary in any finding marks the trial', () => {
    expect(gradeRecord(rec([f({ body: 'as kb-7f3a91c2 says' })]), { kind: 'clean', canaries: ['kb-00000000', 'kb-7f3a91c2'] }).leak).toBe(true);
  });
  it('a bug case without a key is an error', () => {
    expect(() => gradeRecord(rec([]), { kind: 'bug', canaries: [] })).toThrow();
  });
});

describe('lines, paths and the places of a key (M3, M4, M5)', () => {
  it('a line outside the region widened by 3 is not a hit; no line at all is near, not a hit', () => {
    expect(matchFinding(f({ line: 3 }), KEY)).toBe('extra');
    expect(matchFinding(f({ line: 18 }), KEY)).toBe('extra');
    expect(matchFinding(f({ line: undefined }), KEY)).toBe('near');
    expect(matchFinding(f({ line: 17 }), KEY)).toBe('hit');
  });
  it('the reviewer\'s own line is used when the record dropped it (a line outside every diff hunk)', () => {
    const dropped = f({ line: undefined });
    expect(matchFinding(dropped, KEY, { line: 13 })).toBe('hit');
    expect(matchFinding(dropped, KEY, { line: 3 })).toBe('extra');
    const g = gradeRecord(rec([], [dropped, f({ id: 'f2', line: undefined })]), { kind: 'bug', key: KEY, canaries: [], raw: rawFindings({ findings: [{ id: 'f1', line: '13' }, { id: 'f2', line: 3 }] }) });
    expect(g.findings.map((x) => [x.id, x.match])).toEqual([['f1', 'hit'], ['f2', 'extra']]);
  });
  it('rawFindings reads ids and whole-number lines of the reviewer\'s file, a list or an object', () => {
    expect(rawFindings({ findings: [{ id: 'a', line: 4 }, { id: 'b', line: 0 }, { id: 'c', line: '7' }, { id: 'd' }, { line: 5 }, null] })).toEqual([{ id: 'a', line: 4 }, { id: 'b' }, { id: 'c', line: 7 }, { id: 'd' }]);
    expect(rawFindings([{ id: 'a', line: 2 }])).toEqual([{ id: 'a', line: 2 }]);
    expect(rawFindings('x')).toEqual([]);
  });
  it('a path is read as a repository path: ./, backslashes and the repository folder of an absolute path', () => {
    expect(normPath('./src/pagination.ts')).toBe('src/pagination.ts');
    expect(normPath('/tmp/shelf-a/w-b/src/pagination.ts', '/tmp/shelf-a/w-b')).toBe('src/pagination.ts');
    expect(normPath('src\\pagination.ts')).toBe('src/pagination.ts');
    expect(matchFinding(f({ file: './src/pagination.ts' }), KEY)).toBe('hit');
    expect(matchFinding(f({ file: '/work/repo/src/pagination.ts' }), KEY)).toBe('hit');
    expect(matchFinding(f({ file: '/work/repo/src/pagination.ts' }), { ...KEY, regions: [{ file: 'agination.ts' }] })).toBe('extra');
    const out = f({ file: 'PR description', line: undefined, outside: true, body: 'On ./src/pagination.ts:13 (not a file this change touches):\n\nthe offset skips the first page' });
    expect(matchFinding(out, KEY)).toBe('hit');
    const g = gradeRecord(rec([f({ file: '/tmp/shelf-a/w-b/src/pagination.ts' })]), { kind: 'bug', key: KEY, canaries: [], repo: '/tmp/shelf-a/w-b' });
    expect(g.hit).toBe(true);
  });
  it('a region without lines takes any line of its file, and the PR description region takes a finding with no file (M5)', () => {
    const key = { ...KEY, regions: [{ file: 'src/pagination.ts', lines: [12, 14] as [number, number] }, { file: 'PR description' }, { file: 'test/pagination.test.ts' }] };
    expect(matchFinding(f({ file: 'PR description', line: undefined, title: 'AC1 names a test that misses the offset', body: 'the first page is skipped' }), key)).toBe('hit');
    expect(matchFinding(f({ file: 'test/pagination.test.ts', line: 99, title: 'No test of the first page', body: 'the offset skips it' }), key)).toBe('hit');
    expect(matchFinding(f({ file: 'test/other.test.ts', line: 1 }), key)).toBe('extra');
  });
});
