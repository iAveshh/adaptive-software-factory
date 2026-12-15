// NOTE: test/fixtures/claude-run.json is HAND-WRITTEN. The field name
// `total_cost_usd` and the top-level result-object shape are CONFIRMED against a
// real claude 2.1.319 error-run (fixture claude-run-real-error.json); a
// successful-run value remains unseen.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, existsSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scrubSecrets, scrubTail } from '../src/evidence/scrub.js';
import { createEvidenceFolder, docStandardOf, writeEvidence } from '../src/evidence/folder.js';
import { verifyEvidence } from '../src/evidence/verify.js';
import { recordCheckpoint, requiredCheckpointsBefore } from '../src/checkpoints/checkpoints.js';
import { GOOD_PR, GOOD_SPEC } from './helpers/docs.js';
import { extractCost } from '../src/evidence/cost.js';

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/claude-run.json', import.meta.url), 'utf8'),
);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'evidence-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('scrubSecrets', () => {
  it.each([
    ['ghp_abcdefghijklmnopqrstuvwxyz0123456789'],
    ['gho_abcdefghijklmnopqrstuvwxyz0123456789'],
    ['github_pat_ABCDEFGHIJ0123456789_abcdefghij'],
    ['sk-ant-api03-FAKEFAKEFAKEFAKE0123456789'],
    ['AKIAFAKEFAKEFAKE1234'],
  ])('redacts %s', (tok) => {
    const out = scrubSecrets(`before ${tok} after`);
    expect(out).not.toContain(tok);
    expect(out).toContain('[REDACTED]');
  });

  it('redacts Authorization Bearer values', () => {
    const out = scrubSecrets('Authorization: Bearer abc.def-123');
    expect(out).not.toContain('abc.def-123');
    expect(out).toContain('[REDACTED]');
  });

  it('redacts supplied secret values', () => {
    const out = scrubSecrets('x my-fake-value-9 y my-fake-value-9', ['my-fake-value-9']);
    expect(out).toBe('x [REDACTED] y [REDACTED]');
  });

  it('ignores empty secret values', () => {
    expect(scrubSecrets('abc', [''])).toBe('abc');
  });

  it('redacts JSON-form Authorization header, bare Bearer and Basic', () => {
    const j = scrubSecrets('{"Authorization": "Bearer xyzxyzxyz123"}');
    expect(j).not.toContain('xyzxyzxyz123');
    const b = scrubSecrets('curl -H "x: Bearer abcdefgh12345" url');
    expect(b).not.toContain('abcdefgh12345');
    expect(b).toContain('Bearer [REDACTED]');
    const ba = scrubSecrets('Authorization: Basic dXNlcjpwYXNzd29yZA==');
    expect(ba).not.toContain('dXNlcjpwYXNz');
    expect(scrubSecrets('use Basic dXNlcjpwYXNzd29yZA== here')).not.toContain('dXNlcjpwYXNz');
  });

  it('redacts tokens glued to other text', () => {
    for (const t of ['x_ghp_abcdefghijklmnopqrstuvwx', 'tokenghp_abcdefghijklmnopqrstuvwx']) {
      expect(scrubSecrets(t)).not.toContain('ghp_');
    }
  });

  it.each(['ghs_', 'ghu_', 'ghr_'])('redacts %s tokens', (p) => {
    expect(scrubSecrets(`a ${p}abcdefghij0123456789 b`)).toBe('a [REDACTED] b');
  });

  it('ignores secret values shorter than 4 chars', () => {
    expect(scrubSecrets('a b abc', ['a', 'abc'])).toBe('a b abc');
  });

  it('hides both of two secrets that overlap', () => {
    expect(scrubSecrets('pw=abcdefgh12345678xy', ['abcdefgh1234', '12345678xy'])).toBe('pw=[REDACTED]');
  });

  it('after a cut, drops the head of the original text even when short secrets inside it grow', () => {
    const tail = Array.from({ length: 1400 }, (_, i) => String.fromCharCode(65 + ((i * 7 + (i >> 5)) % 26))).join('');
    const long = `x${'true'.repeat(400)}${tail}`;
    // The cut fell one character into a copy of `long`; every `true` inside the fragment is also a secret.
    const out = scrubTail(long.slice(1) + '\nok'.repeat(3000), ['true', long], true);
    for (let i = 0; i + 24 <= tail.length; i += 12) expect(out).not.toContain(tail.slice(i, i + 24));
    expect(out).toContain('ok');
  });

  it.each([
    ['us,er:pa55', 'Authorization: Basic us,er:pa55word-rest-of-cred'],
    ['abc\ndefghij', 'Authorization: Bearer abc\ndefghij-more'],
  ])('hides the rest of a header value after a secret holding a character that ends one (%j)', (secret, text) => {
    expect(scrubSecrets(text, [secret])).toBe('Authorization: [REDACTED]');
  });

  it('leaves an ordinary sentence after "Authorization:" unchanged', () => {
    const line = 'Authorization: requests without a token are rejected with 401';
    expect(scrubSecrets(line)).toBe(line);
    expect(scrubSecrets(`${line}\nnext line`)).toBe(`${line}\nnext line`);
  });

  it('redacts credential-shaped Authorization values, keeping the scheme word', () => {
    expect(scrubSecrets('Authorization: Bearer abcdef0123456789')).toBe('Authorization: Bearer [REDACTED]');
    const j = scrubSecrets('{"Authorization": "Basic dXNlcjpwYXNzd29yZA=="}');
    expect(j).not.toContain('dXNlcjpwYXNzd29yZA');
    expect(j).toBe('{"Authorization": "Basic [REDACTED]"}');
    expect(scrubSecrets('Authorization: abcdef0123456789xyz')).toBe('Authorization: [REDACTED]');
    expect(scrubSecrets('Authorization=abcdef0123456789xyz\nok')).toBe('Authorization=[REDACTED]\nok');
    expect(scrubSecrets('Authorization: Custom abcdef0123456789')).toBe('Authorization: Custom [REDACTED]');
    const gh = scrubSecrets('Authorization: token ghp_abcdefghijklmnopqrstuvwxyz0123456789');
    expect(gh).not.toContain('ghp_');
    expect(gh).toContain('[REDACTED]');
  });

  it.each([
    ['`Authorization: abcdef0123456789xyz`', 'abcdef0123456789xyz'],
    ['Authorization: abcdef0123456789)', 'abcdef0123456789'],
    ['{Authorization: abcdef0123456789}', 'abcdef0123456789'],
    ['Authorization: token 0123456789abcdef0123456789abcdef01234567 (expired)', '0123456789abcdef0123456789abcdef01234567'],
    ['Authorization: SSWS 00Qh3kLmnopQRstuv  # okta key', '00Qh3kLmnopQRstuv'],
    ['Authorization: abcdef0123456789 expired', 'abcdef0123456789'],
    ['Authorization: abcdefghijklmnopqrstuvwx and more', 'abcdefghijklmnopqrstuvwx'],
  ])('redacts a credential-shaped Authorization value wherever it sits (%j)', (text, secret) => {
    const out = scrubSecrets(text);
    expect(out).not.toContain(secret);
    expect(out).toContain('[REDACTED]');
  });

  it.each([
    'Authorization: requests without a token are rejected with 401',
    'Authorization: the header must be set to v2 tokens',
    'Authorization: handled by middleware layer',
  ])('leaves prose after "Authorization:" unchanged (%j)', (line) => {
    expect(scrubSecrets(line)).toBe(line);
  });

  it('a single word of 8+ letters ending the value is redacted (it cannot be told from a token); a shorter one stays', () => {
    expect(scrubSecrets('Authorization: required')).toBe('Authorization: [REDACTED]');
    expect(scrubSecrets('Authorization: none')).toBe('Authorization: none');
  });

  it('leaves plain code unchanged', () => {
    const code = 'export function add(a: number, b: number) { return a + b; }';
    expect(scrubSecrets(code)).toBe(code);
  });
});

