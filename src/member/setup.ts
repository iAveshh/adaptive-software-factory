// `factory setup`: from a project to a running factory. It reads the project in a clean clone of the default branch,
// asks a few questions, writes the factory's files there and checks them, lists the GitHub changes, asks once, makes
// them and opens one pull request. A second run does what is still missing. The member's checkout is not touched.
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import picomatch from 'picomatch';
import { stackCommandPrefixes } from '../ci/prefixes.js';
import { onTerminal, type FullRunner, type OnTerminal } from '../cli/runner.js';
import { plain, shellArg, shownProblem } from '../cli/settings.js';
import { agentSecretName, hasCiAgent, type FactoryConfig } from '../config/schema.js';
import { GhCliClient } from '../github/client.js';
import { detectStack, TEST_COMMAND_UNSET, type DetectedStack } from '../install/detect.js';
import { installFactory, validEnvironment, type InstallOptions, type InstallResult } from '../install/install.js';
import { OWNER_RE } from '../install/remembered.js';
import { highRiskPaths } from '../install/risk.js';
import { askLine, Stopped } from './ask.js';
import { inspect, ownCli, ownCliHash, SETUP_BRANCH as BRANCH, WORKFLOW } from './check.js';
import { look, make, ReviewersRefused, type Change, type Look, type Made } from './github-setup.js';
import { api, findProject, ProjectError, trustedFile, validRepo, WrongUse, type Project } from './project.js';
import { cloneDefault, commit, git, needWorkflowScope, openPull, openRequest, propose, type Clone } from './propose.js';
import { code, fenced, GUARDED, installedFactory, judge, say } from './rewrite.js';
import { atStop } from './temp.js';

export const SETUP_USAGE = `usage: factory setup [--repo <owner>/<name>] [--client <name>] [--test <command>] [--install <command|none>] [--build <command|none>] [--agents <key|licence|local>]
  [--deploy <command|none>] [--environment <name>] [--deploy-approval <environment|label>] [--deploy-secret <NAME>]... [--owner <@owner>] [--reviewer <login>]... [--high-risk <path|none>]... [--yes] [--yes-github] [--dry-run]`;

export interface SetupDeps {
  /** For tests only: where the clone comes from, the factory.mjs and the registry an install takes. */
  host?: string;
  cli?: string;
  registry?: string;
  /** One answer of the member; undefined when there is no terminal to ask on. */
  line?: (question: string) => Promise<string | undefined>;
  /** Runs a program on the member's terminal, and whether there is one on both sides. */
  terminal?: OnTerminal;
  tty?: boolean;
}

type Answers = NonNullable<InstallOptions['answers']>;
type Runs = Answers['runs'];

const TITLE = 'factory: set up';
const NOTE = '`factory setup` wrote this.';
const FORM = '.github/ISSUE_TEMPLATE/factory-change.yml';
const KEY_PAGE = 'https://console.anthropic.com/settings/keys';
/** GitHub's limit for an environment. */
const MAX_REVIEWERS = 6;
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const DOCS = 'https://github.com/iAveshh/adaptive-software-factory/blob/main/docs';
/** Plans that are known to have no required reviewers for a private repository. Any other plan is not guessed at. */
const PLANS_WITHOUT_REVIEWERS = ['free', 'pro', 'team'];

const options = {
  repo: { type: 'string' }, client: { type: 'string' }, test: { type: 'string' }, install: { type: 'string' }, build: { type: 'string' },
  agents: { type: 'string' }, deploy: { type: 'string' }, environment: { type: 'string' }, 'deploy-approval': { type: 'string' }, 'deploy-secret': { type: 'string', multiple: true },
  owner: { type: 'string' }, reviewer: { type: 'string', multiple: true }, 'high-risk': { type: 'string', multiple: true },
  yes: { type: 'boolean' }, 'yes-github': { type: 'boolean' }, 'dry-run': { type: 'boolean' },
} as const;

const parse = (args: string[]) => parseArgs({ args, options });
type Flags = ReturnType<typeof parse>['values'];

/** What is written to GitHub, to tell a person who stops the command in the middle. */
interface Progress { made: string[]; now?: string; pushed: boolean; release?: () => void }

interface Context {
  p: Project;
  flags: Flags;
  run: FullRunner;
  deps: SetupDeps;
  terminal: OnTerminal;
  /** There is a terminal on both sides, so gh can ask for a secret. */
  tty: boolean;
  admin: boolean;
  private: boolean;
  ownerType: string;
  progress: Progress;
}

/** From the first write on: a signal says what was made. */
function writing(x: Context): Progress {
  const g = x.progress;
  g.release ??= atStop(() => {
    process.stderr.write(`\n${[
      `Stopped while setting up. Made: ${g.made.join(', ') || 'no GitHub setting yet'}.`,
      ...(g.now === undefined ? [] : [`${g.now} may or may not be made.`]),
      ...(g.pushed ? [`The branch ${BRANCH} is on GitHub; its pull request may not be open yet.`] : []),
      'To go on, run `factory setup` again: it does what is still missing.',
    ].join('\n')}\n`);
  });
  return g;
}

// ---------- questions ----------

/** The answer to one question. `flag` says how to answer it without a terminal. */
async function ask(x: Context, question: string, flag: string): Promise<string> {
  const answer = await (x.deps.line ?? askLine)(question);
  if (answer === undefined) throw new WrongUse(`there is no terminal to ask on: add ${flag}`);
  return answer;
}

/** A question with a suggested answer, which `--yes` and Enter take. */
async function suggested(x: Context, question: string, suggestion: string, flag: string): Promise<string> {
  if (x.flags.yes === true) {
    say(`${question}${suggestion} (--yes)`);
    return suggestion;
  }
  return await ask(x, question, flag.startsWith('--yes') ? flag : `${flag}, or --yes for the suggested answer`) || suggestion;
}

async function yesNo(x: Context, question: string, suggestion: 'y' | 'n', flag: string): Promise<boolean> {
  for (;;) {
    const answer = await suggested(x, `${question} ${suggestion === 'y' ? '[Y/n]' : '[y/N]'} `, suggestion, flag);
    if (/^y(es)?$/i.test(answer)) return true;
    if (/^n(o)?$/i.test(answer)) return false;
    say('Type y or n.');
  }
}

const NONE = /^(none|no|n|-)$/i;
const NO_TESTS = 'No tests yet? Type true: every change then counts as tested. Set the real command later with factory settings set stack.testCommand.';
/** What is said when the test command only says yes. */
const UNTESTED = 'No tests run: the test command is `true`, so every change counts as tested. Set the real command with `factory settings set stack.testCommand <command>`.';
const untested = (cfg: FactoryConfig): boolean => cfg.stack.testCommand.trim() === 'true';
/** An answer to a question that asks for the command itself. */
const NOT_A_COMMAND = /^(y|yes|ok|idk|\?)$/i;

/** Whether the command holds what the factory would hide when it shows it. */
function hasPassword(command: string): boolean {
  // `Authorization: Bearer $TOKEN` names a variable, which is no password.
  const rest = command.replace(/Authorization\s*[:=]\s*(?:(?:Bearer|Basic|token)\s+)?\$\{?\w+\}?/gi, '');
  return shownProblem(rest) !== plain(rest);
}

