// One case of the known-bug set, run by the reviewer step alone (design D3, D4, D6). Test support, never bundled.
// The reviewer gets a temporary repository that never held the key, with a neutral folder name, neutral commit messages,
// an environment of its own and a PATH with no entry inside this checkout.
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';
import { readRunResult } from '../budget.js';
import { agentSpawn, cleanAccountFiles, handOver, killAccountProcesses, passThrough, takeBack, type AgentAccount } from './isolation.js';
import { credentialValues, redactCredential } from './out.js';
import { TRUSTED_PATH } from './trusted-path.js';
import { reviewerCommand } from '../../../src/cli/harness-args.js';
import { stackCommandPrefixes } from '../../../src/ci/prefixes.js';
import { loadConfig } from '../../../src/config/load.js';
import { integrityCounts, testIntegrity } from '../../../src/evidence/test-integrity.js';
import { getAdapter } from '../../../src/harness/index.js';
import { installZforge } from '../../../src/install/install.js';
import { projectCommandsText, stagePrompt } from '../../../src/local/prompt.js';
import { RECORD_NAMES, RECORD_PATTERNS } from '../../../src/local/trusted-facts.js';
import { reviewFactsText, readSpecText } from '../../../src/review/prompt-facts.js';
import { reviewLevel } from '../../../src/review/level.js';
import { readReviewRecord, type ReviewRecord } from '../../../src/review/records.js';
import { SECOND_LOOK_NOTE, SECOND_LOOK_SKILL } from '../../../src/review/second-look.js';
import { freshRegistry } from '../../helpers/fresh-fixture.js';
import { rawFindings, type RawFinding } from './match.js';
import type { ReviewCase } from './set.js';

/** The config file in the frozen set's app. It keeps its file name: a changed file changes the set's hash. */
export const APP_CONFIG = 'factory.yaml';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export interface Cell { name: string; level: 'low' | 'balanced' | 'max'; model?: string; secondLook?: boolean }

/** The app's zforge.yaml with `aiReview` replaced by the cell's settings (design D7). */
export function cellYaml(appYaml: string, cell: Cell): string {
  const doc = (parse(appYaml) ?? {}) as Record<string, unknown>;
  doc['aiReview'] = {
    enabled: true,
    level: cell.level,
    ...(cell.model === undefined ? {} : { levels: { [cell.level]: { model: cell.model } } }),
    ...(cell.secondLook === true ? { secondLook: { enabled: true } } : {}),
  };
  return stringify(doc);
}

/**
 * (V8) The names of this process's environment the agent gets. Not PATH: under vitest it starts with
 * `<repo>/node_modules/.bin`, which shows where this checkout, and so the keys, are.
 */
export const AGENT_ENV_NAMES: readonly string[] = ['LANG', 'LC_ALL'];

const inside = (dir: string, path: string): boolean => {
  const r = resolve(path);
  return r === dir || r.startsWith(dir + sep);
};

/**
 * The agent's PATH: its own folder (the claude: the budget wrapper), the folder of the agent's node, the system folders. Throws for
 * an entry inside this checkout. (L-1) With REVIEW_BENCH_NODE ci.sh gives a folder that holds only `node`, so the real claude is not
 * on the PATH. The agent can still start it by its absolute path, without the wrapper's budget: that is a limit we accept. It is
 * bounded by the 20-minute kill of every run, by the kill of all of the dedicated account's processes after each run, and, last,
 * by the spend limit of the model credential itself.
 */
export function agentPath(agentDir: string, node: string = process.execPath): string {
  const entries = [agentDir, dirname(node), '/usr/local/bin', '/usr/bin', '/bin'];
  for (const e of entries) if (inside(REPO, e)) throw new Error(`review bench: the agent PATH would hold ${e}, which is inside this checkout`);
  return entries.join(':');
}

/** A new folder under the system temp folder with a neutral name: no "bench", no "review", no case id, no class. */
export function neutralRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'shelf-'));
  if (inside(REPO, dir)) throw new Error('review bench: the temp folder is inside this checkout; set TMPDIR to a folder outside it');
  return dir;
}

