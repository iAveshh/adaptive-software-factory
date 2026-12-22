import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeRunFolder } from '../src/local/remove-run-folder.js';

let dir: string;
let run: string;
let outside: string;
let calls: string[][];
let warnings: string[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rm-run-'));
  run = join(dir, 'factory-run-issue-1-abc');
  outside = join(dir, 'outside');
  mkdirSync(join(run, 'node_modules', '.pnpm'), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(run, 'node_modules', '.pnpm', 'f'), 'x');
  writeFileSync(join(outside, 'keep'), 'mine');
  calls = [];
  warnings = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A git that leaves the folder behind, as on Windows with long paths. */
const git = async (args: string[]): Promise<string> => {
  calls.push(args);
  if (args.includes('remove')) throw new Error('Filename too long');
  return '';
};
const remove = (o: Partial<Parameters<typeof removeRunFolder>[0]> = {}) => removeRunFolder({ git, path: run, tmp: dir, platform: 'linux', warn: (l) => warnings.push(l), ...o });

describe('removeRunFolder', () => {
  it('git alone when it removes the folder', async () => {
    await remove({ git: async (args) => { calls.push(args); rmSync(run, { recursive: true }); return ''; } });
    expect(calls).toEqual([['worktree', 'remove', '--force', run]]);
    expect(warnings).toEqual([]);
  });

  it('removes what git left, then has git drop that one record', async () => {
    await remove({ git: async (args) => { calls.push(args); if (existsSync(run)) throw new Error('Filename too long'); return ''; } });
    expect(existsSync(run)).toBe(false);
    expect(calls).toEqual([['worktree', 'remove', '--force', run], ['worktree', 'remove', '--force', run]]);
    expect(warnings).toEqual([]);
  });

  it('on win32, removes the folder itself and only then has git drop the record: git never removes files', async () => {
    const there: boolean[] = [];
    await remove({ platform: 'win32', git: async (args) => { calls.push(args); there.push(existsSync(run)); return ''; } });
    expect(calls).toEqual([['worktree', 'remove', '--force', run]]);
    expect(there).toEqual([false]);
    expect(warnings).toEqual([]);
  });

  it('retries with the folder name when git does not know the path', async () => {
    await remove({ platform: 'win32' });
    expect(calls).toEqual([['worktree', 'remove', '--force', run], ['worktree', 'remove', '--force', 'factory-run-issue-1-abc']]);
    expect(warnings).toEqual([]);
  });

  it('on win32, never follows a link out of the folder', async () => {
    symlinkSync(outside, join(run, 'node_modules', 'link'), 'junction');
    await remove({ platform: 'win32' });
    expect(existsSync(run)).toBe(false);
    expect(readFileSync(join(outside, 'keep'), 'utf8')).toBe('mine');
  });

  it('on win32, warns when it cannot remove the folder, and calls no git command', async () => {
    await remove({ platform: 'win32', rm: async () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); } });
    expect(calls).toEqual([]);
    expect(warnings).toEqual([expect.stringContaining('EBUSY')]);
  });

  it('on win32, takes an lstat error other than ENOENT for a folder that may still be there: it warns and calls no git command', async () => {
    const file = join(dir, 'file');
    writeFileSync(file, 'x');
    // lstat of a path below a file fails with ENOTDIR.
    await remove({ platform: 'win32', tmp: file, path: join(file, 'factory-run-x'), rm: async () => {} });
    expect(calls).toEqual([]);
    expect(warnings).toEqual([expect.stringContaining('could not remove')]);
  });

  it.each(['dir', 'junction'] as const)('never follows a %s link out of the folder', async (type) => {
    symlinkSync(outside, join(run, 'node_modules', 'link'), type);
    await remove();
    expect(existsSync(run)).toBe(false);
    expect(readFileSync(join(outside, 'keep'), 'utf8')).toBe('mine');
  });

  it('removes a run folder that became a link without touching its target', async () => {
    rmSync(run, { recursive: true });
    symlinkSync(outside, run);
    await remove();
    expect(existsSync(run)).toBe(false);
    expect(readFileSync(join(outside, 'keep'), 'utf8')).toBe('mine');
  });

  it.each([
    ['another name', () => outside],
    ['another parent', () => join(run, 'node_modules', 'factory-run-x')],
  ])('refuses a path with %s', async (_what, path) => {
    mkdirSync(path(), { recursive: true });
    await remove({ path: path() });
    expect(existsSync(path())).toBe(true);
    expect(calls).toEqual([]);
    expect(warnings).toHaveLength(1);
  });

  it('warns once with the path when it cannot remove it, and does not throw', async () => {
    await remove({ rm: async () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); } });
    expect(warnings).toEqual([`warning: could not remove the run folder ${run} (EBUSY). It is a throwaway copy of the branch: it is safe to delete.`]);
    expect(calls).toEqual([['worktree', 'remove', '--force', run]]); // only the first try, none after the rm
  });
});

describe('removeRunFolder with real git', () => {
  it.each(['win32', 'linux'] as const)('on %s, drops only its own record: another worktree with a missing folder keeps its record', async (platform) => {
    const repo = join(dir, 'repo');
    mkdirSync(repo);
    const sh = (...args: string[]): string => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
    sh('init', '--quiet');
    sh('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '--allow-empty', '--no-verify', '-m', 't');
    const ours = join(dir, 'factory-run-real');
    const theirs = join(dir, 'their-worktree');
    sh('worktree', 'add', '--quiet', '--detach', ours);
    sh('worktree', 'add', '--quiet', '--detach', theirs);
    renameSync(theirs, `${theirs}-unplugged`);
    rmSync(ours, { recursive: true });
    await remove({ platform, path: ours, git: async (args) => sh(...args) });
    const list = sh('worktree', 'list', '--porcelain');
    expect(list).not.toContain('factory-run-real');
    expect(list).toContain('their-worktree');
    expect(warnings).toEqual([]);
  });
});