const passwordIn = (what: string): string => `${what} holds what looks like a password or token. factory.yaml is kept in git, where everyone with the code can read it`;
const DEPLOY_PASSWORD = `${passwordIn('the deploy command')}: add --deploy-secret <NAME> and write $NAME in the command in its place`;

/** Why a command cannot be used, or undefined. The password check comes first, so that none is printed. */
function notPlain(name: 'testCommand' | 'installCommand' | 'buildCommand', command: string): string | undefined {
  if (hasPassword(command)) return `${passwordIn(`stack.${name}`)}: leave it out, and have your script read it from the environment`;
  try {
    stackCommandPrefixes({ stack: { testCommand: 'x', [name]: command } } as unknown as FactoryConfig);
    return /[\u0000-\u001f\u007f-\u009f]/.test(command) ? `stack.${name} must be one line` : undefined;
  } catch {
    return `"${plain(command)}" is not one plain command (it may not hold ; | & $ \` < > ( ) * or a comma). Put the steps in one script of your project and give that`;
  }
}

/** A command typed at a question: empty takes `suggestion`, `-` is none. Asked again until it can be used. */
async function typedCommand(x: Context, label: string, name: 'testCommand' | 'installCommand' | 'buildCommand', suggestion: string | undefined, flag: string): Promise<string | undefined> {
  const optional = name !== 'testCommand';
  for (;;) {
    const hint = suggestion === undefined ? (optional ? ' (press Enter for none)' : '') : ` [${plain(suggestion)}]${optional ? ' (- for none)' : ''}`;
    const answer = await ask(x, `${label}${hint}: `, flag) || suggestion;
    if (optional && (answer === undefined || NONE.test(answer))) return undefined;
    if (answer === undefined || NONE.test(answer)) {
      say(NO_TESTS);
      continue;
    }
    const why = NOT_A_COMMAND.test(answer) ? 'Type the command itself, for example: npm test' : notPlain(name, answer);
    if (why === undefined) return answer;
    say(why);
  }
}

type Stack = NonNullable<Answers['stack']>;

/** What the project lacks, which makes the first run fail. */
const lacks = (found: DetectedStack | null): string | undefined => found?.warning?.replace(/, so no commands were written$/, '');

const askInstall = (x: Context): Promise<string | undefined> => typedCommand(x, 'Command that installs its dependencies first', 'installCommand', undefined, '--install <command|none>');

/** The commands: the flags, else what was detected and the member accepted or typed. undefined: the detected ones as they are. */
async function commands(x: Context, found: DetectedStack | null): Promise<Stack | undefined> {
  const detected = found === null || found.testCommand === TEST_COMMAND_UNSET ? undefined : found;
  const { test, install, build } = x.flags;
  const flagged = test !== undefined || install !== undefined || build !== undefined;
  const given = (flag: string | undefined, other: string | undefined): string | undefined => (flag === undefined ? other : flag === '' || NONE.test(flag) ? undefined : flag);
  const stack = (testCommand: string, installCommand: string | undefined, buildCommand: string | undefined): Stack => (
    { testCommand, ...(installCommand === undefined ? {} : { installCommand }), ...(buildCommand === undefined ? {} : { buildCommand }) });
  if (detected === undefined) {
    let command = test;
    const why = lacks(found);
    const warned = why === undefined ? '' : `  ! ${plain(why)}`;
    if (command !== undefined && warned !== '') say(warned);
    if (command === undefined) {
      if (x.flags.yes === true) throw new WrongUse("I could not tell how this project's tests are run: add --test <command>");
      say(`I could not tell how this project's tests are run.${warned === '' ? '' : `\n${warned}`}`);
      command = (await typedCommand(x, 'Command that runs all its tests', 'testCommand', undefined, '--test <command>'))!;
    }
    const asked = test === undefined && install === undefined && x.flags.yes !== true;
    return stack(command, asked ? await askInstall(x) : given(install, undefined), given(build, undefined));
  }
  const rows: [string, string | undefined][] = [['Install', given(install, detected.installCommand)], ['Tests', given(test, detected.testCommand)], ['Build', given(build, detected.buildCommand)]];
  say(`Commands for this project, read from ${plain(detected.from)}:`);
  for (const [name, command] of rows) if (command !== undefined) say(`  ${`${name}:`.padEnd(9)}${plain(command)}`);
  if (detected.also.length > 0) say(`Also found: ${plain(detected.also.join(', '))}. These commands do not cover that part: if it has tests, give one command that runs everything.`);
  const why = lacks(detected);
  if (why !== undefined) say(`  ! ${plain(why)}`);
  if (flagged) return stack(given(test, detected.testCommand)!, given(install, detected.installCommand), given(build, detected.buildCommand));
  if (await yesNo(x, 'Use these commands?', 'y', '--test <command>')) {
    if (detected.installCommand !== undefined || x.flags.yes === true) return undefined;
    const added = await askInstall(x);
    return added === undefined ? undefined : stack(detected.testCommand, added, detected.buildCommand);
  }
  const testCommand = await typedCommand(x, 'Command that runs all the tests', 'testCommand', detected.testCommand, '--test <command>');
  const installCommand = await typedCommand(x, 'Command that installs dependencies first', 'installCommand', detected.installCommand, '--install <command>');
  const buildCommand = await typedCommand(x, 'Command that builds the project', 'buildCommand', detected.buildCommand, '--build <command>');
  return stack(testCommand!, installCommand, buildCommand);
}

const RUNS: Runs[] = ['key', 'licence', 'local'];

async function whoRuns(x: Context): Promise<Runs> {
  if (x.flags.agents !== undefined) return x.flags.agents as Runs;
  say(`\nWho runs the AI agents that write the code?
  1  GitHub, paid with an Anthropic API key
  2  GitHub, paid with one person's Claude subscription
  3  Each team member's own computer
For 1 you need an API key (${KEY_PAGE}), for 2 the token of \`claude setup-token\`; no key yet? Ctrl-C when asked for it is fine: run \`factory setup\` again.`);
  for (;;) {
    const answer = await suggested(x, 'Type 1, 2 or 3 [1]: ', '1', '--agents <key|licence|local>');
    const runs = RUNS[Number(answer) - 1];
    if (runs !== undefined) return runs;
    say('Type 1, 2 or 3.');
  }
}

async function deployCommand(x: Context): Promise<string | undefined> {
  let answer = x.flags.deploy;
  if (answer === undefined && x.flags.yes !== true) {
    say('\nCan the factory deploy a change to a place for trying it out (staging or a sandbox) before you merge it?');
    for (;;) {
      answer = await ask(x, 'Type the command that deploys, or press Enter for no: ', '--deploy <command> or --deploy none');
      if (NOT_A_COMMAND.test(answer)) say('Type the command itself, for example: node scripts/deploy.mjs');
      else if (hasPassword(answer)) say(DEPLOY_PASSWORD);
      else break;
    }
  }
  return answer === undefined || answer === '' || NONE.test(answer) ? undefined : answer;
}

/** As a glob of factory.yaml: a file or folder of the project by its name, else the pattern that was given. */
function pattern(path: string, files: string[]): string {
  const clean = path.replace(/^(\.?\/)+/, '').replace(/\/+$/, '');
  const literal = clean.replace(/[\\*?[\]{}()!|]/g, '\\$&');
  if (files.some((f) => f.startsWith(`${clean}/`))) return `${literal}/**`;
  return files.includes(clean) ? literal : clean;
}

