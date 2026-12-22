import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, lstatSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'yaml';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { fullRunner, type FullRunner } from '../src/cli/runner.js';
import { installFactory } from '../src/install/install.js';
import { memberMain } from '../src/member/main.js';
import { SETTINGS } from '../src/settings/catalog.js';
import { FACTORY_VERSION } from '../src/version.js';
import { freshRegistry } from './helpers/fresh-fixture.js';

let root: string;
let cli: string;
let registry: string;
/** A project with the factory installed, not yet in git. */
let template: string;
const before = { ...process.env };

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'member-set-')));
  cli = join(root, 'factory.mjs');
  writeFileSync(cli, '// the factory of this test\n');
  registry = freshRegistry(root);
  template = join(root, 'template');
  mkdirSync(template);
  writeFileSync(join(template, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
  installFactory({ target: template, harness: 'claude-code', client: 'acme', owner: '@octo', cliPath: cli, registryPath: registry, defaultBranch: 'main' });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k];
  Object.assign(process.env, before);
  vi.restoreAllMocks();
});

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', ['-c', 'user.name=seed', '-c', 'user.email=seed@example.com', ...args], { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.replace(/\n$/, '');
}

const GH = `#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const dir = path.dirname(__dirname);
const args = process.argv.slice(2);
if (args[0] === 'auth') process.exit(0);
fs.appendFileSync(path.join(dir, 'calls'), args.join(' ').split('\\n')[0] + '\\n');
const mode = fs.existsSync(path.join(dir, 'mode.json')) ? JSON.parse(fs.readFileSync(path.join(dir, 'mode.json'))) : {};
const answer = (o, code = 0) => { process.exitCode = code; process.stdout.write(JSON.stringify(o)); };
(() => {
if (args[1] === '-i') return process.stdout.write('HTTP/2.0 200 OK\\r\\n' + (mode.scopes === undefined ? '' : 'X-Oauth-Scopes: ' + mode.scopes + '\\r\\n') + '\\r\\n{"login":"m"}');
const git = (...a) => spawnSync('git', ['--git-dir', path.join(dir, 'github/o/r.git'), ...a], { maxBuffer: 1 << 28 }).stdout;
const branch = mode.defaultBranch ?? 'main';
const rest = args[1].replace(/^repos\\/[^/]+\\/[^/]+\\/?/, '');
if (args.includes('-f')) {
  fs.writeFileSync(path.join(dir, 'posted.json'), JSON.stringify(Object.fromEntries(args.filter((a, i) => args[i - 1] === '-f').map((a) => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]))));
  if (mode.hang) { fs.writeFileSync(path.join(dir, 'hanging'), 'x'); return setInterval(() => {}, 1000); }
  if (mode.noPull) return answer({ message: 'Validation Failed', status: '422' }, 1);
  return answer({ number: 12, html_url: 'https://github.com/o/r/pull/12' });
}
if (rest === '') return answer({ default_branch: branch });
if (rest === 'branches/' + encodeURIComponent(branch)) return answer({ commit: { sha: git('rev-parse', 'refs/heads/' + branch).toString().trim() } });
if (rest.startsWith('pulls?state=open&head=')) return answer(mode.pulls ?? []);
if (rest.startsWith('pulls?')) return answer(mode.open ?? []);
let m = /^git\\/trees\\/([0-9a-f]+)$/.exec(rest);
if (m) return answer({ tree: git('ls-tree', m[1]).toString().split('\\n').filter(Boolean).map((l) => { const [head, name] = l.split('\\t'); const [mode, type, sha] = head.split(' '); return { path: name, mode, type, sha }; }) });
m = /^git\\/blobs\\/([0-9a-f]+)$/.exec(rest);
if (m) return answer({ encoding: 'base64', content: git('cat-file', 'blob', m[1]).toString('base64') });
answer({ message: 'Not Found', status: '404' }, 1);
})();
`;

interface Scene {
  dir: string;
  work: string;
  origin: string;
  temp: string;
  global: string;
  mode: (o: Record<string, unknown>) => void;
  calls: () => string;
  posted: () => { title: string; head: string; base: string; body: string };
  /** A file of a branch of GitHub. */
  show: (ref: string, path: string) => string;
  branches: () => string[];
}

