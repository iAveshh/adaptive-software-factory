// NOTE: test/fixtures/claude-run.json is HAND-WRITTEN, and the `total_cost_usd`
// field name is UNVERIFIED against a real `claude -p --output-format json` run
// (the claude CLI was not installed when this was written). Confirm both during
// the owner-run Phase 1 acceptance.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scrubSecrets } from '../src/evidence/scrub.js';
import { createEvidenceFolder, writeEvidence } from '../src/evidence/folder.js';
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

  it('rejects names escaping the folder', () => {
    const f = createEvidenceFolder(dir, 'chg-3', meta);
    expect(() => writeEvidence(f, '../x', 'y')).toThrow();
    expect(() => writeEvidence(f, '/tmp/abs-evidence-x', 'y')).toThrow();
    expect(existsSync(join(f.root, '..', 'x'))).toBe(false);
  });

  it('rejects changeIds escaping the base dir', () => {
    expect(() => createEvidenceFolder(dir, '../evil', meta)).toThrow();
  });
});

describe('extractCost', () => {
  it('reads total_cost_usd from the fixture', () => {
    expect(extractCost(fixture)).toBe(0.0123);
  });
  it.each([[{}], [null], ['x'], [{ total_cost_usd: '1' }], [{ total_cost_usd: NaN }], [{ total_cost_usd: -1 }]])(
    'returns null for %j',
    (v) => {
      expect(extractCost(v)).toBeNull();
    },
  );
});
