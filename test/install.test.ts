import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderWorkflow } from '../src/ci/workflow.js';
import { loadConfig } from '../src/config/load.js';
import { getAdapter } from '../src/harness/index.js';
import { installFactory } from '../src/install/install.js';
import { freshRegistry } from './helpers/fresh-fixture.js';

const CORE = resolve('core');
let tmp: string;
let cli: string;
let registry: string;

function repo(name: string): string {
  const d = mkdtempSync(join(tmp, `${name}-`));
  spawnSync('git', ['init', '-q', d]);
  return d;
}
const read = (d: string, p: string): string => readFileSync(join(d, p), 'utf8');
const base = (target: string) => ({ target, harness: 'claude-code' as const, client: 'acme', cliPath: cli, registryPath: registry });

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'factory-install-'));
  cli = join(tmp, 'factory.mjs');
  const r = spawnSync(process.execPath, ['scripts/bundle.mjs', cli], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`bundle failed: ${r.stderr}`);
  registry = freshRegistry(tmp);
}, 120_000);
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('installFactory: fresh repo', () => {
  it('writes the expected files, a valid factory.yaml, workflow, executable CLI copy', () => {
    const d = repo('fresh');
    const r = installFactory({ ...base(d), owner: '@acme/security' });
    const files = [
      'factory.yaml', '.claude/settings.json', 'CLAUDE.md', 'AGENTS.md', '.github/workflows/factory.yml',
      '.factory/factory.mjs', '.factory/MANIFEST.json', '.github/CODEOWNERS',
      '.claude/agents/reviewer.md', ...readdirSync(join(CORE, 'skills')).map((s) => `.claude/skills/${s}/SKILL.md`),
    ];
    expect([...r.written].sort()).toEqual([...files].sort());
    expect(r.unchanged).toEqual([]);
    const cfg = loadConfig(join(d, 'factory.yaml'));
    expect(cfg.client).toBe('acme');
    expect(cfg.deploy.command).toContain('TODO');
    expect(cfg.thirdParty.map((e) => e.name)).toEqual(['superpowers', 'zod', 'yaml', 'picomatch']);
    expect(read(d, 'factory.yaml')).toContain('# TODO');
    expect(readFileSync(join(d, '.factory/factory.mjs')).equals(readFileSync(cli))).toBe(true);
    expect(statSync(join(d, '.factory/factory.mjs')).mode & 0o111).not.toBe(0);
    expect(read(d, '.github/workflows/factory.yml')).toBe(renderWorkflow(cfg, getAdapter('claude-code')));
    expect(parse(read(d, '.github/workflows/factory.yml')).name).toBe('factory');
    expect(read(d, 'AGENTS.md')).toContain('<!-- BEGIN adaptive-factory -->');
    expect(read(d, '.github/CODEOWNERS')).toContain('/.factory/ @acme/security');
    expect(r.warnings.join('\n')).toContain('commit SHAs');
    expect(r.warnings.join('\n')).not.toContain('CODEOWNERS');
  });

  it('MANIFEST is deterministic across two installs and has no timestamps', () => {
    const a = repo('m1');
    const b = repo('m2');
    installFactory(base(a));
    installFactory(base(b));
    const m = read(a, '.factory/MANIFEST.json');
    expect(m).toBe(read(b, '.factory/MANIFEST.json'));
    const j = JSON.parse(m);
    expect(Object.keys(j)).toEqual(['cliSha256', 'factoryVersion', 'files', 'harness', 'thirdParty']);
    expect(Object.keys(j.files)).toContain('.github/workflows/factory.yml');
    expect(m).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
  });

  it('warns without CODEOWNERS owner', () => {
    const d = repo('noowner');
    const r = installFactory(base(d));
    expect(r.warnings.join('\n')).toContain('CODEOWNERS');
    expect(existsSync(join(d, '.github/CODEOWNERS'))).toBe(false);
  });

  it('is idempotent: second run reports everything unchanged, identical bytes, no duplicates', () => {
    const d = repo('idem');
    const o = { ...base(d), owner: '@acme/security' };
    const first = installFactory(o);
    const snap = (): Record<string, string> => Object.fromEntries(first.written.map((p) => [p, read(d, p)]));
    const before = snap();
    const second = installFactory(o);
    expect(second.written).toEqual([]);
    expect(second.skipped).toEqual([]);
    expect([...second.unchanged].sort()).toEqual([...first.written].sort());
    expect(snap()).toEqual(before);
    const s = JSON.parse(read(d, '.claude/settings.json'));
    expect(JSON.stringify(s).match(/hook stop/g)).toHaveLength(1);
    expect(read(d, '.github/CODEOWNERS').match(/BEGIN adaptive-factory/g)).toHaveLength(1);
    expect(read(d, 'AGENTS.md').match(/BEGIN adaptive-factory/g)).toHaveLength(1);
    expect(read(d, 'CLAUDE.md').match(/@AGENTS.md/g)).toHaveLength(1);
  });
});

