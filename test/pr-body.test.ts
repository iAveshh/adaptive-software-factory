import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { factoryConfigSchema, type FactoryConfig } from '../src/config/schema.js';
import { main } from '../src/cli/main.js';
import { buildPrText, PR_BODY_MAX } from '../src/cli/pr-body.js';
import { GOOD_PR, GOOD_SPEC, jiraSpec } from './helpers/docs.js';

const mk = (over: Record<string, unknown> = {}): FactoryConfig =>
  factoryConfigSchema.parse({
    client: 'c', harness: 'claude-code',
    stack: { language: 'ts', testCommand: 'npm test' },
    codeHost: { kind: 'github', defaultBranch: 'main' },
    deploy: { adapter: 'command', command: 'echo', environment: 'staging' },
    ...over,
  });

const root = mkdtempSync(join(tmpdir(), 'pr-body-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;

const ID = 'issue-19';
const PR = GOOD_PR.replace('# Add a thing', '# Show sizes of 1 TB and more in TB');
const NUMSTAT = '10\t1\tsrc/size.ts\n2\t0\ttest/size.test.ts\n';

/** An evidence folder of change ID with these files (null: absent). */
function folder(files: Record<string, string | null>): string {
  const d = join(root, `f${++n}`, ID);
  mkdirSync(d, { recursive: true });
  const all: Record<string, string | null> = {
    'meta.json': JSON.stringify({ tier: 'medium', docStandard: 1 }),
    'spec.md': GOOD_SPEC,
    'pr.md': PR,
    'test-result.json': JSON.stringify({ command: 'npm run test:factory && npm run typecheck', exitCode: 0 }),
    ...files,
  };
  for (const [k, v] of Object.entries(all)) if (v !== null) writeFileSync(join(d, k), v);
  return d;
}

describe('buildPrText', () => {
  it('builds title and body from pr.md and measured facts', () => {
    const r = buildPrText({ id: ID, evidenceDir: folder({}), numstat: NUMSTAT, config: mk(), secrets: [] });
    expect(r.ready).toBe(true);
    expect(r.title).toBe('Show sizes of 1 TB and more in TB (issue-19)');
    expect(r.body).toContain('## Why\nUsers asked for it.');
    expect(r.body).not.toContain('# Show sizes');
    expect(r.body).toContain('Closes #19');
    expect(r.body).toMatch(/Size: \+12 −1 in 2 files/);
    expect(r.body).not.toContain('Warning:');
    expect(r.body).toContain('Tests: npm run test:factory && npm run typecheck → exit 0');
    expect(r.body).toContain('Tier: medium');
    expect(r.body).toContain('Evidence: factory-evidence/issue-19/');
    expect(r.body).not.toContain('Jira:');
    // The factory block comes after pr.md.
    expect(r.body.indexOf('Closes #19')).toBeGreaterThan(r.body.indexOf('## Out of scope'));
  });

  it('puts the Jira id first in the title and lists it when configured', () => {
    const cfg = mk({ jira: { projectKey: 'ABC' } });
    // The configured key's id wins over another key's id earlier in the title (Ruling 3).
    const spec = jiraSpec('XYZ-7 ABC-42');
    const r = buildPrText({ id: ID, evidenceDir: folder({ 'spec.md': spec }), numstat: NUMSTAT, config: cfg, secrets: [] });
    expect(r.title).toBe('ABC-42 Show sizes of 1 TB and more in TB (issue-19)');
    expect(r.body).toContain('Jira: ABC-42');
    // Not configured: no Jira id even when the spec has one.
    const plain = buildPrText({ id: ID, evidenceDir: folder({ 'spec.md': spec }), numstat: NUMSTAT, config: mk(), secrets: [] });
    expect(plain.title).toBe('Show sizes of 1 TB and more in TB (issue-19)');
    expect(plain.body).not.toContain('Jira:');
    // Configured but no valid id (ABC-0) in the spec: no Jira id.
    const none = buildPrText({ id: ID, evidenceDir: folder({ 'spec.md': jiraSpec('ABC-0') }), numstat: NUMSTAT, config: cfg, secrets: [] });
    expect(none.title).toBe('Show sizes of 1 TB and more in TB (issue-19)');
  });

  it('warns over 400 changed lines', () => {
    const ev = folder({});
    const at = buildPrText({ id: ID, evidenceDir: ev, numstat: '300\t100\ta.ts\n', config: mk(), secrets: [] });
    expect(at.body).not.toContain('Warning:');
    const over = buildPrText({ id: ID, evidenceDir: ev, numstat: '300\t100\ta.ts\n-\t-\timg.png\n1\t0\tb.ts\n', config: mk(), secrets: [] });
    expect(over.body).toContain('Size: +301 −100 in 3 files');
    expect(over.body).toMatch(/Warning: 401 changed lines/);
    const unknown = buildPrText({ id: ID, evidenceDir: ev, numstat: null, config: mk(), secrets: [] });
    expect(unknown.body).toContain('Size: unknown');
  });

  it('falls back when pr.md is missing or malformed', () => {
    for (const pr of [null, PR.replace('## How verified', '## Testing'), '']) {
      const r = buildPrText({ id: ID, evidenceDir: folder({ 'pr.md': pr }), numstat: NUMSTAT, config: mk(), secrets: [] });
      expect(r).toMatchObject({ title: 'Factory change issue-19', ready: false });
      expect(r.body.startsWith('Factory change issue-19 for #19. Tier: medium. Evidence: factory-evidence/issue-19/.\n\nThe description is not ready yet (pr.md missing or incomplete).\n')).toBe(true);
      expect(r.body).toContain('Closes #19');
      expect(r.body).not.toContain('## Why');
    }
    // Missing meta.json and test-result.json, a change that is not an issue, a nonexistent folder: no throw.
    const odd = buildPrText({ id: 'x-1', evidenceDir: folder({ 'meta.json': null, 'test-result.json': '{oops' }), numstat: 'garbage\n', config: mk(), secrets: [] });
    expect(odd.title).toBe('Show sizes of 1 TB and more in TB (x-1)');
    expect(odd.body).toContain('Tests: not run yet');
    expect(odd.body).toContain('Tier: unknown');
    expect(odd.body).not.toContain('Closes');
    const gone = buildPrText({ id: ID, evidenceDir: join(root, 'nope', ID), numstat: '', config: mk(), secrets: [] });
    expect(gone).toMatchObject({ title: 'Factory change issue-19', ready: false });
  });

  it('scrubs secrets, neutralises @mentions and caps at 65,536 characters', () => {
    const secret = 's3cr3t-value-123';
    const pr = PR.replace('Users asked for it.', `Users asked for it, @alice and @org/team. Token ${secret} and ghp_abcdefghijklmnopqrstuvwxyz.\n${'x'.repeat(100_000)}`)
      .replace('# Show sizes of 1 TB and more in TB', '# Ping @bob');
    const r = buildPrText({ id: ID, evidenceDir: folder({ 'pr.md': pr }), numstat: NUMSTAT, config: mk(), secrets: [secret] });
    expect(r.ready).toBe(true);
    expect(r.title).toBe('Ping @​bob (issue-19)');
    expect(r.body).toContain('@​alice and @​org/team');
    expect(r.body).not.toMatch(/@(?!​)/);
    expect(r.body).not.toContain(secret);
    expect(r.body).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz');
    expect(r.body.length).toBeLessThanOrEqual(PR_BODY_MAX);
    expect(PR_BODY_MAX).toBe(65_536);
    expect(r.body).toContain('The description was cut');
    // The measured facts survive the cut.
    expect(r.body).toContain('Closes #19');
    expect(r.body).toContain('Evidence: factory-evidence/issue-19/');
    // An unclosed code fence is closed before the factory block.
    const fenced = buildPrText({ id: ID, evidenceDir: folder({ 'pr.md': PR.replace('## Out of scope\nNone', '## Out of scope\nNone\n```ts\nx') }), numstat: NUMSTAT, config: mk(), secrets: [] });
    expect(fenced.body).toMatch(/x\n```\n\n---\nCloses #19/);
  });
});

describe('factory pr-body', () => {
  it('writes the title and body files; a missing numstat file means size unknown', async () => {
    const ev = folder({});
    const base = join(ev, '..');
    const cfgPath = join(base, 'factory.yaml');
    writeFileSync(cfgPath, 'client: c\nharness: claude-code\nstack: { language: ts, testCommand: npm test }\ncodeHost: { kind: github, defaultBranch: main }\ndeploy: { adapter: command, command: echo, environment: staging }\n');
    const ns = join(base, 'numstat');
    writeFileSync(ns, NUMSTAT);
    const t = join(base, 't');
    const b = join(base, 'b');
    const args = ['pr-body', '--change', ID, '--evidence-dir', base, '--title-out', t, '--body-out', b, '--config', cfgPath];
    expect(await main([...args, '--numstat-file', ns])).toBe(0);
    expect(readFileSync(t, 'utf8')).toBe('Show sizes of 1 TB and more in TB (issue-19)');
    expect(readFileSync(b, 'utf8')).toContain('Size: +12 −1 in 2 files');
    expect(await main([...args, '--numstat-file', join(base, 'absent')])).toBe(0);
    expect(readFileSync(b, 'utf8')).toContain('Size: unknown');
    expect(await main(['pr-body', '--change', ID, '--numstat-file', ns, '--title-out', t])).toBe(2);
  });
});