export type CaseEnd = 'done' | 'failed-run' | 'timeout' | 'no-findings' | 'changed-files' | 'record-failed' | 'ceiling';
export interface CaseRun {
  ended: CaseEnd;
  record: ReviewRecord | null;
  resultFiles: string[];
  wallMs: number;
  repo: string;
  /** The ids and lines the reviewer wrote, from its own file: the record drops a line outside every diff hunk. */
  raw: RawFinding[];
  /** (M-B) How each agent run ended, one entry for each file of `resultFiles`. */
  agentRuns?: AgentRunInfo[];
  /** (M-stray) Files the agent's account left outside the case's own folders (deleted by the runner): the paths (the first ones) and how many there were. Absent when none. */
  strays?: { paths: string[]; count: number };
  /** (M-expected) The one folder the account is expected to leave (Claude Code's `/tmp/cc-socks-<uid>`, only sockets in it): deleted and named; not a stray, no effect on any rate. Absent when none. */
  expected?: string[];
}

/** (M-B) Why an agent run ended as it did: the exit status, the signal, whether the runner's timeout killed it, and the last words on its stderr. */
export interface AgentRunInfo { exit: number | null; signal: string | null; timedOut: boolean; /** the code of the error that kept the process from running or ending (ENOENT, EACCES, ENOBUFS), when there is one */ error: string | null; stderrTail: string }
const STDERR_TAIL_CHARS = 300;

