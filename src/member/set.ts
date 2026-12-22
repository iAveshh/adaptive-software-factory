// `factory settings set` and `unset`: change settings of factory.yaml with a pull request. Everything is read at the
// default branch and checked before anything is pushed; the member's checkout is not touched.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse as parseYaml } from 'yaml';
import { PRELUDE_PATH } from '../ci/script.js';
import type { FullRunner } from '../cli/runner.js';
import { plain, shellArg, shownProblem, shownWritten } from '../cli/settings.js';
import { modelWarnings, validateConfigProblems } from '../cli/stage.js';
import { ConfigError, parseConfig } from '../config/load.js';
import { factoryConfigSchema, REVIEWER_HARNESSES, type FactoryConfig, type Harness, type Tier } from '../config/schema.js';
import { compareVersions, getAdapter } from '../harness/index.js';
import { installFactory, type InstallResult } from '../install/install.js';
import { localRunModel, runModel } from '../review/level.js';
import type { Setting } from '../settings/catalog.js';
import { SETTINGS } from '../settings/catalog.js';
import { catalogEntry, EditError, getSetting, readValue, segmentsOf, setSetting, unsetSetting, type Segment } from '../settings/edit.js';
import { FACTORY_VERSION } from '../version.js';
import { CLI_PATH, MANIFEST, manifestOf, ownCli, ownCliHash, RELEASES, WORKFLOW } from './check.js';
import { findProject, ProjectError, trustedFile, validRepo, type Project } from './project.js';
import { cloneDefault, git, needWorkflowScope, propose, type Clone } from './propose.js';

/** The first release with `settings set` and `update`. */
export const FIRST_WITH_COMMANDS = '1.2.0';
/**
 * Release 1.1.0 has no command of its own, so yours changes its factory.yaml: only these settings (a change of them
 * needs no file written again), and only models its Claude Code knows.
 */
export const V1_1_0 = {
  claudeCode: '2.1.354',
  settings: `pullRequest.titleStyle client codeHost.kind codeHost.defaultBranch model agents[].model localModel stack.testRetries
    stack.baselineTests tiers.default tiers.rules[].tier tiers.rules[].paths tiers.rules[].labels gates.low gates.medium
    gates.high reviewers deploy.adapter deploy.command deploy.approval deploy.timeoutSeconds aiReview.depth aiReview.level
    aiReview.model aiReview.levels.low.model aiReview.levels.balanced.model aiReview.levels.max.model aiReview.secondLook.level
    aiReview.e2e.ready aiReview.e2e.readyTimeoutSeconds aiReview.rules[].paths aiReview.rules[].check ci.requiredChecks
    ci.waitMinutes jira.site jira.cloudId jira.people.<name> jira.blocksLinkType branchUpdate.auto telemetry.optIn
    thirdParty[].name thirdParty[].version thirdParty[].license thirdParty[].reviewedAt thirdParty[].source`.split(/\s+/),
};
/** An edited one of these would leave the workflow and the tool not matching, which stops every run. */
const GUARDED = [WORKFLOW, PRELUDE_PATH, CLI_PATH];
/** Where the factory's own files are: what `--replace` may name. */
const FACTORY_FILES = /^\.(claude|agents|github|factory)\//;
const MAX_DIFF = 60;
const MAX_TITLE = 200;
/** A value on the terminal and in the pull request: whole, unless it is huge. */
const MAX_SHOWN = 4000;

export const SET_USAGE = 'usage: factory settings set <name> <value> [<name> <value> ...] | unset <name> ... [--repo <owner>/<name>] [--dry-run] [--replace <file>]';

/** Wrong use of the command: exit 2. */
export class WrongUse extends ProjectError {}

export interface Deps {
  cwd: string;
  run: FullRunner;
  /** For tests only: where the clone comes from, the factory.mjs and the registry an install takes. */
  host?: string;
  cli?: string;
  registry?: string;
}

interface Change { name: string; entry: Setting; typed: string | undefined; value: unknown }

/** The setting names, as a person types one. */
const NAMES = SETTINGS.map((s) => s.path.replaceAll('[]', '[0]'));

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

