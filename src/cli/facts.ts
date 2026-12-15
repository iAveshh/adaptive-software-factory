import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { writeEvidence } from '../evidence/folder.js';
import { scrubSecrets } from '../evidence/scrub.js';
import { secretValuesFrom } from '../evidence/secrets.js';
import { verifyEvidence } from '../evidence/verify.js';
import { requiredGates, type RunFacts } from '../gates/gates.js';
import { getAdapter } from '../harness/index.js';
import { readFromFile } from './input.js';
import { spawnRunner } from './runner.js';
import { raiseOnly } from '../risk/tier.js';
import { reviewApproved, type GithubClient } from '../github/client.js';
import type { FactoryConfig, Tier } from '../config/schema.js';
import type { EvidenceFolder } from '../evidence/folder.js';
import { ghClient as ghClientFor } from './stage.js';
import { Blocked, COMMON_OPTS, config, folderFor, parse, parsePr, parseTier, required, requireInitialised, tierFromMeta, UsageError } from './context.js';

function nonBlank(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).size > 0 && readFileSync(path, 'utf8').trim() !== '';
  } catch {
    return false;
  }
}

/**
 * Last-modified time of spec/plan: the last commit's committer date, or the later of that and the file mtime when
 * the tracked file has uncommitted changes; the mtime for an untracked file. Fail closed when git cannot answer.
 * Undefined when the file is absent.
 */
async function updatedAt(path: string): Promise<string | undefined> {
  if (!existsSync(path)) return undefined;
  const inside = await spawnRunner('git', ['rev-parse', '--is-inside-work-tree']);
  if (inside.exitCode !== 0 || inside.stdout.trim() !== 'true') {
    const m = 'cannot determine spec/plan timestamp: not a git work tree';
    throw new Blocked(m, [m]);
  }
  const mtime = statSync(path).mtimeMs;
  const log = await spawnRunner('git', ['log', '-1', '--format=%cI', '--', path]);
  const d = log.stdout.trim();
  const commit = log.exitCode === 0 && d !== '' ? Date.parse(d) : NaN;
  if (Number.isNaN(commit)) return new Date(mtime).toISOString();
  const dirty = await spawnRunner('git', ['status', '--porcelain', '--', path]);
  if (dirty.exitCode !== 0 || dirty.stdout.trim() !== '') {
    return commit >= mtime ? d : new Date(mtime).toISOString();
  }
  return d;
}

function isoFlag(v: Record<string, unknown>, name: string): string | undefined {
  const x = v[name];
  if (x === undefined) return undefined;
  if (typeof x !== 'string' || Number.isNaN(Date.parse(x))) throw new UsageError(`--${name} must be an ISO timestamp`);
  return new Date(Date.parse(x)).toISOString();
}

function later(a: string | undefined, b: string | undefined): string | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Date.parse(a) >= Date.parse(b) ? a : b;
}

export interface FactsInput {
  folder: EvidenceFolder;
  /** The effective tier (already raised over meta.json's). */
  tier: Tier;
  config: FactoryConfig;
  /** Trusted: the newest Factory-Verified-Code trailer equals the CODE SIG of the tip. */
  codeVerified: boolean;
  specUpdatedAt?: string | undefined;
  planUpdatedAt?: string | undefined;
  /** Trusted: when the current code was verified (verified_since). */
  codeVerifiedAt?: string | undefined;
  /** With a PR: the review state, counting only reviews on commits whose CODE SIG equals the tip's. */
  review?: { gh: GithubClient; pr: number; currentCommits: ReadonlySet<string> } | undefined;
}

