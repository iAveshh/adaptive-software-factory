import { classifyRisk, raiseOnly } from '../risk/tier.js';
import { humanReviewerRequired, nextStage, requiredGates, type Approval, type RunFacts } from '../gates/gates.js';
import type { FactoryConfig, Harness } from '../config/schema.js';
import { approvalsFromEvents, authorisedApprovals, GhCliClient } from '../github/client.js';
import { REVIEWER_HARNESSES, reviewerCanLimitHttp } from '../harness/index.js';
import { spawnRunner } from './runner.js';
import { checkRegistry } from '../third-party/registry.js';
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
  return [...checkRegistry(cfg.thirdParty, now).problems.map((p) => `thirdParty: ${p}`), ...configProblems(cfg), ...aiReviewProblems(cfg)];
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

export async function validateConfig(argv: string[]): Promise<number> {
  const v = parse(argv, { reviewers: { type: 'boolean' }, 'deploy-approval': { type: 'boolean' } });
  const cfg = config(v);
  const problems = validateConfigProblems(cfg);
  if (problems.length > 0) throw new Blocked('invalid config', problems);
  // --reviewers: print the configured reviewer logins (comma-separated) for the trusted workflow.
  // --deploy-approval: print deploy.approval, so the workflow's comments name the right human step.
  const out = v['reviewers'] === true ? cfg.reviewers.join(',') : v['deploy-approval'] === true ? cfg.deploy.approval : 'ok';
  process.stdout.write(`${out}\n`);
  return 0;
}

export function ghClient(v: Record<string, unknown>): GhCliClient {
  const repo = typeof v['repo'] === 'string' ? v['repo'] : process.env['GITHUB_REPOSITORY'];
  if (!repo) throw new UsageError('--repo or GITHUB_REPOSITORY is required with --pr');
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
  for (const k of ['specUpdatedAt', 'planUpdatedAt', 'deployUpdatedAt']) {
    if (r[k] !== undefined && (typeof r[k] !== 'string' || Number.isNaN(Date.parse(r[k])))) {
      throw new UsageError(`--facts.${k} must be an ISO timestamp string`);
    }
  }
  if (r['aiReview'] !== undefined) parseAiReview(r['aiReview']);
  return r as unknown as RunFacts;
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
