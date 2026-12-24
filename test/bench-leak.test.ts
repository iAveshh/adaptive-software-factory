// The set must never reach a client install: the installer's files and the bundled CLI hold nothing of the bench.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { installZforge } from '../src/install/install.js';
import { freshRegistry } from './helpers/fresh-fixture.js';

const FORBIDDEN_PATHS = ['test/bench/', 'acceptance/scratch/'];
const FORBIDDEN_TEXT = ['zforge-bench', 'factory-bench', 'hidden/', 'reference/', 'test/bench/', 'acceptance/scratch/', 'bench-grade'];

let tmp: string;
let cli: string;
beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'bench-leak-'));
  cli = join(tmp, 'zforge.mjs');
  const r = spawnSync(process.execPath, ['scripts/bundle.mjs', cli], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`bundle failed: ${r.stderr}`);
}, 120_000);
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function files(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const n of readdirSync(d)) {
      if (n === '.git') continue;
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(p);
    }
  };
  walk(dir);
  return out;
}

describe('the bench does not reach a client install', () => {
  it('the installer\'s files and the bundled CLI name nothing of the bench', () => {
    const target = mkdtempSync(join(tmp, 'client-'));
    spawnSync('git', ['init', '-q', target]);
    installZforge({ target, harness: 'claude-code', client: 'acme', cliPath: cli, registryPath: freshRegistry(tmp), owner: '@acme/security' });
    const all = [...files(target), cli];
    expect(all.length).toBeGreaterThan(10);
    for (const f of all) {
      const rel = f === cli ? 'dist/zforge.mjs' : relative(target, f);
      for (const bad of FORBIDDEN_PATHS) expect(rel, `path ${rel}`).not.toContain(bad);
      const text = readFileSync(f, 'utf8');
      for (const bad of FORBIDDEN_TEXT) expect(text.includes(bad), `${rel} holds "${bad}"`).toBe(false);
    }
  });
  it('the built dist/zforge.mjs holds none of those strings either (it is built here when it is missing)', () => {
    const built = resolve('dist/zforge.mjs');
    if (!existsSync(built)) {
      const r = spawnSync(process.execPath, ['scripts/bundle.mjs'], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`bundle failed: ${r.stderr}`);
    }
    // A missing file is a failure, never a pass: nothing was checked then.
    expect(existsSync(built), 'dist/zforge.mjs is missing and could not be built').toBe(true);
    const text = readFileSync(built, 'utf8');
    expect(text.length).toBeGreaterThan(1000);
    for (const bad of FORBIDDEN_TEXT) expect(text.includes(bad), `dist/zforge.mjs holds "${bad}"`).toBe(false);
  });
});
