/**
 * The default branch moving (item 8 of the workflow gaps): how far factory/<id> is behind the default branch, whether
 * merging it is clean, and the trusted update itself: a MERGE of the default branch into the change (never a rebase),
 * computed with `git merge-tree --write-tree` (Git 2.38+, S5: no work tree, no checkout, no hooks, no filters) and
 * committed with `commit-tree` (two parents, Factory-Verified-Code: none, M1). The caller pushes it with a lease on the
 * tip it read. CI runs this in its fresh authenticated repository (`factory update`), a local run in the member's
 * worktree before the agent (`factory run`): the same functions.
 *
 * A clean merge is refused when its protected paths differ from the default branch's (the branch itself changed them),
 * or when it changes anything the default branch did not change since the merge base (S5: nothing else may move).
 * Untrusted: file names (they come from the branch), shown to people only in a fenced block (conflictComment).
 */
import { spawn } from 'node:child_process';
import { pinnedCommand } from '../cli/runner.js';
import { sliceSafe } from '../cli/pr-body.js';

/** git with these arguments; resolves with stdout and the exit code (a non-zero exit does not reject: merge-tree exits 1 on conflicts). */
export type RunGit = (args: string[]) => Promise<{ stdout: string; code: number }>;

/** Options of every call: nothing the repository could configure runs (as the workflow's fgit). */
const HARDENED = [
  '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.sshCommand=false', '-c', 'core.pager=cat', '-c', 'core.editor=true',
  '-c', 'core.attributesFile=/dev/null', '-c', 'diff.external=', '-c', 'protocol.ext.allow=never', '-c', 'merge.renames=true',
];

/**
 * git in the bare repository `gitDir` (the workflow's fresh repository), with no global or system configuration, no
 * replace objects and none of the caller's GIT_* variables (tcli pins GIT_DIR to the workspace). `identity`: the
 * author and committer of commit-tree.
 */
export function bareGit(gitDir: string, identity?: { name: string; email: string }): RunGit {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_')) env[k] = v;
  Object.assign(env, {
    GIT_DIR: gitDir, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_NO_REPLACE_OBJECTS: '1', XDG_CONFIG_HOME: '/nonexistent',
    ...(identity === undefined ? {} : { GIT_AUTHOR_NAME: identity.name, GIT_AUTHOR_EMAIL: identity.email, GIT_COMMITTER_NAME: identity.name, GIT_COMMITTER_EMAIL: identity.email }),
  });
  return spawnGit(env, undefined);
}

/** git with `env` in `cwd` (HARDENED options first). */
export function spawnGit(env: NodeJS.ProcessEnv, cwd: string | undefined): RunGit {
  return (args) =>
    new Promise((resolve) => {
      let stdout = '';
      let child;
      try {
        child = spawn(pinnedCommand('git', env), [...HARDENED, ...args], { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] });
      } catch {
        resolve({ stdout: '', code: 127 });
        return;
      }
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (d: string) => (stdout += d));
      child.stderr.resume();
      child.on('error', () => resolve({ stdout: '', code: 127 }));
      child.on('close', (c) => resolve({ stdout, code: c ?? 1 }));
    });
}

const ok = async (git: RunGit, args: string[]): Promise<string> => {
  const r = await git(args);
  if (r.code !== 0) throw new Error(`git ${args[0] ?? ''} failed (exit ${r.code})`);
  return r.stdout;
};
const SHA = /^[0-9a-f]{40}$/;

/** What the facts block and the update decision need. */
export interface BaseFacts {
  /** Commits of the default branch tip the change does not have. */
  behind: number;
  /** Everything the default branch changed since the merge base is under factory-evidence/ (A5: no update for that). */
  evidenceOnly: boolean;
  /** The change's protected paths differ from the default branch's. */
  protectedDiffer: boolean;
  /** The merge result's tree (null when up to date). */
  tree: string | null;
  /** Files that conflict (empty: merges cleanly). */
  conflicts: string[];
  mergeBase: string;
}

