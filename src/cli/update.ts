/**
 * `zforge update ...` (trusted, workflow only; a local run calls the same functions in src/git/branch-update.ts). Item 8:
 * - `plan --git-dir <fresh repo> --tip <sha> --base <sha> --change <id> --stage <stage> --default-branch <b>
 *   --protected-file <file> --repo R [--pr n] [--command <comment id>] [--turn]`: measures the remote tip against the default
 *   branch tip in the workflow's fresh repository and, when an update is due (a person's /zforge update; or protected
 *   paths that differ; or a stage that drafts the plan, builds or verifies while the branch is behind), merges. Prints one
 *   line: `none`, `uptodate`, `merged <commit> <reason> <behind>` (the merge commit is in the fresh repository, not
 *   pushed: the shell pushes it with a lease), `conflicts`, `refused` (`refused posted` when the reason was posted by this call) or `failed`. The conflict, refusal and command
 *   answers are posted here (each once: marker); the shell only pushes.
 * - `done --repo R --pr n --change <id> --default-branch <b> --commit <sha> --reason <r> --behind <n> --verified yes|no`:
 *   after the push, the "merged" comment (for a command, a protected-paths update or a change that was verified).
 */
import { BOT_EMAIL, BOT_NAME } from '../bot.js';
import { readFileSync } from 'node:fs';
import { GhCliClient } from '../github/client.js';
import {
  autoOffComment, bareGit, conflictComment, failedUpdateComment, measure, mergeCommit, mergeProblem, refusedComment, touchesWorkflows, updatedComment, updateReason, upToDateComment,
  workflowsComment, type BaseFacts,
} from '../git/branch-update.js';
import { config, parse, parsePr, required, UsageError } from './context.js';
import { spawnRunner } from './runner.js';

const warn = (m: string): void => {
  process.stderr.write(`::warning::${m}\n`);
};
const SHA = /^[0-9a-f]{40}$/;
const sha = (v: Record<string, unknown>, k: string): string => {
  const s = required(v, k);
  if (!SHA.test(s)) throw new UsageError(`--${k} must be a full commit id`);
  return s;
};
const changeId = (v: Record<string, unknown>): string => {
  const id = required(v, 'change');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) throw new UsageError('--change must be a change id');
  return id;
};
const branchName = (v: Record<string, unknown>): string => {
  const b = required(v, 'default-branch');
  if (!/^[A-Za-z0-9._/-]{1,200}$/.test(b) || b.includes('..')) throw new UsageError('invalid --default-branch');
  return b;
};

