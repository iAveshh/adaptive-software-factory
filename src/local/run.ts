/**
 * `factory run <change-id>`: the next agent stage of one change on the member's own machine, with their own signed-in
 * harness CLI, in a throwaway worktree. The trusted parts stay here: the factory checkout must equal the default
 * branch, the stage is computed from trusted facts (src/local/trusted-facts.ts), the agent may not push (its harness
 * denies it, and the remote branch is re-read before the push), protected paths are checked, and only this command
 * commits the evidence and pushes, as the member.
 */
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { tmpdir as osTmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { parseConfig } from '../config/load.js';
import type { FactoryConfig, Harness, Tier } from '../config/schema.js';
import { stackCommandPrefixes } from '../ci/prefixes.js';
import { requiredGates, type Stage } from '../gates/gates.js';
import type { CommandRunner, LocalGithubClient } from '../github/client.js';
import { getAdapter, localVersionOk } from '../harness/index.js';
import { projectCommandsText, stagePrompt } from './prompt.js';
import { changedConfig, disposeSnapshot, HARDENED_ARGS, replaceRefs, snapshotGitConfig, type GitSnapshot } from './hardened-git.js';
import { localStage, type Git } from './trusted-facts.js';
import { commitEvidence, prepareEvidence, protectedSig, protectedViolations, recordRun, writeWorkFiles } from './run-steps.js';

export interface RunOptions {
  changeId: string;
  /** Harness id; default localHarnesses[0]. */
  harness?: string;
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
export type SpawnHarness = (cmd: string, args: string[], o: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number }) => Promise<{ exitCode: number; stdout: string; timedOut: boolean }>;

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
}

const SKILLS: Partial<Record<Stage, string>> = { 'draft-spec': 'factory-intake', 'draft-plan': 'factory-plan', build: 'factory-build', verify: 'factory-verify' };

