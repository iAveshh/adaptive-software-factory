import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CiReader, readCi } from '../checks/read.js';
import { ciResultsText, type Annotation } from '../checks/results.js';
import type { CiReport } from '../checks/state.js';
import { secretValuesFrom } from '../evidence/secrets.js';
import type { ChecksClient } from '../github/client.js';
import { config, parse, required, UsageError } from './context.js';
import { ghClient } from './stage.js';

export { readCi };

/** The poll interval: 45 seconds keeps a ten-minute wait at about thirteen reads of the still-open commits. */
export const CI_POLL_SECONDS = 45;

export interface CiDeps {
  gh?: ChecksClient;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** 1 to 50 comma-separated 40-hex commit ids, newest first. */
export function parseCommits(text: string, flag = 'commits'): string[] {
  const list = text.split(',').map((x) => x.trim()).filter(Boolean);
  if (list.length === 0 || list.length > 50 || list.some((x) => !/^[0-9a-f]{40}$/.test(x))) {
    throw new UsageError(`--${flag} must be 1 to 50 comma-separated 40-hex commit SHAs`);
  }
  return list;
}

function seconds(v: Record<string, unknown>, name: string, def?: number): number {
  const x = v[name];
  if (x === undefined && def !== undefined) return def;
  if (typeof x !== 'string' || !/^[0-9]{1,6}$/.test(x)) throw new UsageError(`--${name} must be a whole number of seconds`);
  return Number(x);
}

export async function ciWaitCmd(argv: string[], deps: CiDeps = {}): Promise<number> {
  const v = parse(argv, { repo: { type: 'string' }, commits: { type: 'string' }, 'max-seconds': { type: 'string' }, 'grace-seconds': { type: 'string' }, 'interval-seconds': { type: 'string' } });
  const commits = parseCommits(required(v, 'commits'));
  const max = seconds(v, 'max-seconds');
  const grace = seconds(v, 'grace-seconds');
  const interval = seconds(v, 'interval-seconds', CI_POLL_SECONDS);
  if (interval < 1) throw new UsageError('--interval-seconds must be at least 1');
  const cfg = config(v);
  const gh = deps.gh ?? ghClient(v);
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const reader = new CiReader(gh, cfg, commits);
  const start = now();
  let report = await reader.read();
  for (;;) {
    const elapsed = (now() - start) / 1000;
    const keep = report.state === 'pending' || (report.state === 'missing' && elapsed < grace);
    if (!keep || elapsed >= max) break;
    await sleep(interval * 1000);
    report = await reader.read();
  }
  process.stdout.write(`${report.state}\n`);
  return 0;
}

export async function ciResultsCmd(argv: string[], deps: CiDeps = {}): Promise<number> {
  const v = parse(argv, { repo: { type: 'string' }, commits: { type: 'string' }, out: { type: 'string' } });
  const commits = parseCommits(required(v, 'commits'));
  const out = required(v, 'out');
  const cfg = config(v);
  const gh = deps.gh ?? ghClient(v);
  const report: CiReport = await readCi(gh, cfg, commits);
  const annotations = new Map<string, readonly Annotation[]>();
  for (const c of report.checks.filter((x) => x.result === 'fail' && x.checkRunId !== undefined).slice(0, 10)) {
    try {
      annotations.set(c.name, await gh.annotations(c.checkRunId!));
    } catch {
      // The names and conclusions are still listed; the annotations are a help, not a gate.
    }
  }
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'ci-results.md'), ciResultsText(report, annotations, secretValuesFrom()), { mode: 0o600 });
  process.stdout.write(`${report.state}\n`);
  return 0;
}
