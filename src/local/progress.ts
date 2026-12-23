/**
 * The progress file of a local run: `zforge run` writes one JSON record per change under the state folder and the
 * status server reads them, so the live board can show what a run is doing right now. Records are written atomically
 * and a reader skips anything stale, dead or malformed rather than failing.
 */
import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';

const ProgressRecordSchema = z.object({
  v: z.literal(1),
  change: z.string(),
  pr: z.number().int().optional(),
  stage: z.string(),
  startedAt: z.string(),
  updatedAt: z.string(),
  pid: z.number().int(),
  state: z.enum(['running', 'done', 'failed']),
  latestLine: z.string().nullable(),
});

export type ProgressRecord = z.infer<typeof ProgressRecordSchema>;

const MAX_LINE = 160;
const WRITE_INTERVAL_MS = 1000;
const KEEPALIVE_MS = 30_000;
const RUNNING_STALE_MS = 120_000;
const ENDED_KEEP_MS = 24 * 3600_000;

/**
 * `<state>/zforge/<kind>/<owner>__<repo>`, lower-cased (GitHub slugs are case-insensitive, so `Acme/WebApp` and
 * `acme/webapp` share one folder); the slug must be exactly `owner/name` with no `..` or other separator.
 */
export function stateDir(kind: 'runs' | 'spend', repo: string, env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const parts = repo.split('/');
  if (parts.length !== 2 || parts.some((p) => p === '' || p.includes('..') || p.includes('\\') || p.includes('\0'))) {
    throw new Error(`invalid repository slug: ${JSON.stringify(repo)}`);
  }
  const state = env.XDG_STATE_HOME || join(home, '.local', 'state');
  return join(state, 'zforge', kind, parts.join('__').toLowerCase());
}

/** The folder of the progress files (stateDir). */
export const progressDir = (repo: string, env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string => stateDir('runs', repo, env, home);

// CSI: ESC [ params intermediates final-letter; OSC: ESC ] ... terminated by BEL or ESC \.
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g;

/** One printable line of a harness's output: escapes and control characters removed, first non-empty line only, trimmed, capped. */
export function cleanLine(text: string): string | null {
  for (const raw of text.replace(ANSI, '').split('\n')) {
    const cleaned = raw.replace(CONTROL, '').trim().slice(0, MAX_LINE);
    if (cleaned !== '') return cleaned;
  }
  return null;
}

export interface ProgressWriterOptions {
  repo: string;
  change: string;
  stage: string;
  pr?: number;
  pid?: number;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
  home?: string;
  /** Timer functions, injectable for tests. */
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: any) => void;
}

/** Never throws: a failure to write this cosmetic file must not abort a run. */
export function createProgressWriter(o: ProgressWriterOptions): { line(text: string): void; end(state: 'done' | 'failed'): void } {
  const now = o.now ?? Date.now;
  const pid = o.pid ?? process.pid;
  const dir = progressDir(o.repo, o.env, o.home);
  const file = join(dir, `${o.change.replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
  const startedAt = new Date(now()).toISOString();
  let latestLine: string | null = null;
  let lastWrite = Number.NEGATIVE_INFINITY;

  const write = (state: ProgressRecord['state']): void => {
    const t = now();
    const record: ProgressRecord = {
      v: 1, change: o.change, ...(o.pr === undefined ? {} : { pr: o.pr }), stage: o.stage,
      startedAt, updatedAt: new Date(t).toISOString(), pid, state, latestLine,
    };
    const tmp = `${file}.${pid}.tmp`;
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(tmp, JSON.stringify(record));
      renameSync(tmp, file);
    } catch {
      try {
        unlinkSync(tmp);
      } catch {
        // nothing to clean up
      }
    }
  };

  write('running');
  // A silent agent (a long tool call) must not look stale: refresh updatedAt while the run is alive.
  const handle = (o.setInterval ?? setInterval)(() => {
    write('running');
    lastWrite = now();
  }, KEEPALIVE_MS);
  (handle as { unref?: () => void } | undefined)?.unref?.();
  return {
    line(text) {
      const cleaned = cleanLine(text);
      if (cleaned === null) return;
      latestLine = cleaned;
      const t = now();
      if (t - lastWrite < WRITE_INTERVAL_MS) return;
      write('running');
      lastWrite = t;
    },
    end(state) {
      (o.clearInterval ?? clearInterval)(handle as never);
      write(state);
    },
  };
}

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

interface ReadOptions {
  now?: () => number;
  alive?: (pid: number) => boolean;
  env?: NodeJS.ProcessEnv;
  home?: string;
}

/** Every well-formed record of a repository with its file path; malformed files are skipped. */
function records(dir: string): { path: string; record: ProgressRecord }[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out: { path: string; record: ProgressRecord }[] = [];
  for (const name of names.filter((n) => n.endsWith('.json')).sort()) {
    const path = join(dir, name);
    try {
      const parsed = ProgressRecordSchema.safeParse(JSON.parse(readFileSync(path, 'utf8')));
      if (parsed.success) out.push({ path, record: parsed.data });
    } catch {
      // unreadable or not JSON
    }
  }
  return out;
}

/**
 * Deletes a repository's files that are no longer of use: records that ended over 24 h ago, and running records
 * whose process is dead and that have not been updated for 2 minutes. Never throws.
 */
export function pruneProgress(repo: string, o: ReadOptions = {}): void {
  const now = (o.now ?? Date.now)();
  const alive = o.alive ?? isAlive;
  for (const { path, record } of records(progressDir(repo, o.env, o.home))) {
    const age = now - Date.parse(record.updatedAt);
    if (Number.isNaN(age)) continue;
    const ended = record.state !== 'running' && age > ENDED_KEEP_MS;
    const abandoned = record.state === 'running' && age > RUNNING_STALE_MS && !alive(record.pid);
    if (!ended && !abandoned) continue;
    try {
      unlinkSync(path);
    } catch {
      // already gone
    }
  }
}

/**
 * The live records of a repository, after pruning (pruneProgress): stale running ones, dead processes and malformed
 * files are skipped. The latest line is cleaned again (cleanLine), as the file may have been written by anything.
 */
export function readProgress(repo: string, o: ReadOptions = {}): ProgressRecord[] {
  const now = (o.now ?? Date.now)();
  const alive = o.alive ?? isAlive;
  pruneProgress(repo, { ...o, now: () => now, alive });
  const out: ProgressRecord[] = [];
  for (const { record } of records(progressDir(repo, o.env, o.home))) {
    const age = now - Date.parse(record.updatedAt);
    if (Number.isNaN(age)) continue;
    if (record.state === 'running' && (age > RUNNING_STALE_MS || !alive(record.pid))) continue;
    if (record.state !== 'running' && age > ENDED_KEEP_MS) continue;
    out.push({ ...record, latestLine: record.latestLine === null ? null : cleanLine(record.latestLine) });
  }
  return out;
}
