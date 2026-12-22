// `factory update --open-changes`: merge the default branch into each open factory change whose workflow or factory
// files are behind it, with the member's own login. The job token may not push a merge that brings workflow files.
import { parseArgs } from 'node:util';
import type { FullRunner } from '../cli/runner.js';
import { plain } from '../cli/settings.js';
import { GhCliClient, type OpenPull } from '../github/client.js';
import { findProject, ProjectError, validRepo, WrongUse, type Project } from './project.js';
import { needWorkflowScope, WORKFLOW_ADVICE } from './propose.js';
import { askTerminal, factoryRuns, type UpdateDeps } from './update.js';

const AGAIN = 'factory update --open-changes';
const say = (line: string): boolean => process.stdout.write(`${line}\n`);

/** Asks GitHub to merge the default branch into one change; what came of it, and whether it is a failure. */
async function updateBranch(p: Project, c: OpenPull, run: FullRunner): Promise<{ said: string; failed: boolean }> {
  // The head that was listed: GitHub refuses when the branch has moved since.
  const r = await run('gh', ['api', '-X', 'PUT', `repos/${p.repo}/pulls/${c.number}/update-branch`, '-f', `expected_head_sha=${c.sha}`]);
  const base = plain(p.defaultBranch);
  if (r.exitCode === 0) return { said: `GitHub is merging ${base} into it`, failed: false };
  let message = '';
  try {
    message = String((JSON.parse(r.stdout) as { message?: unknown }).message ?? '');
  } catch {
    /* no JSON: said below */
  }
  if (/workflow.{0,3}\s(scope|permission)/i.test(message)) throw new ProjectError(WORKFLOW_ADVICE);
  if (/no new commits/i.test(message)) return { said: `nothing to merge, it has every commit of ${base}: the branch itself changed the workflow or factory files`, failed: false };
  if (/merge conflict/i.test(message)) return { said: `not updated, it conflicts with ${base}: merge ${base} into ${plain(c.branch)} by hand, resolve the conflicts and push`, failed: true };
  if (/head sha/i.test(message)) return { said: 'not updated, the branch moved after it was listed: run this command again', failed: true };
  return { said: `not updated, ${message === '' ? 'GitHub did not answer' : `GitHub says: ${plain(message.slice(0, 200))}`}`, failed: true };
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
  const unread = new ProjectError(`could not read the open factory changes of ${p.repo}: run this again`);

  // Before the update is merged there is nothing newer to bring into the changes.
  const pulls = await gh.openPullRequests().catch(() => {
    throw unread;
  });
  const own = pulls.find((x) => x.here && x.branch.startsWith('factory-update/'));
  if (own !== undefined) throw new ProjectError(`pull request #${own.number} (${own.branch}) of ${p.repo} is still open: merge it first (or close it), then run \`${AGAIN}\` again`);

  // The same list as `factory check` names, without its limit of 50.
  const changes = await gh.openFactoryChanges(Infinity);
  if (changes === null) throw unread;
  const behind = changes.filter((c) => c.behind);
  if (behind.length === 0) {
    say('no open change needs updating');
    return 0;
  }
  const one = behind.length === 1;
  const base = plain(p.defaultBranch);
  say(`${p.repo}: ${behind.length} open change${one ? ' is' : 's are'} behind the workflow or factory files of ${base}:`);
  for (const c of behind) say(`  #${c.number}  ${plain(c.branch)}`);
  say(`\nUpdating merges ${base} into each of these branches, with your GitHub login. Each update starts a factory run.`);
  say('A change that was already verified is tested and verified again, and approvals given after the build (the review and the deploy approval) must be given again. Spec and plan approvals stay.\n');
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
  for (const c of behind) {
    const r = await updateBranch(p, c, run);
    say(`#${c.number} (${plain(c.branch)}): ${r.said}`);
    if (r.failed) failed += 1;
  }
  if (failed === 0) return 0;
  process.stderr.write(`${failed} of ${behind.length} change${one ? ' was' : 's were'} not updated\n`);
  return 1;
}
