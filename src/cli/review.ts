import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { HTTP_METHODS, httpRequest, parseHeader, ReviewHttpRefused, reviewOrigin, reviewUrl, runScreenshot, screenshotPath, type FetchLike, type HttpMethod, type SpawnLike } from '../review/http.js';
import { writeEvidence } from '../evidence/folder.js';
import { secretValuesFrom } from '../evidence/secrets.js';
import { z } from 'zod';
import { clean, fingerprint, hunksFromDiff, validateFindings, type Finding } from '../review/findings.js';
import {
  answeredIds, DECISIONS_RECORD, nextRecord, readDecisions, readReplies, readReviewRecord, REPLIES_RECORD, REVIEW_RECORD,
  roundFindings, type Decisions, type Replies, type ReviewRecord,
} from '../review/records.js';
import { Blocked, COMMON_OPTS, config, folderFor, parse, parsePr, required, requireInitialised, UsageError } from './context.js';
import { ghClient } from './stage.js';
import type { ReviewClient } from '../github/client.js';
import { postReview } from '../review/post.js';
import { readFromFile } from './input.js';
import type { EvidenceFolder } from '../evidence/folder.js';

/** Cap on a builder reply or a decision answer, as for a finding body. */
const TEXT_CAP = 2000;
const FINDING_ID = /^[A-Za-z0-9_.-]{1,64}$/;
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

/** An already-checked decision answer, as `review decisions` takes it. */
const answerInput = z.object({ login: z.string(), at: z.string(), text: z.string() });

/** Reads an input file; as for `cost record`, the workflow's RUNNER_TEMP (not the system temp directory) is allowed. */
function readInput(path: string, folder: EvidenceFolder): string {
  const runnerTemp = process.env['RUNNER_TEMP'];
  return readFromFile(path, resolve(folder.root, '..'), runnerTemp ? [runnerTemp] : []);
}

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Blocked(`${what} is not valid JSON`, [`${what} is not valid JSON`]);
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** The latest review record; a record that exists but cannot be read stops the command (its history would be lost). */
function latestRecord(folder: EvidenceFolder): ReviewRecord | null {
  const rec = readReviewRecord(folder.root);
  if (rec === null && existsSync(join(folder.root, REVIEW_RECORD))) throw corrupt(REVIEW_RECORD);
  return rec;
}

function corrupt(name: string): Blocked {
  return new Blocked(`${name} is corrupt`, [`${name} is corrupt`]);
}

function replies(folder: EvidenceFolder): Replies {
  const r = readReplies(folder.root);
  if (r === null) throw corrupt(REPLIES_RECORD);
  return r;
}

function decisions(folder: EvidenceFolder): Decisions {
  const d = readDecisions(folder.root);
  if (d === null) throw corrupt(DECISIONS_RECORD);
  return d;
}

/** The latest round's findings of one severity, by id. */
function byId(rec: ReviewRecord, severity: Finding['severity']): Map<string, Finding> {
  return new Map([...rec.findings, ...rec.bodyOnly].filter((f) => f.severity === severity).map((f) => [f.id, f]));
}

/**
 * `factory review record`: validates the reviewer's findings against the change (changed files, diff hunks), and writes
 * the next round of ai-review.json bound to the given CODE SIG, with green computed here.
 */
