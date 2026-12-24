import { ConfigError } from '../config/load.js';
import type { ZforgeConfig } from '../config/schema.js';
import { fromRepo, readChangeAndText, readConfig, type ChangeView, type PullSummary, type ReviewText } from './change.js';
import { GithubReadError, isNetworkError, isRateLimitError, type ReadClient } from './github.js';
import { computeHealth, mergedChanges, readClosed, type ClosedChange, type Health, type MergedChange } from './health.js';
import { readProgress, type ProgressRecord } from '../local/progress.js';
import { ROW_OF_STAGE, ROWS, type Row, type ViewStage } from './timeline.js';

export interface Snapshot {
  repo: string;
  login: string;
  reviewers: string[];
  open: ChangeView[];
  health: Health;
  updatedAt: number;
  paused: boolean;
  error: string | null;
}

export interface PollResult {
  cursor: number;
  changed: ChangeView[];
  removed: number[];
  health?: Health;
  /**
   * The changes merged in the last 28 days with their spend, for the view only: sent with a null cursor, when they
   * changed since the cursor, or when asked for, and never before they were read.
   */
  merged?: MergedChange[];
  updatedAt: number;
  paused: boolean;
  error: string | null;
  /**
   * Pull request number to the latest line of its running local agent, for the view only: agent text never goes on a
   * ChangeView or the Snapshot, which model-visible tools return.
   */
  lines: Record<number, string>;
  /**
   * Pull request number to the text of its AI review and pull request comments, for each change in `changed` that has
   * any (a changed change without an entry has none), for the view only: like `lines`, never on a ChangeView.
   * With `reviewText` asked for, the texts of every open change, changed or not.
   */
  reviewText: Record<number, ReviewText>;
}

export interface StoreDeps {
  readChange: typeof readChangeAndText;
  readClosed: typeof readClosed;
  readConfig: typeof readConfig;
  readProgress: (repo: string) => ProgressRecord[];
}

const TICK_MS = 15_000;
const ACTIVE_MS = 60_000;
const BACKOFF_MS = [30_000, 60_000, 120_000, 240_000, 300_000];
const CLOSED_EVERY_MS = 10 * 60_000;
const CLOSED_DAYS = 28;

interface Run {
  head_branch?: string;
  updated_at?: string;
}

const t = (s: string | undefined): number => (s === undefined ? 0 : Date.parse(s) || 0);

/**
 * The timeline row a progress record's stage selects, by exact match against a row name or a stage name like
 * `draft-spec`; null otherwise. The record's text is only ever compared, never copied.
 */
function rowOfStage(stage: string): Row | null {
  const row = ROWS.find((r) => r === stage);
  if (row !== undefined) return row;
  return Object.hasOwn(ROW_OF_STAGE, stage) ? ROW_OF_STAGE[stage as ViewStage] : null;
}

/** How long after a local run's last update CI is taken to be about to check it. */
const JUST_PUSHED_MS = 5 * 60_000;

/** A time from the progress file, rewritten as our own ISO string (the file is written by the local agent's process); null when it does not parse. */
function isoTime(s: string): string | null {
  const n = Date.parse(s);
  return Number.isNaN(n) ? null : new Date(n).toISOString();
}

/**
 * A change with its local run laid over it: a running record makes the agent local and under way since the record's
 * start, on the current row; a done record gives its stage's row (or the current row) the run as an agent span, and,
 * when GitHub says the change waits for a local run but no run started after the record's last update, shows CI
 * about to check it (agent-ci since that update).
 * A running record also marks the agent as working; it is ignored when GitHub says the change waits on a person or is done.
 * No text from the record reaches the view: its times are re-written from parsed values (a record whose times do not
 * parse is ignored), its stage only selects a row, and its latest line is never copied.
 */
