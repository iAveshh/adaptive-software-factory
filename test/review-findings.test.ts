import { describe, expect, it } from 'vitest';
import {
  counts, fingerprint, hunksFromDiff, isGreen, noProgress, validateFindings, type Finding,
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

  it('drops a finding on a file that did not change and keeps one on the PR description', () => {
    const out = validateFindings([raw({ file: 'src/other.ts' }), raw({ id: 'f2', file: 'PR description', line: undefined })], ctx);
    expect(out.dropped).toBe(1);
    expect(out.findings).toEqual([]);
    expect(out.bodyOnly.map((x) => x.file)).toEqual(['PR description']);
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

  it('merges findings with the same fingerprint', () => {
    const out = validateFindings([raw(), raw({ id: 'f2', line: 15, body: 'again' })], ctx);
    expect(out.findings).toHaveLength(1);
    expect(out.findings[0]!.id).toBe('f1');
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
  it('is true with an answered decision', () => {
    expect(isGreen([f({ id: 'd1', severity: 'decision' })], new Set(['d1']))).toBe(true);
  });
});

describe('noProgress', () => {
  const A = 'src/a.ts\u0000A';
  const B = 'src/a.ts\u0000B';
  it('is true for two rounds on the same code with the same open set', () => {
    expect(noProgress([{ codeSig: 'c1', open: [A, B] }, { codeSig: 'c1', open: [B, A] }])).toBe(true);
  });
  it('is false for the same set on different code', () => {
    expect(noProgress([{ codeSig: 'c1', open: [A, B] }, { codeSig: 'c2', open: [A, B] }])).toBe(false);
  });
  it('is true when the same fingerprint stays open for 3 rounds on 3 codes', () => {
    expect(noProgress([{ codeSig: 'c1', open: [A, B] }, { codeSig: 'c2', open: [A] }, { codeSig: 'c3', open: [A] }])).toBe(true);
    expect(noProgress([{ codeSig: 'c1', open: [B] }, { codeSig: 'c2', open: [A] }, { codeSig: 'c3', open: [A] }])).toBe(false);
  });
  it('is false when only decisions remain', () => {
    expect(noProgress([{ codeSig: 'c1', open: [] }, { codeSig: 'c1', open: [] }, { codeSig: 'c1', open: [] }])).toBe(false);
  });
  it('is false for a single round', () => {
    expect(noProgress([{ codeSig: 'c1', open: [A] }])).toBe(false);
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
      '@@ -40,2 +41,6 @@ function x() {',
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
    expect(hunksFromDiff(diff)).toEqual({ 'src/a.ts': [[1, 4], [41, 46]], 'src/one.ts': [[5, 5]] });
  });

  it('does not read a changed line that looks like a header as one', () => {
    const diff = ['--- a/x.ts', '+++ b/x.ts', '@@ -1,1 +1,3 @@', ' a', '+++ b/evil.ts', '+@@ -1 +900,5 @@', '\\ No newline at end of file'].join('\n');
    expect(hunksFromDiff(diff)).toEqual({ 'x.ts': [[1, 3]] });
  });
});
