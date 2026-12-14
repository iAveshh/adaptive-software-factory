import { ConfigError } from '../config/load.js';
import type { FactoryConfig } from '../config/schema.js';
import { fromRepo, readChange, readConfig, type ChangeView, type PullSummary } from './change.js';
import { GithubReadError, type ReadClient } from './github.js';
import { computeHealth, readClosed, type ClosedChange, type Health } from './health.js';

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
  updatedAt: number;
  paused: boolean;
  error: string | null;
}

export interface StoreDeps {
  readChange: typeof readChange;
  readClosed: typeof readClosed;
  readConfig: typeof readConfig;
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

export function createStore(o: {
  client: ReadClient;
  repo: string;
  now?: () => number;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
  deps?: Partial<StoreDeps>;
}) {
  const { client, repo } = o;
  const now = o.now ?? Date.now;
  const setTimer = o.setTimer ?? setTimeout;
  const clearTimer = o.clearTimer ?? clearTimeout;
  const deps: StoreDeps = { readChange, readClosed, readConfig, ...o.deps };

  let login: string | null = null;
  let defaultBranch: string | null = null;
  let headSha: string | null = null;
  let cfg: FactoryConfig | null = null;
  let version = 0;
  const views = new Map<number, { view: ChangeView; v: number }>();
  const seenUpdated = new Map<number, string>();
  const seenRun = new Map<number, number>();
  const removals: { pr: number; v: number }[] = [];
  let closed: ClosedChange[] = [];
  let closedAt: number | null = null;
  let closedDue = true;
  let health: Health | null = null;
  let healthV = 0;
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

  const isRateLimit = (e: GithubReadError): boolean =>
    (e.status === 403 || e.status === 429) && (client.rateLimited() !== null || /rate limit/i.test(e.message));

  const oneLine = (m: string): string => m.replace(/\s+/g, ' ').trim().slice(0, 300);
  /** A failed fetch (Node's fetch rejects with TypeError('fetch failed') and the socket error as its cause) or an aborted one; not any other TypeError. */
  const isNetwork = (e: unknown): boolean => {
    const x = e as { name?: string; message?: string; cause?: unknown } | null;
    if (x?.name === 'AbortError') return true;
    return e instanceof TypeError && (x?.message === 'fetch failed' || x?.cause !== undefined);
  };

  const empty = (): Health => computeHealth([], [], now());

  /** factory.yaml was not found on the default branch: the factory is not installed there. */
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

  /** Reads everything; returns a one-line note naming the changes that could not be read, or null. */
  async function load(): Promise<string | null> {
    if (login === null) login = ((await client.get<{ login?: string }>('/user')).data.login ?? '');
    if (defaultBranch === null) defaultBranch = (await client.get<{ default_branch: string }>(`/repos/${repo}`)).data.default_branch;
    const head = (await client.get<{ commit?: { sha?: string } }>(`/repos/${repo}/branches/${encodeURIComponent(defaultBranch)}`)).data.commit?.sha ?? null;
    if (cfg === null || head !== headSha) {
      try {
        cfg = await deps.readConfig(client, repo, defaultBranch);
      } catch (e) {
        if (e instanceof GithubReadError && e.status === 404) throw new ConfigMissing(`factory.yaml not found on ${defaultBranch} of ${repo}: is the factory installed?`);
        throw e;
      }
      headSha = head;
    }
    const prs = (await client.getAll<PullSummary>(`/repos/${repo}/pulls?state=open&per_page=100`)).filter((p) => p.head.ref.startsWith('factory/') && fromRepo(p, repo));
    let runs: Run[] = [];
    try {
      runs = (await client.get<{ workflow_runs?: Run[] }>(`/repos/${repo}/actions/workflows/factory.yml/runs?per_page=20`)).data.workflow_runs ?? [];
    } catch (e) {
      if (!(e instanceof GithubReadError && e.status === 404)) throw e;
    }
    const open = new Set(prs.map((p) => p.number));
    for (const [n] of views) {
      if (open.has(n)) continue;
      views.delete(n);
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
      try {
        view = await deps.readChange(client, repo, p, cfg);
      } catch (e) {
        // GitHub as a whole is out of reach: pause and back off as for any other read.
        if (isNetwork(e) || (e instanceof GithubReadError && isRateLimit(e))) throw e;
        // One change that cannot be read keeps its last view (or stays out) and does not block the rest; it is retried next pass.
        unreadable.push(`#${p.number}: ${e instanceof GithubReadError ? `HTTP ${e.status}` : oneLine(e instanceof Error ? e.message : String(e))}`);
        continue;
      }
      views.set(p.number, { view, v: ++version });
      seenUpdated.set(p.number, p.updated_at);
      seenRun.set(p.number, run);
      healthStale = true;
    }
    const at = now();
    if (closedDue || closedAt === null || at - closedAt >= CLOSED_EVERY_MS) {
      closed = await deps.readClosed(client, repo, new Date(at - CLOSED_DAYS * 86_400_000).toISOString());
      closedAt = at;
      closedDue = false;
      healthStale = true;
    }
    if (healthStale) {
      health = computeHealth(closed, [...views.values()].map((x) => x.view), at);
      healthV = ++version;
      healthStale = false;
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
        error = `Cannot read factory.yaml on ${defaultBranch ?? 'the default branch'} of ${repo}: ${oneLine(e.message)}`;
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

  async function poll(cursor: number | null): Promise<PollResult> {
    lastPoll = now();
    if (!looping) {
      looping = true;
      const g = gen;
      await refresh();
      schedule(g);
    } else if (inflight) {
      await inflight;
    }
    // A cursor newer than anything here comes from before a restart: answer in full.
    const all = cursor === null || cursor > version;
    return {
      cursor: version,
      changed: [...views.values()].filter((x) => all || x.v > cursor).map((x) => x.view),
      removed: all ? [] : removals.filter((r) => r.v > cursor).map((r) => r.pr),
      ...(health !== null && (all || healthV > cursor) ? { health } : {}),
      updatedAt,
      paused,
      error,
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