export function withLocal(v: ChangeView, r: ProgressRecord | undefined, now: number = Date.now()): ChangeView {
  if (r === undefined) return v;
  const startedAt = isoTime(r.startedAt);
  const updatedAt = isoTime(r.updatedAt);
  if (startedAt === null || updatedAt === null) return v;
  if (r.state === 'running') {
    // Only a change GitHub has an agent stage (or a failed run) for can be running locally; one waiting on a person,
    // or done, keeps its status.
    if (v.status !== 'agent' && v.status !== 'failed') return v;
    return {
      ...v,
      status: 'agent',
      current: { kind: 'agent-local', since: startedAt },
      timeline: v.timeline.map((e) => (e.state === 'current' ? { ...e, local: true } : e)),
    };
  }
  if (r.state === 'done') {
    const row = rowOfStage(r.stage) ?? v.timeline.find((e) => e.state === 'current')?.row ?? null;
    if (row === null) return v;
    const span = { from: startedAt, to: updatedAt };
    // Just pushed: GitHub's view waits for a local run, but the run is done and CI (no run started since) is about to
    // check it. Only a recent record counts, so a skewed clock cannot pin the change at agent-ci.
    const recent = now - Date.parse(updatedAt) < JUST_PUSHED_MS;
    const pushedSinceLastRun = recent && (v.lastRunAt == null || Number.isNaN(Date.parse(v.lastRunAt)) || Date.parse(updatedAt) > Date.parse(v.lastRunAt));
    return {
      ...v,
      ...(v.current.kind === 'waiting-local' && pushedSinceLastRun ? { current: { kind: 'agent-ci' as const, since: updatedAt } } : {}),
      timeline: v.timeline.map((e) =>
        e.row !== row || e.agent.some((a) => a.from === span.from && a.to === span.to) ? e : { ...e, agent: [...e.agent, span].sort((a, b) => t(a.from) - t(b.from)), local: true },
      ),
    };
  }
  return v;
}

/** `owner/name` as GitHub writes it, safe to put in a request path. */
const FULL_NAME = /^[A-Za-z0-9_-]+\/(?!\.\.?$)[A-Za-z0-9._-]+$/;

