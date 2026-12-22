import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
  it('git alone when it removes the folder: no prune', async () => {
    await remove({ git: async (args) => { calls.push(args); rmSync(run, { recursive: true }); return ''; } });
    expect(calls).toEqual([['worktree', 'remove', '--force', run]]);
    expect(warnings).toEqual([]);
  });

  it('removes what git left, then prunes', async () => {
    await remove();
    expect(existsSync(run)).toBe(false);
    expect(calls).toEqual([['worktree', 'remove', '--force', run], ['worktree', 'prune']]);
    expect(warnings).toEqual([]);
  });

  it('on win32, removes the folder itself and only then has git prune: git never removes it', async () => {
    const there: boolean[] = [];
    await remove({ platform: 'win32', git: async (args) => { calls.push(args); there.push(existsSync(run)); return ''; } });
    expect(calls).toEqual([['worktree', 'prune']]);
    expect(there).toEqual([false]);
    expect(warnings).toEqual([]);
  });

  it('on win32, never follows a link out of the folder', async () => {
    symlinkSync(outside, join(run, 'node_modules', 'link'), 'junction');
    await remove({ platform: 'win32' });
    expect(existsSync(run)).toBe(false);
    expect(readFileSync(join(outside, 'keep'), 'utf8')).toBe('mine');
  });

  it('on win32, warns when it cannot remove the folder, and git still does not remove it', async () => {
    await remove({ platform: 'win32', rm: async () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); } });
    expect(calls).toEqual([['worktree', 'prune']]);
    expect(warnings).toEqual([expect.stringContaining('EBUSY')]);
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
  });
});
