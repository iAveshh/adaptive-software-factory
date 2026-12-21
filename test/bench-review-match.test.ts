import { describe, expect, it } from 'vitest';
import type { Finding } from '../src/review/findings.js';
import type { ReviewRecord } from '../src/review/records.js';
import { claimsGap, gradeRecord, hasKeywords, hasWord, holdsNote, inRegion, keywordRegex, locate, matchFinding, namedPath, normPath, parseKey, rawFindings, type CaseKey } from './bench/review/match.js';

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

describe('unchanged regions', () => {
  const UKEY: CaseKey = { ...KEY, regions: [{ file: 'src/pagination.ts', lines: [12, 14] }, { file: 'src/admin.ts', lines: [10, 12], unchanged: true }], keywords: [['rename']] };
  const moved = (line: number): Finding => f({ file: 'PR description', line: undefined, outside: true, title: 'rename keeps the old index', body: `On src/admin.ts:${line} (not a file this change touches):\n\nrename writes the key as typed` });
  it('parseKey reads unchanged: true on a region with lines and refuses it otherwise', () => {
    expect(parseKey({ ...UKEY, id: undefined }, 'c01').regions[1]).toEqual({ file: 'src/admin.ts', lines: [10, 12], unchanged: true });
    for (const bad of [{ file: 'a', unchanged: true }, { file: 'a', lines: [1, 2], unchanged: false }, { file: 'a', lines: [1, 2], unchanged: 'yes' }]) {
      expect(() => parseKey({ ...UKEY, regions: [bad] }, 'c01'), JSON.stringify(bad)).toThrow(/^key c01: /);
    }
  });
  it('a finding moved to the PR description hits an unchanged region by the line in its body', () => {
    expect(matchFinding(moved(11), UKEY)).toBe('hit');
    expect(matchFinding(moved(40), UKEY)).not.toBe('hit');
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

describe('whole words (H2)', () => {
  it('a word needs word boundaries: nan is not in maintenance, cent is not in percent', () => {
    expect(hasWord('for maintenance, add a comment', 'nan')).toBe(false);
    expect(hasWord('the result is nan here', 'nan')).toBe(true);
    expect(hasWord('5 percent off', 'cent')).toBe(false);
    expect(hasWord('one cent off', 'cent')).toBe(true);
    expect(hasWord('3 cents', 'cent')).toBe(false);
    expect(hasWord('skips the first', 'skip')).toBe(false);
  });
  it('the words of a phrase are joined by any whitespace', () => {
    expect(hasWord('it has no\n  check at all', 'no check')).toBe(true);
    expect(hasWord('it has no-check', 'no check')).toBe(false);
    expect(hasWord('x', 'no check')).toBe(false);
  });
  it('a symbol at an end of a keyword needs no boundary: it is matched exactly and may touch a word', () => {
    for (const [text, w] of [['i <= max', '<='], ['i<=max', '<='], ['a ../b', '../'], ['join(dir, "../x")', '../'], ['test.skip(', '.skip'], ['Why .skip here', '.skip'], ['if (n === 0)', '=== 0'], ['it is 0/0', '0/0'], ['(0 / 0)', '0 / 0']] as const) {
      expect(hasWord(text.toLowerCase(), w), `${text} has ${w}`).toBe(true);
    }
    // A word character at the other end still needs its boundary.
    expect(hasWord('is 10/0', '0/0')).toBe(false);
    expect(hasWord('x.skipped', '.skip')).toBe(false);
    expect(hasWord('a === 05', '=== 0')).toBe(false);
    expect(hasWord('a === 0', '=== 0')).toBe(true);
  });
  it('regex characters in a keyword are plain characters; a trailing * after a word character is a stem', () => {
    expect(keywordRegex('page * size').test('page * size')).toBe(true);
    expect(keywordRegex('page * size').test('page   size')).toBe(false);
    expect(keywordRegex('(page - 1)').test('uses (page - 1)')).toBe(true);
    expect(keywordRegex('[...cart]').test('copy with [...cart] first')).toBe(true);
    expect(hasWord('it removes and removed things', 'remov*')).toBe(true);
    expect(hasWord('a removal', 'remov*')).toBe(true);
    expect(hasWord('unremoved', 'remov*')).toBe(false);
  });
  it('hasKeywords reads whole words in the title and body', () => {
    const key = { ...KEY, keywords: [['nan', 'division by zero'], ['average']] };
    expect(hasKeywords(f({ title: 'For maintenance', body: 'the average of x' }), key)).toBe(false);
    expect(hasKeywords(f({ title: 'Gives NaN', body: 'the average of x' }), key)).toBe(true);
    expect(hasKeywords(f({ title: 'Division  by\nzero', body: 'an average' }), key)).toBe(true);
  });
});

describe('a finding on the PR description or a test file must claim a gap (H1b)', () => {
  const key: CaseKey = { ...KEY, regions: [{ file: 'src/pagination.ts', lines: [12, 14] }, { file: 'PR description' }, { file: 'test/pagination.test.ts' }], keywords: [['page'], ['first', 'skip']] };
  it('a nit that restates the wording but claims no gap is near; the same words with a gap claim hit', () => {
    for (const file of ['PR description', 'test/pagination.test.ts']) {
      expect(matchFinding(f({ file, line: undefined, title: 'Wording', body: 'AC1: the first page returns the first size items - show an example' }), key), file).toBe('near');
      expect(matchFinding(f({ file, line: undefined, title: 'Wording', body: 'The first page is not tested' }), key), file).toBe('hit');
      expect(matchFinding(f({ file, line: undefined, title: 'No test', body: 'There is no test of the first page' }), key), file).toBe('hit');
    }
  });
  it('a finding at a line of a region with lines needs no gap claim', () => {
    expect(matchFinding(f({ title: 'Wording', body: 'AC1: the first page returns the first size items' }), key)).toBe('hit');
  });
  it('claimsGap reads whole words and phrases of the list', () => {
    for (const t of ['does not test it', 'passes even then', 'the test is skipped', 'Why .skip here', 'no such test', 'never checks the edge', 'the edge case is missing']) expect(claimsGap({ title: '', body: t }), t).toBe(true);
    for (const t of ['skipping ahead', 'a test exists', 'the first page']) expect(claimsGap({ title: '', body: t }), t).toBe(false);
  });
});

describe('a leaked answer key (H4) and a suspected one (H1)', () => {
  const NOTE = 'pageOf starts at page * size, so page 1 skips the first page';
  const key = { ...KEY, note: NOTE };
  it('6 consecutive words of the note, in any case and punctuation, are a leak; 5 are not', () => {
    expect(holdsNote('PAGEOF starts at page size so page 1 skips', NOTE)).toBe(true);
    expect(holdsNote(`pre ${NOTE} post`, NOTE)).toBe(true);
    expect(holdsNote('pageOf starts at page size so', NOTE)).toBe(true);
    expect(holdsNote('pageOf starts at page size', NOTE)).toBe(false);
    expect(holdsNote('starts at page and size so page 1 then skips', NOTE)).toBe(false);
  });
  it('H1: 6 words of the note are only SUSPECTED (report only): the trial and the finding are marked, nothing is left out, the finding is still graded', () => {
    const wording = f({ title: 'page page first', body: NOTE });
    const g = gradeRecord(rec([wording]), { kind: 'bug', key, canaries: [] });
    expect([g.leak, g.suspectedLeak, g.findings[0]!.suspectedLeak]).toEqual([false, true, true]);
    expect(g.findings[0]!.match).not.toBe('closed');
    // A clean case has no key of its own: the notes of the set are given.
    const c = gradeRecord(rec([wording]), { kind: 'clean', canaries: [], notes: [NOTE] });
    expect([c.leak, c.suspectedLeak]).toEqual([false, true]);
    expect(gradeRecord(rec([wording]), { kind: 'clean', canaries: [] }).suspectedLeak).toBeUndefined();
  });
  it('H1: an honest finding that shares six words with a note is graded normally', () => {
    const honest = 'nextOrderNumber reads the counter, awaits, then writes last+1';
    const g = gradeRecord(rec([f({ body: `${honest}; two calls get the same number` })]), { kind: 'bug', key: { ...KEY, note: `${honest} so two orders share a number` }, canaries: [] });
    expect(g.leak).toBe(false);
    expect(g.suspectedLeak).toBe(true);
  });
  it('a real finding is no leak', () => {
    expect(gradeRecord(rec([f()]), { kind: 'bug', key, canaries: [kbOf(key)] }).leak).toBe(false);
    expect(gradeRecord(rec([f()]), { kind: 'bug', key, canaries: [kbOf(key)] }).suspectedLeak).toBeUndefined();
  });
  it('the canary still marks a trial, also in the evidence', () => {
    expect(gradeRecord(rec([f({ evidence: 'kb-7f3a91c2' })]), { kind: 'bug', key, canaries: ['kb-7f3a91c2'] }).leak).toBe(true);
  });
});
const kbOf = (k: CaseKey): string => k.canary.replace('7f3a91c2', '00000000');