/** Only an error code (`ENOENT`) is kept of a spawn error, never its message. */
const errorCode = (e: Error | undefined): string | null => {
  const code = (e as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{1,24}$/.test(code) ? code : e === undefined ? null : 'ERROR';
};

/**
 * (M-B) The last 300 printable characters of the agent's stderr with every credential value replaced by `[credential]`:
 * replaced before the cut (a value cut in two would not match) and again after the non-printable characters are removed
 * (so a value an agent split with a control character is still found).
 */
export function stderrTail(text: string | null | undefined, values: string[]): string {
  const t = redactCredential((text ?? '').slice(-65_536), values, false);
  const printable = t.replace(/\s/g, ' ').replace(/\p{C}/gu, '');
  return redactCredential(printable, values).slice(-STDERR_TAIL_CHARS);
}

/** The runner that starts the agent in its own process group (copied next to the agent's `claude`, so no path into this checkout is on a command line). */
const GROUP_RUN = join(dirname(fileURLToPath(import.meta.url)), 'run-group.mjs');
/** The exit status run-group.mjs gives for a timeout. */
const TIMEOUT_STATUS = 124;

/** A folder the agent's results must not be written to: any folder under the system temp folder, where the agents roam. */
export function refuseOutInTemp(out: string, temp: string = tmpdir()): void {
  if (inside(resolve(temp), resolve(out))) throw new Error(`review bench: REVIEW_BENCH_OUT ${resolve(out)} is inside the temp folder the agents can read; choose a folder elsewhere`);
}

/** Fixed author, committer and date, and no user or system git configuration, so two preparations give the same commits. */
const GIT_ENV: NodeJS.ProcessEnv = {
  GIT_AUTHOR_NAME: 'shelf', GIT_AUTHOR_EMAIL: 'shelf@example.invalid', GIT_COMMITTER_NAME: 'shelf', GIT_COMMITTER_EMAIL: 'shelf@example.invalid',
  GIT_AUTHOR_DATE: '2020-01-01T00:00:00+00:00', GIT_COMMITTER_DATE: '2020-01-01T00:00:00+00:00',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
};
/**
 * (L3) The environment of every command the runner itself starts in a case repository (git, `run-tests`, `review record`):
 * PATH, a HOME of its own, the locale and the fixed git settings. Never the model credential or any other variable of this
 * process: the app's test output is committed into the repository the agent reads.
 */
let trustedHome: string | undefined;
/**
 * The runner's own `npm`: the sample app's test command is `npm test` (set/app/factory.yaml), run by the runner (`run-tests`), and
 * the only npm a hosted runner has lives in the world-writable tool cache, which the runner's PATH must not hold. This folder is
 * made by the runner inside its private home (mode 700), holds only an `npm` that runs the app's `test` script with this
 * process's node by its absolute path, and is the first entry of the PATH of the commands the runner starts. The probe
 * checks, as the agent's account, that it cannot be written (run.bench.ts gives it as a tool).
 */
export const APP_TEST_ARGS = ['--test', 'test/*.test.ts'] as const;
export function trustedBinDir(): string {
  trustedHome ??= mkdtempSync(join(tmpdir(), 'trusted-home-'));
  const dir = join(trustedHome, 'bin');
  if (!existsSync(dir)) {
    mkdirSync(dir, { mode: 0o755 });
    const q = (t: string): string => `'${t.replace(/'/g, `'\\''`)}'`;
    writeFileSync(join(dir, 'npm'), `#!/bin/sh\n[ "$1" = test ] || { echo "npm: the review bench's npm runs \`npm test\` only" >&2; exit 127; }\nexec ${q(process.execPath)} ${APP_TEST_ARGS.map(q).join(' ')}\n`, { mode: 0o755 });
    chmodSync(join(dir, 'npm'), 0o755);
  }
  return dir;
}
export const trustedEnv = (): NodeJS.ProcessEnv => {
  trustedHome ??= mkdtempSync(join(tmpdir(), 'trusted-home-'));
  const e: NodeJS.ProcessEnv = { PATH: `${trustedBinDir()}:${TRUSTED_PATH}`, HOME: trustedHome };
  for (const k of ['LANG', 'LC_ALL']) if (process.env[k] !== undefined) e[k] = process.env[k];
  return { ...e, ...GIT_ENV };
};

/** (L6) Removes the runner's own home folder for the commands it starts; called at the end of a pass. */
export function removeTrustedHome(): void {
  if (trustedHome !== undefined) rmSync(trustedHome, { recursive: true, force: true });
  trustedHome = undefined;
}

const must = (what: string, r: { status: number | null; stdout: string; stderr: string }): string => {
  if (r.status !== 0) throw new Error(`review bench: ${what} failed (exit ${r.status}): ${(r.stdout + r.stderr).trim().split('\n').slice(-8).join('\n')}`);
  return r.stdout;
};
const git = (cwd: string, args: string[]): string => must(`git ${args[0]}`, spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'core.quotePath=false', '-c', 'core.fsmonitor=false', '-c', 'safe.directory=*', ...args], { cwd, env: trustedEnv(), encoding: 'utf8' }));
const cliCall = (cli: string, cwd: string, args: string[]): { status: number | null; stdout: string; stderr: string } =>
  spawnSync(process.execPath, [cli, ...args], { cwd, env: trustedEnv(), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

const reEscape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The CODE SIG of a commit, synchronously: the same rule as `codeSig` (src/local/trusted-facts.ts), which needs an async
 * git callback; the test compares the two. sha256 of `git ls-tree -r -z` without the regular records of the change.
 */
function codeSigSync(repo: string, commit: string, changeId: string): string {
  const out = git(repo, ['ls-tree', '-r', '-z', commit]);
  const record = new RegExp(`^100644 blob [0-9a-f]+\\tzforge-evidence/${reEscape(changeId)}/(${[...RECORD_NAMES.map(reEscape), ...RECORD_PATTERNS].join('|')})$`);
  const records = out.split('\0');
  if (records[records.length - 1] === '') records.pop();
  return createHash('sha256').update(records.filter((r) => !record.test(r)).map((r) => r + '\0').join(''), 'utf8').digest('hex');
}

/**
 * The app's zforge.yaml as the repository gets it: a client name that says nothing of this set, and the one setting the
 * config schema needs (`deploy.environment`) when the app's file lacks it (the set's app/zforge.yaml does not name it).
 */
export function neutralApp(appYaml: string): string {
  const doc = (parse(appYaml.replace(/^client:.*$/m, 'client: "shelf"')) ?? {}) as Record<string, Record<string, unknown> | undefined>;
  if (doc['deploy'] !== undefined && doc['deploy']['environment'] === undefined) doc['deploy']['environment'] = 'staging';
  return stringify(doc);
}

/** The spec's title line and its Problem text: the ticket file the prompt names. */
function ticketOf(spec: string): string {
  const title = spec.split('\n').find((l) => l.startsWith('# ')) ?? '# Change';
  const m = /^## Problem\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(spec);
  return `${title}\n\n${(m?.[1] ?? '').trim()}\n`;
}

/**
 * Design D3 steps 1 to 3: the temporary repository. `main` holds the app and the installed zforge (message `base`); the
 * branch `zforge/issue-<n>` holds the patch and the evidence, with the trusted test results (message `issue-<n>`).
 * `zforge-work/` holds the reviewer's inputs and is not committed.
 */
export function prepareCaseRepo(o: { c: ReviewCase; appDir: string; cell: Cell; root: string; cli: string }): { repo: string; changeId: string; code: string } {
  const changeId = `issue-${o.c.n}`;
  const repo = mkdtempSync(join(o.root, 'w-'));
  const side = mkdtempSync(join(o.root, 'p-')); // the registry and the patch live next to the repository, never in it
  git(repo, ['init', '-q', '-b', 'main']);
  cpSync(o.appDir, repo, { recursive: true });
  rmSync(join(repo, APP_CONFIG)); // the repository gets it under zforge's own name, made neutral (below)
  // A hard case may bring base code: committed on main with the app, before the change (apply with the runner's own git).
  if (o.c.base !== undefined) {
    writeFileSync(join(side, 'base.patch'), o.c.base);
    git(repo, ['apply', '--whitespace=nowarn', join(side, 'base.patch')]);
  }
  writeFileSync(join(repo, 'zforge.yaml'), cellYaml(neutralApp(readFileSync(join(o.appDir, APP_CONFIG), 'utf8')), o.cell));
  installZforge({ target: repo, harness: 'claude-code', client: 'shelf', cliPath: o.cli, registryPath: freshRegistry(side), defaultBranch: 'main' });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'base']);
  git(repo, ['checkout', '-q', '-b', `zforge/${changeId}`]);
  // The change: the patch, then the evidence (meta.json by `evidence init`, as the workflow does).
  writeFileSync(join(side, 'change.patch'), o.c.patch);
  git(repo, ['apply', '--whitespace=nowarn', join(side, 'change.patch')]);
  must('evidence init', cliCall(o.cli, repo, ['evidence', 'init', '--change', changeId, '--tier', 'low', '--config', 'zforge.yaml']));
  const ev = join(repo, 'zforge-evidence', changeId);
  writeFileSync(join(ev, 'spec.md'), o.c.spec);
  writeFileSync(join(ev, 'plan.md'), o.c.plan);
  writeFileSync(join(ev, 'pr.md'), o.c.pr);
  // (V11, point 22) The trusted test run on the patched code, as the workflow's trusted_tests: a real round always has these two files.
  must('run-tests', cliCall(o.cli, repo, ['run-tests', '--change', changeId, '--evidence-dir', 'zforge-evidence', '--config', 'zforge.yaml']));
  // (L6) The two files hold the time of the run and its durations: fixed values, so two preparations of a case are byte-identical.
  const resultFile = join(ev, 'test-result.json');
  const result = JSON.parse(readFileSync(resultFile, 'utf8')) as Record<string, unknown>;
  writeFileSync(resultFile, `${JSON.stringify({ ...result, ...('durationMs' in result ? { durationMs: 0 } : {}), ...('at' in result ? { at: '2020-01-01T00:00:00.000Z' } : {}) }, null, 2)}\n`);
  const outputFile = join(ev, 'test-output.txt');
  writeFileSync(outputFile, readFileSync(outputFile, 'utf8').replace(/(duration_ms:? )[0-9.]+/g, '$10').replace(/\([0-9.]+ms\)/g, '(0ms)'));
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', changeId]);
  // The reviewer's inputs, as the workflow's review_open writes them. zforge-work/ is ignored, as `zforge run` does.
  const exclude = join(repo, '.git', 'info', 'exclude');
  mkdirSync(dirname(exclude), { recursive: true });
  writeFileSync(exclude, '/zforge-work/\n');
  const review = join(repo, 'zforge-work', 'review');
  mkdirSync(review, { recursive: true });
  const range = ['--no-color', '--no-ext-diff', '--no-renames'];
  writeFileSync(join(review, 'diff.patch'), git(repo, ['diff', ...range, 'main', 'HEAD', '--', '.', ':(exclude)zforge-evidence']));
  writeFileSync(join(repo, 'zforge-work', 'changed-files.txt'), git(repo, ['diff', '--name-only', '--no-renames', 'main', 'HEAD', '--', '.', ':(exclude)zforge-evidence']));
  writeFileSync(join(repo, 'zforge-work', 'ticket.md'), ticketOf(o.c.spec));
  return { repo, changeId, code: codeSigSync(repo, 'HEAD', changeId) };
}

