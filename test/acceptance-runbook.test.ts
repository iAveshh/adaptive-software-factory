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
  const tables = [mappingTable('acceptance/phase1.md'), mappingTable('acceptance/phase1b.md'), mappingTable('acceptance/phase1c.md')];

  it('every file with an UNVERIFIED marker in docs/ or src/ is in the mapping table of phase1.md, phase1b.md or phase1c.md', () => {
    const r = spawnSync('grep', ['-rlnw', 'UNVERIFIED', 'docs', 'src', '--include=*.md', '--include=*.ts'], { encoding: 'utf8' });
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

  /**
   * Tag convention: every UNVERIFIED in src/**\/*.ts is `UNVERIFIED(<id>[, <id>])` (grep -w: a constant such as CRITERIA_UNVERIFIED_ID is not a marker), ids `cc-*` (Claude, phase1.md),
   * `cp-*` (Copilot, phase1b.md); `oc-*` (OpenCode, phase1c.md) went with OpenCode support (2026-12-16). A per-line id was chosen over matching the free text after UNVERIFIED: that text is
   * prose that gets reworded, so a phrase match is either noisy or brittle, while an id is stable, greppable and forces
   * a runbook row to exist for each new assumption.
   */
  const srcLines = (): { file: string; n: number; line: string }[] => {
    const r = spawnSync('grep', ['-rnw', 'UNVERIFIED', 'src', '--include=*.ts'], { encoding: 'utf8' });
    return r.stdout.split('\n').filter(Boolean).map((l) => {
      const m = /^([^:]+):(\d+):(.*)$/.exec(l)!;
      return { file: m[1]!, n: Number(m[2]), line: m[3]! };
    });
  };
  const idsOf = (line: string): string[] => [...line.matchAll(/UNVERIFIED\(([a-z0-9, -]+)\)/g)].flatMap((m) => m[1]!.split(',').map((x) => x.trim()));

  it('every UNVERIFIED in src/**/*.ts carries an id and the id is in the matching runbook table', () => {
    const hits = srcLines();
    expect(hits.length).toBeGreaterThan(10);
    const problems: string[] = [];
    for (const h of hits) {
      const bare = h.line.replace(/UNVERIFIED\([a-z0-9, -]+\)/g, '').includes('UNVERIFIED');
      if (bare) problems.push(`${h.file}:${h.n} has an UNVERIFIED without an id`);
      for (const id of idsOf(h.line)) {
        const table = id.startsWith('cc-') ? tables[0]! : id.startsWith('cp-') ? tables[1]! : '';
        if (!table) problems.push(`${h.file}:${h.n} id ${id} must start with cc- or cp- (OpenCode support, and its oc- ids, were removed)`);
        else if (!table.includes(`\`${id}\``)) problems.push(`${h.file}:${h.n} id ${id} has no row in the ${id.startsWith('cc-') ? 'phase1' : 'phase1b'} mapping table`);
      }
    }
    expect(problems).toEqual([]);
  });

  /** A mapping row whose source went with OpenCode support (2026-12-16): kept as history, not deleted. */
  const REMOVED = 'removed with OpenCode support (2026-12-16)';
  const removedRows = (t: string): string[] => t.split('\n').filter((l) => l.startsWith('| ') && l.includes(REMOVED));

  it('no runbook table row cites an id that no source line carries (stale rows); only an oc- id on a row marked removed is exempt', () => {
    const used = new Set(srcLines().flatMap((h) => idsOf(h.line)));
    for (const t of tables) {
      for (const l of t.split('\n')) {
        // cc- and cp- ids are checked on every row; an oc- id only on a row without the removed mark.
        const ids = [...l.matchAll(/`((?:cc|cp|oc)-[a-z0-9-]+)`/g)].map((m) => m[1]!).filter((id) => !(id.startsWith('oc-') && l.includes(REMOVED)));
        for (const id of ids) expect(used.has(id), id).toBe(true);
      }
    }
  });

  it('the removed mark appears only in the OpenCode table (phase1c.md), never on a Claude Code or Copilot row', () => {
    expect(removedRows(tables[0]!)).toEqual([]);
    expect(removedRows(tables[1]!)).toEqual([]);
    for (const l of removedRows(tables[2]!)) expect(l, l).not.toMatch(/`(?:cc|cp)-[a-z0-9-]+`/);
  });

  /**
   * The OpenCode ids that were still open when OpenCode support was removed (2026-12-16). The others (oc-v2-schema, oc-base-rule, oc-edit-path-form, oc-policy-syntax, oc-merge,
   * oc-npm-pkg, oc-service, oc-run-flags, oc-output-schema, oc-compat-provider) were confirmed on OpenCode 2.5.1 with a
   * local mock model, or refuted and fixed, and are recorded in phase1c-results.md.
   */
  const OC_IDS = ['oc-managed-dir', 'oc-update-scope', 'oc-provider-env', 'oc-credential-vars', 'oc-config-content', 'oc-selftest-output'];

  it('phase1c.md has one mapping row per oc- id, each marked removed, and the OpenCode research Open items list exactly those ids', () => {
    const inTable = [...tables[2]!.matchAll(/^\| [^|]*\| ids `(oc-[a-z0-9-]+)`/gm)].map((m) => m[1]!).sort();
    expect(inTable).toEqual([...OC_IDS].sort());
    const research = readFileSync('docs/harness-research/opencode.md', 'utf8');
    expect(research.trimEnd().split('\n').filter((l) => l.startsWith('## ')).pop()).toBe('## Open items');
    const open = research.split('## Open items')[1]!;
    const listed = [...open.matchAll(/^\d+\. `(oc-[a-z0-9-]+)`/gm)].map((m) => m[1]!);
    expect(listed.sort()).toEqual([...OC_IDS].sort());
    expect([...open.matchAll(/`(oc-[a-z0-9-]+)`/g)].map((m) => m[1]!).every((i) => OC_IDS.includes(i))).toBe(true);
    // OpenCode support was removed: no source line carries an oc- id any more, and every oc- row says so (kept as history).
    const used = new Set(srcLines().flatMap((h) => idsOf(h.line)));
    for (const id of OC_IDS) expect(used.has(id), id).toBe(false);
    expect([...used].filter((id) => id.startsWith('oc-'))).toEqual([]);
    const marked = removedRows(tables[2]!).map((l) => /ids `(oc-[a-z0-9-]+)`/.exec(l)?.[1]).filter((x): x is string => x !== undefined);
    expect(marked.sort()).toEqual([...OC_IDS].sort());
  });

  it('phase1c.md: every step-0 row and scenario cites a conformance guarantee, it is NOT YET EXECUTED in full, and records step 0 and steps a to f', () => {
    const t = readFileSync('acceptance/phase1c.md', 'utf8');
    expect(t).toContain('NOT YET EXECUTED');
    expect(t.split('\n').filter((l) => /^\| (0\.\d+|[a-k][12]?) \(conformance: [a-g](,[a-g])*\) \|/.test(l))).toHaveLength(18 + 12);
    expect(t.split('\n').filter((l) => /^\| (0\.\d+|[a-k][12]?) \|/.test(l))).toEqual([]);
    const r = readFileSync('acceptance/phase1c-results.md', 'utf8');
    expect(r).toContain('NOT YET EXECUTED');
    // steps a to f ran once; the other scenarios and the prerequisites have not: their rows stay empty
    for (const l of r.split('\n').filter((x) => /^\| (0 |P1|[g-k]|k[12]) /.test(x))) expect(l.split('|').slice(3, -1).every((c) => c.trim() === ''), l).toBe(true);
    const cells = Object.fromEntries(stepCells('acceptance/phase1c-results.md'));
    expect(cells['a']![1], 'a: pushed without a pull request').toBe('Partial');
    for (const step of ['b', 'c', 'd', 'e', 'f']) expect(cells[step]![1], step).toBe('Pass');
    // step 0 was run with a local mock model: every row has a result and evidence, and says what it ran against
    const rows = r.split('\n').filter((x) => /^\| 0\.\d+ /.test(x));
    expect(rows).toHaveLength(18);
    for (const l of rows) {
      const [result, evidence, updated] = l.split('|').slice(3, 6).map((c) => c.trim());
      expect(result, l).not.toBe('');
      expect(evidence, l).not.toBe('');
      expect(updated, l).not.toBe('');
      expect(result, l).toMatch(/2\.5\.1|NOT TESTABLE/);
    }
    // a row that is not fully confirmed keeps its tag; a removed tag belongs to a confirmed (or fixed) row
    const open = rows.filter((l) => /^(NOT TESTABLE|PARTLY)/.test(l.split('|')[3]!.trim()));
    expect(open.map((l) => l.split('|')[1]!.trim())).toEqual(['0.6', '0.7', '0.12', '0.14', '0.17', '0.18']);
    for (const l of rows) {
      for (const m of l.matchAll(/`(oc-[a-z0-9-]+)` (removed|kept)/g)) expect(OC_IDS.includes(m[1]!), `${m[1]} ${m[2]}`).toBe(m[2] === 'kept');
    }
    for (const l of open) expect(l, l).toMatch(/`oc-[a-z0-9-]+` kept/);
  });

  it('phase1.md step 0 has the git-x-y bare-command rows 0.xv-1..3', () => {
    const t = readFileSync('acceptance/phase1.md', 'utf8');
    for (const r of ['0.xv-1', '0.xv-2', '0.xv-3']) expect(t).toContain(`| ${r} |`);
    expect(tables[0]).toMatch(/cc-bare-match.*resolved 2026-12-19/);
  });

  /** The result cells of a results file's scenario rows, by step letter. */
  const stepCells = (path: string): [string, string[]][] =>
    readFileSync(path, 'utf8').split('\n').filter((x) => /^\| ([a-k]|k[12]) /.test(x)).map((l) => [l.split('|')[1]!.trim().split(' ')[0]!, l.split('|').slice(3, -1).map((c) => c.trim())]);

  it('phase1-results.md records the first real run and leaves what it did not exercise empty', () => {
    const r = readFileSync('acceptance/phase1-results.md', 'utf8');
    expect(r).toContain('NOT YET EXECUTED');
    for (const k of ['2026-12-11', 'iAveshh/factory-acceptance', 'pull/6', '0.421515', '402', 'Not exercised']) expect(r, k).toContain(k);
    const cells = Object.fromEntries(stepCells('acceptance/phase1-results.md'));
    expect(Object.keys(cells)).toHaveLength(12);
    expect(cells['k2']!.join(' '), 'k2: an outside push stood in for the agent').toContain('stands in for it');
    for (const step of ['f', 'g', 'i', 'j', 'k1', 'k2']) expect(cells[step]![1], step).toBe('Pass');
    expect(cells['h']![1], 'h: only its CLI part ran').toBe('Partial');
    for (const step of ['a', 'b', 'c', 'd', 'e']) expect(cells[step]![0], step).not.toBe('');
  });

  it('phase1b.md: every step-0 row and scenario cites a shared conformance guarantee, Cursor is DEFERRED, results stay empty', () => {
    const t = readFileSync('acceptance/phase1b.md', 'utf8');
    const rows = t.split('\n').filter((l) => /^\| (0\.\d+|[a-k][12]?) \(conformance: [a-g](,[a-g])*\) \|/.test(l));
    expect(rows).toHaveLength(25 + 12);
    expect(t.split('\n').filter((l) => /^\| (0\.\d+|[a-k][12]?) \|/.test(l))).toEqual([]);
    expect(t).toContain('## Cursor: DEFERRED (owner decision)');
    expect(t).toContain('docs/harness-research/cursor.md#verification-checklist');
    expect(readFileSync('docs/harness-research/cursor.md', 'utf8')).toContain('## Verification checklist');
    for (const f of ['acceptance/phase1b-results.md']) {
      const r = readFileSync(f, 'utf8');
      expect(r).toContain('NOT YET EXECUTED');
      // results templates stay empty: no table row has a filled Observed/Result cell
      for (const l of r.split('\n').filter((x) => /^\| (0\.|P1|[a-k]|[a-k][12]) /.test(x))) expect(l.split('|').slice(3, -1).every((c) => c.trim() === ''), l).toBe(true);
    }
  });

  it('docs/status.md is linked from the old onboarding address, names every UNVERIFIED id and the owner actions, and marks Cursor deferred', () => {
    const st = readFileSync('docs/status.md', 'utf8');
    expect(readFileSync('docs/onboarding.md', 'utf8')).toContain('status.md');
    for (const id of new Set(srcLines().flatMap((h) => idsOf(h.line)))) expect(st, id).toContain(`\`${id}\``);
    for (const k of ['DEFERRED (owner decision)', 'Owner actions', 'ephemeral', '180-day', 'Copilot', 'AGENTS.md', 'acceptance/phase1.md', 'acceptance/phase1b.md', 'acceptance/phase1c.md', 'OpenCode', 'harnessVersion', 'license']) expect(st, k).toContain(k);
    // C2: counts are not hard-coded (they rot); the page names the command that produces them.
    expect(st).toContain('Run `npm test` for the current file and test counts');
  });
});