const nearest = (name: string): string => {
  const [a, b, c] = NAMES.map((n) => [distance(name.toLowerCase(), n.toLowerCase()), n] as const).sort((x, y) => x[0] - y[0]).map((x) => x[1]);
  return `${a}, ${b} or ${c}`;
};

interface Args { repo?: string; replace: string[]; dryRun: boolean; changes: Change[] }

const isSecret = (s: string): boolean => shownProblem(s) !== plain(s);
/** A secret in any string of a parsed value, keys too. */
const holdsSecret = (v: unknown): boolean =>
  typeof v === 'string' ? isSecret(v) : typeof v === 'object' && v !== null && Object.entries(v).some(([k, x]) => isSecret(k) || holdsSecret(x));

/** Only the three options are options: a value may start with a dash. */
function parseArgs(argv: string[], unset: boolean): Args {
  const out: Args = { replace: [], dryRun: false, changes: [] };
  const words: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const option = /^--(repo|replace)(?:=(.*))?$/s.exec(a);
    if (a === '--') {
      words.push(...argv.slice(i + 1));
      break;
    }
    if (a === '--dry-run') out.dryRun = true;
    else if (option !== null) {
      const value = option[2] ?? argv[++i];
      if (value === undefined) throw new WrongUse(SET_USAGE);
      if (option[1] === 'replace') out.replace.push(value);
      else if (out.repo !== undefined || !validRepo(value)) throw new WrongUse(SET_USAGE);
      else out.repo = value;
    } else words.push(a);
  }
  if (words.length === 0) throw new WrongUse(SET_USAGE);
  for (const file of out.replace) {
    if (!GUARDED.includes(file) && (!FACTORY_FILES.test(file) || file.split('/').includes('..'))) throw new WrongUse(`--replace takes one of ${GUARDED.join(', ')}, or another factory file that a warning names`);
  }
  for (let i = 0; i < words.length; i += unset ? 1 : 2) {
    const name = words[i]!;
    const typed = unset ? undefined : words[i + 1];
    // First of all, and never repeated: a name or a value may be a secret.
    if (isSecret(name) || (segmentsOf(name) ?? []).some((s) => isSecret(String(s)))) {
      throw new ProjectError('a setting name looks like a secret, and secrets do not belong in factory.yaml: set it with gh secret set');
    }
    const secretValue = (): ProjectError => new ProjectError(`the value of ${plain(name)} looks like a secret, and secrets do not belong in factory.yaml: set it with gh secret set`);
    if (typed !== undefined && isSecret(typed)) throw secretValue();
    const entry = catalogEntry(name);
    if (entry === undefined) throw new WrongUse(name === '--help' || name === '-h' ? SET_USAGE : `there is no setting \`${shownProblem(name.slice(0, 100))}\`; did you mean ${nearest(name.slice(0, 100))}?`);
    if (out.changes.some((c) => c.name === name)) throw new WrongUse(`name ${name} once`);
    if (!unset && typed === undefined) throw new WrongUse(`${name} has no value: ${SET_USAGE}`);
    let value: unknown;
    try {
      value = typed === undefined ? undefined : readValue(name, typed);
    } catch (e) {
      throw new WrongUse((e as Error).message);
    }
    // YAML escapes may hide in the typed text what the value then holds.
    if (holdsSecret(value)) throw secretValue();
    out.changes.push({ name, entry, typed, value });
  }
  return out;
}

/** The new factory.yaml. */
function apply(text: string, changes: Change[]): string {
  try {
    return changes.reduce((t, c) => (c.typed === undefined ? unsetSetting(t, c.name) : setSetting(t, c.name, c.value)), text);
  } catch (e) {
    if (e instanceof EditError) throw new ProjectError(e.message);
    throw e;
  }
}

function yamlOf(text: string): unknown {
  try {
    return parseYaml(text) as unknown;
  } catch {
    // The parser quotes the file's text, which may hold a secret.
    throw new ProjectError('factory.yaml is not valid YAML: correct it by hand');
  }
}

/** The config, when the schema takes it, and what validate-config says against it. */
function judge(text: string, now: Date, pin: string | undefined): { cfg?: FactoryConfig; problems: string[] } {
  try {
    const cfg = parseConfig(text, 'factory.yaml');
    return { cfg, problems: validateConfigProblems(cfg, now, pin) };
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    return { problems: e.message.split('\n').slice(1).map((l) => l.replace(/^\s*-\s*/, '')) };
  }
}