/** The patterns of the typed paths, and the paths that match no file: the factory would protect nothing there. */
function patterns(paths: string[], files: string[]): { found: string[]; unmatched: string[] } {
  const all = paths.map((path) => ({ path, glob: pattern(path, files) }));
  // As src/risk/tier.ts matches them. A `!` would match everything else.
  const matches = (glob: string): boolean => glob !== '' && !glob.startsWith('!') && files.some((f) => picomatch.isMatch(f, glob, { dot: true }));
  return { found: [...new Set(all.map((a) => a.glob))], unmatched: all.filter((a) => !matches(a.glob)).map((a) => a.path) };
}

async function highRisk(x: Context, files: string[]): Promise<string[]> {
  const flag = x.flags['high-risk'];
  if (flag !== undefined) {
    const { found, unmatched } = patterns(flag.filter((f) => !NONE.test(f)), files);
    if (unmatched.length > 0) throw new WrongUse(`--high-risk ${unmatched.map(plain).join(', ')} matches no file of the project: give a path from its top folder, such as src/auth`);
    return found;
  }
  const suggestion = highRiskPaths(files);
  if (suggestion.length === 0) return [];
  const what = suggestion.every((s) => s.endsWith('/**')) ? 'folders' : 'files';
  say(`\nA mistake in these ${what} would likely be costly:\n${suggestion.map((f) => `  ${plain(f)}`).join('\n')}`);
  if (await yesNo(x, 'Have a person approve every change in them?', 'y', '--high-risk <path> or --high-risk none')) return suggestion;
  for (;;) {
    const typed = await ask(x, 'Folders that need that approval, separated by spaces (press Enter for none): ', '--high-risk <path>');
    const { found, unmatched } = patterns(typed.split(/\s+/).filter((f) => f !== '' && !NONE.test(f)), files);
    if (unmatched.length === 0) return found;
    say(`No file of the project matches: ${unmatched.map(plain).join(', ')}. Paths start at its top folder, for example src/auth or **/*.sql.`);
  }
}

/** The logins as GitHub takes them, and one plain line when one cannot review. */
async function checkLogins(x: Context, me: string, given: string[]): Promise<{ logins: string[]; why?: string }> {
  const logins = given.map((l) => l.replace(/^@/, '')).filter((l, i, all) => l !== '' && all.findIndex((o) => o.toLowerCase() === l.toLowerCase()) === i);
  if (logins.length > MAX_REVIEWERS) return { logins, why: `name at most six reviewers (you named ${logins.length}): GitHub takes no more` };
  for (const login of logins) {
    if (login.toLowerCase() === me.toLowerCase()) continue;
    const answer = LOGIN.test(login) ? await api(`repos/${x.p.repo}/collaborators/${login}/permission`, x.p.repo, x.run) as { permission?: unknown; user?: { type?: unknown } } | undefined : undefined;
    if (!['admin', 'write'].includes(String(answer?.permission)) || answer?.user?.type === 'Bot') {
      return { logins, why: `${plain(login)} cannot review: GitHub knows no person with that login who can write to ${x.p.repo}` };
    }
  }
  return { logins };
}

/** Who approves. Without anyone else, on the members' own computers nothing can be high risk. */
async function reviewers(x: Context, me: string, runs: Runs, deploys: boolean, paths: string[]): Promise<{ reviewers: string[]; highRisk: string[] }> {
  if (paths.length === 0 && !deploys && x.flags.reviewer === undefined) return { reviewers: [], highRisk: [] };
  const local = runs === 'local';
  const what = [...(paths.length > 0 ? ['changes in those folders'] : []), ...(deploys ? ['deploys'] : [])].join(' and ');
  const alone = (logins: string[]): boolean => local && !logins.some((l) => l.toLowerCase() !== me.toLowerCase());
  const needed = 'a deploy needs a person who approves it: name at least one login';
  let logins: string[];
  if (x.flags.reviewer !== undefined) {
    const checked = await checkLogins(x, me, x.flags.reviewer);
    if (checked.why !== undefined) throw new WrongUse(checked.why);
    logins = checked.logins;
    // Folders named by flag are not dropped without a word.
    if ((x.flags['high-risk'] ?? []).some((f) => !NONE.test(f)) && (logins.length === 0 || alone(logins))) {
      throw new WrongUse(`--high-risk needs a reviewer who can approve${local ? ', someone else than you' : ''}: name one with --reviewer <login>`);
    }
  } else {
    say(local && paths.length > 0
      ? `\nOn your own computer you open a change's pull request yourself, and GitHub does not let you approve your own.\nSomeone else has to approve ${what}.`
      : `\nWho approves ${what}? GitHub logins, separated by spaces.`);
    const nobody = local && paths.length > 0;
    for (;;) {
      const question = nobody ? 'Their GitHub login (press Enter for nobody): ' : `Their logins [${me}]: `;
      const answer = await suggested(x, question, nobody ? '' : me, '--reviewer <login>');
      const checked = await checkLogins(x, me, NONE.test(answer) ? [] : answer.split(/[\s,]+/));
      const why = checked.why ?? (deploys && !local && checked.logins.length === 0 ? needed : undefined);
      if (why === undefined) {
        logins = checked.logins;
        break;
      }
      // A suggestion that cannot be used would come again for ever.
      if (x.flags.yes === true) throw new WrongUse(why);
      say(why);
    }
  }
  if (deploys && logins.length === 0) {
    if (!local) throw new WrongUse(needed);
    logins = [me];
  }
  if (paths.length > 0 && alone(logins)) {
    say(`Nobody else can approve such a change, and you cannot approve your own, so no folder is marked for approval.${deploys ? ' You approve the deploys.' : ''}`);
    return { reviewers: deploys ? logins : [], highRisk: deploys ? [] : paths };
  }
  if (paths.length > 0 && logins.length === 0) {
    say('Nobody is named, so no folder is marked for approval.');
  }
  return { reviewers: logins, highRisk: paths };
}

const LABEL_WARNING = 'This is weaker: anyone who can add labels can approve a deploy.';

/** The weaker approval, asked for or named by flag and never chosen for the member. */
async function labelApproval(x: Context): Promise<boolean> {
  const flag = x.flags['deploy-approval'];
  if (flag !== undefined) return flag === 'label';
  const question = `The factory can instead wait for a person to add the label factory:deploy-approved. ${LABEL_WARNING}\nUse the label? [y/N] `;
  // --yes takes the suggested answer, which is no.
  if (x.flags.yes === true) {
    say(`${question}n (--yes)`);
    return false;
  }
  const answer = await (x.deps.line ?? askLine)(question);
  if (answer === undefined) throw new WrongUse('there is no terminal to ask on: add --deploy-approval label (weaker), run this on a terminal, or use --deploy none');
  return /^y(es)?$/i.test(answer);
}

