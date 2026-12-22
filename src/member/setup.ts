// `factory setup`: from a project to a running factory. It reads the project in a clean clone of the default branch,
// asks a few questions, writes the factory's files there and checks them, lists the GitHub changes, asks once, makes
// them and opens one pull request. A second run does what is still missing. The member's checkout is not touched.
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { stackCommandPrefixes } from '../ci/prefixes.js';
import { onTerminal, type FullRunner, type OnTerminal } from '../cli/runner.js';
import { plain, shownProblem } from '../cli/settings.js';
import { agentSecretName, hasCiAgent, type FactoryConfig } from '../config/schema.js';
import { GhCliClient } from '../github/client.js';
import { detectStack, TEST_COMMAND_UNSET, type DetectedStack } from '../install/detect.js';
import { installFactory, type InstallOptions, type InstallResult } from '../install/install.js';
import { OWNER_RE } from '../install/remembered.js';
import { highRiskPaths } from '../install/risk.js';
import { askLine, Stopped } from './ask.js';
import { inspect, ownCli, ownCliHash, WORKFLOW } from './check.js';
import { look, make, ReviewersRefused, type Change, type Look, type Made } from './github-setup.js';
import { api, findProject, ProjectError, trustedFile, validRepo, WrongUse, type Project } from './project.js';
import { cloneDefault, git, needWorkflowScope, openPull, propose, type Clone } from './propose.js';
import { code, fenced, GUARDED, installedFactory, judge, say } from './rewrite.js';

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

const BRANCH = 'factory-setup/install';
const TITLE = 'factory: set up';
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
  return await ask(x, question, `${flag}, or --yes for the suggested answer`) || suggestion;
}

async function yesNo(x: Context, question: string, suggestion: 'y' | 'n', flag: string): Promise<boolean> {
  for (;;) {
    const answer = await suggested(x, `${question} ${suggestion === 'y' ? '[Y/n]' : '[y/N]'} `, suggestion, flag);
    if (/^y(es)?$/i.test(answer)) return true;
    if (/^n(o)?$/i.test(answer)) return false;
    say('Type y or n.');
  }
}

/** Why a command cannot be used, or undefined. */
function notPlain(name: 'testCommand' | 'installCommand' | 'buildCommand', command: string): string | undefined {
  try {
    stackCommandPrefixes({ stack: { testCommand: 'x', [name]: command } } as unknown as FactoryConfig);
    return /[\u0000-\u001f\u007f-\u009f]/.test(command) ? `stack.${name} must be one line` : undefined;
  } catch {
    return `"${plain(command)}" is not one plain command (it may not hold ; | & $ \` < > ( ) * or a comma). Put the steps in one script of your project and give that, or write stack.${name} in factory.yaml by hand`;
  }
}

const NONE = /^(none|no|n|-)$/i;

/** A command typed at a question: empty takes `suggestion`, `-` is none. Asked again until it can be used. */
async function typedCommand(x: Context, label: string, name: 'testCommand' | 'installCommand' | 'buildCommand', suggestion: string | undefined, flag: string): Promise<string | undefined> {
  const optional = name !== 'testCommand';
  for (;;) {
    const hint = suggestion === undefined ? (optional ? ' (press Enter for none)' : '') : ` [${plain(suggestion)}]${optional ? ' (- for none)' : ''}`;
    const answer = await ask(x, `${label}${hint}: `, flag) || suggestion;
    if (answer === undefined || (optional && NONE.test(answer))) return undefined;
    const why = notPlain(name, answer);
    if (why === undefined) return answer;
    say(why);
  }
}