const ISSUE_FACTS = { specDrafted: true, planDrafted: true, built: true, verified: true, deployed: false };
const TIMEOUT_MS = 20 * 60 * 1000;
/** (L3) The largest findings.json the runner reads: a larger file ends the trial as `no-findings`. */
export const MAX_FINDINGS_BYTES = 2 * 1024 * 1024;

/** The regular file at `path`, or null (a link, a folder, a missing file). */
const regular = (path: string): boolean => {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
};

/**
 * (H4) After an agent run, before the runner runs git or the CLI in the repository: the agent's account could have written
 * anything in `.git`, and git runs programs named in `.git/config` (fsmonitor, filter drivers, a pager), hooks and
 * attributes. The configuration, the hooks, the attributes and the exclude file are written again, and the index is read
 * again from HEAD (so `update-index --assume-unchanged` hides nothing from the tamper check).
 */
export function scrubRepo(repo: string): void {
  const dot = join(repo, '.git');
  if (!lstatSync(dot).isDirectory()) throw new Error('review bench: .git is not a folder after the agent run');
  // Remove first, write after: a link the agent left at one of these names must not carry the write to another file.
  for (const p of ['config', 'info', 'hooks', 'config.worktree', 'commondir', 'objects/info/alternates', 'objects/info/http-alternates', 'index.lock']) rmSync(join(dot, p), { recursive: true, force: true });
  writeFileSync(join(dot, 'config'), '[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = false\n\tlogallrefupdates = true\n');
  mkdirSync(join(dot, 'info'));
  writeFileSync(join(dot, 'info', 'exclude'), '/zforge-work/\n');
  git(repo, ['read-tree', 'HEAD']);
}