/** Git 2.38 or later (merge-tree --write-tree), from `git version`; false when it cannot be read. */
export async function mergeTreeAvailable(git: RunGit): Promise<boolean> {
  const m = /git version (\d+)\.(\d+)/.exec((await git(['version'])).stdout);
  return m !== null && (Number(m[1]) > 2 || (Number(m[1]) === 2 && Number(m[2]) >= 38));
}

/** Measures `tip` against the default branch tip `base` (both commits the repository holds, with their history). */
export async function measure(git: RunGit, tip: string, base: string, protectedPaths: readonly string[]): Promise<BaseFacts> {
  if (!SHA.test(tip) || !SHA.test(base)) throw new Error('tip and base must be full commit ids');
  const behind = Number((await ok(git, ['rev-list', '--count', `${tip}..${base}`])).trim());
  if (!Number.isSafeInteger(behind) || behind < 0) throw new Error('could not count the commits behind');
  const mergeBase = (await ok(git, ['merge-base', tip, base])).trim();
  if (!SHA.test(mergeBase)) throw new Error('no merge base');
  const d = await git(['diff', '--quiet', mergeBase, base, '--', '.', ':(exclude)factory-evidence']);
  if (d.code > 1) throw new Error('could not compare the default branch');
  const p = await git(['diff', '--quiet', base, tip, '--', ...protectedPaths]);
  if (p.code > 1) throw new Error('could not compare the protected paths');
  const facts: BaseFacts = { behind, evidenceOnly: d.code === 0, protectedDiffer: p.code === 1, tree: null, conflicts: [], mergeBase };
  if (behind === 0) return facts;
  const m = await git(['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', tip, base]);
  if (m.code !== 0 && m.code !== 1) throw new Error(`git merge-tree failed (exit ${m.code}; Git 2.38 or later is needed)`);
  const fields = m.stdout.split('\0');
  const tree = fields[0]!.trim();
  if (!SHA.test(tree)) throw new Error('git merge-tree gave no tree');
  facts.tree = tree;
  if (m.code === 1) facts.conflicts = [...new Set(fields.slice(1).filter((f) => f !== ''))];
  if (m.code === 1 && facts.conflicts.length === 0) facts.conflicts = ['(unknown)'];
  return facts;
}

/** The facts block line: `Base: N commits behind <default>; merges cleanly` (or `; conflicts in K files`, or up to date). */
export function baseLine(f: BaseFacts | null, defaultBranch: string): string {
  if (f === null) return `Base: not measured against ${defaultBranch}`;
  if (f.behind === 0) return `Base: up to date with ${defaultBranch}`;
  const n = `${f.behind} commit${f.behind === 1 ? '' : 's'} behind ${defaultBranch}`;
  return f.conflicts.length === 0 ? `Base: ${n}; merges cleanly` : `Base: ${n}; conflicts in ${f.conflicts.length} file${f.conflicts.length === 1 ? '' : 's'}`;
}

/** Why the branch is updated now, or null. `command`: a person's /factory update; else automatic (A4, A5). */
export function updateReason(f: BaseFacts, stage: string, command: boolean, auto = true): 'command' | 'protected' | 'behind' | null {
  if (f.behind === 0) return null;
  if (command) return 'command';
  if (!auto) return null;
  if (f.protectedDiffer) return 'protected';
  if ((stage === 'draft-plan' || stage === 'build' || stage === 'verify') && !f.evidenceOnly) return 'behind';
  return null;
}

/** null when the merge result may be committed, else why not (S5). */
export async function mergeProblem(git: RunGit, f: BaseFacts, tip: string, base: string, protectedPaths: readonly string[]): Promise<string | null> {
  if (f.tree === null || f.conflicts.length > 0) return 'the merge is not clean';
  const p = await git(['diff', '--quiet', base, f.tree, '--', ...protectedPaths]);
  if (p.code !== 0) {
    const names = (await git(['diff', '--name-only', '-z', base, f.tree, '--', ...protectedPaths])).stdout.split('\0').filter(Boolean);
    return `its protected files differ from the default branch even after the merge: the branch changed ${fileList(names, 10)}`;
  }
  const moved = (await ok(git, ['diff', '--name-only', '-z', '--no-renames', tip, f.tree])).split('\0').filter(Boolean);
  const theirs = new Set((await ok(git, ['diff', '--name-only', '-z', '--no-renames', f.mergeBase, base])).split('\0').filter(Boolean));
  const extra = moved.filter((n) => !theirs.has(n));
  if (extra.length > 0) return `the merge would change files the default branch did not change (${fileList(extra, 10)})`;
  return null;
}

