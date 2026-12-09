import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('acceptance runbook coverage', () => {
  it('every file with an UNVERIFIED marker in docs/ or src/ is in the runbook mapping table', () => {
    const r = spawnSync('grep', ['-rln', 'UNVERIFIED', 'docs', 'src', '--include=*.md', '--include=*.ts'], { encoding: 'utf8' });
    const files = r.stdout.split('\n').filter((f) => f && !f.startsWith('docs/superpowers'));
    const runbook = readFileSync('acceptance/phase1.md', 'utf8');
    const start = runbook.indexOf('### UNVERIFIED item');
    const end = runbook.indexOf('Final confirmation');
    expect(start).toBeGreaterThan(0);
    const table = runbook.slice(start, end);
    expect(files.filter((f) => !table.includes(f))).toEqual([]);
  });
});
