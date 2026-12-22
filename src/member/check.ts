// `factory check`: what is missing or wrong in a project, and the fix. Everything is read at the default branch with
// the member's gh, GET only; nothing is written, on GitHub or on disk.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { commandsFingerprint, signInFingerprint } from '../ci/sign-in.js';
import { PRELUDE_PATH } from '../ci/script.js';
import { deployPlaceholder, needs, plain, shownProblem } from '../cli/settings.js';
import { validateConfigProblems } from '../cli/stage.js';
import { ConfigError, parseConfig } from '../config/load.js';
import type { FactoryConfig } from '../config/schema.js';
import type { GhCliClient, Tri } from '../github/client.js';
import { compareVersions } from '../harness/index.js';
import { CODEOWNERS_PATHS, onlyRefsDiffer, PROTECTED_OWNED_PATHS } from '../install/install.js';
import { FACTORY_VERSION } from '../version.js';
import { trustedFile, type Project, type Runner } from './project.js';

export type Mark = 'ok' | 'missing' | 'warning' | 'unknown';
export interface CheckLine { group: 'Files' | 'Settings' | 'Sign-in' | 'GitHub' | 'Changes'; mark: Mark; what: string; fix?: string; stopsRuns?: true }

const GROUPS: CheckLine['group'][] = ['Files', 'Settings', 'Sign-in', 'GitHub', 'Changes'];
const ASK_ADMIN = 'ask an admin to run factory check';
const MANIFEST = '.factory/MANIFEST.json';
const CLI_PATH = '.factory/factory.mjs';
const WORKFLOW = '.github/workflows/factory.yml';
const RELEASES = 'https://github.com/iAveshh/adaptive-software-factory/releases/download';
const REINSTALL = 'in a clone of the project: factory install --target . (then commit what it changes)';
const INSTALL = 'in a clone of the project: factory install --target . --harness claude-code --client <name> --owner @<you>';
const OTHER_VERSION = "your factory is another version than the project's";
/** Requests for files that run at the same time. */
const PARALLEL = 8;

const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');

/** The hash of the factory.mjs that came with this program: what its install writes into a project. */
function ownCliHash(): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  // Next to the bundle, or in dist/ from the source.
  for (const path of [join(here, 'factory.mjs'), resolve(here, '..', '..', 'dist', 'factory.mjs')]) {
    try {
      return sha256(readFileSync(path));
    } catch {
      /* not this one */
    }
  }
  return null;
}

interface Manifest { factoryVersion: string; cliSha256: string; files: Record<string, string>; workflowActions?: unknown; writtenPins?: Record<string, string> }

function manifestOf(text: string | undefined): Manifest | undefined {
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

async function inParallel<T>(items: string[], f: (item: string) => Promise<T>): Promise<T[]> {
  const out: T[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    for (let i = next++; i < items.length; i = next++) out[i] = await f(items[i]!);
  }));
  return out;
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

function versionLine(version: string): CheckLine {
  const newer = compareVersions(version, FACTORY_VERSION);
  if (newer === 0) return { group: 'Files', mark: 'ok', what: `version ${version}` };
  if (newer < 0) return { group: 'Files', mark: 'warning', what: `the project has factory ${version}, older than yours (${FACTORY_VERSION})`, fix: REINSTALL };
  return { group: 'Files', mark: 'warning', what: `the project has factory ${version}, newer than yours (${FACTORY_VERSION}), which may not know a new setting`, fix: `npm install -g ${RELEASES}/v${version}/factory-${version}.tgz` };
}

