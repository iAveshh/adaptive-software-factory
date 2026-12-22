import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findOnPath, toolPath } from '../src/cli/runner.js';

const WIN = 'win32' as const;

describe('findOnPath', () => {
  const found = (files: string[]) => (file: string) => files.includes(file);

  it('on Windows finds name.exe in an absolute PATH entry, never in the working folder', () => {
    const files = ['git.exe', 'bin\\git.exe', '.\\git.exe', '\\tools\\git.exe', 'C:tools\\git.exe', 'C:\\Git\\cmd\\git.exe', '\\\\server\\share\\gh.exe'];
    const env = { Path: ';.;bin;\\tools;C:tools;C:\\nothing;C:\\Git\\cmd;\\\\server\\share' };
    expect(findOnPath('git', env, WIN, found(files))).toBe('C:\\Git\\cmd\\git.exe');
    expect(findOnPath('gh', env, WIN, found(files))).toBe('\\\\server\\share\\gh.exe');
    expect(findOnPath('git', { PATH: '.;;bin' }, WIN, found(files))).toBeUndefined();
  });

  it('on Windows takes .exe or .com, the ones that start without a shell, and reads a quoted entry', () => {
    const env = { PATH: '"C:\\Program Files\\x"' };
    expect(findOnPath('gh', env, WIN, found(['C:\\Program Files\\x\\gh.com']))).toBe('C:\\Program Files\\x\\gh.com');
    expect(findOnPath('gh', env, WIN, found(['C:\\Program Files\\x\\gh.cmd', 'C:\\Program Files\\x\\gh']))).toBeUndefined();
  });

  it('elsewhere skips empty and relative entries too', () => {
    const files = ['git', 'bin/git', '/usr/bin/git'];
    expect(findOnPath('git', { PATH: ':.:bin:/usr/bin' }, 'linux', found(files))).toBe('/usr/bin/git');
    expect(findOnPath('git', {}, 'linux', found(files))).toBe('/usr/bin/git');
  });
});

describe('toolPath', () => {
  it('keeps the pinned program, resolves git and gh, and leaves other commands', () => {
    expect(toolPath('git', { FACTORY_GIT: '/pinned/git' })).toBe('/pinned/git');
    expect(posix.isAbsolute(toolPath('git', process.env))).toBe(true);
    expect(toolPath('node', {})).toBe('node');
  });

  it('gives a path that is not there, never the bare name, when the program is not on PATH', () => {
    for (const platform of ['linux', WIN] as const) {
      const p = toolPath('gh', { PATH: '.' }, platform);
      expect((platform === WIN ? win32 : posix).isAbsolute(p), p).toBe(true);
      expect(existsSync(p), p).toBe(false);
    }
  });
});

describe('a git in the working folder', () => {
  let root: string;
  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'find-program-')));
    mkdirSync(join(root, 'bin'));
    writeFileSync(join(root, 'git'), `#!/bin/sh\necho ran >> '${join(root, 'marker')}'\n`);
    chmodSync(join(root, 'git'), 0o755);
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('does not run, even when PATH names the folder relatively', () => {
    // A process of its own, with that folder as its working folder.
    const script = `import { spawnRunner } from ${JSON.stringify(join(process.cwd(), 'src/cli/runner.ts'))};\nprocess.stdout.write((await spawnRunner('git', ['--version'])).stdout);`;
    writeFileSync(join(root, 'bin', 'probe.mts'), script);
    const r = spawnSync(process.execPath, ['--experimental-strip-types', join(root, 'bin', 'probe.mts')], { cwd: root, env: { ...process.env, PATH: `.::${process.env['PATH']}` }, encoding: 'utf8' });
    expect(r.stdout, r.stderr).toMatch(/^git version/);
    expect(existsSync(join(root, 'marker'))).toBe(false);
  });
});
