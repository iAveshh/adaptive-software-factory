import { describe, expect, it } from 'vitest';
import { factoryConfigSchema } from '../src/config/schema.js';
import { checkOpencodeConfig, expectedRuleSets, OPENCODE_SELFTEST_ARGS, opencodeSelftest } from '../src/harness/opencode-selftest.js';
import { installedOpencodeJson, LOCAL_DENY, opencodeConfig } from '../src/harness/opencode.js';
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

  const check = (out: string, err = '', sets = expected) => checkOpencodeConfig(sets, out, err);
  const allowX = { action: 'shell', resource: 'curl *', effect: 'allow' };

  it('passes when every rule is loaded in order and nothing is logged', () => {
    expect(check(dump(perms, pols))).toEqual({ problems: [], logs: [] });
    // Rules loaded before the set (OpenCode's base, a member's global file) are overridden by its leading deny-all.
    expect(check(dump([allowX, ...perms], [allowX, ...pols]), 'INFO loaded\n')).toEqual({ problems: [], logs: [] });
    // A later deny only tightens (last match wins).
    expect(check(dump([...perms, { action: 'shell', resource: 'x *', effect: 'deny' }], pols)).problems).toEqual([]);
  });

  it('fails on any rule other than a deny after the set: an appended allow would win', () => {
    expect(check(dump([...perms, allowX], pols)).problems).toEqual([expect.stringContaining('a permissions rule after opencode.json is not a deny: {"action":"shell","resource":"curl *","effect":"allow"}')]);
    expect(check(dump(perms, [...pols, { action: 'tool.use', resource: 'shell:curl *', effect: 'allow' }])).problems).toEqual([expect.stringContaining('a policies rule after opencode.json is not a deny')]);
    expect(check(dump([...perms, { ...allowX, effect: 'ask' }], pols)).problems).not.toEqual([]);
  });

  it('fails when another rule sits between the set\'s rules (they are one file, loaded whole)', () => {
    expect(check(dump([perms[0]!, allowX, ...perms.slice(1)], pols)).problems).toEqual([expect.stringContaining('not loaded as one block')]);
  });

  it('fails when a rule was dropped (a typo in the deny-all)', () => {
    expect(check(dump(perms.slice(1), pols)).problems).toEqual([expect.stringContaining('did not load the permissions rule {"action":"*","resource":"*","effect":"deny"}')]);
    expect(check(dump(perms, pols.slice(0, -1))).problems).toEqual([expect.stringContaining('policies rule')]);
  });

  it('fails when the rules are out of order (last match wins)', () => {
    expect(check(dump([perms[1]!, perms[0]!, ...perms.slice(2)], pols)).problems).not.toEqual([]);
  });

  it('local: the push denies must come after the installed allows', () => {
    const local = expectedRuleSets(config, true);
    expect(check(dump([...perms, ...LOCAL_DENY.permissions], [...pols, ...LOCAL_DENY.policies]), '', local).problems).toEqual([]);
    // Loaded first, the installed `git push origin HEAD` allow would win over them.
    expect(check(dump([...LOCAL_DENY.permissions, ...perms], [...LOCAL_DENY.policies, ...pols]), '', local).problems).not.toEqual([]);
  });

  it('fails on a WARN, and keeps the log lines apart from the problems, with workflow commands blanked', () => {
    const warn = 'WARN  2026-12-13T10:00:00 service=config ::error::x ##[group]y invalid statement dropped\n';
    for (const r of [check(dump(perms, pols), warn), check(warn + dump(perms, pols))]) {
      expect(r.problems).toEqual(['OpenCode logged 1 warning or error line while loading its config (the lines are in the log above)']);
      expect(r.problems.join()).not.toContain('invalid statement');
      expect(r.logs).toHaveLength(1);
      expect(r.logs[0]).toContain('invalid statement dropped');
      expect(r.logs[0]).not.toMatch(/::|##\[/);
    }
  });

  it('fails closed on output it cannot read', () => {
    expect(check('no json here\n').problems).toEqual(['the output of opencode debug config holds no config object']);
    expect(check('{\n"permissions": [\n}\n').problems).toEqual(['the output of opencode debug config holds no config object']);
    expect(check(JSON.stringify({ permission: perms }, null, 2)).problems).toEqual(['the loaded config has no permissions list', 'the loaded config has no policies list']);
  });

  it('runs debug config standalone with the models fetch off, and fails on a non-zero exit', async () => {
    const calls: { cmd: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];
    const ok = await opencodeSelftest(expected, { cwd: '/w', env: { HOME: '/h' }, spawn: async (cmd, args, o) => { calls.push({ cmd, args, env: o.env }); return { exitCode: 0, stdout: dump(perms, pols), stderr: '' }; } });
    expect(ok).toEqual({ problems: [], logs: [] });
    expect(calls[0]).toEqual({ cmd: 'opencode', args: OPENCODE_SELFTEST_ARGS, env: { HOME: '/h', OPENCODE_DISABLE_FREE_MODELS: '1', OPENCODE_DISABLE_MODELS_FETCH: '1' } });
    expect(OPENCODE_SELFTEST_ARGS).toEqual(['debug', 'config', '--standalone', '--print-logs', '--log-level', 'warn']);
    const bad = await opencodeSelftest(expected, { cwd: '/w', env: {}, spawn: async () => ({ exitCode: 1, stdout: '', stderr: '' }) });
    expect(bad.problems[0]).toBe('opencode debug config failed (exit 1)');
  });

  it('the installed opencode.json is what installFiles writes', () => {
    const f = getAdapter('opencode').installFiles({ skills: [], agents: [], agentsMd: '' } as never, config).find((x) => x.path === 'opencode.json');
    expect(f!.content).toBe(installedOpencodeJson(config));
  });

  it('the harness setup runs it with the trusted CLI after writing the managed config', () => {
    const lines = (getAdapter('opencode').ciSetup as (c: typeof config, x: { shellPrefixes: string[] }) => string[])(config, { shellPrefixes: ['npm test'] });
    expect(lines.slice(-2)).toEqual(['FACTORY_OPENCODE_EOF', 'node "$RUNNER_TEMP/factory-trusted.mjs" opencode-selftest --config "$RUNNER_TEMP/factory.yaml"']);
  });
});
