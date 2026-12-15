import { isBotLogin, type LabelEvent, REVOKE_MARKER, type RestReview, WORKFLOW_BOT } from '../github/client.js';
import { type ChangeView, MARKERS, type RawComment, type RawRun, type Status } from './change.js';
import { commitsListing, type EvidenceCommit } from './trailers.js';

export type Row = 'spec' | 'plan' | 'build' | 'verify' | 'deploy';
export interface Span {
  from: string;
  to: string;
}
export interface TimelineEntry {
  row: Row;
  state: 'done' | 'current' | 'todo' | 'not-needed';
  /** The agent's runs on this stage (a running run ends now). */
  agent: Span[];
  /** Waits on the gate after this stage (an open wait ends now). */
  wait: Span[];
  /** The person whose approval ended the latest wait; null when none did (or a pending deployment was approved). */
  approvedBy: string | null;
  /** The change runs locally and this stage, done or under way, has no CI run. */
  local: boolean;
}
export interface Current {
  kind: 'agent-ci' | 'agent-local' | 'waiting' | 'waiting-local' | 'failed' | 'done';
  since: string | null;
}

const ROWS: readonly Row[] = ['spec', 'plan', 'build', 'verify', 'deploy'];
const EVIDENCE: Record<Row, string> = { spec: 'spec.md', plan: 'plan.md', build: 'test-output.txt', verify: 'review.md', deploy: 'deploy.json' };
/** The bot's evidence push can land just after the run ends. */
const GRACE = 2 * 60_000;
const ROW_OF_STAGE: Record<ChangeView['stage'], Row | null> = {
  'draft-spec': 'spec',
  'await-spec-approval': 'spec',
  'draft-plan': 'plan',
  'await-plan-approval': 'plan',
  build: 'build',
  verify: 'verify',
  'await-review': 'verify',
  'await-deploy-approval': 'deploy',
  deploy: 'deploy',
  'pending-deployment': 'deploy',
  done: null,
};

const t = (s: string | null | undefined): number => (s ? Date.parse(s) : NaN);
const valid = (s: string | null | undefined): s is string => !Number.isNaN(t(s));
const byFrom = (a: Span, b: Span): number => t(a.from) - t(b.from);

/** Each start paired with the first end after it; starts that share an end count once (the earliest). */
export function pair(starts: string[], ends: string[]): Span[] {
  const ordered = (xs: string[]) => xs.filter((x) => !Number.isNaN(t(x))).sort((a, b) => t(a) - t(b));
  const e = ordered(ends);
  const out = new Map<string, Span>();
  for (const from of ordered(starts)) {
    const to = e.find((x) => t(x) > t(from));
    if (to !== undefined && !out.has(to)) out.set(to, { from, to });
  }
  return [...out.values()];
}

/** The row of a finished run: the latest stage with an evidence commit between its start and its end plus the grace. */
export function rowOfRun(run: { from: string; to: string }, cs: EvidenceCommit[]): Row | null {
  let found: Row | null = null;
  for (const row of ROWS) {
    if (commitsListing(cs, EVIDENCE[row]).some((c) => t(c.at) >= t(run.from) && t(c.at) <= t(run.to) + GRACE)) found = row;
  }
  return found;
}

/** A run a person started: the empty runs of the factory's own pushes say nothing about the change. */
const humanRun = (r: RawRun): boolean => !isBotLogin(r.triggering_actor?.login ?? r.actor?.login ?? '');

type Approval = { at: string; by: string };

