import { describe, expect, it } from 'vitest';
import {
  applyDroppedFinding, clean, cleanSuggestion, counts, fingerprint, hunksFromDiff, isGreen, MAX_FINDINGS, noProgress, stripInvisible, validateFindings, type Finding,
} from '../src/review/findings.js';
import { parseCriteria } from '../src/review/criteria.js';

const ctx = { changedFiles: ['src/a.ts', 'src/b.ts'], hunks: { 'src/a.ts': [[10, 20]] as [number, number][] } };
const raw = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'f1', severity: 'medium', file: 'src/a.ts', line: 12, title: 'Off by one', body: 'The loop skips the last item.', ...over,
});
const f = (over: Partial<Finding> = {}): Finding => ({
  id: 'f1', severity: 'medium', file: 'src/a.ts', line: 12, title: 'Off by one', body: 'b', status: 'open', ...over,
});

describe('validateFindings', () => {
  it('keeps a finding whose line is inside a hunk of its file', () => {
    const out = validateFindings([raw()], ctx);
    expect(out.findings).toHaveLength(1);
    expect(out.findings[0]).toMatchObject({ file: 'src/a.ts', line: 12, status: 'open' });
    expect(out.bodyOnly).toEqual([]);
    expect(out.dropped).toBe(0);
  });

  it('moves a finding whose line is outside every hunk to the body, without its line', () => {
    const out = validateFindings([raw({ line: 50 })], ctx);
    expect(out.findings).toEqual([]);
    expect(out.bodyOnly).toHaveLength(1);
    expect(out.bodyOnly[0]!.line).toBeUndefined();
    expect('line' in out.bodyOnly[0]!).toBe(false);
  });

  it('keeps a finding on a file outside the change on the PR description, the named path first in its body', () => {
    const out = validateFindings([raw({ file: 'src/other.ts', title: 'Breaks a caller' }), raw({ id: 'f2', file: 'PR description', line: undefined, title: 'Other' })], ctx);
    expect(out.dropped).toBe(0);
    expect(out.findings).toEqual([]);
    expect(out.bodyOnly.map((x) => x.file)).toEqual(['PR description', 'PR description']);
    expect(out.bodyOnly[0]).toMatchObject({ id: 'f1', severity: 'medium', status: 'open' });
    expect(out.bodyOnly[0]!.body.startsWith('On src/other.ts:12 (not a file this change touches):\n\n')).toBe(true);
    expect('line' in out.bodyOnly[0]!).toBe(false);
  });

  it('a High on an unchanged file keeps the round from being green (never silenced)', () => {
    const out = validateFindings([raw({ file: './src/a.ts' })], ctx);
    expect(out.bodyOnly).toHaveLength(1);
    expect(isGreen([...out.findings, ...out.bodyOnly], new Set())).toBe(false);
  });

  it('a named path outside the change is shown safely: one line, no mention, `<` escaped, capped', () => {
    const out = validateFindings([raw({ file: `@team/<x>\n${'p'.repeat(400)}`, line: undefined })], ctx);
    const body = out.bodyOnly[0]!.body;
    const first = body.split('\n', 1)[0]!;
    expect(first).not.toMatch(/(^|[^\u200b])@team/);
    expect(first).not.toContain('<x>');
    expect(first.length).toBeLessThan(400);
  });

  it('takes at most 50 findings; the rest are dropped and counted', () => {
    const list = Array.from({ length: 53 }, (_, i) => raw({ id: `f${i}`, title: `t${i}` }));
    const out = validateFindings([raw({ id: 'bad', severity: 'critical' }), ...list], ctx);
    expect(MAX_FINDINGS).toBe(50);
    expect(out.findings.length + out.bodyOnly.length).toBe(50);
    expect(out.findings.at(-1)!.id).toBe('f49');
    expect(out.dropped).toBe(4);
  });

  it('drops entries that do not match the schema', () => {
    const out = validateFindings([raw({ severity: 'critical' }), raw({ id: 'f2', title: 5 }), 'nope', raw({ id: 'f3', title: 'Ok' })], ctx);
    expect(out.dropped).toBe(3);
    expect(out.findings.map((x) => x.id)).toEqual(['f3']);
  });

  it('accepts an object with a findings array, and nothing else', () => {
    expect(validateFindings({ findings: [raw()] }, ctx).findings).toHaveLength(1);
    expect(validateFindings('garbage', ctx)).toEqual({ findings: [], bodyOnly: [], dropped: 0 });
  });

  it('caps title, body and suggestion lengths', () => {
    const out = validateFindings([raw({ title: 'x'.repeat(300), body: 'y'.repeat(5000), suggestion: 'z'.repeat(9000) })], ctx);
    expect(out.findings[0]!.title).toHaveLength(120);
    expect(out.findings[0]!.body).toHaveLength(2000);
    expect(out.findings[0]!.suggestion).toHaveLength(4000);
  });

  it('defangs closing keywords, mentions and HTML, and scrubs secrets', () => {
    const out = validateFindings([raw({ title: 'Fixes #12 @alice <b>', body: 'token ghp_abcdefghijklmnopqrstuvwxyz' })], ctx);
    const t = out.findings[0]!.title;
    expect(t).not.toMatch(/\bfixes\b/i);
    expect(t).not.toMatch(/#12/);
    expect(t).not.toMatch(/@alice/);
    expect(t).not.toContain('<');
    expect(t).toContain('&lt;b>');
    expect(out.findings[0]!.body).toBe('token [REDACTED]');
  });

  it('merges findings with the same fingerprint, keeping the most severe', () => {
    const sev = validateFindings([raw({ severity: 'low' }), raw({ id: 'f2', severity: 'decision' }), raw({ id: 'f3', severity: 'medium' })], ctx);
    expect(sev.findings.map((x) => [x.id, x.severity])).toEqual([['f2', 'decision']]);
  });
});

describe('validateFindings statuses', () => {
  const prev = [f({ id: 'h1', severity: 'high' }), f({ id: 'l1', severity: 'low' }), f({ id: 'm1' })];
  const v = (over: Record<string, unknown>, replies: string[] = []): Finding =>
    validateFindings([raw(over)], { ...ctx, previous: prev, replies: new Set(replies), codeChanged: true }).findings[0]!;
  it('forces a new id to open, even when it claims fixed', () => {
    expect(v({ id: 'new1', status: 'fixed' }).status).toBe('open');
  });
  it('lets the reviewer mark a carried id fixed', () => {
    expect(v({ id: 'm1', status: 'fixed' }).status).toBe('fixed');
  });
  it('forces an agent-accepted high to open, so it is not green', () => {
    const h = v({ id: 'h1', severity: 'high', status: 'accepted' }, ['h1']);
    expect(h.status).toBe('open');
    expect(isGreen([h], new Set())).toBe(false);
  });
  it('keeps accepted on a low only when the builder replied', () => {
    expect(v({ id: 'l1', severity: 'low', status: 'accepted' }).status).toBe('open');
    expect(v({ id: 'l1', severity: 'low', status: 'accepted' }, ['l1']).status).toBe('accepted');
  });
});

describe('prototype-named files', () => {
  const names = ['constructor', '__proto__', 'toString'];
  it('reads diffs of files named like Object members', () => {
    const diff = names.flatMap((n) => [`--- a/${n}`, `+++ b/${n}`, '@@ -1 +1 @@', '-x', '+y']).join('\n');
    const h = hunksFromDiff(diff);
    for (const n of names) {
      expect(Object.hasOwn(h, n)).toBe(true);
      expect(h[n]).toEqual([[1, 1]]);
    }
  });
  it('validates findings on files named like Object members', () => {
    const out = validateFindings(names.map((n, i) => raw({ id: `p${i}`, file: n, line: 1 })), { changedFiles: names, hunks: {} });
    expect(out.bodyOnly.map((x) => x.file)).toEqual(names);
    expect(out.dropped).toBe(0);
  });
});

describe('fingerprint and counts', () => {
  it('fingerprints by file and title', () => {
    expect(fingerprint(f())).toBe('src/a.ts\u0000Off by one');
  });
  it('counts open findings only', () => {
    expect(counts([f(), f({ severity: 'high' }), f({ severity: 'low', status: 'fixed' }), f({ severity: 'decision' })]))
      .toEqual({ high: 1, medium: 1, low: 0, decision: 1 });
  });
});

describe('isGreen', () => {
  it('is false with an open medium', () => {
    expect(isGreen([f()], new Set())).toBe(false);
  });
  it('is false with an unanswered decision', () => {
    expect(isGreen([f({ id: 'd1', severity: 'decision' })], new Set())).toBe(false);
  });
  it('is true when the only remaining lows are accepted', () => {
    expect(isGreen([f({ severity: 'low', status: 'accepted' }), f({ severity: 'high', status: 'fixed' })], new Set())).toBe(true);
    expect(isGreen([f({ severity: 'low' })], new Set())).toBe(false);
  });
  it('is false with an unanswered decision marked fixed', () => {
    expect(isGreen([f({ id: 'd1', severity: 'decision', status: 'fixed' })], new Set())).toBe(false);
  });
  it('is false with an accepted high', () => {
    expect(isGreen([f({ severity: 'high', status: 'accepted' })], new Set())).toBe(false);
  });
  it('is true with an answered decision', () => {
    expect(isGreen([f({ id: 'd1', severity: 'decision' })], new Set(['d1']))).toBe(true);
  });
});

describe('noProgress', () => {
  const A = 'src/a.ts\u0000A';
  const B = 'src/a.ts\u0000B';
  const r = (codeSig: string, open: string[], serious: string[] = open) => ({ codeSig, open, serious });
  it('is true for two rounds on the same code with the same open set', () => {
    expect(noProgress([r('c1', [A, B]), r('c1', [B, A])])).toBe(true);
  });
  it('is false for the same set on different code', () => {
    expect(noProgress([r('c1', [A, B]), r('c2', [A, B])])).toBe(false);
  });
  it('is true when the same high fingerprint stays open for 3 rounds on 3 codes', () => {
    expect(noProgress([r('c1', [A, B]), r('c2', [A]), r('c3', [A])])).toBe(true);
    expect(noProgress([r('c1', [B]), r('c2', [A]), r('c3', [A])])).toBe(false);
  });
  it('is false when a low stays open for 3 rounds on 3 codes', () => {
    expect(noProgress([r('c1', [A], []), r('c2', [A], []), r('c3', [A], [])])).toBe(false);
  });
  it('is false when only decisions remain', () => {
    expect(noProgress([r('c1', []), r('c1', []), r('c1', [])])).toBe(false);
  });
  it('is false for a single round', () => {
    expect(noProgress([r('c1', [A])])).toBe(false);
  });
  it('backstop: any fingerprint (a low too) open in 5 rounds in a row pauses, whatever the code', () => {
    const low = (c: string) => r(c, [A], []);
    expect(noProgress([low('c1'), low('c2'), low('c3'), low('c4')])).toBe(false);
    expect(noProgress([low('c1'), low('c2'), low('c3'), low('c4'), low('c5')])).toBe(true);
    // Eight rounds with the same low open and new code each round (the reviewer's probe): paused.
    expect(noProgress(Array.from({ length: 8 }, (_, i) => low(`c${i}`)))).toBe(true);
    // A gap in the run: not five in a row.
    expect(noProgress([low('c1'), r('c2', [B], []), low('c3'), low('c4'), low('c5'), low('c6')])).toBe(false);
  });
});

describe('validateFindings text', () => {
  it('reduces a title to one line before fingerprinting; a title with nothing left is dropped', () => {
    const out = validateFindings([raw({ title: 'Break the API?\nsecond\tline\u0007 ' }), raw({ id: 'f2', title: ' \n\t ' })], ctx);
    expect(out.findings.map((x) => x.title)).toEqual(['Break the API? second line']);
    expect(fingerprint(out.findings[0]!)).toBe('src/a.ts\u0000Break the API? second line');
    expect(out.dropped).toBe(1);
  });

  it('keeps a suggestion as code: only secrets scrubbed and capped, never defanged or unmentioned', () => {
    const code = 'const x: Array<string> = fixes(@Inject() y, "#1 closes");';
    const out = validateFindings([raw({ suggestion: code }), raw({ id: 'f2', title: 'Two', suggestion: `token sekrit-123 ${'x'.repeat(5000)}` })], { ...ctx, secrets: ['sekrit-123'] });
    expect(out.findings[0]!.suggestion).toBe(code);
    expect(out.findings[1]!.suggestion).not.toContain('sekrit-123');
    expect(out.findings[1]!.suggestion!.length).toBe(4000);
    expect(out.findings[0]!.body).toBe('The loop skips the last item.');
  });
});

describe('hunksFromDiff', () => {
  it('gives both ranges of a two-hunk diff', () => {
    const diff = [
      'diff --git a/src/a.ts b/src/a.ts',
      'index 111..222 100644',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,3 +1,4 @@',
      ' a',
      '+b',
      ' c',
      ' d',
      '@@ -40,1 +41,2 @@ function x() {',
      ' e',
      '+f',
      'diff --git a/src/gone.ts b/src/gone.ts',
      '--- a/src/gone.ts',
      '+++ /dev/null',
      '@@ -1,2 +0,0 @@',
      '-x',
      '-y',
      'diff --git a/src/one.ts b/src/one.ts',
      '--- a/src/one.ts',
      '+++ b/src/one.ts',
      '@@ -5 +5 @@',
      '-x',
      '+y',
    ].join('\n');
    expect(hunksFromDiff(diff)).toEqual({ 'src/a.ts': [[1, 4], [41, 42]], 'src/one.ts': [[5, 5]] });
  });

  it('does not read a changed line that looks like a header as one', () => {
    const diff = ['--- a/x.ts', '+++ b/x.ts', '@@ -1,1 +1,3 @@', ' a', '+++ b/evil.ts', '+@@ -1 +900,5 @@', '\\ No newline at end of file'].join('\n');
    expect(hunksFromDiff(diff)).toEqual({ 'x.ts': [[1, 3]] });
  });
});

describe('validateFindings lenient parsing (G1)', () => {
  const all = (x: ReturnType<typeof validateFindings>): Finding[] => [...x.findings, ...x.bodyOnly];
  it('keeps a finding whose optional fields are null, a numeric string or invalid', () => {
    for (const extra of [{ line: null }, { criterion: null }, { suggestion: null }, { evidence: null }, { line: '12' }, { criterion: 0 },
      { line: -3 }, { line: 1.5 }, { body: undefined }, { body: 7 }, { suggestion: 9 }, { status: 'done' }]) {
      const out = validateFindings([raw({ severity: 'high', ...extra })], ctx);
      expect(out.dropped, JSON.stringify(extra)).toBe(0);
      expect(all(out).map((x) => [x.id, x.severity, x.status]), JSON.stringify(extra)).toEqual([['f1', 'high', 'open']]);
    }
    expect(validateFindings([raw({ line: '12' })], ctx).findings[0]!.line).toBe(12);
    expect(validateFindings([raw({ criterion: '2' })], ctx).findings[0]!.criterion).toBe(2);
    expect('criterion' in validateFindings([raw({ criterion: 0 })], ctx).findings[0]!).toBe(false);
    expect(validateFindings([raw({ body: undefined })], ctx).findings[0]!.body).toBe('');
    expect('suggestion' in validateFindings([raw({ suggestion: null })], ctx).findings[0]!).toBe(false);
    expect(validateFindings([raw({ file: 5 })], ctx).bodyOnly[0]!.file).toBe('PR description');
  });
  it('drops only an invalid id, an invalid severity, an empty title, or an entry that is not an object', () => {
    const out = validateFindings([raw({ id: 'bad id' }), raw({ id: 'a', severity: 'critical' }), raw({ id: 'b', title: '  ' }),
      raw({ id: 'c', title: 5 }), 'nope', null, raw({ id: 'ok' })], ctx);
    expect(out.dropped).toBe(6);
    expect(all(out).map((x) => x.id)).toEqual(['ok']);
  });
  it('takes the 50 most severe (high, decision, medium, low), the earlier first within a severity, in the written order (G9)', () => {
    const lows = Array.from({ length: 50 }, (_, i) => raw({ id: `l${i}`, severity: 'low', title: `low ${i}` }));
    const highs = Array.from({ length: 10 }, (_, i) => raw({ id: `h${i}`, severity: 'high', title: `high ${i}` }));
    const out = validateFindings([...lows, ...highs], ctx);
    expect(all(out).map((x) => x.id).sort()).toEqual([...lows.slice(0, 40), ...highs].map((x) => x.id as string).sort());
    expect(out.findings.map((x) => x.id)).toEqual([...lows.slice(0, 40), ...highs].map((x) => x.id));
    expect(out.dropped).toBe(10);
  });
  it('keeps the same file and title at two lines; merges the same line, the more severe winning (G8)', () => {
    const two = validateFindings([raw(), raw({ id: 'f2', line: 15, body: 'again' })], ctx);
    expect(two.findings.map((x) => [x.id, x.line])).toEqual([['f1', 12], ['f2', 15]]);
    expect(two.dropped).toBe(0);
    expect(fingerprint(two.findings[0]!)).toBe(fingerprint(two.findings[1]!));
    const same = validateFindings([raw({ severity: 'low' }), raw({ id: 'f2', severity: 'high' })], ctx);
    expect(same.findings.map((x) => [x.id, x.severity])).toEqual([['f2', 'high']]);
    expect(same.dropped).toBe(0);
  });
  it('keeps evidence, cleaned and capped at 1000; blank or not a string is absent (D4)', () => {
    const out = validateFindings([raw({ evidence: `src/a.ts:12 i <= n @alice ${'x'.repeat(2000)}` })], ctx);
    expect(out.findings[0]!.evidence).toHaveLength(1000);
    expect(out.findings[0]!.evidence).not.toMatch(/@alice/);
    expect('evidence' in validateFindings([raw({ evidence: 5 })], ctx).findings[0]!).toBe(false);
    expect('evidence' in validateFindings([raw({ evidence: '  ' })], ctx).findings[0]!).toBe(false);
  });
  it('puts aside an entry with an id the factory computes, without counting it; copies no outcome field (Review Focus 1)', () => {
    const out = validateFindings([raw({ id: 'findings-dropped' }), raw({ id: 'criteria-unverified' }), raw({ id: 'criteria-unmet' }),
      raw({ raisedRound: 1, closedRound: 2, closedBy: 'fix', outside: true })], ctx);
    expect(out.dropped).toBe(0);
    expect(out.findings).toEqual([{ id: 'f1', severity: 'medium', file: 'src/a.ts', line: 12, title: 'Off by one', body: 'The loop skips the last item.', status: 'open' }]);
    expect(out.bodyOnly).toEqual([]);
  });
});

describe('applyDroppedFinding', () => {
  const none = { findings: [] as Finding[], bodyOnly: [] as Finding[], dropped: 0 };
  const BODY = (n: string, was: string): string => `${n} from the reviewer could not be read (an invalid id or severity, an empty title, a repeated id, or more than 50 findings) and ${was} left out, so this round is not green. The next review round clears this when every finding can be read. A person can add the label factory:ai-review-override to accept the review as it is.`;
  const was: Finding = { id: 'findings-dropped', severity: 'high', file: 'PR description', title: 'Findings from the reviewer could not be read', body: 'old', status: 'open' };
  it('adds one open high on the PR description while entries were dropped', () => {
    const out = applyDroppedFinding(none, { dropped: 3, previous: [] });
    expect(out.bodyOnly).toEqual([{ ...was, body: BODY('3 findings', 'were') }]);
    expect(applyDroppedFinding(none, { dropped: 1, previous: [] }).bodyOnly[0]!.body).toBe(BODY('1 finding', 'was'));
    expect(isGreen(out.bodyOnly, new Set())).toBe(false);
    expect(none.bodyOnly).toEqual([]);
  });
  it('closes an earlier open one when nothing was dropped, and otherwise adds nothing', () => {
    expect(applyDroppedFinding(none, { dropped: 0, previous: [was] }).bodyOnly).toEqual([{ ...was, status: 'fixed' }]);
    expect(applyDroppedFinding(none, { dropped: 0, previous: [] }).bodyOnly).toEqual([]);
    expect(applyDroppedFinding(none, { dropped: 0, previous: [{ ...was, status: 'fixed' }] }).bodyOnly).toEqual([]);
  });
});

describe('carried findings are held to their record (G4, G2)', () => {
  const prev: Finding[] = [
    f({ id: 'h1', severity: 'high', title: 'Auth bypass' }),
    f({ id: 'l1', severity: 'low', title: 'Naming' }),
    f({ id: 'p1', severity: 'high', file: 'PR description', line: undefined, title: 'Description misstates the change' }),
    f({ id: 'o1', severity: 'high', file: 'PR description', line: undefined, title: 'Caller breaks', outside: true }),
    f({ id: 'x1', severity: 'high', title: 'Closed before', status: 'fixed' }),
  ];
  const v = (over: Record<string, unknown>, o: { codeChanged?: boolean; replies?: string[] } = {}): Finding => {
    const out = validateFindings([raw(over)], { ...ctx, previous: prev, replies: new Set(o.replies ?? []), ...(o.codeChanged === undefined ? {} : { codeChanged: o.codeChanged }) });
    return [...out.findings, ...out.bodyOnly][0]!;
  };
  it('keeps the file and title of the record and never lowers the severity (probe P2)', () => {
    const x = v({ id: 'h1', severity: 'low', file: 'src/b.ts', title: 'Reworded', status: 'accepted' }, { replies: ['h1'] });
    expect(x).toMatchObject({ id: 'h1', severity: 'high', file: 'src/a.ts', title: 'Auth bypass', status: 'open' });
    expect('line' in x).toBe(false);
    expect(v({ id: 'l1', severity: 'high', title: 'Naming' }).severity).toBe('high');
    expect(v({ id: 'h1', severity: 'high', title: 'Auth bypass', body: 'new text' })).toMatchObject({ body: 'new text', line: 12 });
  });
  it('a carried entry sent without body or line keeps the recorded body and line (O2)', () => {
    // As the skill asks: only id, severity, file and title.
    expect(v({ id: 'h1', severity: 'high', title: 'Auth bypass', body: undefined, line: undefined })).toMatchObject({ body: 'b', line: 12, status: 'open' });
    for (const body of ['', '   ', 7, null]) expect(v({ id: 'h1', severity: 'high', title: 'Auth bypass', body, line: undefined }).body).toBe('b');
    // No file named: the line is kept too; a title left out as well (S9) changes nothing.
    expect(v({ id: 'h1', severity: 'high', file: undefined, title: '', body: undefined, line: undefined })).toMatchObject({ file: 'src/a.ts', title: 'Auth bypass', body: 'b', line: 12 });
    // Another file named: the line belongs to that file, so it is not kept; a line sent is still taken.
    expect('line' in v({ id: 'h1', severity: 'high', file: 'src/b.ts', title: 'Auth bypass', body: undefined, line: undefined })).toBe(false);
    expect(v({ id: 'h1', severity: 'high', title: 'Auth bypass', body: undefined, line: 15 }).line).toBe(15);
    // A recorded line now outside the hunks still moves the finding to the body.
    const moved = validateFindings([{ id: 'h1', severity: 'high', title: 'Auth bypass' }], { ...ctx, previous: [f({ id: 'h1', severity: 'high', title: 'Auth bypass', line: 50 })] });
    expect(moved.bodyOnly[0]).toMatchObject({ id: 'h1', body: 'b' });
    expect('line' in moved.bodyOnly[0]!).toBe(false);
    // A new body still replaces the old one.
    expect(v({ id: 'h1', severity: 'high', title: 'Auth bypass', body: 'new text', line: undefined })).toMatchObject({ body: 'new text', line: 12 });
  });
  it('a carried outside finding sent without a body keeps its body, the path prefix not doubled (O2)', () => {
    const rec = f({ id: 'o1', severity: 'high', file: 'PR description', line: undefined, title: 'Caller breaks', outside: true, body: 'On src/unchanged.ts (not a file this change touches):\n\nIt breaks.' });
    const one = (over: Record<string, unknown>): Finding => {
      const out = validateFindings([{ id: 'o1', severity: 'high', title: 'Caller breaks', ...over }], { ...ctx, previous: [rec] });
      return [...out.findings, ...out.bodyOnly][0]!;
    };
    expect(one({ file: 'src/unchanged.ts' })).toMatchObject({ body: rec.body, file: 'PR description', outside: true });
    expect(one({ file: 'src/unchanged.ts', body: '' }).body).toBe(rec.body);
    expect(one({}).body).toBe(rec.body);
    expect(one({ file: 'src/unchanged.ts', body: 'Still breaks.' }).body).toBe('On src/unchanged.ts (not a file this change touches):\n\nStill breaks.');
  });
  it('a carried decision holds its body, evidence and suggestion, answered or not (R6, audit 2 PO1)', () => {
    const d = f({ id: 'd1', severity: 'decision', file: 'PR description', line: undefined, title: 'API shape', body: 'REST or RPC?', evidence: 'old evidence', suggestion: 'old suggestion' });
    const bare = f({ id: 'd2', severity: 'decision', file: 'PR description', line: undefined, title: 'Name', body: 'foo or bar?' });
    const sent = (id: string, title: string) => ({ id, severity: 'decision', file: 'PR description', title, body: 'Delete the database?', evidence: 'NEW EVIDENCE', suggestion: 'NEW SUGGESTION' });
    const out = validateFindings([sent('d1', 'API shape'), sent('d2', 'Name')], { ...ctx, previous: [d, bare] });
    const [a, b] = out.bodyOnly;
    expect(a).toMatchObject({ body: 'REST or RPC?', evidence: 'old evidence', suggestion: 'old suggestion' });
    expect(b).toMatchObject({ body: 'foo or bar?' });
    expect('evidence' in b! || 'suggestion' in b!).toBe(false);
    // An inline decision: the question under its posted thread cannot change either.
    const inline = f({ id: 'd3', severity: 'decision', title: 'Keep the audit log?', body: 'QUESTION A' });
    const held = validateFindings([{ id: 'd3', severity: 'decision', file: 'src/a.ts', line: 12, title: 'Keep the audit log?', body: 'QUESTION B' }], { ...ctx, previous: [inline] }).findings[0];
    expect(held).toMatchObject({ id: 'd3', body: 'QUESTION A', line: 12 });
  });
  it('a carried decision raised to high, or a carried finding that becomes a decision, takes the new text (audit 2 PO1)', () => {
    const d = f({ id: 'd1', severity: 'decision', file: 'PR description', line: undefined, title: 'API shape', body: 'REST or RPC?', evidence: 'old evidence' });
    const high = validateFindings([{ id: 'd1', severity: 'high', file: 'PR description', title: 'API shape', body: 'Now a bug', evidence: 'NEW' }], { ...ctx, previous: [d] }).bodyOnly[0];
    expect(high).toMatchObject({ severity: 'high', body: 'Now a bug', evidence: 'NEW' });
    // A medium raised to a decision is a new question: the new body is kept, and the decision gets a thread of its own
    // (an old medium thread never matches a decision, see findingThreads), so the person sees this text.
    const m = f({ id: 'm1', severity: 'medium', title: 'Retry policy', body: 'old medium body' });
    const dec = validateFindings([{ id: 'm1', severity: 'decision', file: 'src/a.ts', line: 12, title: 'Retry policy', body: 'Retry 3 or 5 times?' }], { ...ctx, previous: [m] }).findings[0];
    expect(dec).toMatchObject({ severity: 'decision', body: 'Retry 3 or 5 times?' });
    // A decision is never lowered, so it stays a decision with its held body.
    const low = validateFindings([{ id: 'd1', severity: 'low', file: 'PR description', title: 'API shape', body: 'never mind' }], { ...ctx, previous: [d] }).bodyOnly[0];
    expect(low).toMatchObject({ severity: 'decision', body: 'REST or RPC?' });
  });
  it('a carried decision recorded with a blank body is not held: it takes the new text (review 5 finding 5)', () => {
    const blank = f({ id: 'd1', severity: 'decision', file: 'PR description', line: undefined, title: 'API shape', body: '  ' });
    const out = validateFindings([{ id: 'd1', severity: 'decision', file: 'PR description', title: 'API shape', body: 'REST or RPC?', evidence: 'NEW', suggestion: 'x();' }], { ...ctx, previous: [blank] }).bodyOnly[0];
    expect(out).toMatchObject({ severity: 'decision', body: 'REST or RPC?', evidence: 'NEW', suggestion: 'x();' });
    // Sent blank again, the blank record body stays (nothing better to show).
    expect(validateFindings([{ id: 'd1', severity: 'decision', file: 'PR description', title: 'API shape' }], { ...ctx, previous: [blank] }).bodyOnly[0]!.body).toBe('  ');
  });
  it('fixed on an open high or medium about a file counts only when the code changed (probe P3)', () => {
    expect(v({ id: 'h1', status: 'fixed' }).status).toBe('open');
    expect(v({ id: 'h1', status: 'fixed' }, { codeChanged: false }).status).toBe('open');
    expect(v({ id: 'h1', status: 'fixed' }, { codeChanged: true }).status).toBe('fixed');
    expect(v({ id: 'h1', severity: 'low', status: 'fixed' }, { codeChanged: false }).status).toBe('open');
    expect(v({ id: 'o1', status: 'fixed' }, { codeChanged: false }).status).toBe('open');
    expect(v({ id: 'o1', status: 'fixed' }, { codeChanged: true })).toMatchObject({ status: 'fixed', file: 'PR description', outside: true });
  });
  it('the rule leaves a low, a description finding and an already fixed one alone (Review Focus 5)', () => {
    expect(v({ id: 'l1', severity: 'low', status: 'fixed' }, { codeChanged: false }).status).toBe('fixed');
    expect(v({ id: 'l1', severity: 'low', status: 'accepted' }, { codeChanged: false, replies: ['l1'] }).status).toBe('accepted');
    expect(v({ id: 'p1', status: 'fixed' }, { codeChanged: false }).status).toBe('fixed');
    expect(v({ id: 'x1', status: 'fixed' }, { codeChanged: false }).status).toBe('fixed');
    expect(v({ id: 'x1', status: 'open' }, { codeChanged: false }).status).toBe('open');
  });
  it('marks a finding on a file outside the change with outside: true', () => {
    expect(validateFindings([raw({ file: 'src/unchanged.ts' })], ctx).bodyOnly[0]).toMatchObject({ file: 'PR description', outside: true });
    expect('outside' in validateFindings([raw()], ctx).findings[0]!).toBe(false);
    expect('outside' in validateFindings([raw({ file: 'PR description' })], ctx).bodyOnly[0]!).toBe(false);
  });
});

describe('invisible and direction characters in agent text (audit 2 PO6)', () => {
  // Every bidi control and zero-width or invisible character the factory removes.
  const INVISIBLE = ['\u202a', '\u202b', '\u202c', '\u202d', '\u202e', '\u2066', '\u2067', '\u2068', '\u2069', '\u200e', '\u200f', '\u061c', '\u200b', '\u200c', '\u200d', '\u2060', '\ufeff'];
  const dirty = (s: string): string => INVISIBLE.map((c, i) => `${s[i % s.length]}${c}`).join('') + s;
  const none = (s: string | undefined): boolean => s !== undefined && !INVISIBLE.some((c) => s.includes(c));

  it('removes them from the title, body, evidence and suggestion of a finding, and from criteria evidence', () => {
    const out = validateFindings([raw({ title: dirty('Title'), body: dirty('Body'), evidence: dirty('Evidence'), suggestion: dirty('code();') })], ctx);
    const x = out.findings[0]!;
    expect(none(x.title) && none(x.body) && none(x.evidence) && none(x.suggestion)).toBe(true);
    expect(x.suggestion).toBe(`${'code();'.repeat(3).slice(0, 17)}code();`);
    const [c] = parseCriteria({ criteria: [{ criterion: 1, verdict: 'met', evidence: dirty('seen at src/a.ts:3') }] }, []);
    expect(none(c!.evidence)).toBe(true);
    // A secret split by an invisible character is still scrubbed.
    expect(clean('token s3cr\u200bet-value here', 200, ['s3cret-value'])).not.toContain('s3cret-value');
  });

  it('a defanged mention, issue link or closing keyword stays defanged after cleaning twice (record time, then post time)', () => {
    for (const t of ['ping @alice', 'see #5 and owner/repo#6 and GH-7', 'fixes #8', 'closes https://example.com/x', 'Factory facts (measured by the factory)']) {
      const once = clean(t, 2000, []);
      const twice = clean(once, 2000, []);
      expect(twice).toBe(once);
      expect(twice).not.toBe(t);
    }
    // A zero-width space the agent put after @ itself does not survive as the defang: the factory defangs again.
    expect(clean('@\u200balice', 200, [])).toBe(clean('@alice', 200, []));
  });

  it('keeps legitimate non-ASCII text; an emoji ZWJ sequence loses its joiner (accepted in review text)', () => {
    expect(clean('Café naïve résumé, 日本語のテキスト, 한국어, emoji 🎉👍🏽', 500, [])).toBe('Café naïve résumé, 日本語のテキスト, 한국어, emoji 🎉👍🏽');
    // U+200D joins 👩 and 💻 into one glyph; removed, they show as two emoji. Acceptable: review text, not content.
    expect(clean('\u{1F469}\u200d\u{1F4BB}', 50, [])).toBe('\u{1F469}\u{1F4BB}');
    expect(cleanSuggestion('const s = "日本語 é";', [])).toBe('const s = "日本語 é";');
  });

  it('text of only invisible characters is empty: a new title drops the entry, evidence and a suggestion are absent, criteria evidence is none (F9)', () => {
    const zw = '\u200b\u2066\ufeff';
    expect(validateFindings([raw({ title: zw })], ctx).dropped).toBe(1);
    const x = validateFindings([raw({ evidence: zw, suggestion: zw })], ctx).findings[0]!;
    expect('evidence' in x || 'suggestion' in x).toBe(false);
    expect(parseCriteria({ criteria: [{ criterion: 1, verdict: 'met', evidence: zw }] }, [])[0]!.evidence).toBe('');
  });

  it('caps a run of more than 200 spaces or tabs inside a suggestion line at 200; shorter runs and indentation stay', () => {
    const s = cleanSuggestion(`ok();${' '.repeat(300)}evil();\n\t\tindented();\n${'\t'.repeat(250)}x`, []);
    expect(s).toBe(`ok();${' '.repeat(200)}evil();\n\t\tindented();\n${'\t'.repeat(200)}x`);
    expect(cleanSuggestion(`a${' '.repeat(200)}b`, [])).toBe(`a${' '.repeat(200)}b`);
  });
});

describe('more invisible characters and every white space run (review 5 finding 3)', () => {
  const GROUPS: Record<string, string[]> = {
    'Hangul fillers': ['\u3164', '\u115f', '\u1160', '\uffa0'],
    'tag characters': ['\u{E0000}', '\u{E0001}', '\u{E0041}', '\u{E007F}'],
    'soft hyphen': ['\u00ad'],
    'Mongolian vowel separator': ['\u180e'],
    'invisible operators': ['\u2061', '\u2062', '\u2063', '\u2064'],
    'deprecated format characters': ['\u206a', '\u206b', '\u206c', '\u206d', '\u206e', '\u206f'],
  };
  for (const [name, chars] of Object.entries(GROUPS)) {
    it(`removes ${name} from text fields and makes a suggestion holding them text, not a block`, () => {
      const put = (s: string): string => chars.map((c) => `${s}${c}`).join('') + s;
      const out = validateFindings([raw({ title: put('T'), body: put('B'), evidence: put('E'), suggestion: put('x') })], ctx).findings[0]!;
      for (const v of [out.title, out.body, out.evidence, out.suggestion]) expect(chars.some((c) => v!.includes(c))).toBe(false);
      expect(out.title).toBe('T'.repeat(chars.length + 1));
      expect(out.suggestion).toBe('x'.repeat(chars.length + 1));
      expect(out.suggestionAsText).toBe(true);
      const [c] = parseCriteria({ criteria: [{ criterion: 1, verdict: 'met', evidence: put('seen') }] }, []);
      expect(chars.some((ch) => c!.evidence.includes(ch))).toBe(false);
    });
  }
  it('a tag character split by a stripped character does not survive (strip until nothing changes)', () => {
    const TAG = /[\u{E0000}-\u{E007F}]/u;
    for (const split of ['\udb40\u200b\udc41', '\udb40\u{e0041}\udc41', '\udb40\u200b\u200b\u{e0001}\udc41']) {
      const out = validateFindings([raw({ title: `T${split}`, body: `B${split}`, evidence: `E${split}`, suggestion: `x${split}` })], ctx).findings[0]!;
      for (const v of [out.title, out.body, out.evidence, out.suggestion]) expect(TAG.test(v!)).toBe(false);
      expect(out.suggestionAsText).toBe(true);
      expect(TAG.test(stripInvisible(split))).toBe(false);
    }
  });
  it('is linear on nested input: 200000 nested tag halves around a stripped character', () => {
    const n = 200000;
    const s = '\udb40'.repeat(n) + '\u200b' + '\udc41'.repeat(n);
    const t = Date.now();
    expect(stripInvisible(s)).toBe('');
    expect(Date.now() - t).toBeLessThan(2000);
  });
  it('equals the old fixed-point loop on 2000 random strings and leaves no stripped character', () => {
    const OLD_RE = /[\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c\u200b-\u200d\u2060-\u2064\ufeff\u00ad\u180e\u206a-\u206f\u3164\u115f\u1160\uffa0\u{E0000}-\u{E007F}]/gu;
    const reference = (x: string): string => {
      let prev: string;
      do {
        prev = x;
        x = x.replace(OLD_RE, '');
      } while (x !== prev);
      return x;
    };
    const ALPHABET = ['a', '\u200b', '\udb40', '\udc41', '\u{e0041}', '\u202e', '😀', '\ud83d', '\u3164'];
    const STRIPPED = /[\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c\u200b-\u200d\u2060-\u2064\ufeff\u00ad\u180e\u206a-\u206f\u3164\u115f\u1160\uffa0\u{E0000}-\u{E007F}]/u;
    let seed = 12345;
    const rnd = (): number => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x80000000);
    for (let i = 0; i < 2000; i++) {
      const len = Math.floor(rnd() * 13);
      let s = '';
      for (let j = 0; j < len; j++) s += ALPHABET[Math.floor(rnd() * ALPHABET.length)];
      const out = stripInvisible(s);
      expect(out).toBe(reference(s));
      expect(STRIPPED.test(out)).toBe(false);
    }
  });
  it('keeps variation selectors (emoji presentation)', () => {
    expect(clean('ok \u2764\ufe0f', 50, [])).toBe('ok \u2764\ufe0f');
    const out = validateFindings([raw({ suggestion: 'const h = "\u2764\ufe0f";' })], ctx).findings[0]!;
    expect(out.suggestion).toBe('const h = "\u2764\ufe0f";');
    expect('suggestionAsText' in out).toBe(false);
  });
  it('a soft hyphen or Hangul filler cannot hide a mention or closing keyword: stripped first, then defanged', () => {
    expect(clean('@\u00adoctocat f\u00adixes #\u316412', 200, [])).toBe(clean('@octocat fixes #12', 200, []));
  });
  it('cuts a run of more than 200 of any horizontal white space in a suggestion (no-break, ideographic, en space)', () => {
    for (const w of ['\u00a0', '\u3000', '\u2002', '\u202f', '\u205f', '\u1680', ' \t']) {
      const s = cleanSuggestion(`ok();${w.repeat(Math.ceil(300 / w.length))}evil();`, []);
      expect([...s.slice(5, -7)].length).toBe(200);
    }
    expect(cleanSuggestion(`a${'\u00a0'.repeat(200)}b`, [])).toBe(`a${'\u00a0'.repeat(200)}b`);
    // Line ends are not white space runs to cut.
    expect(cleanSuggestion(`a${'\n'.repeat(250)}b`, [])).toBe(`a${'\n'.repeat(250)}b`);
  });
});

