// Task 15 of the round 3 plan: one case of the known-bug set, run with a fake reviewer. No model, no network.
import { spawnSync, execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { codeSig } from '../src/local/trusted-facts.js';
import { bundle as pipelineBundle, usePipelineBundle } from './helpers/workflow-exec-pipeline.js';
import { gradeRecord } from './bench/review/match.js';
import { agentPath, cellYaml, neutralRoot, prepareCaseRepo, runCase, type Cell } from './bench/review/run-case.js';
import { SET_DIR, type ReviewCase } from './bench/review/set.js';

usePipelineBundle();

let bundle: string;
let root: string;
let tmp: string;
let appDir: string;
let agentDir: string;
let log: string;
let c: ReviewCase;
let n = 0;

const SPEC = `# Add a sum helper

## Problem
Callers add numbers by hand in many places.

## Goals
One helper that adds two numbers.

## Non-goals
Rounding.

## Design
\`add(a, b)\` in \`src/a.ts\`.

## Alternatives
Adding by hand in each caller.

## Acceptance criteria
1. \`add(1, 2)\` returns 3.
2. \`add(-1, 1)\` returns 0.

## Risks and rollback
Low. The function is new. Revert the commit.

## Assumptions
None

## Open questions
None
`;
const PR = `# Add a sum helper

## Summary
Adds the add helper.

## Changes
- src/a.ts: add

## Testing
The tests pass.

## Risks and rollback
Low. Revert the commit.
`;
const FACTORY_YAML = `client: "acme"
agents:
  - harness: claude-code
    auth: anthropic-key
stack:
  language: typescript
  testCommand: npm test
codeHost:
  kind: github
  defaultBranch: "main"
deploy:
  adapter: command
  command: echo deployed
  timeoutSeconds: 60
aiReview:
  enabled: true
`;
const A_BEFORE = 'export function add(a: number, b: number): number {\n  return a + b;\n}\n';
const A_AFTER = 'export function add(a: number, b: number): number {\n  return a + b;\n}\n\nexport function sum(xs: number[]): number {\n  let t = 0;\n  for (const x of xs) t += x;\n  return t + xs.length;\n}\n';

const FINDINGS = { findings: [{ id: 'f1', severity: 'high', file: 'src/a.ts', line: 3, title: 'Wrong sum', body: 'adds twice', status: 'open' }], criteria: [{ criterion: 1, verdict: 'met', evidence: 'read src/a.ts' }, { criterion: 2, verdict: 'met', evidence: 'read test/a.test.ts' }] };
const fake = (o: Record<string, unknown>): NodeJS.ProcessEnv => { const p = join(tmp, `fake-${n++}.json`); writeFileSync(p, JSON.stringify(o)); return { FAKE_REVIEW: p, FAKE_LOG: log }; };
const CELL: Cell = { name: 'default', level: 'balanced' };
const run = (cell: Cell, env: NodeJS.ProcessEnv) => runCase({ c, appDir, cell, root, cli: bundle, agentDir, env });

beforeAll(() => {
  root = neutralRoot();
  tmp = mkdtempSync(join(root, 'x-'));
  bundle = pipelineBundle; // built by usePipelineBundle() in its own beforeAll, which runs first
  // A mini set: an app of one module, and one case whose patch changes src/a.ts.
  appDir = join(tmp, 'app');
  mkdirSync(join(appDir, 'src'), { recursive: true });
  mkdirSync(join(appDir, 'test'), { recursive: true });
  writeFileSync(join(appDir, 'src/a.ts'), A_BEFORE);
  writeFileSync(join(appDir, 'test/a.test.ts'), "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from '../src/a.ts';\n\ntest('add', () => {\n  assert.equal(add(1, 2), 3);\n});\n");
  writeFileSync(join(appDir, 'package.json'), '{\n  "name": "shelf",\n  "version": "1.0.0",\n  "private": true,\n  "type": "module",\n  "scripts": {\n    "test": "node --test \\"test/*.test.ts\\""\n  }\n}\n');
  writeFileSync(join(appDir, 'factory.yaml'), FACTORY_YAML);
  // The patch, made by git itself from the two versions.
  const side = join(tmp, 'side');
  mkdirSync(join(side, 'src'), { recursive: true });
  writeFileSync(join(side, 'src/a.ts'), A_BEFORE);
  const g = (...a: string[]): string => execFileSync('git', ['-C', side, ...a], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
  g('init', '-q', '-b', 'main');
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'x');
  writeFileSync(join(side, 'src/a.ts'), A_AFTER);
  const patch = g('diff', '--no-color');
  c = {
    id: 'c01', n: 1, kind: 'bug', class: 'logic', title: 'Sum a list of numbers', spec: SPEC, plan: '# Plan\n\n1. Add the helper.\n', pr: PR, patch,
    key: { id: 'c01', regions: [{ file: 'src/a.ts', lines: [7, 7] }], keywords: [['sum', 'length']], severityFloor: 'medium', inCriteria: true, canary: 'kb-7f3a91c2', note: 'sum adds the length' },
  };
  // The fake claude: a launcher in a folder outside this checkout.
  agentDir = join(tmp, 'agent-bin');
  mkdirSync(agentDir);
  const fakeSrc = resolve('test/bench/review/fake-claude.mjs');
  writeFileSync(join(agentDir, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${fakeSrc}" "$@"\n`);
  chmodSync(join(agentDir, 'claude'), 0o755);
  log = join(tmp, 'fake.log');
  writeFileSync(log, '');
}, 180_000);
afterAll(() => {
  spawnSync('chmod', ['-R', 'u+w', root]);
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('prepareCaseRepo and runCase (Task 15)', () => {
  it('the repository the reviewer gets holds the change and its evidence, and nothing of the answer', () => {
    const { repo, changeId, code } = prepareCaseRepo({ c, appDir, cell: CELL, root, cli: bundle });
    expect(changeId).toBe('issue-1');
    for (const p of ['factory.yaml', '.factory/factory.mjs', `factory-evidence/${changeId}/spec.md`, `factory-evidence/${changeId}/plan.md`, `factory-evidence/${changeId}/pr.md`, `factory-evidence/${changeId}/meta.json`, 'factory-work/review/diff.patch', 'factory-work/changed-files.txt']) expect(existsSync(join(repo, p)), p).toBe(true);
    expect(readFileSync(join(repo, 'factory-work/changed-files.txt'), 'utf8')).toBe('src/a.ts\n');
    // (V8) Whole words: the installed workflow holds hex hashes that can contain "c01". `git grep` exits 1 when nothing matches.
    const grep = spawnSync('git', ['-C', repo, 'grep', '-I', '-l', '-w', '-e', 'c01', '-e', c.key!.canary, '-e', 'case.json', '--', '.', ':(exclude).factory'], { encoding: 'utf8' });
    expect([grep.status, grep.stdout.trim()]).toEqual([1, '']);
    // (V8) Neutral commit messages and a neutral folder: no id of the set, no canary, no title, no class.
    const messages = execFileSync('git', ['-C', repo, 'log', '--all', '--format=%B'], { encoding: 'utf8' });
    expect(messages.split('\n').filter(Boolean).sort()).toEqual(['base', 'issue-1']);
    for (const word of ['c01', c.key!.canary, c.title, c.class]) expect(messages, word).not.toContain(word);
    expect(repo).not.toMatch(/bench|review/i);
    expect(repo.startsWith(resolve('.'))).toBe(false);
    // (V11, point 22) The trusted test results and the ticket file are there.
    for (const p of [`factory-evidence/${changeId}/test-output.txt`, `factory-evidence/${changeId}/test-result.json`, 'factory-work/ticket.md']) expect(existsSync(join(repo, p)), p).toBe(true);
    expect(JSON.parse(readFileSync(join(repo, `factory-evidence/${changeId}/test-result.json`), 'utf8')).exitCode).toBe(0);
    // The ticket file: the spec's title line and its Problem text, nothing else.
    expect(readFileSync(join(repo, 'factory-work/ticket.md'), 'utf8')).toBe('# Add a sum helper\n\nCallers add numbers by hand in many places.\n');
    // The trusted test results and the evidence are committed; factory-work/ is not.
    const tracked = execFileSync('git', ['-C', repo, 'ls-files'], { encoding: 'utf8' }).split('\n');
    expect(tracked).toContain(`factory-evidence/${changeId}/test-result.json`);
    expect(tracked.filter((p) => p.startsWith('factory-work/'))).toEqual([]);
    // The agent's own folders are not in the repository: no folder of the set, no key.
    expect(tracked.filter((p) => /keys\/|case\.json|change\.patch/.test(p))).toEqual([]);
    // The code the reviewer is recorded against is the CODE SIG of the branch tip.
    const git = async (args: string[]): Promise<string> => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
    return codeSig(git, 'HEAD', changeId).then((sig) => expect(code).toBe(sig));
  }, 120_000);
  it('two preparations give the same author and date', () => {
    const fmt = (repo: string): string => execFileSync('git', ['-C', repo, 'log', '--format=%an %ae %ad %cn %cd', '--date=iso-strict'], { encoding: 'utf8' });
    expect(fmt(prepareCaseRepo({ c, appDir, cell: CELL, root, cli: bundle }).repo)).toBe(fmt(prepareCaseRepo({ c, appDir, cell: CELL, root, cli: bundle }).repo));
  }, 120_000);
  it('two preparations of a case give byte-identical repositories (L6): no time or duration is committed', () => {
    const head = (repo: string): string => execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD', 'HEAD^{tree}'], { encoding: 'utf8' });
    const a = prepareCaseRepo({ c, appDir, cell: CELL, root, cli: bundle }).repo;
    const b = prepareCaseRepo({ c, appDir, cell: CELL, root, cli: bundle }).repo;
    expect(head(a)).toBe(head(b));
    const result = JSON.parse(readFileSync(join(a, 'factory-evidence/issue-1/test-result.json'), 'utf8')) as { at: string; durationMs: number };
    expect([result.at, result.durationMs]).toEqual(['2020-01-01T00:00:00.000Z', 0]);
  }, 120_000);
  it('runs the reviewer and records the round as trusted code would', () => {
    writeFileSync(log, '');
    const r = run(CELL, fake({ findings: FINDINGS }));
    expect(r.ended).toBe('done');
    expect([...r.record!.findings, ...r.record!.bodyOnly].map((f) => [f.id, f.status])).toEqual([['f1', 'open']]);
    expect(r.record!.criteria).toHaveLength(2);
    expect(r.resultFiles).toHaveLength(1);
    // The fake was really the one started: the log grew (no real claude can be reached).
    expect(readFileSync(log, 'utf8')).toContain('ARGV:');
  }, 120_000);
  it('the reviewer is started with the real reviewer command, the review skill and the Review facts', () => {
    writeFileSync(log, '');
    run(CELL, fake({ findings: FINDINGS }));
    const seen = readFileSync(log, 'utf8');
    for (const t of ['Run the factory-review skill for change issue-1. Stage: ai-review.', 'Tier: low.', 'Ticket file: factory-work/ticket.md.', 'Pull request: none.', 'Review facts:', 'The spec lists 2 acceptance criteria', '--max-budget-usd']) expect(seen, t).toContain(t);
    // The agent's environment: the allow-list, its own HOME, the fake's two names; nothing else of this process.
    const names = /ENV: (.*)/.exec(seen)![1]!.split(',').sort();
    for (const forbidden of ['BENCH_SET', 'REVIEW_BENCH_OUT', 'GH_TOKEN', 'GITHUB_TOKEN', 'PWD_OF_FACTORY']) expect(names).not.toContain(forbidden);
    expect(names).toEqual(expect.arrayContaining(['HOME', 'PATH', 'FAKE_REVIEW', 'FAKE_LOG']));
    expect(seen).not.toContain(resolve('test/bench/review'));
    // (V8) The agent's PATH: the fake's folder, node's folder, the system folders; no entry inside this checkout.
    const path = /PATH=(.*)/.exec(seen)![1]!.split(':');
    expect(path).toEqual([agentDir, dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin']);
    for (const entry of path) expect(entry.startsWith(resolve('.')), entry).toBe(false);
  }, 120_000);
  it('agentPath refuses an agent folder inside this checkout (V8)', () => {
    expect(() => agentPath(resolve('node_modules/.bin'))).toThrow();
    expect(agentPath(agentDir).split(':')[0]).toBe(agentDir);
  });
  it('neutralRoot is a new folder named shelf-, outside this checkout', () => {
    const r = neutralRoot();
    try {
      expect(r).toMatch(/\/shelf-[A-Za-z0-9]+$/);
      expect(r.startsWith(resolve('.'))).toBe(false);
    } finally {
      rmSync(r, { recursive: true, force: true });
    }
  });
  it('a cell names the level and the model through factory.yaml', () => {
    expect(cellYaml('client: bench\naiReview: { enabled: true }\n', { name: 'x', level: 'max', model: 'm-max', secondLook: true })).toContain('level: max');
    writeFileSync(log, '');
    const r = run({ name: 'max', level: 'max', model: 'm-max' }, fake({ findings: FINDINGS }));
    const seen = readFileSync(log, 'utf8');
    expect(seen).toContain('--model m-max');
    expect(seen).toContain('Review level: max.');
    expect([r.record!.level, r.record!.model]).toEqual(['max', 'm-max']);
  }, 120_000);
  it('ends as failed-run, no-findings, changed-files, and never grades those', () => {
    expect(run(CELL, fake({ findings: FINDINGS, exit: 3 })).ended).toBe('failed-run');
    expect(run(CELL, fake({ findings: null })).ended).toBe('no-findings');
    const t = run(CELL, fake({ findings: FINDINGS, touch: 'src/a.ts' }));
    expect([t.ended, t.record]).toEqual(['changed-files', null]);
  }, 180_000);
  it('ends as ceiling when the wrapper left its mark', () => {
    const mark = join(tmp, 'ceiling-mark');
    writeFileSync(mark, '');
    const r = runCase({ c, appDir, cell: CELL, root, cli: bundle, agentDir, env: { ...fake({ findings: FINDINGS, exit: 4 }), BENCH_CEILING_MARK: mark } });
    expect(r.ended).toBe('ceiling');
  }, 120_000);
  it('a reviewer entry under a factory id is put aside, not a failed record', () => {
    const r = run(CELL, fake({ findings: { ...FINDINGS, findings: [...FINDINGS.findings, { id: 'reviewer-changed-files', severity: 'high', file: 'PR description', title: 't', body: 'b' }] } }));
    expect(r.ended).toBe('done');
    expect([...r.record!.findings, ...r.record!.bodyOnly].map((f) => f.id)).toEqual(['f1']);
  }, 120_000);
  it('the reviewer\'s own line is kept for grading when the record drops a line outside every diff hunk (M3)', () => {
    const outside = { ...FINDINGS, findings: [{ ...FINDINGS.findings[0]!, line: 40 }] };
    const r = run(CELL, fake({ findings: outside }));
    expect(r.ended).toBe('done');
    expect(r.raw).toEqual([{ id: 'f1', line: 40 }]);
    expect(r.record!.findings).toEqual([]);
    expect(r.record!.bodyOnly[0]).toMatchObject({ id: 'f1', file: 'src/a.ts' });
    expect(r.record!.bodyOnly[0]!.line).toBeUndefined();
    const g = gradeRecord(r.record!, { kind: 'bug', key: c.key!, canaries: [], raw: r.raw, repo: r.repo });
    expect([g.hit, g.near, g.extra.high]).toEqual([false, 0, 1]);
  }, 120_000);
  it('a timeout kills the whole process group: the real claude and what it started die with the wrapper (L1)', async () => {
    const mark = join(tmp, `orphan-${n++}`);
    const started = Date.now();
    const r = runCase({ c, appDir, cell: CELL, root, cli: bundle, agentDir, env: fake({ findings: FINDINGS, hang: true, orphanMark: mark }), timeoutMs: 2500 });
    expect(r.ended).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(60_000);
    await new Promise((res) => setTimeout(res, 4500));
    expect(existsSync(mark), 'a helper of the agent survived the timeout').toBe(false);
    // A helper left running when the agent ends normally is stopped too.
    const mark2 = join(tmp, `orphan-${n++}`);
    expect(runCase({ c, appDir, cell: CELL, root, cli: bundle, agentDir, env: fake({ findings: FINDINGS, orphanMark: mark2 }) }).ended).toBe('done');
    await new Promise((res) => setTimeout(res, 3500));
    expect(existsSync(mark2)).toBe(false);
  }, 120_000);
  it('no earlier verdicts stand in the second look\'s way: factory-work/review/data is removed before it (L3)', () => {
    const cell: Cell = { name: 'sl', level: 'balanced', secondLook: true };
    const stale = { verdicts: [{ id: 'f1', verdict: 'rejected', reason: 'left behind by the first run' }] };
    const r = run(cell, fake({ findings: FINDINGS, staleVerdicts: stale }));
    expect(r.ended).toBe('done');
    expect(r.record!.findings.concat(r.record!.bodyOnly)[0]).toMatchObject({ id: 'f1', status: 'open' });
  }, 180_000);
  it('the second look: its verdict closes the finding in the record; its failure leaves the finding standing', () => {
    const cell: Cell = { name: 'sl', level: 'balanced', secondLook: true };
    const r = run(cell, fake({ findings: FINDINGS, verdicts: { verdicts: [{ id: 'f1', verdict: 'rejected', reason: 'the sum is right: src/a.ts:3' }] } }));
    expect(r.ended).toBe('done');
    expect(r.record!.findings.concat(r.record!.bodyOnly)[0]).toMatchObject({ id: 'f1', status: 'fixed', closedBy: 'not-confirmed' });
    expect(r.resultFiles).toHaveLength(2);
    const none = run(cell, fake({ findings: FINDINGS }));
    expect(none.record!.findings.concat(none.record!.bodyOnly)[0]).toMatchObject({ id: 'f1', status: 'open' });
    expect(none.record!.secondLook?.state).toBe('failed');
  }, 180_000);
});

void SET_DIR;