function client(repo: string): GhCliClient {
  try {
    return new GhCliClient(spawnRunner, repo);
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
}

/** Posts `text` on the pull request unless a comment there already carries its first line (its marker). True when posted. */
async function once(gh: GhCliClient, pr: number | null, text: string): Promise<boolean> {
  if (pr === null) return false;
  try {
    const marker = text.split('\n')[0]!;
    if ((await gh.issueComments(pr)).some((c) => c.body.includes(marker))) return false;
    await gh.comment(pr, text);
    return true;
  } catch (e) {
    warn(`the update comment could not be posted: ${(e as Error).message.split('\n')[0]}`);
    return false;
  }
}

export async function updatePlan(argv: string[]): Promise<number> {
  const v = parse(argv, {
    'git-dir': { type: 'string' }, tip: { type: 'string' }, base: { type: 'string' }, change: { type: 'string' }, stage: { type: 'string' },
    'default-branch': { type: 'string' }, 'protected-file': { type: 'string' }, repo: { type: 'string' }, pr: { type: 'string' }, command: { type: 'string' },
    config: { type: 'string' }, turn: { type: 'boolean' },
  });
  // c3: branchUpdate.auto from the trusted config (default on when no config is given).
  const auto = typeof v['config'] === 'string' ? config(v).branchUpdate.auto : true;
  const [tip, base, id, defaultBranch] = [sha(v, 'tip'), sha(v, 'base'), changeId(v), branchName(v)];
  const stage = required(v, 'stage');
  const gitDir = required(v, 'git-dir');
  if (!gitDir.startsWith('/')) throw new UsageError('--git-dir must be an absolute path');
  const protectedPaths = readFileSync(required(v, 'protected-file'), 'utf8').split('\0').filter(Boolean);
  if (protectedPaths.length === 0) throw new UsageError('--protected-file lists no path');
  const gh = client(required(v, 'repo'));
  const pr = typeof v['pr'] === 'string' && v['pr'] !== '' ? parsePr(v['pr']) : null;
  let cmd: number | null = null;
  if (typeof v['command'] === 'string' && v['command'] !== '') {
    if (!/^[1-9][0-9]{0,18}$/.test(v['command'])) throw new UsageError('--command must be a comment id');
    cmd = Number(v['command']);
  }
  const git = bareGit(gitDir, { name: BOT_NAME, email: BOT_EMAIL });
  const say = (line: string): number => {
    process.stdout.write(`${line}\n`);
    return 0;
  };
  let f: BaseFacts;
  try {
    f = await measure(git, tip, base, protectedPaths);
  } catch (e) {
    warn(`zforge/${id} could not be measured against ${defaultBranch}: ${(e as Error).message}`);
    if (cmd !== null) await once(gh, pr, failedUpdateComment({ changeId: id, defaultBranch, id: cmd }));
    return say('failed');
  }
  const reason = updateReason(f, stage, cmd !== null, auto, v['turn'] === true);
  if (reason === null && !auto && f.protectedDiffer && f.behind > 0) {
    return say((await once(gh, pr, autoOffComment({ changeId: id, defaultBranch, tip, base, pr }))) ? 'refused posted' : 'refused');
  }
  if (reason === null) {
    if (cmd !== null) {
      await once(gh, pr, upToDateComment({ changeId: id, defaultBranch, id: cmd }));
      return say('uptodate');
    }
    return say('none');
  }
  const command = cmd === null ? {} : { command: { id: cmd } };
  if (f.conflicts.length > 0) {
    await once(gh, pr, conflictComment({ changeId: id, defaultBranch, tip, base, facts: f, ...command }));
    return say('conflicts');
  }
  let problem: string | null;
  try {
    problem = await mergeProblem(git, f, tip, base, protectedPaths);
  } catch (e) {
    problem = `the merge could not be checked (${(e as Error).message})`;
  }
  if (problem !== null) {
    return say((await once(gh, pr, refusedComment({ changeId: id, defaultBranch, tip, base, why: problem, ...command }))) ? 'refused posted' : 'refused');
  }
  // c1: a merge that changes workflow files cannot be pushed with the job token: no push is tried.
  let workflows: boolean;
  try {
    workflows = await touchesWorkflows(git, tip, f.tree!);
  } catch {
    workflows = true;
  }
  if (workflows) {
    return say((await once(gh, pr, workflowsComment({ changeId: id, defaultBranch, base, pr, ...command }))) ? 'refused posted' : 'refused');
  }
  try {
    const c = await mergeCommit(git, { tree: f.tree!, tip, base, changeId: id, defaultBranch, ...(cmd === null ? {} : { handled: cmd }) });
    return say(`merged ${c} ${reason} ${f.behind}`);
  } catch (e) {
    warn(`the update merge could not be committed: ${(e as Error).message}`);
    if (cmd !== null) await once(gh, pr, failedUpdateComment({ changeId: id, defaultBranch, id: cmd }));
    return say('failed');
  }
}

export async function updateDone(argv: string[]): Promise<number> {
  const v = parse(argv, {
    repo: { type: 'string' }, pr: { type: 'string' }, change: { type: 'string' }, 'default-branch': { type: 'string' }, commit: { type: 'string' },
    reason: { type: 'string' }, behind: { type: 'string' }, verified: { type: 'string' },
  });
  const [commit, id, defaultBranch] = [sha(v, 'commit'), changeId(v), branchName(v)];
  const reason = required(v, 'reason');
  if (reason !== 'command' && reason !== 'turn' && reason !== 'protected' && reason !== 'behind') throw new UsageError('--reason must be command, turn, protected or behind');
  const behind = required(v, 'behind');
  if (!/^[1-9][0-9]{0,8}$/.test(behind)) throw new UsageError('--behind must be a count');
  const verified = required(v, 'verified') === 'yes';
  if (reason === 'behind' && !verified) return 0;
  const pr = parsePr(required(v, 'pr'));
  await once(client(required(v, 'repo')), pr, updatedComment({ changeId: id, defaultBranch, commit, reason, behind: Number(behind), verified }));
  return 0;
}
