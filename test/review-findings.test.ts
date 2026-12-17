import { describe, expect, it } from 'vitest';
import {
  counts, fingerprint, hunksFromDiff, isGreen, MAX_FINDINGS, noProgress, validateFindings, type Finding,
} from '../src/review/findings.js';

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
    const out = validateFindings([raw(), raw({ id: 'f2', line: 15, body: 'again' })], ctx);
    expect(out.findings).toHaveLength(1);
    expect(out.findings[0]!.id).toBe('f1');
    const sev = validateFindings([raw({ severity: 'low' }), raw({ id: 'f2', severity: 'decision' }), raw({ id: 'f3', severity: 'medium' })], ctx);
    expect(sev.findings.map((x) => [x.id, x.severity])).toEqual([['f2', 'decision']]);
  });
});

describe('validateFindings statuses', () => {
  const prev = [f({ id: 'h1', severity: 'high' }), f({ id: 'l1', severity: 'low' }), f({ id: 'm1' })];
  const v = (over: Record<string, unknown>, replies: string[] = []): Finding =>
    validateFindings([raw(over)], { ...ctx, previous: prev, replies: new Set(replies) }).findings[0]!;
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