/** Whether the project's factory is one whose factory.yaml yours may only edit; throws when yours may do nothing. */
function legacy(repo: string, manifest: { factoryVersion: string; cliSha256: string }, own: string | null): boolean {
  // The same file, whatever its number.
  if (manifest.cliSha256 === own) return false;
  const v = manifest.factoryVersion;
  const first = compareVersions(v, FIRST_WITH_COMMANDS) >= 0;
  if (first && v !== FACTORY_VERSION) throw new ProjectError(`${repo} has factory ${v} and yours is ${FACTORY_VERSION}: install that one with npm install -g ${RELEASES}/v${v}/factory-${v}.tgz`);
  if (!first && v === '1.1.0') return true;
  throw new ProjectError(`${repo} has another build of factory ${v} than yours: run \`factory update\` first`);
}

/** Whether a change of this setting needs files written again, given the CI agent before and after. */
function needsRender(entry: Setting, configs: unknown[]): boolean {
  const harness = (c: unknown): unknown => (c as { agents?: { harness?: unknown }[]; harness?: unknown } | null)?.agents?.[0]?.harness ?? (c as { harness?: unknown } | null)?.harness;
  return entry.reinstall && (entry.reinstallFor === undefined || configs.some((c) => harness(c) === entry.reinstallFor));
}

interface Plan {
  render: boolean;
  /** Undefined when nothing changes. */
  text: string | undefined;
  before: unknown;
  after: unknown;
  warnings: string[];
  /** What else a change of a model setting reaches. */
  reach: string[];
}

/** The settings that give an agent its model. */
const MODEL_SETTINGS = ['model', 'agents[].model', 'localModel'];
const REVIEWER = 'the AI reviewer';
const ADVISOR = 'the advisor';

/** The model one run of the reviewer or the advisor gets; `own` when it does not come from the agent's run. */
interface Use { role: string; key: string; model: string | undefined; own: boolean; used: boolean }

/**
 * Every model the reviewer and the advisor resolve to, in CI and in local runs. The reviewer takes the model of its
 * review level, else `aiReview.model`, else the model of the run. The advisor takes `advisor.model` where the agent has
 * an advisor of its own; else its fallback is the `reviewer` subagent, which runs on the model of the run.
 */
function uses(cfg: FactoryConfig): Use[] {
  const out: Use[] = [];
  const tiers: Tier[] = ['low', 'medium', 'high'];
  const places: [local: boolean, harness: Harness][] = [...cfg.agents.map((a): [boolean, Harness] => [false, a.harness]), ...cfg.localHarnesses.map((h): [boolean, Harness] => [true, h])];
  for (const [local, h] of places) {
    const run = local ? localRunModel : runModel;
    const adapter = getAdapter(h);
    const advisor = adapter.advisor === 'native' && (local || adapter.ciAuth(cfg.agents[0]!).advisor) ? cfg.advisor.model : undefined;
    out.push({ role: ADVISOR, key: `${ADVISOR} ${local} ${h}`, model: advisor ?? run(cfg, h, 'build'), own: advisor !== undefined, used: cfg.advisor.enabled });
    if (!(REVIEWER_HARNESSES as readonly Harness[]).includes(h)) continue;
    for (const tier of tiers) {
      for (const stage of ['ai-review', 'second-look']) {
        const model = run(cfg, h, stage, tier);
        // Its own when it stays without any model of the run.
        const own = run({ ...cfg, localModel: undefined, agents: [] }, h, stage, tier) !== undefined;
        out.push({ role: REVIEWER, key: `${REVIEWER} ${local} ${h} ${tier} ${stage}`, model, own, used: cfg.aiReview.enabled && (stage === 'ai-review' || cfg.aiReview.secondLook?.enabled === true) });
      }
    }
  }
  return out;
}

