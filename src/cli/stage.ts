import { classifyRisk, raiseOnly } from '../risk/tier.js';
import { humanReviewerRequired, nextStage, requiredGates, type Approval, type RunFacts } from '../gates/gates.js';
import type { FactoryConfig, Harness } from '../config/schema.js';
import { approvalsFromEvents, authorisedApprovals, GhCliClient } from '../github/client.js';
import { REVIEWER_HARNESSES, reviewerCanLimitHttp } from '../harness/index.js';
import { spawnRunner } from './runner.js';
import { checkRegistry } from '../third-party/registry.js';
import { folderHash } from '../env/packs.js';
import { configImages, imageEntryKey } from '../env/resolve.js';
import { Blocked, config, csv, parse, parsePr, parseTier, required, UsageError } from './context.js';

/** Problems beyond the schema: a configured high tier needs at least one human reviewer (A4). */
export function configProblems(cfg: FactoryConfig): string[] {
  const highUsed = cfg.tiers.default === 'high' || cfg.tiers.rules.some((r) => r.tier === 'high');
  if (highUsed && humanReviewerRequired('high') && cfg.reviewers.length === 0) {
    return ['reviewers: the high tier is configured (tiers.default or a rule), so at least one human reviewer login is required'];
  }
  return [];
}

/** Everything validate-config checks beyond the schema; `now` is injectable so tests never depend on the wall clock. */
export function validateConfigProblems(cfg: FactoryConfig, now: Date = new Date()): string[] {
  return [...checkRegistry(cfg.thirdParty, now).problems.map((p) => `thirdParty: ${p}`), ...configProblems(cfg), ...aiReviewProblems(cfg), ...environmentsProblems(cfg)];
}

/** An image written in `environments` needs a thirdParty entry of its name and digest (its age is checked with the registry). */
export function environmentsProblems(cfg: FactoryConfig): string[] {
  return configImages(cfg.environments).filter((image) => {
    const key = imageEntryKey(image);
    return !cfg.thirdParty.some((e) => e.name === key.name && e.version === key.version);
  }).map((image) => `environments: image ${image} has no thirdParty entry`);
}

/** aiReview checks beyond the schema (only when the reviewer is enabled). */
export function aiReviewProblems(cfg: FactoryConfig): string[] {
  const r = cfg.aiReview;
  if (!r.enabled) return [];
  const out: string[] = [];
  // The reviewer runs on the CI agent's harness and on each local harness: every one must be able to hold the reviewer
  // to its allowance (REVIEWER_HARNESSES), whatever aiReview.e2e allows.
  const harnesses = new Set<Harness>(cfg.localHarnesses);
  if (cfg.harness !== undefined) harnesses.add(cfg.harness);
  for (const a of cfg.agents ?? []) harnesses.add(a.harness);
  for (const h of harnesses) {
    if (!reviewerCanLimitHttp(h)) out.push(`aiReview.enabled: the AI reviewer needs a harness that can hold it to its allowance (${REVIEWER_HARNESSES.join(', ')}); ${h} cannot`);
  }
  r.rules.forEach((rule, i) => {
    if (rule.check.trim() === '') out.push(`aiReview.rules[${i}].check: must not be empty`);
    if (rule.paths.length === 0 || rule.paths.some((p) => p.trim() === '')) out.push(`aiReview.rules[${i}].paths: needs at least one non-empty glob`);
  });
  const e = r.e2e;
  if (e === undefined) return out;
  if (e.ready !== undefined && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(e.ready)) {
    out.push('aiReview.e2e.ready: must be an http://localhost or http://127.0.0.1 URL');
  }
  if (!Number.isInteger(e.readyTimeoutSeconds) || e.readyTimeoutSeconds < 1) out.push('aiReview.e2e.readyTimeoutSeconds: must be a positive whole number');
  if (e.use.length > 0 && (e.start === undefined || e.start.trim() === '')) out.push('aiReview.e2e.use: browser or api needs aiReview.e2e.start');
  return out;
}

