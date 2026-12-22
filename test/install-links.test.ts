import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BEGIN_MD, installFactory, type InstallOptions } from '../src/install/install.js';
import { protectedSig } from '../src/local/run-steps.js';
import { freshRegistry } from './helpers/fresh-fixture.js';

const CORE = resolve('core');
const SKILL = 'factory-build/SKILL.md';
let tmp: string;
let cli: string;
let registry: string;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'factory-links-'));
  cli = join(tmp, 'factory.mjs');
  const r = spawnSync(process.execPath, ['scripts/bundle.mjs', cli], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`bundle failed: ${r.stderr}`);
  registry = freshRegistry(tmp);
}, 120_000);
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** A repository with `files` and then `links` (path -> target). */
function repo(files: Record<string, string> = {}, links: Record<string, string> = {}): string {
  const d = mkdtempSync(join(tmp, 'repo-'));
  spawnSync('git', ['init', '-q', d]);
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(d, p)), { recursive: true });
    writeFileSync(join(d, p), text);
  }
  for (const [p, to] of Object.entries(links)) link(d, p, to);
  return d;
}
function link(d: string, p: string, to: string): void {
  mkdirSync(dirname(join(d, p)), { recursive: true });
  symlinkSync(to, join(d, p));
}
/** Every file and link below `d` (git's own folder left out), without following a link. */
const list = (d: string, rel = ''): string[] => readdirSync(join(d, rel), { withFileTypes: true })
  .filter((e) => e.name !== '.git')
  .flatMap((e) => (e.isDirectory() ? list(d, `${rel}${e.name}/`) : [`${rel}${e.name}`]))
  .sort();
const read = (d: string, p: string): string => readFileSync(join(d, p), 'utf8');
const base = (target: string): InstallOptions => ({ target, harness: 'claude-code', client: 'acme', cliPath: cli, registryPath: registry });
const count = (text: string, part: string): number => text.split(part).length - 1;
const importLines = (text: string): number => text.split('\n').filter((l) => l.trim() === '@AGENTS.md').length;

/** Installs twice: the links are unchanged and the second install rewrites nothing. */
function installTwice(d: string, links: Record<string, string>, opts: Partial<InstallOptions> = {}) {
  const first = installFactory({ ...base(d), ...opts });
  // A new copilot factory.yaml does not load until the version is pinned.
  writeFileSync(join(d, 'factory.yaml'), read(d, 'factory.yaml').replace('"TODO-pin-the-version"', '"1.2.3"'));
  if (opts.harness === 'copilot') installFactory({ ...base(d), ...opts }); // the workflow takes the pinned version
  const second = installFactory({ ...base(d), ...opts });
  expect(second.written).toEqual([]);
  expect(second.skipped).toEqual([]);
  for (const [p, to] of Object.entries(links)) {
    expect(lstatSync(join(d, p)).isSymbolicLink(), p).toBe(true);
    expect(readlinkSync(join(d, p)), p).toBe(to);
  }
  return first;
}

