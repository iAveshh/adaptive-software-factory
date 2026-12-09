import { classifyRisk, raiseOnly } from '../risk/tier.js';
import { nextStage, requiredGates, type Approval, type RunFacts } from '../gates/gates.js';
import { approvalsFromEvents, GhCliClient } from '../github/client.js';
import { spawnRunner } from './runner.js';
import { checkRegistry } from '../third-party/registry.js';
import { Blocked, config, csv, parse, parsePr, parseTier, required, UsageError } from './context.js';

export async function validateConfig(argv: string[]): Promise<number> {
  const v = parse(argv, {});
  const cfg = config(v);
  const reg = checkRegistry(cfg.thirdParty);
  if (!reg.ok) throw new Blocked('invalid thirdParty', reg.problems.map((p) => `thirdParty: ${p}`));
  process.stdout.write('ok\n');
  return 0;
}

function ghClient(v: Record<string, unknown>): GhCliClient {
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
  });
  const cfg = config(v);
  let changedPaths = csv(v['paths']);
  let labels = csv(v['labels']);
  if (typeof v['pr'] === 'string') {
    if (v['paths'] !== undefined || v['labels'] !== undefined) throw new UsageError('--pr cannot be combined with --paths/--labels');
    const pr = parsePr(v['pr']);
    const gh = ghClient(v);
    changedPaths = await gh.changedPaths(pr);
    labels = await gh.labels(pr);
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
  for (const k of ['specUpdatedAt', 'planUpdatedAt']) {
    if (r[k] !== undefined && (typeof r[k] !== 'string' || Number.isNaN(Date.parse(r[k])))) {
      throw new UsageError(`--facts.${k} must be an ISO timestamp string`);
    }
  }
  return r as unknown as RunFacts;
}

export function parseApprovals(text: string): Approval[] {
  const o = parseJson(text, 'approvals');
  if (!Array.isArray(o)) throw new UsageError('--approvals must be a JSON array');
  return o.map((a, i) => {
    const r = a as Record<string, unknown> | null;
    if (!r || (r['gate'] !== 'spec' && r['gate'] !== 'plan') || typeof r['actor'] !== 'string' || (r['at'] !== undefined && typeof r['at'] !== 'string')) {
      throw new UsageError(`--approvals[${i}] must be {gate: spec|plan, actor: string, at?: string}`);
    }
    return r as unknown as Approval;
  });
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
    approvals = approvalsFromEvents(await ghClient(v).labelEvents(pr));
  } else {
    throw new UsageError('--pr or --approvals is required');
  }
  const bots = typeof v['bots'] === 'string' ? csv(v['bots']) : ['github-actions[bot]'];
  const cfg = config(v);
  process.stdout.write(nextStage(requiredGates(cfg, tier), approvals, bots, facts) + '\n');
  return 0;
}
