import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { missingCheckpoints, requiredCheckpointsBefore, type CheckpointId } from '../checkpoints/checkpoints.js';
import { loadConfig } from '../config/load.js';
import type { EvidenceFolder } from '../evidence/folder.js';
import { verifyEvidence } from '../evidence/verify.js';
import { requiredGates } from '../gates/gates.js';
import { missingBefore } from './checkpoints-shared.js';
import { parseChangeId, tierFromMeta } from './context.js';

// Claude Code hook contract: exit 2 + stderr blocks, exit 0 allows. Exit 1 is non-blocking, so it is never used.
const ALLOW = 0;
const BLOCK = 2;
const MAX_BLOCKS = 2;
const MAX_STDIN = 1024 * 1024;

async function readHookJson(): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of process.stdin) {
    n += (c as Buffer).length;
    if (n > MAX_STDIN) throw new Error('hook input exceeds 1 MiB');
    chunks.push(c as Buffer);
  }
  let v: unknown;
  try {
    v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (e) {
    throw new Error(`hook input is not valid JSON: ${(e as Error).message}`);
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('hook input must be a JSON object');
  return v as Record<string, unknown>;
}

function folderFromEnv(changeId: string): EvidenceFolder {
  parseChangeId(changeId);
  const base = process.env['FACTORY_EVIDENCE_DIR'] || 'factory-evidence';
  return { root: resolve(base, changeId), changeId };
}

/** Runs a hook body: unset FACTORY_CHANGE_ID allows; any error fails closed with exit 2. */
async function guarded(body: (folder: EvidenceFolder, input: Record<string, unknown>) => Promise<string[]>): Promise<number> {
  const changeId = process.env['FACTORY_CHANGE_ID'];
  if (!changeId) return ALLOW;
  try {
    const input = await readHookJson();
    const reasons = await body(folderFromEnv(changeId), input);
    if (reasons.length === 0) return ALLOW;
    process.stderr.write(`factory: blocked\n${reasons.join('\n')}\n`);
    return BLOCK;
  } catch (e) {
    const lines = (e as { lines?: unknown }).lines;
    const detail = Array.isArray(lines) && lines.length > 0 ? lines.join('\n') : (e as Error).message;
    process.stderr.write(`factory: hook failed closed: ${detail}\n`);
    return BLOCK;
  }
}

const STAGE_BEFORE = { 'draft-spec': 'plan', 'draft-plan': 'build', verify: 'done', deploy: 'deploy' } as const;

function readCounter(path: string): number {
  try {
    const n = Number.parseInt(readFileSync(path, 'utf8').trim(), 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

export async function hookStop(_argv: string[]): Promise<number> {
  return guarded(async (folder, input) => {
    const stage = process.env['FACTORY_STAGE'];
    if (stage === undefined || !(stage === 'build' || stage in STAGE_BEFORE)) {
      throw new Error(`FACTORY_STAGE must be draft-spec, draft-plan, build, verify or deploy (got ${stage ?? 'unset'})`);
    }
    if (input['stop_hook_active'] === true) return [];
    if (stage === 'build') return [];
    const before = STAGE_BEFORE[stage as keyof typeof STAGE_BEFORE];
    const required: CheckpointId[] = requiredCheckpointsBefore(before, tierFromMeta(folder));
    const missing = missingCheckpoints(folder, required).map((id) => `checkpoint:${id}`);
    if (missing.length === 0) return [];
    const counter = join(folder.root, '.stop-blocks');
    const blocks = readCounter(counter);
    if (blocks >= MAX_BLOCKS) return [];
    writeFileSync(counter, String(blocks + 1));
    return [`cannot stop at stage ${stage}: missing checkpoints (record them with checkpoint record):`, ...missing];
  });
}

// `node [path/]...factory.mjs deploy` anywhere in the command, including inside compounds and bash -c '...'.
const DEPLOY_RE = /(?:^|[\s'"`(){};&|])(?:\S*\/)?node\s+(?:\S*\/)?\.factory\/factory\.mjs\s+deploy(?=[\s'"`(){};&|]|$)/;

export function invokesDeploy(command: string): boolean {
  return command
    .split(/&&|\|\||[;&|\n\r]/)
    .some((seg) => DEPLOY_RE.test(seg.trim()));
}

export async function hookPreDeploy(_argv: string[]): Promise<number> {
  return guarded(async (folder, input) => {
    const toolInput = input['tool_input'];
    const command = typeof toolInput === 'object' && toolInput !== null ? (toolInput as Record<string, unknown>)['command'] : undefined;
    if (typeof command !== 'string' || !invokesDeploy(command)) return [];
    const cfg = loadConfig(process.env['FACTORY_CONFIG'] || './factory.yaml');
    const tier = tierFromMeta(folder);
    const ev = verifyEvidence(folder, tier, requiredGates(cfg, tier), { exclude: ['deploy.json'] });
    const cks = missingBefore('deploy', folder);
    const reasons = [...ev.missing, ...cks.filter((c) => !ev.missing.includes(c))];
    return reasons.length > 0 ? ['deploy refused: evidence or checkpoints missing:', ...reasons] : [];
  });
}
