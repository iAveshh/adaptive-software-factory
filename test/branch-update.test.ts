import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  autoOffComment, bareGit, baseLine, conflictComment, touchesWorkflows, workflowsComment, measure, mergeCommit, mergeProblem, mergeTreeAvailable, refusedComment, updatedComment, updateReason, upToDateComment,
} from '../src/git/branch-update.js';
import { PROTECTED_PATHS } from '../src/install/install.js';

let dir: string;
let bare: string;
const env = (): NodeJS.ProcessEnv => ({ ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' });
const run = (args: string[]): string => execFileSync('git', args, { cwd: dir, env: env(), encoding: 'utf8' }).trim();
function commit(msg: string, files: Record<string, string | null>): string {
  for (const [p, t] of Object.entries(files)) {
    if (t === null) run(['rm', '-q', p]);
    else {
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      writeFileSync(join(dir, p), t);
    }
  }
  run(['add', '-A']);
  run(['commit', '-q', '--allow-empty', '-m', msg]);
  return run(['rev-parse', 'HEAD']);
}
/** The workflow's fresh repository: a bare clone of the work repository. */
const fresh = (): void => {
  rmSync(bare, { recursive: true, force: true });
  execFileSync('git', ['clone', '-q', '--bare', dir, bare], { env: env() });
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bu-'));
  bare = `${dir}-fresh.git`;
  run(['init', '-q', '-b', 'main']);
  commit('base', { 'src/a.ts': 'a\n', 'src/b.ts': 'b\n', 'factory.yaml': 'x: 1\n' });
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(bare, { recursive: true, force: true });
});

describe('item 8: measure and merge', () => {
  it('up to date; behind and clean; the merge commit has both parents, factory-bot and Factory-Verified-Code: none', async () => {
    run(['switch', '-q', '-c', 'factory/issue-1']);
    const tip = commit('change', { 'src/a.ts': 'A\n', 'factory-evidence/issue-1/spec.md': 's' });
    fresh();
    const git = bareGit(bare, { name: 'factory-bot', email: 'factory-bot@users.noreply.github.com' });
    expect(await mergeTreeAvailable(git)).toBe(true);
    const main0 = run(['rev-parse', 'main']);
    const f0 = await measure(git, tip, main0, PROTECTED_PATHS);
    expect(f0).toMatchObject({ behind: 0, conflicts: [], tree: null, protectedDiffer: false });
    expect(baseLine(f0, 'main')).toBe('Base: up to date with main');
    expect(updateReason(f0, 'build', true)).toBeNull();
    run(['switch', '-q', 'main']);
    commit('other work', { 'src/b.ts': 'B\n' });
    const main = commit('more', { 'src/c.ts': 'c\n' });
    fresh();
    const f = await measure(git, tip, main, PROTECTED_PATHS);
    expect(f).toMatchObject({ behind: 2, conflicts: [], evidenceOnly: false, protectedDiffer: false });
    expect(baseLine(f, 'main')).toBe('Base: 2 commits behind main; merges cleanly');
    // Automatic only before the plan, build or verify; a command at any stage.
    expect(updateReason(f, 'build', false)).toBe('behind');
    expect(updateReason(f, 'await-review', false)).toBeNull();
    expect(updateReason(f, 'done', true)).toBe('command');
    expect(await mergeProblem(git, f, tip, main, PROTECTED_PATHS)).toBeNull();
    const c = await mergeCommit(git, { tree: f.tree!, tip, base: main, changeId: 'issue-1', defaultBranch: 'main', handled: 77 });
    const show = (fmt: string): string => execFileSync('git', ['--git-dir', bare, 'log', '-1', `--format=${fmt}`, c], { encoding: 'utf8' }).trim();
    expect(show('%P')).toBe(`${tip} ${main}`);
    expect(show('%an %cn')).toBe('factory-bot factory-bot');
    expect(show('%B')).toBe(`factory: update factory/issue-1 from main\n\nMerges main (${main}) into factory/issue-1. The code is verified again before it can deploy.\n\nFactory-Verified-Code: none\nFactory-Command-Handled: update 77`);
    const files = execFileSync('git', ['--git-dir', bare, 'show', `${c}:src/c.ts`], { encoding: 'utf8' });
    expect(files).toBe('c\n');
  });

  it('conflicts: the files, the line and the comment (fenced, once per tips); no tree is committed', async () => {
    run(['switch', '-q', '-c', 'factory/issue-1']);
    const tip = commit('change', { 'src/a.ts': 'mine\n', 'src/`x`.ts': 'n\n' });
    run(['switch', '-q', 'main']);
    const main = commit('theirs', { 'src/a.ts': 'theirs\n', 'src/`x`.ts': 'm\n' });
    fresh();
    const git = bareGit(bare);
    const f = await measure(git, tip, main, PROTECTED_PATHS);
    expect(f.conflicts.sort()).toEqual(['src/`x`.ts', 'src/a.ts']);
    expect(baseLine(f, 'main')).toBe('Base: 1 commit behind main; conflicts in 2 files');
    expect(await mergeProblem(git, f, tip, main, PROTECTED_PATHS)).toBe('the merge is not clean');
    const c = conflictComment({ changeId: 'issue-1', defaultBranch: 'main', tip, base: main, facts: f, command: { id: 5 } });
    expect(c.startsWith(`<!-- factory:conflict-help ${tip} ${main} -->\n<!-- factory:command-handled 5 -->\n`)).toBe(true);
    expect(c).toContain('conflicts in 2 files:\n```text\n');
    expect(c).toContain('stage await-conflict-help');
    expect(c).toContain('`/factory update`');
  });

  it('protected paths: a default branch that changed them is merged in; a branch that changed them itself is refused', async () => {
    run(['switch', '-q', '-c', 'factory/issue-1']);
    const tip = commit('change', { 'src/a.ts': 'A\n' });
    run(['switch', '-q', 'main']);
    const main = commit('factory re-install', { 'factory.yaml': 'x: 2\n', '.github/workflows/factory.yml': 'on: push\n' });
    fresh();
    const git = bareGit(bare, { name: 'factory-bot', email: 'f@x' });
    const f = await measure(git, tip, main, PROTECTED_PATHS);
    expect(f.protectedDiffer).toBe(true);
    expect(updateReason(f, 'await-review', false)).toBe('protected');
    expect(await mergeProblem(git, f, tip, main, PROTECTED_PATHS)).toBeNull();
    // The branch's own change to a protected file stays after the merge: refused.
    run(['switch', '-q', 'factory/issue-1']);
    const own = commit('own config', { '.npmrc': 'registry=evil\n' });
    fresh();
    const g = await measure(git, own, main, PROTECTED_PATHS);
    const why = await mergeProblem(git, g, own, main, PROTECTED_PATHS);
    expect(why).toContain('the branch changed .npmrc');
    expect(refusedComment({ changeId: 'issue-1', defaultBranch: 'main', tip: own, base: main, why: why! })).toContain('Factory stopped: factory/issue-1 was not updated with main: its protected files differ');
  });

  it('c1 and c3: a merge that changes workflow files is detected; automatic updates off leave only a command', async () => {
    run(['switch', '-q', '-c', 'factory/issue-1']);
    const tip = commit('change', { 'src/a.ts': 'A\n' });
    run(['switch', '-q', 'main']);
    const main = commit('ci', { '.github/workflows/ci.yml': 'on: push\n' });
    fresh();
    const git = bareGit(bare);
    const f = await measure(git, tip, main, PROTECTED_PATHS);
    expect(await touchesWorkflows(git, tip, f.tree!)).toBe(true);
    expect(updateReason(f, 'build', false, false)).toBeNull();
    expect(updateReason(f, 'build', true, false)).toBe('command');
    expect(workflowsComment({ changeId: 'issue-1', defaultBranch: 'main', base: main, pr: 42 })).toContain('`gh pr update-branch 42`');
    expect(autoOffComment({ changeId: 'issue-1', defaultBranch: 'main', tip, base: main, pr: 42 })).toContain('automatic updates are off (branchUpdate.auto: false)');
    run(['switch', '-q', 'factory/issue-1']);
    const plain = commit('more', { 'src/b.ts': 'B\n' });
    run(['switch', '-q', 'main']);
    const m2 = commit('lib', { 'src/lib.ts': 'l\n' });
    run(['switch', '-q', 'factory/issue-1']);
    run(['merge', '-q', '--no-edit', 'main']);
    const merged = run(['rev-parse', 'HEAD']);
    fresh();
    expect(await touchesWorkflows(git, merged, (await measure(git, merged, m2, PROTECTED_PATHS)).tree ?? merged)).toBe(false);
    expect(plain).not.toBe(merged);
  });

  it('evidence-only moves of the default branch update nothing automatically (A5)', async () => {
    run(['switch', '-q', '-c', 'factory/issue-1']);
    const tip = commit('change', { 'src/a.ts': 'A\n' });
    run(['switch', '-q', 'main']);
    const main = commit('another change delivered its evidence', { 'factory-evidence/issue-9/spec.md': 's' });
    fresh();
    const f = await measure(bareGit(bare), tip, main, PROTECTED_PATHS);
    expect(f).toMatchObject({ behind: 1, evidenceOnly: true });
    expect(updateReason(f, 'build', false)).toBeNull();
    expect(updateReason(f, 'build', true)).toBe('command');
  });

  it('comments: up to date and merged (approvals of verified code given again)', () => {
    expect(upToDateComment({ changeId: 'issue-1', defaultBranch: 'main', id: 9 })).toBe('<!-- factory:command-handled 9 -->\nFactory: factory/issue-1 already has everything on main; nothing was merged (comment 9).');
    const u = updatedComment({ changeId: 'issue-1', defaultBranch: 'main', commit: 'c'.repeat(40), reason: 'protected', behind: 1, verified: true });
    expect(u).toContain(`<!-- factory:updated ${'c'.repeat(40)} -->`);
    expect(u).toContain('a review or deploy approval given for the earlier code no longer counts');
    expect(u).toContain('Spec and plan approvals stay.');
  });

  it('the caller\'s GIT_* variables never reach the fresh repository\'s git (tcli pins GIT_DIR to the workspace)', async () => {
    const tip = run(['rev-parse', 'HEAD']);
    fresh();
    const saved = { ...process.env };
    process.env['GIT_DIR'] = '/nonexistent';
    process.env['GIT_COMMON_DIR'] = '/nonexistent';
    process.env['GIT_WORK_TREE'] = '/nonexistent';
    try {
      expect((await measure(bareGit(bare), tip, tip, PROTECTED_PATHS)).behind).toBe(0);
    } finally {
      for (const k of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE']) if (saved[k] === undefined) delete process.env[k];
    }
  });
});
