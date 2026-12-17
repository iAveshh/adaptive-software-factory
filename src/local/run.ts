/**
 * `factory run <change-id>`: the next agent stage of one change on the member's own machine, with their own signed-in
 * harness CLI, in a throwaway worktree. The trusted parts stay here: the factory checkout must equal the default
 * branch, the stage is computed from trusted facts (src/local/trusted-facts.ts), the agent may not push (its harness
 * denies it, and the remote branch is re-read before the push), protected paths are checked, and only this command
 * commits the evidence and pushes, as the member.
 */
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir as osTmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { ConfigError, parseConfig } from '../config/load.js';
import { OPENCODE_REMOVED, type FactoryConfig, type Harness, type Tier } from '../config/schema.js';
import { stackCommandPrefixes } from '../ci/prefixes.js';
import { requiredGates, type Stage } from '../gates/gates.js';
import { WORKFLOW_BOT, type CommandRunner, type LocalGithubClient } from '../github/client.js';
import { getAdapter, localVersionOk, REVIEWER_HARNESSES } from '../harness/index.js';
import type { HarnessAdapter } from '../harness/types.js';
import { cleanLine, createProgressWriter, pruneProgress } from './progress.js';
import { projectCommandsText, stagePrompt } from './prompt.js';
import { changedConfig, changedHooks, disposeSnapshot, replaceRefs, snapshotGitConfig, snapshotHooks, type GitSnapshot } from './hardened-git.js';
import { buildPrText, PR_SOURCES } from '../cli/pr-body.js';
import { secretValuesFrom } from '../evidence/secrets.js';
import { codeSig, localStage, verifiedAt, type Git } from './trusted-facts.js';
import {
  CI_OWNED, clearReviewOutputs, commitEvidence, makeReadOnly, prepareEvidence, protectedSig, protectedViolations, recordRun, REPLIES_INPUT, FIX_EMPTY, writeFixEmpty,
  restoreOutsideWork, takeReplies, treeOutsideWork, writeReviewEvidence, writeReviewInputs, writeWorkFiles,
} from './run-steps.js';
import { reviewerCommand } from '../cli/harness-args.js';
import { minimalEnv } from '../cli/run-tests.js';
import { scrubSecrets } from '../evidence/scrub.js';
import type { Finding } from '../review/findings.js';
import { readSpecText, reviewFactsText } from '../review/prompt-facts.js';
import { readReviewRecord } from '../review/records.js';
import { appendReviewLog, installDeps, COMMAND_OUT, E2E_DIR, REVIEW_LOG_ENV, runCheck, startApp, stopApp } from '../review/e2e.js';

export interface RunOptions {
  changeId: string;
  /** Harness id; default localHarnesses[0]. */
  harness?: string;
  /** Model for the harness; overrides localModel and the agents entry. */
  model?: string;
  /** Keep the worktree after a successful run. */
  keep: boolean;
  /** owner/name of the GitHub repository. */
  repo: string;
  /** A directory inside the member's checkout. */
  cwd: string;
  /** The running factory CLI file: it must be the default branch's .factory/factory.mjs. */
  selfPath: string;
  /** The member's environment (default process.env). GH_TOKEN and GITHUB_TOKEN never reach the harness. */
  env?: NodeJS.ProcessEnv;
  /** Minutes the agent may run (default 30); then its process group is killed and nothing is pushed. */
  timeoutMinutes?: number;
}

/** Runs the harness; after `timeoutMs` its whole process group is killed and `timedOut` is true. */
export type SpawnHarness = (cmd: string, args: string[], o: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number; onLine?: (line: string) => void }) => Promise<{ exitCode: number; stdout: string; timedOut: boolean }>;

export interface RunDeps {
  gh: LocalGithubClient;
  /** git in a directory, with the given env (default: the member's). */
  git?: (cwd: string, env?: NodeJS.ProcessEnv) => Git;
  spawnHarness?: SpawnHarness;
  /** Runs the harness version command. */
  run?: CommandRunner;
  now?: () => Date;
  tmpdir?: () => string;
  out?: (line: string) => void;
  err?: (line: string) => void;
  /** Starts the app before a local AI review (default: src/review/e2e.ts startApp). */
  startApp?: typeof startApp;
  installDeps?: typeof installDeps;
  /** Stops it afterwards (default: stopApp). */
  stopApp?: (pid: number) => void;
}

const SKILLS: Partial<Record<Stage, string>> = {
  'draft-spec': 'factory-intake', 'draft-plan': 'factory-plan', build: 'factory-build', verify: 'factory-verify', 'ai-review': 'factory-review', 'ai-fix': 'factory-build',
};
/** What a local AI review may never change (read-only for the reviewer run, as the workflow's guard_before). */
const REVIEW_READ_ONLY = ['.factory', 'factory.yaml'];

const WAITS_ON: Record<string, string> = {
  'await-spec-approval': 'It waits for a person with write access to add the label factory:spec-approved.',
  'await-plan-approval': 'It waits for a person with write access to add the label factory:plan-approved.',
  'await-review': 'It waits for a configured reviewer to approve the pull request; then comment /factory.',
  'await-deploy-approval': 'It waits for the deploy approval (a person with write access adds the label factory:deploy-approved).',
  'await-decision': 'It waits for answers to the AI reviewer\'s decision questions on the pull request; then comment /factory.',
  'await-ai-review-help': 'The AI review is paused (no progress): a person with write access comments /factory to resume it or adds the label factory:ai-review-override.',
  deploy: 'It waits for CI to deploy it after the deploy approval.',
  done: 'It is done.',
};

