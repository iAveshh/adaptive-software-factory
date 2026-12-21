import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { minimalEnv } from '../src/cli/run-tests.js';
import { CommandDeployAdapter } from '../src/deploy/command.js';
import { RESERVED_RESOURCE_NAMES } from '../src/env/names.js';
import { stackEnv } from '../src/stack/env.js';
import { removeTree } from '../src/stack/remove-tree.js';
import { freshFixture } from './helpers/fresh-fixture.js';

/** Root ignores file modes, so what depends on them is checked only as another user. */
const ROOT = process.getuid?.() === 0;

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'factory-stack-')); });
afterEach(() => {
  spawnSync('chmod', ['-R', 'u+rwx', dir]);
  rmSync(dir, { recursive: true, force: true });
});

describe('stackEnv', () => {
  it('is empty without FACTORY_STACK_HOME, whatever else is set', () => {
    expect(stackEnv({})).toEqual({});
    expect(stackEnv({ FACTORY_STACK_PATH: '/x/bin', JAVA_HOME: '/j' })).toEqual({});
  });
  it('is empty when FACTORY_STACK_HOME is not an absolute path', () => {
    expect(stackEnv({ FACTORY_STACK_HOME: 'runner', FACTORY_STACK_PATH: '/x/bin' })).toEqual({});
    expect(stackEnv({ FACTORY_STACK_HOME: '' })).toEqual({});
  });
  it('points the package folders at the real home', () => {
    expect(stackEnv({ FACTORY_STACK_HOME: '/home/runner', FACTORY_STACK_PATH: '/t/bin:/usr/bin', HOME: '/elsewhere' })).toEqual({
      PATH: '/t/bin:/usr/bin',
      PYTHONUSERBASE: '/home/runner/.local',
      GOMODCACHE: '/home/runner/go/pkg/mod',
      CARGO_HOME: '/home/runner/.cargo',
      RUSTUP_HOME: '/home/runner/.rustup',
      POETRY_VIRTUALENVS_PATH: '/home/runner/.cache/pypoetry/virtualenvs',
      WORKON_HOME: '/home/runner/.local/share/virtualenvs',
      UV_PYTHON_INSTALL_DIR: '/home/runner/.local/share/uv/python',
      BUNDLE_PATH: '/home/runner/.factory-bundle',
    });
  });
  it('copies JAVA_HOME, DOTNET_ROOT and GOTOOLCHAIN when set, sets no PATH without FACTORY_STACK_PATH, never LD_LIBRARY_PATH', () => {
    const e = stackEnv({ FACTORY_STACK_HOME: '/h', JAVA_HOME: '/j', DOTNET_ROOT: '/d', GOTOOLCHAIN: 'local', LD_LIBRARY_PATH: '/l' });
    expect(e).toMatchObject({ JAVA_HOME: '/j', DOTNET_ROOT: '/d', GOTOOLCHAIN: 'local' });
    expect(e['PATH']).toBeUndefined();
    expect(e['LD_LIBRARY_PATH']).toBeUndefined();
  });
  it('minimalEnv is unchanged without it and ends with it otherwise', () => {
    expect(minimalEnv('/tmp/h', { PATH: '/bin' })).toEqual({ PATH: '/bin', HOME: '/tmp/h', TMPDIR: '/tmp/h', CI: '1', LANG: 'C.UTF-8' });
    const e = minimalEnv('/tmp/h', { PATH: '/bin', FACTORY_STACK_HOME: '/home/runner', FACTORY_STACK_PATH: '/s/bin' });
    expect(e).toMatchObject({ PATH: '/s/bin', HOME: '/tmp/h', CARGO_HOME: '/home/runner/.cargo' });
    expect(e['FACTORY_STACK_HOME']).toBeUndefined();
  });
  it('the names are not available to local resources', () => {
    for (const n of ['stack', 'tool']) expect(RESERVED_RESOURCE_NAMES).toContain(n);
  });
});

describe('deploy environment', () => {
  const run = async (env: Record<string, string>): Promise<string> => {
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    try {
      const a = new CommandDeployAdapter({ adapter: 'command', command: 'echo "P=$PATH"', timeoutSeconds: 30, environment: 'staging' });
      return (await a.deploy({ environment: 'staging', cwd: dir })).output.trim();
    } finally {
      vi.unstubAllEnvs();
    }
  };
  it('has the stack PATH when the workflow published one, else its own', async () => {
    expect(await run({ FACTORY_STACK_PATH: '/s/bin:/usr/bin:/bin' })).toBe('P=/s/bin:/usr/bin:/bin');
    expect(await run({ FACTORY_STACK_PATH: '' })).toBe(`P=${process.env['PATH']}`);
  });
});

describe('removeTree', () => {
  const tree = (): { root: string; outside: string } => {
    const root = join(dir, 'home');
    const outside = join(dir, 'outside');
    mkdirSync(join(root, 'mod', 'deep'), { recursive: true });
    mkdirSync(join(outside, 'inner'), { recursive: true });
    writeFileSync(join(root, 'mod', 'deep', 'f'), 'x', { mode: 0o444 });
    symlinkSync(outside, join(root, 'link'));
    chmodSync(join(root, 'mod', 'deep'), 0o555);
    chmodSync(join(root, 'mod'), 0o555);
    chmodSync(outside, 0o555);
    return { root, outside };
  };
  it('removes a read-only tree and leaves the target of a symlink and its mode alone', () => {
    const { root, outside } = tree();
    removeTree(root);
    expect(existsSync(root)).toBe(false);
    expect(existsSync(join(outside, 'inner'))).toBe(true);
    if (!ROOT) expect(statSync(outside).mode & 0o777).toBe(0o555);
  });
  it('does nothing for a folder that is not there', () => {
    expect(() => removeTree(join(dir, 'none'))).not.toThrow();
  });
  it.skipIf(ROOT)('warns and does not throw when the tree cannot be removed', () => {
    const parent = join(dir, 'locked');
    mkdirSync(join(parent, 'home'), { recursive: true });
    chmodSync(parent, 0o555);
    let err = '';
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation((x) => { err += String(x); return true; });
    try {
      expect(() => removeTree(join(parent, 'home'))).not.toThrow();
    } finally {
      spy.mockRestore();
    }
    expect(err).toContain(`warning: could not remove ${join(parent, 'home')}`);
  });
});

describe('run-tests with a read-only folder left in $HOME', () => {
  it('keeps the test result and exits 0', () => {
    const cli = resolve('src/cli.ts');
    const run = (args: string[]) => spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), cli, ...args], { cwd: dir, encoding: 'utf8' });
    freshFixture(dir);
    const y = join(dir, 'factory.yaml');
    writeFileSync(y, readFileSync(y, 'utf8')
      .replace('testCommand: npm test', 'testCommand: mkdir -p "$HOME/ro/inner" && chmod 555 "$HOME/ro/inner" "$HOME/ro"')
      .replace('  buildCommand: npm run build\n', ''));
    expect(run(['evidence', 'init', '--change', 't1', '--tier', 'low']).status).toBe(0);
    const r = run(['run-tests', '--change', 't1']);
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'factory-evidence/t1/test-result.json'), 'utf8'))).toMatchObject({ exitCode: 0 });
  });
});
