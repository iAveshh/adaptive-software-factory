/**
 * `zforge stale-labels spec|plan...` (step `stale`, after a push that changed those documents): prints the documents
 * whose approval label must go; the step removes those, and all of them when this command fails. A label stays only
 * when nothing about it is in doubt: it was set after GitHub got the push (the event's updated_at, never a commit date,
 * which a pusher writes) and after the document's commit date, the branch still holds the pushed document, and on a
 * local change CI had already stamped that document before the label (otherwise CI stamps it now and next-stage calls
 * the approval stale). For each label it takes off it posts one comment (once per pushed commit).
 * env: GITHUB_REPOSITORY, ZFORGE_PR, ZFORGE_CHANGE_ID, AFTER_SHA, GITHUB_EVENT_PATH.
 */
import { isGateRecord } from '../github/identity.js';
import { approvalsFromEvents, GhCliClient, type CommandRunner, type IssueComment, type LabelEvent } from '../github/client.js';
import { readFileSync } from 'node:fs';
import { parseChangeId, required, UsageError } from './context.js';
import { voiceFromEnv } from '../github/voice.js';
import { spawnRunner } from './runner.js';

const DOCS = ['spec', 'plan'] as const;
type Doc = (typeof DOCS)[number];

export async function staleLabelsCmd(argv: string[], run: CommandRunner = spawnRunner, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const repo = env['GITHUB_REPOSITORY'] ?? '';
  const pr = Number(env['ZFORGE_PR']);
  const after = env['AFTER_SHA'] ?? '';
  const id = parseChangeId(env['ZFORGE_CHANGE_ID'] ?? '');
  if (!/^[0-9a-f]{40}$/.test(after) || !Number.isInteger(pr) || pr < 1) throw new UsageError('AFTER_SHA must be a commit sha and ZFORGE_PR a number');
  if (!argv.every((d) => (DOCS as readonly string[]).includes(d))) throw new UsageError('the documents are spec and plan');
  const gh = new GhCliClient(run, repo, voiceFromEnv());
  // Unreadable: NaN, so nothing is kept.
  let pushed = NaN;
  try {
    const event = JSON.parse(readFileSync(env['GITHUB_EVENT_PATH'] ?? '', 'utf8')) as { pull_request?: { updated_at?: unknown } };
    pushed = Date.parse(String(event.pull_request?.updated_at));
  } catch {
    process.stderr.write('::warning::the event cannot be read; the approval labels are removed\n');
  }
  const api = async (path: string): Promise<unknown> => {
    const r = await run('gh', ['api', `repos/${repo}/${path}`]);
    if (r.exitCode !== 0) throw new Error(`${path} cannot be read`);
    return JSON.parse(r.stdout);
  };
  const blob = async (doc: Doc, ref: string): Promise<string> => {
    const sha = ((await api(`contents/zforge-evidence/${id}/${doc}.md?ref=${ref}`)) as { sha?: unknown }).sha;
    if (typeof sha !== 'string') throw new Error(`${doc}.md cannot be read at ${ref}`);
    return sha;
  };
  const committed = async (doc: Doc): Promise<number> => {
    const list = (await api(`commits?sha=${after}&path=zforge-evidence/${id}/${doc}.md&per_page=1`)) as { commit?: { committer?: { date?: unknown } } }[];
    return Date.parse(String(list[0]?.commit?.committer?.date));
  };
  let events: LabelEvent[] | null = null;
  let comments: IssueComment[] = [];
  let local = true;
  try {
    events = await gh.labelEvents(pr);
    comments = await gh.issueComments(pr);
    local = (await gh.labels(pr)).includes('zforge:local');
  } catch {
    process.stderr.write('::warning::the labels or comments could not be read; the approval labels are removed\n');
    events = null;
  }
  const removed: Doc[] = [];
  for (const doc of argv as Doc[]) {
    const approval = events === null ? undefined : approvalsFromEvents(events).find((a) => a.gate === doc);
    let keep = false;
    try {
      const at = Date.parse(approval?.at ?? '');
      if (at > pushed && at > (await committed(doc))) {
        const sha = await blob(doc, after);
        keep = sha === (await blob(doc, `zforge/${id}`)) && (!local || stampedBefore(comments, doc, sha, at));
      }
    } catch (e) {
      process.stderr.write(`::warning::the approval of ${doc}.md could not be checked: ${(e as Error).message.split('\n', 1)[0]}\n`);
    }
    if (keep) continue;
    process.stdout.write(`${doc}\n`);
    if (events === null || approval !== undefined) removed.push(doc);
  }
  const marker = `<!-- zforge:approval-removed ${after} -->`;
  if (removed.length > 0 && !comments.some((c) => (c.bot === true || isGateRecord(c)) && c.body.includes(marker))) {
    const names = removed.map((d) => `zforge:${d}-approved (${d}.md)`).join(' and ');
    await gh.comment(pr, `${marker}\nZforge: ${after.slice(0, 7)} was pushed with a change to ${removed.map((d) => `${d}.md`).join(' and ')}, and no approval given after it could be confirmed, so this label is removed: ${names}. Read the document again, then add the label again.`)
      .catch(() => process.stderr.write('::warning::the comment about the removed approval could not be posted\n'));
  }
  return 0;
}

/** CI's newest stamp records name this blob, and the first of them in a row is older than the approval. */
function stampedBefore(comments: IssueComment[], doc: Doc, sha: string, at: number): boolean {
  const records = comments
    .filter(isGateRecord)
    .flatMap((c) => {
      const m = /<!-- zforge:stamped spec=([0-9a-f]{40}|none) plan=([0-9a-f]{40}|none)/.exec(c.body);
      return m === null ? [] : [{ at: Date.parse(c.at), blob: m[doc === 'spec' ? 1 : 2] }];
    })
    .sort((a, b) => a.at - b.at);
  let first = NaN;
  for (let i = records.length - 1; i >= 0 && records[i]!.blob === sha; i--) first = records[i]!.at;
  return at > first;
}
