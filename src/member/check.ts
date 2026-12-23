// `factory check`: what is missing or wrong in a project, and the fix. Everything is read at the default branch with
// the member's gh, GET only; nothing is written, on GitHub or on disk.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { commandsFingerprint, signInFingerprint } from '../ci/sign-in.js';
import { PRELUDE_PATH } from '../ci/script.js';
import { deployPlaceholder, needs, plain, shellArg, shownProblem, type Need } from '../cli/settings.js';
import { validateConfigProblems } from '../cli/stage.js';
import { ConfigError, parseConfig } from '../config/load.js';
import { hasCiAgent, type FactoryConfig } from '../config/schema.js';
import { GhCliClient, inParallel, type Tri } from '../github/client.js';
import { compareVersions } from '../harness/index.js';
import { CODEOWNERS_PATHS, onlyRefsDiffer, PROTECTED_OWNED_PATHS } from '../install/install.js';
import { catalogEntry } from '../settings/edit.js';
import { FACTORY_VERSION } from '../version.js';
import { ownRule, ruleName } from './github-setup.js';
import { trustedFile, type Project, type Runner } from './project.js';

export type Mark = 'ok' | 'missing' | 'warning' | 'unknown';
/** `admin`: not read because the login may not; the footer says who can. */
export interface CheckLine { group: 'Files' | 'Settings' | 'Sign-in' | 'GitHub' | 'Changes'; mark: Mark; what: string; fix?: string; stopsRuns?: true; admin?: true }

const GROUPS: CheckLine['group'][] = ['Files', 'Settings', 'Sign-in', 'GitHub', 'Changes'];
export const MANIFEST = '.factory/MANIFEST.json';
export const CLI_PATH = '.factory/factory.mjs';
export const WORKFLOW = '.github/workflows/factory.yml';
export const RELEASES = 'https://github.com/iAveshh/adaptive-software-factory/releases/download';
/** The first release with `settings set` and `update`. */
export const FIRST_WITH_COMMANDS = '1.2.0';
/** The branch of the pull request of `factory setup`. */
export const SETUP_BRANCH = 'factory-setup/install';
/** For a project whose install record cannot be read, which `factory update` refuses. */
const REINSTALL = 'in a clone of the project: factory install --target . (then commit what it changes)';
const ANOTHER = 'your factory is another version';
const OTHER_VERSION = `${ANOTHER} than the project's`;

/** Why something was not read: the login may not, the repository's GitHub plan, or anything else. */
type Why = 'admin' | 'plan' | 'other';

/** `run`, noting why a request failed; `take` gives the reason since the last `take`. */
function watched(run: Runner): { run: Runner; take: () => Why } {
  let failed: Why[] = [];
  return {
    run: async (cmd, args) => {
      const r = await run(cmd, args);
      if (r.exitCode !== 0) {
        // The status may stand in one object or in a list of pages; a rate limit is also a 403.
        const refused = /"status":\s*"?(401|403|404)\b/.test(r.stdout) && !/rate limit/i.test(r.stdout);
        failed.push(/upgrade to github/i.test(r.stdout) ? 'plan' : refused ? 'admin' : 'other');
      }
      return r;
    },
    take: () => {
      const why = (['plan', 'other', 'admin'] as const).find((w) => failed.includes(w)) ?? 'other';
      failed = [];
      return why;
    },
  };
}

function unread(group: CheckLine['group'], what: string, why: Why): CheckLine {
  if (why === 'admin') return { group, mark: 'unknown', what, admin: true };
  const said = why === 'plan' ? "the repository's GitHub plan does not offer this for private repositories" : 'could not be read, try again';
  return { group, mark: 'unknown', what: `${what}: ${said}` };
}

const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');

/** The factory.mjs that came with this program: what its install writes into a project. */
export function ownCli(): string | undefined {
  const here = dirname(fileURLToPath(import.meta.url));
  // Next to the bundle, or in dist/ from the source.
  return [join(here, 'factory.mjs'), resolve(here, '..', '..', 'dist', 'factory.mjs')].find((path) => existsSync(path));
}