/** The stages of one change, each with its agent time and the wait on the gate after it, and what is happening now. */
export function buildTimeline(i: {
  commits: EvidenceCommit[];
  runs: RawRun[];
  labelEvents: LabelEvent[];
  reviews: RestReview[];
  comments: RawComment[];
  stage: ChangeView['stage'];
  status: Status;
  needed: Set<Row>;
  local: boolean;
  /** The pull request's last update: when a local wait has no earlier stage end to date from. */
  updatedAt: string;
  now: number;
}): { timeline: TimelineEntry[]; current: Current } {
  const nowIso = new Date(i.now).toISOString();
  const curRow = ROW_OF_STAGE[i.stage];
  const curIdx = curRow === null ? ROWS.length : ROWS.indexOf(curRow);
  const humans = i.runs.filter(humanRun);
  // The API lists runs newest first.
  const latest = humans[0];
  const running = latest !== undefined && (latest.status === 'in_progress' || latest.status === 'queued') ? latest : undefined;

  const agent = new Map<Row, Span[]>(ROWS.map((r) => [r, []]));
  for (const r of humans) {
    if (r.status !== 'completed' || !valid(r.run_started_at) || t(r.updated_at) < t(r.run_started_at)) continue;
    const span = { from: r.run_started_at, to: r.updated_at };
    const row = rowOfRun(span, i.commits);
    if (row !== null) agent.get(row)!.push(span);
  }
  if (i.status === 'agent' && curRow !== null && running && valid(running.run_started_at)) {
    agent.get(curRow)!.push({ from: running.run_started_at, to: nowIso });
  }

  const humanLabeled = (label: string): Approval[] =>
    i.labelEvents
      .filter((e) => e.label === label && e.action === 'labeled' && e.actor !== '' && !isBotLogin(e.actor) && valid(e.createdAt))
      .map((e) => ({ at: e.createdAt!, by: e.actor }));
  const marked = (marker: string): string[] => i.comments.filter((m) => m.body?.includes(marker) && valid(m.created_at)).map((m) => m.created_at);
  const commitTimes = (row: Row): string[] => commitsListing(i.commits, EVIDENCE[row]).map((c) => c.at);
  const revokes = i.comments.filter((m) => m.body?.includes(REVOKE_MARKER) && m.user?.login === WORKFLOW_BOT && valid(m.created_at)).map((m) => m.created_at);
  const approvedReviews: Approval[] = i.reviews
    .filter((r) => r.state === 'APPROVED' && r.user?.login && !isBotLogin(r.user.login) && valid(r.submitted_at))
    .map((r) => ({ at: r.submitted_at!, by: r.user!.login! }));

  /** Each row's gate: what starts a wait, what ends it, and what else restarts an open one (a revocation). */
  const gates: Partial<Record<Row, { starts: string[]; ends: Approval[]; restarts: string[] }>> = {
    spec: { starts: commitTimes('spec'), ends: humanLabeled('factory:spec-approved'), restarts: revokes },
    plan: { starts: commitTimes('plan'), ends: humanLabeled('factory:plan-approved'), restarts: revokes },
    verify: { starts: marked(MARKERS['await-review']!), ends: approvedReviews, restarts: [] },
    deploy: { starts: marked(MARKERS['await-deploy-approval']!), ends: humanLabeled('factory:deploy-approved'), restarts: [] },
  };

  let waitingSince: string | null = null;
  const timeline: TimelineEntry[] = ROWS.map((row, idx) => {
    const state: TimelineEntry['state'] = !i.needed.has(row) ? 'not-needed' : idx < curIdx ? 'done' : idx === curIdx ? 'current' : 'todo';
    const gate = gates[row];
    const wait = gate ? pair(gate.starts, gate.ends.map((e) => e.at)) : [];
    const lastClosed = [...wait].sort((a, b) => t(a.to) - t(b.to)).pop();
    let approvedBy = lastClosed ? (gate!.ends.find((e) => e.at === lastClosed.to)?.by ?? null) : null;

    if (state === 'current' && i.status === 'waiting') {
      let since: string | null = null;
      if (i.stage === 'pending-deployment') {
        since = humans.find((r) => r.status === 'waiting')?.updated_at ?? null;
      } else if (gate) {
        // As the card's waiting time: the newest start, unless an approval came after it.
        const lastEnd = Math.max(-Infinity, ...gate.ends.map((e) => t(e.at)));
        since = [...gate.starts, ...gate.restarts].filter((s) => t(s) >= lastEnd).sort((a, b) => t(a) - t(b)).pop() ?? null;
      }
      if (since !== null) {
        wait.push({ from: since, to: nowIso });
        approvedBy = null;
      }
      waitingSince = since;
    }

    const spans = agent.get(row)!.sort(byFrom);
    return {
      row,
      state,
      agent: spans,
      wait: wait.sort(byFrom),
      approvedBy,
      local: i.local && spans.length === 0 && (state === 'done' || state === 'current'),
    };
  });

  let current: Current;
  if (i.status === 'failed') {
    current = { kind: 'failed', since: humans.find((r) => r.status === 'completed' && r.conclusion === 'failure')?.updated_at ?? null };
  } else if (i.status === 'done') {
    current = { kind: 'done', since: null };
  } else if (i.status === 'waiting') {
    current = { kind: 'waiting', since: waitingSince };
  } else if (running) {
    current = { kind: 'agent-ci', since: valid(running.run_started_at) ? running.run_started_at : null };
  } else if (i.local) {
    const ends = timeline.slice(0, curIdx).flatMap((e) => [...e.agent, ...e.wait].map((s) => s.to));
    const prev = ends.sort((a, b) => t(a) - t(b)).pop();
    current = { kind: 'waiting-local', since: prev ?? i.updatedAt };
  } else {
    current = { kind: 'agent-ci', since: null };
  }
  return { timeline, current };
}