export async function reviewRecord(argv: string[]): Promise<number> {
  const v = parse(argv, {
    ...COMMON_OPTS, findings: { type: 'string' }, e2e: { type: 'string' }, diff: { type: 'string' },
    'changed-files': { type: 'string' }, code: { type: 'string' },
  });
  const folder = folderFor(v);
  const codeSig = required(v, 'code');
  if (!/^[0-9a-f]{64}$/.test(codeSig)) throw new UsageError('--code must be a CODE SIG (64 lowercase hex characters)');
  const findingsPath = required(v, 'findings');
  const e2ePath = required(v, 'e2e');
  const diffPath = required(v, 'diff');
  const changedPath = required(v, 'changed-files');
  requireInitialised(folder);
  const depth = config(v).aiReview.depth;

  const raw = parseJson(readInput(findingsPath, folder), 'the findings file');
  // An unreadable shape must never pass as "no findings" (that would be green).
  if (!Array.isArray(raw) && !(isObject(raw) && Array.isArray(raw['findings']))) {
    throw new Blocked('the findings file holds no findings list', ['the findings file holds no findings list']);
  }
  const e2eRaw = parseJson(readInput(e2ePath, folder), 'the e2e file');
  const count = (k: string): number | undefined => {
    const n = isObject(e2eRaw) ? e2eRaw[k] : undefined;
    return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : undefined;
  };
  const passed = count('passed');
  const failed = count('failed');
  if (passed === undefined || failed === undefined) {
    throw new Blocked('the e2e file must be { "passed": <n>, "failed": <n> }', ['the e2e file must be { "passed": <n>, "failed": <n> }']);
  }
  const hunks = hunksFromDiff(readInput(diffPath, folder));
  const changedFiles = readInput(changedPath, folder).split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l !== '');

  const prev = latestRecord(folder);
  const secrets = secretValuesFrom();
  const validated = validateFindings(raw, {
    changedFiles, hunks, secrets,
    previous: prev === null ? [] : [...prev.findings, ...prev.bodyOnly],
    replies: new Set(Object.keys(replies(folder))),
  });
  const current = { changedFiles, hunks };
  const round = roundFindings(prev, validated, current);
  const rec = nextRecord(prev, {
    codeSig, at: new Date().toISOString(), depth, validated, current, e2e: { passed, failed },
    answered: answeredIds(decisions(folder), [...round.findings, ...round.bodyOnly]),
  });
  writeEvidence(folder, REVIEW_RECORD, JSON.stringify(rec, null, 2), secrets);
  const c = rec.history[rec.history.length - 1]!.counts;
  process.stdout.write(`round ${rec.round}: ${rec.green ? 'green' : 'not green'} (open: ${c.high} high, ${c.medium} medium, ${c.low} low, ${c.decision} decision; ${validated.dropped} dropped)\n`);
  return 0;
}

/**
 * `factory review replies`: records the builder's replies (finding id -> text) in ai-review-replies.json. Only replies
 * to low findings of the latest round are kept; earlier replies stay unless replaced.
 */
export async function reviewReplies(argv: string[]): Promise<number> {
  const v = parse(argv, { ...COMMON_OPTS, from: { type: 'string' } });
  const folder = folderFor(v);
  const from = required(v, 'from');
  requireInitialised(folder);
  const rec = latestRecord(folder);
  if (rec === null) throw new Blocked(`no ${REVIEW_RECORD}: nothing to reply to`, [`no ${REVIEW_RECORD}: nothing to reply to`]);
  const input = parseJson(readInput(from, folder), 'the replies file');
  if (!isObject(input)) throw new Blocked('the replies file must map finding ids to reply text', ['the replies file must map finding ids to reply text']);
  const lows = byId(rec, 'low');
  const secrets = secretValuesFrom();
  const at = new Date().toISOString();
  const out: Replies = replies(folder);
  let kept = 0;
  let ignored = 0;
  for (const [id, value] of Object.entries(input)) {
    const text = typeof value === 'string' ? value : isObject(value) && typeof value['text'] === 'string' ? value['text'] : undefined;
    if (!FINDING_ID.test(id) || !lows.has(id) || text === undefined || text.trim() === '') {
      ignored++;
      continue;
    }
    out[id] = { text: clean(text, TEXT_CAP, secrets), at };
    kept++;
  }
  writeEvidence(folder, REPLIES_RECORD, JSON.stringify(out, null, 2), secrets);
  process.stdout.write(`replies: ${kept} recorded, ${ignored} ignored\n`);
  return 0;
}

/**
 * Records already-checked decision answers (finding id -> { login, at, text }) in ai-review-decisions.json: only ids of
 * decisions in `rec` are kept, each bound to its decision's fingerprint; earlier answers stay unless replaced.
 */
