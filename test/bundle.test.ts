import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildAssistant, buildCli, buildMember } from '../scripts/bundle.mjs';
import { freshFixture } from './helpers/fresh-fixture.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const FIXTURE = resolve('test/fixtures/factory.valid.yaml');
let tmp: string;
let out: string;
let elsewhere: string;

function node(args: string[], cwd: string, env: Record<string, string | undefined> = {}) {
  const e: Record<string, string | undefined> = { ...process.env, ...env };
  for (const k of Object.keys(e)) if (e[k] === undefined) delete e[k];
  const r = spawnSync(process.execPath, [out, ...args], { cwd, encoding: 'utf8', env: e as NodeJS.ProcessEnv });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'factory-bundle-'));
  elsewhere = mkdtempSync(join(tmpdir(), 'factory-elsewhere-'));
  out = join(tmp, 'factory.mjs');
  const r = spawnSync(process.execPath, ['scripts/bundle.mjs', out], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`bundle failed: ${r.stderr}`);
}, 120_000);
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
  rmSync(elsewhere, { recursive: true, force: true });
});

describe('single-file bundle', () => {
  it('has a shebang and package.json declares the bin and script', () => {
    expect(readFileSync(out, 'utf8').startsWith('#!/usr/bin/env node\n')).toBe(true);
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
    expect(pkg.bin).toEqual({ factory: 'dist/factory-member.mjs' });
    expect(pkg.files).toEqual(expect.arrayContaining(['dist/factory.mjs', 'dist/factory-member.mjs', 'dist/factory-assistant.mjs']));
    expect(pkg.scripts.bundle).toContain('bundle');
  });

  it('builds the same bytes each time, the factory, the member\'s program and the tool server', async () => {
    const at = (name: string): string => join(tmp, name);
    await Promise.all([buildCli(at('a.mjs')), buildCli(at('b.mjs')), buildMember(at('m1.mjs')), buildMember(at('m2.mjs')), buildAssistant(at('s1.mjs')), buildAssistant(at('s2.mjs'))]);
    expect(readFileSync(at('s1.mjs')).equals(readFileSync(at('s2.mjs')))).toBe(true);
    expect(readFileSync(at('a.mjs')).equals(readFileSync(at('b.mjs')))).toBe(true);
    expect(readFileSync(at('m1.mjs')).equals(readFileSync(at('m2.mjs')))).toBe(true);
    expect(readFileSync(at('m1.mjs'), 'utf8').startsWith('#!/usr/bin/env node\n')).toBe(true);
  }, 120_000);

  it('validate-config exits 0', () => {
    const r = node(['validate-config', '--config', freshFixture(tmp, 'fresh.yaml')], process.cwd());
    expect(r.code, r.err).toBe(0);
  });

  it('classify prints high', () => {
    const r = node(['classify', '--config', FIXTURE, '--paths', 'src/payments/a.ts'], process.cwd());
    expect(r.out.trim()).toBe('high');
  });

  it('hook stop with FACTORY_CHANGE_ID unset exits 0', () => {
    expect(node(['hook', 'stop'], process.cwd(), { FACTORY_CHANGE_ID: undefined }).code).toBe(0);
  });

  it('is self-contained: runs from another cwd without NODE_PATH or node_modules', () => {
    expect(existsSync(join(elsewhere, 'node_modules'))).toBe(false);
    const r = node(['classify', '--config', FIXTURE, '--paths', 'src/payments/a.ts'], elsewhere, { NODE_PATH: undefined });
    expect(r.code, r.err).toBe(0);
    expect(r.out.trim()).toBe('high');
    expect(node(['validate-config', '--config', freshFixture(tmp, 'fresh.yaml')], elsewhere, { NODE_PATH: undefined }).code).toBe(0);
  });
});