describe('installFactory: instruction files that are links', () => {
  it.each([
    ['CLAUDE.md to AGENTS.md', 'CLAUDE.md', 'AGENTS.md', 'AGENTS.md'],
    ['AGENTS.md to CLAUDE.md', 'AGENTS.md', 'CLAUDE.md', 'CLAUDE.md'],
  ])('%s: one file, the block once, no self-import, client text and CRLF kept', (_n, from, to, real) => {
    const d = repo({ [real]: '# Mine\r\nrules\r\n' }, { [from]: to });
    const r = installTwice(d, { [from]: to });
    const text = read(d, real);
    expect(text.startsWith('# Mine\r\nrules\r\n')).toBe(true);
    expect(text.replace(/\r\n/g, '')).not.toContain('\n');
    expect(count(text, BEGIN_MD)).toBe(1);
    expect(importLines(text)).toBe(0);
    expect(r.written.filter((p) => p === real)).toHaveLength(1);
    expect(r.written).not.toContain(from);
    const files = JSON.parse(read(d, '.factory/MANIFEST.json')).files;
    expect(Object.keys(files)).not.toContain(from);
  });

  it.each([['claude-code'], ['copilot']] as const)('%s: CLAUDE.md and AGENTS.md both to .github/copilot-instructions.md', (harness) => {
    const real = '.github/copilot-instructions.md';
    const links = { 'CLAUDE.md': real, 'AGENTS.md': real };
    const d = repo({ [real]: 'Client rules.\n' }, links);
    const r = installTwice(d, links, { harness });
    const text = read(d, real);
    expect(text.startsWith('Client rules.\n')).toBe(true);
    expect(count(text, BEGIN_MD)).toBe(1);
    expect(importLines(text)).toBe(0);
    expect(text).not.toContain('Follow the instructions in AGENTS.md');
    expect(r.written.filter((p) => p === real)).toHaveLength(1);
  });

  it('copilot: .github/copilot-instructions.md to ../AGENTS.md', () => {
    const links = { '.github/copilot-instructions.md': '../AGENTS.md' };
    const d = repo({ 'AGENTS.md': 'Client rules.\n' }, links);
    installTwice(d, links, { harness: 'copilot' });
    const text = read(d, 'AGENTS.md');
    expect(text.startsWith('Client rules.\n')).toBe(true);
    expect(count(text, BEGIN_MD)).toBe(1);
    expect(text).not.toContain('Follow the instructions in AGENTS.md');
  });

  it('two pointer files that are one file get both lines, once each', () => {
    const links = { '.github/copilot-instructions.md': '../CLAUDE.md' };
    const d = repo({ 'CLAUDE.md': 'Client rules.\n' }, links);
    installFactory(base(d));
    writeFileSync(join(d, 'factory.yaml'), `${read(d, 'factory.yaml')}localHarnesses: [claude-code, copilot]\n`);
    installTwice(d, links);
    const text = read(d, 'CLAUDE.md');
    expect(text.startsWith('Client rules.\n')).toBe(true);
    expect(importLines(text)).toBe(1);
    expect(count(text, 'Follow the instructions in AGENTS.md')).toBe(1);
  });

  it.each([['\n'], ['\r\n']])('a normal install later linked AGENTS.md to CLAUDE.md loses the old @AGENTS.md line only (%j)', (eol) => {
    const mine = ['# Mine', 'See @AGENTS.md too.', ''].join(eol);
    const d = repo({ 'CLAUDE.md': mine });
    installFactory(base(d));
    expect(read(d, 'CLAUDE.md')).toBe(`${mine}@AGENTS.md${eol}`);
    writeFileSync(join(d, 'CLAUDE.md'), `${read(d, 'CLAUDE.md')}  @AGENTS.md${eol}`); // indented: the client's own
    rmSync(join(d, 'AGENTS.md'));
    link(d, 'AGENTS.md', 'CLAUDE.md');
    installTwice(d, { 'AGENTS.md': 'CLAUDE.md' });
    const text = read(d, 'CLAUDE.md');
    expect(text.startsWith(`${mine}  @AGENTS.md${eol}${eol}${BEGIN_MD}${eol}`)).toBe(true);
    expect(count(text, BEGIN_MD)).toBe(1);
    expect(text.split(eol).filter((l) => l === '@AGENTS.md')).toEqual([]);
  });

  it('copilot: a normal install later linked AGENTS.md to copilot-instructions.md loses the old pointer sentence', () => {
    const real = '.github/copilot-instructions.md';
    const d = repo({ [real]: 'Client rules.\n' });
    installTwice(d, {}, { harness: 'copilot' });
    expect(read(d, real)).toContain('Follow the instructions in AGENTS.md');
    rmSync(join(d, 'AGENTS.md'));
    link(d, 'AGENTS.md', real);
    installTwice(d, { 'AGENTS.md': real }, { harness: 'copilot' });
    const text = read(d, real);
    expect(text.startsWith(`Client rules.\n\n${BEGIN_MD}\n`)).toBe(true);
    expect(text).not.toContain('Follow the instructions in AGENTS.md at the repository root.');
  });

  it.each([
    ['a separate AGENTS.md', { 'AGENTS.md': 'a\n' }],
    ['no AGENTS.md', {}],
  ] as [string, Record<string, string>][])('stops on CLAUDE.md linked to copilot-instructions.md with %s', (_n, files) => {
    const real = '.github/copilot-instructions.md';
    const d = repo({ [real]: 'c\n', ...files }, { 'CLAUDE.md': real });
    const before = list(d);
    expect(() => installFactory(base(d))).toThrow(/link CLAUDE\.md to AGENTS\.md, or link AGENTS\.md to \.github\/copilot-instructions\.md/);
    expect(list(d)).toEqual(before);
    expect(read(d, real)).toBe('c\n');
  });
});