function recordDecisions(folder: EvidenceFolder, rec: ReviewRecord, input: Record<string, unknown>): { kept: number; ignored: number } {
  const open = byId(rec, 'decision');
  const secrets = secretValuesFrom();
  const out: Decisions = decisions(folder);
  let kept = 0;
  let ignored = 0;
  for (const [id, value] of Object.entries(input)) {
    const p = answerInput.safeParse(value);
    const d = open.get(id);
    if (!FINDING_ID.test(id) || d === undefined || !p.success || !LOGIN.test(p.data.login) || Number.isNaN(Date.parse(p.data.at))) {
      ignored++;
      continue;
    }
    out[id] = { login: p.data.login, at: new Date(p.data.at).toISOString(), text: clean(p.data.text, TEXT_CAP, secrets), fingerprint: fingerprint(d) };
    kept++;
  }
  writeEvidence(folder, DECISIONS_RECORD, JSON.stringify(out, null, 2), secrets);
  return { kept, ignored };
}

/**
 * `factory review decisions`: records decision answers (finding id -> { login, at, text }) in ai-review-decisions.json.
 * The input is already checked (write permission, not a bot); only ids of decisions in the latest round are kept, each
 * bound to its decision's fingerprint, and earlier answers stay unless replaced.
 */
export async function reviewDecisions(argv: string[]): Promise<number> {
  const v = parse(argv, { ...COMMON_OPTS, from: { type: 'string' } });
  const folder = folderFor(v);
  const from = required(v, 'from');
  requireInitialised(folder);
  const rec = latestRecord(folder);
  if (rec === null) throw new Blocked(`no ${REVIEW_RECORD}: no decisions to answer`, [`no ${REVIEW_RECORD}: no decisions to answer`]);
  const input = parseJson(readInput(from, folder), 'the decisions file');
  if (!isObject(input)) throw new Blocked('the decisions file must map finding ids to answers', ['the decisions file must map finding ids to answers']);
  const { kept, ignored } = recordDecisions(folder, rec, input);
  process.stdout.write(`decisions: ${kept} recorded, ${ignored} ignored\n`);
  return 0;
}

/**
 * `factory review post`: posts the latest round on the pull request (once per round; on the commit `--head` when
 * given, else the pull request's head), resolves the threads of findings now fixed or accepted, posts each builder
 * reply under its thread, the approved comment once when green for `--code` (the tip's CODE SIG; it must equal the
 * record's), then reads the decision answers (approvers only) and records them in ai-review-decisions.json. `gh` is for tests.
 */
export async function reviewPost(argv: string[], gh?: ReviewClient): Promise<number> {
  const v = parse(argv, { ...COMMON_OPTS, pr: { type: 'string' }, repo: { type: 'string' }, head: { type: 'string' }, code: { type: 'string' } });
  const folder = folderFor(v);
  const pr = parsePr(required(v, 'pr'));
  const head = typeof v['head'] === 'string' ? v['head'] : undefined;
  if (head !== undefined && !/^[0-9a-f]{40}$/.test(head)) throw new UsageError('--head must be a full commit sha (40 lowercase hex characters)');
  const code = typeof v['code'] === 'string' ? v['code'] : undefined;
  if (code !== undefined && !/^[0-9a-f]{64}$/.test(code)) throw new UsageError('--code must be a CODE SIG (64 lowercase hex characters)');
  requireInitialised(folder);
  const rec = latestRecord(folder);
  if (rec === null) throw new Blocked(`no ${REVIEW_RECORD}: nothing to post`, [`no ${REVIEW_RECORD}: nothing to post`]);
  const client = gh ?? ghClient(v);
  const r = await postReview(client, pr, rec, replies(folder), { headSha: head, code });
  let kept = 0;
  if (Object.keys(r.answers).length > 0) kept = recordDecisions(folder, rec, r.answers).kept;
  process.stdout.write(`round ${rec.round}: ${r.posted ? 'posted' : 'already posted'}; ${r.resolved} resolved, ${r.replied} replies, ${r.approved ? 'approved comment posted' : 'no approved comment'}, ${kept} decision answers\n`);
  return 0;
}

