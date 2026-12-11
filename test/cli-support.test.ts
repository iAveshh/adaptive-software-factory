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
    expect([...SUBCOMMANDS]).toEqual(['validate-config', 'classify', 'next-stage', 'evidence init', 'evidence write', 'evidence verify', 'evidence raise-tier', 'checkpoint record', 'checkpoint check', 'deploy', 'hook stop', 'hook pre-deploy', 'facts', 'cost record', 'third-party check', 'install', 'run-tests', 'deploy-gate', 'sign-in-check']);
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
