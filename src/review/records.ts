import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { counts, fingerprint, isGreen, type Finding, type validateFindings } from './findings.js';

export const REVIEW_RECORD = 'ai-review.json';
export const REPLIES_RECORD = 'ai-review-replies.json';
export const DECISIONS_RECORD = 'ai-review-decisions.json';

export type Depth = 'balanced' | 'thorough';

export interface ReviewRound {
  round: number;
  codeSig: string;
  at: string;
  /** Fingerprints of the open high, medium and low findings (decisions never count toward the pause). */
  open: string[];
  /** Fingerprints of the open high and medium findings. */
  serious: string[];
  counts: ReturnType<typeof counts>;
}

export interface ReviewRecord {
  round: number;
  codeSig: string;
  at: string;
  depth: Depth;
  restarts: number;
  findings: Finding[];
  bodyOnly: Finding[];
  e2e: { passed: number; failed: number };
  green: boolean;
  history: ReviewRound[];
}

export type Replies = Record<string, { text: string; at: string }>;
export type Decisions = Record<string, { login: string; at: string; text: string }>;

const findingSchema = z.object({
  id: z.string(),
  severity: z.enum(['high', 'medium', 'low', 'decision']),
  file: z.string(),
  line: z.number().int().positive().optional(),
  criterion: z.number().int().positive().optional(),
  title: z.string(),
  body: z.string(),
  suggestion: z.string().optional(),
  status: z.enum(['open', 'fixed', 'accepted']),
});
const countsSchema = z.object({ high: z.number(), medium: z.number(), low: z.number(), decision: z.number() });
const recordSchema = z.object({
  round: z.number().int().positive(),
  codeSig: z.string(),
  at: z.string(),
  depth: z.enum(['balanced', 'thorough']),
  restarts: z.number().int().nonnegative(),
  findings: z.array(findingSchema),
  bodyOnly: z.array(findingSchema),
  e2e: z.object({ passed: z.number().int().nonnegative(), failed: z.number().int().nonnegative() }),
  green: z.boolean(),
  history: z.array(z.object({
    round: z.number().int().positive(),
    codeSig: z.string(),
    at: z.string(),
    open: z.array(z.string()),
    serious: z.array(z.string()),
    counts: countsSchema,
  })),
});

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

/** The latest review record of the change in `folder` (its evidence root); null when absent or malformed. */
export function readReviewRecord(folder: string): ReviewRecord | null {
  const p = recordSchema.safeParse(readJson(join(folder, REVIEW_RECORD)));
  return p.success ? (p.data as ReviewRecord) : null;
}

/** An id-keyed record read into a null-prototype map, keeping only entries that match `entry`. */
function readIdMap<T>(path: string, entry: z.ZodType<T>): Record<string, T> {
  const out = Object.create(null) as Record<string, T>;
  const raw = readJson(path);
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, v] of Object.entries(raw)) {
    const p = entry.safeParse(v);
    if (p.success) out[id] = p.data;
  }
  return out;
}

export const replyEntry = z.object({ text: z.string(), at: z.string() });
export const decisionEntry = z.object({ login: z.string(), at: z.string(), text: z.string() });

export function readReplies(folder: string): Replies {
  return readIdMap(join(folder, REPLIES_RECORD), replyEntry);
}

export function readDecisions(folder: string): Decisions {
  return readIdMap(join(folder, DECISIONS_RECORD), decisionEntry);
}

/**
 * The record of the next round. The round number counts up from the previous record and history keeps every round
 * (for the no-progress pause); green is computed here from the validated findings and the answered decisions, never
 * taken from the agent. A previous finding whose id is missing from this round is carried forward unchanged. Restarts
 * carry over: they are counted by the self-restart step.
 */
export function nextRecord(prev: ReviewRecord | null, input: {
  codeSig: string; at: string; depth: Depth; validated: ReturnType<typeof validateFindings>;
  e2e: { passed: number; failed: number }; answered: ReadonlySet<string>;
}): ReviewRecord {
  const round = (prev?.round ?? 0) + 1;
  // A previous finding the reviewer left out is carried as it was (open stays open): silence never makes a round green.
  const seen = new Set([...input.validated.findings, ...input.validated.bodyOnly].map((f) => f.id));
  const carried = (list: Finding[] | undefined): Finding[] => (list ?? []).filter((f) => !seen.has(f.id));
  const findings = [...input.validated.findings, ...carried(prev?.findings)];
  const bodyOnly = [...input.validated.bodyOnly, ...carried(prev?.bodyOnly)];
  const all = [...findings, ...bodyOnly];
  const open = all.filter((f) => f.status === 'open' && f.severity !== 'decision');
  const entry: ReviewRound = {
    round,
    codeSig: input.codeSig,
    at: input.at,
    open: open.map(fingerprint),
    serious: open.filter((f) => f.severity === 'high' || f.severity === 'medium').map(fingerprint),
    counts: counts(all),
  };
  return {
    round,
    codeSig: input.codeSig,
    at: input.at,
    depth: input.depth,
    restarts: prev?.restarts ?? 0,
    findings,
    bodyOnly,
    e2e: { passed: input.e2e.passed, failed: input.e2e.failed },
    green: isGreen(all, input.answered),
    history: [...(prev?.history ?? []), entry],
  };
}