/**
 * Item 7: an approval given early must not cover code pushed later. Warn (never refuse) when the default branch does not
 * dismiss stale pull request approvals: classic protection's dismiss_stale_reviews, or a ruleset's
 * dismiss_stale_reviews_on_push or require_last_push_approval (A11). Classic protection needs admin to read: unreadable
 * is "could not be checked", never "absent".
 */
export function staleApprovalWarning(branch: string, r: { classic: 'yes' | 'no' | 'unreadable'; rules: 'yes' | 'no' | 'unreadable' }): string | null {
  if (r.classic === 'yes' || r.rules === 'yes') return null;
  const fix = 'turning on "Dismiss stale pull request approvals when new commits are pushed" (branch protection) or "Dismiss stale pull request approvals" / "Require approval of the most recent reviewable push" (a ruleset) is recommended; docs/onboarding.md, prerequisites. Caution (unconfirmed, acceptance row WGF-1): on the high tier the deploy job\'s own evidence push may dismiss the reviewer\'s approval and stop the deploy; run WGF-1 before relying on it there';
  if (r.classic === 'unreadable' || r.rules === 'unreadable') {
    return `could not check whether ${branch} dismisses stale pull request approvals (${r.classic === 'unreadable' ? 'branch protection needs admin access to read' : 'branch protection: off'}; rulesets: ${r.rules === 'unreadable' ? 'unreadable' : 'none that dismiss'}). If it does not, an approval given early also covers code pushed later: ${fix}`;
  }
  return `${branch} does not dismiss stale pull request approvals: an approval given early also covers code pushed later. ${fix[0]!.toUpperCase()}${fix.slice(1)}`;
}

export async function validateConfig(argv: string[]): Promise<number> {
  const v = parse(argv, { reviewers: { type: 'boolean' }, 'deploy-approval': { type: 'boolean' }, 'baseline-tests': { type: 'boolean' }, 'ci-wait-minutes': { type: 'boolean' }, remote: { type: 'boolean' }, repo: { type: 'string' }, 'pack-hash': { type: 'string' } });
  // --pack-hash <dir>: the folder hash a person writes into environments.packs.<id>; needs no config.
  if (typeof v['pack-hash'] === 'string') {
    process.stdout.write(`${folderHash(v['pack-hash'])}\n`);
    return 0;
  }
  const cfg = config(v);
  const problems = validateConfigProblems(cfg);
  if (problems.length > 0) throw new Blocked('invalid config', problems);
  // --remote [--repo o/r]: the repository settings the factory relies on, read with the caller's gh (warnings only).
  if (v['remote'] === true) {
    const branch = cfg.codeHost.defaultBranch;
    let w: string | null;
    try {
      w = staleApprovalWarning(branch, await ghClient(v).staleReviewDismissal(branch));
    } catch (e) {
      w = `could not check the protection of ${branch}: ${(e as Error).message}`;
    }
    if (w !== null) process.stderr.write(`warning: ${w}\n`);
  }
  // --reviewers: print the configured reviewer logins (comma-separated) for the trusted workflow.
  // --deploy-approval: print deploy.approval, so the workflow's comments name the right human step.
  // --baseline-tests: print stack.baselineTests (true or false), so the workflow measures the baseline or not.
  // --ci-wait-minutes: print ci.waitMinutes (read at run time, not rendered), the longest wait for the client's checks.
  const out = v['reviewers'] === true ? cfg.reviewers.join(',') : v['deploy-approval'] === true ? cfg.deploy.approval
    : v['baseline-tests'] === true ? String(cfg.stack.baselineTests) : v['ci-wait-minutes'] === true ? String(cfg.ci.waitMinutes) : 'ok';
  process.stdout.write(`${out}\n`);
  return 0;
}

