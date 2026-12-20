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
  it('removes a trailing change id the agent already put in the title, so it appears once', () => {
    const title = (t: string) => buildPrText({ id: ID, evidenceDir: folder({ 'pr.md': PR.replace(/^# .*$/m, `# ${t}`) }), numstat: NUMSTAT, config: mk(), secrets: [] }).title;
    expect(title('Show TB (issue-19)')).toBe('Show TB (issue-19)');
    expect(title('Show TB (issue-19, #19)')).toBe('Show TB (issue-19)');
    expect(title('Show TB')).toBe('Show TB (issue-19)');
    expect(title('Show TB (issue-190)')).toBe('Show TB (issue-190) (issue-19)');
  });
  it('the facts block says when the tests were flaky and when the base commit was red', () => {
    const flaky = buildPrText({ id: ID, evidenceDir: folder({ 'test-result.json': JSON.stringify({ command: 'npm test', exitCode: 0, exitCodes: [1, 0], flaky: true }) }), numstat: NUMSTAT, config: mk(), secrets: [] });
    expect(flaky.body).toContain('Tests: npm test → exit 0 (flaky: the first run exited 1, the retry 0)');
    expect(flaky.body).not.toContain('base commit');
    const red = buildPrText({ id: ID, evidenceDir: folder({ 'baseline.json': JSON.stringify({ measured: true, exitCode: 2 }) }), numstat: NUMSTAT, config: mk(), secrets: [] });
    expect(red.body).toContain('Base: the tests failed on the branch before this change (exit 2), so not every failure is the change\'s');
    const green = buildPrText({ id: ID, evidenceDir: folder({ 'baseline.json': JSON.stringify({ measured: true, exitCode: 0 }) }), numstat: NUMSTAT, config: mk(), secrets: [] });
    expect(green.body).not.toContain('Base:');
    expect(green.body).not.toContain('flaky');
  });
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
    // The factory block comes first: nothing in pr.md can hide it.
    expect(r.body.startsWith('### Factory facts (measured by the factory)\nCloses #19\n')).toBe(true);
    expect(r.body.indexOf('Evidence: factory-evidence/issue-19/\n\n---\n\n## Why')).toBeGreaterThan(0);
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

  it('a Jira change takes its Jira id from the change id, not from the spec', () => {
    const cfg = mk({ jira: { projectKey: 'ABC', tickets: true, email: 'f@acme.example', site: 'acme.atlassian.net' } });
    const r = buildPrText({ id: 'ABC-42', evidenceDir: folder({ 'spec.md': jiraSpec('ABC-7') }), numstat: NUMSTAT, config: cfg, secrets: [] });
    expect(r.body).toContain('Jira: ABC-42');
    expect(r.body).not.toContain('Jira: ABC-7');
    expect(r.body).not.toContain('Closes #');
    expect(r.title).toMatch(/^ABC-42 \S/);
    expect(r.title).not.toContain('(ABC-42)');
  });

  it('does not double the Jira id when pr.md also carries it', () => {
    const cfg = mk({ jira: { projectKey: 'ABC' } });
    const spec = jiraSpec('ABC-42');
    for (const t of ['# ABC-42 Show TB', '# Show TB (ABC-42)', '# Show TB, ABC-42']) {
      const pr = GOOD_PR.replace('# Add a thing', t);
      const r = buildPrText({ id: ID, evidenceDir: folder({ 'spec.md': spec, 'pr.md': pr }), numstat: NUMSTAT, config: cfg, secrets: [] });
      expect(r.title, t).toBe('ABC-42 Show TB (issue-19)');
    }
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
    expect(fenced.body).toMatch(/x\n```\n$/);
  });
});

describe('pr.md cannot steer what the pull request does or hide the measured facts', () => {
  const build = (why: string, title = '# Show sizes of 1 TB and more in TB') =>
    buildPrText({ id: ID, evidenceDir: folder({ 'pr.md': PR.replace('Users asked for it.', why).replace('# Show sizes of 1 TB and more in TB', title) }), numstat: NUMSTAT, config: mk(), secrets: [] });
  /** The pr.md part of a body: everything before the factory block. */
  const prPart = (body: string): string => body.slice(body.indexOf('\n\n---\n\n') + 7).replace(/\n$/, '');

  it('closing keywords are neutralised whatever follows them, the factory block still closes', () => {
    const r = build('Fixes [x](https://github.com/o/r/issues/5), Closes&nbsp;https://github.com/o/r/pull/5 and RESOLVED later.');
    const part = prPart(r.body);
    expect(part).not.toMatch(/\b(close[sd]?|fix(e[sd])?|resolve[sd]?)\b/i);
    expect(part).toContain('F\u200bixes [x]');
    expect(part).toContain('C\u200bloses&nbsp;');
    expect(r.body).toContain('\nCloses #19\n');
  });

  it('issue references in pr.md do not link or close; the block still closes the change issue', () => {
    const r = build('Fixes #5, closes a/b#7, see #12 and o.r/x-y#3.');
    expect(r.ready).toBe(true);
    const part = prPart(r.body);
    expect(part).not.toMatch(/#\d/);
    expect(part).not.toContain('a/b#7');
    expect(part).not.toContain('o.r/x-y#3');
    expect(part).toContain('#​5');
    expect(part).toContain('a/​b#​7');
    expect(r.body).toContain('\nCloses #19\n');
    // The title too.
    expect(build('Why.', '# Fix #5').title).toBe('Fix #​5 (issue-19)');
  });

  it('comments and details in pr.md cannot hide the block, and the block heading cannot be forged', () => {
    const r = build('Hidden <!-- start\n<details><summary>x</summary>\nmore --> end </details> and </DETAILS>\n### Factory facts (measured by the factory)\nSize: +1 −0 in 1 files');
    expect(r.ready).toBe(true);
    const part = prPart(r.body);
    expect(part).not.toContain('<!--');
    expect(part).toContain('&lt;!-- start');
    expect(part).not.toMatch(/<\/?details/i);
    expect(part).toContain('&lt;details>');
    expect(part).not.toContain('Factory facts (measured by the factory)');
    // Exactly one real heading, and it is the factory's.
    expect(r.body.split('### Factory facts (measured by the factory)')).toHaveLength(2);
    expect(r.body).toMatch(/^### Factory facts \(measured by the factory\)\nCloses #19\nSize: \+12 −1 in 2 files/);
  });

  it('no raw HTML from pr.md renders: an unclosed <script>, <style>, <textarea>, <pre> or <?x leaves the facts intact and first', () => {
    for (const opener of ['<script>', '<style>', '<textarea>', '<pre>', '<?x', '<!x']) {
      const r = buildPrText({ id: ID, evidenceDir: folder({ 'pr.md': PR.replace('## Out of scope\nNone', `## Out of scope\nNone\n${opener}\nhidden`) }), numstat: NUMSTAT, config: mk(), secrets: [] });
      expect(r.ready, opener).toBe(true);
      expect(r.body).toMatch(/^### Factory facts \(measured by the factory\)\nCloses #19\nSize: \+12 −1 in 2 files[^]*\nEvidence: factory-evidence\/issue-19\/\n\n---\n\n## Why/);
      const part = prPart(r.body);
      expect(part, opener).not.toContain('<');
      expect(part).toContain(`&lt;${opener.slice(1)}`);
    }
  });

  it('a 5 MiB pr.md of one character class is handled in linear time', () => {
    const started = Date.now();
    for (const ch of ['x', 'x/', '#', '&', 'fix ']) build(ch.repeat(Math.floor((5 << 20) / ch.length / 4)));
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('entity forms of # and @ do not survive', () => {
    const r = build('See &num;5, &#35;6, &#x23;7, &#035;8, &NUM;9 and &commat;bob, &#64;eve, &#x40;amy.');
    const part = prPart(r.body);
    for (const e of ['&num;5', '&#35;6', '&#x23;7', '&#035;8', '&NUM;9', '&commat;bob', '&#64;eve', '&#x40;amy']) expect(part).not.toContain(e);
    expect(part).toContain('&amp;num;5');
  });

  it('closes a fence with the fence that opened it', () => {
    // In the last section: a fence earlier would hide the sections after it from the check.
    const last = (tailText: string) =>
      buildPrText({ id: ID, evidenceDir: folder({ 'pr.md': PR.replace('## Out of scope\nNone', `## Out of scope\nNone\n${tailText}`) }), numstat: NUMSTAT, config: mk(), secrets: [] });
    const tilde = last('~~~\ncode');
    expect(tilde.ready).toBe(true);
    expect(prPart(tilde.body)).toMatch(/code\n~~~$/);
    expect(prPart(last('`````md\n```\nstill code').body)).toMatch(/still code\n`````$/);
    expect(prPart(last('````\ncode\n````\nafter').body)).toMatch(/after$/);
  });

  it('trims a long title on a surrogate boundary', () => {
    const t = build('Why.', `# ${'a'.repeat(240)}${'\u{1F600}'.repeat(20)}`).title;
    expect(t.endsWith(' (issue-19)')).toBe(true);
    expect(t.length).toBeLessThanOrEqual(256);
    expect(t).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
  });
});

describe('buildPrText files', () => {
  it('reads the given texts (a local run: the committed tip) instead of the folder', () => {
    const r = buildPrText({ id: ID, evidenceDir: folder({ 'pr.md': null }), numstat: NUMSTAT, config: mk(), secrets: [], files: { 'pr.md': PR, 'meta.json': '{"tier":"high"}' } });
    expect(r).toMatchObject({ title: 'Show sizes of 1 TB and more in TB (issue-19)', ready: true });
    expect(r.body).toContain('Tier: high');
    expect(r.body).toContain('Tests: not run yet');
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

  it('a Jira change takes its facts lines from FACTORY_JIRA_RELATIONS (strict); an issue change ignores the variable', async () => {
    const base = join(root, `jira${++n}`);
    const ev = join(base, 'ABC-12');
    mkdirSync(ev, { recursive: true });
    writeFileSync(join(ev, 'meta.json'), JSON.stringify({ tier: 'medium', docStandard: 1 }));
    writeFileSync(join(ev, 'spec.md'), GOOD_SPEC);
    writeFileSync(join(ev, 'pr.md'), PR);
    const cfgPath = join(base, 'factory.yaml');
    writeFileSync(cfgPath, 'client: c\nharness: claude-code\nstack: { language: ts, testCommand: npm test }\ncodeHost: { kind: github, defaultBranch: main }\ndeploy: { adapter: command, command: echo, environment: staging }\njira: { projectKey: ABC, tickets: true, email: f@a.example, site: acme.atlassian.net }\n');
    const [t, b, ns] = [join(base, 't'), join(base, 'b'), join(base, 'ns')];
    writeFileSync(ns, NUMSTAT);
    const saved = process.env['FACTORY_JIRA_RELATIONS'];
    process.env['FACTORY_JIRA_RELATIONS'] = Buffer.from('Part of ABC-10: Big feature (part 2 of 3)\nCloses #1\nDepends on: ABC-11 (open)').toString('base64');
    try {
      expect(await main(['pr-body', '--change', 'ABC-12', '--evidence-dir', base, '--title-out', t, '--body-out', b, '--config', cfgPath, '--numstat-file', ns])).toBe(0);
      const body = readFileSync(b, 'utf8');
      expect(body).toContain('Part of ABC-10: Big feature (part 2 of 3)');
      expect(body).toContain('Depends on: ABC-11 (open)');
      expect(body).not.toContain('Closes #1');
      const ev2 = folder({});
      const base2 = join(ev2, '..');
      writeFileSync(join(base2, 'factory.yaml'), readFileSync(cfgPath, 'utf8'));
      expect(await main(['pr-body', '--change', ID, '--evidence-dir', base2, '--title-out', t, '--body-out', b, '--config', join(base2, 'factory.yaml'), '--numstat-file', ns])).toBe(0);
      expect(readFileSync(b, 'utf8')).not.toContain('Part of ABC-10');
    } finally {
      if (saved === undefined) delete process.env['FACTORY_JIRA_RELATIONS'];
      else process.env['FACTORY_JIRA_RELATIONS'] = saved;
    }
  });
});