describe('installFactory: existing client files', () => {
  it('never overwrites an existing factory.yaml (and uses it)', () => {
    const d = repo('cfg');
    installFactory(base(d));
    const edited = read(d, 'factory.yaml').replace('client: "acme"', 'client: "edited"');
    writeFileSync(join(d, 'factory.yaml'), edited);
    const r = installFactory(base(d));
    expect(read(d, 'factory.yaml')).toBe(edited);
    expect(r.unchanged).toContain('factory.yaml');
  });

  it('rejects an invalid existing factory.yaml', () => {
    const d = repo('badcfg');
    writeFileSync(join(d, 'factory.yaml'), 'client: 1\n');
    expect(() => installFactory(base(d))).toThrow(/Invalid config/);
  });

  it('merges settings.json preserving the client keys and hooks', () => {
    const d = repo('settings');
    mkdirSync(join(d, '.claude'));
    const mine = {
      permissions: { allow: ['Bash(ls)'] },
      env: { A: '1' },
      hooks: {
        Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }],
        PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'fmt' }] }],
      },
      advisorModel: 'client-model',
    };
    writeFileSync(join(d, '.claude/settings.json'), JSON.stringify(mine));
    installFactory(base(d));
    installFactory(base(d));
    const s = JSON.parse(read(d, '.claude/settings.json'));
    expect(s.permissions).toEqual(mine.permissions);
    expect(s.env).toEqual(mine.env);
    expect(s.advisorModel).toBe('client-model');
    expect(s.hooks.PostToolUse).toEqual(mine.hooks.PostToolUse);
    expect(s.hooks.Stop[0]).toEqual(mine.hooks.Stop[0]);
    expect(s.hooks.Stop).toHaveLength(2);
    expect(s.hooks.Stop[1].hooks[0].command).toBe('node .factory/factory.mjs hook stop');
    expect(s.hooks.PreToolUse).toHaveLength(1);
  });

  it('refuses corrupt settings.json and touches nothing', () => {
    const d = repo('corrupt');
    mkdirSync(join(d, '.claude'));
    writeFileSync(join(d, '.claude/settings.json'), '{ nope');
    expect(() => installFactory(base(d))).toThrow(/not valid JSON/);
    expect(read(d, '.claude/settings.json')).toBe('{ nope');
    expect(existsSync(join(d, 'factory.yaml'))).toBe(false);
    expect(existsSync(join(d, '.factory'))).toBe(false);
  });

  it('preserves existing CLAUDE.md, AGENTS.md and CODEOWNERS around managed blocks', () => {
    const d = repo('docs');
    mkdirSync(join(d, '.github'));
    writeFileSync(join(d, 'CLAUDE.md'), '# Mine\nrules\n');
    writeFileSync(join(d, 'AGENTS.md'), '# Client agents\n\nkeep me\n');
    writeFileSync(join(d, '.github/CODEOWNERS'), '* @acme/all\n');
    const o = { ...base(d), owner: '@acme/security' };
    installFactory(o);
    expect(read(d, 'CLAUDE.md')).toBe('# Mine\nrules\n@AGENTS.md\n');
    expect(read(d, 'AGENTS.md').startsWith('# Client agents\n\nkeep me\n')).toBe(true);
    expect(read(d, '.github/CODEOWNERS').startsWith('* @acme/all\n')).toBe(true);
    // refresh in place: change the block, add trailing client text, re-run
    writeFileSync(join(d, 'AGENTS.md'), read(d, 'AGENTS.md').replace(/(<!-- BEGIN adaptive-factory -->\n)[\s\S]*?(<!-- END)/, '$1stale\n$2') + '\ntail\n');
    installFactory(o);
    const a = read(d, 'AGENTS.md');
    expect(a).not.toContain('stale');
    expect(a.endsWith('\ntail\n')).toBe(true);
    expect(a.match(/BEGIN adaptive-factory/g)).toHaveLength(1);
  });
});

