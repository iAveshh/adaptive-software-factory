import { describe, expect, it } from 'vitest';
import { factoryConfigSchema } from '../src/config/schema.js';
import { checkOpencodeConfig, expectedRuleSets, OPENCODE_SELFTEST_ARGS, opencodeSelftest } from '../src/harness/opencode-selftest.js';
import { LOCAL_DENY, opencodeConfig } from '../src/harness/opencode.js';
import { getAdapter } from '../src/harness/index.js';

// Recorded shape (assumed, see UNVERIFIED(oc-selftest-output)): `debug config` prints the resolved config as JSON and, with
// --print-logs, its log lines. A real 2.5.1 output has not been captured here.
const config = factoryConfigSchema.parse({
  client: 'c', stack: { language: 'ts', testCommand: 'npm test' }, codeHost: { kind: 'github', defaultBranch: 'main' },
  deploy: { adapter: 'command', command: 'echo', environment: 'staging' },
  agents: [{ harness: 'opencode', auth: 'anthropic-key', model: 'anthropic/claude-haiku-5-5', version: '2.5.1' }],
});
const generated = opencodeConfig(config.agents[0]!, ['npm test']);
type Rule = { action: string; resource: string; effect: string };
const perms = generated['permissions'] as Rule[];
const pols = generated['policies'] as Rule[];
/** What OpenCode prints: its built-in base first, then the loaded files' rules. */
const dump = (p: Rule[], q: Rule[], extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ model: generated['model'], share: 'disabled', permissions: [{ action: '*', resource: '*', effect: 'allow' }, ...p], policies: q, ...extra }, null, 2) + '\n';
const expected = expectedRuleSets(config, false);

describe('opencode config self-test (D7)', () => {
  it('the expected rules are the managed config the workflow writes', () => {
    expect(expected).toEqual([{ name: 'opencode.json', permissions: perms, policies: pols }]);
    expect(expectedRuleSets(config, true)[1]).toEqual({ name: 'the local push denies', ...LOCAL_DENY });
  });

  it('passes when every rule is loaded in order and nothing is logged', () => {
    expect(checkOpencodeConfig(expected, dump(perms, pols), '')).toEqual([]);
    // Another file's rules between them do not matter here (the protected-path guard covers those files).
    expect(checkOpencodeConfig(expected, dump([perms[0]!, { action: 'read', resource: 'x', effect: 'allow' }, ...perms.slice(1)], pols), 'INFO loaded\n')).toEqual([]);
  });

  it('fails when a rule was dropped (a typo in the deny-all)', () => {
    const p = checkOpencodeConfig(expected, dump(perms.slice(1), pols), '');
    expect(p).toEqual([expect.stringContaining('did not load the permissions rule {"action":"*","resource":"*","effect":"deny"}')]);
    expect(checkOpencodeConfig(expected, dump(perms, pols.slice(0, -1)), '')).toEqual([expect.stringContaining('policies rule')]);
  });

  it('fails when the rules are out of order (last match wins)', () => {
    const swapped = [perms[1]!, perms[0]!, ...perms.slice(2)];
    expect(checkOpencodeConfig(expected, dump(swapped, pols), '')).not.toEqual([]);
  });

  it('fails on a WARN, on stderr or around the JSON on stdout', () => {
    const warn = 'WARN  2026-12-13T10:00:00 +2ms service=config path=/etc/opencode/opencode.json invalid statement dropped\n';
    expect(checkOpencodeConfig(expected, dump(perms, pols), warn)).toEqual([expect.stringContaining('invalid statement dropped')]);
    expect(checkOpencodeConfig(expected, warn + dump(perms, pols), '')).toEqual([expect.stringContaining('logged a warning')]);
  });

  it('fails closed on output it cannot read', () => {
    expect(checkOpencodeConfig(expected, 'no json here\n', '')).toEqual(['the output of opencode debug config holds no config object']);
    expect(checkOpencodeConfig(expected, '{\n"permissions": [\n}\n', '')).toEqual(['the output of opencode debug config holds no config object']);
    expect(checkOpencodeConfig(expected, JSON.stringify({ permission: perms }, null, 2), '')).toEqual(['the loaded config has no permissions list', 'the loaded config has no policies list']);
  });

  it('runs debug config standalone with the models fetch off, and fails on a non-zero exit', async () => {
    const calls: { cmd: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];
    const ok = await opencodeSelftest(expected, { cwd: '/w', env: { HOME: '/h' }, spawn: async (cmd, args, o) => { calls.push({ cmd, args, env: o.env }); return { exitCode: 0, stdout: dump(perms, pols), stderr: '' }; } });
    expect(ok).toEqual([]);
    expect(calls[0]).toEqual({ cmd: 'opencode', args: OPENCODE_SELFTEST_ARGS, env: { HOME: '/h', OPENCODE_DISABLE_FREE_MODELS: '1', OPENCODE_DISABLE_MODELS_FETCH: '1' } });
    expect(OPENCODE_SELFTEST_ARGS).toEqual(['debug', 'config', '--standalone', '--print-logs', '--log-level', 'warn']);
    const bad = await opencodeSelftest(expected, { cwd: '/w', env: {}, spawn: async () => ({ exitCode: 1, stdout: '', stderr: '' }) });
    expect(bad[0]).toBe('opencode debug config failed (exit 1)');
  });

  it('the harness setup runs it with the trusted CLI after writing the managed config', () => {
    const lines = (getAdapter('opencode').ciSetup as (c: typeof config, x: { shellPrefixes: string[] }) => string[])(config, { shellPrefixes: ['npm test'] });
    expect(lines.slice(-2)).toEqual(['FACTORY_OPENCODE_EOF', 'node "$RUNNER_TEMP/factory-trusted.mjs" opencode-selftest --config "$RUNNER_TEMP/factory.yaml"']);
  });
});
