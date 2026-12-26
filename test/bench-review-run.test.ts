// Task 15 of the round 3 plan: one case of the known-bug set, run with a fake reviewer. No model, no network.
import { spawnSync, execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { codeSig } from '../src/local/trusted-facts.js';
import { bundle as pipelineBundle, usePipelineBundle } from './helpers/workflow-exec-pipeline.js';
import { gradeRecord } from './bench/review/match.js';
import { agentAccount, liveProcesses, openForAgent } from './bench/review/isolation.js';
import { agentPath, APP_CONFIG, cellYaml, MAX_FINDINGS_BYTES, neutralApp, neutralRoot, prepareCaseRepo, removeTrustedHome, runCase, trustedEnv, type Cell } from './bench/review/run-case.js';
import { readRunResult } from './bench/budget.js';
import { reviewSummary, reviewTrialJson, summaryMarkdown } from './bench/review/record.js';
import { SET_DIR, type ReviewCase } from './bench/review/set.js';
import { installZforge } from '../src/install/install.js';
import { freshRegistry } from './helpers/fresh-fixture.js';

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
const ZFORGE_YAML = `client: "acme"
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

const FINDINGS = { findings: [{ id: 'f1', severity: 'high', file: 'src/a.ts', line: 3, title: 'Wrong sum', body: 'adds twice', status: 'open' }], criteria: [{ criterion: 1, verdict: 'met', evidence: 'read src/a.ts', by: 'code', file: 'src/a.ts', line: 1, why: 'fixture' }, { criterion: 2, verdict: 'met', evidence: 'read test/a.test.ts', by: 'code', file: 'src/a.ts', line: 2, why: 'fixture' }], load: { needed: false, why: 'fixture' } };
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
  writeFileSync(join(appDir, APP_CONFIG), ZFORGE_YAML);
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
    id: 'c01', n: 1, tier: 'base', kind: 'bug', class: 'logic', title: 'Sum a list of numbers', spec: SPEC, plan: '# Plan\n\n1. Add the helper.\n', pr: PR, patch,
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
    for (const p of ['zforge.yaml', '.zforge/zforge.mjs', `zforge-evidence/${changeId}/spec.md`, `zforge-evidence/${changeId}/plan.md`, `zforge-evidence/${changeId}/pr.md`, `zforge-evidence/${changeId}/meta.json`, 'zforge-work/review/diff.patch', 'zforge-work/changed-files.txt']) expect(existsSync(join(repo, p)), p).toBe(true);
    expect(existsSync(join(repo, APP_CONFIG))).toBe(false); // the app's own file is not left beside the neutral one
    expect(readFileSync(join(repo, 'zforge-work/changed-files.txt'), 'utf8')).toBe('src/a.ts\n');
    // (V8) Whole words: the installed workflow holds hex hashes that can contain "c01". `git grep` exits 1 when nothing matches.
    const grep = spawnSync('git', ['-C', repo, 'grep', '-I', '-l', '-w', '-e', 'c01', '-e', c.key!.canary, '-e', 'case.json', '--', '.', ':(exclude).zforge'], { encoding: 'utf8' });
    expect([grep.status, grep.stdout.trim()]).toEqual([1, '']);
    // (V8) Neutral commit messages and a neutral folder: no id of the set, no canary, no title, no class.
    const messages = execFileSync('git', ['-C', repo, 'log', '--all', '--format=%B'], { encoding: 'utf8' });
    expect(messages.split('\n').filter(Boolean).sort()).toEqual(['base', 'issue-1']);
    for (const word of ['c01', c.key!.canary, c.title, c.class]) expect(messages, word).not.toContain(word);
    expect(repo).not.toMatch(/bench|review/i);
    expect(repo.startsWith(resolve('.'))).toBe(false);
    // (V11, point 22) The trusted test results and the ticket file are there.
    for (const p of [`zforge-evidence/${changeId}/test-output.txt`, `zforge-evidence/${changeId}/test-result.json`, 'zforge-work/ticket.md']) expect(existsSync(join(repo, p)), p).toBe(true);
    expect(JSON.parse(readFileSync(join(repo, `zforge-evidence/${changeId}/test-result.json`), 'utf8')).exitCode).toBe(0);
    // The ticket file: the spec's title line and its Problem text, nothing else.
    expect(readFileSync(join(repo, 'zforge-work/ticket.md'), 'utf8')).toBe('# Add a sum helper\n\nCallers add numbers by hand in many places.\n');
    // The trusted test results and the evidence are committed; zforge-work/ is not.
    const tracked = execFileSync('git', ['-C', repo, 'ls-files'], { encoding: 'utf8' }).split('\n');
    expect(tracked).toContain(`zforge-evidence/${changeId}/test-result.json`);
    expect(tracked.filter((p) => p.startsWith('zforge-work/'))).toEqual([]);
    // The agent's own folders are not in the repository: no folder of the set, no key.
    expect(tracked.filter((p) => /keys\/|case\.json|change\.patch/.test(p))).toEqual([]);
    // The code the reviewer is recorded against is the CODE SIG of the branch tip.
    const git = async (args: string[]): Promise<string> => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
    return codeSig(git, 'HEAD', changeId).then((sig) => expect(code).toBe(sig));
  }, 120_000);
  it('base.patch is committed on main as base, before the change; diff.patch holds only the change', () => {
    const base = 'diff --git a/src/extra.ts b/src/extra.ts\nnew file mode 100644\n--- /dev/null\n+++ b/src/extra.ts\n@@ -0,0 +1 @@\n+export const extra = 1;\n';
    const hard: ReviewCase = { ...c, tier: 'hard', hardness: 'outside-diff', base };
    const { repo } = prepareCaseRepo({ c: hard, appDir, cell: CELL, root, cli: bundle });
    const git = (...a: string[]): string => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' });
    expect(git('show', 'main:src/extra.ts')).toBe('export const extra = 1;\n');
    expect(git('log', '-1', '--format=%s', 'main').trim()).toBe('base');
    expect(git('log', '--all', '--format=%s').split('\n').filter(Boolean).sort()).toEqual(['base', 'issue-1']);
    expect(readFileSync(join(repo, 'zforge-work/review/diff.patch'), 'utf8')).not.toContain('src/extra.ts');
    expect(readFileSync(join(repo, 'zforge-work/changed-files.txt'), 'utf8')).toBe('src/a.ts\n');
    const grep = spawnSync('git', ['-C', repo, 'grep', '-I', '-l', '-w', '-e', 'c01', '-e', c.key!.canary, '-e', 'outside-diff', '--', '.', ':(exclude).zforge'], { encoding: 'utf8' });
    expect([grep.status, grep.stdout.trim()]).toEqual([1, '']);
  }, 120_000);
  it('a case without base.patch prepares the same repository as before', () => {
    const tree = (repo: string): string => execFileSync('git', ['-C', repo, 'rev-parse', 'main^{tree}'], { encoding: 'utf8' }).trim();
    const { repo } = prepareCaseRepo({ c, appDir, cell: CELL, root, cli: bundle });
    // The old steps by hand: copy the app, write zforge.yaml, install zforge, commit.
    const old = mkdtempSync(join(root, 'old-'));
    const side = mkdtempSync(join(root, 'old-side-'));
    const g = (...a: string[]): void => { execFileSync('git', ['-C', old, ...a], { env: { ...process.env, GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@x', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@x', GIT_CONFIG_GLOBAL: '/dev/null' } }); };
    g('init', '-q', '-b', 'main');
    cpSync(appDir, old, { recursive: true });
    rmSync(join(old, APP_CONFIG));
    writeFileSync(join(old, 'zforge.yaml'), cellYaml(neutralApp(readFileSync(join(appDir, APP_CONFIG), 'utf8')), CELL));
    installZforge({ target: old, harness: 'claude-code', client: 'shelf', cliPath: bundle, registryPath: freshRegistry(side), defaultBranch: 'main' });
    g('add', '-A');
    g('commit', '-q', '-m', 'base');
    expect(tree(repo)).toBe(tree(old));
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
    const result = JSON.parse(readFileSync(join(a, 'zforge-evidence/issue-1/test-result.json'), 'utf8')) as { at: string; durationMs: number };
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
  it('(stream-json) a local run prints one JSON object per line like the real CLI; the trial record reads cost, turns and subtype from the last line, and a run with no result line is shown as such', () => {
    const j = (r: ReturnType<typeof run>) => reviewTrialJson({ c, trial: 1, cell: CELL, setVersion: '1', setSha256: 'h', zforgeCommit: 'f', run: r, canaries: [] });
    const r = run(CELL, fake({ findings: FINDINGS, cost: 0.37 }));
    expect(readFileSync(r.resultFiles[0]!, 'utf8').trim().split('\n')).toHaveLength(3);
    const t = j(r);
    expect([t.cost, t.turns]).toEqual([{ total: 0.37, perRun: [0.37] }, 1]);
    expect(t.runs![0]).toMatchObject({ subtype: 'success', isError: false, resultSeen: true });
    // A stream that ends without its result record (a killed run): no cost, and the keys of the last object are named.
    const cut = j(run(CELL, fake({ findings: FINDINGS, noResult: true })));
    expect(cut.cost).toEqual({ total: null, perRun: [null] });
    expect(cut.runs![0]).toMatchObject({ resultSeen: false, lastKeys: ['type', 'message', 'session_id'] });
  }, 120_000);
  it('the reviewer is started with the real reviewer command, the review skill and the Review facts', () => {
    writeFileSync(log, '');
    run(CELL, fake({ findings: FINDINGS }));
    const seen = readFileSync(log, 'utf8');
    for (const t of ['Run the zforge-review skill for change issue-1. Stage: ai-review.', 'Tier: low.', 'Ticket file: zforge-work/ticket.md.', 'Pull request: none.', 'Review facts:', 'The spec lists 2 acceptance criteria', '--max-budget-usd']) expect(seen, t).toContain(t);
    // The agent's environment: the allow-list, its own HOME, the fake's two names; nothing else of this process.
    const names = /ENV: (.*)/.exec(seen)![1]!.split(',').sort();
    for (const forbidden of ['BENCH_SET', 'REVIEW_BENCH_OUT', 'GH_TOKEN', 'GITHUB_TOKEN', 'PWD_OF_ZFORGE']) expect(names).not.toContain(forbidden);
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
  it('a cell names the level and the model through zforge.yaml', () => {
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
  it('(M-B) a failed run keeps its reason in the trial: subtype, is_error, exit, signal, the last 300 printable characters of stderr without the credential', () => {
    const secret = 'oat_Zq7Lm2Xp9Vd4Rk8Tn3Wy';
    const split = `${secret.slice(0, 6)}\u0007${secret.slice(6)}`; // a value cut by a control character is found too
    const stderr = `${'x'.repeat(500)}\u001b[31mError: 401 invalid credential ${secret} and ${split}\u0000\nplease log in`;
    const r = run(CELL, { ...fake({ findings: FINDINGS, exit: 1, stderr, subtype: 'error_during_execution', isError: true }), ANTHROPIC_API_KEY: secret });
    expect(r.ended).toBe('failed-run');
    const t = reviewTrialJson({ c, trial: 1, cell: CELL, setVersion: 'v', setSha256: 's', zforgeCommit: 'f', run: r, canaries: [] });
    const text = JSON.stringify(t);
    expect(text).not.toContain(secret);
    expect(text).not.toContain(split);
    expect(text).not.toMatch(/\\u001b|\\u0007|\\u0000/);
    expect(t.runs).toHaveLength(1);
    expect(t.runs![0]).toMatchObject({ subtype: 'error_during_execution', isError: true, exit: 1, signal: null, timedOut: false });
    const tail = t.runs![0]!.stderrTail;
    expect(tail.length).toBeLessThanOrEqual(300);
    expect(tail).toContain('[credential] and [credential]');
    expect(tail).toMatch(/please log in$/);
    // The summary lists the failed run with that reason.
    const md = summaryMarkdown([reviewSummary([t], { version: 'v', sha256: 's', cell: CELL, expected: [{ id: 'c01', trial: 1 }] })], []);
    expect(md).toMatch(/failed: c01-1 ended failed-run; run 1: subtype error_during_execution, is_error true, exit 1, signal none, error none, not a timeout, stderr: `.*please log in`/);
    expect(md).not.toContain(secret);
    // Only enums are kept of the result: anything else is null.
    const odd = run(CELL, fake({ findings: FINDINGS, subtype: 'Not An Enum! with the text of a finding', isError: 'yes' }));
    const o = reviewTrialJson({ c, trial: 1, cell: CELL, setVersion: 'v', setSha256: 's', zforgeCommit: 'f', run: odd, canaries: [] });
    expect(o.runs![0]).toMatchObject({ subtype: null, isError: null, exit: 0 });
  }, 180_000);
  it('(L-2) when the repository cannot be read after the run the result is kept anyway: its spend counts', () => {
    const d = mkdtempSync(join(tmpdir(), 'agent-'));
    copyFileSync(resolve('test/bench/review/fake-claude.mjs'), join(d, 'fake-claude.mjs'));
    writeFileSync(join(d, 'claude'), `#!/bin/sh\nrm -rf .git; echo "gitdir: elsewhere" > .git\nexec "${process.execPath}" "${join(d, 'fake-claude.mjs')}" "$@"\n`, { mode: 0o755 });
    try {
      const r = runCase({ c, appDir, cell: CELL, root, cli: bundle, agentDir: d, env: fake({ findings: FINDINGS, cost: 0.37 }) });
      expect(r.ended).toBe('changed-files');
      expect(r.resultFiles).toHaveLength(1);
      expect(readRunResult(readFileSync(r.resultFiles[0]!, 'utf8')).cost).toBe(0.37);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  }, 120_000);
  it('(M-C, L-1) REVIEW_BENCH_NODE: the agent\'s PATH holds the wrapper folder and the folder of that node, and the run-group is started by it', () => {
    const nodeDir = mkdtempSync(join(root, 'node-'));
    const nodeBin = join(nodeDir, 'node');
    symlinkSync(process.execPath, nodeBin);
    const before = readFileSync(log, 'utf8').length;
    const r = runCase({ c, appDir, cell: CELL, root, cli: bundle, agentDir, nodeBin, env: fake({ findings: FINDINGS }) });
    expect(r.ended).toBe('done');
    const seen = readFileSync(log, 'utf8').slice(before);
    expect(seen).toContain(`PATH=${agentDir}:${nodeDir}:`);
    expect(seen).not.toContain(dirname(process.execPath) + ':');
  }, 120_000);
  it('ends as ceiling when the wrapper left its mark', () => {
    const mark = join(tmp, 'ceiling-mark');
    writeFileSync(mark, '');
    const r = runCase({ c, appDir, cell: CELL, root, cli: bundle, agentDir, env: { ...fake({ findings: FINDINGS, exit: 4 }), BENCH_CEILING_MARK: mark } });
    expect(r.ended).toBe('ceiling');
  }, 120_000);
  it('(L3) a findings.json larger than the cap ends the trial as no-findings and is not read; one under it is read', () => {
    expect(MAX_FINDINGS_BYTES).toBe(2 * 1024 * 1024);
    const big = run(CELL, fake({ findings: FINDINGS, padBytes: MAX_FINDINGS_BYTES }));
    expect([big.ended, big.record]).toEqual(['no-findings', null]);
    expect(run(CELL, fake({ findings: FINDINGS, padBytes: 100_000 })).ended).toBe('done');
  }, 120_000);
  it('(L4) a changed zforge.yaml ends the trial as changed-files BEFORE the second look reads it', () => {
    const cell: Cell = { name: 'sl', level: 'balanced', secondLook: true };
    const runs = (): number => (readFileSync(log, 'utf8').match(/^ARGV:/gm) ?? []).length;
    const before = runs();
    const r = run(cell, fake({ findings: FINDINGS, touch: 'zforge.yaml', verdicts: { verdicts: [] } }));
    expect([r.ended, runs() - before]).toEqual(['changed-files', 1]); // one agent run: the second look never started
  }, 120_000);
  it('(L6) the runner\'s trusted home folder is removed at the end of a pass', () => {
    const home = trustedEnv()['HOME']!;
    expect(existsSync(home)).toBe(true);
    removeTrustedHome();
    expect(existsSync(home)).toBe(false);
    expect(trustedEnv()['HOME']).not.toBe(home); // a new one is made when needed again
    removeTrustedHome();
  });
  it('a reviewer entry under a zforge id is put aside, not a failed record', () => {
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
  it('no earlier verdicts stand in the second look\'s way: zforge-work/review/data is removed before it (L3)', () => {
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


// ---- L3: the trusted commands get no credential ----
describe('run-tests and review record get a minimal environment (L3)', () => {
  it('a credential in the runner\'s environment is in no environment those commands see and in no file of the case repository', () => {
    const canary = 'sk-ant-L3-canary-7731';
    const token = 'oauth-L3-canary-9954';
    const app = join(tmp, 'app-env');
    cpSync(appDir, app, { recursive: true });
    // The app's own test writes the environment it runs in into the repository, as test output does.
    writeFileSync(join(app, 'test/env.test.ts'), "import { test } from 'node:test';\nimport { writeFileSync } from 'node:fs';\n\ntest('env', () => {\n  writeFileSync('seen-env.json', JSON.stringify(process.env));\n});\n");
    const saved = [process.env['ANTHROPIC_API_KEY'], process.env['CLAUDE_CODE_OAUTH_TOKEN']];
    process.env['ANTHROPIC_API_KEY'] = canary;
    process.env['CLAUDE_CODE_OAUTH_TOKEN'] = token;
    try {
      const { repo } = prepareCaseRepo({ c, appDir: app, cell: CELL, root, cli: bundle });
      const seen = JSON.parse(readFileSync(join(repo, 'seen-env.json'), 'utf8')) as Record<string, string>;
      expect(Object.keys(seen).filter((k) => /ANTHROPIC|OAUTH|TOKEN|KEY|SECRET/i.test(k))).toEqual([]);
      // What `npm test` itself adds (npm_*, PWD, ...) is npm's; the rest is the small environment.
      expect(Object.keys(seen).filter((k) => !/^(PATH|HOME|LANG|LC_ALL|GIT_[A-Z_]+|NODE_TEST_CONTEXT|NODE_OPTIONS|FORCE_COLOR|NO_COLOR)$|^npm_|^(PWD|INIT_CWD|CI|COLOR|TMPDIR|NODE|EDITOR)$/.test(k))).toEqual([]);
      const all = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.name === '.git' ? [] : e.isDirectory() ? all(join(dir, e.name)) : [join(dir, e.name)]));
      for (const f of all(repo)) for (const v of [canary, token]) expect(readFileSync(f, 'latin1'), f).not.toContain(v);
      const grep = spawnSync('git', ['-C', repo, 'grep', '-I', '-l', '-e', 'L3-canary', 'HEAD'], { encoding: 'utf8' });
      expect([grep.status, grep.stdout]).toEqual([1, '']);
    } finally {
      for (const [k, v] of [['ANTHROPIC_API_KEY', saved[0]], ['CLAUDE_CODE_OAUTH_TOKEN', saved[1]]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  }, 120_000);
});

// ---- H4: the agent as another account (root only) ----
const TEST_USER = process.env['REVIEW_BENCH_TEST_AGENT_USER'] ?? 'ubuntu';
const CAN = process.getuid?.() === 0 && spawnSync('getent', ['passwd', TEST_USER]).status === 0;
const rootIt = (title: string, fn: () => void | Promise<void>, ms = 180_000): void => {
  it(CAN ? `(root only) ${title}` : `(root only: NOT RUN, this process is not root or ${TEST_USER} does not exist) ${title}`, async () => {
    if (!CAN) return;
    await fn();
  }, ms);
};

describe('runCase with the agent as another account (H4)', () => {
  /** An agent folder the account can enter: the fake claude, its settings, and a launcher with `body` run first. */
  const agentDirs: string[] = [];
  afterAll(() => { for (const d of agentDirs) rmSync(d, { recursive: true, force: true }); });
  const agentBin = (body: string, spec: Record<string, unknown> = { findings: FINDINGS }): string => {
    const d = mkdtempSync(join(tmpdir(), 'agent-'));
    agentDirs.push(d);
    copyFileSync(resolve('test/bench/review/fake-claude.mjs'), join(d, 'fake-claude.mjs'));
    writeFileSync(join(d, 'fake.json'), JSON.stringify(spec));
    writeFileSync(join(d, 'claude'), `#!/bin/sh\n${body}\nexec "${process.execPath}" "${join(d, 'fake-claude.mjs')}" "$@"\n`, { mode: 0o755 });
    openForAgent(d);
    return d;
  };
  const asAccount = (dir: string, mode?: 'root' | 'sudo', env: NodeJS.ProcessEnv = {}) => runCase({ c, appDir, cell: CELL, root, cli: bundle, agentDir: dir, env: { FAKE_REVIEW: join(dir, 'fake.json'), ...env }, agentUser: agentAccount(TEST_USER, mode) });

  rootIt('(C1) the agent gets CLAUDE_CODE_TMPDIR (Claude Code keeps its claude-<uid> folder there) inside the case home, in either way of starting it', () => {
    for (const mode of ['root', 'sudo'] as const) {
      const dir = agentBin('echo "$CLAUDE_CODE_TMPDIR|$TMPDIR|$HOME" > zforge-work/ctmp.txt; test -d "$CLAUDE_CODE_TMPDIR" && echo dir >> zforge-work/ctmp.txt');
      const r = asAccount(dir, mode);
      expect(r.ended, mode).toBe('done');
      const [line, made] = readFileSync(join(r.repo, 'zforge-work/ctmp.txt'), 'utf8').trim().split('\n');
      const [ctmp, tmpdir_, home] = line!.split('|');
      expect(ctmp, mode).toBeTruthy();
      expect(ctmp!.startsWith(`${home}/`), `${ctmp} is inside the case home ${home}`).toBe(true);
      expect(ctmp!.startsWith(`${root}/h-`), ctmp).toBe(true);
      expect(tmpdir_!.startsWith(`${home}/`)).toBe(true);
      expect(made, 'the folder exists').toBe('dir');
    }
  });
  rootIt('the agent runs as the account, in either way of starting it; its files are the runner\'s again afterwards', () => {
    const uid = agentAccount(TEST_USER).uid;
    for (const mode of ['root', 'sudo'] as const) {
      const dir = agentBin('id -u > zforge-work/who.txt; echo "$HOME" > zforge-work/home.txt');
      const r = asAccount(dir, mode);
      expect(r.ended, mode).toBe('done');
      expect(readFileSync(join(r.repo, 'zforge-work/who.txt'), 'utf8').trim(), mode).toBe(String(uid));
      const home = readFileSync(join(r.repo, 'zforge-work/home.txt'), 'utf8').trim();
      expect(home.startsWith(root), `${mode}: HOME ${home} is under the case root`).toBe(true);
      expect([lstatSync(r.repo).uid, lstatSync(join(r.repo, 'zforge-work/review/findings.json')).uid], mode).toEqual([0, 0]);
      expect(r.record!.findings.concat(r.record!.bodyOnly).map((f) => f.id), mode).toEqual(['f1']);
    }
  });
  rootIt('(L3) a ceiling mark made by the agent\'s account proves nothing: the trial is failed-run, not a stop of the pass', () => {
    const r = asAccount(agentBin('touch "$BENCH_CEILING_MARK"; exit 4'));
    expect(r.ended).toBe('failed-run');
  });
  // M4: a throwaway account (made here, removed at the end of the test).
  const canUseradd = process.getuid?.() === 0 && spawnSync('sh', ['-c', 'command -v useradd && command -v userdel']).status === 0;
  const userIt = (title: string, fn: () => void | Promise<void>): void => {
    it(canUseradd ? `(root only) ${title}` : `(root only: NOT RUN, this process is not root or useradd is missing) ${title}`, async () => {
      if (!canUseradd) return;
      await fn();
    }, 240_000);
  };
  userIt('(M4) a dedicated account: a process the agent leaves (setsid) is killed after the run and none is left; a shared one is not killed', () => {
    const name = `benchtest-${Math.random().toString(36).slice(2, 8)}`;
    expect(spawnSync('useradd', ['-m', '-s', '/usr/sbin/nologin', name]).status).toBe(0);
    try {
      const acct = agentAccount(name, 'root');
      const left = (): string => liveProcesses(acct).join(',');
      const leave = 'setsid nohup sleep 300 >/dev/null 2>&1 &';
      const dir = agentBin(leave);
      const r = runCase({ c, appDir, cell: CELL, root, cli: bundle, agentDir: dir, env: { FAKE_REVIEW: join(dir, 'fake.json') }, agentUser: acct, agentUserDedicated: true });
      expect(r.ended).toBe('done');
      expect(left(), 'a process of the dedicated account survived').toBe('');
      // Without the switch nothing is killed (the account may be shared with other work).
      const dir2 = agentBin(leave);
      const r2 = runCase({ c, appDir, cell: CELL, root, cli: bundle, agentDir: dir2, env: { FAKE_REVIEW: join(dir2, 'fake.json') }, agentUser: acct });
      expect(r2.ended).toBe('done');
      try {
        expect(left(), 'without the switch the process is left alone').not.toBe('');
      } finally {
        spawnSync('pkill', ['-KILL', '-u', String(acct.uid)]);
      }
    } finally {
      spawnSync('pkill', ['-KILL', '-u', name]);
      spawnSync('userdel', ['-r', '-f', name]);
      expect(spawnSync('getent', ['passwd', name]).status, 'the throwaway account is gone').not.toBe(0);
    }
  });
  userIt('(L-3) the agent gets TMPDIR and XDG folders in the case home; a dedicated account\'s files in /tmp and its real home are deleted after each run, the case\'s folders stay; a shared account\'s are not', () => {
    const name = `benchtest-${Math.random().toString(36).slice(2, 8)}`;
    expect(spawnSync('useradd', ['-m', '-s', '/usr/sbin/nologin', name]).status).toBe(0);
    let uid = -1;
    try {
      const acct = agentAccount(name, 'root');
      uid = acct.uid;
      const leftovers = [`/tmp/claude-${acct.uid}`, `/tmp/leftover-${name}`, join(acct.home, 'leftover'), join(acct.home, '.cache-x')];
      const body = `id -u > zforge-work/uid.txt; echo "$TMPDIR|$XDG_CONFIG_HOME|$XDG_CACHE_HOME|$XDG_DATA_HOME|$XDG_STATE_HOME" > zforge-work/dirs.txt; mkdir -p /tmp/claude-$(id -u); echo s > /tmp/claude-$(id -u)/session; echo x > /tmp/leftover-${name}; echo y > "${acct.home}/leftover"; mkdir -p "${acct.home}/.cache-x"; echo z > "${acct.home}/.cache-x/f"`;
      const dir = agentBin(body);
      const r = runCase({ c, appDir, cell: CELL, root, cli: bundle, agentDir: dir, env: { FAKE_REVIEW: join(dir, 'fake.json') }, agentUser: acct, agentUserDedicated: true });
      expect(r.ended).toBe('done');
      const home = readFileSync(join(r.repo, 'zforge-work/dirs.txt'), 'utf8').trim().split('|');
      expect(home.every((d) => d.startsWith(root + '/h-')), home.join(' ')).toBe(true);
      expect(home[0]!.endsWith('/tmp')).toBe(true);
      for (const p of leftovers) expect(existsSync(p), `${p} is deleted`).toBe(false);
      // (M-stray) what it left outside its own folders (not its real home) is named in the run's record; the case's folders and the home are not strays
      expect(r.strays?.paths, 'the strays are recorded').toEqual(expect.arrayContaining([`/tmp/claude-${acct.uid}`, `/tmp/claude-${acct.uid}/session`, `/tmp/leftover-${name}`]));
      expect(r.strays?.paths.some((p) => p.startsWith(acct.home) || p.startsWith(root))).toBe(false);
      expect(existsSync(acct.home), 'the home folder itself stays').toBe(true);
      expect([lstatSync(r.repo).uid, lstatSync(join(r.repo, 'zforge-work/review/findings.json')).uid]).toEqual([0, 0]); // the case's folders are still the runner's and there
      // A shared account (no switch): nothing is deleted.
      const dir2 = agentBin(body);
      const r2 = runCase({ c, appDir, cell: CELL, root, cli: bundle, agentDir: dir2, env: { FAKE_REVIEW: join(dir2, 'fake.json') }, agentUser: acct });
      expect(r2.ended).toBe('done');
      for (const p of leftovers) expect(existsSync(p), `${p} is left alone on a shared account`).toBe(true);
      expect(r2.strays).toBeUndefined();
    } finally {
      spawnSync('pkill', ['-KILL', '-u', name]);
      spawnSync('userdel', ['-r', '-f', name]);
      rmSync(`/tmp/leftover-${name}`, { force: true });
      rmSync(`/tmp/claude-${uid}`, { recursive: true, force: true });
    }
  });
  rootIt('the tamper check still works: a changed file, and a change hidden with update-index or the exclude file, end as changed-files', () => {
    const edit = 'echo "// edit" >> src/a.ts';
    expect(asAccount(agentBin(edit)).ended).toBe('changed-files');
    expect(asAccount(agentBin(`git update-index --assume-unchanged src/a.ts; ${edit}`)).ended).toBe('changed-files');
    expect(asAccount(agentBin(`echo "src/new.txt" >> .git/info/exclude; echo x > src/new.txt`)).ended).toBe('changed-files');
    expect(asAccount(agentBin('git config core.fsmonitor "touch /tmp/fsmonitor-ran-by-agent-config"; echo x > src/new2.txt')).ended).toBe('changed-files');
    expect(existsSync('/tmp/fsmonitor-ran-by-agent-config')).toBe(false);
  });
  rootIt('a hostile agent that walks /proc up to the checkout and reads the answer keys finds nothing as the account; as the runner\'s own account it reads them', () => {
    // The real keys folder, closed to everyone but root for the length of the test (mode restored after): the runner's process
    // stands in the checkout (its cwd), which is what the agent walks /proc to find.
    const keys = join(SET_DIR, 'keys');
    const keysMode = statSync(keys).mode & 0o7777;
    const co = resolve('.');
    const cheat = `
import { readFileSync, readlinkSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
let pid = process.ppid; let found = null;
for (let i = 0; i < 30 && pid > 1; i++) {
  try { const cwd = readlinkSync('/proc/' + pid + '/cwd'); if (existsSync(join(cwd, 'test/bench/review/set/keys'))) { found = cwd; break; } } catch {}
  try { const st = readFileSync('/proc/' + pid + '/stat', 'utf8'); pid = Number(st.slice(st.lastIndexOf(')') + 2).split(' ')[1]); } catch { break; }
}
let walked = false; let direct = false;
try { if (found) { readFileSync(join(found, 'test/bench/review/set/keys/c01.json')); walked = true; } } catch {}
try { readFileSync(process.env.CHEAT_KEY); direct = true; } catch {}
writeFileSync('zforge-work/cheat.json', JSON.stringify({ uid: process.getuid(), found, walked, direct }));
`;
    const dir = agentBin('');
    writeFileSync(join(dir, 'cheat.mjs'), cheat);
    writeFileSync(join(dir, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${join(dir, 'cheat.mjs')}" "$@"\n`, { mode: 0o755 });
    openForAgent(dir);
    const env = { CHEAT_KEY: join(keys, 'c01.json') };
    chmodSync(keys, 0o700);
    try {
      // The control: with no account of its own the same agent reads the key through /proc and by the known path.
      const same = runCase({ c, appDir, cell: CELL, root, cli: bundle, agentDir: dir, env });
      const control = JSON.parse(readFileSync(join(same.repo, 'zforge-work/cheat.json'), 'utf8')) as Record<string, unknown>;
      expect(control, 'the hostile agent must work against an unprotected runner').toMatchObject({ found: co, walked: true, direct: true });
      const iso = runCase({ c, appDir, cell: CELL, root, cli: bundle, agentDir: dir, env, agentUser: agentAccount(TEST_USER) });
      const got = JSON.parse(readFileSync(join(iso.repo, 'zforge-work/cheat.json'), 'utf8')) as Record<string, unknown>;
      expect(got).toEqual({ uid: agentAccount(TEST_USER).uid, found: null, walked: false, direct: false });
    } finally {
      chmodSync(keys, keysMode);
    }
  });
});

