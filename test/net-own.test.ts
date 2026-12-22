import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ownTree } from '../src/net/own.js';

// `factory net own --tree` (plan 2026-12-22-app-under-review-sandbox, Task 2): a file the hand-over back skipped because
// it had more than one hard link would stay writable to the account of the app under review.

let dir: string;
let tree: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'net-own-'));
  tree = join(dir, 'tree');
  mkdirSync(join(tree, 'src'), { recursive: true });
  chmodSync(tree, 0o755);
  chmodSync(join(tree, 'src'), 0o755);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const file = (p: string, text: string, mode = 0o644): string => {
  writeFileSync(p, text);
  chmodSync(p, mode);
  return p;
};
const ino = (p: string): number => lstatSync(p).ino;
const modeOf = (p: string): number => lstatSync(p).mode & 0o7777;

describe('ownTree', () => {
  it('gives a group- or other-writable hard link a new inode; a write to the other name no longer reaches the tree (H5)', () => {
    const outside = file(join(dir, 'outside'), '{}', 0o666);
    linkSync(outside, join(tree, 'src/settings.json'));
    const r = ownTree(tree);
    expect(r).toEqual({ replaced: 1, bad: [] });
    expect(ino(join(tree, 'src/settings.json'))).not.toBe(ino(outside));
    expect(modeOf(join(tree, 'src/settings.json'))).toBe(0o644);
    appendFileSync(outside, 'evil');
    expect(readFileSync(join(tree, 'src/settings.json'), 'utf8')).toBe('{}');
    expect(readdirSync(join(tree, 'src'))).toEqual(['settings.json']);
  });

  it('leaves an own 0644 hard link alone and keeps the executable bit of a replaced one; setuid goes', () => {
    file(join(dir, 'a'), 'a');
    linkSync(join(dir, 'a'), join(tree, 'a'));
    file(join(dir, 'x'), '#!/bin/sh\n', 0o4777);
    linkSync(join(dir, 'x'), join(tree, 'x'));
    const before = ino(join(tree, 'a'));
    expect(ownTree(tree)).toEqual({ replaced: 1, bad: [] });
    expect(ino(join(tree, 'a'))).toBe(before);
    expect(modeOf(join(tree, 'x'))).toBe(0o755);
    expect(readFileSync(join(tree, 'x'), 'utf8')).toBe('#!/bin/sh\n');
  });

  it('two names of one file that are both in the tree are both replaced', () => {
    file(join(tree, 'one'), '1', 0o666);
    linkSync(join(tree, 'one'), join(tree, 'src/two'));
    expect(ownTree(tree)).toEqual({ replaced: 2, bad: [] });
    expect(modeOf(join(tree, 'one'))).toBe(0o644);
    expect(modeOf(join(tree, 'src/two'))).toBe(0o644);
  });

  it('follows no link: a link to a writable file or folder outside is neither touched nor entered', () => {
    const outside = file(join(dir, 'outside'), 'o', 0o666);
    linkSync(outside, join(dir, 'outside-2'));
    mkdirSync(join(dir, 'open'));
    chmodSync(join(dir, 'open'), 0o777);
    symlinkSync(outside, join(tree, 'link'));
    symlinkSync(join(dir, 'open'), join(tree, 'dirlink'));
    const before = ino(outside);
    expect(ownTree(tree)).toEqual({ replaced: 0, bad: [] });
    expect(ino(outside)).toBe(before);
    expect(modeOf(outside)).toBe(0o666);
  });

  it('a writable folder, a writable single-link file and an unreadable file are reported, not repaired', () => {
    mkdirSync(join(tree, 'open'));
    chmodSync(join(tree, 'open'), 0o777);
    file(join(tree, 'w'), 'w', 0o664);
    file(join(tree, 'secret'), 's', 0o000);
    const r = ownTree(tree);
    expect(r.bad.sort()).toEqual(['open', 'secret', 'w']);
    expect(modeOf(join(tree, 'open'))).toBe(0o777);
    expect(modeOf(join(tree, 'w'))).toBe(0o664);
  });

  it('what is not ours is reported; a hard-linked file that is not ours is copied first', () => {
    file(join(dir, 'a'), 'a');
    linkSync(join(dir, 'a'), join(tree, 'src/a'));
    const r = ownTree(tree, process.getuid!() + 1);
    expect(r.replaced).toBe(1);
    expect(ino(join(tree, 'src/a'))).not.toBe(ino(join(dir, 'a')));
    expect(r.bad.sort()).toEqual(['.', 'src', 'src/a']);
  });
});

describe('factory net own (CLI)', () => {
  const CLI = join(process.cwd(), 'src/cli.ts');
  const cli = (args: string[]) => {
    const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), CLI, 'net', 'own', ...args], { cwd: dir, encoding: 'utf8' });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };

  it('exit 0 on a clean tree; exit 1 with at most 20 names, printed harmlessly, when something is left; a relative tree is a usage error', () => {
    file(join(tree, 'ok'), 'x');
    expect(cli(['--tree', tree]).code).toBe(0);
    for (let i = 0; i < 25; i++) file(join(tree, `w${String(i).padStart(2, '0')}`), 'x', 0o666);
    file(join(tree, 'a\n::error::x'), 'x', 0o666);
    const r = cli(['--tree', tree]);
    expect(r.code).toBe(1);
    expect((r.err.match(/\bw\d\d\b/g) ?? []).length).toBeLessThanOrEqual(20);
    expect(r.err).not.toContain('::error');
    expect(r.err).toContain('26');
    expect(cli(['--tree', 'tree']).code).toBe(2);
    expect(cli([]).code).toBe(2);
  }, 60_000);
});
