import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { factoryConfigSchema, type FactoryConfig } from '../src/config/schema.js';
import { commandsFingerprint } from '../src/ci/sign-in.js';
import { isHostName, networkLists } from '../src/net/hosts.js';
import { validateConfigProblems } from '../src/cli/stage.js';

const base = {
  client: 'c',
  stack: { language: 'typescript', testCommand: 'npm test' },
  codeHost: { kind: 'github', defaultBranch: 'main' },
  deploy: { adapter: 'command', command: 'echo', environment: 'staging' },
  aiReview: { enabled: false },
};
const mk = (over: Record<string, unknown> = {}): FactoryConfig => factoryConfigSchema.parse({ ...base, harness: 'claude-code', ...over });

describe('isHostName', () => {
  it('accepts exact lower-case host names with a dot', () => {
    for (const h of ['registry.npmjs.org', 'a.b', 'api-1.example.com', 'xn--bcher-kva.example']) expect(isHostName(h), h).toBe(true);
  });
  it('refuses a name whose every label is a number in decimal, octal or hex form, and keeps real names', () => {
    for (const h of ['0x7f.0x1', '0177.1', '1.2.3', '0x7f.0.0.1', '127.1', '0x7f000001.0x1', '1.2.3.4']) expect(isHostName(h), h).toBe(false);
    for (const h of ['a1.example.com', '1a.example', '0x.example.com', '1.example.com', '0xg.1a.com']) expect(isHostName(h), h).toBe(true);
  });
  it('refuses wildcards, paths, ports, IP addresses, upper case, no dot, bad labels, too long', () => {
    const bad = ['*.npmjs.org', 'npmjs.org/x', 'npmjs.org:443', '10.0.0.1', '::1', '[::1]', 'LOCALHOST', 'localhost', 'Registry.npmjs.org', 'a..b', '-a.b', 'a-.b', 'a.b\n', 'a b.c', '', '.a.b', 'a.b.', 'a.1', `${'a'.repeat(64)}.com`, `${'a.'.repeat(130)}com`];
    for (const h of bad) expect(isHostName(h), JSON.stringify(h)).toBe(false);
  });
});

describe('network section of factory.yaml', () => {
  it('is optional; present, mode defaults to off and the lists to empty', () => {
    expect(mk().network).toBeUndefined();
    expect(mk({ network: {} }).network).toEqual({ mode: 'off', deps: [], tests: [], deploy: [] });
  });
  it('refuses each bad entry and names it', () => {
    for (const bad of ['*.npmjs.org', 'npmjs.org/x', 'npmjs.org:443', '10.0.0.1', 'LOCALHOST']) {
      for (const list of ['deps', 'tests', 'deploy']) {
        expect(() => mk({ network: { mode: 'report', [list]: [bad] } }), `${list} ${bad}`).toThrow(new RegExp(bad.replace(/[*.\/]/g, '\\$&')));
      }
    }
  });
  it('refuses an agent key and a bad mode', () => {
    expect(() => mk({ network: { agent: ['github.com'] } })).toThrow(/agent/);
    expect(() => mk({ network: { mode: 'block' } })).toThrow();
  });
  it('networkLists adds the npm registry for typescript and javascript only', () => {
    expect(networkLists(mk({ network: { mode: 'enforce', deps: ['x.example'] } })).deps).toEqual(['registry.npmjs.org', 'x.example']);
    expect(networkLists(mk({ network: {}, stack: { language: 'javascript', testCommand: 't' } })).deps).toEqual(['registry.npmjs.org']);
    expect(networkLists(mk({ network: { deps: ['registry.npmjs.org'] } })).deps).toEqual(['registry.npmjs.org']);
    expect(networkLists(mk({ network: {}, stack: { language: 'python', testCommand: 't' } })).deps).toEqual([]);
    expect(networkLists(mk())).toEqual({ deps: ['registry.npmjs.org'], tests: [], deploy: [] });
  });
});

describe('fingerprint', () => {
  it('network absent: the value from before (Review Focus 1)', () => {
    expect(commandsFingerprint(mk())).toBe(createHash('sha256').update(JSON.stringify(['npm test', null, null])).digest('hex'));
  });
  it('network present: changes with the mode and with any list', () => {
    const fp = (n: Record<string, unknown>): string => commandsFingerprint(mk({ network: n }));
    const a = fp({ mode: 'report' });
    expect(a).not.toBe(commandsFingerprint(mk()));
    expect(fp({ mode: 'enforce' })).not.toBe(a);
    for (const l of ['deps', 'tests', 'deploy']) expect(fp({ mode: 'report', [l]: ['x.example'] }), l).not.toBe(a);
    expect(fp({ mode: 'report' })).toBe(a);
  });
});

describe('validate-config: Claude Code only', () => {
  const msg = 'network limits work with Claude Code only for now; set network.mode to off or use claude-code';
  const cp = { agents: [{ harness: 'copilot', auth: 'copilot-licence', version: '1.2.3' }] };
  it('refuses a copilot CI agent with report or enforce', () => {
    for (const mode of ['report', 'enforce']) expect(validateConfigProblems(mk({ harness: undefined, ...cp, network: { mode } }))).toContain(msg);
  });
  it('refuses a copilot local harness with report or enforce', () => {
    expect(validateConfigProblems(mk({ localHarnesses: ['claude-code', 'copilot'], network: { mode: 'enforce' } }))).toContain(msg);
  });
  it('accepts the same configs with mode off or no network, and claude-code with report', () => {
    expect(validateConfigProblems(mk({ harness: undefined, ...cp, network: { mode: 'off' } }))).toEqual([]);
    expect(validateConfigProblems(mk({ harness: undefined, ...cp }))).toEqual([]);
    expect(validateConfigProblems(mk({ network: { mode: 'report' } }))).toEqual([]);
  });
  it('a language with no default registry must name it under network.deps when the mode is not off', () => {
    const py = { stack: { language: 'python', testCommand: 't' } };
    expect(validateConfigProblems(mk({ ...py, network: { mode: 'enforce' } })).join('\n')).toContain('network.deps');
    expect(validateConfigProblems(mk({ ...py, network: { mode: 'enforce', deps: ['pypi.org'] } }))).toEqual([]);
    expect(validateConfigProblems(mk({ ...py, network: { mode: 'off' } }))).toEqual([]);
  });
});