/** The template, changed by `edit`, as the default branch of the stand-in GitHub, and a member's checkout of it. */
function scene(edit: (dir: string) => void = () => {}, branch = 'main'): Scene {
  const dir = mkdtempSync(join(root, 's-'));
  const work = join(dir, 'work');
  const bin = join(dir, 'bin');
  const temp = join(dir, 'tmp');
  const origin = join(dir, 'github', 'o', 'r.git');
  for (const d of [bin, temp, origin]) mkdirSync(d, { recursive: true });
  cpSync(template, work, { recursive: true });
  edit(work);
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  git(work, 'init', '-q', '-b', 'main');
  git(work, 'add', '-A', '-f');
  git(work, 'commit', '-qm', 'init');
  git(work, 'push', '-q', origin, `main:refs/heads/${branch}`);
  git(work, 'remote', 'add', 'origin', 'https://github.com/o/r.git');
  git(work, 'config', 'user.name', 'Mem Ber');
  git(work, 'config', 'user.email', 'member@example.com');
  writeFileSync(join(bin, 'gh'), GH);
  chmodSync(join(bin, 'gh'), 0o755);
  const global = join(dir, 'gitconfig');
  writeFileSync(global, '');
  Object.assign(process.env, { PATH: `${bin}:${before['PATH']}`, TMPDIR: temp, GIT_CONFIG_GLOBAL: global, GIT_CONFIG_SYSTEM: '/dev/null' });
  return {
    dir, work, origin, temp, global,
    mode: (o) => writeFileSync(join(dir, 'mode.json'), JSON.stringify(o)),
    calls: () => (existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8') : ''),
    posted: () => JSON.parse(readFileSync(join(dir, 'posted.json'), 'utf8')) as ReturnType<Scene['posted']>,
    show: (ref, path) => git(origin, 'show', `${ref}:${path}`),
    branches: () => git(origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n'),
  };
}

/** Every file of the checkout, .git included, with its content and mode. */
function snapshot(dir: string): string {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d).sort()) {
      const path = join(d, name);
      const st = lstatSync(path);
      if (st.isDirectory()) walk(path);
      else out.push(`${relative(dir, path)} ${st.mode} ${st.isSymbolicLink() ? readlinkSync(path) : createHash('sha256').update(readFileSync(path)).digest('hex')}`);
    }
  };
  walk(dir);
  return out.join('\n');
}

/** Runs `factory settings <args>`; the checkout must stay byte for byte and no temporary folder may remain. */
async function factory(s: Scene, args: string[], deps: { settingsRun?: FullRunner } = {}): Promise<{ code: number; out: string; err: string }> {
  const was = snapshot(s.work);
  let out = '';
  let err = '';
  const o = vi.spyOn(process.stdout, 'write').mockImplementation((x) => ((out += String(x)), true));
  const e = vi.spyOn(process.stderr, 'write').mockImplementation((x) => ((err += String(x)), true));
  const code = await memberMain(['settings', ...args], { cwd: s.work, host: pathToFileURL(join(s.dir, 'github')).href, cli, registry, ...deps });
  o.mockRestore();
  e.mockRestore();
  expect(snapshot(s.work), 'the checkout').toBe(was);
  expect(readdirSync(s.temp), 'temporary folders').toEqual([]);
  return { code, out, err };
}

const added = (s: Scene): string => s.branches().filter((b) => b !== 'main').join();
/** The files of the one commit of the new branch, and its changed lines. */
const changed = (s: Scene): string[] => git(s.origin, 'diff', '--name-only', 'main', added(s)).split('\n');
const lines = (s: Scene, path: string): string[] => git(s.origin, 'diff', '-U0', 'main', added(s), '--', path).split('\n').filter((l) => /^[-+](?![-+])/.test(l));
/** Refused: one line, nothing on GitHub. */
function refused(s: Scene, r: { code: number; err: string }, code: number, message: RegExp): void {
  expect(r.code, r.err).toBe(code);
  expect(r.err).toMatch(message);
  expect(added(s)).toBe('');
  expect(existsSync(join(s.dir, 'posted.json'))).toBe(false);
}

const WF = '.github/workflows/factory.yml';
const MANIFEST = '.factory/MANIFEST.json';

