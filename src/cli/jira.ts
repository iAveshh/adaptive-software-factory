/**
 * `zforge jira report` and `zforge jira check`: the trusted Jira steps after the agent (jira.tickets on).
 *
 * - `jira report --change KEY --repo owner/name --run-id N --job run|deploy --outcome R [--stage S] [--jira-stop delivered] [--deploy-ask no] --config path`
 *   (the two jira-report jobs): reconciles the ticket's notices from GitHub state (src/jira/report.ts). It never fails
 *   the workflow on a Jira or GitHub problem: it warns, and the next report tries again.
 * - `jira check --config path` (the health job): calls Jira's /myself once. An empty token or a refused token fails;
 *   an outage only warns.
 */
import { isJiraChange } from '../change-id.js';
import { specPlanApprovers } from '../config/schema.js';
import { identityOf } from '../github/identity.js';
import { GhCliClient } from '../github/client.js';
import { JIRA_REFUSED, JiraError, jiraClient, type JiraClient, type JiraClientOptions } from '../jira/client.js';
import { gatherState, linkTitle, noticesFor, reconcile, type ReportGithub } from '../jira/report.js';
import { jiraEnvProblem, jiraFromEnv } from '../jira/ticket.js';
import { config, parse, required, UsageError } from './context.js';
import { spawnRunner } from './runner.js';

export interface JiraCliDeps {
  makeJira?: (o: JiraClientOptions) => JiraClient;
  makeGithub?: (repo: string) => ReportGithub;
  env?: NodeJS.ProcessEnv;
}

const OUTCOMES = ['success', 'failure', 'cancelled', 'skipped'] as const;

/** The server URL of the run: GITHUB_SERVER_URL when it is a plain https origin, else https://github.com. */
export function serverUrl(env: NodeJS.ProcessEnv): string {
  const s = env['GITHUB_SERVER_URL'] ?? '';
  return /^https:\/\/[A-Za-z0-9.-]{1,253}(:[0-9]{1,5})?$/.test(s) ? s : 'https://github.com';
}

const warn = (m: string): void => void process.stderr.write(`::warning::${m}\n`);

export async function jiraReport(argv: string[], deps: JiraCliDeps = {}): Promise<number> {
  const v = parse(argv, {
    change: { type: 'string' }, repo: { type: 'string' }, 'run-id': { type: 'string' }, job: { type: 'string' },
    outcome: { type: 'string' }, stage: { type: 'string' }, 'jira-stop': { type: 'string' }, 'deploy-ask': { type: 'string' }, config: { type: 'string' },
  });
  const key = required(v, 'change');
  const repo = required(v, 'repo');
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new UsageError('--repo must be owner/name');
  const runId = required(v, 'run-id');
  if (!/^[0-9]{1,20}$/.test(runId)) throw new UsageError('--run-id must be digits');
  const job = required(v, 'job');
  if (job !== 'run' && job !== 'deploy') throw new UsageError('--job must be run or deploy');
  const outcome = required(v, 'outcome');
  if (!(OUTCOMES as readonly string[]).includes(outcome)) throw new UsageError(`--outcome must be one of ${OUTCOMES.join(', ')}`);
  const stop = typeof v['jira-stop'] === 'string' ? v['jira-stop'] : '';
  if (stop !== '' && stop !== 'delivered') throw new UsageError('--jira-stop must be delivered or empty');
  const stage = typeof v['stage'] === 'string' ? v['stage'] : '';
  const cfg = config(v);
  const projectKey = cfg.jira?.tickets === true ? cfg.jira.projectKey : undefined;
  if (projectKey === undefined || !isJiraChange(key, projectKey)) {
    process.stdout.write(`${key} is not a change of the Jira project; nothing reported\n`);
    return 0;
  }
  const env = deps.env ?? process.env;
  const jira = jiraFromEnv(cfg, env, deps.makeJira ?? jiraClient);
  if (jira === null) {
    warn(`${jiraEnvProblem(cfg, env)}; nothing was reported on ${key}`);
    return 0;
  }
  try {
    const gh = deps.makeGithub?.(repo) ?? new GhCliClient(spawnRunner, repo);
    const server = serverUrl(env);
    const state = await gatherState(gh, {
      key, repo, server, runId,
      delivered: stop === 'delivered',
      runFailed: outcome === 'failure',
      deployNext: job === 'run' && outcome === 'success' && stage === 'deploy' && v['deploy-ask'] !== 'no',
      job,
      approvers: specPlanApprovers(cfg),
    }, identityOf(cfg));
    const notices = noticesFor(state);
    const link = state.pr === null ? null : { url: `${server}/${repo}/pull/${state.pr.number}`, title: linkTitle(repo, state.pr.number) };
    const posted = await reconcile(jira, key, notices, notices.length === 0 ? null : link, warn);
    process.stdout.write(`${posted} notice(s) posted on ${key} (${notices.length} due)\n`);
  } catch (e) {
    warn(`the report on ${key} could not be made: ${e instanceof Error ? e.message : 'error'}; the next report tries again`);
  }
  return 0;
}

export async function jiraCheck(argv: string[], deps: JiraCliDeps = {}): Promise<number> {
  const v = parse(argv, { config: { type: 'string' } });
  const cfg = config(v);
  if (cfg.jira?.tickets !== true) {
    process.stdout.write('jira.tickets is off; nothing to check\n');
    return 0;
  }
  const jira = jiraFromEnv(cfg, deps.env ?? process.env, deps.makeJira ?? jiraClient);
  if (jira === null) {
    process.stderr.write(`::error::${jiraEnvProblem(cfg, deps.env ?? process.env)}: zforge cannot read Jira tickets\n`);
    return 1;
  }
  try {
    await jira.myself();
    process.stdout.write('Jira token works\n');
    return 0;
  } catch (e) {
    if (e instanceof JiraError && e.kind === 'refused') {
      process.stderr.write(`::error::${JIRA_REFUSED}\n`);
      return 1;
    }
    warn(`Jira could not be reached to check the token: ${e instanceof Error ? e.message : 'error'}`);
    return 0;
  }
}
