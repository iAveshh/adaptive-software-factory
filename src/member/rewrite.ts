// What `settings set` and `update` share: check a factory.yaml, write the factory files into a clone with the
// installer, refuse what was edited by hand, and put text into a pull request.
import { join } from 'node:path';
import { PRELUDE_PATH } from '../ci/script.js';
import type { FullRunner } from '../cli/runner.js';
import { shownProblem } from '../cli/settings.js';
import { validateConfigProblems } from '../cli/stage.js';
import { ConfigError, parseConfig } from '../config/load.js';
import type { FactoryConfig } from '../config/schema.js';
import { installFactory, type InstallResult } from '../install/install.js';
import { parse as parseYaml } from 'yaml';
import { CLI_PATH, ownCli, WORKFLOW } from './check.js';
import { ProjectError, WrongUse, type Project } from './project.js';
import { git, type Clone } from './propose.js';

/** An edited one of these would leave the workflow and the tool not matching, which stops every run. */
export const GUARDED = [WORKFLOW, PRELUDE_PATH, CLI_PATH];
/** Where the factory's own files are: what `--replace` may name. */
const FACTORY_FILES = /^\.(claude|agents|github|factory)\//;
const MAX_DIFF = 60;

export function checkReplace(replace: string[]): void {
  for (const file of replace) {
    if (!GUARDED.includes(file) && (!FACTORY_FILES.test(file) || file.split('/').includes('..'))) throw new WrongUse(`--replace takes one of ${GUARDED.join(', ')}, or another factory file that a warning names`);
  }
}

export function yamlOf(text: string): unknown {
  try {
    return parseYaml(text) as unknown;
  } catch {
    // The parser quotes the file's text, which may hold a secret.
    throw new ProjectError('factory.yaml is not valid YAML: correct it by hand');
  }
}

/** The config, when the schema takes it, and what validate-config says against it. */
export function judge(text: string, now: Date, pin: string | undefined): { cfg?: FactoryConfig; problems: string[] } {
  try {
    const cfg = parseConfig(text, 'factory.yaml');
    return { cfg, problems: validateConfigProblems(cfg, now, pin) };
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    return { problems: e.message.split('\n').slice(1).map((l) => l.replace(/^\s*-\s*/, '')) };
  }
}

/** The lines of a diff, with no password and no control character. */
export const shownLines = (diff: string): string[] => diff.replace(/\n$/, '').split('\n').map((l) => shownProblem(l));

/** git's diff of what is not committed, of the files given. */
export async function diffOf(c: Clone, files: string[], run: FullRunner): Promise<string> {
  // A file that is new is in the diff only when git knows of it.
  await git(run, c.dir, ['add', '-f', '-N', '--', ...files]);
  return (await git(run, c.dir, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--', ...files])).stdout;
}

/** The installer's warnings speak of its own `--force`, which these commands do not have. */
const forThisCommand = (warning: string): string =>
  warning.replace(/^([^:]+)(: .*)re-run with --force to overwrite$/s, '$1$2run this again with --replace $1 to overwrite it');

export interface RenderDeps {
  run: FullRunner;
  /** For tests only: the factory.mjs and the registry an install takes. */
  cli?: string;
  registry?: string;
}

export interface Rendered {
  /** The files that changed. */
  files: string[];
  /** The files that were left alone because they were edited by hand. */
  skipped: string[];
  /** Every warning of the installer. */
  all: string[];
  /** What a rewrite takes away from the workflow, and the files that were left alone. */
  warnings: string[];
}

export interface RenderOptions {
  /** What the message calls this. */
  verb: 'change' | 'update';
  /** Said when this factory is too old to install. */
  tooOld: string;
  owner?: string;
  /** Run before the diff of a hand-edited file is made. */
  beforeDiff?: () => void;
}

/** Writes the workflow and the other factory files of this program into the clone. */
export async function render(c: Clone, replaced: string[], d: RenderDeps, now: Date, o: RenderOptions): Promise<Rendered> {
  const install = (replace: string[]): InstallResult => {
    const cli = d.cli ?? ownCli();
    try {
      return installFactory({ target: c.dir, replace, now, ...(o.owner === undefined ? {} : { owner: o.owner }), ...(cli === undefined ? {} : { cliPath: cli }), ...(d.registry === undefined ? {} : { registryPath: d.registry }) });
    } catch (e) {
      const why = (e as Error).message.split('\n').map((l) => l.trim()).join(' ');
      // A release older than 180 days refuses to install.
      throw new ProjectError(why.startsWith('third-party registry check failed') ? `${o.tooOld} (${why})` : why);
    }
  };
  const first = install(replaced);
  const installed = new Set([...first.written, ...first.unchanged, ...first.skipped]);
  const unknown = replaced.find((f) => !installed.has(f));
  if (unknown !== undefined) throw new WrongUse(`--replace ${shownProblem(unknown)}: the factory writes no such file here, so nothing was changed`);
  const edited = first.skipped.filter((f) => GUARDED.includes(f));
  if (edited.length > 0) {
    o.beforeDiff?.();
    install([...replaced, ...edited]);
    const lines = shownLines(await diffOf(c, edited, d.run));
    const cutOff = lines.length > MAX_DIFF ? [`(${lines.length - MAX_DIFF} more lines)`] : [];
    process.stderr.write(`${[...lines.slice(0, MAX_DIFF).map((l) => l.slice(0, 200)), ...cutOff].join('\n')}\n`);
    throw new ProjectError(`${edited.join(', ')}: edited by hand, so this ${o.verb} would leave the workflow and the tool not matching, and nothing was changed. Above: your file (-) and what the factory writes (+). To overwrite, run again with ${edited.map((f) => `--replace ${f}`).join(' ')}`);
  }
  const warnings = first.warnings.filter((w) => w.startsWith(`${WORKFLOW}: `) || first.skipped.some((f) => w.startsWith(`${f}: `)));
  return { files: first.written, skipped: first.skipped, all: first.warnings, warnings: warnings.map(forThisCommand) };
}

// ---------- text of a pull request ----------

const fenceFor = (s: string, least: number): string => '`'.repeat(Math.max(least, ...[...s.matchAll(/`+/g)].map((m) => m[0].length + 1)));

/** A code span that `s`, one line, cannot leave. */
export function code(s: string): string {
  const fence = fenceFor(s, 1);
  const pad = s.startsWith('`') || s.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${s}${pad}${fence}`;
}

/** The lines of a code block that `s` cannot leave. */
export function fenced(s: string, language = ''): string[] {
  const fence = fenceFor(s, 3);
  return [`${fence}${language}`, s, fence];
}

export const cut = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 3)}...` : s);

/** How many factory changes are being built (100 pull requests are read); undefined when GitHub does not say. */
export async function openChanges(p: Project, run: FullRunner): Promise<number | undefined> {
  const r = await run('gh', ['api', `repos/${p.repo}/pulls?state=open&per_page=100`]);
  try {
    const pulls = JSON.parse(r.stdout) as { head?: { ref?: unknown } }[];
    return r.exitCode === 0 ? pulls.filter((x) => String(x.head?.ref).startsWith('factory/')).length : undefined;
  } catch {
    return undefined;
  }
}