describe('installFactory: skill folders that are links', () => {
  it.each([['.agents/skills'], ['.github/skills']])('.claude/skills to %s: skills are written there, the client skill is not touched', (real) => {
    const links = { '.claude/skills': `../${real}` };
    const d = repo({ [`${real}/mine/SKILL.md`]: 'mine\n', '.prettierignore': 'x\n' }, links);
    const r = installTwice(d, links);
    expect(read(d, `${real}/mine/SKILL.md`)).toBe('mine\n');
    expect(read(d, `${real}/${SKILL}`)).toBe(read(CORE, `skills/${SKILL}`));
    expect(r.written).toContain(`${real}/${SKILL}`);
    expect(r.written).not.toContain(`.claude/skills/${SKILL}`);
    const files = JSON.parse(read(d, '.factory/MANIFEST.json')).files;
    expect(Object.keys(files)).toContain(`${real}/${SKILL}`);
    expect(Object.keys(files)).not.toContain(`.claude/skills/${SKILL}`);
    const ignore = read(d, '.prettierignore').split('\n');
    expect(ignore).toContain(`${real}/${SKILL}`);
    expect(ignore).not.toContain(`.claude/skills/${SKILL}`);
    expect(ignore).not.toContain('CLAUDE.md');
  });

  it('.prettierignore names a real file once and never CLAUDE.md', () => {
    const d = repo({ 'CLAUDE.md': 'c\n', '.prettierignore': '' }, { 'AGENTS.md': 'CLAUDE.md' });
    installFactory(base(d));
    expect(read(d, '.prettierignore').split('\n')).not.toContain('CLAUDE.md');
    expect(read(d, '.prettierignore').split('\n')).not.toContain('AGENTS.md');
    const e = repo({ 'AGENTS.md': 'a\n', '.prettierignore': '' }, { 'CLAUDE.md': 'AGENTS.md' });
    installFactory(base(e));
    expect(read(e, '.prettierignore').split('\n').filter((l) => l === 'AGENTS.md')).toHaveLength(1);
  });

  it('.claude/skills and .github/skills as one folder get each skill once', () => {
    const links = { '.claude/skills': '../.github/skills' };
    const d = repo({ '.github/skills/mine/SKILL.md': 'mine\n' }, links);
    installFactory(base(d));
    writeFileSync(join(d, 'factory.yaml'), `${read(d, 'factory.yaml')}localHarnesses: [claude-code, copilot]\n`);
    const r = installFactory(base(d));
    const all = [...r.written, ...r.unchanged, ...r.skipped];
    expect(all.filter((p) => p === `.github/skills/${SKILL}`)).toHaveLength(1);
  });

  it('a client file at a factory skill path is kept with the local-edit warning', () => {
    const d = repo({ [`.agents/skills/${SKILL}`]: 'theirs\n' }, { '.claude/skills': '../.agents/skills' });
    const r = installFactory(base(d));
    expect(read(d, `.agents/skills/${SKILL}`)).toBe('theirs\n');
    expect(r.skipped).toEqual([`.agents/skills/${SKILL}`]);
    expect(r.warnings.join('\n')).toContain(`.agents/skills/${SKILL}: local edits detected`);
  });

  it('a normal install turned into the linked layout takes a newer skill text without a local-edit warning', () => {
    const d = repo();
    const core = mkdtempSync(join(tmp, 'core-'));
    cpSync(CORE, core, { recursive: true });
    installFactory({ ...base(d), coreDir: core });
    mkdirSync(join(d, '.agents'));
    renameSync(join(d, '.claude/skills'), join(d, '.agents/skills'));
    link(d, '.claude/skills', '../.agents/skills');
    writeFileSync(join(core, 'skills', SKILL), `${read(core, `skills/${SKILL}`)}\nmore\n`);
    const r = installFactory({ ...base(d), coreDir: core });
    expect(r.written).toContain(`.agents/skills/${SKILL}`);
    expect(r.skipped).toEqual([]);
    expect(r.warnings.join('\n')).not.toContain('local edits');
  });

  it('two factory files with different text on one real file stop the install, naming both', () => {
    const links = { '.claude/skills/factory-build': 'factory-plan' };
    const d = repo({ '.claude/skills/factory-plan/mine.md': 'm' }, links);
    const before = list(d);
    expect(() => installFactory(base(d))).toThrow(/\.claude\/skills\/factory-build\/SKILL\.md and \.claude\/skills\/factory-plan\/SKILL\.md/);
    expect(list(d)).toEqual(before);
  });

  /** .claude/skills reaching a real folder through `n` links. */
  const chain = (n: number): Record<string, string> => Object.fromEntries(Array.from({ length: n }, (_v, i) => [
    i === 0 ? '.claude/skills' : `.agents/l${i}`,
    i === n - 1 ? (i === 0 ? '../.agents/real' : 'real') : (i === 0 ? '../.agents/l1' : `l${i + 1}`),
  ]));

  it('follows 8 links and stops at 9', () => {
    const d = repo({ '.agents/real/x': 'x' }, chain(8));
    expect(installFactory(base(d)).written).toContain(`.agents/real/${SKILL}`);
    const e = repo({ '.agents/real/x': 'x' }, chain(9));
    expect(() => installFactory(base(e))).toThrow(/symlink/);
    expect(existsSync(join(e, 'factory.yaml'))).toBe(false);
  });

  it('validate-config passes on a linked layout', () => {
    const d = repo(
      { '.agents/skills/mine/SKILL.md': 'mine\n', 'CLAUDE.md': 'c\n', 'package.json': '{"scripts":{"test":"vitest run"}}', 'package-lock.json': '{}' },
      { '.claude/skills': '../.agents/skills', 'AGENTS.md': 'CLAUDE.md' },
    );
    installFactory(base(d));
    writeFileSync(join(d, 'factory.yaml'), read(d, 'factory.yaml').replace('reviewers: []', 'reviewers: [alice]'));
    const r = spawnSync(process.execPath, [cli, 'validate-config'], { cwd: d, encoding: 'utf8' });
    expect(r.status, r.stdout + r.stderr).toBe(0);
  });

  it('the local run sees a change behind the link as a protected change', async () => {
    const d = repo({ '.agents/skills/mine/SKILL.md': 'mine\n' }, { '.claude/skills': '../.agents/skills' });
    installFactory(base(d));
    const sig = () => protectedSig(async () => '', d, 'HEAD');
    const before = (await sig()).disk;
    expect(before.get('.claude/skills')).toBe('link:../.agents/skills');
    writeFileSync(join(d, `.agents/skills/${SKILL}`), 'changed\n');
    expect((await sig()).disk.get(`.agents/skills/${SKILL}`)).not.toBe(before.get(`.agents/skills/${SKILL}`));
  });
});