/** The run facts from the evidence folder and the trusted inputs (shared by `facts` and the local run). */
export async function deriveFacts(o: FactsInput): Promise<RunFacts> {
  const p = (n: string): string => join(o.folder.root, n);
  let deployed = false;
  try {
    deployed = (JSON.parse(readFileSync(p('deploy.json'), 'utf8')) as { success?: unknown } | null)?.success === true;
  } catch {
    /* missing or unreadable: not deployed */
  }
  const facts: RunFacts = {
    specDrafted: nonBlank(p('spec.md')),
    planDrafted: nonBlank(p('plan.md')),
    built: nonBlank(p('test-output.txt')),
    // codeVerified (workflow, trusted): the newest Factory-Verified-Code trailer on the remote branch equals the
    // CODE SIG of its tip, i.e. this exact code passed a trusted verify-stage test run. Evidence files alone never
    // suffice: without the flag, verified is false (fail closed).
    verified: verifyEvidence(o.folder, o.tier, requiredGates(o.config, o.tier), { exclude: ['deploy.json'] }).complete && o.codeVerified,
    deployed,
  };
  if (o.specUpdatedAt !== undefined) facts.specUpdatedAt = o.specUpdatedAt;
  if (o.planUpdatedAt !== undefined) facts.planUpdatedAt = o.planUpdatedAt;
  if (o.codeVerifiedAt !== undefined) facts.deployUpdatedAt = o.codeVerifiedAt;
  if (o.review !== undefined) {
    const { gh, pr, currentCommits } = o.review;
    // Trusted review state for the high-tier human reviewer (A4): only configured, non-bot reviewers count.
    facts.reviewApproved = reviewApproved(await gh.reviews(pr), o.config.reviewers, currentCommits);
    // Durable fail-closed revocation (m-1): every approval older than the newest workflow revocation comment is stale,
    // whatever happened to the labels. A read failure throws (fail closed).
    const rev = (await gh.revocations(pr)).map((t) => new Date(Date.parse(t)).toISOString()).sort();
    const newest = rev[rev.length - 1];
    if (newest !== undefined) {
      facts.specUpdatedAt = later(facts.specUpdatedAt, newest);
      facts.planUpdatedAt = later(facts.planUpdatedAt, newest);
      // Only raise an existing verification time: a revocation alone must not make a deploy approvable.
      if (facts.deployUpdatedAt !== undefined) facts.deployUpdatedAt = later(facts.deployUpdatedAt, newest);
    }
  }
  return facts;
}

export async function factsCmd(argv: string[]): Promise<number> {
  const v = parse(argv, {
    ...COMMON_OPTS,
    tier: { type: 'string' },
    pr: { type: 'string' },
    repo: { type: 'string' },
    'spec-updated-at': { type: 'string' },
    'plan-updated-at': { type: 'string' },
    'code-verified': { type: 'string' },
    'code-verified-at': { type: 'string' },
    'review-commits': { type: 'string' },
  });
  const codeVerified = v['code-verified'];
  if (codeVerified !== undefined && codeVerified !== 'yes' && codeVerified !== 'no') throw new UsageError('--code-verified must be yes or no');
  const folder = folderFor(v);
  // --tier is the trusted effective tier (workflow): a floor over meta.json, which the agent can write.
  const floor = typeof v['tier'] === 'string' ? parseTier(v['tier']) : undefined;
  let tier: ReturnType<typeof tierFromMeta>;
  try {
    tier = tierFromMeta(folder);
  } catch (e) {
    if (floor === undefined) throw e;
    tier = floor;
  }
  if (floor !== undefined) tier = raiseOnly(tier, floor);
  const cfg = config(v);
  const p = (n: string): string => join(folder.root, n);
  // Trusted timestamps (the workflow reads them from the persisted commits on the remote branch) win when later.
  const specUpdatedAt = later(await updatedAt(p('spec.md')), isoFlag(v, 'spec-updated-at'));
  const planUpdatedAt = later(await updatedAt(p('plan.md')), isoFlag(v, 'plan-updated-at'));
  // --code-verified-at (workflow, trusted): when the current code was verified. Without it there is no
  // deployUpdatedAt, so no deploy approval counts (fail closed).
  const codeVerifiedAt = isoFlag(v, 'code-verified-at');
  let review: FactsInput['review'];
  if (typeof v['pr'] === 'string') {
    const gh = ghClientFor(v);
    // --review-commits (workflow, trusted): the review commits whose CODE SIG equals the current tip's; an approval
    // of any other commit (or one without a commit) does not count.
    // Without the flag no approval counts (fail closed).
    const rc = v['review-commits'] ?? '';
    if (typeof rc !== 'string') throw new UsageError('--review-commits must be a comma-separated list of commit SHAs');
    const list = rc.split(',').map((x) => x.trim()).filter(Boolean);
    if (list.some((x) => !/^[0-9a-f]{40}$/.test(x))) throw new UsageError('--review-commits must be a comma-separated list of 40-hex commit SHAs');
    review = { gh, pr: parsePr(v['pr']), currentCommits: new Set(list) };
  }
  const facts = await deriveFacts({ folder, tier, config: cfg, codeVerified: codeVerified === 'yes', specUpdatedAt, planUpdatedAt, codeVerifiedAt, review });
  process.stdout.write(JSON.stringify(facts) + '\n');
  return 0;
}