/** Whether GitHub is known to refuse required reviewers for this repository. */
async function noReviewerPlan(x: Context, me: string): Promise<boolean> {
  if (!x.private) return false;
  const owner = x.p.repo.split('/')[0]!;
  const path = x.ownerType === 'Organization' ? `orgs/${owner}` : owner.toLowerCase() === me.toLowerCase() ? 'user' : undefined;
  if (path === undefined) return false;
  // Who may not read the plan learns it from GitHub's refusal.
  const answer = await api(path, x.p.repo, x.run).catch(() => undefined) as { plan?: { name?: unknown } } | undefined;
  return PLANS_WITHOUT_REVIEWERS.includes(String(answer?.plan?.name));
}

// ---------- the files ----------

interface Prepared { clone: Clone; cfg: FactoryConfig; yaml: string; installed: InstallResult }

/** Writes the factory's files into the clone and checks them as the factory checks them. */
function installInto(x: Context, clone: Clone, owner: string, answers: Answers): Prepared {
  // The installer's own words for this say that a name git takes is no name.
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(x.p.defaultBranch)) {
    throw new ProjectError(`the factory cannot work with a default branch named ${x.p.defaultBranch}: it takes only letters, digits and . _ / - in that name; nothing was changed`);
  }
  const cli = x.deps.cli ?? ownCli();
  let installed: InstallResult;
  try {
    installed = installFactory({
      target: clone.dir, harness: 'claude-code', client: x.flags.client ?? x.p.repo.split('/')[1]!, owner, defaultBranch: x.p.defaultBranch, answers,
      ...(cli === undefined ? {} : { cliPath: cli }), ...(x.deps.registry === undefined ? {} : { registryPath: x.deps.registry }),
    });
  } catch (e) {
    throw new ProjectError(`${(e as Error).message.split('\n').map((l) => l.trim()).join(' ')}; nothing was changed`);
  }
  const taken = installed.skipped.filter((f) => GUARDED.includes(f));
  if (taken.length > 0) throw new ProjectError(`${x.p.repo} has its own ${taken.join(', ')}, which the factory needs: move it away on ${x.p.defaultBranch}, then run this again. Nothing was changed`);
  const file = join(clone.dir, 'factory.yaml');
  if (!lstatSync(file).isFile()) throw new ProjectError('factory.yaml is a link, which is not followed');
  const yaml = readFileSync(file, 'utf8');
  const { cfg, problems } = judge(yaml, new Date(), undefined);
  if (cfg === undefined || problems.length > 0) throw new ProjectError(`the set-up would not work, so nothing was changed: ${problems.map(shownProblem).join('; ')}`);
  return { clone, cfg, yaml, installed };
}

/** A new clone with the factory's files in it. */
async function prepare(x: Context, owner: string, answers: Answers): Promise<Prepared> {
  const clone = await cloneDefault(x.p, x.run, x.deps.host);
  try {
    return installInto(x, clone, owner, answers);
  } catch (e) {
    clone.remove();
    throw e;
  }
}

// ---------- a branch that setup left ----------

/** The commit the branch is at; undefined when there is no branch. */
async function branchHead(x: Context): Promise<string | undefined> {
  const answer = await api(`repos/${x.p.repo}/branches/${encodeURIComponent(BRANCH)}`, x.p.repo, x.run) as { commit?: { sha?: unknown } } | undefined;
  if (answer === undefined) return undefined;
  if (typeof answer.commit?.sha !== 'string') throw new ProjectError(`could not read the branch ${BRANCH} of ${x.p.repo}`);
  return answer.commit.sha;
}

interface Left { sha: string; tree: string; parents: string[] }

async function leftCommit(x: Context, sha: string): Promise<Left> {
  const answer = await api(`repos/${x.p.repo}/git/commits/${sha}`, x.p.repo, x.run) as { tree?: { sha?: unknown }; parents?: { sha?: unknown }[] } | undefined;
  if (typeof answer?.tree?.sha !== 'string' || !Array.isArray(answer.parents)) throw new ProjectError(`could not read the branch ${BRANCH} of ${x.p.repo}`);
  return { sha, tree: answer.tree.sha, parents: answer.parents.map((c) => String(c.sha)) };
}

/** `so`: what did not happen. */
function otherContent(x: Context, so: 'nothing was changed' | 'no pull request was opened'): ProjectError {
  const { repo, defaultBranch } = x.p;
  return new ProjectError(`the branch ${BRANCH} is on GitHub with other content than setup would push now, so ${so}: https://github.com/${repo}/tree/${BRANCH} . `
    + `Delete it with \`gh api -X DELETE repos/${repo}/git/refs/heads/${BRANCH}\` and run this again, or open its pull request by hand with \`gh pr create --repo ${repo} --base ${shellArg(defaultBranch)} --head ${BRANCH} --fill\`. `
    + 'The same answers can be given by flag: --client, --test, --install, --build, --agents, --deploy, --environment, --deploy-approval label (when a label approves the deploys), --deploy-secret, --owner, --reviewer, --high-risk');
}

const onTop = (left: Left, sha: string): boolean => left.parents.length === 1 && left.parents[0] === sha;

/** Makes the commit that would be pushed, and refuses a branch whose commit has another parent or other files. */
async function sameAsBranch(x: Context, left: Left, prepared: Prepared, so: Parameters<typeof otherContent>[1]): Promise<void> {
  const { clone } = prepared;
  await commit(x.p, clone, { title: TITLE, note: NOTE, files: prepared.installed.written }, x.run);
  const tree = (await git(x.run, clone.dir, ['rev-parse', 'HEAD^{tree}'])).stdout.trim();
  if (!onTop(left, clone.sha) || left.tree !== tree) throw otherContent(x, so);
}

// ---------- GitHub ----------

/** What is there and stays, what could not be read, and the changes. */
function showLeft(found: Look): void {
  if (found.differs.length > 0) {
    say('\nAlready there and left as it is (I only add):');
    for (const d of found.differs) say(`  ! ${d.what}\n    ${d.link}`);
  }
  if (found.unknown.length > 0) {
    say('\nI could not read these with your login. Check them, or set them:');
    for (const u of found.unknown) say(`  ? ${u}`);
  }
}

/** Half a line on why, for a person who does not know the factory. */
function why(change: Change): string {
  const labels: Record<string, string> = {
    'label factory': 'put it on an issue to start the factory',
    'label factory:spec-approved': 'you add it to approve the spec: the written description of what will be built',
    'label factory:plan-approved': 'you add it to approve the plan: how it will be built',
    'label factory:deploy-approved': 'you add it to approve a deploy',
    'label factory:local': "marks work built on a member's computer",
    'label factory:ai-review-override': 'you add it to accept a change although the AI reviewer, a second agent, still objects',
  };
  if (change.kind === 'actions') return '  (the factory opens its pull requests this way)';
  if (change.kind === 'environment') return "  (GitHub holds the deploy's approval and secrets there)";
  return change.kind === 'label' && labels[change.what] !== undefined ? `  (${labels[change.what]!})` : '';
}

const listed = (changes: Change[]): string => changes.map((c) => `  + ${c.what}${why(c)}`).join('\n');

const added = (changes: Change[]): string => changes.map((c) => `  + ${c.what}${why(c)}${c.kind === 'secret' && c.line !== undefined ? `\n    ${c.line}` : ''}`).join('\n');

/** The one question when there is no GitHub setting to change. `--yes` accepts it. */
async function openIt(x: Context): Promise<boolean> {
  return await yesNo(x, 'Open the pull request?', 'y', '--yes to open it');
}

