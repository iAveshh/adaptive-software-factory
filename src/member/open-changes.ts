// `factory update --open-changes`: merge the default branch into each open factory change whose workflow or factory
// files are behind it, with the member's own login. The job token may not push a merge that brings workflow files.
import { parseArgs } from 'node:util';
import type { FullRunner } from '../cli/runner.js';
import { plain } from '../cli/settings.js';
import { GhCliClient, isRateLimit, RateLimited, type OpenPull } from '../github/client.js';
import { compareVersions } from '../harness/index.js';
import { MANIFEST, manifestOf } from './check.js';
import { findProject, ProjectError, validRepo, WrongUse, type Project } from './project.js';
import { needWorkflowScope, WORKFLOW_ADVICE } from './propose.js';
import { VERSION } from './release.js';
import { askTerminal, factoryRuns, type UpdateDeps } from './update.js';

const say = (line: string): boolean => process.stdout.write(`${line}\n`);
const LIMIT = "GitHub's rate limit is reached";

/** GitHub's message, with the reasons that `errors[]` holds; '' when there is none. */
function refusal(stdout: string): string {
  try {
    const { message, errors } = JSON.parse(stdout) as { message?: unknown; errors?: unknown };
    const reasons = (Array.isArray(errors) ? errors : []).map((e: unknown) => (typeof e === 'string' ? e : (e as { message?: unknown } | null)?.message));
    return [message, ...reasons].filter((x) => typeof x === 'string' && x !== '').join(': ');
  } catch {
    return '';
  }
}

/** Asks GitHub to merge the default branch into one change; what came of it, and whether it is a failure. */
async function updateBranch(p: Project, c: OpenPull, run: FullRunner): Promise<{ said: string; failed: boolean } | 'rate-limit'> {
  // The head that was listed: GitHub refuses when the branch has moved since.
  const r = await run('gh', ['api', '-X', 'PUT', `repos/${p.repo}/pulls/${c.number}/update-branch`, '-f', `expected_head_sha=${c.sha}`]);
  const base = plain(p.defaultBranch);
  if (r.exitCode === 0) return { said: `GitHub is merging ${base} into it`, failed: false };
  const message = refusal(r.stdout);
  if (isRateLimit(message)) return 'rate-limit';
  if (/workflow.{0,3}\s(scope|permission)/i.test(message)) throw new ProjectError(WORKFLOW_ADVICE);
  if (/no new commits/i.test(message)) return { said: `nothing to merge, it has every commit of ${base}`, failed: false };
  if (/merge conflict/i.test(message)) return { said: `not updated, it conflicts with ${base}: merge ${base} into ${plain(c.branch)} by hand, resolve the conflicts and push`, failed: true };
  if (/head sha/i.test(message)) return { said: 'not updated, the branch moved after it was listed: run this command again', failed: true };
  return { said: `not updated, ${message === '' ? 'GitHub did not answer' : `GitHub says: ${plain(message.slice(0, 200))}`}`, failed: true };
}

/** The factory version on the default branch; undefined when it cannot be read. */
async function projectVersion(p: Project, gh: GhCliClient): Promise<string | undefined> {
  const text = await gh.jsonFile(MANIFEST, p.sha).catch(() => undefined);
  return text === undefined ? undefined : manifestOf(JSON.stringify(text))?.factoryVersion;
}

/** Before the update is merged there is nothing newer to bring into the changes: what to do with each open update. */
async function openUpdates(p: Project, gh: GhCliClient, own: OpenPull[], again: string): Promise<void> {
  const project = await projectVersion(p, gh);
  for (const x of own) {
    const version = x.branch.slice('factory-update/'.length);
    const old = project !== undefined && VERSION.test(version) && compareVersions(version, project) <= 0;
    const close = `close it with \`gh pr close ${x.number} --repo ${p.repo}\``;
    const todo = old ? `, and is not newer than the project's factory ${project}: ${close}` : `: merge it first, or ${close}`;
    process.stderr.write(`pull request #${x.number} (${plain(x.branch)}) of ${p.repo} is still open${todo}\n`);
  }
  process.stderr.write(`Then run \`${again}\` again.\n`);
}

const named = (c: OpenPull): string => `#${c.number} (${plain(c.branch)})`;