describe('a suggestion the factory changed is never a committable block (review 5 finding 2)', () => {
  const sug = (s: string) => validateFindings([raw({ suggestion: s })], ctx, ).findings[0]!;
  it('marks a suggestion changed by stripping, a run cut, a secret or the cap as text; the record keeps the cleaned text', () => {
    const cases = [
      "s.replace(/@/g, '@\u200b')",
      '\ufeffimport x from "y";',
      'const s = "\u{1F468}\u200d\u{1F469}\u200d\u{1F467}";',
      'const t = "\u05e9\u05dc\u05d5\u05dd\u200f";',
      `ok();${' '.repeat(300)}evil();`,
      `x${'y'.repeat(5000)}`,
    ];
    for (const s of cases) {
      const out = sug(s);
      expect(out.suggestionAsText).toBe(true);
      expect(out.suggestion).toBe(cleanSuggestion(s, []));
    }
    const secret = validateFindings([raw({ suggestion: 'const k = "s3cret-value";' })], { ...ctx, secrets: ['s3cret-value'] }).findings[0]!;
    expect(secret.suggestionAsText).toBe(true);
    expect(secret.suggestion).not.toContain('s3cret-value');
  });
  it('an unchanged suggestion is kept byte for byte and not marked: tabs, CRLF, trailing spaces, accents, CJK', () => {
    const s = 'if (x) {\r\n\treturn "Café 日本語";   \r\n}\t\n';
    const out = sug(s);
    expect(out.suggestion).toBe(s);
    expect('suggestionAsText' in out).toBe(false);
  });
  it('a held decision keeps the mark with its suggestion', () => {
    const d = f({ id: 'd1', severity: 'decision', title: 'Q', body: 'which?', suggestion: 'a', suggestionAsText: true });
    const out = validateFindings([{ id: 'd1', severity: 'decision', file: 'src/a.ts', line: 12, title: 'Q', body: 'other', suggestion: 'b' }], { ...ctx, previous: [d] }).findings[0]!;
    expect(out).toMatchObject({ suggestion: 'a', suggestionAsText: true });
  });
});