/** Lists the changes and asks once. `pull`: a pull request follows, and the question covers it too. */
async function goAhead(x: Context, found: Look, forAdmin: string, pull: boolean): Promise<'make' | 'admin' | 'none' | 'no'> {
  showLeft(found);
  const dry = x.flags['dry-run'] === true;
  if (!x.admin) {
    say(`\nYour login is not an admin of ${x.p.repo}, so I change no GitHub setting. ${forAdmin}`);
    if (found.changes.length > 0) say(added(found.changes));
    return pull && !dry && !await openIt(x) ? 'no' : 'admin';
  }
  if (found.changes.length === 0) return pull && !dry && !await openIt(x) ? 'no' : 'none';
  say(`\nI will change these GitHub settings with your login. I only add:\n${listed(found.changes)}`);
  if (dry) return 'no';
  if (x.flags['yes-github'] === true) return 'make';
  const question = pull ? "Make these changes and open the pull request with the factory's files? [y/N] " : 'Go ahead? [y/N] ';
  const answer = await ask(x, question, '--yes-github to accept the GitHub changes listed above');
  return /^y(es)?$/i.test(answer) ? 'make' : 'no';
}

interface Done { made: Change[]; failed?: Made['failed']; left: Change[]; refused: Made['refused']; noSecret: string[]; unreadSecret: string[] }
const nothingDone = (): Done => ({ made: [], left: [], refused: [], noSecret: [], unreadSecret: [] });

/** Makes the changes: everything else first, then each secret, which gh asks for on the member's terminal. */
async function apply(x: Context, all: Change[]): Promise<Done> {
  const progress = writing(x);
  const changes = all.map((c): Change => ({
    ...c,
    make: async (run, terminal) => {
      progress.now = c.what;
      try {
        await c.make(run, terminal);
        progress.made.push(c.what);
      } finally {
        delete progress.now;
      }
    },
  }));
  const first = await make(changes.filter((c) => c.kind !== 'secret'), x.run, x.terminal);
  const done: Done = { ...nothingDone(), made: first.made, left: first.left, refused: first.refused, ...(first.failed === undefined ? {} : { failed: first.failed }) };
  if (first.made.length > 0) say(`\nDone: ${first.made.map((c) => (c.kind === 'rule' ? `rule "factory: protect ${plain(x.p.defaultBranch)}"` : c.what)).join(', ')}.`);
  for (const note of first.notes) say(note);
  for (const r of first.refused) say(`\nNot allowed: ${r.change.what}\n  ${r.why}`);
  // gh cannot set a secret in an environment that was not made; the refusal says what to do.
  const noPlace = first.refused.filter((r) => r.change.kind === 'environment').map((r) => r.change.name);
  const secrets = changes.filter((c) => c.kind === 'secret' && (c.environment === undefined || !noPlace.includes(c.environment)));
  if (first.failed !== undefined) {
    done.left = [...first.left, ...secrets];
    done.noSecret = secrets.map((s) => s.name!);
    return done;
  }
  for (const secret of secrets) {
    if (!x.tty) {
      say(`\nThere is no terminal for gh to ask on. Set the secret yourself: ${secret.line!}`);
      done.noSecret.push(secret.name!);
      continue;
    }
    const where = secret.name === 'CLAUDE_CODE_OAUTH_TOKEN' ? 'the token that `claude setup-token` printed' : 'its value';
    // Said only when gh is really asked: the secret may be there by now.
    const asking: OnTerminal = (file, args, env) => {
      say(`\n${secret.name!}: gh now asks for ${where}. It goes straight to GitHub; I never see it.`);
      return x.terminal(file, args, env);
    };
    const one = await make([secret], x.run, asking);
    done.made.push(...one.made);
    done.noSecret.push(...one.noSecret);
    done.unreadSecret.push(...one.unreadSecret);
    // gh that was left with Ctrl-C did not end its line.
    if (one.noSecret.length > 0) say('');
    for (const note of one.notes) say(note);
  }
  return done;
}

function sayFailed(failed: NonNullable<Made['failed']>, left: Change[]): void {
  say(`\nStopped at: ${failed.change.what}\n  ${failed.why}`);
  if (left.length > 0) say(`Not done: ${left.map((c) => c.what).join('; ')}`);
}

// ---------- the last lines ----------

async function sayChecks(x: Context): Promise<void> {
  const required = await new GhCliClient(x.run, x.p.repo).requiredChecks(x.p.defaultBranch);
  if (required === null) return;
  say(`\n${plain(x.p.defaultBranch)} requires checks to pass. GitHub does not start them on pull requests the factory opens: close and reopen such a pull request to start them (${DOCS}/onboarding.md#prerequisites, point 5).`);
}

/** `ownForm`: the project has its own form of that name, so the factory's form is not there. */
function sayTicket(x: Context, local: boolean, ownForm: boolean): void {
  const form = ownForm ? '' : '?template=factory-change.yml';
  say(`Start your first ticket: open https://github.com/${x.p.repo}/issues/new${form} and add the label factory.`);
  if (local) say('Then, in a clone of the project, run: factory run --issue <its number>');
}

const missingSecrets = (names: string[]): string => (names.length === 1 ? `The secret ${names[0]!} is not set` : `The secrets ${names.join(' and ')} are not set`);
const unreadSecrets = (names: string[]): string => (names.length === 1 ? `Whether the secret ${names[0]!} is set` : `Whether the secrets ${names.join(' and ')} are set`) + ' could not be read';

/** What cannot run without them: without the agent's secret nothing, without a deploy's only the deploy. */
const stops = (names: string[], cfg: FactoryConfig): string =>
  (hasCiAgent(cfg) && names.includes(agentSecretName(cfg.agents[0]!) ?? '') ? 'no change can run' : 'no deploy can run');

// ---------- the pull request ----------

const AGENTS: Record<Runs, string> = {
  key: 'GitHub runs them, paid with an Anthropic API key',
  licence: "GitHub runs them, paid with one person's Claude subscription",
  local: "each team member's own computer",
};

interface Text { answers: Answers; warning: string | undefined; cfg: FactoryConfig; installed: InstallResult; owner: string; paths: string[]; missing: string[]; unread: boolean; found: Look; done: Done; admin: boolean }