/** The changes that are not sent to update-branch, each kind in one line with what to do. */
function sayApart(base: string, elsewhere: OpenPull[], deployed: OpenPull[], edited: OpenPull[]): void {
  if (elsewhere.length > 0) say(`Left out, because their pull request does not go into ${base}: ${elsewhere.map((c) => `#${c.number} (${plain(c.branch)}, into ${plain(c.base)})`).join(', ')}`);
  if (deployed.length > 0) say(`Already deployed, so left out: merge these, do not update them (a change deploys once, so code merged into them would not be deployed): ${deployed.map(named).join(', ')}`);
  if (edited.length > 0) say(`Changed the workflow or factory files on its own branch, which stops the factory and no update repairs: on each of these branches, revert its own changes to .github/workflows and .factory, then comment /factory: ${edited.map(named).join(', ')}`);
}

/** `factory update --open-changes`; undefined for wrong use. */
export async function updateOpenChanges(argv: string[], cwd: string, run: FullRunner, deps: Pick<UpdateDeps, 'ask'> = {}): Promise<number | undefined> {
  let v: { 'open-changes'?: boolean; yes?: boolean; repo?: string };
  try {
    v = parseArgs({ args: argv, options: { 'open-changes': { type: 'boolean' }, yes: { type: 'boolean' }, repo: { type: 'string' } } }).values;
  } catch {
    return undefined;
  }
  if (v.repo !== undefined && !validRepo(v.repo)) return undefined;
  const p = await findProject({ cwd, run, ...(v.repo === undefined ? {} : { repo: v.repo }) });
  await needWorkflowScope(run);
  const gh = new GhCliClient(run, p.repo);
  const again = `factory update --open-changes${v.repo === undefined ? '' : ` --repo ${p.repo}`}`;
  const unread = (e: unknown): never => {
    if (e instanceof RateLimited || isRateLimit((e as Error).message)) throw new ProjectError(`${LIMIT}, so nothing was changed: wait a while, then run \`${again}\` again`);
    throw new ProjectError(`could not read the open factory changes of ${p.repo}: run this again`);
  };

  const pulls = await gh.openPullRequests().catch(unread);
  const updates = pulls.filter((x) => x.here && x.branch.startsWith('factory-update/'));
  if (updates.length > 0) {
    await openUpdates(p, gh, updates, again);
    return 1;
  }

  const own = pulls.filter((x) => x.here && x.branch.startsWith('factory/'));
  const base = plain(p.defaultBranch);
  if (own.length > 0) say(`${p.repo}: looking at ${own.length} open factory change${own.length === 1 ? '' : 's'}`);
  // The same list as `factory check` names, without its limit of 50.
  const changes = await gh.openFactoryChanges(p.defaultBranch, Infinity, own).catch(unread);
  const behind = changes.filter((c) => c.behind && !c.deployed);
  sayApart(base, changes.filter((c) => c.base !== p.defaultBranch), changes.filter((c) => c.deployed), changes.filter((c) => c.edited && !c.deployed));
  if (behind.length === 0) {
    say('no open change needs updating');
    return 0;
  }
  const one = behind.length === 1;
  say(`${p.repo}: ${behind.length} open change${one ? ' is' : 's are'} behind the workflow or factory files of ${base}:`);
  for (const c of behind) say(`  #${c.number}  ${plain(c.branch)}`);
  say(`\nUpdating merges ${base} into each of these branches, with your GitHub login. Each update starts a factory run.`);
  say("A change that was already verified runs its tests and verification again, and the AI review when it is on (more agent runs). A change that is run locally needs its member's own `factory run` for that.");
  say('Its review and deploy approvals must be given again; spec and plan approvals stay.\n');
  const runs = await factoryRuns(p, run);
  if (runs !== undefined) process.stderr.write(`warning: ${runs}: which change a run belongs to cannot be told for sure, a new run waits for the one before it of the same change, and an update can disturb a run of its change that is going\n`);
  if (v.yes !== true) {
    const yes = await (deps.ask ?? askTerminal)(`Update ${one ? 'this branch' : `these ${behind.length} branches`}? [y/N] `);
    if (yes === undefined) throw new WrongUse(`there is no terminal to ask on: add --yes to update ${one ? 'this branch' : 'these branches'}`);
    if (!yes) {
      say('Nothing was changed.');
      return 1;
    }
  }
  let failed = 0;
  for (const [i, c] of behind.entries()) {
    const r = await updateBranch(p, c, run);
    if (r === 'rate-limit') {
      const left = failed + behind.length - i;
      process.stderr.write(`${LIMIT}, so ${left} of ${behind.length} change${one ? ' was' : 's were'} not updated: wait a while, then run \`${again}\` again\n`);
      return 1;
    }
    say(`${named(c)}: ${r.said}`);
    if (r.failed) failed += 1;
  }
  if (failed === 0) return 0;
  process.stderr.write(`${failed} of ${behind.length} change${one ? ' was' : 's were'} not updated\n`);
  return 1;
}