export function createStore(o: {
  client: ReadClient;
  repo: string;
  now?: () => number;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
  deps?: Partial<StoreDeps>;
}) {
  const { client } = o;
  /** The repository's name now: the one given, until GitHub gives another (it redirects reads of a renamed one). */
  let repo = o.repo;
  const now = o.now ?? Date.now;
  const setTimer = o.setTimer ?? setTimeout;
  const clearTimer = o.clearTimer ?? clearTimeout;
  const deps: StoreDeps = { readChange: readChangeAndText, readClosed, readConfig, readProgress: (r) => readProgress(r), ...o.deps };

  let login: string | null = null;
  let defaultBranch: string | null = null;
  let headSha: string | null = null;
  let cfg: ZforgeConfig | null = null;
  let version = 0;
  /** Each open change as read from GitHub. */
  const read = new Map<number, ChangeView>();
  /** Each open change as sent: the GitHub view with its local run laid over it, and the version it last changed at. */
  const views = new Map<number, { view: ChangeView; v: number }>();
  /** The AI review text of each open change that has any, kept apart from the views (see PollResult.reviewText). */
  const texts = new Map<number, ReviewText>();
  /** Changes whose review text changed since their view was last versioned. */
  const textChanged = new Set<number>();
  /** The latest line of each running local agent, kept apart from the views (see PollResult.lines). */
  let lines = new Map<number, string>();
  const seenUpdated = new Map<number, string>();
  const seenRun = new Map<number, number>();
  const removals: { pr: number; v: number }[] = [];
  let closed: ClosedChange[] = [];
  let closedLeftOut = 0;
  let closedAt: number | null = null;
  let closedDue = true;
  let health: Health | null = null;
  let healthV = 0;
  let merged: MergedChange[] | null = null;
  let mergedV = 0;
  let updatedAt = 0;
  let paused = false;
  let error: string | null = null;
  let failures = 0;
  let lastPoll: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let looping = false;
  let inflight: Promise<Snapshot> | null = null;
  let gen = 0;
  let healthStale = true;

  const isRateLimit = (e: GithubReadError): boolean => isRateLimitError(client, e);

  const oneLine = (m: string): string => m.replace(/\s+/g, ' ').trim().slice(0, 300);
  const isNetwork = isNetworkError;

  const empty = (): Health => computeHealth([], [], now());

  /** zforge.yaml was not found on the default branch: zforge is not installed there. */
  class ConfigMissing extends Error {}

  function build(): Snapshot {
    return {
      repo,
      login: login ?? '',
      reviewers: cfg?.reviewers ?? [],
      open: [...views.values()].map((x) => x.view),
      health: health ?? empty(),
      updatedAt,
      paused,
      error,
    };
  }

  /**
   * Lays the local progress records over the changes read from GitHub (by change id), bumping the version of each
   * change whose overlaid view or latest line differs from what was last sent. Reads only local files.
   */
  function overlay(): void {
    // Progress files are stored under the name of the clone's origin, which may still be the one given at start.
    const names = repo.toLowerCase() === o.repo.toLowerCase() ? [repo] : [repo, o.repo];
    const byId = new Map<string, ProgressRecord>();
    for (const name of names) {
      let records: ProgressRecord[];
      try {
        records = deps.readProgress(name);
      } catch {
        records = [];
      }
      for (const r of records) {
        const had = byId.get(r.change);
        if (had === undefined || t(r.updatedAt) > t(had.updatedAt)) byId.set(r.change, r);
      }
    }
    const next = new Map<number, string>();
    for (const [pr, raw] of read) {
      const r = byId.get(raw.id);
      const view = withLocal(raw, r, now());
      // Only a record the overlay accepted gives a line.
      if (r?.state === 'running' && r.latestLine && view !== raw) next.set(pr, r.latestLine);
      const last = views.get(pr);
      if (last === undefined || JSON.stringify(last.view) !== JSON.stringify(view) || lines.get(pr) !== next.get(pr) || textChanged.has(pr)) {
        views.set(pr, { view, v: ++version });
      }
    }
    lines = next;
    textChanged.clear();
  }

  /**
   * Reads the repository, takes its name from the answer and returns its default branch. After a new name every open
   * change is read again, so that its links carry it.
   */
  async function readRepo(): Promise<string> {
    const { data } = await client.get<{ default_branch: string; full_name?: unknown }>(`/repos/${repo}`);
    const name = data.full_name;
    if (typeof name === 'string' && FULL_NAME.test(name) && name !== repo) {
      if (name.toLowerCase() !== repo.toLowerCase()) seenUpdated.clear();
      repo = name;
    }
    return data.default_branch;
  }

  /** Reads everything; returns a one-line note naming the changes that could not be read, or null. */
  async function load(): Promise<string | null> {
    if (login === null) login = ((await client.get<{ login?: string }>('/user')).data.login ?? '');
    const first = defaultBranch === null;
    defaultBranch ??= await readRepo();
    const head = (await client.get<{ commit?: { sha?: string } }>(`/repos/${repo}/branches/${encodeURIComponent(defaultBranch)}`)).data.commit?.sha ?? null;
    if (cfg === null || head !== headSha) {
      try {
        cfg = await deps.readConfig(client, repo, defaultBranch);
      } catch (e) {
        if (e instanceof GithubReadError && e.status === 404) throw new ConfigMissing(`zforge.yaml not found on ${defaultBranch} of ${repo}: is zforge installed?`);
        throw e;
      }
      headSha = head;
    }
    const pulls = await client.getAll<PullSummary>(`/repos/${repo}/pulls?state=open&per_page=100`);
    const ours = (): PullSummary[] => pulls.filter((p) => p.head.ref.startsWith('zforge/') && fromRepo(p, repo));
    let runs: Run[] = [];
    try {
      runs = (await client.get<{ workflow_runs?: Run[] }>(`/repos/${repo}/actions/workflows/zforge.yml/runs?per_page=20`)).data.workflow_runs ?? [];
    } catch (e) {
      if (!(e instanceof GithubReadError && e.status === 404)) throw e;
    }
    // Whenever the closed changes are due (by time, or a change seems to have left), the name is checked first: after a
    // rename the heads carry the new one, and no change has left.
    const leaving = (): boolean => {
      const listed = new Set(ours().map((p) => p.number));
      return [...read.keys()].some((n) => !listed.has(n));
    };
    if (!first && (closedDue || closedAt === null || now() - closedAt >= CLOSED_EVERY_MS || leaving())) await readRepo();
    const prs = ours();
    const open = new Set(prs.map((p) => p.number));
    // Every change read is also in `views` once overlaid; `read` is the fuller of the two after a pass that failed midway.
    for (const [n] of read) {
      if (open.has(n)) continue;
      views.delete(n);
      read.delete(n);
      texts.delete(n);
      lines.delete(n);
      seenUpdated.delete(n);
      seenRun.delete(n);
      removals.push({ pr: n, v: ++version });
      closedDue = true;
      healthStale = true;
    }
    const unreadable: string[] = [];
    for (const p of prs) {
      const run = Math.max(0, ...runs.filter((r) => r.head_branch === p.head.ref).map((r) => t(r.updated_at)));
      const known = views.has(p.number);
      if (known && seenUpdated.get(p.number) === p.updated_at && (seenRun.get(p.number) ?? 0) >= run) continue;
      let view: ChangeView;
      let text: ReviewText | null;
      try {
        ({ view, reviewText: text } = await deps.readChange(client, repo, p, cfg, { zforgeLogin: login }));
      } catch (e) {
        // GitHub as a whole is out of reach: pause and back off as for any other read.
        if (isNetwork(e) || (e instanceof GithubReadError && isRateLimit(e))) throw e;
        // One change that cannot be read keeps its last view (or stays out) and does not block the rest; it is retried next pass.
        unreadable.push(`#${p.number}: ${e instanceof GithubReadError ? `HTTP ${e.status}` : oneLine(e instanceof Error ? e.message : String(e))}`);
        continue;
      }
      read.set(p.number, view);
      if (JSON.stringify(texts.get(p.number) ?? null) !== JSON.stringify(text)) {
        if (text === null) texts.delete(p.number);
        else texts.set(p.number, text);
        textChanged.add(p.number);
      }
      seenUpdated.set(p.number, p.updated_at);
      seenRun.set(p.number, run);
      healthStale = true;
    }
    overlay();
    const at = now();
    if (closedDue || closedAt === null || at - closedAt >= CLOSED_EVERY_MS) {
      ({ changes: closed, leftOut: closedLeftOut } = await deps.readClosed(client, repo, new Date(at - CLOSED_DAYS * 86_400_000).toISOString(), { aiReview: cfg.aiReview?.enabled === true }));
      closedAt = at;
      closedDue = false;
      healthStale = true;
    }
    if (healthStale) {
      health = computeHealth(closed, [...read.values()], at, closedLeftOut, { aiReview: cfg.aiReview?.enabled === true });
      healthV = ++version;
      healthStale = false;
      // `closedAt` is set, so the closed changes were read.
      const next = mergedChanges(closed, at);
      if (merged === null || JSON.stringify(merged) !== JSON.stringify(next)) {
        merged = next;
        mergedV = ++version;
      }
    }
    updatedAt = at;
    return unreadable.length === 0 ? null : `Could not read ${unreadable.join('; ')}`;
  }

  async function run(): Promise<Snapshot> {
    try {
      error = await load();
      paused = false;
      failures = 0;
    } catch (e) {
      failures++;
      if (e instanceof ConfigMissing) {
        paused = false;
        error = e.message;
      } else if (e instanceof GithubReadError && [401, 403, 404].includes(e.status) && !isRateLimit(e)) {
        paused = false;
        error = `Cannot read ${repo}: check the token has read access (HTTP ${e.status})`;
      } else if (e instanceof ConfigError) {
        paused = false;
        error = `Cannot read zforge.yaml on ${defaultBranch ?? 'the default branch'} of ${repo}: ${oneLine(e.message)}`;
      } else if (e instanceof GithubReadError || isNetwork(e)) {
        paused = true;
        error = null;
      } else {
        paused = false;
        error = `Status app error: ${oneLine(e instanceof Error ? e.message : String(e))}`;
      }
    }
    return build();
  }

  function refresh(): Promise<Snapshot> {
    inflight ??= run().finally(() => {
      inflight = null;
    });
    return inflight;
  }

  const delay = (): number => (failures === 0 ? TICK_MS : BACKOFF_MS[Math.min(failures, BACKOFF_MS.length) - 1]);
  const isActive = (): boolean => lastPoll !== null && now() - lastPoll < ACTIVE_MS;

  function schedule(g: number): void {
    if (g !== gen) return;
    timer = setTimer(() => void tick(g), delay());
  }

  async function tick(g: number): Promise<void> {
    if (g !== gen) return;
    timer = null;
    if (!isActive()) {
      looping = false;
      return;
    }
    await refresh();
    schedule(g);
  }

  async function poll(cursor: number | null, o: { merged?: boolean; reviewText?: boolean } = {}): Promise<PollResult> {
    lastPoll = now();
    if (!looping) {
      looping = true;
      const g = gen;
      await refresh();
      schedule(g);
    } else if (inflight) {
      await inflight;
    }
    overlay();
    // A cursor newer than anything here comes from before a restart: answer in full.
    const all = cursor === null || cursor > version;
    const changed = [...views.values()].filter((x) => all || x.v > cursor).map((x) => x.view);
    const reviewText: Record<number, ReviewText> = {};
    // The first answer a card is opened with carries no text: it asks for that of the changes it already has.
    for (const v of o.reviewText === true ? [...views.values()].map((x) => x.view) : changed) {
      const text = texts.get(v.pr);
      if (text !== undefined) reviewText[v.pr] = text;
    }
    return {
      cursor: version,
      changed,
      removed: all ? [] : removals.filter((r) => r.v > cursor).map((r) => r.pr),
      ...(health !== null && (all || healthV > cursor) ? { health } : {}),
      ...(merged !== null && (all || o.merged === true || mergedV > cursor) ? { merged } : {}),
      updatedAt,
      paused,
      error,
      lines: Object.fromEntries(lines),
      reviewText,
    };
  }

  return {
    refresh,
    snapshot: (): Snapshot | null => (updatedAt === 0 ? null : build()),
    poll,
    stop(): void {
      gen++;
      looping = false;
      if (timer !== null) clearTimer(timer);
      timer = null;
    },
  };
}