function fileLines(p: Project, i: Installed, cfg: FactoryConfig | undefined, own: string | null): CheckLine[] {
  const lines: CheckLine[] = [];
  const gone = (path: string): CheckLine => ({ group: 'Files', mark: 'missing', what: `${path} is not on ${p.defaultBranch}`, fix: REINSTALL, stopsRuns: true });
  const workflow = i.files.get(WORKFLOW);
  const m = i.manifest;
  if (m === undefined) lines.push({ group: 'Files', mark: 'unknown', what: `${MANIFEST} could not be read, so the factory files were not checked` });
  else lines.push(versionLine(m.factoryVersion));
  for (const path of [WORKFLOW, CLI_PATH]) if (i.files.get(path) === undefined) lines.push(gone(path));

  const hash = workflow === undefined ? undefined : /FACTORY_PRELUDE:\s*["']?([0-9a-f]{64})/.exec(workflow)?.[1];
  const prelude = i.files.get(PRELUDE_PATH);
  // As the workflow compares it: $(cat) drops the ending newlines.
  const preludeOk = hash === undefined || (prelude !== undefined && sha256(prelude.replace(/\n+$/, '')) === hash);

  if (m !== undefined) {
    const expected = Object.entries({ ...m.files, [CLI_PATH]: m.cliSha256 });
    let same = 0;
    for (const [path, want] of expected) {
      const text = i.files.get(path);
      if (text !== undefined && (path === WORKFLOW ? onlyRefsDiffer(text, want, m.workflowActions, m.writtenPins ?? {}) : sha256(text) === want)) {
        same += 1;
        continue;
      }
      // A line of its own says these.
      if (text === undefined && (path === WORKFLOW || path === CLI_PATH || (path === PRELUDE_PATH && !preludeOk))) continue;
      lines.push(text === undefined
        ? { group: 'Files', mark: 'warning', what: `${path} is not on ${p.defaultBranch}`, fix: REINSTALL }
        : { group: 'Files', mark: 'warning', what: `${path} is not as the install left it`, fix: 'to replace every edited factory file: factory install --target . --force' });
    }
    if (same === expected.length) lines.push({ group: 'Files', mark: 'ok', what: `${same} factory files are as the install left them` });
  }

  if (hash !== undefined) {
    lines.push(preludeOk
      ? { group: 'Files', mark: 'ok', what: 'the workflow runs the prelude.sh it was rendered with' }
      : { group: 'Files', mark: 'missing', what: `${PRELUDE_PATH} is not the one the workflow was rendered with`, fix: REINSTALL, stopsRuns: true });
  }

  const written = (name: string): string[] => [...(workflow ?? '').matchAll(new RegExp(`${name}:\\s*["']?([0-9a-f]{64})`, 'g'))].map((x) => x[1]!);
  const [signIn, commands] = [written('FACTORY_SIGN_IN'), written('FACTORY_COMMANDS')];
  if (signIn.length + commands.length > 0) {
    const whether = 'whether the workflow matches factory.yaml';
    // Another build may compute them differently.
    if (m === undefined || own === null || m.cliSha256 !== own) lines.push({ group: 'Files', mark: 'unknown', what: `${whether}: ${OTHER_VERSION}` });
    else if (cfg === undefined) lines.push({ group: 'Files', mark: 'unknown', what: `${whether}: factory.yaml cannot be read` });
    else if (signIn.every((s) => s === signInFingerprint(cfg)) && commands.every((s) => s === commandsFingerprint(cfg))) lines.push({ group: 'Files', mark: 'ok', what: 'the workflow matches factory.yaml' });
    else lines.push({ group: 'Files', mark: 'missing', what: 'the workflow was rendered for other sign-in or command settings than factory.yaml has', fix: REINSTALL, stopsRuns: true });
  }
  return lines;
}

/** `other`: the project's factory is another one than this, so what this one refuses may be no problem. */
function settingsOf(p: Project, yaml: string, other: boolean, now: Date): { cfg: FactoryConfig | undefined; lines: CheckLine[] } {
  const problem = (what: string): CheckLine => (other
    ? { group: 'Settings', mark: 'warning', what, fix: `${OTHER_VERSION}, so this may be no problem` }
    : { group: 'Settings', mark: 'missing', what, fix: `correct factory.yaml on ${p.defaultBranch}`, stopsRuns: true });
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
  if (deployPlaceholder(cfg) && Object.values(cfg.gates).some((g) => g.includes('deploy'))) {
    lines.push({ group: 'Settings', mark: 'missing', what: 'deploy.command is still the placeholder, and a gate deploys', fix: `write the command that deploys in factory.yaml on ${p.defaultBranch}`, stopsRuns: true });
  }
  const named = cfg.codeHost.defaultBranch;
  if (named !== p.defaultBranch) {
    lines.push({ group: 'Settings', mark: 'missing', what: `codeHost.defaultBranch is ${shownProblem(named)}, but the default branch on GitHub is ${p.defaultBranch}`, fix: `set codeHost.defaultBranch to ${p.defaultBranch} in factory.yaml on ${p.defaultBranch}`, stopsRuns: true });
  }
  return { cfg, lines: lines.length > 0 ? lines : [{ group: 'Settings', mark: 'ok', what: 'factory.yaml is valid' }] };
}

/** The agent's secret under Sign-in, everything else `needs` knows under GitHub. */
async function needLines(p: Project, cfg: FactoryConfig | undefined, gh: GhCliClient): Promise<CheckLine[]> {
  if (cfg === undefined) {
    return [
      { group: 'Sign-in', mark: 'unknown', what: "the agent's secret: not checked until factory.yaml can be read" },
      { group: 'GitHub', mark: 'unknown', what: 'secrets, labels, environment and Actions settings: not checked until factory.yaml can be read' },
    ];
  }
  const repository = await gh.repository();
  const lines: CheckLine[] = [];
  // Unknown owner: as for an organisation, whose secrets may come from a list that was not read.
  for (const n of needs(cfg, p.repo, repository?.organisation !== false)) {
    const group = n.signIn === true ? 'Sign-in' : 'GitHub';
    const { status, note } = await n.check(gh).catch(() => ({ status: 'could not check (needs admin access)' as const, note: undefined }));
    const what = `${n.what}${note ?? ''}`;
    if (status === 'ok') lines.push({ group, mark: 'ok', what: n.signIn === true ? `${what} (only its name can be checked)` : what });
    else if (status === 'missing') lines.push({ group, mark: 'missing', what: n.optional === true ? `${what} (optional)` : what, fix: n.how, ...(n.optional === true ? {} : { stopsRuns: true }) });
    else lines.push({ group, mark: 'unknown', what, fix: ASK_ADMIN });
  }
  return lines;
}

/** The one person who owns every factory line of the CODEOWNERS that GitHub reads, or undefined. */
async function onlyOwner(read: Read): Promise<{ path: string; one: boolean } | undefined> {
  for (const path of CODEOWNERS_PATHS) {
    const text = await read(path);
    if (text === undefined) continue;
    // The last line of a pattern wins.
    const rules = new Map(text.split('\n').map((l) => l.replace(/#.*/, '').trim().split(/\s+/)).map(([pattern, ...owners]) => [pattern!, owners]));
    const factory = PROTECTED_OWNED_PATHS.flatMap((x) => (rules.has(x) ? [rules.get(x)!] : []));
    const owners = new Set((factory.length > 0 ? factory : [rules.get('*') ?? []]).flat());
    const [first] = owners;
    return { path, one: owners.size === 1 && !first!.includes('/') };
  }
  return undefined;
}

async function branchLines(p: Project, gh: GhCliClient, read: Read | undefined): Promise<CheckLine[]> {
  const b = p.defaultBranch;
  const fix = `turn it on at https://github.com/${p.repo}/settings/branches`;
  const line = (state: Tri, yes: string, no: string, whether: string): CheckLine => {
    if (state === 'yes') return { group: 'GitHub', mark: 'ok', what: yes };
    if (state === 'no') return { group: 'GitHub', mark: 'warning', what: no, fix };
    return { group: 'GitHub', mark: 'unknown', what: whether, fix: ASK_ADMIN };
  };
  const unreadable = 'unreadable' as const;
  const stale = await gh.staleReviewDismissal(b).then(
    ({ classic, rules }): Tri => (classic === 'yes' || rules === 'yes' ? 'yes' : classic === 'no' && rules === 'no' ? 'no' : unreadable),
    (): Tri => unreadable,
  );
  const approval = await gh.approvalRules(b).catch(() => ({ required: unreadable, codeOwners: unreadable }));
  const lines = [
    line(stale, `${b} dismisses stale pull request approvals`, `${b} does not dismiss stale pull request approvals`, `whether ${b} dismisses stale pull request approvals`),
    line(approval.required, `${b} requires a pull request with approval`, `no pull request with approval is required on ${b}`, `whether a pull request with approval is required on ${b}`),
  ];
  if (approval.codeOwners === 'yes' && read !== undefined) {
    try {
      const owner = await onlyOwner(read);
      if (owner?.one === true) lines.push({ group: 'GitHub', mark: 'warning', what: 'one code owner cannot approve their own pull request', fix: `add a second owner, or a team, to the factory lines of ${owner.path}` });
    } catch {
      lines.push({ group: 'GitHub', mark: 'unknown', what: 'who owns the factory files in CODEOWNERS', fix: ASK_ADMIN });
    }
  }
  return lines;
}

async function changeLines(p: Project, gh: GhCliClient): Promise<CheckLine[]> {
  const changes = await gh.openFactoryChanges();
  if (changes === null) return [{ group: 'Changes', mark: 'unknown', what: 'open factory changes', fix: ASK_ADMIN }];
  const shown = changes.slice(0, 50);
  const count = shown.length === 0 ? 'no open factory changes' : `${shown.length} open factory change${shown.length === 1 ? '' : 's'}${changes.length > shown.length ? ' and more' : ''}`;
  return [
    { group: 'Changes', mark: 'ok', what: count },
    ...shown.filter((c) => c.workflowBehind).map((c): CheckLine => ({ group: 'Changes', mark: 'warning', what: `#${c.number} (${c.branch}) is behind a changed workflow file`, fix: `gh pr update-branch ${c.number} --repo ${p.repo}` })),
  ];
}

const clean = (l: CheckLine): CheckLine => ({ ...l, what: plain(l.what), ...(l.fix === undefined ? {} : { fix: plain(l.fix) }) });

export async function inspect(p: Project, gh: GhCliClient, run: Runner, now: Date, own: string | null = ownCliHash()): Promise<{ lines: CheckLine[]; projectVersion: string | null }> {
  const i = await installed(p, run).catch(() => undefined);
  if (i === 'none') return { lines: [{ group: 'Files', mark: 'missing', what: 'the factory is not installed', fix: INSTALL, stopsRuns: true }], projectVersion: null };
  const m = i?.manifest;
  const settings = i === undefined
    ? { cfg: undefined, lines: [{ group: 'Settings', mark: 'unknown', what: 'factory.yaml: not checked, the files could not be read', fix: ASK_ADMIN } as const] }
    : settingsOf(p, i.yaml, m === undefined || m.factoryVersion !== FACTORY_VERSION || m.cliSha256 !== own, now);
  const lines: CheckLine[] = [
    ...(i === undefined ? [{ group: 'Files', mark: 'unknown', what: `the files of ${p.defaultBranch} could not be read`, fix: ASK_ADMIN } as const] : fileLines(p, i, settings.cfg, own)),
    ...settings.lines,
    ...await needLines(p, settings.cfg, gh),
    ...await branchLines(p, gh, i?.read),
    ...await changeLines(p, gh),
  ];
  lines.sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group));
  return { lines: lines.map(clean), projectVersion: m?.factoryVersion ?? null };
}

export async function checkProject(p: Project, gh: GhCliClient, run: Runner, now: Date, own?: string | null): Promise<CheckLine[]> {
  return (await inspect(p, gh, run, now, own)).lines;
}

export function render(lines: CheckLine[], repo: string): string {
  const out = [`Checked ${plain(repo)} on GitHub, its default branch.`, ''];
  let group = '';
  for (const l of lines) {
    out.push(`${(l.group === group ? '' : l.group).padEnd(10)}${l.mark.padEnd(9)}${l.what}`);
    group = l.group;
    if (l.mark !== 'ok' && l.fix !== undefined) out.push(`${' '.repeat(19)}${l.fix === ASK_ADMIN ? '' : 'fix: '}${l.fix}`);
  }
  const count = (mark: Mark): number => lines.filter((l) => l.mark === mark).length;
  out.push('', `${count('ok')} ok, ${count('missing')} missing, ${count('warning')} warning${count('warning') === 1 ? '' : 's'}, ${count('unknown')} unknown.`);
  if (lines.some((l) => l.fix === ASK_ADMIN)) out.push('Some things could not be read with your login: ask an admin to run factory check.');
  return `${out.join('\n')}\n`;
}

export function exitCode(lines: CheckLine[]): 0 | 1 {
  return lines.some((l) => l.mark === 'missing' && l.stopsRuns === true) ? 1 : 0;
}
