import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** The mapping table of a runbook: from its '### UNVERIFIED item' heading to 'Final confirmation'. */
function mappingTable(path: string): string {
  const runbook = readFileSync(path, 'utf8');
  const start = runbook.indexOf('### UNVERIFIED item');
  const end = runbook.indexOf('Final confirmation');
  expect(start, `${path} has no mapping table`).toBeGreaterThan(0);
  expect(end, `${path} has no Final confirmation`).toBeGreaterThan(start);
  return runbook.slice(start, end);
}

describe('acceptance runbook coverage', () => {
  const tables = [mappingTable('acceptance/phase1.md'), mappingTable('acceptance/phase1b.md')];

  it('every file with an UNVERIFIED marker in docs/ or src/ is in the mapping table of phase1.md or phase1b.md', () => {
    const r = spawnSync('grep', ['-rln', 'UNVERIFIED', 'docs', 'src', '--include=*.md', '--include=*.ts'], { encoding: 'utf8' });
    const files = r.stdout.split('\n').filter((f) => f && !f.startsWith('docs/superpowers'));
    expect(files.filter((f) => !tables.some((t) => t.includes(f)))).toEqual([]);
  });

  it('the Copilot research file and adapter are covered by phase1b.md', () => {
    for (const f of ['docs/harness-research/copilot.md', 'src/harness/copilot.ts']) expect(tables[1]!.includes(f), f).toBe(true);
  });

  it('phase1b.md step 0 has a row for every open item of the Copilot research file', () => {
    const open = (readFileSync('docs/harness-research/copilot.md', 'utf8').split('## Open items')[1] ?? '').split('## Decisions')[0]!;
    const items = open.split('\n').filter((l) => /^\d+\. /.test(l)).length;
    expect(items).toBeGreaterThan(0);
    const t = tables[1]!;
    for (let i = 1; i <= items; i++) expect(t, `open item ${i}`).toMatch(new RegExp(`copilot\\.md[^|]*open item ${i}\\b`));
  });

  it('phase1b.md is marked NOT YET EXECUTED and has an empty results template', () => {
    expect(readFileSync('acceptance/phase1b.md', 'utf8')).toContain('NOT YET EXECUTED');
    expect(readFileSync('acceptance/phase1b-results.md', 'utf8')).toContain('NOT YET EXECUTED');
  });
});
