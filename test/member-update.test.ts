import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { fullRunner, type FullRunner } from '../src/cli/runner.js';
import { installFactory } from '../src/install/install.js';
import { memberMain } from '../src/member/main.js';
import { whatIsNew } from '../src/member/update.js';
import { FACTORY_VERSION } from '../src/version.js';
import { freshRegistry } from './helpers/fresh-fixture.js';

const WF = '.github/workflows/factory.yml';
const MANIFEST = '.factory/MANIFEST.json';
const CLI = '.factory/factory.mjs';
const PRELUDE = '.factory/prelude.sh';
const SKILL = '.claude/skills/factory-intake/SKILL.md';
const [major, minor] = FACTORY_VERSION.split('.').map(Number) as [number, number];
/** A release that is newer than this program. */
const NEXT = `${major}.${minor + 1}.0`;

let root: string;
let cli: string;
let registry: string;
/** A project with this factory installed and a valid factory.yaml, not yet in git. */
let template: string;
const before = { ...process.env };

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'member-update-')));
  cli = join(root, 'factory.mjs');
  writeFileSync(cli, '// the factory of this test\n');
  registry = freshRegistry(root);
  template = join(root, 'template');
  mkdirSync(template);
  writeFileSync(join(template, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
  const install = (): void => void installFactory({ target: template, harness: 'claude-code', client: 'acme', owner: '@octo', cliPath: cli, registryPath: registry, defaultBranch: 'main' });
  install();
  const yaml = join(template, 'factory.yaml');
  writeFileSync(yaml, readFileSync(yaml, 'utf8').replace('reviewers: []', 'reviewers: [alice]'));
  install();
});
afterAll(() => rmSync(root, { recursive: true, force: true }), 60_000);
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

