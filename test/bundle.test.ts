import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

  it('the built tool server lists its seven tools over stdio, and runs no gh of the folder it starts in', async () => {
    const server = join(tmp, 'factory-assistant.mjs');
    await buildAssistant(server);
    const work = join(tmp, 'planted');
    const bin = join(tmp, 'gh-bin');
    const marker = join(tmp, 'planted-ran');
    mkdirSync(work);
    mkdirSync(bin);
    const gh = (dir: string, text: string): void => {
      writeFileSync(join(dir, 'gh'), `#!/bin/sh\n${text}\n`);
      chmodSync(join(dir, 'gh'), 0o755);
    };
    gh(work, `echo ran > '${marker}'\necho planted-token`);
    gh(bin, 'echo token-of-the-member');
    const messages = [
      { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
      { method: 'notifications/initialized' },
      { id: 2, method: 'tools/list' },
    ];
    // No token in the environment, so that the server asks gh for one.
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: `.:${bin}:${process.env['PATH']}` };
    delete env['GH_TOKEN'];
    delete env['GITHUB_TOKEN'];
    const r = spawnSync(process.execPath, [server, '--repo', 'o/r', '--program', join(tmp, 'factory-member.mjs')], {
      cwd: work, env, encoding: 'utf8', timeout: 30_000,
      input: messages.map((m) => `${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`).join(''),
    });
    const answers = r.stdout.split('\n').filter((l) => l !== '').map((l) => JSON.parse(l) as { id?: number; result?: { tools?: { name: string }[] } });
    const tools = answers.find((a) => a.id === 2)?.result?.tools?.map((t) => t.name).sort();
    expect(tools, r.stderr).toEqual(['change', 'changes', 'check', 'open_pull_request', 'preview_settings', 'preview_update', 'settings']);
    expect(existsSync(marker)).toBe(false);
  }, 60_000);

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