/** The reviewer and the advisor in use whose model the change moves through the model of their run. */
function alsoReached(before: FactoryConfig | undefined, after: FactoryConfig | undefined): string[] {
  // A file that cannot be read in full: no way to tell, so both.
  if (before === undefined || after === undefined) return [REVIEWER, ADVISOR];
  const was = new Map(uses(before).map((u) => [u.key, u]));
  const moved = uses(after).filter((u) => u.used && !u.own && was.has(u.key) && was.get(u.key)!.model !== u.model);
  return [REVIEWER, ADVISOR].filter((role) => moved.some((u) => u.role === role));
}

const sentence = (reach: string[]): string => `This also changes the model of ${reach.join(' and ')}.`;

/** `['tiers', 'rules', 1, 'tier']` as a person types it. */
const nameOf = (segments: Segment[]): string =>
  segments.map((s, i) => (typeof s === 'number' ? `[${s}]` : /^[A-Za-z_][A-Za-z0-9_-]*$/.test(s) ? `${i === 0 ? '' : '.'}${s}` : `[${JSON.stringify(s)}]`)).join('');

/** The settings that the schema needs and the file does not hold. */
function missingIn(data: unknown): Segment[][] {
  const r = factoryConfigSchema.safeParse(data);
  if (r.success) return [];
  return r.error.issues
    .filter((i) => ['invalid_type', 'invalid_value', 'invalid_union'].includes(i.code))
    .map((i) => i.path as Segment[])
    .filter((path) => path.length > 0 && getSetting(data, path) === undefined);
}

const listed = (names: string[]): string => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`);

/** Why the new file is not valid: a setting that is missing beside another says so in plain words. */
function notValid(changes: Change[], before: unknown, after: unknown, added: string[]): string {
  const had = missingIn(before).map(nameOf);
  const missing = missingIn(after).filter((m) => !had.includes(nameOf(m)));
  if (missing.length === 0) return `factory.yaml would not be valid, so nothing was changed: ${added.map(shownProblem).join('; ')}`;
  const names = missing.map(nameOf);
  const parent = missing[0]!.slice(0, -1);
  const sets = changes.filter((c) => c.typed !== undefined);
  // What was removed is needed by what stays.
  const removed = changes.some((c) => c.typed === undefined && names.some((n) => n === c.name || n.startsWith(`${c.name}.`)));
  if (removed || sets.length === 0) {
    const where = parent.length === 0 ? '' : ` while ${plain(nameOf(parent))} has other settings`;
    return `factory.yaml would not be valid, so nothing was changed: ${listed(names.map(plain))} ${names.length > 1 ? 'are' : 'is'} needed${where}`;
  }
  const near = sets.filter((c) => isDeepStrictEqual(segmentsOf(c.name)!.slice(0, parent.length), parent));
  const given = (near.length > 0 ? near : sets).map((c) => c.name);
  const together = [...names, ...given].map((n) => `${shellArg(plain(n))} <value>`).join(' ');
  const rest = added.filter((x) => !names.some((n) => x.startsWith(`${n.replace(/\[(\d+)\]/g, '.$1')}: `)));
  const them = names.length > 1 ? 'them' : 'it';
  return [
    `${listed(names.map(plain))} ${names.length > 1 ? 'are' : 'is'} not set, and ${listed(given.map(plain))} ${given.length > 1 ? 'need' : 'needs'} ${them}, so nothing was changed. Give them together: factory settings set ${together}`,
    ...rest.map(shownProblem),
  ].join('; ');
}

/** Reads the default branch and checks the change. */
async function plan(p: Project, a: Args, d: Deps, now: Date): Promise<Plan> {
  const read = async (path: string): Promise<string | undefined> => (await trustedFile(p, path, d.run))?.toString('utf8');
  const yaml = await read('factory.yaml');
  if (yaml === undefined) throw new ProjectError(`${p.repo} has no factory.yaml file on ${p.defaultBranch} (a link is not followed): install the factory first`);
  const manifest = manifestOf(await read(MANIFEST));
  if (manifest === undefined) throw new ProjectError(`${p.repo} has no readable ${MANIFEST} on ${p.defaultBranch}: install the factory first`);
  const old = legacy(p.repo, manifest, ownCliHash(d.cli ?? ownCli()));
  // First the edit: it says best what is wrong with a file it cannot read.
  const text = apply(yaml, a.changes);
  const before = yamlOf(yaml);
  const after = yamlOf(text);
  if (isDeepStrictEqual(before, after)) return { render: false, text: undefined, before, after, warnings: [], reach: [] };
  const pin = old ? V1_1_0.claudeCode : undefined;
  const had = judge(yaml, now, pin);
  const next = judge(text, now, pin);
  const added = next.problems.filter((x) => !had.problems.includes(x));
  if (added.length > 0) throw new ProjectError(notValid(a.changes, before, after, added));
  const render = a.changes.some((c) => needsRender(c.entry, [before, after]));
  if (old) {
    const no = a.changes.filter((c) => !V1_1_0.settings.includes(c.entry.path));
    if (render || no.length > 0) throw new ProjectError(`${p.repo} has factory ${manifest.factoryVersion}, and this change needs more than factory.yaml: run \`factory update\` first`);
  }
  if (!render && a.replace.length > 0) throw new WrongUse('--replace has no use here: this change does not write the workflow again');
  const reach = a.changes.some((c) => MODEL_SETTINGS.includes(c.entry.path)) ? alsoReached(had.cfg, next.cfg) : [];
  return { render, text, before, after, warnings: next.cfg === undefined ? [] : modelWarnings(next.cfg), reach };
}