function pullText(t: Text): string {
  const { answers: a, cfg } = t;
  const lines = ['This adds the software factory to the project. `factory setup` wrote it. Nothing changes until you merge it.'];
  const section = (title: string, body: string[]): void => {
    if (body.length > 0) lines.push('', `## ${title}`, '', ...body);
  };
  const until = t.missing.length > 0 ? stops(t.missing, cfg).replace(/^no/, 'No') : '';
  if (t.missing.length > 0) lines.push('', `**${missingSecrets(t.missing)}. ${until} until then.** After the merge, \`factory setup\` sets it.`);
  if (t.unread) lines.push('', '**Whether the secret is set could not be read.** An admin runs `factory setup` after the merge.');
  if (t.done.unreadSecret.length > 0) lines.push('', `**${unreadSecrets(t.done.unreadSecret)}.** After the merge, \`factory setup\` looks again.`);
  if (untested(cfg)) lines.push('', `**${UNTESTED}**`);
  const command = (s: string): string => code(shownProblem(s));
  const stack = cfg.stack;
  section('Your answers', [
    `- Tests: ${command(stack.testCommand)}`,
    ...(stack.installCommand === undefined ? [] : [`- Install: ${command(stack.installCommand)}`]),
    ...(stack.buildCommand === undefined ? [] : [`- Build: ${command(stack.buildCommand)}`]),
    `- AI agents: ${AGENTS[a.runs]}`,
    a.deploy === null ? '- Deploy: none' : `- Deploy: ${command(a.deploy.command)} in the GitHub environment ${command(a.deploy.environment)}, approved ${a.deploy.approval === 'label' ? 'with the label `factory:deploy-approved` (weaker)' : 'by a reviewer'}`,
    a.highRisk.length > 0 && a.reviewers.length > 0 ? `- A person approves every change in: ${a.highRisk.map(command).join(', ')}` : '- No folder needs a person\'s approval',
    ...(a.reviewers.length === 0 ? [] : [`- Reviewers: ${a.reviewers.map(command).join(', ')}`]),
    `- Owner of the factory's files (GitHub's CODEOWNERS file asks for their review when those change): ${command(t.owner)}`,
    ...(t.paths.length > 0 && (a.highRisk.length === 0 || a.reviewers.length === 0)
      ? [`- ${t.paths.map(command).join(', ')} look risky, but no approval is asked there: it needs a reviewer, who on the members' own computers must be someone else than the member.`] : []),
  ]);
  const list = (changes: Change[]): string[] => changes.map((c) => `- ${c.what.replace(/ \(gh asks.*$/, '')}`);
  if (!t.admin) section('GitHub settings an admin still has to make', [...list(t.found.changes), ...t.found.unknown.map((u) => `- check or set: ${u}`)]);
  else {
    section('GitHub settings made', list(t.done.made));
    section('GitHub settings not made yet', [...[...t.done.refused, ...(t.done.failed === undefined ? [] : [t.done.failed])].map((f) => `- ${f.change.what}: ${f.why}`), ...list(t.done.left)]);
  }
  section('Already there and left as it is', t.found.differs.map((d) => `- ${d.what}: ${d.link}`));
  section('Your own files, left alone', t.installed.skipped.map((f) => `- ${code(f)}`));
  // The installer speaks of its own --force for a file of the project's own, which is listed above.
  const warnings = t.installed.warnings.filter((w) => !t.installed.skipped.some((f) => w.startsWith(`${f}: local edits`)));
  // With answered commands the installer says nothing of the project itself.
  if (t.warning !== undefined && !warnings.some((w) => w.includes(t.warning!))) warnings.push(t.warning);
  section('Warnings', warnings.length === 0 ? [] : fenced(warnings.map(shownProblem).join('\n'), 'text'));
  section('Settings your project suggests', t.installed.suggestions.flatMap((s) => [`- ${code(s.setting)}: ${shownProblem(s.why)}`, ...(s.yaml === undefined ? [] : fenced(shownProblem(s.yaml), 'yaml').map((l) => `  ${l}`))]));
  section('After the merge', [`- ${t.admin ? 'Run `factory setup` again' : 'An admin runs `factory setup`'}: it adds what is still missing, such as the rule that protects the branch.`, '- Run `factory check` at any time: it lists what is missing or wrong.']);
  return lines.join('\n');
}

// ---------- the two runs ----------

const finish = (x: Context): string => (x.admin ? 'run `factory setup` again to finish' : 'an admin runs `factory setup` to finish');