describe('installFactory: managed files', () => {
  it('skips a locally edited managed skill with a warning, overwrites with force', () => {
    const d = repo('edit');
    installFactory(base(d));
    const p = '.claude/skills/factory-build/SKILL.md';
    writeFileSync(join(d, p), 'local edit\n');
    const r = installFactory(base(d));
    expect(r.skipped).toEqual([p]);
    expect(r.warnings.join('\n')).toContain(p);
    expect(read(d, p)).toBe('local edit\n');
    const f = installFactory({ ...base(d), force: true });
    expect(f.written).toContain(p);
    expect(read(d, p)).not.toBe('local edit\n');
  });

  it('updates an unedited managed file when the core changes', () => {
    const d = repo('upd');
    const core = join(tmp, 'core-copy');
    spawnSync('cp', ['-r', CORE, core]);
    installFactory({ ...base(d), coreDir: core });
    writeFileSync(join(core, 'agents/reviewer.md'), readFileSync(join(core, 'agents/reviewer.md'), 'utf8') + '\nmore\n');
    const r = installFactory({ ...base(d), coreDir: core });
    expect(r.written).toContain('.claude/agents/reviewer.md');
    expect(r.skipped).toEqual([]);
  });
});

describe('installFactory: refusals', () => {
  it('refuses copilot and cursor', () => {
    for (const h of ['copilot', 'cursor'] as const) {
      expect(() => installFactory({ ...base(repo(h)), harness: h })).toThrow(/adapter not implemented/);
    }
  });

  it('refuses a stale registry', () => {
    expect(() => installFactory({ ...base(repo('stale')), now: new Date('2030-01-01T00:00:00Z') })).toThrow(/registry check failed[\s\S]*older than 180 days/);
  });

  it('refuses a missing CLI bundle', () => {
    expect(() => installFactory({ ...base(repo('nocli')), cliPath: join(tmp, 'nope.mjs') })).toThrow(/npm run bundle/);
  });

  it('refuses a missing target and a file target; only warns for a non-git dir', () => {
    expect(() => installFactory({ ...base(join(tmp, 'absent')) })).toThrow(/does not exist/);
    writeFileSync(join(tmp, 'afile'), 'x');
    expect(() => installFactory({ ...base(join(tmp, 'afile')) })).toThrow(/not a directory/);
    const plain = mkdtempSync(join(tmp, 'plain-'));
    expect(installFactory(base(plain)).warnings.join('\n')).toContain('not a git work tree');
  });

  it('refuses a symlink escape and writes nothing', () => {
    const d = repo('sym');
    const outside = mkdtempSync(join(tmp, 'outside-'));
    symlinkSync(outside, join(d, '.claude'));
    expect(() => installFactory(base(d))).toThrow(/symlink/);
    expect(readdirSync(outside)).toEqual([]);
    expect(existsSync(join(d, 'factory.yaml'))).toBe(false);
  });

  it('refuses a symlinked file', () => {
    const d = repo('symfile');
    const outside = join(tmp, 'outfile');
    writeFileSync(outside, 'secret');
    symlinkSync(outside, join(d, 'AGENTS.md'));
    expect(() => installFactory(base(d))).toThrow(/symlink/);
    expect(readFileSync(outside, 'utf8')).toBe('secret');
  });

  it('validates owner', () => {
    for (const o of ['acme', '@', '@a b', '@-x', '@a;b']) {
      expect(() => installFactory({ ...base(repo('own')), owner: o })).toThrow(/invalid owner/);
    }
    expect(() => installFactory({ ...base(repo('own2')), owner: '@acme/security-team' })).not.toThrow();
  });

  it('refuses a malformed managed block', () => {
    const d = repo('badblock');
    writeFileSync(join(d, 'AGENTS.md'), '<!-- BEGIN adaptive-factory -->\nno end\n');
    expect(() => installFactory(base(d))).toThrow(/malformed/);
  });
});

describe('factory install CLI', () => {
  const run = (args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'install', ...args], { encoding: 'utf8' });

  it('exits 0 and prints a line per path; warnings on stderr', () => {
    const d = repo('cli');
    chmodSync(cli, 0o755);
    const r = run(['--harness', 'claude-code', '--target', d, '--client', 'acme', '--cli', cli, '--registry', registry, '--core', CORE]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('written factory.yaml\n');
    expect(r.stdout).toContain('written .github/workflows/factory.yml\n');
    expect(r.stderr).toContain('warning:');
    const again = run(['--harness', 'claude-code', '--target', d, '--client', 'acme', '--cli', cli, '--registry', registry]);
    expect(again.status).toBe(0);
    expect(again.stdout).toContain('unchanged factory.yaml\n');
    expect(again.stdout).not.toContain('written');
  });

  it('exits 1 on refusal and 2 on usage errors', () => {
    const d = repo('cli2');
    const r = run(['--harness', 'cursor', '--target', d, '--client', 'acme', '--cli', cli, '--registry', registry]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('adapter not implemented');
    expect(run(['--harness', 'claude-code', '--client', 'acme']).status).toBe(2);
    expect(run(['--harness', 'nope', '--target', d, '--client', 'a']).status).toBe(2);
  });
});
