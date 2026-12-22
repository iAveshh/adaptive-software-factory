import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import type { OnTerminal } from '../src/cli/runner.js';
import { askTerminal, Stopped } from '../src/member/ask.js';
import { memberMain } from '../src/member/main.js';
import { freshRegistry } from './helpers/fresh-fixture.js';
import { SETUP_GH, startState } from './helpers/setup-gh.js';

let root: string;
let cli: string;
let registry: string;
const before = { ...process.env };

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'member-setup-')));
  cli = join(root, 'factory.mjs');
  writeFileSync(cli, '// the factory of this test\n');
  registry = freshRegistry(root);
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

const NODE = {
  'package.json': JSON.stringify({ scripts: { test: 'node --test', build: 'tsc' } }),
  'package-lock.json': '{}',
  '.gitignore': 'node_modules/\n',
  'src/index.js': '',
};
const WITH_AUTH = { ...NODE, 'src/auth/login.js': '' };

type State = ReturnType<typeof startState> & Record<string, any>;

interface Scene {
  dir: string;
  work: string;
  origin: string;
  state: () => State;
  set: (o: Record<string, unknown>) => void;
  calls: () => string;
  posted: () => { title: string; head: string; base: string; body: string };
  show: (ref: string, path: string) => string;
  branches: () => string[];
  merge: () => void;
}