/** A gh with a project `o/r` in a local repository, and releases served from a folder; `mode.json` changes it. */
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
const missing = () => answer({ message: 'Not Found', status: '404' }, 1);
(() => {
if (args[0] === 'attestation') return args[2] === '--help' ? process.stdout.write('--repo --signer-workflow --source-ref --deny-self-hosted-runners') : undefined;
if (args[0] === 'release') {
  const from = path.join(dir, 'releases', args[2]);
  const to = args[args.indexOf('--dir') + 1];
  for (const name of args.filter((a, i) => args[i - 1] === '--pattern')) fs.copyFileSync(path.join(from, name), path.join(to, name));
  return;
}
if (args[1] === '-i') return process.stdout.write('HTTP/2.0 200 OK\\r\\n' + (mode.scopes === undefined ? '' : 'X-Oauth-Scopes: ' + mode.scopes + '\\r\\n') + '\\r\\n{"login":"m"}');
if (args[1].startsWith('repos/iAveshh/')) {
  if (mode.noReleases) return missing();
  if (args[1].includes('/releases?')) return answer(mode.list ?? []);
  const tag = /releases\\/tags\\/(.+)$/.exec(args[1]);
  return tag && fs.existsSync(path.join(dir, 'releases', tag[1])) ? answer({ tag_name: tag[1] }) : missing();
}
const git = (...a) => spawnSync('git', ['--git-dir', path.join(dir, 'github/o/r.git'), ...a], { maxBuffer: 1 << 28 });
const branch = mode.defaultBranch ?? 'main';
const rest = args[1].replace(/^repos\\/[^/]+\\/[^/]+\\/?/, '');
if (args.includes('-f')) {
  fs.writeFileSync(path.join(dir, 'posted.json'), JSON.stringify(Object.fromEntries(args.filter((a, i) => args[i - 1] === '-f').map((a) => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]))));
  return answer({ number: 40, html_url: 'https://github.com/o/r/pull/40' });
}
if (rest === '') return answer({ default_branch: branch });
if (rest.startsWith('branches/')) {
  const at = git('rev-parse', '--verify', '-q', 'refs/heads/' + decodeURIComponent(rest.slice(9)));
  return at.status === 0 ? answer({ commit: { sha: at.stdout.toString().trim() } }) : missing();
}
if (rest.startsWith('pulls?state=open&head=')) return answer(mode.pulls ?? []);
if (rest.startsWith('pulls?')) return answer(mode.open ?? []);
if (rest.startsWith('actions/runs?status=')) return answer({ workflow_runs: (mode.runs ?? {})[/status=(\\w+)/.exec(rest)[1]] ?? [] });
let m = /^git\\/trees\\/([0-9a-f]+)$/.exec(rest);
if (m) return answer({ tree: git('ls-tree', m[1]).stdout.toString().split('\\n').filter(Boolean).map((l) => { const [head, name] = l.split('\\t'); const [mode, type, sha] = head.split(' '); return { path: name, mode, type, sha }; }) });
m = /^git\\/blobs\\/([0-9a-f]+)$/.exec(rest);
if (m) return answer({ encoding: 'base64', content: git('cat-file', 'blob', m[1]).stdout.toString('base64') });
missing();
})();
`;

const NOTES: Record<string, string> = {
  '1.1.0': '- The first numbered release.\n\n### Needs your attention\n\n- Old advice of 1.1.0.\n',
  '1.2.0': '- `factory update` moves a project to a newer version.\n\n### Needs your attention\n\n- Let factory runs that are going finish before you merge.\n',
  [NEXT]: '- Something newer.\n\n### Needs your attention\n\n- Read about the newer thing.\n',
};
const listed = (...versions: string[]): unknown[] => versions.map((v) => ({ tag_name: `v${v}`, body: NOTES[v], draft: false, prerelease: false }));

interface Scene {
  dir: string;
  work: string;
  origin: string;
  temp: string;
  mode: (o: Record<string, unknown>) => void;
  calls: () => string;
  posted: () => { title: string; head: string; base: string; body: string };
  show: (ref: string, path: string) => string;
  branches: () => string[];
}

type Edit = (dir: string) => void;

/** The template, changed by `edits`, as the default branch of the stand-in GitHub, and a member's checkout of it. */
function scene(...edits: Edit[]): Scene {
  const dir = mkdtempSync(join(root, 's-'));
  const work = join(dir, 'work');
  const bin = join(dir, 'bin');
  const temp = join(dir, 'tmp');
  const origin = join(dir, 'github', 'o', 'r.git');
  for (const d of [bin, temp, origin]) mkdirSync(d, { recursive: true });
  cpSync(template, work, { recursive: true });
  for (const edit of edits) edit(work);
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  git(work, 'init', '-q', '-b', 'main');
  git(work, 'add', '-A', '-f');
  git(work, 'commit', '-qm', 'init');
  git(work, 'push', '-q', origin, 'main');
  git(work, 'remote', 'add', 'origin', 'https://github.com/o/r.git');
  git(work, 'config', 'user.name', 'Mem Ber');
  git(work, 'config', 'user.email', 'member@example.com');
  writeFileSync(join(bin, 'gh'), GH);
  chmodSync(join(bin, 'gh'), 0o755);
  writeFileSync(join(dir, 'mode.json'), JSON.stringify({ list: listed('1.2.0', '1.1.0') }));
  Object.assign(process.env, { PATH: `${bin}:${before['PATH']}`, TMPDIR: temp, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' });
  delete process.env['FACTORY_HANDED_OVER'];
  return {
    dir, work, origin, temp,
    mode: (o) => writeFileSync(join(dir, 'mode.json'), JSON.stringify({ list: listed('1.2.0', '1.1.0'), ...o })),
    calls: () => (existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8') : ''),
    posted: () => JSON.parse(readFileSync(join(dir, 'posted.json'), 'utf8')) as ReturnType<Scene['posted']>,
    show: (ref, path) => git(origin, 'show', `${ref}:${path}`),
    branches: () => git(origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n'),
  };
}

const read = (d: string, file: string): string => readFileSync(join(d, file), 'utf8');
const swap = (file: string, from: string | RegExp, to: string): Edit => (d) => {
  const is = read(d, file).replace(from, to);
  expect(is, `${file}: ${from}`).not.toBe(read(d, file));
  writeFileSync(join(d, file), is);
};
const append = (file: string, text: string): Edit => (d) => writeFileSync(join(d, file), read(d, file) + text);
const manifest = (change: (m: Record<string, any>) => void): Edit => (d) => {
  const m = JSON.parse(read(d, MANIFEST)) as Record<string, any>;
  change(m);
  writeFileSync(join(d, MANIFEST), JSON.stringify(m, null, 2));
};
const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
/** As an install of an older release left it: another factory.mjs and workflow, recorded in the manifest. */
const older = (version: string): Edit => (d) => {
  writeFileSync(join(d, CLI), `// factory ${version}\n`);
  writeFileSync(join(d, WF), `${read(d, WF)}# from ${version}\n`);
  manifest((m) => {
    m['factoryVersion'] = version;
    m['cliSha256'] = sha256(read(d, CLI));
    m['files'][WF] = sha256(read(d, WF));
  })(d);
};