/** git with these arguments in `cwd`; rejects with git's stderr on a non-zero exit. */
export function gitRunner(cwd: string, env: NodeJS.ProcessEnv = process.env): Git {
  return (args) =>
    new Promise((resolve, reject) => {
      execFile('git', args, { cwd, env, encoding: 'utf8', maxBuffer: 256 << 20 }, (e, stdout, stderr) => {
        if (e) reject(new Error(`git ${args[0] ?? ''} failed: ${(stderr || e.message).trim()}`));
        else resolve(stdout);
      });
    });
}

/** A CommandRunner in `env` (stdout collected, stderr dropped). */
function envRunner(env: NodeJS.ProcessEnv): CommandRunner {
  return (cmd, args) =>
    new Promise((resolve) => {
      let stdout = '';
      const child = spawn(cmd, args, { env, stdio: ['ignore', 'pipe', 'ignore'] });
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (d: string) => (stdout += d));
      child.on('error', (e) => resolve({ stdout: `spawn failed: ${e.message}`, exitCode: 1 }));
      child.on('close', (code) => resolve({ stdout, exitCode: code ?? 1 }));
    });
}

/**
 * The harness streams to the terminal; its stdout is also kept, for the run's cost. With `onLine`, each complete stdout
 * line goes to it instead of the terminal as raw bytes (the caller shows what it wants of the line). It runs in its own process group
 * (so a timeout kills everything it started) with no stdin (the prompt is an argument); Ctrl-C and SIGTERM to this
 * command are passed on to that group.
 */
export const spawnStreaming: SpawnHarness = (cmd, args, o) =>
  new Promise((resolve) => {
    let stdout = '';
    let timedOut = false;
    let pending = '';
    const child = spawn(cmd, args, { cwd: o.cwd, env: o.env, stdio: ['ignore', 'pipe', 'inherit'], detached: true });
    const group = (sig: NodeJS.Signals): void => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, sig);
      } catch {
        /* gone */
      }
    };
    const onSignal = (sig: NodeJS.Signals): void => group(sig);
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
    let hard: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      group('SIGTERM');
      hard = setTimeout(() => group('SIGKILL'), 5000);
    }, o.timeoutMs);
    // Decoded as a stream, so a character split across two chunks is not garbled.
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (text: string) => {
      stdout += text;
      if (o.onLine === undefined) {
        process.stdout.write(text);
        return;
      }
      pending += text;
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const l of lines) o.onLine(l);
    });
    const done = (r: { exitCode: number; stdout: string }): void => {
      clearTimeout(timer);
      if (pending !== '') o.onLine?.(pending);
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      // Whatever the agent left running in its group goes too.
      group('SIGKILL');
      if (hard !== undefined) clearTimeout(hard);
      resolve({ ...r, timedOut });
    };
    child.on('error', (e) => done({ exitCode: 127, stdout: `spawn failed: ${e.message}` }));
    child.on('close', (code) => done({ exitCode: code ?? 1, stdout }));
  });

/** Whether a line of output is a JSON value (a harness event), not plain text. */
const isJson = (l: string): boolean => {
  try {
    JSON.parse(l);
    return true;
  } catch {
    return false;
  }
};

/**
 * What a local run does with each stdout line of a harness that has streamLine (undefined without one: the output is
 * shown raw). Assistant text goes to the terminal as `  › <line>` and to the progress file, cleaned. Lines that are
 * not JSON (an error message, say), and for an adapter with echoUntilRecognised every line until the first recognised
 * one, go to the terminal as they came; never to the progress file.
 */
export function streamHandler(
  adapter: Pick<HarnessAdapter, 'streamLine' | 'echoUntilRecognised'>,
  show: (line: string) => void,
  progress: { line(text: string): void } | null,
): ((line: string) => void) | undefined {
  const streamLine = adapter.streamLine?.bind(adapter);
  if (streamLine === undefined) return undefined;
  let recognised = false;
  return (l) => {
    const text = streamLine(l);
    if (text === null) {
      if (!isJson(l) || (adapter.echoUntilRecognised === true && !recognised)) show(l);
      return;
    }
    recognised = true;
    const cleaned = cleanLine(text);
    if (cleaned === null) return;
    show(`  › ${cleaned}`);
    progress?.line(cleaned);
  };
}

/**
 * The pull request's title and body (buildPrText) from the evidence and the code of the committed `tip` (as CI reads
 * the remote tip; never the worktree files), read with `git` (the hardened runner once the agent has run).
 */
async function prText(git: Git, worktree: string, baseSha: string, tip: string, id: string, config: FactoryConfig, env: NodeJS.ProcessEnv): Promise<{ title: string; body: string }> {
  const numstat = await git(['diff', '--numstat', `${baseSha}...${tip}`, '--', '.', ':(exclude)factory-evidence']).catch(() => null);
  const files: Partial<Record<(typeof PR_SOURCES)[number], string | null>> = {};
  for (const n of PR_SOURCES) files[n] = await git(['cat-file', 'blob', `${tip}:factory-evidence/${id}/${n}`]).catch(() => null);
  return buildPrText({ id, evidenceDir: join(worktree, 'factory-evidence', id), numstat, config, secrets: secretValuesFrom(env), files });
}

