import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/load.js';
import { classifyRisk } from '../src/risk/tier.js';
import { today } from './helpers/fresh-fixture.js';

const SAMPLE_CFG = resolve('sample-app/factory.yaml');
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'factory-sample-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Runtime-dated copy so registry freshness never depends on the clock. */
function freshSample(): string {
  const p = join(dir, 'factory.yaml');
  writeFileSync(p, readFileSync(SAMPLE_CFG, 'utf8').replace(/reviewedAt: "\d{4}-\d{2}-\d{2}"/g, `reviewedAt: "${today()}"`));
  return p;
}

describe('sample-app/factory.yaml', () => {
  it('passes validate-config through the real CLI', () => {
    const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), resolve('src/cli.ts'), 'validate-config', '--config', freshSample()], { encoding: 'utf8' });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
  });

  it('deploy command points at a script that exists', () => {
    const cfg = loadConfig(freshSample());
    expect(cfg.deploy.command).toBe('node scripts/deploy-sandbox.mjs');
    expect(existsSync(resolve('sample-app', cfg.deploy.command.split(' ')[1]!))).toBe(true);
  });

  it('classifies src/auth/** as high, docs/** as low, other as medium', () => {
    const cfg = loadConfig(freshSample());
    expect(classifyRisk(cfg, { changedPaths: ['src/auth/login.ts'], labels: [] })).toBe('high');
    expect(classifyRisk(cfg, { changedPaths: ['docs/readme.md'], labels: [] })).toBe('low');
    expect(classifyRisk(cfg, { changedPaths: ['src/todos.ts'], labels: [] })).toBe('medium');
  });
});