/** Every file of the checkout, with its content. */
function snapshot(dir: string): string {
  return (readdirSync(dir, { recursive: true, withFileTypes: true }) as import('node:fs').Dirent[])
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name))
    .sort()
    .map((p) => `${relative(dir, p)} ${sha256(readFileSync(p, 'latin1'))}`)
    .join('\n');
}

interface Ran { code: number; out: string; err: string; asked: string[] }

/** Runs `factory update <args>`; the checkout must stay as it was and no temporary folder may remain. */
async function update(s: Scene, args: string[] = [], o: { ask?: boolean; registry?: string } = {}): Promise<Ran> {
  const was = snapshot(s.work);
  let out = '';
  let err = '';
  const asked: string[] = [];
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((x) => ((out += String(x)), true));
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((x) => ((err += String(x)), true));
  const ask = async (q: string): Promise<boolean | undefined> => (asked.push(q), o.ask);
  const code = await memberMain(['update', ...args], { cwd: s.work, host: pathToFileURL(join(s.dir, 'github')).href, cli, registry: o.registry ?? registry, ask });
  stdout.mockRestore();
  stderr.mockRestore();
  expect(snapshot(s.work), 'the checkout').toBe(was);
  expect(readdirSync(s.temp), 'temporary folders').toEqual([]);
  return { code, out, err, asked };
}

const BRANCH = `factory-update/${FACTORY_VERSION}`;
const changed = (s: Scene): string[] => git(s.origin, 'diff', '--name-only', 'main', BRANCH).split('\n');
function refused(s: Scene, r: Ran, code: number, message: RegExp): void {
  expect(r.code, r.err).toBe(code);
  expect(r.err).toMatch(message);
  expect(s.branches()).toEqual(['main']);
  expect(existsSync(join(s.dir, 'posted.json'))).toBe(false);
}