/** `files` as the default branch of the stand-in GitHub (none: a repository without a commit), and a member's checkout. */
function scene(files: Record<string, string> = NODE, state: Record<string, unknown> = {}): Scene {
  const dir = mkdtempSync(join(root, 's-'));
  const work = join(dir, 'work');
  const bin = join(dir, 'bin');
  const temp = join(dir, 'tmp');
  const origin = join(dir, 'github', 'o', 'r.git');
  for (const d of [work, bin, temp, origin]) mkdirSync(d, { recursive: true });
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  git(work, 'init', '-q', '-b', 'main');
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(work, name)), { recursive: true });
    writeFileSync(join(work, name), text);
  }
  if (Object.keys(files).length > 0) {
    git(work, 'add', '-A', '-f');
    git(work, 'commit', '-qm', 'init');
    git(work, 'push', '-q', origin, 'main');
  }
  git(work, 'remote', 'add', 'origin', 'https://github.com/o/r.git');
  git(work, 'config', 'user.name', 'Mem Ber');
  git(work, 'config', 'user.email', 'member@example.com');
  writeFileSync(join(bin, 'gh'), SETUP_GH);
  chmodSync(join(bin, 'gh'), 0o755);
  const file = join(dir, 'state.json');
  writeFileSync(file, JSON.stringify({ ...startState(), ...state }));
  Object.assign(process.env, { PATH: `${bin}:${before['PATH']}`, TMPDIR: temp, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' });
  const read = (): State => JSON.parse(readFileSync(file, 'utf8')) as State;
  return {
    dir, work, origin,
    state: read,
    set: (o) => writeFileSync(file, JSON.stringify({ ...read(), ...o })),
    calls: () => (existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8') : ''),
    posted: () => JSON.parse(readFileSync(join(dir, 'posted.json'), 'utf8')) as ReturnType<Scene['posted']>,
    show: (ref, path) => git(origin, 'show', `${ref}:${path}`),
    branches: () => git(origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter((b) => b !== ''),
    merge: () => {
      git(origin, 'update-ref', 'refs/heads/main', 'refs/heads/factory-setup/install');
      writeFileSync(file, JSON.stringify({ ...read(), pulls: [] }));
    },
  };
}

interface Ran { code: number; out: string; err: string; asked: string[]; secrets: string[] }
interface Person {
  /** The answers, in the order of the questions; `^C` is Ctrl-C. A question without one is a failure. */
  say?: string[];
  /** No terminal at all. */
  none?: boolean;
  /** Ctrl-C at the secret prompt. */
  leaveSecret?: boolean;
}

/** Runs `factory setup <args>`; the checkout must stay as it was and no temporary folder may remain. */
async function setup(s: Scene, args: string[] = [], person: Person = {}): Promise<Ran> {
  const answers = [...(person.say ?? [])];
  let out = '';
  let err = '';
  const asked: string[] = [];
  const secrets: string[] = [];
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((x) => ((out += String(x)), true));
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((x) => ((err += String(x)), true));
  const line = async (q: string): Promise<string | undefined> => {
    if (person.none) return undefined;
    asked.push(q);
    const a = answers.shift();
    if (a === undefined) throw new Error(`no answer for: ${q}`);
    out += `${q}${a}\n`;
    if (a === '^C') throw new Stopped();
    return a;
  };
  const terminal: OnTerminal = async (_file, argv) => {
    secrets.push(argv.slice(2).join(' '));
    if (person.leaveSecret) return 130;
    const st = s.state();
    const at = argv.indexOf('--env');
    s.set(at < 0 ? { secrets: [...st['secrets'], argv[2]] } : { envSecrets: { ...st['envSecrets'], [argv[at + 1]!]: [argv[2]] } });
    return 0;
  };
  const code = await memberMain(['setup', ...args], { cwd: s.work, host: pathToFileURL(join(s.dir, 'github')).href, cli, registry, line, terminal, tty: person.none !== true });
  stdout.mockRestore();
  stderr.mockRestore();
  expect(readdirSync(join(s.dir, 'tmp')), 'temporary folders').toEqual([]);
  expect(git(s.work, 'status', '--porcelain'), 'the checkout').toBe('');
  return { code, out, err, asked, secrets };
}

const BRANCH = 'factory-setup/install';
const writes = (s: Scene): string[] => s.calls().split('\n').filter((l) => / api -X | secret set | -f title/.test(l)).map((l) => l.replace(/ --input .*$/, '').replace(/^\S+ /, ''));
/** Words of the factory's insides, which a newcomer does not meet. */
const JARGON = /\b(harness|gates?|tiers?|render\w*|fingerprint\w*|evidence)\b/i;
/** Enter at every question of a project without risky folders: commands, agents, deploy, then go ahead. */
const ENTER = ['', '', '', 'y'];

function refused(s: Scene, r: Ran, code: number, message: RegExp): void {
  expect(r.code, r.err).toBe(code);
  expect(r.err).toMatch(message);
  expect(r.err.trimEnd().split('\n').length, r.err).toBe(1);
  expect(writes(s)).toEqual([]);
  expect(s.branches()).not.toContain(BRANCH);
}

describe('factory setup, the first run', () => {
  it('asks, lists, makes the GitHub changes, opens one pull request and says what is next', async () => {
    const s = scene(WITH_AUTH);
    const r = await setup(s, [], { say: ['', '', '', '', '', 'y'] });
    expect(r, r.err).toMatchObject({ code: 0, secrets: ['ANTHROPIC_API_KEY --repo o/r'] });
    expect(r.asked).toHaveLength(6);
    expect(r.out).toBe(FIRST_RUN);
    expect(r.out).not.toMatch(JARGON);
    expect(r.err).toBe('');

    expect(s.branches().sort()).toEqual([BRANCH, 'main']);
    expect(git(s.origin, 'rev-list', '--count', `main..${BRANCH}`)).toBe('1');
    const cfg = parse(s.show(BRANCH, 'factory.yaml')) as Record<string, any>;
    expect(cfg).toMatchObject({ client: 'r', agents: [{ harness: 'claude-code', auth: 'anthropic-key' }], reviewers: ['octo'], stack: { testCommand: 'npm test', installCommand: 'npm ci', buildCommand: 'npm run build' } });
    expect(cfg['tiers'].rules).toEqual([{ tier: 'high', paths: ['src/auth/**'] }]);
    expect(s.show(BRANCH, '.github/CODEOWNERS')).toContain('/factory.yaml @octo');
    expect(s.posted()).toMatchObject({ head: BRANCH, base: 'main', title: 'factory: set up' });
    expect(s.posted().body).not.toMatch(JARGON);
    expect(s.posted().body).toContain('- secret ANTHROPIC_API_KEY\n');
    // No branch rule before the files are merged, the secret last, then the push.
    // (The secret is asked for by the terminal of this test, not by the stand-in gh.)
    expect(writes(s).map((w) => w.split(' -f ')[0])).toEqual([
      'api -X POST repos/o/r/labels', 'api -X POST repos/o/r/labels', 'api -X POST repos/o/r/labels', 'api -X POST repos/o/r/labels',
      'api -X PUT repos/o/r/actions/permissions/workflow', 'api repos/o/r/pulls',
    ]);
    expect(s.state()['rules']).toEqual([]);
  });

  it('every gh call of setup goes to github.com, whatever host gh is set to', async () => {
    const s = scene();
    process.env['GH_HOST'] = 'github.example.com';
    expect((await setup(s, [], { say: ENTER })).code).toBe(0);
    expect(new Set(s.calls().trim().split('\n').map((l) => l.split(' ')[0]))).toEqual(new Set(['github.com']));
  });

  it('answers by flag, and asks nothing', async () => {
    const s = scene(WITH_AUTH);
    const r = await setup(s, ['--test', 'make test', '--install', 'none', '--build', 'make', '--agents', 'licence', '--deploy', 'node deploy.mjs && echo ok', '--environment', 'sandbox', '--deploy-secret', 'DEPLOY_TOKEN',
      '--owner', '@o/team', '--reviewer', '@Alice', '--reviewer', 'bob', '--high-risk', 'src/index.js', '--high-risk', 'src/auth', '--client', 'acme', '--yes-github']);
    expect(r, r.err).toMatchObject({ code: 0, asked: [], secrets: ['CLAUDE_CODE_OAUTH_TOKEN --repo o/r', 'DEPLOY_TOKEN --repo o/r --env sandbox'] });
    const cfg = parse(s.show(BRANCH, 'factory.yaml')) as Record<string, any>;
    expect(cfg).toMatchObject({ client: 'acme', agents: [{ auth: 'claude-licence' }], reviewers: ['Alice', 'bob'], stack: { testCommand: 'make test', buildCommand: 'make' }, deploy: { command: 'node deploy.mjs && echo ok', environment: 'sandbox', approval: 'environment', secrets: ['DEPLOY_TOKEN'] } });
    expect(cfg['stack'].installCommand).toBeUndefined();
    expect(cfg['tiers'].rules[0].paths).toEqual(['src/index.js', 'src/auth/**']);
    expect(s.show(BRANCH, '.github/CODEOWNERS')).toContain('/factory.yaml @o/team');
    expect(s.state()['environments']).toEqual({ sandbox: true });
    expect(r.out).toContain('claude setup-token');
    expect(r.out).toContain('CLAUDE_CODE_OAUTH_TOKEN');
    expect(r.out).toContain('node deploy.mjs && echo ok');
  });

  it('a typed deploy command is shown again, "no" is not one, and the reviewers get the environment', async () => {
    const s = scene();
    const r = await setup(s, [], { say: ['', '', 'yes', 'node scripts/deploy.mjs', 'alice', 'y'] });
    expect(r, r.err).toMatchObject({ code: 0 });
    expect(r.out).toContain('which asks alice to approve each deploy');
    expect(r.out.slice(0, r.out.indexOf('Go ahead?'))).toContain('Deploy command: node scripts/deploy.mjs');
    expect(s.state()['environments']).toEqual({ staging: true });
    expect(parse(s.show(BRANCH, 'factory.yaml'))).toMatchObject({ reviewers: ['alice'], deploy: { command: 'node scripts/deploy.mjs' } });
  });

  it('"no deploy" typed as a word is no deploy, and no environment is made', async () => {
    const s = scene();
    const r = await setup(s, ['--deploy-secret', 'X'], { say: ['', '', 'no'] });
    refused(s, r, 2, /--deploy-secret/);
    const t = scene();
    expect((await setup(t, [], { say: ['', '', 'no', 'y'] })).code).toBe(0);
    expect(t.state()['environments']).toEqual({});
    expect(parse(t.show(BRANCH, 'factory.yaml'))).toMatchObject({ gates: { medium: ['spec', 'plan'] } });
  });

  it('other commands can be typed; a command with shell characters is refused with what to do', async () => {
    const s = scene();
    const r = await setup(s, [], { say: ['n', 'npm run ci && echo', 'npm run ci', '-', '', '', '', 'y'] });
    expect(r, r.err).toMatchObject({ code: 0 });
    expect(r.out).toMatch(/npm run ci && echo.*one plain command/s);
    const cfg = parse(s.show(BRANCH, 'factory.yaml')) as Record<string, any>;
    expect(cfg['stack']).toMatchObject({ testCommand: 'npm run ci', buildCommand: 'npm run build' });
    expect(cfg['stack'].installCommand).toBeUndefined();
    const t = scene();
    refused(t, await setup(t, ['--test', 'a; b', '--yes']), 2, /stack\.testCommand.*factory\.yaml/);
  });

  it('nothing detected: the test command is asked without a suggestion, and an empty answer stops', async () => {
    const s = scene({ 'README.md': 'x' });
    const r = await setup(s, [], { say: [''] });
    refused(s, r, 1, /no test command, so nothing was changed/);
    expect(r.asked[0]).not.toContain('[');
    const t = scene({ 'README.md': 'x' });
    refused(t, await setup(t, ['--yes']), 2, /--test/);
    const u = scene({ 'README.md': 'x' });
    expect((await setup(u, [], { say: ['make test', '', '', 'y'] })).code).toBe(0);
    expect(parse(u.show(BRANCH, 'factory.yaml'))).toMatchObject({ stack: { testCommand: 'make test' } });
  });

  it('names the other project types of a monorepo', async () => {
    const s = scene({ ...NODE, 'go.mod': 'module x\n' });
    const r = await setup(s, [], { say: ENTER });
    expect(r.out).toContain('go.mod');
    expect(r.asked[0]).toContain('[Y/n]');
  });

  it('without a terminal a missing answer names its flag, and --yes does not accept the GitHub changes', async () => {
    const s = scene();
    refused(s, await setup(s, [], { none: true }), 2, /--yes/);
    refused(s, await setup(s, ['--yes'], { none: true }), 2, /--yes-github/);
    const r = await setup(s, ['--yes', '--yes-github'], { none: true });
    expect(r, r.err).toMatchObject({ code: 0, secrets: [] });
    expect(r.out).toContain('gh secret set ANTHROPIC_API_KEY --repo o/r');
    expect(s.posted().body).toContain('**The secret ANTHROPIC_API_KEY is not set');
  });

  it('Go ahead: the suggested answer is no, and no changes nothing', async () => {
    const s = scene();
    const r = await setup(s, [], { say: ['', '', '', ''] });
    expect(r.code).toBe(1);
    expect(r.out).toContain('Nothing was changed');
    expect(writes(s)).toEqual([]);
    expect(s.branches()).toEqual(['main']);
  });

  it('Ctrl-C at a question changes nothing', async () => {
    for (const say of [['^C'], ['', '', '', '^C']]) {
      const s = scene();
      const r = await setup(s, [], { say });
      expect(r.code).toBe(130);
      expect(r.err).toContain('nothing was changed');
      expect(writes(s)).toEqual([]);
      expect(s.branches()).toEqual(['main']);
    }
  });

  it('--dry-run asks, shows the file and the list, and writes nothing', async () => {
    const s = scene(NODE, { scopes: 'repo' });
    const r = await setup(s, ['--dry-run'], { say: ['', '', ''] });
    expect(r, r.err).toMatchObject({ code: 0 });
    expect(r.out).toContain('testCommand: npm test');
    expect(r.out).toContain('+ label factory');
    expect(r.out).toContain('--dry-run: nothing was changed');
    expect(writes(s)).toEqual([]);
    expect(s.branches()).toEqual(['main']);
  });

  it('a secret prompt that is left: the pull request is still opened, and says that the secret is missing', async () => {
    const s = scene();
    const r = await setup(s, [], { say: ENTER, leaveSecret: true });
    expect(r.code, r.err).toBe(0);
    expect(s.posted().body).toContain('**The secret ANTHROPIC_API_KEY is not set');
    expect(r.out.trimEnd().split('\n').at(-1)).toMatch(/ANTHROPIC_API_KEY.*`factory setup`/);
  });

  it('a later step on GitHub fails: it says what was done and what a second run does, and still opens the pull request', async () => {
    const s = scene(NODE, { fail: ['PUT .*actions/permissions', 409, 'Conflict'] });
    const r = await setup(s, [], { say: ENTER });
    expect(r.code).toBe(1);
    expect(r.out).toContain('Done: label factory');
    expect(r.out).toContain('GitHub said: Conflict (409)');
    expect(r.out).toMatch(/Not done: .*secret ANTHROPIC_API_KEY/);
    expect(r.out).toContain('factory setup');
    expect(s.branches()).toContain(BRANCH);
    expect(r.secrets).toEqual([]);
    expect(s.posted().body).toContain('is not set');
  });

  it('an organisation that forbids the Actions switch: says who can change it, and goes on with the rest', async () => {
    const s = scene(NODE, { fail: ['PUT .*actions/permissions', 409, 'Conflict'], organisation: true });
    const r = await setup(s, [], { say: ENTER });
    expect(r).toMatchObject({ code: 1, secrets: ['ANTHROPIC_API_KEY --repo o/r'] });
    expect(r.out).toContain('Not allowed: let GitHub Actions create and approve pull requests\n  your organisation does not allow it: an organisation owner must turn on');
    expect(s.posted().body).toMatch(/## GitHub settings not made yet\n\n- let GitHub Actions create and approve pull requests: your organisation/);
    s.merge();
    const again = await setup(s, [], { say: ['y'] });
    expect(again.code).toBe(1);
    expect(s.state()['rules']).toHaveLength(1);
    expect(again.out).toContain('an organisation owner');
    expect(again.out).not.toContain('The factory is set up');
  });

  it('--deploy-approval answers the label question', async () => {
    const flags = ['--agents', 'key', '--deploy', 'node d.mjs', '--reviewer', 'alice', '--test', 'npm test', '--yes', '--yes-github'];
    const s = scene(NODE, { private: true, organisation: true });
    const r = await setup(s, [...flags, '--deploy-approval', 'label'], { none: true });
    expect(r, r.err).toMatchObject({ code: 0, asked: [] });
    expect(r.out).toContain('anyone who can add labels can approve a deploy');
    expect(parse(s.show(BRANCH, 'factory.yaml'))).toMatchObject({ deploy: { approval: 'label' } });
    const t = scene(NODE, { private: true, organisation: true });
    const no = await setup(t, [...flags, '--deploy-approval', 'environment'], { none: true });
    expect(no).toMatchObject({ code: 1, asked: [] });
    expect(no.out).toContain('Nothing was changed');
    expect(writes(t)).toEqual([]);
    const u = scene(NODE, { refuseReviewers: true });
    const refusedByGithub = await setup(u, [...flags, '--deploy-approval', 'environment'], { none: true });
    expect(refusedByGithub).toMatchObject({ code: 1, asked: [] });
    expect(refusedByGithub.out).toContain('Nothing was pushed');
    expect(u.branches()).toEqual(['main']);
    refused(scene(), await setup(scene(), ['--deploy-approval', 'weak']), 2, /--deploy-approval takes environment or label/);
    const v = scene();
    refused(v, await setup(v, ['--deploy', 'none', '--deploy-approval', 'label', '--yes'], { none: true }), 2, /--deploy-approval needs a deploy/);
  });

  it('a private repository whose plan has no required reviewers: asks before the list, and "no" changes nothing', async () => {
    const s = scene(NODE, { private: true, organisation: true });
    const r = await setup(s, [], { say: ['', '', 'node d.mjs', '', ''] });
    expect(r.code).toBe(1);
    expect(r.asked.at(-1)).toContain('factory:deploy-approved');
    expect(r.asked.at(-1)).toContain('[y/N]');
    expect(writes(s)).toEqual([]);
    const t = scene(NODE, { private: true, organisation: true });
    const yes = await setup(t, [], { say: ['', '', 'node d.mjs', '', 'y', 'y'] });
    expect(yes.code, yes.err).toBe(0);
    expect(parse(t.show(BRANCH, 'factory.yaml'))).toMatchObject({ deploy: { approval: 'label' } });
    expect(t.state()['labels']).toContain('factory:deploy-approved');
    expect(t.state()['environments']).toEqual({});
  });

  it('the label approval is never taken by itself', async () => {
    const s = scene(NODE, { private: true, organisation: true });
    const flags = ['--agents', 'key', '--deploy', 'node d.mjs', '--reviewer', 'alice', '--test', 'npm test'];
    refused(s, await setup(s, flags, { none: true }), 2, /on a terminal.*--deploy none/);
    const r = await setup(s, [...flags, '--yes', '--yes-github'], { none: true });
    expect(r.code).toBe(1);
    expect(r.out).toContain('Nothing was changed');
    expect(writes(s)).toEqual([]);
  });

  it('GitHub refuses the reviewers: the label approval is asked, the files are written again; "no" stops before the push', async () => {
    const s = scene(NODE, { refuseReviewers: true, private: true, organisation: true, plan: 'something-new' });
    const r = await setup(s, [], { say: ['', '', 'node d.mjs', '', 'y', 'n'] });
    expect(r.code).toBe(1);
    expect(r.out).toContain('Nothing was pushed');
    expect(s.branches()).toEqual(['main']);
    const t = scene(NODE, { refuseReviewers: true });
    const yes = await setup(t, [], { say: ['', '', 'node d.mjs', '', 'y', 'y'] });
    expect(yes.code, yes.err).toBe(0);
    expect(parse(t.show(BRANCH, 'factory.yaml'))).toMatchObject({ deploy: { approval: 'label' } });
    expect(t.state()['labels']).toContain('factory:deploy-approved');
    expect(yes.secrets).toEqual(['ANTHROPIC_API_KEY --repo o/r']);
  });

  it('members\' own computers with nobody else: no folder is high risk, with the reason', async () => {
    const s = scene(WITH_AUTH);
    const r = await setup(s, [], { say: ['', '3', '', '', '', 'y'] });
    expect(r, r.err).toMatchObject({ code: 0, secrets: [] });
    expect(r.out).toContain('cannot approve');
    expect(parse(s.show(BRANCH, 'factory.yaml'))).toMatchObject({ agents: [], localHarnesses: ['claude-code'], reviewers: [], tiers: { default: 'medium' } });
    expect((parse(s.show(BRANCH, 'factory.yaml')) as any).tiers.rules).toBeUndefined();
    expect(s.posted().body).toContain('src/auth/**');
    expect(r.out.trimEnd().split('\n').at(-1)).toContain('factory setup');
  });

  it('members\' own computers with a deploy: the member approves the deploys, and still no folder is high risk', async () => {
    const s = scene(WITH_AUTH);
    const r = await setup(s, ['--agents', 'local', '--deploy', 'node d.mjs', '--reviewer', 'octo', '--yes', '--yes-github']);
    expect(r, r.err).toMatchObject({ code: 0 });
    expect(parse(s.show(BRANCH, 'factory.yaml'))).toMatchObject({ reviewers: ['octo'] });
    expect((parse(s.show(BRANCH, 'factory.yaml')) as any).tiers.rules).toBeUndefined();
  });

  it('a reviewer must be a known person with write access, and at most six', async () => {
    const s = scene(WITH_AUTH);
    refused(s, await setup(s, ['--reviewer', 'ghost', '--yes', '--yes-github']), 2, /ghost cannot review/);
    refused(s, await setup(s, ['--reviewer', 'reader', '--yes', '--yes-github']), 2, /reader cannot review/);
    refused(s, await setup(s, ['--reviewer', 'a b', '--yes', '--yes-github']), 2, /cannot review/);
    refused(s, await setup(s, [...'abcdefg'].flatMap((n) => ['--reviewer', n])), 2, /at most six/);
    const r = await setup(s, [], { say: ['', '', '', '', 'ghost', 'alice bob', 'y'] });
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('ghost cannot review');
  });

  it('a login that is not an admin: the pull request is opened, and the settings are a list for an admin', async () => {
    const s = scene(NODE, { admin: false });
    const r = await setup(s, [], { say: ['', '', ''] });
    expect(r, r.err).toMatchObject({ code: 0, secrets: [] });
    expect(r.out).toContain('not an admin');
    expect(r.out).toContain('+ label factory');
    expect(r.out).toContain('gh secret set ANTHROPIC_API_KEY --repo o/r');
    expect(writes(s).filter((w) => !w.includes('/pulls '))).toEqual([]);
    expect(s.posted().body).toContain('admin');
  });

  it('a project with required checks: says how to start them on the factory\'s pull requests', async () => {
    const s = scene(NODE, { checks: ['ci'] });
    const r = await setup(s, [], { say: ENTER });
    expect(r.out).toMatch(/does not start them.*close and reopen/s);
    expect(r.out).toContain('docs/onboarding.md');
  });

  it('warnings of the install are in the pull request, not on the terminal', async () => {
    const s = scene({ ...NODE, '.prettierrc': '{}', 'eslint.config.js': '' });
    const r = await setup(s, [], { say: ENTER });
    expect(r.out + r.err).not.toContain('ESLint');
    expect(s.posted().body).toContain('ESLint');
  });

  it('refused in one line: a fork, an empty repository, no write access, no workflow permission, a left branch', async () => {
    let s = scene(NODE, { fork: true });
    refused(s, await setup(s), 1, /fork/);
    s = scene({});
    refused(s, await setup(s), 1, /no commit/);
    s = scene(NODE, { push: false, admin: false });
    refused(s, await setup(s), 1, /cannot write to o\/r/);
    s = scene(NODE, { scopes: 'repo' });
    refused(s, await setup(s), 1, /workflow/);
    s = scene();
    git(s.work, 'push', '-q', s.origin, `main:${BRANCH}`);
    const r = await setup(s);
    expect(r).toMatchObject({ code: 1, asked: [] });
    expect(r.err).toMatch(/factory-setup\/install.*delete/);
    expect(writes(s)).toEqual([]);
  });
});

describe('factory setup, run again', () => {
  it('with the pull request open it is named, and nothing is asked or changed', async () => {
    const s = scene();
    await setup(s, [], { say: ENTER });
    const was = writes(s);
    const r = await setup(s);
    expect(r).toMatchObject({ code: 0, asked: [] });
    expect(r.out).toContain('#12');
    expect(r.out).toContain('https://github.com/o/r/pull/12');
    expect(writes(s)).toEqual(was);
  });

  it('after the merge only what is missing is asked, with the branch rule; then it says the factory is set up', async () => {
    const s = scene(NODE, { checks: ['ci'] });
    await setup(s, [], { say: ENTER, leaveSecret: true });
    s.merge();
    const r = await setup(s, [], { say: ['y'] });
    expect(r, r.err).toMatchObject({ code: 0, secrets: ['ANTHROPIC_API_KEY --repo o/r'] });
    expect(r.out).toBe(SECOND_RUN);
    expect(r.asked).toHaveLength(1);
    expect(s.state()['rules']).toHaveLength(1);
    const again = await setup(s);
    expect(again).toMatchObject({ code: 0, asked: [], secrets: [] });
    expect(again.out).toContain('The factory is set up.');
    expect(again.out.trimEnd().split('\n').at(-1)).toContain('https://github.com/o/r/issues/new?template=factory-change.yml');
  });

  it('a wrong setting is named with its fix, and factory.yaml is not changed', async () => {
    const s = scene();
    await setup(s, [], { say: ENTER });
    s.merge();
    git(s.work, 'fetch', '-q', s.origin, 'main');
    git(s.work, 'reset', '-q', '--hard', 'FETCH_HEAD');
    const yaml = join(s.work, 'factory.yaml');
    writeFileSync(yaml, readFileSync(yaml, 'utf8').replace('defaultBranch: "main"', 'defaultBranch: "trunk"'));
    git(s.work, 'commit', '-qam', 'x');
    git(s.work, 'push', '-q', s.origin, 'HEAD:main');
    const r = await setup(s, [], { say: ['y'] });
    expect(r.out).toContain('codeHost.defaultBranch');
    expect(r.out).toContain('factory settings set codeHost.defaultBranch main');
    expect(r.out).not.toContain('The factory is set up');
    expect(r.code).toBe(1);
    expect(s.branches().sort()).toEqual([BRANCH, 'main']);
  });

  it('a login that is not an admin gets the list, and nothing is changed', async () => {
    const s = scene();
    await setup(s, [], { say: ENTER });
    s.merge();
    s.set({ admin: false });
    const was = writes(s);
    const r = await setup(s);
    expect(r).toMatchObject({ code: 0, asked: [] });
    expect(r.out).toContain('admin');
    expect(r.out).not.toContain('The factory is set up.');
    expect(writes(s)).toEqual(was);
  });
});

describe('factory setup: questions on the terminal', () => {
  it('without a terminal there is no answer', async () => {
    const tty = process.stdin.isTTY;
    process.stdin.isTTY = false;
    expect(await askTerminal('x? ')).toBeUndefined();
    process.stdin.isTTY = tty;
  });
});

/** The whole terminal text, with what was typed. */
const FIRST_RUN = [
  "Setting up the factory in o/r, branch main.",
  "",
  "Commands for this project, read from package.json and package-lock.json:",
  "  Install: npm ci",
  "  Tests:   npm test",
  "  Build:   npm run build",
  "Use these commands? [Y/n] ",
  "",
  "Who runs the AI agents that write the code?",
  "  1  GitHub, paid with an Anthropic API key",
  "  2  GitHub, paid with one person's Claude subscription",
  "  3  Each team member's own computer",
  "Type 1, 2 or 3 [1]: ",
  "",
  "Can the factory deploy a change to a place for trying it out (staging or a sandbox) before you merge it?",
  "Type the command that deploys, or press Enter for no: ",
  "",
  "A mistake in these folders would likely be costly:",
  "  src/auth/**",
  "Have a person approve every change in them? [Y/n] ",
  "",
  "Who approves changes in those folders? GitHub logins, separated by spaces.",
  "Their logins [octo]: ",
  "",
  "I name @octo as the owner of the factory's files (--owner names someone else).",
  "",
  "I will change these GitHub settings with your login. I only add:",
  "  + label factory",
  "  + label factory:spec-approved",
  "  + label factory:plan-approved",
  "  + label factory:ai-review-override",
  "  + let GitHub Actions create and approve pull requests",
  "  + secret ANTHROPIC_API_KEY (gh asks you for its value)",
  "Then I open one pull request with the factory's files.",
  "Go ahead? [y/N] y",
  "",
  "Done: label factory, label factory:spec-approved, label factory:plan-approved, label factory:ai-review-override, let GitHub Actions create and approve pull requests.",
  "",
  "ANTHROPIC_API_KEY: gh now asks for its value. It goes straight to GitHub; I never see it.",
  "secret ANTHROPIC_API_KEY is set. GitHub shows only names: if the value was empty or wrong, set it again with: gh secret set ANTHROPIC_API_KEY --repo o/r",
  "",
  "Opened pull request #12: https://github.com/o/r/pull/12",
  "",
  "Next: read the pull request and merge it, then run `factory setup` again to finish.",
  "",
].join('\n');

const SECOND_RUN = [
  "The factory's files are on main of o/r. Checking what GitHub still needs.",
  "",
  "I will change these GitHub settings with your login. I only add:",
  "  + rule \"factory: protect main\": a pull request with 1 approval, stale approvals are dismissed, no force push or deletion (3 people can write). No code owner's approval is required: @octo is not a team, and nobody can approve their own pull request",
  "  + secret ANTHROPIC_API_KEY (gh asks you for its value)",
  "Go ahead? [y/N] y",
  "",
  "Done: rule \"factory: protect main\".",
  "",
  "ANTHROPIC_API_KEY: gh now asks for its value. It goes straight to GitHub; I never see it.",
  "secret ANTHROPIC_API_KEY is set. GitHub shows only names: if the value was empty or wrong, set it again with: gh secret set ANTHROPIC_API_KEY --repo o/r",
  "",
  "main requires checks to pass. GitHub does not start them on pull requests the factory opens: close and reopen such a pull request to start them (https://github.com/iAveshh/adaptive-software-factory/blob/main/docs/onboarding.md#prerequisites, point 5).",
  "",
  "The factory is set up.",
  "Start your first ticket: open https://github.com/o/r/issues/new?template=factory-change.yml and add the label factory.",
  "",
].join('\n');