type Stack = NonNullable<Answers['stack']>;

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
    if (command === undefined) {
      if (x.flags.yes === true) throw new WrongUse("I could not tell how this project's tests are run: add --test <command>");
      say(`I could not tell how this project's tests are run.${found?.warning === undefined ? '' : ` (${plain(found.warning)})`}`);
      command = await typedCommand(x, 'Command that runs all its tests', 'testCommand', undefined, '--test <command>');
      if (command === undefined) throw new ProjectError('no test command, so nothing was changed: the factory runs your tests on every change');
    }
    return stack(command, given(install, undefined), given(build, undefined));
  }
  const rows: [string, string | undefined][] = [['Install', given(install, detected.installCommand)], ['Tests', given(test, detected.testCommand)], ['Build', given(build, detected.buildCommand)]];
  say(`Commands for this project, read from ${plain(detected.from)}:`);
  for (const [name, command] of rows) if (command !== undefined) say(`  ${`${name}:`.padEnd(9)}${plain(command)}`);
  if (detected.also.length > 0) say(`Also found: ${plain(detected.also.join(', '))}. These commands do not cover that part: if it has tests, give one command that runs everything.`);
  if (flagged) return stack(given(test, detected.testCommand)!, given(install, detected.installCommand), given(build, detected.buildCommand));
  if (await yesNo(x, 'Use these commands?', 'y', '--test <command>')) return undefined;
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
  3  Each team member's own computer`);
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
      if (!/^y(es)?$/i.test(answer)) break;
      say('Type the command itself, for example: node scripts/deploy.mjs');
    }
  }
  return answer === undefined || answer === '' || NONE.test(answer) ? undefined : answer;
}

/** A typed or flagged path; a folder of the project means everything in it. */
const pattern = (path: string, files: string[]): string => {
  const folder = path.replace(/\/+$/, '');
  return files.some((f) => f.startsWith(`${folder}/`)) ? `${folder}/**` : path;
};

