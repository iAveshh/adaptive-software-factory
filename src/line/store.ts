/**
 * Where the merge line is kept: `refs/zforge/line` of the repository, a commit whose one file is `line.json`. `git` runs
 * in a fresh bare repository whose `origin` is that repository. Only the trusted job `line` saves, with a lease.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunGit } from '../git/branch-update.js';
import { parseLine, type LineState } from './state.js';
import { patient } from './step.js';

export const LINE_REF = 'refs/zforge/line';

export interface LineStore {
  /** `at`: the commit the ref points to (null: no line yet). Rejects when the repository cannot be read. */
  load(): Promise<{ state: LineState; at: string | null }>;
  /** False when the ref is no longer at `at`. */
  save(s: LineState, at: string | null): Promise<boolean>;
}

const run = async (git: RunGit, args: string[]): Promise<string> => {
  const r = await git(args);
  if (r.code !== 0) throw new Error(`git ${args[0] ?? ''} failed for ${LINE_REF} (exit ${r.code})`);
  return r.stdout.trim();
};

const PUSHES = 4;
const PUSH_PAUSE_MS = 2000;
const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export function gitLineStore(plain: RunGit, warn: (m: string) => void, sleep = pause): LineStore {
  const git = patient(plain, sleep);
  const remote = async (): Promise<string | null> => (await run(git, ['ls-remote', 'origin', LINE_REF])).split('\t')[0] || null;
  return {
    async load() {
      const at = await remote();
      if (at === null) return { state: parseLine(null).state, at };
      await run(git, ['fetch', '-q', '--no-tags', 'origin', at]);
      const file = await git(['cat-file', 'blob', `${at}:line.json`]);
      const { state, bad } = parseLine(file.code === 0 ? file.stdout : '');
      if (bad) warn(`${LINE_REF} holds no line.json that can be read: the line counts as empty`);
      return { state, at };
    },
    async save(s, at) {
      const dir = mkdtempSync(join(tmpdir(), 'zforge-line-'));
      let blob: string;
      try {
        writeFileSync(join(dir, 'line.json'), `${JSON.stringify(s)}\n`);
        blob = await run(git, ['hash-object', '-w', '--no-filters', join(dir, 'line.json')]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      await run(git, ['read-tree', '--empty']);
      await run(git, ['update-index', '--add', '--cacheinfo', `100644,${blob},line.json`]);
      const commit = await run(git, ['commit-tree', await run(git, ['write-tree']), '-m', 'zforge: the merge line']);
      // An empty lease value: the ref must not exist yet.
      for (let i = 0; ; i++) {
        const pushed = await git(['push', '-q', `--force-with-lease=${LINE_REF}:${at ?? ''}`, 'origin', `${commit}:${LINE_REF}`]);
        if (pushed.code === 0) return true;
        // A push that landed and was reported as failed: the ref is ours.
        const now = await remote();
        if (now === commit) return true;
        if (now !== at) return false;
        // Still where it was: the same lease makes another try safe.
        if (i === PUSHES) throw new Error(`${LINE_REF} could not be pushed (exit ${pushed.code})`);
        await sleep(PUSH_PAUSE_MS);
      }
    },
  };
}