export const ownCliHash = (path: string | undefined = ownCli()): string | null => (path === undefined ? null : sha256(readFileSync(path)));

interface Manifest { factoryVersion: string; cliSha256: string; files: Record<string, string>; workflowActions?: unknown; writtenPins?: Record<string, string> }

export function manifestOf(text: string | undefined): Manifest | undefined {
  try {
    const m = JSON.parse(text ?? '') as Manifest;
    const strings = [m.factoryVersion, m.cliSha256, ...Object.values(m.files)];
    return strings.every((s) => typeof s === 'string') && /^\d+\.\d+\.\d+$/.test(m.factoryVersion) ? m : undefined;
  } catch {
    return undefined;
  }
}

/** The text of a file of the default branch, or undefined when it is not there; rejects when it cannot be read. */
type Read = (path: string) => Promise<string | undefined>;

/** One request for the whole tree, then one for each file asked for. */
async function reader(p: Project, run: Runner): Promise<Read> {
  const api = async (path: string): Promise<unknown> => {
    const r = await run('gh', ['api', `repos/${p.repo}/${path}`]);
    if (r.exitCode !== 0) throw new Error(`could not read ${path}`);
    return JSON.parse(r.stdout) as unknown;
  };
  const listed = await api(`git/trees/${p.sha}?recursive=1`) as { tree?: { path: string; type: string; mode: string; sha: string }[]; truncated?: unknown };
  if (!Array.isArray(listed?.tree)) throw new Error('no tree');
  // A link (mode 120000) is no file.
  const blobs = new Map(listed.tree.filter((e) => e.type === 'blob' && e.mode !== '120000').map((e) => [e.path, e.sha]));
  return async (path) => {
    const id = blobs.get(path);
    // A very large repository's list is cut: walk to the file.
    if (id === undefined) return listed.truncated === true ? (await trustedFile(p, path, run))?.toString('utf8') : undefined;
    const blob = await api(`git/blobs/${encodeURIComponent(id)}`) as { content?: unknown; encoding?: unknown } | null;
    if (typeof blob?.content !== 'string' || blob.encoding !== 'base64') throw new Error(`could not read ${path}`);
    return Buffer.from(blob.content, 'base64').toString('utf8');
  };
}

interface Installed {
  manifest: Manifest | undefined;
  yaml: string;
  /** The managed files and factory.mjs, by path. */
  files: Map<string, string | undefined>;
  read: Read;
}

/** What the project has on its default branch; 'none' without factory.yaml. */
async function installed(p: Project, run: Runner): Promise<Installed | 'none'> {
  const read = await reader(p, run);
  const [yaml, manifestText] = await Promise.all([read('factory.yaml'), read(MANIFEST)]);
  if (yaml === undefined) return 'none';
  const manifest = manifestOf(manifestText);
  const paths = [...new Set([WORKFLOW, CLI_PATH, PRELUDE_PATH, ...Object.keys(manifest?.files ?? {})])];
  const texts = await inParallel(paths, read);
  return { manifest, yaml, read, files: new Map(paths.map((path, i) => [path, texts[i]])) };
}

/** The shortest `factory` command of this project: with --repo when check was given one. */
type Command = (rest: string) => string;

/** `replace`: `factory update` with its --replace options, when files were edited. */
function versionLine(version: string, factory: Command, replace: string | undefined): CheckLine {
  const newer = compareVersions(version, FACTORY_VERSION);
  if (newer === 0) return { group: 'Files', mark: 'ok', what: `version ${version}` };
  if (newer < 0) return { group: 'Files', mark: 'warning', what: `the project has factory ${version}, older than yours (${FACTORY_VERSION})`, fix: replace === undefined ? factory('update') : `choose one: ${factory('update')}, or, to also replace every edited factory file: ${replace}` };
  return { group: 'Files', mark: 'warning', what: `the project has factory ${version}, newer than yours (${FACTORY_VERSION}), which may not know a new setting`, fix: `npm install -g ${RELEASES}/v${version}/factory-${version}.tgz` };
}

