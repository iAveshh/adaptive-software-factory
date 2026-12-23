/**
 * What local agent runs used that is not on the branch yet. Each run is written here as soon as it ends
 * (`<state>/zforge/spend/<owner>__<repo>/<change>.jsonl`, one RunCost a line), so that a run that failed, was
 * interrupted, refused or not pushed is not lost. The next pushed run of the change puts the lines into cost.json;
 * they leave the file only after that push. A file that cannot be read or written is a warning, never a stop.
 */
import { appendFileSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseCost, type RunCost } from '../evidence/cost.js';
import { stateDir } from './progress.js';

/** A longer file is not read. */
const MAX_FILE = 1024 * 1024;

export interface PendingSpend {
  add(run: RunCost): void;
  /** Every run that is not pushed yet: earlier ones and this command's. */
  take(): RunCost[];
  /** After the push: the runs that take() gave are on the branch and leave the file. */
  settle(): void;
}

/** A line as a run, only its known keys; null for anything else (a half-written line). */
function parseLine(line: string): RunCost | null {
  try {
    const r = parseCost(`{"costUsd":0,"runs":[${line}]}`).runs![0]!;
    if (!/^[a-z][a-z-]{0,39}$/.test(r.stage)) return null;
    const { stage, model, costUsd, tokens, billing, failed } = r;
    return {
      stage, model, costUsd,
      ...(tokens === undefined ? {} : { tokens: { input: tokens.input, cacheWrite: tokens.cacheWrite, cacheRead: tokens.cacheRead, output: tokens.output } }),
      ...(billing === undefined ? {} : { billing }), ...(failed === undefined ? {} : { failed }),
    };
  } catch {
    return null;
  }
}

export function pendingSpend(o: { repo: string; change: string; env: NodeJS.ProcessEnv; warn: (line: string) => void }): PendingSpend {
  /** Runs that could not be written: still counted when this command pushes. */
  const unwritten: RunCost[] = [];
  let taken: string[] = [];
  const file = (): string => join(stateDir('spend', o.repo, o.env), `${o.change.replace(/[^A-Za-z0-9._-]/g, '_')}.jsonl`);
  /** The file's text; '' when there is none. Throws when it cannot be read. */
  const read = (): string => {
    let st;
    try {
      st = lstatSync(file());
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return '';
      throw e;
    }
    if (!st.isFile() || st.size > MAX_FILE) throw new Error(`${file()} is not a plain file of at most 1 MiB`);
    return readFileSync(file(), 'utf8');
  };
  const failed = (what: string, e: unknown): void => o.warn(`warning: the spend of this change's unpushed runs could not be ${what}: ${(e as Error).message.split('\n')[0]}`);
  return {
    add(run) {
      try {
        mkdirSync(join(file(), '..'), { recursive: true });
        const text = read();
        appendFileSync(file(), `${text === '' || text.endsWith('\n') ? '' : '\n'}${JSON.stringify(run)}\n`);
      } catch (e) {
        unwritten.push(run);
        failed('written', e);
      }
    },
    take() {
      const runs: RunCost[] = [];
      taken = [];
      try {
        for (const line of read().split('\n')) {
          const run = line === '' ? null : parseLine(line);
          if (run === null) continue;
          runs.push(run);
          taken.push(line);
        }
      } catch (e) {
        failed('read', e);
      }
      return [...runs, ...unwritten];
    },
    settle() {
      if (taken.length === 0) return;
      try {
        // Only what was taken goes: a line that another command added since stays.
        const rest = read().split('\n').filter((l) => l !== '');
        for (const line of taken) {
          const at = rest.indexOf(line);
          if (at !== -1) rest.splice(at, 1);
        }
        if (rest.length === 0) rmSync(file(), { force: true });
        else {
          const tmp = `${file()}.${process.pid}.tmp`;
          writeFileSync(tmp, `${rest.join('\n')}\n`);
          renameSync(tmp, file());
        }
        taken = [];
      } catch (e) {
        failed('cleared (they may be counted twice)', e);
      }
    },
  };
}