/** The factory is not installed: the questions, the files, the GitHub changes, the pull request. */
async function first(x: Context): Promise<number> {
  const { p, flags } = x;
  const dry = flags['dry-run'] === true;
  /** A branch of an earlier run whose pull request was not opened. */
  let branch: Left | undefined;
  if (!dry) {
    const pull = await openPull(p, BRANCH, x.run);
    if (pull !== undefined) {
      say(`Pull request #${pull.number} already sets up the factory: ${pull.url}\nMerge it, then ${finish(x)}.`);
      return 0;
    }
    const sha = await branchHead(x);
    if (sha !== undefined) {
      branch = await leftCommit(x, sha);
      // Said before the questions: with another parent no answer can make it the same.
      if (!onTop(branch, p.sha)) throw otherContent(x, 'nothing was changed');
    }
    await needWorkflowScope(x.run);
  }
  const me = ((await api('user', p.repo, x.run)) as { login?: unknown } | undefined)?.login;
  if (typeof me !== 'string' || !LOGIN.test(me)) throw new ProjectError('could not read your GitHub login with gh');

  // The project as it is on the default branch: what is detected and asked about.
  const look1 = await cloneDefault(p, x.run, x.deps.host);
  let found: DetectedStack | null;
  let files: string[];
  try {
    found = detectStack(look1.dir);
    files = (await git(x.run, look1.dir, ['ls-files', '-z'])).stdout.split('\0').filter((f) => f !== '');
    // A trial with plain answers: what cannot work at all is refused before the questions.
    installInto(x, look1, flags.owner ?? `@${me}`, { stack: { testCommand: 'npm test' }, runs: 'key', deploy: null, reviewers: [], highRisk: [] });
  } finally {
    look1.remove();
  }
  say(`Setting up the factory in ${p.repo}, branch ${plain(p.defaultBranch)}.\n`);
  if (branch !== undefined) say(`The branch ${BRANCH} is on GitHub with no pull request. I open its pull request if it holds what your answers give.\n`);
  const stack = await commands(x, found);
  const runs = await whoRuns(x);
  if (runs === 'licence') say("One person's subscription then pays for every run. Before you go on: run `claude setup-token` in another terminal. At the end gh asks for the token it prints.");
  const command = await deployCommand(x);
  const environment = flags.environment ?? 'staging';
  const secrets = flags['deploy-secret'] ?? [];
  if (command === undefined && flags['deploy-approval'] !== undefined) throw new WrongUse('--deploy-approval needs a deploy: add --deploy <command>, or leave it out');
  if (command === undefined && flags.environment !== undefined) throw new WrongUse('--environment needs a deploy: add --deploy <command>, or leave it out');
  if (command === undefined && secrets.length > 0) throw new WrongUse('--deploy-secret needs a deploy: add --deploy <command>, or leave it out');
  const paths = await highRisk(x, files);
  const who = await reviewers(x, me, runs, command !== undefined, paths);
  const owner = flags.owner ?? `@${me}`;
  const answers: Answers = {
    ...(stack === undefined ? {} : { stack }),
    runs,
    deploy: command === undefined ? null : { command, environment, approval: 'environment', secrets },
    ...who,
  };
  if (answers.deploy !== null && flags['deploy-approval'] === 'label') {
    say(`\nDeploys are approved with the label factory:deploy-approved. ${LABEL_WARNING}`);
    answers.deploy.approval = 'label';
  } else if (answers.deploy !== null && await noReviewerPlan(x, me)) {
    say(`\nGitHub cannot require a person to approve a deploy in this private repository: its plan has no environment reviewers.`);
    if (!await labelApproval(x)) {
      say('Nothing was changed. You can set up without a deploy (--deploy none) and add one later.');
      return 1;
    }
    answers.deploy.approval = 'label';
  }

  let prepared = await prepare(x, owner, answers);
  try {
    if (branch !== undefined) await sameAsBranch(x, branch, prepared, 'nothing was changed');
    let settings = await look(p, prepared.cfg, x.run, { rule: false });
    say(`\nI name ${plain(owner)} as the owner of the factory's files: GitHub's CODEOWNERS file then asks for their review when those files change (--owner names someone else).`);
    if (answers.deploy !== null) say(`Deploy command: ${shownProblem(answers.deploy.command)} (GitHub environment ${plain(environment)})`);
    const blockers = prepared.installed.warnings.filter((w) => answers.deploy !== null && /^(add|commit) /.test(w));
    for (const w of blockers) say(`Before the first deploy, ${shownProblem(w)}`);
    if (dry) say(`\nfactory.yaml would be:\n\n${prepared.yaml}`);
    const go = await goAhead(x, settings, 'Send an admin this list: after the merge they run `factory setup` to make these changes.', true);
    if (dry) {
      say('\n--dry-run: nothing was changed, on GitHub or in the repository.');
      return 0;
    }
    if (go === 'no') {
      say('Nothing was changed.');
      return 1;
    }
    let done: Done = nothingDone();
    if (go === 'make') done = await apply(x, settings.changes);
    // With the label chosen no reviewers are sent, so this is the environment approval.
    if (done.failed?.error instanceof ReviewersRefused && answers.deploy !== null) {
      say(`\n${done.failed.why}`);
      const made = done.made;
      // Ctrl-C from here comes after changes on GitHub, so it is not told as "nothing was changed".
      const orStop = <T>(asked: Promise<T>, no: T): Promise<T> => asked.catch((e: unknown) => {
        if (e instanceof Stopped) return no;
        throw e;
      });
      const stopped = (): number => {
        say('Stopped before the pull request. Nothing was pushed.');
        return 1;
      };
      if (!await orStop(labelApproval(x), false)) return stopped();
      answers.deploy.approval = 'label';
      prepared.clone.remove();
      prepared = await prepare(x, owner, answers);
      // A branch that is there is opened as it is, so it must hold this approval too.
      if (branch !== undefined) await sameAsBranch(x, branch, prepared, 'no pull request was opened');
      settings = await look(p, prepared.cfg, x.run, { rule: false });
      // These are other changes than the ones agreed to, so they are listed and asked about.
      if (await orStop(goAhead(x, settings, '', true), 'no') === 'no') return stopped();
      done = await apply(x, settings.changes);
      done.made = [...made, ...done.made];
    }
    if (done.failed !== undefined) sayFailed(done.failed, done.left);

    // Secrets that are still not there, as far as this login can tell.
    const needed = hasCiAgent(prepared.cfg) ? agentSecretName(prepared.cfg.agents[0]!) : null;
    const unread = !x.admin && needed !== null && settings.unknown.some((u) => u.startsWith(`secret ${needed}`));
    const missing = x.admin ? done.noSecret : [];
    // A warning about the detected install command is not true of another one.
    const fixed = stack?.installCommand !== undefined && found?.testCommand !== TEST_COMMAND_UNSET && stack.installCommand !== found?.installCommand;
    const body = pullText({ warning: fixed ? undefined : lacks(found), answers, cfg: prepared.cfg, installed: prepared.installed, owner, paths, missing, unread, found: settings, done, admin: x.admin });
    const progress = writing(x);
    // The label may have been chosen after GitHub refused the reviewers, which a next run does not ask.
    const flag = answers.deploy?.approval === 'label' ? ' with --deploy-approval label' : '';
    const pull = { branch: BRANCH, title: TITLE, body, again: `run \`factory setup\` again${flag} and give the same answers: it opens it` };
    let url: string;
    if (branch !== undefined) {
      // It may have changed during the questions.
      if (await branchHead(x) !== branch.sha) throw otherContent(x, 'no pull request was opened');
      progress.pushed = true;
      url = await openRequest(p, pull, x.run);
    } else {
      // A signal may come when the push has landed and git has not ended.
      progress.now = `the branch ${BRANCH}`;
      const pushed = (): void => {
        progress.pushed = true;
        delete progress.now;
      };
      url = await propose(p, prepared.clone, { ...pull, note: NOTE, files: prepared.installed.written, pushed }, x.run);
    }
    const number = /\/(\d+)$/.exec(url)?.[1];
    say(`\nOpened pull request${number === undefined ? '' : ` #${number}`}: ${url}`);
    await sayChecks(x);
    say(`\nNext: read factory.yaml in the pull request (the other files are the factory's own, and lines it adds to yours), merge it, then ${finish(x)}.`);
    if (missing.length > 0) say(`${missingSecrets(missing)}, so ${stops(missing, prepared.cfg)} yet: \`factory setup\` asks again after the merge.`);
    else if (done.failed !== undefined || done.refused.length > 0) say('That run also tries again what was not done above.');
    if (done.unreadSecret.length > 0) say(`${unreadSecrets(done.unreadSecret)}: \`factory setup\` looks again.`);
    if (untested(prepared.cfg)) say(UNTESTED);
    return done.failed === undefined && done.refused.length === 0 ? 0 : 1;
  } finally {
    prepared.clone.remove();
  }
}

/** The flags that say something about the project, which only a first run writes. */
const PROJECT_FLAGS = ['client', 'test', 'install', 'build', 'agents', 'deploy', 'environment', 'deploy-approval', 'deploy-secret', 'owner', 'reviewer', 'high-risk'] as const;

/** The factory is on the default branch: only what GitHub still lacks, then the branch rule. factory.yaml stays. */
async function again(x: Context): Promise<number> {
  const { p } = x;
  const { yaml, manifest } = await installedFactory(p, x.run);
  const ignored = PROJECT_FLAGS.filter((f) => x.flags[f] !== undefined).map((f) => `--${f}`);
  if (ignored.length > 0) say(`Ignored, because the factory's files are on ${plain(p.defaultBranch)} already: ${ignored.join(', ')}. To change a setting: factory settings set <setting> <value>.\n`);
  if (await trustedFile(p, WORKFLOW, x.run) === undefined) throw new ProjectError(`${p.repo} has factory.yaml but no ${WORKFLOW} on ${p.defaultBranch}: run factory check`);
  const { cfg, problems } = judge(yaml, new Date(), undefined);
  const broken = cfg === undefined || problems.length > 0 || cfg.codeHost.defaultBranch !== p.defaultBranch;
  if (broken) {
    const wrong = (await inspect(p, x.run, new Date(), ownCliHash(x.deps.cli ?? ownCli()))).lines.filter((l) => l.group === 'Settings' && l.mark !== 'ok');
    say(`factory.yaml on ${plain(p.defaultBranch)} needs a change, which setup does not make:`);
    for (const l of wrong) say(`  ${l.what}${l.fix === undefined ? '' : `\n    fix: ${l.fix}`}`);
    if (cfg === undefined) return 1;
  }
  say(`The factory's files are on ${plain(p.defaultBranch)} of ${p.repo}. Checking what GitHub still needs.`);
  const owner = (manifest as { owner?: string }).owner;
  const settings = await look(p, cfg, x.run, { rule: true, ...(owner === undefined ? {} : { owner }) });
  const go = await goAhead(x, settings, 'Ask an admin to run `factory setup`.', false);
  if (x.flags['dry-run'] === true) {
    say('\n--dry-run: nothing was changed.');
    return 0;
  }
  if (go === 'no') {
    say('Nothing was changed.');
    return 1;
  }
  if (go === 'admin') return 0;
  const done = go === 'make' ? await apply(x, settings.changes) : nothingDone();
  if (done.failed !== undefined) {
    sayFailed(done.failed, done.left);
    if (done.failed.error instanceof ReviewersRefused) say('To approve deploys with a label instead (weaker): factory settings set deploy.approval label');
    say('\nThe rest is done when you run `factory setup` again.');
    return 1;
  }
  await sayChecks(x);
  if (done.noSecret.length > 0) {
    say(`\nNot finished: ${missingSecrets(done.noSecret).replace(/^The/, 'the')}, so ${stops(done.noSecret, cfg)} yet. Run \`factory setup\` again to set it.`);
    return 1;
  }
  if (done.unreadSecret.length > 0) {
    say(`\nNot finished: ${unreadSecrets(done.unreadSecret).replace(/^W/, 'w')}. Run \`factory setup\` again to check it.`);
    return 1;
  }
  if (done.refused.length > 0) {
    const owner = done.refused.every((r) => r.change.kind === 'actions');
    say(`\nNot finished: ${owner ? 'after an organisation owner has allowed what is named above' : 'see what is named above, then'}${owner ? ',' : ''} run \`factory setup\` again.`);
    return 1;
  }
  if (broken) {
    say(`\nNot finished: change factory.yaml as above, merge that, then run \`factory setup\` again.`);
    return 1;
  }
  const first = settings.differs.find((d) => d.stops !== undefined)?.stops;
  if (first !== undefined) {
    say(`\nNot finished: ${first} as above, then run \`factory setup\` again.`);
    return 1;
  }
  say(`\nThe factory is set up${settings.differs.length + settings.unknown.length > 0 ? ', but look at the points above' : ''}.`);
  if (untested(cfg)) say(UNTESTED);
  if (!existsSync(join(p.root, 'factory.yaml'))) say('Run `git pull` in your clone first: factory.yaml is on GitHub, not in this folder yet.');
  // The factory records only the files it wrote itself.
  sayTicket(x, !hasCiAgent(cfg), (manifest as { files?: Record<string, string> }).files?.[FORM] === undefined && await trustedFile(p, FORM, x.run) !== undefined);
  return 0;
}

function checkFlags(v: Flags): boolean {
  if (v.repo !== undefined && !validRepo(v.repo)) return false;
  if (v.agents !== undefined && !(RUNS as string[]).includes(v.agents)) throw new WrongUse('--agents takes key, licence or local');
  if (v.owner !== undefined && !OWNER_RE.test(v.owner)) throw new WrongUse('--owner takes @user or @org/team');
  if (v['deploy-approval'] !== undefined && !['environment', 'label'].includes(v['deploy-approval'])) throw new WrongUse('--deploy-approval takes environment or label');
  if ((v['deploy-secret'] ?? []).some((s) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(s))) throw new WrongUse('--deploy-secret takes the name of a secret, such as DEPLOY_TOKEN');
  if ((v.reviewer ?? []).length > MAX_REVIEWERS) throw new WrongUse(`name at most six reviewers (you named ${v.reviewer!.length}): GitHub takes no more`);
  for (const [name, value] of [['testCommand', v.test], ['installCommand', v.install], ['buildCommand', v.build]] as const) {
    const flag = `--${name.replace('Command', '')}`;
    if (value !== undefined && NOT_A_COMMAND.test(value)) throw new WrongUse(`${flag} takes the command itself`);
    if (value !== undefined && name === 'testCommand' && (value === '' || NONE.test(value))) throw new WrongUse('--test takes a command: the factory runs your tests on every change');
    const why = value === undefined || value === '' || NONE.test(value) ? undefined : notPlain(name, value);
    if (why !== undefined) throw new WrongUse(why);
  }
  if (/[\r\n]/.test(v.deploy ?? '')) throw new WrongUse('--deploy takes a command of one line');
  if (NOT_A_COMMAND.test(v.deploy ?? '')) throw new WrongUse('--deploy takes the command itself, or none');
  if (hasPassword(v.deploy ?? '')) throw new WrongUse(DEPLOY_PASSWORD);
  if (v.deploy !== undefined && (v.deploy === '' || NONE.test(v.deploy))) {
    for (const f of ['environment', 'deploy-approval', 'deploy-secret'] as const) if (v[f] !== undefined) throw new WrongUse(`--${f} needs a deploy: add --deploy <command>, or leave it out`);
  }
  if (v.client !== undefined && (v.client.trim() === '' || v.client.length > 100 || /[\x00-\x1f\x7f]/.test(v.client))) throw new WrongUse('--client takes a name of 1 to 100 characters');
  if (v.environment !== undefined && !validEnvironment(v.environment)) throw new WrongUse('--environment takes a name of one line, without ${{');
  const risky = v['high-risk'] ?? [];
  if (risky.some((f) => NONE.test(f)) && risky.some((f) => !NONE.test(f))) throw new WrongUse('--high-risk takes none or paths, not both');
  return true;
}

/** `factory setup`; undefined for wrong use. */
export async function setup(argv: string[], cwd: string, run: FullRunner, deps: SetupDeps = {}): Promise<number | undefined> {
  let flags: Flags;
  try {
    flags = parse(argv).values;
  } catch {
    return undefined;
  }
  if (!checkFlags(flags)) return undefined;
  const p = await findProject({ cwd, run, ...(flags.repo === undefined ? {} : { repo: flags.repo }) });
  if (p.fork === true && flags.repo === undefined) {
    throw new ProjectError(`${p.repo} is a fork: run this in a clone of the project it was forked from, or pass --repo ${p.repo} to set up the fork itself`);
  }
  const info = await api(`repos/${p.repo}`, p.repo, run) as { private?: unknown; owner?: { type?: unknown }; permissions?: { admin?: unknown; push?: unknown } } | undefined;
  if (info?.permissions?.push !== true) throw new ProjectError(`your login cannot write to ${p.repo}: ask for write access, or ask someone who has it to run factory setup`);
  const x: Context = {
    p, flags, run, deps,
    terminal: deps.terminal ?? onTerminal,
    tty: deps.tty ?? (process.stdin.isTTY === true && process.stdout.isTTY === true),
    admin: info.permissions.admin === true,
    private: info.private === true,
    ownerType: String(info.owner?.type),
    progress: { made: [], pushed: false },
  };
  const has = async (path: string): Promise<boolean> => await trustedFile(p, path, run) !== undefined;
  const yaml = await has('factory.yaml');
  const manifest = await has('.factory/MANIFEST.json');
  // A file of that name with nothing else of the factory: setup did not write it, and it is not overwritten.
  if (yaml && !manifest && !await has(WORKFLOW) && !await has('.factory/factory.mjs')) {
    throw new ProjectError(`${p.repo} has a factory.yaml on ${p.defaultBranch} that \`factory setup\` did not write: move it away on ${p.defaultBranch}, then run this again. Nothing was changed`);
  }
  try {
    return yaml || manifest ? await again(x) : await first(x);
  } finally {
    x.progress.release?.();
  }
}