export function ghClient(v: Record<string, unknown>): GhCliClient {
  const repo = typeof v['repo'] === 'string' ? v['repo'] : process.env['GITHUB_REPOSITORY'];
  if (!repo) throw new UsageError('--repo or GITHUB_REPOSITORY is required with --pr or --remote');
  try {
    return new GhCliClient(spawnRunner, repo);
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
}

export async function classify(argv: string[]): Promise<number> {
  const v = parse(argv, {
    pr: { type: 'string' },
    repo: { type: 'string' },
    paths: { type: 'string' },
    labels: { type: 'string' },
    floor: { type: 'string' },
    issue: { type: 'string' },
  });
  const cfg = config(v);
  let changedPaths = csv(v['paths']);
  let labels = csv(v['labels']);
  if (typeof v['pr'] === 'string') {
    if (v['paths'] !== undefined || v['labels'] !== undefined) throw new UsageError('--pr cannot be combined with --paths/--labels');
    const pr = parsePr(v['pr']);
    const gh = ghClient(v);
    changedPaths = await gh.changedPaths(pr);
    // Current labels plus every label ever added: removing a risk label (e.g. by the agent's gh pr edit) never lowers.
    const added = (await gh.labelEvents(pr)).filter((e) => e.action === 'labeled').map((e) => e.label);
    labels = [...new Set([...(await gh.labels(pr)), ...added])];
  }
  if (typeof v['issue'] === 'string') {
    if (v['paths'] !== undefined || v['labels'] !== undefined) throw new UsageError('--issue cannot be combined with --paths/--labels');
    labels = [...new Set([...labels, ...(await ghClient(v).issueLabels(parsePr(v['issue'])))])];
  }
  let tier = classifyRisk(cfg, { changedPaths, labels });
  if (typeof v['floor'] === 'string') tier = raiseOnly(tier, parseTier(v['floor'], 'floor'));
  process.stdout.write(tier + '\n');
  return 0;
}

const BOOLS = ['specDrafted', 'planDrafted', 'built', 'verified', 'deployed'] as const;

function parseJson(text: string, flag: string): unknown {
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new UsageError(`--${flag} is not valid JSON: ${(e as Error).message}`);
  }
}

export function parseFacts(text: string): RunFacts {
  const o = parseJson(text, 'facts');
  if (typeof o !== 'object' || o === null || Array.isArray(o)) throw new UsageError('--facts must be a JSON object');
  const r = o as Record<string, unknown>;
  for (const k of BOOLS) if (typeof r[k] !== 'boolean') throw new UsageError(`--facts.${k} must be a boolean`);
  if (r['reviewApproved'] !== undefined && typeof r['reviewApproved'] !== 'boolean') throw new UsageError('--facts.reviewApproved must be a boolean');
  for (const k of ['specUpdatedAt', 'planUpdatedAt', 'deployUpdatedAt', 'ticketChangedAt']) {
    if (r[k] !== undefined && (typeof r[k] !== 'string' || Number.isNaN(Date.parse(r[k])))) {
      throw new UsageError(`--facts.${k} must be an ISO timestamp string`);
    }
  }
  if (r['aiReview'] !== undefined) parseAiReview(r['aiReview']);
  if (r['ci'] !== undefined) parseCi(r['ci']);
  return r as unknown as RunFacts;
}

const CI_STATES = ['green', 'pending', 'missing', 'failed', 'unknown'];

function parseCi(x: unknown): void {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) throw new UsageError('--facts.ci must be an object');
  const c = x as Record<string, unknown>;
  for (const k of ['enabled', 'waited']) if (typeof c[k] !== 'boolean') throw new UsageError(`--facts.ci.${k} must be a boolean`);
  if (typeof c['state'] !== 'string' || !CI_STATES.includes(c['state'])) throw new UsageError(`--facts.ci.state must be one of ${CI_STATES.join(', ')}`);
  if (typeof c['fixRounds'] !== 'number' || !Number.isInteger(c['fixRounds']) || c['fixRounds'] < 0) throw new UsageError('--facts.ci.fixRounds must be a whole number');
}

