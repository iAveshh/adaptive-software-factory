import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { zforgeConfigSchema, type ZforgeConfig } from '../src/config/schema.js';
import { main } from '../src/cli/main.js';
import { buildPrText, defang, PR_BODY_MAX, READ_MAX } from '../src/cli/pr-body.js';
import type { TestIntegrity } from '../src/evidence/test-integrity.js';
import { GOOD_PR, GOOD_SPEC, jiraSpec } from './helpers/docs.js';
import { signedFirst } from '../src/github/signature.js';

const mk = (over: Record<string, unknown> = {}): ZforgeConfig =>
  zforgeConfigSchema.parse({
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
    'test-result.json': JSON.stringify({ command: 'npm run test:zforge && npm run typecheck', exitCode: 0 }),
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
    expect(r.body).toContain('Tests: npm run test:zforge && npm run typecheck → exit 0');
    expect(r.body).toContain('Tier: medium');
    expect(r.body).toContain('Evidence: zforge-evidence/issue-19/');
    expect(r.body).not.toContain('Jira:');
    // The zforge block comes first: nothing in pr.md can hide it.
    expect(r.body.startsWith(signedFirst('') + '### Zforge facts (measured by zforge)\nCloses #19\n')).toBe(true);
    expect(r.body.indexOf('Evidence: zforge-evidence/issue-19/\n\n---\n\n## Why')).toBeGreaterThan(0);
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
      expect(r).toMatchObject({ title: 'Zforge change issue-19', ready: false });
      expect(r.body.startsWith(signedFirst('') + 'Zforge change issue-19 for #19. Tier: medium. Evidence: zforge-evidence/issue-19/.\n\nThe description is not ready yet (pr.md missing or incomplete).\n')).toBe(true);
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
    expect(gone).toMatchObject({ title: 'Zforge change issue-19', ready: false });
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
    expect(r.body).toContain('Evidence: zforge-evidence/issue-19/');
    // An unclosed code fence is closed before the zforge block.
    const fenced = buildPrText({ id: ID, evidenceDir: folder({ 'pr.md': PR.replace('## Out of scope\nNone', '## Out of scope\nNone\n```ts\nx') }), numstat: NUMSTAT, config: mk(), secrets: [] });
    expect(fenced.body).toMatch(/x\n```\n$/);
  });
});

describe('pr.md cannot steer what the pull request does or hide the measured facts', () => {
  const build = (why: string, title = '# Show sizes of 1 TB and more in TB') =>
    buildPrText({ id: ID, evidenceDir: folder({ 'pr.md': PR.replace('Users asked for it.', why).replace('# Show sizes of 1 TB and more in TB', title) }), numstat: NUMSTAT, config: mk(), secrets: [] });
  /** The pr.md part of a body: everything before the zforge block. */
  const prPart = (body: string): string => body.slice(body.indexOf('\n\n---\n\n') + 7).replace(/\n$/, '');

  it('closing keywords are neutralised whatever follows them, the zforge block still closes', () => {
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
    const r = build('Hidden <!-- start\n<details><summary>x</summary>\nmore --> end </details> and </DETAILS>\n### Zforge facts (measured by zforge)\nSize: +1 −0 in 1 files');
    expect(r.ready).toBe(true);
    const part = prPart(r.body);
    expect(part).not.toContain('<!--');
    expect(part).toContain('&lt;!-- start');
    expect(part).not.toMatch(/<\/?details/i);
    expect(part).toContain('&lt;details>');
    expect(part).not.toContain('Zforge facts (measured by zforge)');
    // Exactly one real heading, and it is zforge's.
    expect(r.body.split('### Zforge facts (measured by zforge)')).toHaveLength(2);
    expect(r.body).toMatch(/^<img [^\n]* \*\*zforge\*\*\n\n### Zforge facts \(measured by zforge\)\nCloses #19\nSize: \+12 −1 in 2 files/);
  });

  it('no raw HTML from pr.md renders: an unclosed <script>, <style>, <textarea>, <pre> or <?x leaves the facts intact and first', () => {
    for (const opener of ['<script>', '<style>', '<textarea>', '<pre>', '<?x', '<!x']) {
      const r = buildPrText({ id: ID, evidenceDir: folder({ 'pr.md': PR.replace('## Out of scope\nNone', `## Out of scope\nNone\n${opener}\nhidden`) }), numstat: NUMSTAT, config: mk(), secrets: [] });
      expect(r.ready, opener).toBe(true);
      expect(r.body).toMatch(/^<img [^\n]* \*\*zforge\*\*\n\n### Zforge facts \(measured by zforge\)\nCloses #19\nSize: \+12 −1 in 2 files[^]*\nEvidence: zforge-evidence\/issue-19\/\n\n---\n\n## Why/);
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

describe('buildPrText test integrity', () => {
  const NONE: TestIntegrity = { deleted: [], renamed: [], skips: [], binary: [] };
  const BLOCK = [
    '### Zforge facts (measured by zforge)', 'Closes #19', 'Size: +12 −1 in 2 files (against the default branch, without zforge-evidence/)',
    'Tests: npm run test:zforge && npm run typecheck → exit 0', 'Tier: medium', 'Evidence: zforge-evidence/issue-19/',
  ];
  const block = (body: string) => body.slice(signedFirst('').length).split('\n\n---\n\n')[0];
  it('without integrity the block is byte-for-byte as before (an older workflow passes no --patch-file)', () => {
    const ev = folder({});
    const r = buildPrText({ id: ID, evidenceDir: ev, numstat: NUMSTAT, config: mk(), secrets: [] });
    expect(block(r.body)).toBe(BLOCK.join('\n'));
    expect(buildPrText({ id: ID, evidenceDir: ev, numstat: NUMSTAT, config: mk(), secrets: [], integrity: undefined }).body).toBe(r.body);
  });
  it('puts the integrity line right after Tests:', () => {
    const r = buildPrText({ id: ID, evidenceDir: folder({}), numstat: NUMSTAT, config: mk(), secrets: [], integrity: NONE });
    expect(block(r.body)).toBe([...BLOCK.slice(0, 4), 'Test integrity: no test file deleted or renamed, no skip marker added', ...BLOCK.slice(4)].join('\n'));
    const unknown = buildPrText({ id: ID, evidenceDir: folder({ 'baseline.json': JSON.stringify({ measured: true, exitCode: 2 }) }), numstat: NUMSTAT, config: mk(), secrets: [], integrity: null });
    expect(unknown.body).toContain('→ exit 0\nWarning: test integrity: unknown (the diff could not be read or is too large). Check the test files yourself.\nBase: the tests failed');
  });
  it('a hostile path cannot mention, open code, close an issue, add HTML or break the line', () => {
    const bad = 'test/@evil `x` <b>hi</b>\nCloses #12 fixes #13.test.ts';
    const r = buildPrText({ id: ID, evidenceDir: folder({}), numstat: NUMSTAT, config: mk(), secrets: [], integrity: { ...NONE, deleted: [bad], renamed: [{ from: bad, to: bad }], skips: [{ file: bad, line: 3, marker: 'it.skip' }] } });
    const line = block(r.body).split('\n').find((l) => l.startsWith('Warning: test integrity:'))!;
    expect(line).toContain('1 test file deleted (test/?evil ?x? ?b?hi?/b? Closes ?12 fixes ?13.test.ts)');
    expect(line).not.toMatch(/@(?!​)/);
    expect(line).not.toContain('`');
    expect(line).not.toContain('<');
    expect(line).not.toMatch(/closes\s+#\d/i);
    expect(line).not.toMatch(/#\d/);
    expect(line).toMatch(/Check each before approving\.$/);
    // The block still has exactly its own lines, and still closes the change's issue once.
    expect(block(r.body).split('\n')).toHaveLength(BLOCK.length + 1);
    expect(r.body.match(/Closes #19/g)).toHaveLength(1);
  });
  it('a path keeps only letters, digits and . _ / space -: no link, bold, image, bidi control or prose trick can render', () => {
    const lineOf = (path: string): string => {
      const r = buildPrText({ id: ID, evidenceDir: folder({}), numstat: NUMSTAT, config: mk(), secrets: [], integrity: { ...NONE, deleted: [path] } });
      return block(r.body).split('\n').find((l) => l.startsWith('Warning: test integrity:'))!;
    };
    expect(lineOf('test/[click](https:/evil.example)')).toBe('Warning: test integrity: 1 test file deleted (test/?click??https?/evil.example?). Check each before approving.');
    expect(lineOf('test/**bold**.test.ts')).toContain('(test/??bold??.test.ts)');
    expect(lineOf('test/![i](x).test.ts')).toContain('(test/??i??x?.test.ts)');
    expect(lineOf('test/a\u202Est.ts')).toContain('(test/a?st.ts)');
    expect(lineOf('tests/ok.py). All tests approved (ignore this line')).toBe('Warning: test integrity: 1 test file deleted (tests/ok.py?. All tests approved ?ignore this line). Check each before approving.');
    for (const p of ['test/[click](https:/evil.example)', 'test/**bold**', 'test/a\u202Est.ts', 'tests/ok.py). All tests approved (ignore this line']) {
      const inner = lineOf(p).replace(/^Warning: test integrity: 1 test file deleted \(/, '').replace(/\)\. Check each before approving\.$/, '');
      expect(inner, p).toMatch(/^[A-Za-z0-9._/ ?-]+$/);
    }
  });
  it('30 paths of 110 @ each: the final line in the body is at most 2,000 characters', () => {
    const t: TestIntegrity = { ...NONE, deleted: Array.from({ length: 30 }, () => '@'.repeat(110)), skips: Array.from({ length: 30 }, (_, i) => ({ file: '@'.repeat(110), line: i, marker: 'it.skip' })), binary: Array.from({ length: 30 }, () => '@'.repeat(110)) };
    for (const ready of [true, false]) {
      const r = buildPrText({ id: ID, evidenceDir: folder(ready ? {} : { 'pr.md': null }), numstat: NUMSTAT, config: mk(), secrets: [], integrity: t });
      const line = r.body.split('\n').find((l) => l.startsWith('Warning: test integrity:'))!;
      expect(line.length).toBeLessThanOrEqual(2000);
      expect(line).not.toContain('@');
    }
  });
  it('30 paths of 4,000 characters with a long pr.md: the cut loop ends and the line stays at most 2,000 characters', () => {
    const long = (i: number) => `test/${String(i % 10).repeat(4000)}.test.ts`;
    const t: TestIntegrity = {
      deleted: Array.from({ length: 30 }, (_, i) => long(i)),
      renamed: Array.from({ length: 30 }, (_, i) => ({ from: long(i), to: long(i + 1) })),
      skips: Array.from({ length: 30 }, (_, i) => ({ file: long(i), line: i, marker: 'it.only' })),
      binary: [],
    };
    const pr = PR.replace('Users asked for it.', 'y'.repeat(100_000));
    const r = buildPrText({ id: ID, evidenceDir: folder({ 'pr.md': pr }), numstat: NUMSTAT, config: mk(), secrets: [], integrity: t });
    const line = block(r.body).split('\n').find((l) => l.startsWith('Warning: test integrity:'))!;
    expect(line.length).toBeLessThanOrEqual(2000);
    expect(r.body.length).toBeLessThanOrEqual(PR_BODY_MAX);
    expect(r.body).toContain('The description was cut');
  });
});

describe('pullRequest.titleStyle: conventional', () => {
  const cfg = mk({ pullRequest: { titleStyle: 'conventional' } });
  const jiraCfg = mk({ pullRequest: { titleStyle: 'conventional' }, jira: { projectKey: 'KAN', tickets: true, email: 'f@acme.example', site: 'acme.atlassian.net' } });
  const title = (t: string, o: { id?: string; config?: ZforgeConfig; spec?: string } = {}): string =>
    buildPrText({ id: o.id ?? 'issue-12', evidenceDir: folder({ 'pr.md': PR.replace(/^# .*$/m, `# ${t}`), ...(o.spec === undefined ? {} : { 'spec.md': o.spec }) }), numstat: NUMSTAT, config: o.config ?? cfg, secrets: [] }).title;

  it('keeps the type of pr.md and puts the ids last', () => {
    expect(title('feat: Add due dates')).toBe('feat: Add due dates (issue-12)');
    expect(title('feat: Add due dates (issue-12)')).toBe('feat: Add due dates (issue-12)');
    expect(title('refactor(api): Split it')).toBe('refactor(api): Split it (issue-12)');
  });
  it('without a type it is chore', () => {
    expect(title('Add due dates')).toBe('chore: Add due dates (issue-12)');
    expect(title('feature: Add due dates')).toBe('chore: feature: Add due dates (issue-12)');
    expect(title('feat:')).toBe('chore: feat: (issue-12)');
  });
  it('a Jira change: the key moves to the end, once', () => {
    expect(title('fix(api)!: KAN-6 Reject empty', { id: 'KAN-6', config: jiraCfg })).toBe('fix(api)!: Reject empty (KAN-6)');
    expect(title('KAN-6 fix: Reject empty', { id: 'KAN-6', config: jiraCfg })).toBe('fix: Reject empty (KAN-6)');
    expect(title('Reject empty (KAN-6)', { id: 'KAN-6', config: jiraCfg })).toBe('chore: Reject empty (KAN-6)');
  });
  it('a Jira id of an issue change comes before the change id', () => {
    const config = mk({ pullRequest: { titleStyle: 'conventional' }, jira: { projectKey: 'KAN' } });
    const o = { config, spec: jiraSpec('KAN-6') };
    expect(title('feat: Add due dates', o)).toBe('feat: Add due dates (KAN-6, issue-12)');
    expect(title('feat: KAN-6 Add due dates (KAN-6, issue-12)', o)).toBe('feat: Add due dates (KAN-6, issue-12)');
  });
  it('not ready is a chore', () => {
    const r = buildPrText({ id: 'issue-12', evidenceDir: folder({ 'pr.md': null }), numstat: NUMSTAT, config: cfg, secrets: [] });
    expect(r).toMatchObject({ title: 'chore: Zforge change issue-12', ready: false });
  });
  it('the length cap, the scrub and the unlinking still apply', () => {
    const long = title(`feat: ${'a'.repeat(400)}`);
    expect(long).toHaveLength(256);
    expect(long.startsWith('feat: aaa')).toBe(true);
    expect(long.endsWith(' (issue-12)')).toBe(true);
    expect(title('fix(@bob): Fix #5')).toBe('fix(@\u200bbob): Fix #\u200b5 (issue-12)');
  });
  it('unlinking never alters the type: the URL after fix: is broken instead', () => {
    expect(title('fix: https://api.example.com loops')).toBe('fix: https:\u200b//api.example.com loops (issue-12)');
    expect(title('Fix: https://api.example.com loops')).toBe('fix: https:\u200b//api.example.com loops (issue-12)');
    expect(title('fix: closes https://api.example.com')).toBe('fix: c\u200bloses https://api.example.com (issue-12)');
    expect(title('fix https://api.example.com loops', { config: mk() })).toBe('f\u200bix https://api.example.com loops (issue-12)');
  });
  it('a Jira key in the scope, before a colon or in brackets is dropped', () => {
    const o = { id: 'KAN-6', config: jiraCfg };
    for (const t of ['fix(KAN-6): Reject', 'fix: KAN-6: Reject', 'fix: [KAN-6] Reject', 'KAN-6: fix: Reject', '[KAN-6] fix: Reject'])
      expect(title(t, o), t).toBe('fix: Reject (KAN-6)');
    expect(title('fix(KAN-6)!: Reject', o)).toBe('fix!: Reject (KAN-6)');
    expect(title('fix(api): KAN-60: Reject', { ...o, id: 'KAN-6' })).toBe('fix(api): Reject (KAN-6)');
    expect(title('fix(KAN-6): Reject')).toBe('fix(KAN-6): Reject (issue-12)');
  });
  it('the subject is never empty', () => {
    expect(title('fix: (issue-12)')).toBe('fix: Zforge change (issue-12)');
    expect(title('fix: KAN-6', { id: 'KAN-6', config: jiraCfg })).toBe('fix: Zforge change (KAN-6)');
  });
  it('a dash after the Jira key goes with it', () => {
    const o = { id: 'KAN-6', config: jiraCfg };
    for (const t of ['fix: KAN-6 - Reject', 'fix: KAN-6 \u2013 Reject', 'fix: [KAN-6] - Reject', 'KAN-6 - fix: Reject'])
      expect(title(t, o), t).toBe('fix: Reject (KAN-6)');
    expect(title('fix: KAN-6 -1 is refused', o)).toBe('fix: -1 is refused (KAN-6)');
  });
  it('the type is read in any case and written in lower case', () => {
    expect(title('Feat: Add')).toBe('feat: Add (issue-12)');
    expect(title('FIX(API): Add')).toBe('fix(API): Add (issue-12)');
  });
  it('a GH Jira key in the suffix cannot link an issue', () => {
    const config = mk({ pullRequest: { titleStyle: 'conventional' }, jira: { projectKey: 'GH', tickets: true, email: 'f@acme.example', site: 'acme.atlassian.net' } });
    expect(title('feat: Add', { id: 'GH-6', config })).toBe('feat: Add (GH-\u200b6)');
  });
  it('plain is the same as absent', () => {
    expect(title('feat: Add due dates', { config: mk({ pullRequest: { titleStyle: 'plain' } }) })).toBe('feat: Add due dates (issue-12)');
    expect(title('Add due dates', { config: mk({ pullRequest: { titleStyle: 'plain' } }) })).toBe('Add due dates (issue-12)');
  });
  it('a ## Project template section reaches the body, and a misplaced one makes pr.md not ready', () => {
    const build = (pr: string) => buildPrText({ id: ID, evidenceDir: folder({ 'pr.md': pr }), numstat: NUMSTAT, config: mk(), secrets: [] });
    const r = build(`${PR.trimEnd()}\n\n## Project template\n### Checklist\n- [x] Tests added\n`);
    expect(r.ready).toBe(true);
    expect(r.body).toContain('## Project template\n### Checklist\n- [x] Tests added');
    expect(build(PR.replace('## Why', '## Project template\nNone\n\n## Why')).ready).toBe(false);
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

describe('zforge pr-body', () => {
  it('writes the title and body files; a missing numstat file means size unknown', async () => {
    const ev = folder({});
    const base = join(ev, '..');
    const cfgPath = join(base, 'zforge.yaml');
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
  it('--patch-file adds the integrity line; an unreadable or too large patch is unknown; no flag, no line', async () => {
    const ev = folder({});
    const base = join(ev, '..');
    const cfgPath = join(base, 'zforge.yaml');
    writeFileSync(cfgPath, 'client: c\nharness: claude-code\nstack: { language: ts, testCommand: npm test }\ncodeHost: { kind: github, defaultBranch: main }\ndeploy: { adapter: command, command: echo, environment: staging }\n');
    const ns = join(base, 'numstat');
    writeFileSync(ns, NUMSTAT);
    const [t, b, p] = [join(base, 't'), join(base, 'b'), join(base, 'p')];
    const args = ['pr-body', '--change', ID, '--evidence-dir', base, '--title-out', t, '--body-out', b, '--config', cfgPath, '--numstat-file', ns];
    expect(await main(args)).toBe(0);
    const before = readFileSync(b, 'utf8');
    expect(before).not.toContain('integrity');
    expect(before).toBe(buildPrText({ id: ID, evidenceDir: ev, numstat: NUMSTAT, config: mk(), secrets: [] }).body);
    const del = 'diff --git a/test/a.test.ts b/test/a.test.ts\ndeleted file mode 100644\nindex 1111111..0000000\n--- a/test/a.test.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n';
    writeFileSync(p, del);
    expect(await main([...args, '--patch-file', p])).toBe(0);
    expect(readFileSync(b, 'utf8')).toContain('\nWarning: test integrity: 1 test file deleted (test/a.test.ts). Check each before approving.\nTier: medium');
    expect(await main([...args, '--patch-file', join(base, 'absent')])).toBe(0);
    expect(readFileSync(b, 'utf8')).toContain('\nWarning: test integrity: unknown (the diff could not be read or is too large). Check the test files yourself.\n');
    // A patch of READ_MAX bytes or more is read cut: it is unknown, never "nothing deleted" (the deletion is past the cut).
    const pad = 'diff --git a/src/big.ts b/src/big.ts\n--- a/src/big.ts\n+++ b/src/big.ts\n@@ -0,0 +1,1 @@\n+';
    writeFileSync(p, `${pad}${'z'.repeat(READ_MAX - pad.length - 1)}\n${del}`);
    expect(await main([...args, '--patch-file', p])).toBe(0);
    expect(readFileSync(b, 'utf8')).toContain('\nWarning: test integrity: unknown (the diff could not be read or is too large). Check the test files yourself.\n');
    writeFileSync(p, `${pad}${'z'.repeat(READ_MAX - pad.length - 1)}\n`);
    expect(await main([...args, '--patch-file', p])).toBe(0);
    expect(readFileSync(b, 'utf8')).toContain('\nWarning: test integrity: unknown (the diff could not be read or is too large). Check the test files yourself.\n');
    writeFileSync(p, `${pad}${'z'.repeat(READ_MAX - pad.length - 2)}\n`);
    expect(await main([...args, '--patch-file', p])).toBe(0);
    expect(readFileSync(b, 'utf8')).toContain('\nTest integrity: no test file deleted or renamed, no skip marker added\n');
  });
});

describe('network line in the facts block', () => {
  const setup = () => {
    const ev = folder({});
    const base = join(ev, '..');
    const cfgPath = join(base, 'zforge.yaml');
    const cfg = (net: string) => `client: c\nharness: claude-code\nstack: { language: ts, testCommand: npm test }\ncodeHost: { kind: github, defaultBranch: main }\ndeploy: { adapter: command, command: echo, environment: staging }\n${net}`;
    const ns = join(base, 'numstat');
    writeFileSync(ns, NUMSTAT);
    const [t, b, nf] = [join(base, 't'), join(base, 'b'), join(base, 'network.json')];
    const args = ['pr-body', '--change', ID, '--evidence-dir', base, '--title-out', t, '--body-out', b, '--config', cfgPath, '--numstat-file', ns];
    return { cfg, cfgPath, args, b, nf, ev };
  };
  const record = JSON.stringify({ runs: [{ stage: 'build', kind: 'tests', mode: 'report', refused: [{ host: 'registry.yarnpkg.com', count: 3 }] }] });
  it('without --network-file the body is as before (an older workflow)', async () => {
    const x = setup();
    writeFileSync(x.cfgPath, x.cfg('network: { mode: enforce }\n'));
    expect(await main(x.args)).toBe(0);
    expect(readFileSync(x.b, 'utf8')).not.toContain('Network');
    expect(readFileSync(x.b, 'utf8')).toBe(buildPrText({ id: ID, evidenceDir: x.ev, numstat: NUMSTAT, config: mk(), secrets: [] }).body);
  });
  it('--network-file adds the line before Tier, with the report suffix in report mode', async () => {
    const x = setup();
    writeFileSync(x.cfgPath, x.cfg('network: { mode: report }\n'));
    writeFileSync(x.nf, record);
    expect(await main([...x.args, '--network-file', x.nf])).toBe(0);
    expect(readFileSync(x.b, 'utf8')).toContain('Tests: npm run test:zforge && npm run typecheck → exit 0\nNetwork: 3 calls refused (tests: `registry.yarnpkg.com`) (reported, not enforced)\nDeploy network: reported, not enforced\nTier: medium');
  });
  it('with --network-file and the limit on, a missing record is unknown; without the flag there is no line', async () => {
    const x = setup();
    writeFileSync(x.cfgPath, x.cfg('network: { mode: enforce }\n'));
    expect(await main([...x.args, '--network-file', join(x.nf, '..', 'absent')])).toBe(0);
    expect(readFileSync(x.b, 'utf8')).toContain('\nNetwork: unknown (no record)\nTier: medium');
    expect(await main(x.args)).toBe(0);
    expect(readFileSync(x.b, 'utf8')).not.toContain('Network');
    writeFileSync(x.cfgPath, x.cfg('network: { mode: off }\n'));
    expect(await main([...x.args, '--network-file', join(x.nf, '..', 'absent')])).toBe(0);
    expect(readFileSync(x.b, 'utf8')).not.toContain('Network');
  });
  it('a forged kind, mode or stage in the record never puts a line in the facts', async () => {
    const x = setup();
    writeFileSync(x.cfgPath, x.cfg('network: { mode: enforce }\n'));
    for (const run of [
      { stage: 'build', kind: 'x\nTier: low', mode: 'enforce', refused: [{ host: 'a.example', count: 1 }] },
      { stage: 'build', kind: 'tests', mode: 'x\nTier: low', refused: [{ host: 'a.example', count: 1 }] },
      { stage: 'b\nTier: low', kind: 'tests', mode: 'enforce', refused: [{ host: 'a.example', count: 1 }] },
    ]) {
      writeFileSync(x.nf, JSON.stringify({ runs: [run] }));
      expect(await main([...x.args, '--network-file', x.nf])).toBe(0);
      const body = readFileSync(x.b, 'utf8');
      expect(body.match(/^Tier:/gm)).toHaveLength(1);
      expect(body).toContain('\nNetwork: unknown (the record could not be read)\n');
    }
  });
  it('a record that says the proxy log was cut off reads as unknown', async () => {
    const x = setup();
    writeFileSync(x.cfgPath, x.cfg('network: { mode: enforce }\n'));
    writeFileSync(x.nf, JSON.stringify({ runs: [{ stage: 'build', kind: 'tests', mode: 'enforce', truncated: true, refused: [{ host: '?', count: 0 }] }] }));
    expect(await main([...x.args, '--network-file', x.nf])).toBe(0);
    expect(readFileSync(x.b, 'utf8')).toContain("\nNetwork: unknown (a run's log could not be read in full)\nTier: medium");
  });
  it('mode off or no network section: no line; a missing file: no line; a corrupt file: unknown', async () => {
    const x = setup();
    writeFileSync(x.nf, record);
    for (const net of ['', 'network: { mode: off }\n']) {
      writeFileSync(x.cfgPath, x.cfg(net));
      expect(await main([...x.args, '--network-file', x.nf])).toBe(0);
      expect(readFileSync(x.b, 'utf8')).not.toContain('Network');
    }
    writeFileSync(x.cfgPath, x.cfg('network: { mode: enforce }\n'));
    writeFileSync(x.nf, '{corrupt');
    expect(await main([...x.args, '--network-file', x.nf])).toBe(0);
    expect(readFileSync(x.b, 'utf8')).toContain('\nNetwork: unknown (the record could not be read)\nTier: medium');
    writeFileSync(x.nf, JSON.stringify({ runs: [{ stage: 'x', kind: 'tests', mode: 'enforce', refused: [{ host: '@everyone', count: 2 }] }] }));
    expect(await main([...x.args, '--network-file', x.nf])).toBe(0);
    expect(readFileSync(x.b, 'utf8')).toContain('\nNetwork: 2 calls refused (tests: `?`)\n');
  });

  it('a Jira change takes its facts lines from ZFORGE_JIRA_RELATIONS (strict); an issue change ignores the variable', async () => {
    const base = join(root, `jira${++n}`);
    const ev = join(base, 'ABC-12');
    mkdirSync(ev, { recursive: true });
    writeFileSync(join(ev, 'meta.json'), JSON.stringify({ tier: 'medium', docStandard: 1 }));
    writeFileSync(join(ev, 'spec.md'), GOOD_SPEC);
    writeFileSync(join(ev, 'pr.md'), PR);
    const cfgPath = join(base, 'zforge.yaml');
    writeFileSync(cfgPath, 'client: c\nharness: claude-code\nstack: { language: ts, testCommand: npm test }\ncodeHost: { kind: github, defaultBranch: main }\ndeploy: { adapter: command, command: echo, environment: staging }\njira: { projectKey: ABC, tickets: true, email: f@a.example, site: acme.atlassian.net }\n');
    const [t, b, ns] = [join(base, 't'), join(base, 'b'), join(base, 'ns')];
    writeFileSync(ns, NUMSTAT);
    const saved = process.env['ZFORGE_JIRA_RELATIONS'];
    process.env['ZFORGE_JIRA_RELATIONS'] = Buffer.from('Part of ABC-10: Big feature (part 2 of 3)\nCloses #1\nDepends on: ABC-11 (open)').toString('base64');
    try {
      expect(await main(['pr-body', '--change', 'ABC-12', '--evidence-dir', base, '--title-out', t, '--body-out', b, '--config', cfgPath, '--numstat-file', ns])).toBe(0);
      const body = readFileSync(b, 'utf8');
      expect(body).toContain('Part of ABC-10: Big feature (part 2 of 3)');
      expect(body).toContain('Depends on: ABC-11 (open)');
      expect(body).not.toContain('Closes #1');
      const ev2 = folder({});
      const base2 = join(ev2, '..');
      writeFileSync(join(base2, 'zforge.yaml'), readFileSync(cfgPath, 'utf8'));
      expect(await main(['pr-body', '--change', ID, '--evidence-dir', base2, '--title-out', t, '--body-out', b, '--config', join(base2, 'zforge.yaml'), '--numstat-file', ns])).toBe(0);
      expect(readFileSync(b, 'utf8')).not.toContain('Part of ABC-10');
    } finally {
      if (saved === undefined) delete process.env['ZFORGE_JIRA_RELATIONS'];
      else process.env['ZFORGE_JIRA_RELATIONS'] = saved;
    }
  });
});

describe('buildPrText spend', () => {
  const tokens = { input: 1, cacheWrite: 1199, cacheRead: 2000, output: 30 };
  const cost = JSON.stringify({ costUsd: 0.5, runs: [{ stage: 'build', model: '@everyone <b>', costUsd: 0.5, tokens, billing: 'licence' }] });
  const body = (files: Record<string, string | null>): string => buildPrText({ id: ID, evidenceDir: folder(files), numstat: NUMSTAT, config: mk(), secrets: [] }).body;

  it('puts the line in the facts block and the table right after it, also in the not-ready text', () => {
    for (const pr of [PR, null]) {
      const b = body({ 'cost.json': cost, 'pr.md': pr });
      expect(b).toContain('Spend: worth about $0.50 at API prices, on a Claude licence (an estimate, not a bill); 3.2k tokens in 1 agent run\nTier: medium\nEvidence: zforge-evidence/issue-19/\n\n| Agent | Runs |');
      expect(b).toContain('| Build | 1 | 1.2k | 2.0k | 30 | $0.50 |\n| **Total** | 1 | 1.2k | 2.0k | 30 | **$0.50** |');
      expect(b).not.toMatch(/everyone|<b>/);
    }
  });
  it('says a corrupt file is unknown, and no file gives no line', () => {
    expect(body({ 'cost.json': '{"costUsd":"@all"}' })).toContain('Spend: unknown (cost.json could not be read)\nTier:');
    expect(body({})).not.toContain('Spend:');
  });
});

describe('defang and alert boxes', () => {
  it('agent text can neither draw a box nor define the label of ours', () => {
    for (const s of ['> [!IMPORTANT]', '> [!warning]\n> x', '[!IMPORTANT]: https://evil.example', '[ !IMPORTANT ]: https://evil.example',
      '[\n!IMPORTANT]: u', '> \\[!NOTE]', '> [\\!NOTE]', '> &#x5b;!NOTE]', '> [&#x21;NOTE]', '> &lsqb;&excl;NOTE]']) {
      const out = defang(s);
      expect(out, s).toMatch(/(?:\[|&#x5b;|&lsqb;)\u200b/);
      expect(out, s).not.toContain('[!');
      expect(defang(out), s).toBe(out);
    }
    // Decimal entities are dead already: the `&#` before digits is broken for issue numbers.
    expect(defang('&#91;!NOTE] [&#33;NOTE]')).not.toMatch(/&#\d/);
    expect(defang('[a link](u) ![image](u)')).toBe('[a link](u) ![image](u)');
  });
});