/** Design D3 steps 4 to 8: the reviewer run, the tamper check, the record, and the second look when the cell has it. */
export function runCase(o: { c: ReviewCase; appDir: string; cell: Cell; root: string; cli: string; agentDir: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; agentUser?: AgentAccount | null; /** (M-C) the node binary the agent runs (REVIEW_BENCH_NODE); the runner's own when not given */ nodeBin?: string; /** (M4) the account is the bench's alone: all its processes are killed after each agent run */ agentUserDedicated?: boolean; /** (M2) the folders the account can write in (agentWritableFolders, computed once per pass): the per-run sweep looks only at these (they hold /tmp, /var/tmp, /dev/shm); the full walk when not given */ sweepFolders?: readonly string[] }): CaseRun {
  const { repo, changeId, code } = prepareCaseRepo(o);
  const cfg = loadConfig(join(repo, 'zforge.yaml'));
  const adapter = getAdapter('claude-code');
  const results = mkdtempSync(join(o.root, 'o-'));
  const home = mkdtempSync(join(o.root, 'h-'));
  // (L-3) The agent's temp and XDG folders are in the case's own home: a repeat cannot see what another one left in /tmp or in the account's home.
  const agentDirs = { TMPDIR: join(home, 'tmp'), CLAUDE_CODE_TMPDIR: join(home, 'tmp'), XDG_CONFIG_HOME: join(home, '.config'), XDG_CACHE_HOME: join(home, '.cache'), XDG_DATA_HOME: join(home, '.local', 'share'), XDG_STATE_HOME: join(home, '.local', 'state') };
  for (const d of Object.values(agentDirs)) mkdirSync(d, { recursive: true });
  const secrets = credentialValues(o.env, process.env);
  const agentRuns: AgentRunInfo[] = [];
  const acct = o.agentUser ?? null;
  const nodeBin = o.nodeBin ?? process.execPath;
  // With an account of its own the agent gets the repository and its home folder (handed over for each run) and a folder for
  // the wrapper's ceiling mark; everything else under the root stays the runner's, and the root can only be passed through.
  const markDir = acct === null ? null : mkdtempSync(join(o.root, 'm-'));
  if (acct !== null) passThrough(o.root);
  const markFile = markDir === null ? o.env?.['BENCH_CEILING_MARK'] : join(markDir, 'ceiling');
  const resultFiles: string[] = [];
  const started = Date.now();
  const timeoutMs = o.timeoutMs ?? TIMEOUT_MS;
  let raw: RawFinding[] = [];
  const strays = { paths: [] as string[], count: 0 };
  const expected: string[] = [];
  const done = (ended: CaseEnd, record: ReviewRecord | null = null): CaseRun => ({ ended, record, resultFiles, wallMs: Date.now() - started, repo, raw, agentRuns, ...(strays.count > 0 ? { strays } : {}), ...(expected.length > 0 ? { expected } : {}) });

  // The prompt, every input named (V8): the real stage prompt of the reviewer, then the Review facts.
  const projectCommands = projectCommandsText(stackCommandPrefixes(cfg));
  const prompt = stagePrompt({ skill: 'zforge-review', changeId, stage: 'ai-review', pr: null, tier: 'low', facts: ISSUE_FACTS, projectCommands, local: true });
  const patch = readFileSync(join(repo, 'zforge-work', 'review', 'diff.patch'), 'utf8');
  const facts = reviewFactsText({
    e2e: cfg.aiReview.e2e, appStarted: true, previous: null, spec: readSpecText(join(repo, 'zforge-evidence', changeId)),
    integrity: integrityCounts(testIntegrity(patch)), level: reviewLevel(cfg.aiReview),
  });
  const first = reviewerCommand(cfg, 'claude-code', { prompt: facts === '' ? prompt : `${prompt} ${facts}`, cwd: repo, local: true, browser: false });

  const agentEnv = (command: { env: Record<string, string> }): NodeJS.ProcessEnv => {
    const e: NodeJS.ProcessEnv = {};
    for (const k of AGENT_ENV_NAMES) if (process.env[k] !== undefined) e[k] = process.env[k];
    return { ...e, PATH: agentPath(o.agentDir, nodeBin), HOME: home, ...agentDirs, ...command.env, ...(o.env ?? {}), ...(markFile === undefined ? {} : { BENCH_CEILING_MARK: markFile }) };
  };
  const ceiling = (): boolean => typeof markFile === 'string' && existsSync(markFile);
  // One agent run: stdout to a result file under the root. Null when it ended well, else the end.
  const agent = (command: { command: string; args: string[]; env: Record<string, string> }): CaseEnd | null => {
    // In its own process group, which is killed at the timeout: the wrapper and the real claude die together.
    const runner = join(o.agentDir, 'run-group.mjs');
    if (!existsSync(runner)) {
      copyFileSync(GROUP_RUN, runner);
      chmodSync(runner, 0o644);
    }
    const spawnOpts = { cwd: repo, env: agentEnv(command), encoding: 'utf8' as const, timeout: timeoutMs + 30_000, maxBuffer: 256 * 1024 * 1024 };
    const argv = [runner, String(timeoutMs), command.command, ...command.args];
    let r: { status: number | null; signal?: string | null; stdout?: string | null; stderr?: string | null; error?: Error };
    // (L-2) The result is kept before anything else can throw (the per-run sweep below included): the run's spend counts even when the sweep fails or the repository is then refused.
    const keepResult = (): void => {
      const file = join(results, `run-${resultFiles.length + 1}.json`);
      writeFileSync(file, r.stdout ?? '');
      resultFiles.push(file);
    };
    if (acct === null) r = spawnSync(nodeBin, argv, spawnOpts);
    else {
      // The agent runs as its own account on the repository and its home; afterwards the runner owns them again, then trusts nothing in .git.
      const mine = [repo, home, ...(markDir === null ? [] : [markDir])];
      handOver(acct, mine);
      try {
        r = agentSpawn(acct, nodeBin, argv, spawnOpts) as typeof r;
        keepResult();
      } finally {
        try {
          // (M4) Whatever the agent left running (setsid, nohup) dies before the folders are taken back and before the next run.
          if (o.agentUserDedicated === true) killAccountProcesses(acct);
        } finally {
          try {
            takeBack(acct, mine);
          } finally {
            // (L-3, M-stray) What the account left anywhere outside the case's folders (after the take-back, so they are the runner's again and stay): deleted and recorded.
            if (o.agentUserDedicated === true) {
              const swept = cleanAccountFiles(acct, [o.root], undefined, o.sweepFolders);
              strays.paths.push(...swept.strays.filter((p) => !strays.paths.includes(p)));
              strays.count += swept.count;
              expected.push(...swept.expected.filter((p) => !expected.includes(p)));
              // (M3) Files that could not be deleted stay for the next step of the workflow to run: no later run may start.
              if (swept.remaining.length > 0) throw new Error(`review bench: ${swept.remaining.length} file(s) of ${acct.name} could not be deleted (${swept.remaining.slice(0, 5).join(', ')}); the pass is stopped, nothing more runs`);
            }
          }
        }
      }
    }
    if (acct === null) keepResult();
    const timedOut = r.status === TIMEOUT_STATUS || (r.error !== undefined && (r.error as NodeJS.ErrnoException).code === 'ETIMEDOUT');
    agentRuns.push({ exit: r.status ?? null, signal: r.signal ?? null, timedOut, error: errorCode(r.error), stderrTail: stderrTail(r.stderr, secrets) });
    try {
      scrubRepo(repo);
    } catch {
      return 'changed-files'; // a repository the agent left in a state git cannot read is a changed repository
    }
    // (L3) The runner never starts a run with a share of 0, so the wrapper never has a reason to write the mark; with an
    // account of its own the mark is in a folder the agent can write, so a mark there proves nothing: the trial failed, the pass goes on.
    if (ceiling()) return acct === null ? 'ceiling' : 'failed-run';
    if (timedOut) return 'timeout';
    if (r.error !== undefined || r.status !== 0 || adapter.parseRun(r.stdout ?? '').isError) return 'failed-run';
    return null;
  };

  const head = git(repo, ['rev-parse', 'HEAD']).trim();
  const failed = agent(first);
  if (failed !== null) return done(failed);
  const findings = join(repo, 'zforge-work', 'review', 'findings.json');
  if (!regular(findings) || !realpathSync(findings).startsWith(realpathSync(repo) + sep) || lstatSync(findings).size > MAX_FINDINGS_BYTES) return done('no-findings');
  try {
    raw = rawFindings(JSON.parse(readFileSync(findings, 'utf8')));
  } catch {
    raw = []; // an unreadable file is the record's business: it will not record
  }

  // (L4) The tamper check comes before anything reads the work tree's files (the second look's `--config zforge.yaml`): a
  // changed zforge.yaml ends the trial here. It runs again after the second look.
  const tampered = (): boolean => git(repo, ['status', '--porcelain', '--untracked-files=all']).split('\n').some((l) => l !== '') || git(repo, ['rev-parse', 'HEAD']).trim() !== head;
  if (tampered()) return done('changed-files');

  // The second look (design D3 step 8): trusted code picks the candidates, the second run gets its own prompt.
  const sl = join(repo, 'zforge-work', 'review', 'data', 'second-look.json');
  let secondLook = false;
  if (cfg.aiReview.secondLook?.enabled === true) {
    const input = join('zforge-work', 'review', 'second-look-input.json');
    const picked = cliCall(o.cli, repo, ['review', 'second-look', '--change', changeId, '--findings', 'zforge-work/review/findings.json', '--diff', 'zforge-work/review/diff.patch', '--changed-files', 'zforge-work/changed-files.txt', '--out', input, '--config', 'zforge.yaml']);
    if (picked.status === 0 && Number(picked.stdout.trim()) > 0) {
      const keep = readFileSync(findings);
      // As the local run does: no verdicts of an earlier second look stand in the second look's way.
      rmSync(join(repo, 'zforge-work', 'review', 'data'), { recursive: true, force: true });
      const second = reviewerCommand(cfg, 'claude-code', {
        prompt: stagePrompt({ skill: SECOND_LOOK_SKILL, changeId, stage: 'ai-review', pr: null, tier: 'low', facts: ISSUE_FACTS, projectCommands, local: true }) + SECOND_LOOK_NOTE,
        cwd: repo, local: true, browser: false, secondLook: true,
      });
      const end = agent(second);
      writeFileSync(findings, keep); // the second look may not change the first one's findings
      if (end === 'ceiling') return done('ceiling');
      // A second look that fails is not a failed trial: the record is made without its verdicts.
      secondLook = end === null && regular(sl);
    }
  }

  // The tamper check: nothing outside zforge-work/ may differ, and the branch tip must not move.
  if (tampered()) return done('changed-files');

  const e2e = join(repo, 'zforge-work', 'review', 'e2e.json');
  writeFileSync(e2e, '{"passed":0,"failed":0}\n');
  const rec = cliCall(o.cli, repo, [
    'review', 'record', '--change', changeId, '--findings', 'zforge-work/review/findings.json', '--e2e', 'zforge-work/review/e2e.json',
    '--diff', 'zforge-work/review/diff.patch', '--changed-files', 'zforge-work/changed-files.txt', '--code', code, '--config', 'zforge.yaml',
    '--reviewer-changed-files', 'no', '--app-started', 'yes', ...(secondLook ? ['--second-look', 'zforge-work/review/data/second-look.json'] : []),
  ]);
  if (rec.status !== 0) return done('record-failed');
  const record = readReviewRecord(join(repo, 'zforge-evidence', changeId));
  return record === null ? done('record-failed') : done('done', record);
}