/** Opens the change's pull request with `text` and labels it factory:local; resolves to its number. */
async function openPr(gh: LocalGithubClient, branch: string, base: string, id: string, text: { title: string; body: string }, repo: string): Promise<number> {
  let n: number;
  try {
    n = await gh.openPr({ head: branch, base, ...text });
  } catch (e) {
    throw new Stop(`the pull request of ${id} could not be opened: ${firstLine(e)}`);
  }
  try {
    await gh.addLabel(n, 'factory:local');
  } catch (e) {
    throw new Stop(`could not add the label factory:local to #${n}: ${firstLine(e)}. Create it once with: gh label create factory:local --repo ${repo}`);
  }
  return n;
}

/**
 * The member's Playwright package for a local reviewer's browser checks (FACTORY_PLAYWRIGHT_DIR), when it exists outside
 * every directory in `repos` (the repository's own Playwright is the branch's, which the reviewer must not run); else null.
 */
function playwrightOutside(env: NodeJS.ProcessEnv, repos: string[]): string | null {
  const dir = env['FACTORY_PLAYWRIGHT_DIR'];
  if (dir === undefined || dir === '') return null;
  let real: string;
  try {
    real = realpathSync(resolve(dir));
  } catch {
    return null;
  }
  for (const r of repos) {
    let repo: string;
    try {
      repo = realpathSync(r);
    } catch {
      continue;
    }
    if (real === repo || real.startsWith(repo + sep)) return null;
  }
  return real;
}

/** One refusal: a line for the member and the exit code. */
class Stop extends Error {
  constructor(
    message: string,
    readonly code = 1,
    readonly toStdout = false,
  ) {
    super(message);
  }
}

const firstLine = (e: unknown): string => String(e instanceof Error ? e.message : e).split('\n')[0]!;

/** The remote tip of a branch (git ls-remote), or null when it does not exist. */
async function remoteTip(git: Git, branch: string): Promise<string | null> {
  const out = (await git(['ls-remote', 'origin', `refs/heads/${branch}`])).trim();
  const line = out.split('\n').find((l) => l.endsWith(`\trefs/heads/${branch}`));
  return line ? line.split('\t')[0]! : null;
}

/** What comes after a pushed stage: its human gate, or another run. */
export function nextStep(stage: Stage, config: FactoryConfig, tier: Tier): string {
  const gates = requiredGates(config, tier);
  if (stage === 'draft-spec' && gates.includes('spec')) return 'spec approval (a person with write access adds the label factory:spec-approved)';
  if (stage === 'draft-plan' && gates.includes('plan')) return 'plan approval (a person with write access adds the label factory:plan-approved)';
  if (stage === 'verify' && config.aiReview.enabled) return 'the AI review (run again; it runs the reviewer)';
  if (stage === 'ai-review' || stage === 'ai-fix') return 'CI records and posts the review; run again when it asks';
  if (stage === 'verify' && tier === 'high') return 'the review (a configured reviewer approves the pull request)';
  if (stage === 'verify' && gates.includes('deploy')) return 'the deploy approval';
  return 'run again';
}

/** The stages a member runs locally and CI then checks (local_stage), and what `factory run` says while CI has one to check. */
type LocalStage = 'build' | 'verify' | 'ai-review' | 'ai-fix';
const WAITING: Record<LocalStage, string> = {
  build: 'Waiting for CI to test', verify: 'Waiting for CI to verify', 'ai-review': 'Waiting for CI to record and post the AI review of',
  'ai-fix': 'Waiting for CI to record the fix of',
};

/**
 * The local run CI has yet to check, mirroring the workflow's local_pushed and local_stage: the newest evidence commit
 * on `start` (subject "factory: evidence for ", topological order) when it is a local run's commit (a Factory-Local-Run
 * line, no Factory-Verified-Code line: every CI persist commit carries one) of build, verify, ai-review or ai-fix that
 * CI would accept. CI accepts a local build only when the branch has code since the default branch (branch_has_code),
 * and a local verify or ai-review only when the tip's CODE SIG is that commit's; otherwise it posts "ready for a local
 * run" and persists nothing, so waiting would never end. A local ai-fix is pending only when CI's handling of it
 * commits (it carries replies, which CI consumes, or code that is not verified); CI takes one that does neither once
 * and then posts "ready". Null when nothing is pending. The caller waits only when this is the stage localStage
 * computes: CI accepts no local commit of another stage either.
 */
async function pendingLocalRun(git: Git, start: string, baseSha: string, changeId: string): Promise<LocalStage | null> {
  const PREFIX = 'factory: evidence for ';
  const line = (await git(['log', '--topo-order', '--format=%H %s', start])).split('\n').find((l) => l.slice(41).startsWith(PREFIX));
  if (line === undefined) return null;
  const commit = line.slice(0, 40);
  const body = await git(['log', '-1', '--format=%B', commit]);
  if (!/^Factory-Local-Run: /m.test(body) || /^Factory-Verified-Code/m.test(body)) return null;
  const m = /^factory: evidence for (\S+) \((build|verify|ai-review|ai-fix)\)$/.exec(line.slice(41));
  if (m === null || m[1] !== changeId) return null;
  const stage = m[2] as LocalStage;
  // As local_stage: a review or fix commit made by the workflow bot is never a member's local run.
  if ((stage === 'ai-review' || stage === 'ai-fix') && (await git(['log', '-1', '--format=%an%n%ae%n%cn%n%ce', commit])).includes(WORKFLOW_BOT)) return null;
  if (stage === 'ai-fix') {
    for (const n of [REPLIES_INPUT, FIX_EMPTY]) if ((await git(['ls-tree', '--name-only', commit, '--', `factory-evidence/${changeId}/${n}`])).trim() !== '') return 'ai-fix';
    return (await verifiedAt(git, commit, changeId)).verified ? null : 'ai-fix';
  }
  if (stage === 'build') {
    // As branch_has_code: anything that cannot be compared counts as no code.
    const code = await git(['diff', '--name-only', `${baseSha}...${start}`, '--', '.', ':(exclude)factory-evidence']).catch(() => '');
    return code.trim() !== '' ? 'build' : null;
  }
  try {
    return (await codeSig(git, start, changeId)) === (await codeSig(git, commit, changeId)) ? stage : null;
  } catch {
    return null;
  }
}