const AI_BOOLS = ['enabled', 'reviewedCode', 'green', 'repliesNewer', 'onlyDecisionsOpen', 'onlyAnsweredDecisions', 'fixNoop', 'resumeRequested', 'paused', 'overridden'] as const;

function parseAiReview(x: unknown): void {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) throw new UsageError('--facts.aiReview must be an object');
  const a = x as Record<string, unknown>;
  for (const k of AI_BOOLS) if (typeof a[k] !== 'boolean') throw new UsageError(`--facts.aiReview.${k} must be a boolean`);
  if (a['greenAt'] !== undefined && (typeof a['greenAt'] !== 'string' || Number.isNaN(Date.parse(a['greenAt'])))) {
    throw new UsageError('--facts.aiReview.greenAt must be an ISO timestamp string');
  }
}

/**
 * The config decides whether the AI reviewer runs, not the facts: off drops any aiReview fact; on without one (an
 * older caller) means nothing was reviewed (fail closed).
 */
function withAiReview(facts: RunFacts, enabled: boolean): RunFacts {
  const { aiReview, ...rest } = facts;
  if (!enabled) return rest;
  return {
    ...rest,
    aiReview: { ...(aiReview ?? {
      reviewedCode: false, green: false, repliesNewer: false, onlyDecisionsOpen: false, onlyAnsweredDecisions: false, fixNoop: false,
      resumeRequested: false, paused: false, overridden: false,
    }), enabled: true },
  };
}

export function parseApprovals(text: string): Approval[] {
  const o = parseJson(text, 'approvals');
  if (!Array.isArray(o)) throw new UsageError('--approvals must be a JSON array');
  return o.map((a, i) => {
    const r = a as Record<string, unknown> | null;
    if (!r || (r['gate'] !== 'spec' && r['gate'] !== 'plan' && r['gate'] !== 'deploy') || typeof r['actor'] !== 'string' || (r['at'] !== undefined && typeof r['at'] !== 'string')) {
      throw new UsageError(`--approvals[${i}] must be {gate: spec|plan|deploy, actor: string, at?: string}`);
    }
    return r as unknown as Approval;
  });
}

function extraBots(v: Record<string, unknown>): string[] {
  return typeof v['bots'] === 'string' ? csv(v['bots']) : [];
}

export async function nextStageCmd(argv: string[]): Promise<number> {
  const v = parse(argv, {
    tier: { type: 'string' },
    facts: { type: 'string' },
    pr: { type: 'string' },
    repo: { type: 'string' },
    approvals: { type: 'string' },
    bots: { type: 'string' },
  });
  const tier = parseTier(required(v, 'tier'));
  const facts = parseFacts(required(v, 'facts'));
  let approvals: Approval[];
  if (typeof v['approvals'] === 'string' && typeof v['pr'] === 'string') throw new UsageError('--approvals cannot be combined with --pr');
  if (typeof v['approvals'] === 'string') {
    approvals = parseApprovals(v['approvals']);
  } else if (typeof v['pr'] === 'string') {
    const pr = parsePr(v['pr']);
    const gh = ghClient(v);
    // Approver authority (A6): no [bot] login, and write, maintain or admin on the repository (failed lookup: ignored).
    approvals = await authorisedApprovals(approvalsFromEvents(await gh.labelEvents(pr)), (l) => gh.permission(l), extraBots(v));
  } else {
    throw new UsageError('--pr or --approvals is required');
  }
  const cfg = config(v);
  const f = withAiReview(facts, cfg.aiReview.enabled);
  process.stdout.write(nextStage(requiredGates(cfg, tier), approvals, ['github-actions[bot]', ...extraBots(v)], f, tier, cfg.deploy.approval) + '\n');
  return 0;
}
