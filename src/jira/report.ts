/**
 * What the factory tells a Jira ticket (docs/superpowers/specs/2026-12-19-jira-tickets-design.md, "Written back to
 * Jira"; batch 2 plan as corrected by Fable 5.2). A reconciler: each call works out every notice that should exist from
 * state it reads itself (the change's pull request and branch, the factory bot's marker comments, deploy.json on the
 * branch) plus enumerated facts from the workflow (the run job's result, resolve's "delivered"), and posts the ones not
 * yet on the ticket. Nothing here takes agent-written text: no PR title or body, no spec, no free-text output.
 *
 * Every notice starts with "Factory" (the ticket reader drops such comments) and its first line is its identity: a
 * comment by the factory's own Jira account with the same first line means it was posted.
 */
import { WORKFLOW_BOT, type HeadPr, type IssueComment } from '../github/client.js';
import { adfToText } from './adf.js';
import type { JiraClient } from './client.js';

export interface ReportGithub {
  pullsByHead(branch: string): Promise<HeadPr[]>;
  issueComments(pr: number): Promise<IssueComment[]>;
  branchExists(branch: string): Promise<boolean>;
  /** A file's text on a branch, or null when it is not there. */
  fileOnBranch(branch: string, path: string): Promise<string | null>;
}

export interface ReportState {
  key: string;
  /** owner/name */
  repo: string;
  /** https://github.com or the server's URL. */
  server: string;
  /** This workflow run's id (digits). */
  runId: string;
  pr: { number: number; open: boolean; merged: boolean } | null;
  branchExists: boolean;
  /** Resolve refused a dispatch of a delivered ticket. */
  delivered: boolean;
  /** Marker lines of the factory bot's comments on the pull request, oldest first. */
  markers: string[];
  /** The commit a successful deploy.json on the branch names, or null. */
  deployedCommit: string | null;
  /** The job this report follows (run or deploy) failed. */
  runFailed: boolean;
  /** The job this report follows. */
  job: 'run' | 'deploy';
  /** The run job ended at stage deploy (the deploy job waits for its approval). */
  deployNext: boolean;
}

/** perRun: a fact of this run only (delivered, deploy started, a failure); the next report cannot post it, so it goes first. */
export interface Notice { first: string; body: string; perRun?: boolean }

/** The factory's gate markers the report turns into notices. The value is checked per kind (as gateInputProblems does). */
const MARKER_RE = /^<!-- factory:(spec-ready|plan-ready|review-ready|await-review|await-deploy-approval|ticket-changed)(?: ([^ ]{1,80}))? -->$/;
const ISO_AT = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]{8,15}Z$/;
/** A marker's value is one the trusted gate could have written: an ISO time, a CODE SIG or a ticket signature, or none. */
function markerValueOk(kind: string, value: string | undefined): boolean {
  switch (kind) {
    case 'spec-ready':
    case 'plan-ready': return value === 'unknown' || (value !== undefined && ISO_AT.test(value) && !Number.isNaN(Date.parse(value)));
    case 'review-ready': return value === 'unknown' || (value !== undefined && /^[0-9a-f]{64}$/.test(value));
    case 'ticket-changed': return value !== undefined && /^[0-9a-f]{64}$/.test(value);
    default: return value === undefined;
  }
}

/** At most this many notices are posted by one report; the rest wait for the next (a flood of forged markers stays small). */
export const NOTICES_PER_REPORT = 10;

/** The marker lines of the factory bot's comments (the workflow's own login only). */
export function markerLines(comments: IssueComment[]): string[] {
  const out: string[] = [];
  for (const c of comments) {
    if (c.login !== WORKFLOW_BOT) continue;
    for (const l of c.body.split('\n')) {
      const m = MARKER_RE.exec(l.trim());
      if (m !== null && markerValueOk(m[1]!, m[2])) out.push(l.trim());
    }
  }
  return out;
}

/** The pull request the report follows: the open one from factory/<key> of this repository, else the newest. */
export function pickPr(prs: HeadPr[], repo: string): ReportState['pr'] {
  const own = prs.filter((p) => p.headRepo.toLowerCase() === repo.toLowerCase());
  const open = own.filter((p) => p.state === 'open').sort((a, b) => b.number - a.number)[0];
  const p = open ?? own.sort((a, b) => b.number - a.number)[0];
  return p === undefined ? null : { number: p.number, open: p.state === 'open', merged: p.merged };
}

export async function gatherState(gh: ReportGithub, o: { key: string; repo: string; server: string; runId: string; delivered: boolean; runFailed: boolean; deployNext: boolean; job: 'run' | 'deploy' }): Promise<ReportState> {
  const branch = `factory/${o.key}`;
  const pr = pickPr(await gh.pullsByHead(branch), o.repo);
  const branchExists = await gh.branchExists(branch);
  const markers = pr === null ? [] : markerLines(await gh.issueComments(pr.number));
  let deployedCommit: string | null = null;
  if (branchExists) {
    const raw = await gh.fileOnBranch(branch, `factory-evidence/${o.key}/deploy.json`);
    try {
      const d = raw === null ? null : (JSON.parse(raw) as { success?: unknown; commit?: unknown });
      if (d !== null && d.success === true && typeof d.commit === 'string' && /^[0-9a-f]{40}$/.test(d.commit)) deployedCommit = d.commit;
    } catch {
      /* not a record */
    }
  }
  return { ...o, pr, branchExists, markers, deployedCommit };
}

