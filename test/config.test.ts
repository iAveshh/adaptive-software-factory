import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { loadConfig, ConfigError } from '../src/config/load.js';

const FIXTURE = 'test/fixtures/factory.valid.yaml';

function writeVariant(mutate: (o: any) => void): string {
  const obj = parse(readFileSync(FIXTURE, 'utf8'));
  mutate(obj);
  const p = join(mkdtempSync(join(tmpdir(), 'cfg-')), 'factory.yaml');
  writeFileSync(p, stringify(obj));
  return p;
}

describe('loadConfig', () => {
  it('loads the valid fixture and applies defaults', () => {
    const c = loadConfig(FIXTURE);
    expect(c.harness).toBe('claude-code');
    expect(c.tiers.default).toBe('medium');
    expect(c.gates).toEqual({
      low: ['spec'],
      medium: ['spec', 'plan', 'deploy'],
      high: ['spec', 'plan', 'deploy'],
    });
    expect(c.advisor.enabled).toBe(true);
    expect(c.telemetry.optIn).toBe(false);
    expect(c.deploy.timeoutSeconds).toBe(600);
    expect(c.thirdParty[0].version).toBe('7.0.2');
  });

  it('rejects an unknown harness', () => {
    const p = writeVariant((o) => { o.harness = 'vim'; });
    expect(() => loadConfig(p)).toThrow(ConfigError);
    expect(() => loadConfig(p)).toThrow(/harness/);
  });

  it('rejects missing deploy.command', () => {
    const p = writeVariant((o) => { delete o.deploy.command; });
    expect(() => loadConfig(p)).toThrow(/deploy\.command/);
  });

  it('rejects thirdParty entry without version', () => {
    const p = writeVariant((o) => { delete o.thirdParty[0].version; });
    expect(() => loadConfig(p)).toThrow(/thirdParty\.0\.version/);
  });

  it('defaults telemetry.optIn to false', () => {
    const p = writeVariant((o) => { o.telemetry = {}; });
    expect(loadConfig(p).telemetry.optIn).toBe(false);
  });
});