describe('evidence folder', () => {
  const meta = { factoryVersion: '1.0.0', harness: 'claude-code', tier: 'high' } as const;

  it('writes meta.json with tier and harness', () => {
    const f = createEvidenceFolder(dir, 'chg-1', meta);
    const m = JSON.parse(readFileSync(join(f.root, 'meta.json'), 'utf8'));
    expect(m.tier).toBe('high');
    expect(m.harness).toBe('claude-code');
    expect(f.changeId).toBe('chg-1');
  });

  it('never writes a ticket token to disk', () => {
    const f = createEvidenceFolder(dir, 'chg-2', meta);
    const p = writeEvidence(f, 'ticket.md', 'deploy with ghp_abcdefghijklmnopqrstuvwxyz0123456789 please');
    const disk = readFileSync(p, 'utf8');
    expect(disk).not.toContain('ghp_');
    expect(disk).toContain('[REDACTED]');
  });

  it('scrubs secretValues through writeEvidence', () => {
    const f = createEvidenceFolder(dir, 'chg-sv', meta);
    const p = writeEvidence(f, 'a.txt', 'pw=hunter2-fake ok', ['hunter2-fake']);
    expect(readFileSync(p, 'utf8')).toBe('pw=[REDACTED] ok');
  });

  it('allows ..foo names but rejects ../x', () => {
    const f = createEvidenceFolder(dir, 'chg-dots', meta);
    expect(() => writeEvidence(f, '..foo', 'y')).not.toThrow();
    expect(() => writeEvidence(f, '../x', 'y')).toThrow();
  });

  it('rejects changeIds containing a path separator', () => {
    expect(() => createEvidenceFolder(dir, 'a/b', meta)).toThrow();
    expect(() => createEvidenceFolder(dir, 'a\\b', meta)).toThrow();
  });

  it('rejects names escaping the folder', () => {
    const f = createEvidenceFolder(dir, 'chg-3', meta);
    expect(() => writeEvidence(f, '../x', 'y')).toThrow();
    expect(() => writeEvidence(f, '/tmp/abs-evidence-x', 'y')).toThrow();
    expect(existsSync(join(f.root, '..', 'x'))).toBe(false);
  });

  it('records gates in meta.json', () => {
    const f = createEvidenceFolder(dir, 'chg-g', { ...meta, gates: ['spec', 'deploy'] });
    expect(JSON.parse(readFileSync(join(f.root, 'meta.json'), 'utf8')).gates).toEqual(['spec', 'deploy']);
  });

  it('rejects writes through a symlinked directory pointing outside the folder', () => {
    const f = createEvidenceFolder(dir, 'chg-sym', meta);
    const outside = mkdtempSync(join(tmpdir(), 'outside-'));
    try {
      symlinkSync(outside, join(f.root, 'link'));
      expect(() => writeEvidence(f, 'link/x.txt', 'y')).toThrow(/escapes/);
      expect(() => writeEvidence(f, 'link/new/x.txt', 'y')).toThrow(/escapes/);
      expect(existsSync(join(outside, 'x.txt'))).toBe(false);
      expect(existsSync(join(outside, 'new'))).toBe(false);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('rejects a dangling symlink as the final component', () => {
    const f = createEvidenceFolder(dir, 'chg-dangle', meta);
    const outside = mkdtempSync(join(tmpdir(), 'outside-'));
    try {
      const target = join(outside, 'pwned.txt');
      symlinkSync(target, join(f.root, 'dangling.txt'));
      expect(() => writeEvidence(f, 'dangling.txt', 'y')).toThrow(/escapes/);
      expect(existsSync(target)).toBe(false);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('rejects changeIds escaping the base dir', () => {
    expect(() => createEvidenceFolder(dir, '../evil', meta)).toThrow();
  });
});

describe('extractCost', () => {
  it('reads total_cost_usd from the fixture', () => {
    expect(extractCost(fixture)).toBe(0.0123);
  });
  it.each([[{}], [null], ['x'], [{ total_cost_usd: '1' }], [{ total_cost_usd: NaN }], [{ total_cost_usd: Infinity }], [{ total_cost_usd: -1 }]])(
    'returns null for %j',
    (v) => {
      expect(extractCost(v)).toBeNull();
    },
  );
});

describe('documentation standard in verification', () => {
  const fill = (id: string, docStandard: boolean) => {
    const f = createEvidenceFolder(dir, id, { factoryVersion: '1', harness: null, tier: 'low', gates: [], ...(docStandard ? { docStandard: 1 as const } : {}) });
    for (const n of ['plan.md', 'test-output.txt', 'review.md']) writeEvidence(f, n, 'x');
    writeEvidence(f, 'test-result.json', '{"exitCode":0}');
    writeEvidence(f, 'cost.json', '{"costUsd":1}');
    for (const id of requiredCheckpointsBefore('done', 'low')) recordCheckpoint(f, { id, source: 'reviewer-subagent', summary: 's', at: 'now' });
    return f;
  };

  it('docStandardOf reads only the exact marker', () => {
    expect(docStandardOf({ docStandard: 1 })).toBe(1);
    expect(docStandardOf({ docStandard: '1' })).toBe(0);
    expect(docStandardOf({})).toBe(0);
    expect(docStandardOf(null)).toBe(0);
  });

  it('verify needs a well-formed pr.md when marked, not when unmarked', () => {
    const old = fill('old', false);
    writeEvidence(old, 'spec.md', '# Spec');
    expect(verifyEvidence(old, 'low', [])).toEqual({ complete: true, missing: [] });

    const f = fill('new', true);
    writeEvidence(f, 'spec.md', GOOD_SPEC);
    expect(verifyEvidence(f, 'low', []).missing).toEqual(['pr.md']);
    writeEvidence(f, 'pr.md', '# PR\n\n## Why\nbecause\n');
    const bad = verifyEvidence(f, 'low', []);
    expect(bad.complete).toBe(false);
    expect(bad.missing).toContain('pr.md (missing section: What changed)');
    writeEvidence(f, 'pr.md', GOOD_PR);
    expect(verifyEvidence(f, 'low', [])).toEqual({ complete: true, missing: [] });
    writeEvidence(f, 'spec.md', '# Spec');
    expect(verifyEvidence(f, 'low', []).missing).toContain('spec.md (missing section: Problem)');
  });

  it('with a Jira key, a marked spec title needs the id', () => {
    const f = fill('jira', true);
    writeEvidence(f, 'spec.md', GOOD_SPEC);
    writeEvidence(f, 'pr.md', GOOD_PR);
    expect(verifyEvidence(f, 'low', []).complete).toBe(true);
    expect(verifyEvidence(f, 'low', [], { jiraKey: 'ABC' }).missing).toEqual(['spec.md (spec title needs a Jira id like ABC-123)']);
  });
});