/** Refusals of the reviewer's app commands are usage errors (exit 2); a refused request never goes out. */
function refused<T>(f: () => T): T {
  try {
    return f();
  } catch (e) {
    if (e instanceof ReviewHttpRefused) throw new UsageError(e.message);
    throw e;
  }
}

function parseAppArgs(argv: string[], options: Record<string, { type: 'string' | 'boolean'; multiple?: boolean }>): { values: Record<string, unknown>; positionals: string[] } {
  try {
    const { values, positionals } = parseArgs({ args: argv, options: { config: { type: 'string' }, ...options }, allowPositionals: true, strict: true });
    return { values, positionals };
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
}

/**
 * `factory review http <METHOD> <path> [--data-file <file under factory-work/>] [--header "Name: value"]...`: the
 * reviewer's only HTTP access. The request goes to the `aiReview.e2e.ready` origin only (needs `use: [api]`), with a
 * 30 s timeout and no redirect followed; prints the status, the headers and up to 64 KB of body, scrubbed.
 */
export async function reviewHttp(argv: string[], deps: { fetchImpl?: FetchLike } = {}): Promise<number> {
  const { values, positionals } = parseAppArgs(argv, { 'data-file': { type: 'string' }, header: { type: 'string', multiple: true } });
  if (positionals.length !== 2) throw new UsageError('usage: factory review http <METHOD> <path> [--data-file <file>] [--header "Name: value"]...');
  const method = positionals[0]!.toUpperCase();
  if (!(HTTP_METHODS as readonly string[]).includes(method)) throw new UsageError(`METHOD must be one of ${HTTP_METHODS.join('|')}`);
  const cfg = config(values);
  const url = refused(() => reviewUrl(positionals[1]!, reviewOrigin(cfg, 'api')));
  const headers = refused(() => ((values['header'] as string[] | undefined) ?? []).map(parseHeader));
  let body: Uint8Array | undefined;
  if (typeof values['data-file'] === 'string') {
    const base = realpathSync(resolve('factory-work'));
    let file: string;
    try {
      file = realpathSync(resolve(values['data-file']));
    } catch {
      throw new UsageError(`--data-file not found: ${values['data-file']}`);
    }
    if (!file.startsWith(base + sep)) throw new UsageError('--data-file must be a file under factory-work/');
    body = readFileSync(file);
  }
  const text = await httpRequest({ method: method as HttpMethod, url, headers, ...(body === undefined ? {} : { body }), secrets: secretValuesFrom(), ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}) });
  process.stdout.write(text);
  return 0;
}

/**
 * `factory review screenshot <path> <n>`: saves a full-page screenshot of the `aiReview.e2e.ready` origin's `path`
 * (needs `use: [browser]`) to factory-work/e2e/review-e2e-<n>.png, through the headless browser run without a shell or
 * any credential, and prints the saved path.
 */
export async function reviewScreenshot(argv: string[], deps: { spawnImpl?: SpawnLike } = {}): Promise<number> {
  const { values, positionals } = parseAppArgs(argv, {});
  if (positionals.length !== 2) throw new UsageError('usage: factory review screenshot <path> <n>');
  const n = /^[0-9]{1,2}$/.test(positionals[1]!) ? Number(positionals[1]) : NaN;
  if (!(n >= 1 && n <= 99)) throw new UsageError('the screenshot number must be 1 to 99');
  const cfg = config(values);
  const url = refused(() => reviewUrl(positionals[0]!, reviewOrigin(cfg, 'browser')));
  mkdirSync(resolve('factory-work/e2e'), { recursive: true });
  const r = await runScreenshot({ url, n, cwd: process.cwd(), secrets: secretValuesFrom(), ...(deps.spawnImpl ? { spawnImpl: deps.spawnImpl } : {}) });
  if (r.exitCode !== 0) throw new Blocked('the screenshot failed', ['the screenshot failed', ...r.output.split('\n').slice(-20)]);
  process.stdout.write(`${screenshotPath(n)}\n`);
  return 0;
}