const WAITS_ON: Record<string, string> = {
  'await-spec-approval': 'It waits for a person with write access to add the label factory:spec-approved.',
  'await-plan-approval': 'It waits for a person with write access to add the label factory:plan-approved.',
  'await-review': 'It waits for a configured reviewer to approve the pull request; then comment /factory.',
  'await-deploy-approval': 'It waits for the deploy approval (a person with write access adds the label factory:deploy-approved).',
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
 * The harness streams to the terminal; its stdout is also kept, for the run's cost. It runs in its own process group
 * (so a timeout kills everything it started) with no stdin (the prompt is an argument); Ctrl-C and SIGTERM to this
 * command are passed on to that group.
 */
const spawnStreaming: SpawnHarness = (cmd, args, o) =>
  new Promise((resolve) => {
    let stdout = '';
    let timedOut = false;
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
    child.stdout.on('data', (d: Buffer) => {
      process.stdout.write(d);
      stdout += d.toString('utf8');
    });
    const done = (r: { exitCode: number; stdout: string }): void => {
      clearTimeout(timer);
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

/** Opens the change's pull request and labels it factory:local; resolves to its number. */
async function openPr(gh: LocalGithubClient, branch: string, base: string, id: string, issueNumber: number | null): Promise<number> {
  let n: number;
  try {
    n = await gh.openPr({
      head: branch, base, title: `Factory change ${id}`,
      body: `Factory change ${id}${issueNumber === null ? '' : ` for #${issueNumber}`}. Local run. Evidence: factory-evidence/${id}/.`,
    });
  } catch (e) {
    throw new Stop(`the pull request of ${id} could not be opened: ${firstLine(e)}`);
  }
  try {
    await gh.addLabel(n, 'factory:local');
  } catch (e) {
    throw new Stop(`could not add the label factory:local to #${n}: ${firstLine(e)}`);
  }
  return n;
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
function nextStep(stage: Stage, config: FactoryConfig, tier: Tier): string {
  const gates = requiredGates(config, tier);
  if (stage === 'draft-spec' && gates.includes('spec')) return 'spec approval (a person with write access adds the label factory:spec-approved)';
  if (stage === 'draft-plan' && gates.includes('plan')) return 'plan approval (a person with write access adds the label factory:plan-approved)';
  if (stage === 'verify' && tier === 'high') return 'the review (a configured reviewer approves the pull request)';
  if (stage === 'verify' && gates.includes('deploy')) return 'the deploy approval';
  return 'run again';
}

/**
 * When the newest evidence commit on `start` is a local run's build or verify commit, CI has not processed it yet:
 * the stage it would run again. Null otherwise.
 */
async function pendingLocalStage(git: Git, start: string, changeId: string): Promise<'build' | 'verify' | null> {
  const local = (await git(['log', '--topo-order', '-1', '--format=%H', '--grep=^Factory-Local-Run: ', start])).trim();
  if (local === '') return null;
  if ((await git(['log', '--format=%H', `${local}..${start}`, '--', `factory-evidence/${changeId}`])).trim() !== '') return null;
  const subject = (await git(['log', '-1', '--format=%s', local])).trim();
  const m = /^factory: evidence for (\S+) \((build|verify)\)$/.exec(subject);
  return m && m[1] === changeId ? (m[2] as 'build' | 'verify') : null;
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
  let git: Git | null = null;
  let snap: GitSnapshot | null = null;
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
    const config = parseConfig(await g(['show', `${baseSha}:factory.yaml`]), `factory.yaml on ${defaultBranch}`);

    // 3. The harness: listed for local runs, and new enough.
    const harnessId = o.harness ?? config.localHarnesses[0];
    if (harnessId === undefined) throw new Stop('factory.yaml lists no localHarnesses');
    if (!(config.localHarnesses as readonly string[]).includes(harnessId)) throw new Stop(`${harnessId} is not in localHarnesses`);
    const adapter = getAdapter(harnessId as Harness);
    const cli = adapter.id === 'claude-code' ? 'claude' : adapter.id;
    const version = await localVersionOk(adapter, d.run ?? envRunner(env));
    if (!version.ok) {
      if (version.found !== null && adapter.minVersion !== null) throw new Stop(`${cli} ${version.found} is older than ${adapter.minVersion}`);
      throw new Stop(`${cli} did not run (${cli} ${adapter.id === 'copilot' ? 'version' : '--version'} failed): install it and sign in`);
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
      pr = await openPr(d.gh, branch, defaultBranch, id, issueNumber);
    }
    let st: Awaited<ReturnType<typeof localStage>>;
    try {
      st = await localStage({ git: wt, gh: d.gh, tip: start, base: baseSha, changeId: id, pr, config, evidenceDir: join(path, 'factory-evidence') });
    } catch (e) {
      throw new Stop(`cannot compute the stage of ${id}: ${firstLine(e)}`);
    }
    const skill = SKILLS[st.stage];
    if (skill === undefined) throw new Stop(`Nothing to run: ${id} is at ${st.stage}. ${WAITS_ON[st.stage] ?? ''}`.trim(), 0, true);
    const pending = await pendingLocalStage(wt, start, id);
    if (pending !== null && pending === st.stage) {
      throw new Stop(pending === 'build' ? `Waiting for CI to test ${id}.` : `Waiting for CI to verify ${id}.`, 0, true);
    }

    // 6. Labels: CI sees the change is run locally.
    for (const n of [issueNumber, pr]) {
      if (n === null) continue;
      try {
        await d.gh.addLabel(n, 'factory:local');
      } catch (e) {
        throw new Stop(`could not add the label factory:local to #${n}: ${firstLine(e)}`);
      }
    }

    // 7. The trusted meta.json (as the workflow's effective_tier), and the work files.
    const evidence = prepareEvidence(path, id, config, st.tier);
    const ticket = issueNumber === null ? null : await d.gh.issueText(issueNumber);
    await writeWorkFiles(wt, path, baseSha, ticket);

    // 8. The protected paths before the run.
    const before = await protectedSig(wt, path, 'HEAD');

    // 9. The agent.
    const model = config.agents.find((a) => a.harness === adapter.id)?.model;
    const prefixes = stackCommandPrefixes(config);
    const prompt = stagePrompt({ skill, changeId: id, stage: st.stage, pr, tier: st.tier, facts: st.facts, projectCommands: projectCommandsText(prefixes), local: true });
    const h = adapter.headless(prompt, {
      cwd: path, local: true, advisorEnabled: config.advisor.enabled && adapter.advisor === 'native',
      allowedBashPrefixes: prefixes, allowedShellPrefixes: prefixes, ...(model === undefined ? {} : { model }),
    });
    // The repository's git configuration: trusted git commands after the run would obey a change to it (an
    // fsmonitor or alias), so it must come back unchanged.
    // The member's global configuration too (it acts on push and ls-remote): copied now, compared afterwards. Every
    // git call after the agent starts is hardened (hardenedGit) and pinned to these git dirs.
    const [commonDir, gitDir] = [(await wt(['rev-parse', '--git-common-dir'])).trim(), (await wt(['rev-parse', '--git-dir'])).trim()].map((p) => realpathSync(resolve(path, p)));
    snap = snapshotGitConfig(env, tmp, [join(commonDir!, 'config'), join(commonDir!, 'config.worktree'), join(gitDir!, 'config.worktree')]);
    const hardEnv = snap.env;
    const hw: Git = ((r: Git): Git => (args) => r([...HARDENED_ARGS, ...args]))(
      gitIn(path, { ...hardEnv, GIT_DIR: gitDir!, GIT_COMMON_DIR: commonDir!, GIT_WORK_TREE: path }),
    );
    git = ((r: Git): Git => (args) => r([...HARDENED_ARGS, ...args]))(gitIn(top, hardEnv));
    const harnessEnv: NodeJS.ProcessEnv = { ...env, ...h.env, FACTORY_CHANGE_ID: id, FACTORY_STAGE: st.stage };
    for (const k of ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']) delete harnessEnv[k];
    out(`Running ${st.stage} for ${id} with ${cli} ${version.found} in ${path}`);
    keepWorktree = true;
    const minutes = o.timeoutMinutes ?? 30;
    const result = await (d.spawnHarness ?? spawnStreaming)(h.command, h.args, { cwd: path, env: harnessEnv, timeoutMs: minutes * 60_000 });
    const kept = `the worktree is kept at ${path}`;
    if (result.timedOut) {
      out(`The worktree is kept at ${path}.`);
      throw new Stop(`the agent did not finish within ${minutes} minutes; nothing was pushed`);
    }

    // 10. The branch and the protected paths after the run.
    const changedCfg = changedConfig(snap);
    if (changedCfg.length > 0) throw new Stop(`the git configuration changed during the run (${changedCfg.join(', ')}); nothing was pushed; ${kept}`);
    const replaced = replaceRefs(commonDir!);
    if (replaced.length > 0) throw new Stop(`the repository has replace refs or grafts (${replaced.join(', ')}); nothing was pushed; ${kept}`);
    let head = '';
    try {
      head = (await hw(['symbolic-ref', '-q', 'HEAD'])).trim();
    } catch {
      /* detached */
    }
    if (head !== `refs/heads/${branch}`) throw new Stop(`the agent left ${branch}; nothing was pushed; ${kept}`);
    const changed = await protectedViolations(hw, path, start, before);
    if (changed.length > 0) throw new Stop(`protected files changed: ${changed.join(', ')}; nothing was pushed; ${kept}`);
    try {
      await hw(['merge-base', '--is-ancestor', start, 'HEAD']);
    } catch {
      throw new Stop(`the agent rewrote the history of ${branch}; nothing was pushed; ${kept}`);
    }
    const run = adapter.parseRun(result.stdout);
    if (result.exitCode !== 0 || run.isError) throw new Stop(`the ${st.stage} agent run failed (exit status ${result.exitCode}); nothing was pushed; ${kept}`);

    // 11. The evidence commit.
    try {
      recordRun(evidence, { harness: adapter.id, version: version.found!, model: model ?? null }, adapter.costReporting ? run.costUsd : null);
    } catch (e) {
      throw new Stop(`${firstLine(e)}; nothing was pushed; ${kept}`);
    }
    const committed = await commitEvidence(hw, path, id, st.stage, `${adapter.id} ${version.found}`, start);
    if (committed.problem !== null) throw new Stop(`${committed.problem}; nothing was pushed; ${kept}`);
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

    // 13. The pull request, once a spec is on the branch (idempotent: only when there is none).
    if (pr === null && (await hw(['ls-tree', '--name-only', 'HEAD', '--', `factory-evidence/${id}/spec.md`])).trim() !== '') {
      try {
        await openPr(d.gh, branch, defaultBranch, id, issueNumber);
      } catch (e) {
        throw new Stop(`Pushed ${st.stage} for ${id}, but ${firstLine(e)}. Run again to open it.`);
      }
    }

    // 14.
    out(`Pushed ${st.stage} for ${id}. CI now checks it; the next step is ${nextStep(st.stage, config, st.tier)}.`);
    if (o.keep) out(`The worktree is kept at ${path}.`);
    return 0;
  } catch (e) {
    if (e instanceof Stop) {
      (e.toStdout ? out : err)(e.message);
      return e.code;
    }
    err(`error: ${firstLine(e)}${worktree !== null && keepWorktree ? `; the worktree is kept at ${worktree}` : ''}`);
    return 1;
  } finally {
    if (worktree !== null && !keepWorktree && git !== null) {
      await git(['worktree', 'remove', '--force', worktree]).catch(() => undefined);
    }
    if (snap !== null) disposeSnapshot(snap);
  }
}