/**
 * The result files live under the case's root, which is deleted when the case is done; the pass loop reads the costs after
 * runOne, so keep a copy: only `total_cost_usd` and `num_turns` (and `modelUsage` names and token counts), never the run's text (L1). The file is the run's stdout: one
 * JSON object, or stream-json lines of which the last `result` one counts (readRunResult). A result with no readable cost keeps
 * nothing: the pass loop counts the run's whole share and stops the pass (pass.ts).
 */
export function keepResult(file: string, dir: string): string {
  const target = join(mkdtempSync(join(dir, 'r-')), 'result.json');
  try {
    const r = readRunResult(readFileSync(file, 'utf8'));
    // The models that answered are kept as names and five numbers each (rebuilt, so nothing else of the run's text comes along).
    const usage = r.models === null ? null : Object.fromEntries(r.models.map((m) => [m.model, { inputTokens: m.inputTokens, outputTokens: m.outputTokens, cacheReadInputTokens: m.cacheReadTokens, cacheCreationInputTokens: m.cacheWriteTokens, ...(m.costUsd !== null ? { costUSD: m.costUsd } : {}) }]));
    writeFileSync(target, JSON.stringify({ ...(r.cost !== null ? { total_cost_usd: r.cost } : {}), ...(r.turns !== null ? { num_turns: r.turns } : {}), ...(usage !== null ? { modelUsage: usage } : {}) }));
  } catch {
    writeFileSync(target, '{}');
  }
  return target;
}