export async function runLocal(o: RunOptions, d: RunDeps): Promise<number> {
  const env = o.env ?? process.env;
  const gitIn = d.git ?? ((cwd: string, e: NodeJS.ProcessEnv = env) => gitRunner(cwd, e));
  const out = d.out ?? ((l: string) => process.stdout.write(l + '\n'));
  const err = d.err ?? ((l: string) => process.stderr.write(l + '\n'));
  const now = d.now ?? (() => new Date());
  const id = o.changeId;
  const branch = `factory/${id}`;
  let worktree: string | null = null;
  let keepWorktree = false;
  let progress: ReturnType<typeof createProgressWriter> | null = null;
  let git: Git | null = null;
  let snap: GitSnapshot | null = null;
  let unlock: (() => void) | null = null;
  try {
    const top = (await gitIn(o.cwd)(['rev-parse', '--show-toplevel'])).trim();
    git = gitIn(top);
    const g = git;

    // 1. The default branch, from the factory.yaml that step 2 proves equal to the default branch's.
    await g(['fetch', '--quiet', 'origin']);
    let defaultBranch: unknown;
    try {
      defaultBranch = (parseYaml(readFileSync(join(top, 'factory.yaml'), 'utf8')) as { codeHost?: { defaultBranch?: unknown } } | null)?.codeHost?.defaultBranch;
    } catch {
      defaultBranch = undefined;
    }
    if (typeof defaultBranch !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(defaultBranch) || defaultBranch.includes('..')) {
      throw new Stop('factory.yaml in this checkout names no valid codeHost.defaultBranch');
    }
    const base = `origin/${defaultBranch}`;
    let baseSha: string;
    try {
      baseSha = (await g(['rev-parse', '--verify', '-q', `${base}^{commit}`])).trim();
    } catch {
      throw new Stop(`${base} does not exist: is ${defaultBranch} the default branch on GitHub?`);
    }

    // 2. Trusted CLI and config: byte-equal to the default branch's.
    const outdated = new Stop(`update your checkout: the factory on ${defaultBranch} changed`);
    const blob = async (rev: string): Promise<string> => (await g(['rev-parse', '--verify', '-q', rev])).trim();
    let same: boolean;
    try {
      const [cliBase, cliHere, yamlBase, yamlHere] = [
        await blob(`${baseSha}:.factory/factory.mjs`),
        (await g(['hash-object', '--no-filters', '--', o.selfPath])).trim(),
        await blob(`${baseSha}:factory.yaml`),
        (await g(['hash-object', '--no-filters', '--', join(top, 'factory.yaml')])).trim(),
      ];
      same = cliBase === cliHere && yamlBase === yamlHere;
    } catch {
      same = false;
    }
    if (!same) throw outdated;
    const yamlText = await g(['show', `${baseSha}:factory.yaml`]);
    let config: FactoryConfig;
    try {
      config = parseConfig(yamlText, `factory.yaml on ${defaultBranch}`);
    } catch (e) {
      // The error is printed on one line: keep every issue (one that names OpenCode says it was removed). Each line is
      // cleaned (zod echoes an unknown key, which may hold control characters) and kept to cleanLine's length.
      if (e instanceof ConfigError) throw new Stop(e.message.split('\n').map((l) => cleanLine(l)).filter((l): l is string => l !== null).join(' '));
      throw e;
    }

    // 3. The harness: listed for local runs, and new enough.
    const harnessId = o.harness ?? config.localHarnesses[0];
    if (harnessId === undefined) throw new Stop('factory.yaml lists no localHarnesses');
    if (harnessId === 'opencode') throw new Stop(OPENCODE_REMOVED);
    if (!(config.localHarnesses as readonly string[]).includes(harnessId)) throw new Stop(`${harnessId} is not in localHarnesses`);
    const adapter = getAdapter(harnessId as Harness);
    const cli = adapter.id === 'claude-code' ? 'claude' : adapter.id;
    const version = await localVersionOk(adapter, d.run ?? envRunner(env));
    if (!version.ok) {
      if (version.found !== null && adapter.minVersion !== null) throw new Stop(`${cli} ${version.found} is older than ${adapter.minVersion}`);
      throw new Stop(`${cli} did not run (${cli} ${adapter.id === 'copilot' ? 'version' : '--version'} failed): install it and sign in`);
    }
    if (adapter.id === 'claude-code') {
      // Local runs pass --setting-sources and --strict-mcp-config; a CLI that does not list both must not run.
      let help = '';
      try {
        help = (await (d.run ?? envRunner(env))('claude', ['--help'])).stdout;
      } catch {
        /* treated as no flags listed */
      }
      if (!help.includes('--setting-sources') || !help.includes('--strict-mcp-config'))
        throw new Stop(`claude ${version.found} does not list --setting-sources and --strict-mcp-config in its help; local runs need both (update Claude Code)`);
    }

    // 4. The branch: from the remote factory/<id> when it exists, else from the default branch.
    const startRemote = await remoteTip(g, branch);
    if (startRemote !== null) await g(['fetch', '--quiet', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
    const start = startRemote ?? baseSha;
    // A local factory branch is reset to START: refuse when that would drop commits of the member's.
    let localTip = '';
    try {
      localTip = (await g(['rev-parse', '--verify', '-q', `refs/heads/${branch}`])).trim();
    } catch {
      /* none */
    }
    if (localTip !== '' && localTip !== start) {
      const behind = await g(['merge-base', '--is-ancestor', localTip, start]).then(() => true, () => false);
      if (!behind) throw new Stop(`your local branch ${branch} has commits not on GitHub; push or delete it first`);
    }
    const tmp = (d.tmpdir ?? osTmpdir)();
    const path = join(tmp, `factory-run-${id}-${now().getTime().toString(36)}${randomBytes(4).toString('hex')}`);
    try {
      await g(['worktree', 'add', '--quiet', '-B', branch, path, start]);
    } catch (e) {
      throw new Stop(`could not create a worktree on ${branch}: ${firstLine(e)} (a worktree kept by an earlier run may hold the branch: git worktree list)`);
    }
    worktree = path;
    const wt = gitIn(path);

    // 5. The stage CI would run.
    const issue = /^issue-([0-9]+)$/.exec(id);
    const issueNumber = issue ? Number(issue[1]) : null;
    let pr = await d.gh.prForBranch(branch);
    // A pushed spec always has its pull request (an earlier run may have pushed it and then failed to open one).
    if (pr === null && startRemote !== null && (await wt(['ls-tree', '--name-only', start, '--', `factory-evidence/${id}/spec.md`])).trim() !== '') {
      pr = await openPr(d.gh, branch, defaultBranch, id, await prText(wt, path, baseSha, start, id, config, env), o.repo);
    }
    let st: Awaited<ReturnType<typeof localStage>>;
    try {
      st = await localStage({ git: wt, gh: d.gh, tip: start, base: baseSha, changeId: id, pr, config, evidenceDir: join(path, 'factory-evidence') });
    } catch (e) {
      throw new Stop(`cannot compute the stage of ${id}: ${firstLine(e)}`);
    }
    const skill = SKILLS[st.stage];
    if (skill === undefined) throw new Stop(`Nothing to run: ${id} is at ${st.stage}. ${WAITS_ON[st.stage] ?? ''}`.trim(), 0, true);
    // CI's local_stage accepts only a local commit of the stage it computes itself (the same as st.stage).
    // A member's replies CI has not recorded yet: they change the facts (and so the stage), and CI consumes them in its
    // next run whatever stage it computes.
    if ((await wt(['ls-tree', '--name-only', start, '--', `factory-evidence/${id}/${REPLIES_INPUT}`])).trim() !== '') {
      throw new Stop(`Waiting for CI to record the replies of ${id}.`, 0, true);
    }
    const pending = await pendingLocalRun(wt, start, baseSha, id);
    if (pending !== null && pending === st.stage) throw new Stop(`${WAITING[pending]} ${id}.`, 0, true);
    // The reviewer's allowance (read tools, writes under factory-work/ only, no git) exists only for these harnesses.
    const reviewing = st.stage === 'ai-review';
    if (reviewing && !(REVIEWER_HARNESSES as readonly string[]).includes(adapter.id)) {
      throw new Stop(`the AI review runs locally only with ${REVIEWER_HARNESSES.join(', ')}: ${adapter.id} has no reviewer allowance (use --harness ${REVIEWER_HARNESSES[0]})`);
    }

    // 6. Labels: CI sees the change is run locally.
    for (const n of [issueNumber, pr]) {
      if (n === null) continue;
      try {
        await d.gh.addLabel(n, 'factory:local');
      } catch (e) {
        throw new Stop(`could not add the label factory:local to #${n}: ${firstLine(e)}. Create it once with: gh label create factory:local --repo ${o.repo}`);
      }
    }

    // 7. The trusted meta.json (as the workflow's effective_tier), and the work files.
    const evidence = prepareEvidence(path, id, config, st.tier);
    const ticket = issueNumber === null ? null : await d.gh.issueText(issueNumber);
    await writeWorkFiles(wt, path, baseSha, ticket);
    // The reviewer's inputs as CI writes them; an earlier round's outputs (and an ai-fix's replies input) are gone.
    if (reviewing || st.stage === 'ai-fix') clearReviewOutputs(evidence.folder);
    if (reviewing) {
      try {
        await writeReviewInputs(wt, path, baseSha);
      } catch (e) {
        throw new Stop(`cannot write the AI reviewer's inputs: ${firstLine(e)}`);
      }
    }
    const e2e = reviewing ? config.aiReview.e2e : undefined;
    // Browser checks need a Playwright the reviewer cannot change: the member's own, outside the repository.
    const playwright = reviewing ? playwrightOutside(env, [top, path]) : null;
    if (reviewing && e2e?.use.includes('browser') === true && playwright === null) {
      out('Browser checks are skipped: set FACTORY_PLAYWRIGHT_DIR to a Playwright package installed outside the repository (docs/onboarding.md, "Local runs").');
    }

    // 8. The protected paths before the run.
    const before = await protectedSig(wt, path, 'HEAD');

    // 9. The agent.
    const model = o.model ?? (reviewing ? config.aiReview.model : undefined) ?? config.localModel ?? config.agents.find((a) => a.harness === adapter.id)?.model;
    const prefixes = stackCommandPrefixes(config);
    const prompt = stagePrompt({ skill, changeId: id, stage: st.stage, pr, tier: st.tier, facts: st.facts, projectCommands: projectCommandsText(prefixes), local: true, format: config.stack.formatCommand !== undefined });
    // The reviewer's command comes from the same builder as CI's (harness-args), never from the builder's allowance.
    const buildCommand = (p: string): ReturnType<typeof adapter.headless> => reviewing
      ? reviewerCommand(config, adapter.id, { prompt: p, cwd: path, local: true, browser: playwright !== null && e2e?.use.includes('browser') === true, ...(model === undefined ? {} : { model }) })
      : adapter.headless(p, {
        cwd: path, local: true, advisorEnabled: config.advisor.enabled && adapter.advisor === 'native',
        allowedBashPrefixes: prefixes, allowedShellPrefixes: prefixes, ...(model === undefined ? {} : { model }),
      });
    let h = buildCommand(prompt);
    // The repository's git configuration: trusted git commands after the run would obey a change to it (an
    // fsmonitor or alias), so it must come back unchanged.
    // The member's global configuration too (it acts on push and ls-remote): copied now, compared afterwards. Every
    // git call after the agent starts is hardened (hardenedGit) and pinned to these git dirs.
    const [commonDir, gitDir] = [(await wt(['rev-parse', '--git-common-dir'])).trim(), (await wt(['rev-parse', '--git-dir'])).trim()].map((p) => realpathSync(resolve(path, p)));
    // The member's checkout may be a linked worktree itself: its config.worktree is then in its own git dir.
    const memberGitDir = realpathSync(resolve(top, (await g(['rev-parse', '--git-dir'])).trim()));
    const wtFiles = [...new Set([commonDir!, gitDir!, memberGitDir].map((dir) => join(dir, 'config.worktree')))];
    snap = snapshotGitConfig(env, tmp, [join(commonDir!, 'config'), ...wtFiles], { gitDir: gitDir!, commonDir: commonDir!, workTree: path, memberGitDir });
    // The hooks and info files of the member's git dir: their own next git command would run what the agent left there.
    const hooksBefore = snapshotHooks(commonDir!);
    const hardArgs = snap.args;
    const hw: Git = ((r: Git): Git => (args) => r([...hardArgs, ...args]))(gitIn(path, snap.env));
    git = ((r: Git): Git => (args) => r([...hardArgs, ...args]))(gitIn(top, snap.baseEnv));
    const reviewLog = `${path}.review-log.jsonl`;
    const harnessEnv: NodeJS.ProcessEnv = { ...env, ...h.env, FACTORY_CHANGE_ID: id, FACTORY_STAGE: st.stage };
    for (const k of ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']) delete harnessEnv[k];
    if (reviewing) {
      // The trusted e2e log: a file next to the worktree (outside it, so the reviewer's tools cannot write it); the wrappers
      // and the e2e command below append to it, and it is committed as review-e2e-log.jsonl for CI to read.
      writeFileSync(reviewLog, '');
      harnessEnv[REVIEW_LOG_ENV] = reviewLog;
      delete harnessEnv['FACTORY_PLAYWRIGHT_DIR'];
      if (playwright !== null) harnessEnv['FACTORY_PLAYWRIGHT_DIR'] = playwright;
    }
    // The dependencies the app needs (CI's trusted deps step): stack.installCommand, minimal environment, no tokens, a
    // timeout. A failure is one high finding (the app is then not started) and its output goes to the app log.
    let installFinding: Finding | null = null;
    if (reviewing && e2e?.start !== undefined && config.stack.installCommand !== undefined) {
      out(`Installing dependencies: ${config.stack.installCommand}`);
      installFinding = await (d.installDeps ?? installDeps)({ cmd: config.stack.installCommand, cwd: path, env });
      if (installFinding !== null) out('The install failed; that is recorded as a high finding and the app is not started.');
    }
    // The work tree outside factory-work/ before the reviewer (and the app, which is the branch's code) runs.
    const withIndex = (idx: string): Git => ((r: Git): Git => (args) => r([...hardArgs, ...args]))(gitIn(path, { ...snap!.env, GIT_INDEX_FILE: idx }));
    const treeBefore = reviewing ? await treeOutsideWork(withIndex, tmp) : null;
    out(`Running ${st.stage} for ${id} with ${cli} ${version.found} in ${path}`);
    keepWorktree = true;
    const minutes = o.timeoutMinutes ?? 30;
    try {
      // This repository's ended and abandoned progress files go first, so they do not pile up without a status app.
      pruneProgress(o.repo, { env });
      progress = createProgressWriter({ repo: o.repo, change: id, stage: st.stage, env, ...(pr === null ? {} : { pr }) });
    } catch (e) {
      err(`warning: no progress is written for the live board: ${firstLine(e)}`);
    }
    const onLine = streamHandler(adapter, out, { line: (t) => progress?.line(t) });
    let startFinding: object | null = null;
    let appPid: number | null = null;
    let result: Awaited<ReturnType<SpawnHarness>>;
    try {
      if (reviewing) {
        unlock = makeReadOnly(path, REVIEW_READ_ONLY);
        // The app and the e2e command run the branch's code with the run-tests minimal environment (no token, no
        // credential), as the workflow's review e2e start / command; a failure to start is a finding, not a stop.
        if (installFinding !== null) startFinding = installFinding;
        else if (e2e?.start !== undefined && e2e.ready !== undefined) {
          out(`Starting the app: ${e2e.start}`);
          const app = await (d.startApp ?? startApp)({ cmd: e2e.start, ready: e2e.ready, timeoutMs: e2e.readyTimeoutSeconds * 1000, cwd: path, env });
          if (app.ok) appPid = app.pid;
          else {
            startFinding = app.finding;
            if (app.portInUse === true) writeFileSync(`${reviewLog}.blocked`, 'port in use\n');
            out('The app did not start; that is recorded as a high finding.');
          }
        }
        if (e2e?.command !== undefined) {
          mkdirSync(join(path, E2E_DIR, 'home'), { recursive: true });
          const r = await runCheck(e2e.command, path, minimalEnv(join(path, E2E_DIR, 'home'), env));
          writeFileSync(join(path, COMMAND_OUT), scrubSecrets(`$ ${e2e.command}\n${r.output}\n[exit ${r.exitCode}]\n`, secretValuesFrom(env)));
          appendReviewLog({ kind: 'command', exit: r.exitCode }, { [REVIEW_LOG_ENV]: reviewLog });
        }
      }
      if (reviewing) {
        // The reviewer's run prompt also carries the factory-computed facts (the same text as CI's `review facts`): whether
        // the app is up, and the ids of the previous round's open findings.
        const facts = reviewFactsText({ e2e, appStarted: startFinding === null, previous: readReviewRecord(evidence.folder.root), spec: readSpecText(evidence.folder.root) });
        if (facts !== '') h = buildCommand(`${prompt} ${facts}`);
      }
      result = await (d.spawnHarness ?? spawnStreaming)(h.command, h.args, { cwd: path, env: harnessEnv, timeoutMs: minutes * 60_000, ...(onLine === undefined ? {} : { onLine }) });
    } finally {
      if (appPid !== null) (d.stopApp ?? stopApp)(appPid);
      unlock?.();
    }
    const kept = `the worktree is kept at ${path}`;
    if (result.timedOut) {
      out(`The worktree is kept at ${path}.`);
      const hooks = changedHooks(commonDir!, hooksBefore);
      if (hooks.length > 0) out(`The agent changed the hooks or info files of your git directory (${hooks.join(', ')}); inspect them before your next git command.`);
      throw new Stop(`the agent did not finish within ${minutes} minutes; nothing was pushed`);
    }

    // 10. The branch and the protected paths after the run.
    const changedCfg = changedConfig(snap);
    if (changedCfg.length > 0) throw new Stop(`the git configuration changed during the run (${changedCfg.join(', ')}); nothing was pushed; ${kept}`);
    const replaced = replaceRefs(commonDir!);
    if (replaced.length > 0) throw new Stop(`the repository has replace refs or grafts (${replaced.join(', ')}); nothing was pushed; ${kept}`);
    const hooks = changedHooks(commonDir!, hooksBefore);
    if (hooks.length > 0) {
      throw new Stop(`the agent changed the hooks or info files of your git directory (${hooks.join(', ')}); inspect them before your next git command; nothing was pushed; ${kept}`);
    }
    let head = '';
    try {
      head = (await hw(['symbolic-ref', '-q', 'HEAD'])).trim();
    } catch {
      /* detached */
    }
    if (head !== `refs/heads/${branch}`) throw new Stop(`the agent left ${branch}; nothing was pushed; ${kept}`);
    // The reviewer changes nothing outside factory-work/: a change (or a commit) is discarded, and one high finding is
    // recorded instead of its findings (as the workflow's review_check).
    let tampered = false;
    if (treeBefore !== null) {
      const moved = (await hw(['rev-parse', 'HEAD'])).trim() !== (await hw(['rev-parse', `${start}^{commit}`])).trim();
      if (moved || (await treeOutsideWork(withIndex, tmp)) !== treeBefore) {
        tampered = true;
        if (moved) await hw(['reset', '-q', '--mixed', start]);
        await restoreOutsideWork(withIndex, tmp, treeBefore);
        out('The reviewer changed files outside factory-work/; the changes were discarded and a high finding is recorded instead of its findings.');
      }
    }
    const changed = await protectedViolations(hw, path, start, before);
    if (changed.length > 0) throw new Stop(`protected files changed: ${changed.join(', ')}; nothing was pushed; ${kept}`);
    try {
      await hw(['merge-base', '--is-ancestor', start, 'HEAD']);
    } catch {
      throw new Stop(`the agent rewrote the history of ${branch}; nothing was pushed; ${kept}`);
    }
    // Records only CI writes: an agent commit must not add, change or delete them (they would steer the stage CI
    // computes). Outside an ai-fix run the builder's replies input is one of them too (CI passes it to review replies).
    const owned = st.stage === 'ai-fix' ? CI_OWNED : [...CI_OWNED, REPLIES_INPUT, FIX_EMPTY];
    const ciRecords = (await hw(['diff', '--name-only', '-z', '--no-renames', '--diff-filter=ACDMT', start, 'HEAD', '--', ...owned.map((n) => `factory-evidence/${id}/${n}`)])).split('\0').filter(Boolean).sort();
    if (ciRecords.length > 0) throw new Stop(`the agent changed records only CI may write: ${ciRecords.join(', ')}; nothing was pushed; ${kept}`);
    const run = adapter.parseRun(result.stdout);
    if (result.exitCode !== 0 || run.isError) {
      const raw = adapter.runFailure?.(result.stdout) ?? null;
      const why = raw === null ? null : cleanLine(raw);
      if (why !== null) out(`The agent's result: ${why}`);
      throw new Stop(`the ${st.stage} agent run failed (exit status ${result.exitCode}${why === null ? '' : `, ${why}`}); nothing was pushed; ${kept}`);
    }

    // 11. The evidence commit. A review's outputs (CI records them), a fix's replies (CI passes them to review replies).
    if (reviewing) {
      const problem = writeReviewEvidence(path, evidence.folder, { tampered, startFinding, secrets: secretValuesFrom(env), e2eLog: reviewLog });
      rmSync(reviewLog, { force: true });
      rmSync(`${reviewLog}.blocked`, { force: true });
      if (problem !== null) throw new Stop(`${problem}; nothing was pushed; ${kept}`);
    }
    if (st.stage === 'ai-fix') {
      const replied = takeReplies(path, evidence.folder, secretValuesFrom(env));
      const fixed = (await hw(['diff', '--name-only', start, 'HEAD', '--', '.', ':(exclude)factory-evidence'])).trim() !== '';
      if (!replied && !fixed) {
        // Nothing to push but this: CI would never see the empty fix. It marks it (review fix-noop) and pauses the review.
        writeFixEmpty(evidence.folder, await codeSig(hw, 'HEAD', id), now());
        out('the ai-fix run committed no fix and wrote no replies; CI will pause the review');
      }
    }
    try {
      recordRun(evidence, { harness: adapter.id, version: version.found!, model: model ?? null }, adapter.costReporting ? run.costUsd : null);
    } catch (e) {
      throw new Stop(`${firstLine(e)}; nothing was pushed; ${kept}`);
    }
    const committed = await commitEvidence(hw, path, id, st.stage, `${adapter.id} ${version.found}`, start);
    if (committed.problem !== null) throw new Stop(`${committed.problem}; nothing was pushed; ${kept}`);
    if (committed.dropped.length > 0) out(`not pushed (CI records it): ${committed.dropped.join(' ')}`);
    if (!committed.anything) {
      keepWorktree = false;
      throw new Stop(`The ${st.stage} run changed nothing; nothing was pushed.`);
    }
    for (const n of committed.uncommitted) out(`not pushed (uncommitted): ${n}`);

    // 12. Push, unless the branch moved on GitHub during the run.
    let nowRemote: string | null;
    try {
      nowRemote = await remoteTip(hw, branch);
    } catch (e) {
      throw new Stop(`could not read ${branch} on GitHub: ${firstLine(e)}; nothing was pushed; ${kept}`);
    }
    if (nowRemote !== startRemote) {
      throw new Stop(`the branch ${branch} changed on GitHub during the run (an agent push or another member); nothing more was pushed; check it on GitHub; ${kept}`);
    }
    try {
      await hw(['push', '--quiet', '--no-verify', 'origin', `refs/heads/${branch}:refs/heads/${branch}`]);
    } catch (e) {
      const m = String((e as Error).message);
      if (/rejected|non-fast-forward|fetch first|stale info/.test(m)) throw new Stop(`Someone else pushed to ${branch} while this ran; nothing was overwritten. Run again.`);
      throw new Stop(`git push failed: ${firstLine(e)}; ${kept}`);
    }
    keepWorktree = o.keep;
    progress?.end('done');
    progress = null;

    // 13. The pull request, once a spec is on the branch (idempotent: only when there is none); an open one gets the
    // title and body of what was just pushed (a failure there is only reported).
    if (pr === null && (await hw(['ls-tree', '--name-only', 'HEAD', '--', `factory-evidence/${id}/spec.md`])).trim() !== '') {
      try {
        await openPr(d.gh, branch, defaultBranch, id, await prText(hw, path, baseSha, 'HEAD', id, config, env), o.repo);
      } catch (e) {
        throw new Stop(`Pushed ${st.stage} for ${id}, but ${firstLine(e)}. Run again to open it.`);
      }
    } else if (pr !== null) {
      await d.gh.editPr(pr, await prText(hw, path, baseSha, 'HEAD', id, config, env)).catch((e: unknown) => out(`warning: the description of #${pr} was not updated: ${firstLine(e)}`));
    }

    // 14.
    out(`Pushed ${st.stage} for ${id}. CI now checks it; the next step is ${nextStep(st.stage, config, st.tier)}.`);
    if (o.keep) out(`The worktree is kept at ${path}.`);
    return 0;
  } catch (e) {
    progress?.end('failed');
    progress = null;
    if (e instanceof Stop) {
      (e.toStdout ? out : err)(e.message);
      return e.code;
    }
    err(`error: ${firstLine(e)}${worktree !== null && keepWorktree ? `; the worktree is kept at ${worktree}` : ''}`);
    return 1;
  } finally {
    unlock?.();
    if (worktree !== null && !keepWorktree && git !== null) {
      await git(['worktree', 'remove', '--force', worktree]).catch(() => undefined);
    }
    if (snap !== null) disposeSnapshot(snap);
  }
}