/** The update merge commit: parents tip and base, the factory's message; resolves to its id. */
export async function mergeCommit(git: RunGit, o: { tree: string; tip: string; base: string; changeId: string; defaultBranch: string; handled?: number; localRun?: boolean }): Promise<string> {
  const lines = [
    `factory: update factory/${o.changeId} from ${o.defaultBranch}`,
    '',
    `Merges ${o.defaultBranch} (${o.base}) into factory/${o.changeId}. The code is verified again before it can deploy.`,
    '',
    'Factory-Verified-Code: none',
    ...(o.handled === undefined ? [] : [`Factory-Command-Handled: update ${o.handled}`]),
    ...(o.localRun ? ['Factory-Local-Run: factory run'] : []),
  ];
  const r = await ok(git, ['commit-tree', o.tree, '-p', o.tip, '-p', o.base, '-m', lines.join('\n')]);
  const c = r.trim();
  if (!SHA.test(c)) throw new Error('commit-tree gave no commit');
  return c;
}

/** Up to `max` names, each one line of at most 200 characters, comma-separated, with a count of the rest. */
export function fileList(names: string[], max: number): string {
  const shown = names.slice(0, max).map((n) => sliceSafe(n.replace(/[\u0000-\u001f\u007f]/g, '?'), 200));
  return `${shown.join(', ')}${names.length > max ? ` and ${names.length - max} more` : ''}`;
}

const MAX_FILES = 50;