/**
 * What a Claude Code run said and was denied, for the Actions log: nothing else survives a run that stops early.
 * Scrubbed, capped, and every line prefixed so agent text can never be read as a workflow command. Other output
 * shapes (Copilot JSONL) give nothing.
 */
function describeRun(text: string): string {
  let o: { subtype?: unknown; num_turns?: unknown; result?: unknown; permission_denials?: unknown };
  try {
    o = JSON.parse(text) as typeof o;
  } catch {
    return '';
  }
  if (typeof o !== 'object' || o === null || typeof o.num_turns !== 'number') return '';
  const secrets = secretValuesFrom();
  const clean = (s: string): string => scrubSecrets(s, secrets);
  const denials = Array.isArray(o.permission_denials) ? (o.permission_denials as { tool_name?: unknown; tool_input?: unknown }[]) : [];
  const lines = [
    `turns ${o.num_turns}, ${String(o.subtype)}`,
    ...denials.slice(0, 20).map((d) => `denied ${String(d?.tool_name)} ${clean(JSON.stringify(d?.tool_input) ?? '').slice(0, 200)}`),
    ...(typeof o.result === 'string' ? clean(o.result).slice(-4000).split(/[\r\n]+/) : []),
  ];
  return lines.map((l) => `agent> ${l}\n`).join('');
}

export async function costRecord(argv: string[]): Promise<number> {
  const v = parse(argv, { ...COMMON_OPTS, from: { type: 'string' } });
  const folder = folderFor(v);
  const from = required(v, 'from');
  requireInitialised(folder);
  const cfg = config(v);
  const adapter = getAdapter(cfg.harness);
  // The workflow writes the run result under RUNNER_TEMP, which on GitHub's runners is not the system temp directory.
  const runnerTemp = process.env['RUNNER_TEMP'];
  const text = readFromFile(from, join(folder.root, '..'), runnerTemp ? [runnerTemp] : []);
  process.stderr.write(describeRun(text));
  const run = adapter.parseRun(text);
  const reports = adapter.costReporting;
  // A failed run was still billed: when it states its cost, that is added before the run is refused.
  if (run.isError && !(reports && run.costUsd !== null)) throw new Blocked('run result is an error; cost not recorded');
  // A harness without cost reporting (Copilot) records 0 and reported:false; summing keeps reported:false unless some run reported.
  if (reports && run.costUsd === null) throw new Blocked('run result has no cost; cost not recorded');
  let prior = 0;
  let priorReported = true;
  let hadPrior = false;
  const costPath = join(folder.root, 'cost.json');
  if (existsSync(costPath)) {
    let c: { costUsd?: unknown; reported?: unknown } | null | undefined;
    try {
      c = JSON.parse(readFileSync(costPath, 'utf8')) as typeof c;
    } catch {
      c = undefined;
    }
    const v = c?.costUsd;
    const rep = c?.reported;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || (rep !== undefined && typeof rep !== 'boolean')) {
      throw new Blocked('cost.json is corrupt', ['cost.json is corrupt']);
    }
    prior = v;
    priorReported = rep !== false;
    hadPrior = true;
  }
  const total = Math.round((prior + (reports ? (run.costUsd as number) : 0)) * 1e6) / 1e6;
  const reported = reports || (hadPrior && priorReported);
  writeEvidence(folder, 'cost.json', JSON.stringify(reported ? { costUsd: total } : { costUsd: total, reported: false }), secretValuesFrom());
  if (run.isError) throw new Blocked(`run result is an error; its cost was recorded (total ${total} USD)`);
  process.stdout.write(`${total}\n`);
  return 0;
}