async function highRisk(x: Context, files: string[]): Promise<string[]> {
  const flag = x.flags['high-risk'];
  if (flag !== undefined) return flag.filter((f) => !NONE.test(f)).map((f) => pattern(f, files));
  const found = highRiskPaths(files);
  if (found.length === 0) return [];
  say(`\nA mistake in these folders would likely be costly:\n${found.map((f) => `  ${plain(f)}`).join('\n')}`);
  if (await yesNo(x, 'Have a person approve every change in them?', 'y', '--high-risk <path> or --high-risk none')) return found;
  const typed = await ask(x, 'Folders that need that approval, separated by spaces (press Enter for none): ', '--high-risk <path>');
  return typed.split(/\s+/).filter((f) => f !== '' && !NONE.test(f)).map((f) => pattern(f, files));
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

/** A new clone with the factory's files in it, checked as the factory checks them. */
async function prepare(x: Context, owner: string, answers: Answers): Promise<Prepared> {
  const clone = await cloneDefault(x.p, x.run, x.deps.host);
  try {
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
  } catch (e) {
    clone.remove();
    throw e;
  }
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

const added = (changes: Change[]): string => changes.map((c) => `  + ${c.what}${c.kind === 'secret' && c.line !== undefined ? `\n    ${c.line}` : ''}`).join('\n');

/** Lists the changes and asks once. `then`: what happens after them. */
async function goAhead(x: Context, found: Look, forAdmin: string, then?: string): Promise<'make' | 'admin' | 'none' | 'no'> {
  showLeft(found);
  if (!x.admin) {
    say(`\nYour login is not an admin of ${x.p.repo}, so I change no GitHub setting. ${forAdmin}`);
    if (found.changes.length > 0) say(added(found.changes));
    return 'admin';
  }
  if (found.changes.length === 0) return 'none';
  say(`\nI will change these GitHub settings with your login. I only add:\n${found.changes.map((c) => `  + ${c.what}`).join('\n')}`);
  if (then !== undefined) say(then);
  if (x.flags['dry-run'] === true) return 'no';
  if (x.flags['yes-github'] === true) return 'make';
  const answer = await ask(x, 'Go ahead? [y/N] ', '--yes-github to accept the GitHub changes listed above');
  return /^y(es)?$/i.test(answer) ? 'make' : 'no';
}

interface Done { made: Change[]; failed?: Made['failed']; left: Change[]; refused: Made['refused']; noSecret: string[] }

/** Makes the changes: everything else first, then each secret, which gh asks for on the member's terminal. */
async function apply(x: Context, changes: Change[]): Promise<Done> {
  const secrets = changes.filter((c) => c.kind === 'secret');
  const first = await make(changes.filter((c) => c.kind !== 'secret'), x.run, x.terminal);
  const done: Done = { made: first.made, left: first.left, refused: first.refused, noSecret: [], ...(first.failed === undefined ? {} : { failed: first.failed }) };
  if (first.made.length > 0) say(`\nDone: ${first.made.map((c) => (c.kind === 'rule' ? `rule "factory: protect ${plain(x.p.defaultBranch)}"` : c.what)).join(', ')}.`);
  for (const note of first.notes) say(note);
  for (const r of first.refused) say(`\nNot allowed: ${r.change.what}\n  ${r.why}`);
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
    say(`\n${secret.name!}: gh now asks for ${where}. It goes straight to GitHub; I never see it.`);
    const one = await make([secret], x.run, x.terminal);
    done.made.push(...one.made);
    done.noSecret.push(...one.noSecret);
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

function sayTicket(x: Context, local: boolean): void {
  say(`Start your first ticket: open https://github.com/${x.p.repo}/issues/new?template=factory-change.yml and add the label factory.`);
  if (local) say('Then, in a clone of the project, run: factory run --issue <its number>');
}

const missingSecrets = (names: string[]): string => (names.length === 1 ? `The secret ${names[0]!} is not set` : `The secrets ${names.join(' and ')} are not set`);

// ---------- the pull request ----------

const AGENTS: Record<Runs, string> = {
  key: 'GitHub runs them, paid with an Anthropic API key',
  licence: "GitHub runs them, paid with one person's Claude subscription",
  local: "each team member's own computer",
};

interface Text { answers: Answers; cfg: FactoryConfig; installed: InstallResult; owner: string; paths: string[]; missing: string[]; unread: boolean; found: Look; done: Done; admin: boolean }

function pullText(t: Text): string {
  const { answers: a, cfg } = t;
  const lines = ['This adds the software factory to the project. `factory setup` wrote it. Nothing changes until you merge it.'];
  const section = (title: string, body: string[]): void => {
    if (body.length > 0) lines.push('', `## ${title}`, '', ...body);
  };
  if (t.missing.length > 0) lines.push('', `**${missingSecrets(t.missing)}. No change can run until then.** After the merge, \`factory setup\` sets it.`);
  if (t.unread) lines.push('', '**Whether the secret is set could not be read.** An admin runs `factory setup` after the merge.');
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
    `- Owner of the factory's files (CODEOWNERS): ${command(t.owner)}`,
    ...(t.paths.length > 0 && (a.highRisk.length === 0 || a.reviewers.length === 0)
      ? [`- ${t.paths.map(command).join(', ')} look risky, but no approval is asked there: it needs a reviewer, who on the members' own computers must be someone else than the member.`] : []),
  ]);
  const list = (changes: Change[]): string[] => changes.map((c) => `- ${c.kind === 'secret' ? `secret ${c.name!}` : c.what}`);
  if (!t.admin) section('GitHub settings an admin still has to make', [...list(t.found.changes), ...t.found.unknown.map((u) => `- check or set: ${u}`)]);
  else {
    section('GitHub settings made', list(t.done.made));
    section('GitHub settings not made yet', [...[...t.done.refused, ...(t.done.failed === undefined ? [] : [t.done.failed])].map((f) => `- ${f.change.what}: ${f.why}`), ...list(t.done.left)]);
  }
  section('Already there and left as it is', t.found.differs.map((d) => `- ${d.what}: ${d.link}`));
  section('Your own files, left alone', t.installed.skipped.map((f) => `- ${code(f)}`));
  section('Warnings', t.installed.warnings.length === 0 ? [] : fenced(t.installed.warnings.map(shownProblem).join('\n'), 'text'));
  section('Settings your project suggests', t.installed.suggestions.flatMap((s) => [`- ${code(s.setting)}: ${shownProblem(s.why)}`, ...(s.yaml === undefined ? [] : fenced(shownProblem(s.yaml), 'yaml').map((l) => `  ${l}`))]));
  section('After the merge', ['- Run `factory setup` again: it adds what is still missing, such as the rule that protects the branch.', '- Run `factory check` at any time: it lists what is missing or wrong.']);
  return lines.join('\n');
}

// ---------- the two runs ----------

/** The factory is not installed: the questions, the files, the GitHub changes, the pull request. */
async function first(x: Context): Promise<number> {
  const { p, flags } = x;
  const dry = flags['dry-run'] === true;
  if (!dry) {
    const pull = await openPull(p, BRANCH, x.run);
    if (pull !== undefined) {
      say(`Pull request #${pull.number} already sets up the factory: ${pull.url}\nMerge it, then run \`factory setup\` again to finish.`);
      return 0;
    }
    if (await api(`repos/${p.repo}/branches/${encodeURIComponent(BRANCH)}`, p.repo, x.run) !== undefined) {
      throw new ProjectError(`the branch ${BRANCH} is on GitHub with no open pull request: delete it with \`gh api -X DELETE repos/${p.repo}/git/refs/heads/${BRANCH}\`, then run this again`);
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
  } finally {
    look1.remove();
  }
  say(`Setting up the factory in ${p.repo}, branch ${plain(p.defaultBranch)}.\n`);
  const stack = await commands(x, found);
  const runs = await whoRuns(x);
  if (runs === 'licence') say("One person's subscription then pays for every run. Before you go on: run `claude setup-token` in another terminal. At the end gh asks for the token it prints.");
  const command = await deployCommand(x);
  const environment = flags.environment ?? 'staging';
  const secrets = flags['deploy-secret'] ?? [];
  if (command === undefined && flags['deploy-approval'] !== undefined) throw new WrongUse('--deploy-approval needs a deploy: add --deploy <command>, or leave it out');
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
    let settings = await look(p, prepared.cfg, x.run, { rule: false });
    say(`\nI name ${plain(owner)} as the owner of the factory's files (--owner names someone else).`);
    if (answers.deploy !== null) say(`Deploy command: ${shownProblem(answers.deploy.command)} (GitHub environment ${plain(environment)})`);
    const blockers = prepared.installed.warnings.filter((w) => answers.deploy !== null && /^(add|commit) /.test(w));
    for (const w of blockers) say(`Before the first deploy, ${shownProblem(w)}`);
    if (dry) say(`\nfactory.yaml would be:\n\n${prepared.yaml}`);
    const go = await goAhead(x, settings, 'Send an admin this list: after the merge they run `factory setup` to make these changes.', "Then I open one pull request with the factory's files.");
    if (dry) {
      say('\n--dry-run: nothing was changed, on GitHub or in the repository.');
      return 0;
    }
    if (go === 'no') {
      say('Nothing was changed.');
      return 1;
    }
    let done: Done = { made: [], left: [], refused: [], noSecret: [] };
    if (go === 'make') done = await apply(x, settings.changes);
    // With the label chosen no reviewers are sent, so this is the environment approval.
    if (done.failed?.error instanceof ReviewersRefused && answers.deploy !== null) {
      say(`\n${done.failed.why}`);
      const made = done.made;
      // Ctrl-C here comes after changes on GitHub, so it is not told as "nothing was changed".
      const label = await labelApproval(x).catch((e: unknown) => {
        if (e instanceof Stopped) return false;
        throw e;
      });
      if (!label) {
        say('Stopped before the pull request. Nothing was pushed.');
        return 1;
      }
      answers.deploy.approval = 'label';
      prepared.clone.remove();
      prepared = await prepare(x, owner, answers);
      settings = await look(p, prepared.cfg, x.run, { rule: false });
      done = await apply(x, settings.changes);
      done.made = [...made, ...done.made];
    }
    if (done.failed !== undefined) sayFailed(done.failed, done.left);

    // Secrets that are still not there, as far as this login can tell.
    const needed = hasCiAgent(prepared.cfg) ? agentSecretName(prepared.cfg.agents[0]!) : null;
    const unread = !x.admin && needed !== null && settings.unknown.some((u) => u.startsWith(`secret ${needed}`));
    const missing = x.admin ? done.noSecret : [];
    const body = pullText({ answers, cfg: prepared.cfg, installed: prepared.installed, owner, paths, missing, unread, found: settings, done, admin: x.admin });
    const url = await propose(p, prepared.clone, { branch: BRANCH, title: TITLE, note: '`factory setup` wrote this.', body, files: prepared.installed.written }, x.run);
    const number = /\/(\d+)$/.exec(url)?.[1];
    say(`\nOpened pull request${number === undefined ? '' : ` #${number}`}: ${url}`);
    await sayChecks(x);
    say('\nNext: read the pull request and merge it, then run `factory setup` again to finish.');
    if (missing.length > 0) say(`${missingSecrets(missing)}, so no change can run yet: \`factory setup\` asks again.`);
    else if (done.failed !== undefined || done.refused.length > 0) say('That run also tries again what was not done above.');
    return done.failed === undefined && done.refused.length === 0 ? 0 : 1;
  } finally {
    prepared.clone.remove();
  }
}

/** The factory is on the default branch: only what GitHub still lacks, then the branch rule. factory.yaml stays. */
async function again(x: Context): Promise<number> {
  const { p } = x;
  const { yaml, manifest } = await installedFactory(p, x.run);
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
  const go = await goAhead(x, settings, 'Ask an admin to run `factory setup`.');
  if (x.flags['dry-run'] === true) {
    say('\n--dry-run: nothing was changed.');
    return 0;
  }
  if (go === 'no') {
    say('Nothing was changed.');
    return 1;
  }
  if (go === 'admin') return 0;
  const done = go === 'make' ? await apply(x, settings.changes) : { made: [], left: [], refused: [], noSecret: [] } as Done;
  if (done.failed !== undefined) {
    sayFailed(done.failed, done.left);
    if (done.failed.error instanceof ReviewersRefused) say('To approve deploys with a label instead (weaker): factory settings set deploy.approval label');
    say('\nThe rest is done when you run `factory setup` again.');
    return 1;
  }
  await sayChecks(x);
  if (done.noSecret.length > 0) {
    say(`\nNot finished: ${missingSecrets(done.noSecret).replace(/^The/, 'the')}, so no change can run yet. Run \`factory setup\` again to set it.`);
    return 1;
  }
  if (done.refused.length > 0) {
    say('\nNot finished: after an organisation owner has allowed what is named above, run `factory setup` again.');
    return 1;
  }
  if (broken) {
    say(`\nNot finished: change factory.yaml as above, merge that, then run \`factory setup\` again.`);
    return 1;
  }
  say(`\nThe factory is set up${settings.differs.length + settings.unknown.length > 0 ? ', but look at the points above' : ''}.`);
  sayTicket(x, !hasCiAgent(cfg));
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
    const why = value === undefined || value === '' || NONE.test(value) ? undefined : notPlain(name, value);
    if (why !== undefined) throw new WrongUse(why);
  }
  if (/[\r\n]/.test(v.deploy ?? '')) throw new WrongUse('--deploy takes a command of one line');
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
  };
  const installed = await trustedFile(p, 'factory.yaml', run) !== undefined || await trustedFile(p, '.factory/MANIFEST.json', run) !== undefined;
  return installed ? await again(x) : await first(x);
}