describe('installFactory: links that stop the install', () => {
  const outside = (): string => mkdtempSync(join(tmp, 'outside-'));
  const cases: [string, Record<string, string>, () => Record<string, string>, string[]][] = [
    ['cal.com: .claude/skills to ../agents/skills', { 'agents/skills/mine/SKILL.md': 'm' }, () => ({ '.claude/skills': '../agents/skills' }), ['.claude/skills', '../agents/skills']],
    ['an absolute target', { 'AGENTS.md': 'a' }, () => ({ 'CLAUDE.md': join(outside(), 'AGENTS.md') }), ['CLAUDE.md']],
    ['an absolute target inside the repository', {}, () => ({ '.claude/skills': '/tmp' }), ['.claude/skills', '/tmp']],
    ['../ out of the repository', {}, () => ({ 'CLAUDE.md': '../AGENTS.md' }), ['CLAUDE.md', '../AGENTS.md']],
    ['a dangling file link', {}, () => ({ 'CLAUDE.md': 'AGENTS.md' }), ['CLAUDE.md', 'AGENTS.md']],
    ['a dangling folder link', {}, () => ({ '.claude/skills': '../.agents/skills' }), ['.claude/skills', '../.agents/skills']],
    ['a loop', {}, () => ({ 'CLAUDE.md': 'AGENTS.md', 'AGENTS.md': 'CLAUDE.md' }), ['CLAUDE.md']],
    ['CLAUDE.md to README.md', { 'README.md': 'r' }, () => ({ 'CLAUDE.md': 'README.md' }), ['CLAUDE.md', 'README.md']],
    ['AGENTS.md to a folder', { 'CLAUDE.md/x': 'x' }, () => ({ 'AGENTS.md': 'CLAUDE.md' }), ['AGENTS.md']],
    ['.claude/skills to src/', { 'src/x': 'x' }, () => ({ '.claude/skills': '../src' }), ['.claude/skills', '../src']],
    ['through a folder an agent may change', { '.agents/skills/x': 'x' }, () => ({ '.claude/skills': '../docs/skills', 'docs/skills': '../.agents/skills' }), ['.claude/skills', 'docs/skills']],
    ['a target that goes through .. after a folder', { '.agents/skills/x': 'x', 'docs/x': 'x' }, () => ({ '.claude/skills': '../docs/../.agents/skills' }), ['.claude/skills']],
    ['a skill file to .claude/settings.json', { '.claude/settings.json': '{}' }, () => ({ '.claude/agents/reviewer.md': '../settings.json' }), ['.claude/agents/reviewer.md']],
    ['a skill file to a settings file of the client', { '.claude/settings.local.json': '{}' }, () => ({ '.claude/agents/reviewer.md': '../settings.local.json' }), ['.claude/agents/reviewer.md']],
    ['a skill file to a .MD file', { '.agents/R.MD': 'r' }, () => ({ '.claude/agents/reviewer.md': '../../.agents/R.MD' }), ['.claude/agents/reviewer.md']],
    ['.claude/settings.json linked', { '.claude/other.json': '{}' }, () => ({ '.claude/settings.json': 'other.json' }), ['.claude/settings.json', 'other.json']],
  ];

  it.each(cases)('%s', (_name, files, links, named) => {
    const l = links();
    const d = repo(files, l);
    const before = list(d);
    let message = '';
    try {
      installFactory(base(d));
    } catch (e) {
      message = (e as Error).message;
    }
    // The advice fits what is linked.
    const advice = named[0] === '.claude/settings.json' ? ['make .claude/settings.json a real file']
      : ['CLAUDE.md', 'AGENTS.md'].includes(named[0]!) ? ['one of CLAUDE.md, AGENTS.md or .github/copilot-instructions.md, or replace it with a real file']
        : ['.agents/skills', 'replace it with a real file or folder'];
    for (const part of [...named, 'symlink', ...advice]) expect(message).toContain(part);
    if (advice.length === 1) expect(message).not.toContain('.agents/skills');
    expect(list(d)).toEqual(before);
    for (const [p, text] of Object.entries(files)) expect(read(d, p)).toBe(text);
  });

  it('CLAUDE.md to factory.yaml', () => {
    const d = repo();
    installFactory(base(d));
    rmSync(join(d, 'CLAUDE.md'));
    link(d, 'CLAUDE.md', 'factory.yaml');
    const before = read(d, 'factory.yaml');
    expect(() => installFactory(base(d))).toThrow(/CLAUDE\.md points to factory\.yaml/);
    expect(read(d, 'factory.yaml')).toBe(before);
  });

  it('a linked .factory is refused as before', () => {
    const d = repo({ '.agents/x': 'x' }, { '.factory': '.agents' });
    expect(() => installFactory(base(d))).toThrow(/symlink/);
    expect(existsSync(join(d, 'factory.yaml'))).toBe(false);
  });
});
