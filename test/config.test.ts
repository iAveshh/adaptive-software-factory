import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';
import { loadConfig, ConfigError } from '../src/config/load.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/factory.valid.yaml', import.meta.url));

type Obj = Record<string, unknown>;
const sub = (o: Obj, k: string): Obj => o[k] as Obj;
const first = (o: Obj, k: string): Obj => (o[k] as Obj[])[0]!;

function writeVariant(mutate: (o: Obj) => void): string {
  const obj = parse(readFileSync(FIXTURE, 'utf8')) as Obj;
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
    const p = writeVariant((o) => { delete sub(o, 'deploy').command; });
    expect(() => loadConfig(p)).toThrow(/deploy\.command/);
  });

  it('rejects thirdParty entry without version', () => {
    const p = writeVariant((o) => { delete first(o, 'thirdParty').version; });
    expect(() => loadConfig(p)).toThrow(/thirdParty\.0\.version/);
  });

  it('defaults telemetry.optIn to false', () => {
    const p = writeVariant((o) => { o.telemetry = {}; });
    expect(loadConfig(p).telemetry.optIn).toBe(false);
  });

  it('rejects a misspelled top-level key, naming it', () => {
    const p = writeVariant((o) => { o.harnes = 'claude-code'; });
    expect(() => loadConfig(p)).toThrow(ConfigError);
    expect(() => loadConfig(p)).toThrow(/harnes/);
  });

  it('rejects a misspelled nested key with its path', () => {
    const p = writeVariant((o) => { o.telemetry = { optin: true }; });
    expect(() => loadConfig(p)).toThrow(/optin/);
    const q = writeVariant((o) => { sub(o, 'deploy').comand = 'x'; });
    expect(() => loadConfig(q)).toThrow(/deploy.*comand|comand/);
  });

  it.each([
    ['gates.hgih', (o: Obj) => { o.gates = { hgih: ['spec'] }; }],
    ['tiers.defualt', (o: Obj) => { sub(o, 'tiers').defualt = 'low'; }],
    ['advisor.modle', (o: Obj) => { o.advisor = { modle: 'x' }; }],
    ['tiers.rules.0.pths', (o: Obj) => { first(sub(o, 'tiers'), 'rules').pths = ['a']; }],
    ['thirdParty.0.licence', (o: Obj) => { first(o, 'thirdParty').licence = 'MIT'; }],
    ['stack.testComand', (o: Obj) => { sub(o, 'stack').testComand = 'x'; }],
    ['codeHost.kinds', (o: Obj) => { sub(o, 'codeHost').kinds = 'x'; }],
  ])('rejects typo %s naming the key path', (key, mutate) => {
    const p = writeVariant(mutate);
    const leaf = key.split('.').pop()!;
    expect(() => loadConfig(p)).toThrow(ConfigError);
    expect(() => loadConfig(p)).toThrow(new RegExp(leaf));
    expect(() => loadConfig(p)).toThrow(new RegExp(key.replace(/\./g, '\\.').split('\\.').slice(0, -1).join('\\.')));
  });

  it('defaults still apply under strict for empty gates/advisor/tiers', () => {
    const p = writeVariant((o) => { o.gates = {}; o.advisor = {}; o.tiers = {}; });
    const c = loadConfig(p);
    expect(c.gates.low).toEqual(['spec']);
    expect(c.advisor.enabled).toBe(true);
    expect(c.tiers.default).toBe('medium');
  });
});