describe('factory settings set', () => {
  it('a model: one commit of one line, a branch and a pull request', async () => {
    const s = scene();
    const r = await factory(s, ['set', 'model', 'claude-sonnet-5-6']);
    expect(r, r.err).toMatchObject({ code: 0, err: '' });
    expect(r.out).toBe('model: not set -> "claude-sonnet-5-6"\nOpened pull request #12: https://github.com/o/r/pull/12\nThe change applies after you merge it into main.\n');
    const branch = added(s);
    expect(branch).toMatch(/^factory-settings\/model-[0-9a-f]{8}$/);
    expect(changed(s)).toEqual(['factory.yaml']);
    expect(lines(s, 'factory.yaml')).toEqual(['+model: "claude-sonnet-5-6"'.replaceAll('"', '')]);
    expect(git(s.origin, 'rev-list', '--count', `main..${branch}`)).toBe('1');
    expect(git(s.origin, 'log', '-1', '--format=%an <%ae> %cn <%ce>', branch)).toBe('Mem Ber <member@example.com> Mem Ber <member@example.com>');
    expect(s.posted()).toMatchObject({ title: 'factory: set model', head: branch, base: 'main' });
    expect(s.posted().body).toBe([
      '`factory settings set` changes `factory.yaml`.', '',
      '- `model`: The model every agent uses, unless a setting below names another.', '  - Old: `not set`', '  - New: `"claude-sonnet-5-6"`', '',
      'The workflow was not written again: this change needs only `factory.yaml`.',
    ].join('\n'));
    expect(s.calls()).not.toContain('api -i user');
  });

  it('the same change again finds its pull request; a change back gets another branch', async () => {
    const s = scene();
    await factory(s, ['set', 'model', 'claude-sonnet-5-6']);
    const branch = added(s);
    s.mode({ pulls: [{ number: 12, html_url: 'https://github.com/o/r/pull/12' }] });
    const again = await factory(s, ['set', 'model', 'claude-sonnet-5-6']);
    expect(again.out).toBe('Pull request #12 is already open for this change: https://github.com/o/r/pull/12\n');
    expect(s.calls()).toContain(`pulls?state=open&head=o:${branch}`);
    // Merged, then changed back: the base is another commit, so another branch.
    git(s.origin, 'update-ref', 'refs/heads/main', branch);
    git(s.origin, 'update-ref', '-d', `refs/heads/${branch}`);
    s.mode({});
    await factory(s, ['unset', 'model']);
    expect(added(s)).toMatch(/^factory-settings\/model-/);
    expect(added(s)).not.toBe(branch);
    expect(s.posted().title).toBe('factory: unset model');
  });

  it('a command: the workflow and the manifest are in the same pull request, and their versions stay', async () => {
    const s = scene();
    s.mode({ scopes: 'repo, workflow', open: [{ head: { ref: 'factory/issue-1' } }] });
    const r = await factory(s, ['set', 'stack.testCommand', 'pnpm test']);
    expect(r.code, r.err).toBe(0);
    expect(changed(s).sort()).toEqual([MANIFEST, WF, 'factory.yaml'].sort());
    expect(s.show(added(s), WF)).toContain('pnpm test');
    const manifest = JSON.parse(s.show(added(s), MANIFEST)) as { factoryVersion: string; cliSha256: string };
    expect(manifest.factoryVersion).toBe(FACTORY_VERSION);
    expect(manifest.cliSha256).toBe(JSON.parse(s.show('main', MANIFEST)).cliSha256);
    expect(s.posted().body.split('\n')[0]).toBe('**This can lower a protection:** `stack.testCommand`');
    expect(s.posted().body).toContain(`The workflow and the factory files were written again with factory ${FACTORY_VERSION}. Files in this pull request: \`factory.yaml\`, `);
    expect(s.posted().body).toContain('Factory changes are open: after you merge this, update their branches from the default branch.');
    expect(s.calls()).toContain('api -i user');
  });

  it('says nothing about open changes when there are none', async () => {
    const s = scene();
    await factory(s, ['set', 'stack.testCommand', 'pnpm test']);
    expect(s.posted().body).not.toContain('are open');
  });

  it('two settings make one commit and one pull request, also when only the pair is valid', async () => {
    const s = scene();
    refused(s, await factory(s, ['set', 'agents[0].auth', 'openrouter-key']), 1, /factory\.yaml would not be valid.*anthropic/);
    const r = await factory(s, ['set', 'agents[0].auth', 'openrouter-key', 'agents[0].model', 'anthropic/claude-sonnet-5-6']);
    expect(r.code, r.err).toBe(0);
    expect(added(s)).toMatch(/^factory-settings\/agents-0-auth-agents-0-model-[0-9a-f]{8}$/);
    expect(git(s.origin, 'rev-list', '--count', `main..${added(s)}`)).toBe('1');
    expect(s.posted().body).toContain('**This can lower a protection:** `agents[0].auth`\n');
  });

  it('safe is on exactly these settings, and on no new one', () => {
    expect(SETTINGS.filter((x) => x.safe === true).map((x) => x.path).sort()).toEqual(['agents[].model', 'ci.waitMinutes', 'client', 'localModel', 'model', 'stack.testRetries']);
  });

  it('masks a password in the old value', async () => {
    const s = scene((d) => writeFileSync(join(d, 'factory.yaml'), readFileSync(join(d, 'factory.yaml'), 'utf8').replace(/command: 'echo.*'/, 'command: deploy --token hunter22')));
    const r = await factory(s, ['set', 'deploy.command', 'node deploy.mjs']);
    expect(r.code, r.err).toBe(0);
    expect(r.out + s.posted().body).not.toContain('hunter22');
    expect(s.posted().body).toContain('Old: `"deploy --token ***"`');
  });

  it('warns about a model setting that does not reach, also in the body', async () => {
    const s = scene((d) => writeFileSync(join(d, 'factory.yaml'), readFileSync(join(d, 'factory.yaml'), 'utf8').replace('    auth: anthropic-key\n', '    auth: anthropic-key\n    model: claude-haiku-5-5\n')));
    const r = await factory(s, ['set', 'model', 'claude-sonnet-5-6']);
    expect(r.err).toContain('warning: model: claude-sonnet-5-6 does not reach CI: agents[0].model is claude-haiku-5-5');
    expect(s.posted().body).toContain('Warnings:\n\n```\nmodel: claude-sonnet-5-6 does not reach CI');
  });

  it.each([
    [['set', 'nothing', 'x'], 2, /there is no setting `nothing`; did you mean \S+, \S+ or \S+\?/],
    [['set', 'modle', 'x'], 2, /did you mean model, /],
    [['set', 'model'], 2, /model has no value/],
    [['set', 'model', 'a', 'model', 'b'], 2, /name model once/],
    [['set', 'reviewers', '[a'], 2, /the value of reviewers is not valid YAML/],
    [['set'], 2, /usage: factory settings set/],
    [['set', 'model', 'x', '--replace', 'README.md'], 2, /--replace takes one of/],
    [['set', 'deploy.command', 'deploy --token ghp_abcdefghijklmnopqrstuvwxyz123456'], 1, /looks like a secret/],
  ] as const)('refuses %j before anything is read', async (args, code, message) => {
    const s = scene();
    const r = await factory(s, [...args]);
    refused(s, r, code, message);
    expect(r.err).not.toContain('ghp_');
    expect(s.calls()).toBe('');
  });

  it('refuses without the workflow permission when a workflow file will change', async () => {
    const s = scene();
    s.mode({ scopes: 'repo, read:org' });
    const r = await factory(s, ['set', 'stack.testCommand', 'pnpm test']);
    refused(s, r, 1, /^your GitHub login may not change workflow files: run `gh auth refresh -s workflow`/);
    expect((await factory(s, ['set', 'model', 'claude-sonnet-5-6'])).code).toBe(0);
  });

  it('a push refused for the workflow permission says the same', async () => {
    const s = scene();
    const run: FullRunner = async (cmd, args, env) => (cmd === 'git' && args.includes('push')
      ? { stdout: "!\tHEAD:refs/heads/x\t[remote rejected] (refusing to allow an OAuth App to create or update workflow `a.yml` without `workflow` scope)\n", stderr: '', exitCode: 1 }
      : fullRunner(cmd, args, env));
    refused(s, await factory(s, ['set', 'stack.testCommand', 'pnpm test'], { settingsRun: run }), 1, /gh auth refresh -s workflow/);
  });

  it('a release that is too old to install says to update', async () => {
    const s = scene();
    const old = join(s.dir, 'third-party.json');
    writeFileSync(old, readFileSync(registry, 'utf8').replace(/"reviewedAt":"[^"]+"/g, '"reviewedAt":"2020-01-01"'));
    let err = '';
    vi.spyOn(process.stderr, 'write').mockImplementation((x) => ((err += String(x)), true));
    const code = await memberMain(['settings', 'set', 'stack.testCommand', 'pnpm test'], { cwd: s.work, host: pathToFileURL(join(s.dir, 'github')).href, cli, registry: old });
    refused(s, { code, err }, 1, /too old to write the workflow: run `factory update`/);
    expect(readdirSync(s.temp)).toEqual([]);
  });

  it('refuses a factory.yaml that is a link', async () => {
    const s = scene((d) => {
      cpSync(join(d, 'factory.yaml'), join(d, 'real.yaml'));
      rmSync(join(d, 'factory.yaml'));
      symlinkSync('real.yaml', join(d, 'factory.yaml'));
    });
    refused(s, await factory(s, ['set', 'model', 'claude-sonnet-5-6']), 1, /no factory\.yaml file .*link/);
  });

  it('refuses the value it already has', async () => {
    const s = scene();
    const r = await factory(s, ['set', 'deploy.timeoutSeconds', '600']);
    expect(r).toEqual({ code: 0, out: 'nothing to change: deploy.timeoutSeconds is 600\n', err: '' });
    expect((await factory(s, ['unset', 'model'])).out).toBe('nothing to change: model is not set\n');
    expect(added(s)).toBe('');
  });

  it('refuses new problems only, not those the file had', async () => {
    // The installed file has no reviewer yet, which validate-config refuses.
    const s = scene();
    refused(s, await factory(s, ['set', 'stack.testCommand', 'factory-test-command-not-set']), 1, /would not be valid/);
    refused(s, await factory(s, ['set', 'ci.waitMinutes', '99']), 1, /would not be valid.*ci\.waitMinutes/);
    refused(s, await factory(s, ['unset', 'client']), 1, /would not be valid.*client/);
  });

  it.each([WF, '.factory/prelude.sh', '.factory/factory.mjs'])('shows an edited %s and takes --replace', async (file) => {
    const s = scene((d) => writeFileSync(join(d, file), `${readFileSync(join(d, file), 'utf8')}${Array.from({ length: 80 }, (_, i) => `# mine ${i}`).join('\n')}\n`));
    const r = await factory(s, ['set', 'stack.testCommand', 'pnpm test']);
    refused(s, r, 1, /edited by hand/);
    expect(r.err).toContain('-# mine 0\n');
    expect(r.err).toContain(`--replace ${file}`);
    expect(r.err).toMatch(/\(\d+ more lines\)\n/);
    expect(r.err.trim().split('\n').length).toBeLessThanOrEqual(62);
    const ok = await factory(s, ['set', 'stack.testCommand', 'pnpm test', '--replace', file]);
    expect(ok.code, ok.err).toBe(0);
    expect(s.show(added(s), file)).not.toContain('# mine');
    // Without a render there is nothing to replace.
    expect((await factory(s, ['set', 'model', 'x', '--replace', file])).code).toBe(2);
  });

  it('--dry-run prints the diff and opens nothing', async () => {
    const s = scene();
    s.mode({ scopes: 'repo' });
    const r = await factory(s, ['set', 'stack.testCommand', 'pnpm test', '--dry-run']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('+  testCommand: pnpm test');
    expect(r.out).toContain(`+++ b/${WF}`);
    expect(r.out).toContain('--dry-run: nothing was pushed');
    expect(added(s)).toBe('');
    expect(existsSync(join(s.dir, 'posted.json'))).toBe(false);
  });

  it('runs no hook, and keeps ignored files and line endings, with the member\'s global git settings', async () => {
    const s = scene();
    const hooks = join(s.dir, 'hooks');
    mkdirSync(hooks);
    for (const h of ['pre-commit', 'commit-msg', 'post-checkout', 'pre-push', 'post-commit']) {
      writeFileSync(join(hooks, h), `#!/bin/sh\ntouch ${join(s.dir, 'hook-ran')}\n`);
      chmodSync(join(hooks, h), 0o755);
    }
    writeFileSync(join(s.dir, 'ignore'), '.claude/\n.github/\nfactory.yaml\n.factory/\n');
    writeFileSync(s.global, `[core]\n\thooksPath = ${hooks}\n\texcludesFile = ${join(s.dir, 'ignore')}\n\tautocrlf = true\n`);
    const r = await factory(s, ['set', 'advisor.model', 'claude-sonnet-5-6', 'stack.testCommand', 'pnpm test']);
    expect(r.code, r.err).toBe(0);
    expect(existsSync(join(s.dir, 'hook-ran'))).toBe(false);
    expect(changed(s).sort()).toEqual(['.claude/settings.json', MANIFEST, WF, 'factory.yaml'].sort());
    expect(git(s.origin, 'cat-file', 'blob', `${added(s)}:factory.yaml`)).not.toContain('\r');
  });

  it('pushes nothing when the commit cannot be signed', async () => {
    const s = scene();
    writeFileSync(s.global, '[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = false\n');
    refused(s, await factory(s, ['set', 'model', 'claude-sonnet-5-6']), 1, /^could not commit, so nothing was pushed: .+\n$/);
  });

  it.each(['insteadOf', 'pushInsteadOf'])('refuses git settings that change the address (%s)', async (key) => {
    const s = scene();
    writeFileSync(s.global, `[url "file:///elsewhere/"]\n\t${key} = ${pathToFileURL(join(s.dir, 'github')).href}/\n`);
    refused(s, await factory(s, ['set', 'model', 'claude-sonnet-5-6']), 1, /your git settings change the address/);
  });

  it('gives a branch name, a value and a title with odd characters to git, gh and the body as text', async () => {
    const s = scene((d) => writeFileSync(join(d, 'factory.yaml'), readFileSync(join(d, 'factory.yaml'), 'utf8').replace('"main"', JSON.stringify('x`$(y)'))), 'x`$(y)');
    s.mode({ defaultBranch: 'x`$(y)' });
    const r = await factory(s, ['set', 'client', '-a ``b`` $(touch pwned)\n@someone']);
    expect(r.code, r.err).toBe(0);
    expect(s.posted().base).toBe('x`$(y)');
    expect(s.posted().body).toContain('  - New: ```"-a ``b`` $(touch pwned)@someone"```');
    expect(parse(s.show(s.posted().head, 'factory.yaml')).client).toBe('-a ``b`` $(touch pwned)\n@someone');
    for (const d of [s.work, s.dir, process.cwd()]) expect(existsSync(join(d, 'pwned'))).toBe(false);
  });

  it('names the branch and the command when the pull request cannot be opened', async () => {
    const s = scene();
    s.mode({ noPull: true });
    const r = await factory(s, ['set', 'model', 'claude-sonnet-5-6']);
    expect(r.code).toBe(1);
    expect(r.err).toContain(`the branch ${added(s)} is on GitHub, but the pull request was not opened (Validation Failed): open it with \`gh pr create --repo o/r --base main --head ${added(s)} --fill\``);
    expect(git(s.origin, 'log', '-1', '--format=%B', added(s))).toContain('factory: set model\n\n`factory settings set`');
    // Again, without a pull request: the branch is there with another commit.
    await new Promise((done) => setTimeout(done, 1100));
    s.mode({});
    const again = await factory(s, ['set', 'model', 'claude-sonnet-5-6']);
    expect(again.code).toBe(1);
    expect(again.err).toContain('is already on GitHub with other commits');
  });

  it('reads the project again once when the default branch moved', async () => {
    const s = scene();
    const move = (): void => {
      writeFileSync(join(s.dir, 'other'), 'x');
      const clone = mkdtempSync(join(s.dir, 'c-'));
      git(s.dir, 'clone', '-q', s.origin, clone);
      writeFileSync(join(clone, `moved-${Date.now()}`), 'x');
      git(clone, 'add', '-A');
      git(clone, 'commit', '-qm', 'moved');
      git(clone, 'push', '-q', 'origin', 'main');
    };
    let moves = 1;
    const run: FullRunner = async (cmd, args, env) => {
      if (cmd === 'git' && args.includes('clone') && moves-- > 0) move();
      return fullRunner(cmd, args, env);
    };
    const r = await factory(s, ['set', 'model', 'claude-sonnet-5-6'], { settingsRun: run });
    expect(r.code, r.err).toBe(0);
    expect(git(s.origin, 'rev-parse', `${added(s)}^`)).toBe(git(s.origin, 'rev-parse', 'main'));
    moves = 5;
    const keeps = await factory(s, ['set', 'ci.waitMinutes', '5'], { settingsRun: run });
    expect(keeps.err).toContain('the default branch changed while this ran, twice');
  });

  it.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)('%s removes the temporary folder', async (signal) => {
    const s = scene();
    s.mode({ hang: true });
    const script = join(s.dir, 'run.mjs');
    writeFileSync(script, `import { memberMain } from ${JSON.stringify(pathToFileURL(resolve('src/member/main.ts')).href)};
await memberMain(['settings', 'set', 'model', 'claude-sonnet-5-6'], ${JSON.stringify({ cwd: s.work, host: pathToFileURL(join(s.dir, 'github')).href, cli, registry })});
`);
    const child = spawn(process.execPath, ['--import', pathToFileURL(resolve('node_modules/tsx/dist/loader.mjs')).href, script], { env: process.env, stdio: 'ignore', detached: true });
    const closed = new Promise<number | null>((done) => child.on('close', done));
    try {
      await vi.waitFor(() => expect(existsSync(join(s.dir, 'hanging'))).toBe(true), { timeout: 30_000, interval: 50 });
      expect(readdirSync(s.temp).filter((f) => f.startsWith('factory-member-'))).toHaveLength(1);
      process.kill(child.pid!, signal);
      expect(await closed).toBe({ SIGINT: 130, SIGTERM: 143, SIGHUP: 129 }[signal]);
      expect(readdirSync(s.temp).filter((f) => f.startsWith('factory-member-'))).toEqual([]);
    } finally {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        /* gone */
      }
    }
  }, 60_000);
});

describe('factory settings set in a project of another factory', () => {
  const as = (version: string, hash = 'f'.repeat(64)) => (d: string): void => {
    const path = join(d, MANIFEST);
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), factoryVersion: version, cliSha256: hash }));
  };

  it('goes on when factory.mjs is the same file, whatever the number', async () => {
    const hash = createHash('sha256').update('// the factory of this test\n').digest('hex');
    const s = scene(as('9.0.0', hash));
    expect((await factory(s, ['set', 'model', 'claude-sonnet-5-6'])).code).toBe(0);
  });

  it('for 1.1.0 changes factory.yaml only', async () => {
    const s = scene(as('1.1.0'));
    refused(s, await factory(s, ['set', 'stack.testCommand', 'pnpm test']), 1, /o\/r has factory 1\.1\.0, and this change needs more than factory\.yaml: run `factory update` first/);
    refused(s, await factory(s, ['set', 'advisor.enabled', 'false']), 1, /run `factory update` first/);
    const r = await factory(s, ['set', 'model', 'claude-sonnet-5-6']);
    expect(r.code, r.err).toBe(0);
    expect(changed(s)).toEqual(['factory.yaml']);
  });

  it.each(['1.0.0', '1.0.9'])('asks for an update first below 1.1.0 (%s)', async (v) => {
    const s = scene(as(v));
    refused(s, await factory(s, ['set', 'model', 'claude-sonnet-5-6']), 1, /another build of factory .*run `factory update` first/);
  });

  it('names the release of a newer project', async () => {
    const s = scene(as('1.3.0'));
    refused(s, await factory(s, ['set', 'model', 'claude-sonnet-5-6']), 1, /o\/r has factory 1\.3\.0 and yours is .*npm install -g \S+v1\.3\.0\/factory-1\.3\.0\.tgz/);
  });

  it('refuses a project without an install', async () => {
    const s = scene((d) => rmSync(join(d, MANIFEST)));
    refused(s, await factory(s, ['set', 'model', 'claude-sonnet-5-6']), 1, /no readable \.factory\/MANIFEST\.json/);
  });
});