/** The lines of a diff, with no password and no control character. */
const shownLines = (diff: string): string[] => diff.replace(/\n$/, '').split('\n').map((l) => shownProblem(l));

/** git's diff of what is not committed, of the files given. */
async function diffOf(c: Clone, files: string[], run: FullRunner): Promise<string> {
  // A file that is new is in the diff only when git knows of it.
  await git(run, c.dir, ['add', '-f', '-N', '--', ...files]);
  return (await git(run, c.dir, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--', ...files])).stdout;
}

/** The installer's warnings speak of its own `--force`, which this command does not have. */
const forThisCommand = (warning: string): string =>
  warning
    .replace(/^([^:]+)(: .*)re-run with --force to overwrite$/s, '$1$2run this again with --replace $1 to overwrite it')
    .replace(/; --pins shipped with --force, .*$/s, '; `factory install --pins shipped --force` takes the reviewed ones');

/** Of the files an install left alone: those that differ only because .gitattributes checked them out with CRLF. */
async function crlfOnly(c: Clone, files: string[], run: FullRunner): Promise<string[]> {
  const out: string[] = [];
  for (const file of files) {
    if (!readFileSync(join(c.dir, file)).includes('\r\n')) continue;
    const attr = await git(run, c.dir, ['check-attr', 'eol', '--', file]);
    // Unchanged for git: what is different from the commit is the line endings alone.
    if (attr.stdout.trim().endsWith(': crlf') && (await git(run, c.dir, ['diff', '--quiet', '--', file])).exitCode === 0) out.push(file);
  }
  return out;
}

const eolLines = (files: string[]): string => files.map((f) => `\`${f} text eol=lf\``).join(', ');

/** Writes the workflow and the other factory files again; the files that changed. */
async function render(c: Clone, a: Args, d: Deps, now: Date, old: string): Promise<{ files: string[]; warnings: string[] }> {
  const install = (replace: string[]): InstallResult => {
    const cli = d.cli ?? ownCli();
    try {
      return installFactory({ target: c.dir, replace, now, ...(cli === undefined ? {} : { cliPath: cli }), ...(d.registry === undefined ? {} : { registryPath: d.registry }) });
    } catch (e) {
      const why = (e as Error).message.split('\n').map((l) => l.trim()).join(' ');
      // A release older than 180 days refuses to install.
      throw new ProjectError(why.startsWith('third-party registry check failed') ? `your factory ${FACTORY_VERSION} is too old to write the workflow: run \`factory update\` (${why})` : why);
    }
  };
  const first = install(a.replace);
  const crlf = await crlfOnly(c, first.skipped, d.run);
  if (crlf.some((f) => GUARDED.includes(f))) {
    throw new ProjectError(`.gitattributes gives ${crlf.join(', ')} CRLF line endings, so the factory takes ${crlf.length > 1 ? 'them' : 'it'} for edited by hand, and nothing was changed. Add to the end of .gitattributes, in a pull request of its own, then run this again: ${eolLines(crlf)}`);
  }
  const edited = first.skipped.filter((f) => GUARDED.includes(f));
  if (edited.length > 0) {
    // With the old factory.yaml, so the diff holds what was edited by hand and not what the setting changes.
    writeFileSync(join(c.dir, 'factory.yaml'), old);
    install([...a.replace, ...edited]);
    const lines = shownLines(await diffOf(c, edited, d.run));
    const cut = lines.length > MAX_DIFF ? [`(${lines.length - MAX_DIFF} more lines)`] : [];
    process.stderr.write(`${[...lines.slice(0, MAX_DIFF).map((l) => l.slice(0, 200)), ...cut].join('\n')}\n`);
    throw new ProjectError(`${edited.join(', ')}: edited by hand, so this change would leave the workflow and the tool not matching, and nothing was changed. To overwrite, run again with ${edited.map((f) => `--replace ${f}`).join(' ')}`);
  }
  // What a rewrite takes away from the workflow, and the files that were left alone.
  const warnings = first.warnings.filter((w) => w.startsWith(`${WORKFLOW}: `) || first.skipped.some((f) => w.startsWith(`${f}: `)));
  const ofCrlf = (w: string): string | undefined => crlf.find((f) => w.startsWith(`${f}: `));
  return {
    files: first.written,
    warnings: warnings.map((w) => {
      const file = ofCrlf(w);
      return file === undefined ? forThisCommand(w) : `${file}: left as is, because .gitattributes gives it CRLF line endings; add ${eolLines([file])} there`;
    }),
  };
}

// ---------- the pull request ----------

const fenceFor = (s: string, least: number): string => '`'.repeat(Math.max(least, ...[...s.matchAll(/`+/g)].map((m) => m[0].length + 1)));
/** A code span that `s`, one line, cannot leave. */
function code(s: string): string {
  const fence = fenceFor(s, 1);
  const pad = s.startsWith('`') || s.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${s}${pad}${fence}`;
}

const valueOf = (data: unknown, name: string): string => {
  const v = getSetting(data, segmentsOf(name)!);
  return v === undefined ? 'not set' : shownWritten(v, MAX_SHOWN);
};

/** Whether changes are being built; undefined when GitHub does not say. */
async function openChanges(p: Project, run: FullRunner): Promise<boolean | undefined> {
  const r = await run('gh', ['api', `repos/${p.repo}/pulls?state=open&per_page=100`]);
  try {
    const pulls = JSON.parse(r.stdout) as { head?: { ref?: unknown } }[];
    return r.exitCode === 0 ? pulls.some((x) => String(x.head?.ref).startsWith('factory/')) : undefined;
  } catch {
    return undefined;
  }
}

function body(a: Args, pl: Plan, files: string[], warnings: string[], open: boolean | undefined): string {
  const unsafe = a.changes.filter((c) => c.entry.safe !== true);
  const lines = unsafe.length === 0 ? [] : [`**This can lower a protection:** ${unsafe.map((c) => code(plain(c.name))).join(', ')}`, ''];
  if (pl.reach.length > 0) lines.push(`**${sentence(pl.reach)}**`, '');
  lines.push(`\`factory settings ${a.changes[0]!.typed === undefined ? 'unset' : 'set'}\` changes \`factory.yaml\`.`, '');
  for (const c of a.changes) {
    lines.push(`- ${code(plain(c.name))}: ${c.entry.what}`, `  - Old: ${code(valueOf(pl.before, c.name))}`, `  - New: ${code(valueOf(pl.after, c.name))}`);
  }
  lines.push('', pl.render
    ? `The workflow and the factory files were written again with factory ${FACTORY_VERSION}. Files in this pull request: ${files.map(code).join(', ')}.`
    : 'The workflow was not written again: this change needs only `factory.yaml`.');
  if (pl.render && open !== false) lines.push('', `${open === true ? 'Factory changes are open' : 'If factory changes are open'}: after you merge this, update their branches from the default branch.`);
  if (warnings.length > 0) {
    const text = warnings.map(shownProblem).join('\n');
    const fence = fenceFor(text, 3);
    lines.push('', 'Warnings:', '', fence, text, fence);
  }
  return lines.join('\n');
}

const slug = (names: string[]): string => names.join('-').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60).replace(/^-+|-+$/g, '');

/** `factory: set <first name> and N more`, at most MAX_TITLE characters. */
function titleOf(verb: string, names: string[]): string {
  const head = `factory: ${verb} `;
  const more = names.length > 1 ? ` and ${names.length - 1} more` : '';
  const first = plain(names[0]!);
  const room = MAX_TITLE - head.length - more.length;
  return `${head}${first.length > room ? `${first.slice(0, room - 3)}...` : first}${more}`;
}

/** The open pull request of this branch, if there is one. */
async function existing(p: Project, branch: string, run: FullRunner): Promise<{ number: number; url: string } | undefined> {
  const r = await run('gh', ['api', `repos/${p.repo}/pulls?state=open&head=${p.repo.split('/')[0]}:${branch}`]);
  if (r.exitCode !== 0) throw new ProjectError(`could not read the pull requests of ${p.repo}`);
  const [pull] = JSON.parse(r.stdout) as { number: number; html_url: string }[];
  return pull === undefined ? undefined : { number: pull.number, url: plain(pull.html_url) };
}

const say = (line: string): boolean => process.stdout.write(`${line}\n`);

export async function changeSettings(argv: string[], unset: boolean, d: Deps, now: Date = new Date()): Promise<number> {
  const a = parseArgs(argv, unset);
  const find = (): Promise<Project> => findProject({ cwd: d.cwd, run: d.run, ...(a.repo === undefined ? {} : { repo: a.repo }) });
  // The default branch may move between reading it and cloning it: then once more.
  for (let attempt = 0; attempt < 2; attempt++) {
    const p = await find();
    const pl = await plan(p, a, d, now);
    if (pl.text === undefined) {
      say(`nothing to change: ${a.changes.map((c) => `${plain(c.name)} is ${valueOf(pl.before, c.name)}`).join(', ')}`);
      return 0;
    }
    const names = a.changes.map((c) => c.name);
    const id = createHash('sha256').update(JSON.stringify([p.sha, a.changes.map((c) => [c.name, c.typed ?? null])])).digest('hex').slice(0, 8);
    const branch = `factory-settings/${slug(names)}-${id}`;
    if (!a.dryRun) {
      const pull = await existing(p, branch, d.run);
      if (pull !== undefined) {
        say(`Pull request #${pull.number} is already open for this change: ${pull.url}`);
        return 0;
      }
      if (pl.render) await needWorkflowScope(d.run);
    }
    const c = await cloneDefault(p, d.run, d.host);
    try {
      if (c.sha !== p.sha) continue;
      const config = join(c.dir, 'factory.yaml');
      if (!lstatSync(config).isFile()) throw new ProjectError('factory.yaml is a link, which is not followed');
      const old = readFileSync(config, 'utf8');
      writeFileSync(config, apply(old, a.changes));
      const rendered = pl.render ? await render(c, a, d, now, old) : { files: [], warnings: [] };
      const files = [...new Set(['factory.yaml', ...rendered.files])];
      const warnings = [...pl.warnings, ...rendered.warnings];
      for (const x of a.changes) say(`${plain(x.name)}: ${valueOf(pl.before, x.name)} -> ${valueOf(pl.after, x.name)}`);
      if (pl.reach.length > 0) say(sentence(pl.reach));
      for (const w of warnings) process.stderr.write(`warning: ${shownProblem(w)}\n`);
      if (a.dryRun) {
        say(shownLines(await diffOf(c, files, d.run)).join('\n'));
        say('--dry-run: nothing was pushed, and no pull request was opened');
        return 0;
      }
      const text = body(a, pl, files, warnings, pl.render ? await openChanges(p, d.run) : undefined);
      const url = await propose(p, c, { branch, title: titleOf(unset ? 'unset' : 'set', names), body: text, files }, d.run);
      const number = /\/(\d+)$/.exec(url)?.[1];
      say(`Opened pull request${number === undefined ? '' : ` #${number}`}: ${url}`);
      say(`The change applies after you merge it into ${shellArg(plain(p.defaultBranch))}.`);
      return 0;
    } finally {
      c.remove();
    }
  }
  throw new ProjectError('the default branch changed while this ran, twice: run it again');
}