/** Every notice the state calls for, in the order they happen. Empty without proof that the ticket is a factory change. */
export function noticesFor(s: ReportState): Notice[] {
  // Proof rule: a dispatcher can name any key of the project, so nothing is written to a ticket the factory never ran.
  if (s.pr === null && !s.branchExists && !s.delivered) return [];
  const base = `${s.server}/${s.repo}`;
  const prUrl = s.pr === null ? null : `${base}/pull/${s.pr.number}`;
  const runUrl = `${base}/actions/runs/${s.runId}`;
  const on = s.pr === null ? '' : ` on pull request #${s.pr.number}`;
  const out: Notice[] = [];
  const add = (first: string, ...lines: string[]): void => addN(false, first, ...lines);
  const addRun = (first: string, ...lines: string[]): void => addN(true, first, ...lines);
  const addN = (perRun: boolean, first: string, ...lines: string[]): void => {
    if (!out.some((n) => n.first === first)) out.push({ first, ...(perRun ? { perRun } : {}), body: [first, '', ...lines, ...(prUrl === null ? [] : [`Pull request: ${prUrl}`]), `Run: ${runUrl}`].join('\n') });
  };
  if (s.delivered) addRun(`Factory: ticket ${s.key} was already delivered; the dispatch did not run it again.`, 'For more work, create a new ticket.');
  for (const m of s.markers) {
    const [, kind, value] = MARKER_RE.exec(m)!;
    switch (kind) {
      case 'spec-ready': add(`Factory: spec ready for approval${on} (${value ?? 'unknown'}).`, 'A person with write access reviews it on GitHub and adds the label factory:spec-approved.'); break;
      case 'plan-ready': add(`Factory: plan ready for approval${on} (${value ?? 'unknown'}).`, 'A person with write access reviews it on GitHub and adds the label factory:plan-approved.'); break;
      case 'review-ready': add(`Factory: change verified and ready for review${on} (${(value ?? 'unknown').slice(0, 12)}).`, 'The code is built and its checks passed; the review happens on GitHub.'); break;
      case 'await-review': add(`Factory: waiting for a reviewer's approval${on}.`, 'A configured reviewer approves the pull request on GitHub.'); break;
      case 'await-deploy-approval': add(`Factory: deploy approval waiting${on}.`, 'The deploy waits for its approval on GitHub.'); break;
      case 'ticket-changed': add(`Factory: ticket changed after the spec was drafted${on} (${(value ?? 'unknown').slice(0, 12)}).`, 'Any spec approval given before the change no longer counts; a person approves the spec again on GitHub.'); break;
    }
  }
  if (s.deployNext && s.pr !== null) addRun(`Factory: deploy job started${on} (run ${s.runId}).`, 'It may wait for its environment approval on GitHub.');
  if (s.deployedCommit !== null) add(`Factory: deployed${on} (${s.deployedCommit.slice(0, 12)}).`, 'The verified change is deployed; a person merges the pull request on GitHub.');
  if (s.runFailed && s.job === 'deploy') addRun(`Factory: the deploy job failed or its approval was refused (run ${s.runId}).`, 'See the run on GitHub; nothing more was deployed by it.');
  else if (s.runFailed) addRun(`Factory: a run failed (run ${s.runId}).`, s.pr === null ? 'See the run on GitHub; a person starts the run again.' : 'See the run on GitHub; a person comments /factory on the pull request to try again.');
  return out;
}

/** The remote link's fixed title (never the PR title: that is agent text). */
export const linkTitle = (repo: string, pr: number): string => `Pull request #${pr} (${repo})`;

/**
 * Posts the notices not yet on the ticket (same first line, by the factory's own account) and the remote link to the
 * pull request. A failed write is a warning; the next call tries again. Returns how many comments were posted.
 */
export async function reconcile(jira: JiraClient, key: string, notices: Notice[], link: { url: string; title: string } | null, warn: (m: string) => void): Promise<number> {
  if (notices.length === 0 && link === null) return 0;
  const me = await jira.myself();
  const firsts = new Set((await jira.allComments(key)).filter((c) => c.author?.accountId === me.accountId).map((c) => adfToText(c.body).split('\n')[0]!.trim()));
  let posted = 0;
  // This run's facts first: a later report does not carry them, while state-based notices come back by themselves.
  const due = notices.filter((n) => !firsts.has(n.first)).sort((a, b) => Number(b.perRun === true) - Number(a.perRun === true));
  if (due.length > NOTICES_PER_REPORT) warn(`${due.length} notices are due on ${key}; ${NOTICES_PER_REPORT} are posted now and the rest by the next report`);
  for (const n of due.slice(0, NOTICES_PER_REPORT)) {
    try {
      await jira.addComment(key, n.body);
      firsts.add(n.first);
      posted++;
    } catch (e) {
      warn(`the notice "${n.first}" could not be posted on ${key}: ${e instanceof Error ? e.message : 'error'}`);
    }
  }
  if (link !== null) {
    await jira.addRemoteLink(key, link.url, link.title).catch((e: unknown) => warn(`the link to the pull request could not be added on ${key}: ${e instanceof Error ? e.message : 'error'}`));
  }
  return posted;
}