function fileLines(p: Project, i: Installed, cfg: FactoryConfig | undefined, own: string | null, factory: Command): CheckLine[] {
  const lines: CheckLine[] = [];
  const workflow = i.files.get(WORKFLOW);
  const m = i.manifest;
  const repair = m === undefined ? REINSTALL : factory('update');
  const gone = (path: string): CheckLine => ({ group: 'Files', mark: 'missing', what: `${path} is not on ${p.defaultBranch}`, fix: repair, stopsRuns: true });
  if (m === undefined) lines.push({ group: 'Files', mark: 'unknown', what: `${MANIFEST} could not be read, so the factory files were not checked` });
  for (const path of [WORKFLOW, CLI_PATH]) if (i.files.get(path) === undefined) lines.push(gone(path));

  const hash = workflow === undefined ? undefined : /FACTORY_PRELUDE:\s*["']?([0-9a-f]{64})/.exec(workflow)?.[1];
  const prelude = i.files.get(PRELUDE_PATH);
  // As the workflow compares it: $(cat) drops the ending newlines.
  const preludeOk = hash === undefined || (prelude !== undefined && sha256(prelude.replace(/\n+$/, '')) === hash);

  /** `factory update` with --replace for each file that is not as installed; undefined when there is none. */
  let replace: string | undefined;
  let edited: string[] = [];
  if (m !== undefined) {
    const expected = Object.entries({ ...m.files, [CLI_PATH]: m.cliSha256 });
    const asInstalled = (path: string, want: string): boolean => {
      const text = i.files.get(path);
      return text !== undefined && (path === WORKFLOW ? onlyRefsDiffer(text, want, m.workflowActions, m.writtenPins ?? {}) : sha256(text) === want);
    };
    // One command for all of them: a second update would only find the first one's pull request.
    edited = expected.filter(([path, want]) => i.files.get(path) !== undefined && !asInstalled(path, want)).map(([path]) => path);
    if (edited.length > 0) replace = factory(`update ${edited.map((path) => `--replace ${/^[\w./-]+$/.test(path) ? path : shellArg(path)}`).join(' ')}`);
    lines.unshift(versionLine(m.factoryVersion, factory, replace));
    let same = 0;
    for (const [path, want] of expected) {
      const text = i.files.get(path);
      if (asInstalled(path, want)) {
        same += 1;
        continue;
      }
      // A line of its own says these.
      if (text === undefined && (path === WORKFLOW || path === CLI_PATH || (path === PRELUDE_PATH && !preludeOk))) continue;
      lines.push(text === undefined
        ? { group: 'Files', mark: 'warning', what: `${path} is not on ${p.defaultBranch}`, fix: repair }
        : { group: 'Files', mark: 'warning', what: `${path} is not as the install left it`, fix: `to replace every edited factory file: ${replace!}` });
    }
    if (same === expected.length) lines.push({ group: 'Files', mark: 'ok', what: `${same} factory files are as the install left them` });
  }

  if (hash !== undefined) {
    lines.push(preludeOk
      ? { group: 'Files', mark: 'ok', what: 'prelude.sh matches the workflow' }
      // An edited one of the two is only overwritten when it is named.
      : { group: 'Files', mark: 'missing', what: `${PRELUDE_PATH} does not match the workflow`, fix: edited.includes(PRELUDE_PATH) || edited.includes(WORKFLOW) ? replace! : repair, stopsRuns: true });
  }

  const written = (name: string): string[] => [...(workflow ?? '').matchAll(new RegExp(`${name}:\\s*["']?([0-9a-f]{64})`, 'g'))].map((x) => x[1]!);
  const [signIn, commands] = [written('FACTORY_SIGN_IN'), written('FACTORY_COMMANDS')];
  // A rendered workflow always has both kinds, also with no agent in CI (the fingerprint of "none").
  const all = (found: string[], want: string): boolean => found.length > 0 && found.every((s) => s === want);
  if (workflow !== undefined) {
    const whether = 'whether the workflow matches factory.yaml';
    // Another build may compute them differently.
    if (m === undefined || own === null || m.cliSha256 !== own) lines.push({ group: 'Files', mark: 'unknown', what: `${whether}: ${OTHER_VERSION}` });
    else if (cfg === undefined) lines.push({ group: 'Files', mark: 'unknown', what: `${whether}: factory.yaml cannot be read` });
    else if (all(signIn, signInFingerprint(cfg)) && all(commands, commandsFingerprint(cfg))) lines.push({ group: 'Files', mark: 'ok', what: 'the workflow matches factory.yaml' });
    else lines.push({ group: 'Files', mark: 'missing', what: 'the workflow was rendered for other sign-in or command settings than factory.yaml has', fix: edited.includes(WORKFLOW) ? replace! : repair, stopsRuns: true });
  }
  return lines;
}

/** Whether `factory settings set <name>` works for this project: as `set.ts` decides who does the change. */
function settable(name: string, m: Manifest | undefined, own: string | null): boolean {
  if (catalogEntry(name) === undefined || m === undefined) return false;
  const v = m.factoryVersion;
  if (m.cliSha256 === own) return true;
  // A release that has the command does it itself; for 1.1.0 yours changes factory.yaml alone.
  if (compareVersions(v, FIRST_WITH_COMMANDS) >= 0) return v !== FACTORY_VERSION;
  // Only settings that need no re-install are asked about for 1.1.0.
  return v === '1.1.0';
}

/**
 * `other`: the project's factory is another one than this, so what this one refuses may be no problem.
 * `set`: the command that sets `name`, or `byHand` where that command does not work.
 */
function settingsOf(p: Project, yaml: string, other: boolean, now: Date, set: (name: string, value: string, byHand: string) => string, factory: Command): { cfg: FactoryConfig | undefined; lines: CheckLine[] } {
  const byHand = `correct factory.yaml on ${p.defaultBranch}`;
  /** What repairs a problem of validate-config, which starts with the setting it is about. */
  const fixOf = (what: string): string => {
    if (/^thirdParty: (?!image:).*older than/.test(what)) return `${factory('update')} (it renews the entries that the installer wrote and nobody changed)`;
    // The schema writes `agents.0.auth`, which a person types as `agents[0].auth`.
    const name = /^([\w.[\]-]+): /.exec(what.replace(/^factory\.yaml: /, ''))?.[1]?.replace(/\.(\d+)(?=\.|$)/g, '[$1]');
    return name === undefined ? byHand : set(name, '<value>', byHand);
  };
  const problem = (what: string): CheckLine => (other
    ? { group: 'Settings', mark: 'warning', what, fix: `correct factory.yaml on ${p.defaultBranch}; ${ANOTHER}, so check with the project's own: node ${CLI_PATH} validate-config` }
    : { group: 'Settings', mark: 'missing', what, fix: fixOf(what), stopsRuns: true });
  let cfg: FactoryConfig;
  try {
    cfg = parseConfig(yaml, 'factory.yaml');
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    // The parser quotes the file's text, which may hold a secret.
    if (e.message.startsWith('Invalid YAML')) return { cfg: undefined, lines: [problem('factory.yaml is not valid YAML')] };
    return { cfg: undefined, lines: e.message.split('\n').slice(1).map((l) => problem(`factory.yaml: ${shownProblem(l.replace(/^\s*-\s*/, ''))}`)) };
  }
  const lines = validateConfigProblems(cfg, now).map((x) => problem(shownProblem(x)));
  if (deployPlaceholder(cfg)) {
    lines.push({ group: 'Settings', mark: 'missing', what: 'deploy.command is still the placeholder, and a gate deploys', fix: set('deploy.command', "'<the command that deploys>'", `write the command that deploys in factory.yaml on ${p.defaultBranch}`), stopsRuns: true });
  }
  const named = cfg.codeHost.defaultBranch;
  if (named !== p.defaultBranch) {
    lines.push({ group: 'Settings', mark: 'missing', what: `codeHost.defaultBranch is ${shownProblem(named)}, but the default branch on GitHub is ${p.defaultBranch}, so \`factory run\` stops`, fix: set('codeHost.defaultBranch', shellArg(p.defaultBranch), `set codeHost.defaultBranch to ${p.defaultBranch} in factory.yaml on ${p.defaultBranch}`), stopsRuns: true });
  }
  return { cfg, lines: lines.length > 0 ? lines : [{ group: 'Settings', mark: 'ok', what: 'factory.yaml is valid' }] };
}

/** Whether `factory setup` makes what is missing: it only adds, and makes no environment with nobody to approve. */
async function setupMakes(n: Need, cfg: FactoryConfig, gh: GhCliClient): Promise<boolean> {
  if (n.kind === 'environment') return n.reviewed === true && cfg.reviewers.length > 0;
  if (n.kind !== 'secret' || n.environment === undefined) return true;
  if (!Object.values(cfg.gates).some((g) => g.includes('deploy'))) return false;
  return cfg.deploy.approval !== 'environment' || cfg.reviewers.length > 0 || (await gh.environmentState(n.environment)).state !== 'missing';
}

/**
 * The agent's secret under Sign-in, everything else `needs` knows under GitHub. `setup`: the command that makes what
 * is missing, for an admin.
 */
async function needLines(p: Project, cfg: FactoryConfig | undefined, gh: GhCliClient, take: () => Why, repository: Awaited<ReturnType<GhCliClient['repository']>>, setup: string | undefined): Promise<CheckLine[]> {
  if (cfg === undefined) {
    return [
      { group: 'Sign-in', mark: 'unknown', what: "the agent's secret: not checked until factory.yaml can be read" },
      { group: 'GitHub', mark: 'unknown', what: 'secrets, labels, environment and Actions settings: not checked until factory.yaml can be read' },
    ];
  }
  const lines: CheckLine[] = hasCiAgent(cfg) ? [] : [{ group: 'Sign-in', mark: 'ok', what: 'no agent runs in CI, so no secret is needed' }];
  // Unknown owner: as for an organisation, whose secrets may come from a list that was not read.
  for (const n of needs(cfg, p.repo, repository?.organisation !== false)) {
    const group = n.signIn === true ? 'Sign-in' : 'GitHub';
    take();
    const { status, note, how } = await n.check(gh).catch(() => ({ status: 'could not check (needs admin access)' as const, note: undefined, how: undefined }));
    const what = `${n.what}${note ?? ''}`;
    if (status === 'ok') lines.push({ group, mark: 'ok', what: n.signIn === true ? `${what} (only its name can be checked)` : what });
    else if (status === 'missing') {
      // A note: it is there, in another case or without reviewers, and setup changes nothing that is there.
      const repaired = repository?.admin === true && setup !== undefined && note === undefined && await setupMakes(n, cfg, gh);
      lines.push({ group, mark: 'missing', what: n.optional === true ? `${what} (optional)` : what, fix: repaired ? setup : how ?? n.how, ...(n.optional === true ? {} : { stopsRuns: true }) });
    }
    else lines.push(unread(group, what, take()));
  }
  return lines;
}

/** Whether a CODEOWNERS pattern covers the path. */
function covers(pattern: string, path: string): boolean {
  const anchored = pattern.replace(/\/$/, '').includes('/');
  const globs: Record<string, string> = { '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' };
  const body = pattern.replace(/^\//, '').replace(/\*\*\/|\*\*|\*|\?|[.+^${}()|[\]\\]/g, (m) => globs[m] ?? `\\${m}`);
  // `dir/*` holds the files of the folder, not those of its folders.
  const under = pattern.endsWith('/') ? '.*' : pattern.endsWith('/*') ? '' : '(?:/.*)?';
  return new RegExp(`${anchored ? '^' : '(?:^|/)'}${body}${under}$`).test(path);
}

/** The factory paths with one person as only owner, or with none, in the CODEOWNERS that GitHub reads. */
async function factoryOwners(read: Read): Promise<{ path: string; one: string[]; none: string[] } | undefined> {
  for (const [at, path] of CODEOWNERS_PATHS.entries()) {
    const text = await read(path);
    if (text === undefined) continue;
    const rules = text.split('\n').map((l) => l.replace(/#.*/, '').trim().split(/\s+/)).filter(([pattern]) => pattern !== '');
    // GitHub never reads a CODEOWNERS after this one; one before it would take its place, so that path still counts.
    const ignored = new Set<string>(CODEOWNERS_PATHS.slice(at + 1).map((p) => `/${p}`));
    const one: string[] = [];
    const none: string[] = [];
    for (const factory of PROTECTED_OWNED_PATHS.filter((p) => !ignored.has(p))) {
      // A folder is judged by a file in it that no rule names.
      const file = factory.slice(1) + (factory.endsWith('/') ? '\u0001' : '');
      // The last matching rule wins, also one that names no owner.
      const rule = [...rules].reverse().find(([pattern]) => covers(pattern!, file));
      if (rule === undefined) continue;
      const owners = new Set(rule.slice(1));
      const [first] = owners;
      if (first === undefined) none.push(factory);
      // A team has a slash.
      else if (owners.size === 1 && !first.includes('/')) one.push(factory);
    }
    return { path, one, none };
  }
  return undefined;
}

/** At most three, then how many more. */
const named = (paths: string[]): string => `${paths.slice(0, 3).join(', ')}${paths.length > 3 ? ` and ${paths.length - 3} more` : ''}`;

async function branchLines(p: Project, run: Runner, gh: GhCliClient, take: () => Why, files: Why, read: Read | undefined, factory: Command, setup: string | undefined): Promise<CheckLine[]> {
  const b = p.defaultBranch;
  const page = `turn it on at https://github.com/${p.repo}/settings/branches`;
  const line = (state: Tri, why: Why, yes: string, no: string, whether: string, fix = page): CheckLine => {
    if (state === 'yes') return { group: 'GitHub', mark: 'ok', what: yes };
    if (state === 'no') return { group: 'GitHub', mark: 'warning', what: no, fix };
    return unread('GitHub', whether, why);
  };
  const unreadable = 'unreadable' as const;
  take();
  const stale = await gh.staleReviewDismissal(b).then(
    ({ classic, rules }): Tri => (classic === 'yes' || rules === 'yes' ? 'yes' : classic === 'no' && rules === 'no' ? 'no' : unreadable),
    (): Tri => unreadable,
  );
  const staleWhy = take();
  const approval = await gh.approvalRules(b).catch(() => ({ pullRequest: unreadable, required: unreadable, codeOwners: unreadable }));
  const why = take();
  // Where no rule requires a pull request, setup adds one that also dismisses stale approvals. It changes none that is there.
  const off = approval.pullRequest === 'no' && await ownRule(run, p.repo, b) === true;
  const fix = off ? `the rule "${ruleName(b)}" is there but requires no pull request (it may be off): turn it on at https://github.com/${p.repo}/settings/rules`
    : approval.pullRequest === 'no' ? setup : undefined;
  const lines = [line(stale, staleWhy, `${b} dismisses stale pull request approvals`, `approvals stay valid after new commits on ${b}`, `whether ${b} dismisses stale pull request approvals`, fix)];
  const required = line(approval.required, why, `${b} requires a pull request with approval`, `no pull request with approval is required on ${b}`, `whether a pull request with approval is required on ${b}`, fix);
  // 0 approvals: what `factory setup` makes when one person can write, who could not approve their own pull request.
  if (approval.pullRequest !== 'yes' || approval.required === 'yes') lines.push(required);
  else {
    // With code-owner review somebody else may have to approve: that is said by the code-owner lines.
    const nobody = approval.required === 'no' && approval.codeOwners !== 'yes';
    lines.push({ group: 'GitHub', mark: 'ok', what: `${b} requires a pull request${nobody ? ', with no approval: nobody else has to approve a change' : ''}` });
    if (approval.required !== 'no') lines.push(required);
  }
  if (approval.codeOwners === 'unreadable') lines.push(unread('GitHub', `whether a code owner's approval is required on ${b}`, why));
  if (approval.codeOwners === 'yes') {
    const whose = 'who owns the factory files in CODEOWNERS';
    if (read === undefined) lines.push(unread('GitHub', whose, files));
    else {
      try {
        const owners = await factoryOwners(read);
        if (owners !== undefined && owners.none.length > 0) lines.push({ group: 'GitHub', mark: 'warning', what: `${named(owners.none)} ${owners.none.length === 1 ? 'has' : 'have'} no code owner`, fix: `to move the factory block back to the end of ${owners.path}, ${factory('update')}` });
        if (owners !== undefined && owners.one.length > 0) lines.push({ group: 'GitHub', mark: 'warning', what: `one code owner cannot approve their own pull request: ${named(owners.one)}`, fix: `add a second owner, or a team, to the factory lines of ${owners.path}` });
      } catch {
        lines.push(unread('GitHub', whose, take()));
      }
    }
  }
  return lines;
}

async function changeLines(p: Project, gh: GhCliClient, take: () => Why, factory: Command): Promise<CheckLine[]> {
  take();
  const changes = await gh.openFactoryChanges(p.defaultBranch).catch(() => null);
  if (changes === null) return [unread('Changes', 'open factory changes', take())];
  const shown = changes.slice(0, 50);
  const count = shown.length === 0 ? 'no open factory changes' : `${shown.length} open factory change${shown.length === 1 ? '' : 's'}${changes.length > shown.length ? ' and more' : ''}`;
  return [
    { group: 'Changes', mark: 'ok', what: count },
    ...shown.filter((c) => c.behind).map((c): CheckLine => {
      const what = `#${c.number} (${c.branch}) is behind the workflow or factory files of ${p.defaultBranch}`;
      if (c.deployed) return { group: 'Changes', mark: 'warning', what: `${what}, and is already deployed`, fix: 'merge it, do not update it: a change deploys once' };
      return { group: 'Changes', mark: 'warning', what, fix: factory('update --open-changes') };
    }),
    // No update repairs these.
    ...shown.filter((c) => c.edited && !c.deployed).map((c): CheckLine => ({
      group: 'Changes', mark: 'warning', what: `#${c.number} (${c.branch}) changed the workflow or factory files itself, which stops the factory`,
      fix: `revert its own changes to .github/workflows and .factory on ${c.branch}, then comment /factory on its pull request`,
    })),
  ];
}

const clean = (l: CheckLine): CheckLine => ({ ...l, what: plain(l.what), ...(l.fix === undefined ? {} : { fix: plain(l.fix) }) });

/** The open pull request of `factory setup`; undefined when there is none or it cannot be read. */
async function setupPull(p: Project, run: Runner): Promise<{ number: number; url: string } | undefined> {
  const r = await run('gh', ['api', `repos/${p.repo}/pulls?state=open&head=${p.repo.split('/')[0]}:${SETUP_BRANCH}`]);
  try {
    const [pull] = JSON.parse(r.stdout) as { number?: unknown; html_url?: unknown }[];
    return r.exitCode === 0 && typeof pull?.number === 'number' && typeof pull.html_url === 'string' ? { number: pull.number, url: pull.html_url } : undefined;
  } catch {
    return undefined;
  }
}

/** `repoGiven`: check was given --repo, so the factory commands it names need it too. */
export async function inspect(p: Project, run: Runner, now: Date, own: string | null = ownCliHash(), repoGiven = false): Promise<{ lines: CheckLine[]; projectVersion: string | null }> {
  const factory: Command = (rest) => `factory ${rest}${repoGiven ? ` --repo ${p.repo}` : ''}`;
  const watch = watched(run);
  const gh = new GhCliClient(watch.run, p.repo);
  const i = await installed(p, watch.run).catch(() => undefined);
  if (i === 'none') {
    const open = await setupPull(p, watch.run);
    const line = (what: string, fix: string): CheckLine => ({ group: 'Files', mark: 'missing', what, fix, stopsRuns: true });
    return {
      lines: [open === undefined
        ? line('the factory is not installed', factory('setup'))
        : line(`the factory is not installed: pull request #${open.number} sets it up and is not merged`, `read factory.yaml in ${plain(open.url)} and merge it, then run ${factory('setup')}`)],
      projectVersion: null,
    };
  }
  const files = watch.take();
  const m = i?.manifest;
  const settings = i === undefined
    ? { cfg: undefined, lines: [{ group: 'Settings', mark: 'unknown', what: 'factory.yaml: not checked, the files could not be read', ...(files === 'admin' ? { admin: true as const } : {}) } as const] }
    : settingsOf(p, i.yaml, m === undefined || m.factoryVersion !== FACTORY_VERSION || m.cliSha256 !== own, now,
      (name, value, byHand) => (settable(name, m, own) ? factory(`settings set ${shellArg(name)} ${value}`) : byHand), factory);
  // Only an admin changes GitHub with setup, which also refuses a project without its workflow.
  const repository = await gh.repository();
  const setup = i?.files.get(WORKFLOW) === undefined ? undefined : factory('setup');
  const lines: CheckLine[] = [
    ...(i === undefined ? [unread('Files', files === 'admin' ? `the files of ${p.defaultBranch} could not be read` : `the files of ${p.defaultBranch}`, files)] : fileLines(p, i, settings.cfg, own, factory)),
    ...settings.lines,
    ...await needLines(p, settings.cfg, gh, watch.take, repository, setup),
    ...await branchLines(p, watch.run, gh, watch.take, files, i?.read, factory, repository?.admin === true ? setup : undefined),
    ...await changeLines(p, gh, watch.take, factory),
  ];
  lines.sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group));
  return { lines: lines.map(clean), projectVersion: m?.factoryVersion ?? null };
}

export function render(lines: CheckLine[], repo: string): string {
  const out = [`Checked ${plain(repo)} on GitHub, its default branch.`, ''];
  let group = '';
  for (const l of lines) {
    out.push(`${(l.group === group ? '' : l.group).padEnd(10)}${l.mark.padEnd(9)}${l.what}`);
    group = l.group;
    if (l.mark !== 'ok' && l.fix !== undefined) out.push(`${' '.repeat(19)}fix: ${l.fix}`);
  }
  const count = (mark: Mark): number => lines.filter((l) => l.mark === mark).length;
  out.push('', `${count('ok')} ok, ${count('missing')} missing, ${count('warning')} warning${count('warning') === 1 ? '' : 's'}, ${count('unknown')} unknown.`);
  if (lines.some((l) => l.admin === true)) out.push('Some things could not be read with your login: ask an admin to run factory check.');
  return `${out.join('\n')}\n`;
}

export function exitCode(lines: CheckLine[]): 0 | 1 {
  return lines.some((l) => l.mark === 'missing' && l.stopsRuns === true) ? 1 : 0;
}