describe('factory update, in the version of this program', () => {
  it('a project of 1.1.0: no download, one commit, one branch, one pull request', async () => {
    const s = scene(older('1.1.0'));
    const r = await update(s);
    expect(r, r.err).toMatchObject({ code: 0, asked: [] });
    expect(r.out).toBe([
      `o/r: factory 1.1.0 -> ${FACTORY_VERSION}`,
      '',
      'What is new:',
      `  ${FACTORY_VERSION}:`,
      '  - `factory update` moves a project to a newer version.',
      '',
      'Needs your attention:',
      `  ${FACTORY_VERSION}:`,
      '  - Let factory runs that are going finish before you merge.',
      '',
      'Opened pull request #40: https://github.com/o/r/pull/40',
      'Nothing changes until you merge it into main. Read it first.',
      '',
    ].join('\n'));
    expect(s.calls()).not.toContain('release download');
    expect(s.calls()).toContain('api -i user');
    expect(changed(s)).toEqual([MANIFEST, CLI, WF]);
    expect(git(s.origin, 'rev-list', '--count', `main..${BRANCH}`)).toBe('1');
    expect(git(s.origin, 'log', '-1', '--format=%an <%ae>', BRANCH)).toBe('Mem Ber <member@example.com>');
    expect(JSON.parse(s.show(BRANCH, MANIFEST))).toMatchObject({ factoryVersion: FACTORY_VERSION, owner: '@octo' });
    expect(s.posted()).toMatchObject({ title: `factory: update to ${FACTORY_VERSION}`, head: BRANCH, base: 'main' });
    expect(s.posted().body).toBe([
      '**Read "Needs your attention" below before you merge.**',
      '',
      `This moves the project from factory \`1.1.0\` to factory \`${FACTORY_VERSION}\`. \`factory update\` wrote it. Nothing changes until you merge it.`,
      '',
      '## Needs your attention',
      '',
      '```text',
      `${FACTORY_VERSION}:`,
      '- Let factory runs that are going finish before you merge.',
      '```',
      '',
      '## What is new',
      '',
      '```text',
      `${FACTORY_VERSION}:`,
      '- `factory update` moves a project to a newer version.',
      '```',
      '',
      '## Files in this pull request',
      '',
      `- \`${WF}\``,
      `- \`${CLI}\``,
      `- \`${MANIFEST}\``,
      '',
      '## After the merge',
      '',
      '- Run `factory check`: it lists anything that is still missing.',
    ].join('\n'));
  });

  it('a project of 1.0.0: the owner and the pins come from CODEOWNERS and the workflow', async () => {
    const mine = 'a'.repeat(40);
    const s = scene(swap(WF, /(uses: actions\/checkout@)[0-9a-f]{40}/g, `$1${mine}`), older('1.0.0'), manifest((m) => {
      delete m['owner'];
      delete m['pins'];
      delete m['writtenPins'];
    }));
    s.mode({ list: listed('1.2.0', '1.1.0') });
    const r = await update(s);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain(`o/r: factory 1.0.0 -> ${FACTORY_VERSION}\n`);
    // Every version in between, newest first.
    expect(r.out).toContain('  - Old advice of 1.1.0.\n');
    expect(r.out.indexOf('1.2.0:')).toBeLessThan(r.out.indexOf('1.1.0:'));
    expect(JSON.parse(s.show(BRANCH, MANIFEST))).toMatchObject({ owner: '@octo' });
    expect(s.show(BRANCH, WF)).toContain(`actions/checkout@${mine}`);
    expect(changed(s)).not.toContain('.github/CODEOWNERS');
    // The installer's own options are put in terms a member can run.
    expect(r.err).toContain(`the pinned version of actions/checkout (${mine}) was kept; in a clone: factory install --target . --pins shipped takes the reviewed ones`);
    expect(s.posted().body).toContain('factory install --target . --pins shipped takes the reviewed ones');
  });

  it('when the owner cannot be told, prints the question and --owner, and passes --owner on', async () => {
    const s = scene(older('1.0.0'), manifest((m) => delete m['owner']), swap('.github/CODEOWNERS', '/factory.yaml @octo', '/factory.yaml @other'));
    refused(s, await update(s), 1, /names more than one owner.*pass --owner/);
    const r = await update(s, ['--owner', '@octo/team']);
    expect(r.code, r.err).toBe(0);
    expect(s.show(BRANCH, '.github/CODEOWNERS')).toContain('/factory.yaml @octo/team');
  });

  it('with no owner anywhere, says how to give one', async () => {
    const s = scene(older('1.1.0'), manifest((m) => delete m['owner']), (d) => rmSync(join(d, '.github/CODEOWNERS')));
    const r = await update(s);
    expect(r.code, r.err).toBe(0);
    expect(r.err).toContain('no owner is known (--owner <@you> gives one): no CODEOWNERS written');
    expect(r.err).not.toContain('no --owner given');
  });

  it('already there: says so, and opens nothing', async () => {
    const s = scene();
    const r = await update(s);
    expect(r).toMatchObject({ code: 0, out: `o/r already has factory ${FACTORY_VERSION}: there is nothing to update\n`, err: '' });
    expect(s.branches()).toEqual(['main']);
  });

  it('the same version from another build is updated', async () => {
    const s = scene(older(FACTORY_VERSION));
    const r = await update(s);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain(`o/r has factory ${FACTORY_VERSION}, but its files are not the ones yours writes: they are written again.\n`);
    expect(changed(s)).toEqual([MANIFEST, CLI, WF]);
    expect(s.posted().body).toContain(`This writes the files of factory \`${FACTORY_VERSION}\` again.`);
    expect(s.posted().body).not.toContain('Needs your attention');
  });

  it('an open pull request of this version: its address, and nothing is pushed', async () => {
    const s = scene(older('1.1.0'));
    s.mode({ pulls: [{ number: 40, html_url: 'https://github.com/o/r/pull/40' }] });
    const r = await update(s);
    expect(r).toMatchObject({ code: 0, out: `Pull request #40 is already open for factory ${FACTORY_VERSION}: https://github.com/o/r/pull/40\nMerge it, or close it and delete its branch to start again.\n` });
    expect(s.calls()).toContain(`pulls?state=open&head=o:${BRANCH}`);
    expect(s.branches()).toEqual(['main']);
  });

  it('the branch without a pull request: refused, with the command that deletes it', async () => {
    const s = scene(older('1.1.0'));
    git(s.origin, 'branch', BRANCH, 'main');
    const r = await update(s);
    expect(r.code).toBe(1);
    expect(r.err).toBe(`the branch ${BRANCH} is already on GitHub, with no open pull request, so nothing was pushed. It is left from an earlier try: delete it with \`gh api -X DELETE repos/o/r/git/refs/heads/${BRANCH}\`, then run this again\n`);
    expect(git(s.origin, 'rev-parse', BRANCH)).toBe(git(s.origin, 'rev-parse', 'main'));
    expect(existsSync(join(s.dir, 'posted.json'))).toBe(false);
  });

  it.each([WF, PRELUDE, CLI])('%s edited by hand: refused with the difference, and --replace overwrites it', async (file) => {
    const s = scene(older('1.1.0'), append(file, '# mine\n'));
    const r = await update(s);
    refused(s, r, 1, /edited by hand/);
    expect(r.out).toContain(`o/r: factory 1.1.0 -> ${FACTORY_VERSION}\n`);
    expect(r.err).toContain('-# mine\n');
    expect(r.err).toContain(`--replace ${file}`);
    const ok = await update(s, ['--replace', file]);
    expect(ok.code, ok.err).toBe(0);
    expect(s.show(BRANCH, file)).not.toContain('# mine');
  });

  it('another edited file is left alone, and named', async () => {
    const s = scene(older('1.1.0'), append(SKILL, 'my own line\n'));
    const r = await update(s);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain([
      'Left as they are, because they were edited by hand:',
      `  ${SKILL}`,
      `The pull request does not have the new text of these. To take it: close the pull request, delete its branch (\`gh api -X DELETE repos/o/r/git/refs/heads/${BRANCH}\`), then run \`factory update --replace <file>\`.`,
    ].join('\n'));
    expect(r.err).not.toContain('--force');
    expect(changed(s)).not.toContain(SKILL);
    expect(s.posted().body).toContain([
      '## Left as they are',
      '',
      'These were edited by hand, so this pull request does not change them:',
      '',
      `- \`${SKILL}\``,
      '',
      `To take the new text of one instead: close this pull request, delete its branch and run \`factory update --replace <file>\`.`,
    ].join('\n'));
    expect(s.posted().body).not.toContain('--force');
  });

  it('--replace of a file the factory does not write here is wrong use', async () => {
    const s = scene(older('1.1.0'));
    refused(s, await update(s, ['--replace', 'README.md']), 2, /--replace takes one of/);
    refused(s, await update(s, ['--replace', '.claude/nothing.md']), 2, /the factory writes no such file here/);
  });

  it.each([
    ['codeHost.defaultBranch', swap('factory.yaml', 'defaultBranch: "main"', 'defaultBranch: "trunk"'), /codeHost\.defaultBranch is trunk, but the default branch on GitHub is main/],
    ['a setting this version does not know', append('factory.yaml', 'oldSetting: 1\n'), /Unrecognized key.*oldSetting.*remove the line of a setting that this version does not know/],
    ['no reviewer', swap('factory.yaml', 'reviewers: [alice]', 'reviewers: []'), /at least one human reviewer/],
    ['not YAML', append('factory.yaml', '{{\n'), /factory\.yaml is not valid YAML/],
  ])('refuses before the push: %s', async (_name, edit, message) => {
    const s = scene(older('1.1.0'), edit);
    const r = await update(s);
    refused(s, r, 1, message);
    expect(r.err.trim().split('\n')).toHaveLength(1);
  });

  it.each([
    ['nothing', (d: string) => { rmSync(join(d, 'factory.yaml')); rmSync(join(d, MANIFEST)); }],
    ['no manifest', (d: string) => rmSync(join(d, MANIFEST))],
  ])('a project without the factory (%s): says so, with the install line', async (_name, edit) => {
    const s = scene(edit);
    refused(s, await update(s), 1, /^factory is not installed here: o\/r has no factory on main; in a clone of the project: factory install --target \. --harness claude-code --client <name> --owner @<you>\n$/);
  });

  it('asks for the workflow permission before it clones', async () => {
    const s = scene(older('1.1.0'));
    s.mode({ scopes: 'repo' });
    refused(s, await update(s), 1, /gh auth refresh -s workflow/);
  });

  it('a factory too old to install says that a newer release is needed', async () => {
    const s = scene(older('1.1.0'));
    const old = join(s.dir, 'third-party.json');
    writeFileSync(old, readFileSync(registry, 'utf8').replace(/"reviewedAt":"[^"]+"/g, '"reviewedAt":"2020-01-01"'));
    refused(s, await update(s, [], { registry: old }), 1, new RegExp(`factory ${FACTORY_VERSION} is too old to write the files, a newer release is needed`));
  });

  it('names open changes and going runs; neither stops it', async () => {
    const s = scene(older('1.1.0'));
    const run = { path: WF };
    s.mode({
      open: [{ head: { ref: 'factory/issue-1' } }, { head: { ref: 'factory/issue-2' } }, { head: { ref: 'other' } }],
      runs: { in_progress: [run, { path: '.github/workflows/ci.yml' }], waiting: [run] },
    });
    const r = await update(s);
    expect(r.code, r.err).toBe(0);
    expect(r.err).toContain('warning: 1 factory run is going and 1 waits for an approval: let them finish, and approve or cancel what waits, before you merge the update\n');
    expect(r.out).toContain('Then run `factory update --open-changes`: 2 factory changes are open.\n');
    expect(s.posted().body).toContain('- Run `factory update --open-changes`: 2 factory changes are open, and each needs the new files on its branch.');
  });

  it('--dry-run lists the files and the text, and opens nothing', async () => {
    const s = scene(older('1.1.0'));
    s.mode({ scopes: 'repo' });
    const r = await update(s, ['--dry-run']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('## Files in this pull request');
    expect(r.out).toContain('--dry-run: nothing was pushed, and no pull request was opened\n');
    expect(s.branches()).toEqual(['main']);
  });

  it('goes on without the change list when it cannot be read', async () => {
    const s = scene(older('1.1.0'));
    s.mode({ noReleases: true });
    const r = await update(s, ['--version', FACTORY_VERSION]);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('What is new could not be read');
    expect(s.posted().body).toContain('The change list could not be read: read `CHANGELOG.md` of the factory before you merge.');
  });

  it("puts the release notes into a block that they cannot leave, without control characters", async () => {
    const s = scene(older('1.1.0'));
    s.mode({ list: [{ tag_name: 'v1.2.0', body: '- a ``` fence\u001b[31m @someone\n', draft: false, prerelease: false }] });
    const r = await update(s);
    expect(r.code, r.err).toBe(0);
    expect(r.out).not.toContain('\u001b');
    expect(s.posted().body).toContain('````text\n1.2.0:\n- a ``` fence[31m @someone\n````');
  });
});

describe('factory update and another version', () => {
  const RECORDER = `#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
writeFileSync(process.env.RECORD, JSON.stringify({ argv: process.argv.slice(2), handedOver: process.env.FACTORY_HANDED_OVER ?? null }));
`;
  let tarball: Buffer;
  beforeAll(() => {
    const dir = mkdtempSync(join(root, 'p-'));
    mkdirSync(join(dir, 'dist'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'adaptive-software-factory', version: NEXT, type: 'module', files: ['dist'] }));
    writeFileSync(join(dir, 'dist', 'factory-member.mjs'), RECORDER);
    expect(spawnSync('npm', ['pack', '--ignore-scripts', '--pack-destination', dir], { cwd: dir }).status).toBe(0);
    tarball = readFileSync(join(dir, `adaptive-software-factory-${NEXT}.tgz`));
  });

  /** A project on 1.1.0, and NEXT released. */
  function released(): Scene & { record: () => { argv: string[]; handedOver: string } | undefined } {
    const s = scene(older('1.1.0'));
    s.mode({ list: listed(NEXT, '1.2.0', '1.1.0') });
    const at = join(s.dir, 'releases', `v${NEXT}`);
    mkdirSync(at, { recursive: true });
    const name = `factory-${NEXT}.tgz`;
    writeFileSync(join(at, name), tarball);
    writeFileSync(join(at, `${name}.sha256`), `${createHash('sha256').update(tarball).digest('hex')}  ${name}\n`);
    const record = join(s.dir, 'record');
    process.env['RECORD'] = record;
    return { ...s, record: () => (existsSync(record) ? JSON.parse(readFileSync(record, 'utf8')) as { argv: string[]; handedOver: string } : undefined) };
  }

  it('shows what is new, asks, and lets that release do the update', async () => {
    const s = released();
    const r = await update(s, ['--repo', 'o/r', '--allow-older', '--replace', PRELUDE, '--owner=@a'], { ask: true });
    expect(r.code, r.err).toBe(0);
    expect(r.asked).toEqual([`Download and use factory ${NEXT}? [y/N] `]);
    expect(r.out).toContain(`o/r: factory 1.1.0 -> ${NEXT}\n`);
    expect(r.out).toContain('  - Something newer.\n');
    expect(r.out).toContain('  - Read about the newer thing.\n');
    expect(r.out).toContain('  - Let factory runs that are going finish before you merge.\n');
    expect(r.out).toContain(`Factory ${NEXT} does this update itself (yours is ${FACTORY_VERSION}). It is downloaded, checked, and then runs on this computer with your GitHub login.\n`);
    expect(s.record()).toEqual({ argv: ['update', '--repo', 'o/r', '--allow-older', '--replace', PRELUDE, '--owner=@a', '--version', NEXT], handedOver: '1' });
    expect(s.branches()).toEqual(['main']);
  });

  it('--yes answers the question; a --version that was given is passed on once', async () => {
    const s = released();
    const r = await update(s, ['--yes', `--version=${NEXT}`]);
    expect(r.code, r.err).toBe(0);
    expect(r.asked).toEqual([]);
    expect(s.record()?.argv).toEqual(['update', '--yes', '--version', NEXT]);
  });

  it('no: nothing is downloaded', async () => {
    const s = released();
    const r = await update(s, [], { ask: false });
    refused(s, { ...r, err: r.out }, 1, /Nothing was downloaded or changed\.\n$/);
    expect(s.calls()).not.toContain('release download');
    expect(s.record()).toBeUndefined();
  });

  it('without a terminal and without --yes: exit 2, and names --yes', async () => {
    const s = released();
    refused(s, await update(s), 2, /there is no terminal to ask on: add --yes to download and use factory/);
    expect(s.calls()).not.toContain('release download');
  });

  it('started for that version already, it does not say the change list again and hands over to nothing', async () => {
    const s = scene(older('1.1.0'));
    process.env['FACTORY_HANDED_OVER'] = '1';
    const r = await update(s, ['--version', FACTORY_VERSION]);
    expect(r.code, r.err).toBe(0);
    expect(r.out).not.toContain('What is new');
    expect(s.posted().body).toContain('## What is new');
  });

  it('a project that already has the target version: says so, and asks for no download', async () => {
    const s = released();
    manifest((m) => (m['factoryVersion'] = NEXT))(s.work);
    git(s.work, 'commit', '-qam', 'newer');
    git(s.work, 'push', '-q', s.origin, 'main');
    for (const args of [[], ['--version', NEXT, '--yes'], ['--dry-run']]) {
      const r = await update(s, args);
      expect(r).toMatchObject({ code: 0, out: `o/r already has factory ${NEXT}: there is nothing to update\n`, err: '', asked: [] });
    }
    expect(s.calls()).not.toContain('release download');
    expect(s.record()).toBeUndefined();
    expect(s.branches()).toEqual(['main']);
  });

  it('refuses a --version with a leading zero', async () => {
    const s = scene();
    refused(s, await update(s, ['--version', '01.2.0']), 2, /--version takes a version such as/);
  });

  it('reads the project again once when the default branch moved', async () => {
    const s = scene(older('1.1.0'));
    let moves = 1;
    const run: FullRunner = async (cmd, args, env) => {
      if (cmd === 'git' && args.includes('clone') && moves-- > 0) {
        writeFileSync(join(s.work, 'moved'), 'x');
        git(s.work, 'add', 'moved');
        git(s.work, 'commit', '-qm', 'moved');
        git(s.work, 'push', '-q', s.origin, 'main');
      }
      return fullRunner(cmd, args, env);
    };
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    expect(await memberMain(['update'], { cwd: s.work, host: pathToFileURL(join(s.dir, 'github')).href, cli, registry, settingsRun: run })).toBe(0);
    expect(git(s.origin, 'rev-parse', `${BRANCH}^`)).toBe(git(s.origin, 'rev-parse', 'main'));
  });

  const newer = manifest((m) => (m['factoryVersion'] = '1.10.0'));

  it('a project that is newer than the target is refused; --allow-older goes back', async () => {
    const s = scene(older('1.1.0'), newer);
    refused(s, await update(s, ['--version', FACTORY_VERSION]), 1, new RegExp(`o/r has factory 1\\.10\\.0, which is newer than ${FACTORY_VERSION}, so nothing was changed: add --allow-older`));
    const r = await update(s, ['--version', FACTORY_VERSION, '--allow-older']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain(`o/r: factory 1.10.0 -> ${FACTORY_VERSION} (an older version)\n`);
    expect(s.posted().body).toContain(`**This goes back to an older version of the factory.**`);
  });

  it('never goes below the first version that has update', async () => {
    const s = scene(older('1.2.0'), newer);
    refused(s, await update(s, ['--version', '1.1.0', '--allow-older']), 1, /factory 1\.1\.0 has no `factory update`: the oldest you can update to is 1\.2\.0/);
    s.mode({ list: listed('1.1.0') });
    refused(s, await update(s), 1, /the newest release is 1\.1\.0, which has no `factory update`/);
  });

  it.each(['1.2', 'v1.2.0', 'latest'])('refuses --version %s', async (v) => {
    const s = scene();
    refused(s, await update(s, ['--version', v]), 2, /--version takes a version such as 1\.2\.0/);
  });

  it('an option it does not know is wrong use', async () => {
    const s = scene();
    refused(s, await update(s, ['--force']), 2, /usage: factory update/);
    refused(s, await update(s, ['now']), 2, /usage: factory update/);
  });
});

describe('whatIsNew', () => {
  it('splits each version into the news and what needs attention', () => {
    expect(whatIsNew([
      { version: '1.3.0', notes: '- c\r\n\r\n### Needs your attention\r\n\r\n- d\r\n' },
      { version: '1.2.1', notes: '- only news\n' },
      { version: '1.2.0', notes: '- a\n\n### Needs your attention\n\n- b\n' },
    ])).toEqual({ news: '1.3.0:\n- c\n\n1.2.1:\n- only news\n\n1.2.0:\n- a', attention: '1.3.0:\n- d\n\n1.2.0:\n- b' });
    expect(whatIsNew([])).toEqual({ news: '', attention: '' });
  });
});
