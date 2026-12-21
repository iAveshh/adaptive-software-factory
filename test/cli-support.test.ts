import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { spawnRunner } from '../src/cli/runner.js';
import { SUBCOMMANDS } from '../src/cli/subcommands.js';
import { secretValuesFrom } from '../src/evidence/secrets.js';
import { FACTORY_VERSION } from '../src/version.js';

describe('version', () => {
  it('equals package.json', () => {
    expect(FACTORY_VERSION).toBe(JSON.parse(readFileSync('package.json', 'utf8')).version);
  });
});

describe('SUBCOMMANDS', () => {
  it('lists all commands', () => {
    expect([...SUBCOMMANDS]).toEqual(['validate-config', 'classify', 'next-stage', 'evidence init', 'evidence write', 'evidence verify', 'evidence raise-tier', 'checkpoint record', 'checkpoint check', 'checkpoint drop', 'deploy', 'hook stop', 'hook pre-deploy', 'facts', 'cost record', 'third-party check', 'install', 'profile add', 'run-tests', 'run-format', 'deploy-gate', 'sign-in-check', 'run', 'pr-body', 'review record', 'review replies', 'review decisions', 'review post', 'harness-args', 'review e2e', 'review http', 'review screenshot', 'review paused', 'review restart', 'review answers', 'review fix-noop', 'review facts', 'review second-look', 'review integrity', 'ticket build', 'ticket snapshot', 'ticket changed', 'ticket guard', 'ticket starter', 'gate', 'command classify', 'command pending', 'command done', 'update plan', 'update done', 'jira report', 'jira check', 'ci wait', 'ci results', 'net proxy', 'net selfcheck', 'net report', 'net line', 'net own', 'client-ci read']);
  });
});

describe('parse positionals', () => {
  it('rejects a positional unless the command takes one; run takes exactly one', async () => {
    const { parse, parseWithPositional, UsageError } = await import('../src/cli/context.js');
    expect(() => parse(['x'], {})).toThrow(UsageError);
    expect(parseWithPositional(['issue-1', '--keep'], { keep: { type: 'boolean' } })).toEqual({ values: { keep: true }, positional: 'issue-1' });
    expect(parseWithPositional(['--keep'], { keep: { type: 'boolean' } })).toEqual({ values: { keep: true }, positional: undefined });
    expect(() => parseWithPositional(['a', 'b'], {})).toThrow('unexpected argument: b');
  });
});

describe('factory run --timeout', () => {
  it('is a positive number of minutes, 30 by default', async () => {
    const { parseTimeout } = await import('../src/cli/run.js');
    expect(parseTimeout(undefined)).toBe(30);
    expect(parseTimeout('5')).toBe(5);
    expect(() => parseTimeout('0')).toThrow('--timeout');
    expect(() => parseTimeout('abc')).toThrow('--timeout');
  });
});

describe('factory run --repo default', () => {
  it('reads owner/name from a GitHub origin URL only', async () => {
    const { repoFromUrl } = await import('../src/cli/run.js');
    expect(repoFromUrl('https://github.com/o/r.git')).toBe('o/r');
    expect(repoFromUrl('https://github.com/o/r')).toBe('o/r');
    expect(repoFromUrl('git@github.com:o/my.repo.git')).toBe('o/my.repo');
    expect(repoFromUrl('ssh://git@github.com/o/r.git')).toBe('o/r');
    expect(repoFromUrl('/tmp/origin.git')).toBeNull();
    expect(repoFromUrl('https://evil.example/github.com/o/r')).toBeNull();
  });
});

describe('secretValuesFrom', () => {
  it('picks secret-named env values of length >= 4 only', () => {
    const v = secretValuesFrom({ MY_API_SECRET: 'hunter2-value', GH_TOKEN: 'abcd', DB_PASSWORD: 'abc', PATH: '/usr/bin', Some_Key: 'longvalue', X: undefined });
    expect(v.sort()).toEqual(['abcd', 'hunter2-value', 'longvalue'].sort());
  });
});

describe('spawnRunner', () => {
  it('collects stdout and exit code without a shell', async () => {
    const r = await spawnRunner(process.execPath, ['-e', 'console.log("a b;$HOME"); process.exit(3)']);
    expect(r).toEqual({ stdout: 'a b;$HOME\n', exitCode: 3 });
  });
  it('reports spawn failure as exit 1', async () => {
    const r = await spawnRunner('definitely-not-a-command-xyz', []);
    expect(r.exitCode).toBe(1);
  });
});

describe('I-2 pinned git/gh for the trusted CLI', () => {
  it('maps git and gh to the absolute paths the config step resolved; anything else (or a relative value) is unchanged', async () => {
    const { pinnedCommand } = await import('../src/cli/runner.js');
    const env = { FACTORY_GIT: '/usr/bin/git', FACTORY_GH: '/opt/gh/bin/gh' };
    expect(pinnedCommand('git', env)).toBe('/usr/bin/git');
    expect(pinnedCommand('gh', env)).toBe('/opt/gh/bin/gh');
    expect(pinnedCommand('node', env)).toBe('node');
    expect(pinnedCommand('git', { FACTORY_GIT: 'git' })).toBe('git');
    expect(pinnedCommand('gh', {})).toBe('gh');
  });
});

describe('forwardedEnv (the local resources variables for the trusted test run)', () => {
  it('forwards only the listed, well-formed, non-reserved names', async () => {
    const { forwardedEnv } = await import('../src/cli/run-tests.js');
    const parent = { FACTORY_ENV_NAMES: 'FACTORY_DB_URL FACTORY_TICKET_SIG GH_TOKEN FACTORY_MISSING_X bad FACTORY_STATE_DIR', FACTORY_DB_URL: 'postgres://x', FACTORY_TICKET_SIG: 's', GH_TOKEN: 't', FACTORY_STATE_DIR: '/tmp' };
    expect(forwardedEnv(parent)).toEqual({ FACTORY_DB_URL: 'postgres://x' });
  });
  it('forwards nothing without the list', async () => {
    const { forwardedEnv } = await import('../src/cli/run-tests.js');
    expect(forwardedEnv({ FACTORY_DB_URL: 'x' })).toEqual({});
  });
});
