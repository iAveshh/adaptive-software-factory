import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshRegistry } from './helpers/fresh-fixture.js';

const ROOT = resolve('.');
/** Left out of the copy: `dist` so that the pack has to build its own bundle. */
const NOT_COPIED = ['.git', 'node_modules', 'dist'];
let tmp: string;
let paths: string[];
let tarball: string;

function run(cmd: string, args: string[], cwd: string): string {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env['NODE_PATH'];
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} exited ${r.status}: ${r.stderr}${r.stdout}`);
  return r.stdout;
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'factory-package-'));
  const copy = join(tmp, 'copy');
  cpSync(ROOT, copy, { recursive: true, filter: (src) => !NOT_COPIED.includes(relative(ROOT, src)) });
  // Linked, not copied; npm never packs it.
  symlinkSync(join(ROOT, 'node_modules'), join(copy, 'node_modules'), 'dir');
  // The install refuses a registry older than 180 days: date the copy's today, so the test never rots.
  freshRegistry(copy);
  const out = run('npm', ['pack', '--json', '--pack-destination', tmp], copy);
  // The prepack script prints above the JSON.
  const [packed] = JSON.parse(out.slice(out.search(/^\[/m))) as { filename: string; files: { path: string }[] }[];
  paths = packed!.files.map((f) => f.path);
  tarball = join(tmp, packed!.filename);
}, 180_000);
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('npm pack', () => {
  it('holds only what an install needs', () => {
    const allowed = ['package.json', 'README.md', 'third-party.json', 'dist/factory.mjs', 'dist/factory-member.mjs', 'dist/factory-assistant.mjs'];
    expect(paths.filter((p) => !allowed.includes(p) && !p.startsWith('core/'))).toEqual([]);
    expect(paths).toEqual(expect.arrayContaining([...allowed, 'core/AGENTS.md']));
    expect(paths.filter((p) => ['test/', 'docs/', 'src/', 'acceptance/', '.env', 'node_modules'].some((part) => p.includes(part)))).toEqual([]);
  });

  it('has no dependencies, so an install of the file fetches nothing', () => {
    const pkg = JSON.parse(run('tar', ['-xzOf', tarball, 'package/package.json'], tmp)) as Record<string, unknown>;
    for (const k of ['dependencies', 'optionalDependencies', 'peerDependencies', 'bundleDependencies']) expect(pkg[k], k).toBeUndefined();
  });

  it('installs from the unpacked file, outside the repository and with no node_modules', () => {
    const unpacked = join(tmp, 'unpacked');
    mkdirSync(unpacked);
    run('tar', ['-xzf', tarball, '-C', unpacked], tmp);
    const moved = join(tmp, 'moved');
    renameSync(join(unpacked, 'package'), moved);
    expect(existsSync(join(moved, 'node_modules'))).toBe(false);
    const target = join(tmp, 'client');
    mkdirSync(target);
    run('git', ['init', '-q'], target);
    // `factory` is the member's program.
    const factory = join(moved, 'dist', 'factory-member.mjs');
    const args = [factory, 'install', '--target', target, '--harness', 'claude-code', '--client', 'acme', '--owner', '@acme/leads'];

    const first = run(process.execPath, args, tmp);
    expect(existsSync(join(target, '.github', 'workflows', 'factory.yml'))).toBe(true);
    const written = first.split('\n').filter((l) => l.startsWith('written ')).map((l) => l.slice('written '.length));
    expect(written).toContain('.github/workflows/factory.yml');
    expect(readFileSync(join(target, '.factory', 'factory.mjs')).equals(readFileSync(join(moved, 'dist', 'factory.mjs')))).toBe(true);

    // The assistant's tool server starts from the same folder, and lists its tools.
    const messages = [
      { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
      { method: 'notifications/initialized' },
      { id: 2, method: 'tools/list' },
    ];
    const server = spawnSync(process.execPath, [join(moved, 'dist', 'factory-assistant.mjs'), '--repo', 'o/r', '--program', factory], {
      cwd: target, encoding: 'utf8', timeout: 30_000,
      input: messages.map((m) => `${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`).join(''),
      env: { ...process.env, GH_TOKEN: 'not-a-real-token' },
    });
    expect(server.stdout, server.stderr).toContain('"open_pull_request"');

    // A re-install needs only the target: the answers are remembered and the pins ship in the package.
    const second = run(process.execPath, [factory, 'install', '--target', target], tmp).split('\n').filter((l) => /^(written|unchanged|skipped) /.test(l));
    expect(second.sort()).toEqual(written.map((p) => `unchanged ${p}`).sort());
  }, 120_000);
});