/** The conflict comment's file list: one name per line, fenced with a backtick run longer than any in them. */
function fenced(names: string[]): string {
  const shown = names.slice(0, MAX_FILES).map((n) => sliceSafe(n.replace(/[\u0000-\u001f\u007f]/g, '?'), 200));
  const longest = Math.max(0, ...shown.flatMap((n) => [...n.matchAll(/`+/g)].map((m) => m[0].length)));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}text\n${shown.join('\n')}${names.length > MAX_FILES ? `\n(and ${names.length - MAX_FILES} more)` : ''}\n${fence}`;
}

const handledMarker = (id: number): string => `<!-- factory:command-handled ${id} -->`;

/** One comment per tip and default branch tip (marker): the stage await-conflict-help (A6), no agent. */
export function conflictComment(o: { changeId: string; defaultBranch: string; tip: string; base: string; facts: BaseFacts; command?: { id: number; login?: string } }): string {
  const k = o.facts.conflicts.length;
  return [
    `<!-- factory:conflict-help ${o.tip} ${o.base} -->${o.command === undefined ? '' : `\n${handledMarker(o.command.id)}`}`,
    `Factory: factory/${o.changeId} is ${o.facts.behind} commit${o.facts.behind === 1 ? '' : 's'} behind ${o.defaultBranch}, and merging ${o.defaultBranch} into it conflicts in ${k} file${k === 1 ? '' : 's'}:`,
    fenced(o.facts.conflicts),
    `No agent was run (stage await-conflict-help). A person merges ${o.defaultBranch} into factory/${o.changeId}, resolves the conflicts and pushes (a merge, never a rebase: the approvals and records of the change are in its history); the next run goes on from there. Once ${o.defaultBranch} has changed again, \`/factory update\` tries the merge again.`,
  ].join('\n');
}

/** The comment that the factory merged the default branch in (posted after the push). */
export function updatedComment(o: { changeId: string; defaultBranch: string; commit: string; reason: 'command' | 'protected' | 'behind'; behind: number; verified: boolean }): string {
  const why = o.reason === 'command' ? 'for `/factory update`' : o.reason === 'protected' ? `because the protected files (the factory's own: workflows, factory.yaml, ...) changed on ${o.defaultBranch}` : `before the next stage`;
  return [
    `<!-- factory:updated ${o.commit} -->`,
    `Factory: merged ${o.defaultBranch} (${o.behind} commit${o.behind === 1 ? '' : 's'}) into factory/${o.changeId} ${why}: commit ${o.commit}. The merged code is tested and verified again before it can deploy.`,
    ...(o.verified ? ['The change was verified before: a review or deploy approval given for the earlier code no longer counts, so it is given again once the new code is verified. Spec and plan approvals stay.'] : []),
  ].join('\n');
}

/** True when the merge result changes a file under .github/workflows/ (the job token may not push that, c1). */
export async function touchesWorkflows(git: RunGit, tip: string, tree: string): Promise<boolean> {
  const r = await git(['diff', '--quiet', tip, tree, '--', '.github/workflows']);
  if (r.code > 1) throw new Error('could not compare the workflow files');
  return r.code === 1;
}

/**
 * c1: the merge would change workflow files, which GitHub refuses from the job token: no push is tried; a person updates
 * the branch (once per default branch tip).
 */
export function workflowsComment(o: { changeId: string; defaultBranch: string; base: string; pr: number | null; command?: { id: number } }): string {
  return [
    `<!-- factory:update-workflows ${o.base} -->${o.command === undefined ? '' : `\n${handledMarker(o.command.id)}`}`,
    `Factory stopped: factory/${o.changeId} needs ${o.defaultBranch} merged in, and the merge changes workflow files (.github/workflows), which GitHub does not let the factory's job token push. Nothing was run. A person with write access updates the branch once: \`gh pr update-branch ${o.pr ?? '<pull request>'}\` (a merge), or merges ${o.defaultBranch} into factory/${o.changeId} and pushes; the merged code is verified again.`,
  ].join('\n');
}

/** c3: automatic updates are off (branchUpdate.auto: false) and the protected paths differ (once per tip and base). */
export function autoOffComment(o: { changeId: string; defaultBranch: string; tip: string; base: string; pr: number | null }): string {
  return [
    `<!-- factory:update-off ${o.tip} ${o.base} -->`,
    `Factory stopped: the protected files on factory/${o.changeId} differ from ${o.defaultBranch}, which changed them after the branch was cut, and automatic updates are off (branchUpdate.auto: false). Nothing was run. Comment \`/factory update\` to merge ${o.defaultBranch} in (when the merge brings workflow files, run \`gh pr update-branch ${o.pr ?? '<pull request>'}\` instead, or merge it yourself).`,
  ].join('\n');
}

/** The comment when a clean merge is refused (once per tip and default branch tip). */
export function refusedComment(o: { changeId: string; defaultBranch: string; tip: string; base: string; why: string; command?: { id: number } }): string {
  return [
    `<!-- factory:update-refused ${o.tip} ${o.base} -->${o.command === undefined ? '' : `\n${handledMarker(o.command.id)}`}`,
    `Factory stopped: factory/${o.changeId} was not updated with ${o.defaultBranch}: ${o.why}. Nothing was run. The protected files (.factory, .claude, workflows, factory.yaml, CODEOWNERS, npm/git config, ...) of a change must equal ${o.defaultBranch}'s: revert the branch's own changes to them on factory/${o.changeId}, then comment \`/factory\`.`,
  ].join('\n');
}

/** The answer to a /factory update with nothing to merge. */
export function upToDateComment(o: { changeId: string; defaultBranch: string; id: number }): string {
  return `${handledMarker(o.id)}\nFactory: factory/${o.changeId} already has everything on ${o.defaultBranch}; nothing was merged (comment ${o.id}).`;
}

/** The answer to a /factory update that could not be computed (read error, Git too old). */
export function failedUpdateComment(o: { changeId: string; defaultBranch: string; id: number }): string {
  return `${handledMarker(o.id)}\nFactory: the \`/factory update\` (comment ${o.id}) could not merge ${o.defaultBranch} into factory/${o.changeId} (see the workflow logs). Comment it again to retry, or merge ${o.defaultBranch} yourself.`;
}
