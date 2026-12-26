import { execFileSync } from 'node:child_process';
import { isTestPath } from '../evidence/test-integrity.js';
import { clean, oneLine } from './findings.js';
import { findTest, tooShort } from './test-name.js';
import type { CriterionEntry, CriterionVerdict } from './criteria.js';

/**
 * Trusted check of the proof a reviewer gives for a `met` criterion. It reads only what zforge knows itself: the log of
 * the requests the review commands sent, the files of the reviewed commit and the result of zforge's own test run.
 */

/** Most of a reviewer's text quoted back in a reason. */
const QUOTE_CAP = 120;
const FILE_MAX = 5 * 1024 * 1024;

export interface ProofFacts {
  /** The trusted e2e log (one JSON object per line); '' when there is none. */
  log: string;
  /** The text of `path` in the reviewed commit, or null when it is not there. */
  read: (path: string) => string | null;
  /** True when zforge's own test run of this code passed. */
  testsPassed: boolean;
}

/** `path` as it is in the commit `head` of the repository at `root`; null when it is no file there. */
export function commitFile(root: string, head: string, path: string): string | null {
  try {
    // git refuses a path that leaves the repository.
    return execFileSync('git', ['-C', root, '-c', 'core.fsmonitor=false', 'cat-file', 'blob', `${head}:${path}`],
      { encoding: 'utf8', maxBuffer: FILE_MAX, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
}

/** The entries of the log that are JSON objects. */
export function logObjects(text: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const line of text.split('\n')) {
    try {
      const e = JSON.parse(line) as unknown;
      if (e !== null && typeof e === 'object' && !Array.isArray(e)) out.push(e as Record<string, unknown>);
    } catch {
      /* not an entry */
    }
  }
  return out;
}

const quote = (s: string): string => oneLine(clean(oneLine(s), QUOTE_CAP, []));

const LIVE_REQUEST = /^(GET|POST|PUT|PATCH|DELETE|HEAD)\s+(\/\S*)/i;

/** The statuses the log holds for the request a `met` names, each once, in the order first seen. */
function statuses(request: string, log: Record<string, unknown>[]): { found: boolean; answered: number[] } {
  const m = LIVE_REQUEST.exec(request.trim())!;
  const method = m[1]!.toUpperCase();
  const path = m[2]!.slice(0, 200);
  const mine = log.filter((e) => (e['kind'] === 'http' || e['kind'] === 'burst-request') && e['method'] === method && typeof e['path'] === 'string'
    && (e['path'] === path || (!path.includes('?') && e['path'].split('?')[0] === path)));
  return { found: mine.length > 0, answered: [...new Set(mine.map((e) => e['status']).filter((s): s is number => typeof s === 'number'))] };
}

/** An answer that shows the change did not do its work, unless the criterion is about that refusal, fault or missing page. */
const failure = (s: number): boolean => s >= 500 || s === 401 || s === 403 || s === 404;

function liveProblem(request: string | undefined, evidence: string, log: Record<string, unknown>[]): string | null {
  const r = (request ?? '').trim();
  const shot = /^screenshot\s+(\d{1,2})\b/i.exec(r);
  if (shot !== null) {
    return log.some((e) => e['kind'] === 'screenshot' && e['n'] === Number(shot[1])) ? null : `screenshot ${Number(shot[1])} was never taken in this review`;
  }
  if (/^command\b/i.test(r)) return log.some((e) => e['kind'] === 'command') ? null : 'the e2e command did not run in this review';
  const m = LIVE_REQUEST.exec(r);
  if (m === null) return 'met by live names no request (a method and path, or screenshot n)';
  const what = `${m[1]!.toUpperCase()} ${quote(m[2]!.slice(0, 200))}`;
  const { found, answered } = statuses(r, log);
  if (!found) return `${what} was never sent to the app in this review`;
  if (answered.length === 0 || !answered.every(failure) || answered.some((s) => new RegExp(`\\b${s}\\b`).test(evidence))) return null;
  return `${what} answered only ${answered.join(', ')} in this review, and the evidence does not name that status`;
}

function testProblem(test: CriterionEntry['test'], f: ProofFacts): string | null {
  if (test === undefined) return 'met by test names no test (test.file and test.name)';
  const vague = tooShort(test.name);
  if (vague !== null) return vague;
  const file = quote(test.file);
  if (!isTestPath(test.file)) return `${file} is not a test file`;
  const text = f.read(test.file);
  if (text === null) return `${file} is not in the reviewed commit`;
  const found = findTest(test.file, text, test.name);
  const named = `the test "${quote(test.name)}"`;
  if (found === 'absent') return `${named} is not in ${file}`;
  if (found === 'skipped') return `${named} in ${file} is skipped or todo`;
  return f.testsPassed ? null : "zforge's own test run did not pass for this code";
}

function codeProblem(e: CriterionEntry, f: ProofFacts): string | null {
  if (e.file === undefined || e.line === undefined) return 'met by code names no file and line';
  if (e.why === undefined) return 'met by code needs why nothing can run it (why)';
  const file = quote(e.file);
  const text = f.read(e.file);
  if (text === null) return `${file} is not in the reviewed commit`;
  const lines = text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
  return e.line <= lines ? null : `${file} has no line ${e.line}`;
}

/** Why the proof of a `met` entry does not hold, in zforge's words; null when it holds. */
export function proofChecker(f: ProofFacts): (e: CriterionEntry) => string | null {
  const log = logObjects(f.log);
  return (e) => {
    if (e.by === 'live') return liveProblem(e.request, e.evidence, log);
    if (e.by === 'test') return testProblem(e.test, f);
    if (e.by === 'code') return codeProblem(e, f);
    return 'met has no proof kind zforge knows (by: live, test or code)';
  };
}

/** What the posted table says next to a `met` that held: the logged statuses, or the reviewer's why for reading only. */
export function proofShown(logText: string): (e: CriterionEntry) => Pick<CriterionVerdict, 'answered' | 'why'> {
  const log = logObjects(logText);
  return (e) => {
    if (e.by === 'code') return e.why === undefined ? {} : { why: e.why };
    if (e.by !== 'live' || !LIVE_REQUEST.test((e.request ?? '').trim())) return {};
    const { answered } = statuses(e.request!, log);
    return answered.length === 0 ? {} : { answered: answered.slice(0, 10) };
  };
}
