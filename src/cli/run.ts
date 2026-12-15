import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { modelId } from '../config/schema.js';
import { GhCliClient } from '../github/client.js';
import { gitRunner, runLocal } from '../local/run.js';
import { parseWithPositional, UsageError } from './context.js';
import { spawnRunner } from './runner.js';

/** owner/name from a GitHub remote URL (https or ssh); null for anything else. */
export function repoFromUrl(url: string): string | null {
  const m = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url.trim());
  return m ? m[1]! : null;
}

/**
 * The repository to act on: --repo, which must name origin's GitHub repository when origin is one (owner/name compared
 * case-insensitively, as GitHub does), else origin's.
 */
export function resolveRepo(given: string | null, originUrl: string): string {
  const origin = repoFromUrl(originUrl);
  if (given === null) {
    if (origin === null) throw new UsageError('origin is not a GitHub repository: give --repo <owner/name>');
    return origin;
  }
  if (origin !== null && origin.toLowerCase() !== given.toLowerCase()) throw new UsageError(`--repo ${given} does not match origin (${origin})`);
  return given;
}

/** The running CLI file: the bundle's own module URL (process.argv[1] only when there is none). */
function selfPath(): string {
  const url = typeof import.meta.url === 'string' ? import.meta.url : undefined;
  return url?.startsWith('file:') ? fileURLToPath(url) : resolve(process.argv[1] ?? '');
}

/** --timeout: minutes the agent may run, a positive number (30 by default). */
export function parseTimeout(v: unknown): number {
  if (v === undefined) return 30;
  const n = typeof v === 'string' && /^[0-9]+(\.[0-9]+)?$/.test(v) ? Number(v) : NaN;
  if (!(n > 0)) throw new UsageError('--timeout must be a positive number of minutes');
  return n;
}

/** `factory run <change-id>` or `factory run --issue <n>`, options --harness, --keep, --repo. */
export async function runCmd(argv: string[]): Promise<number> {
  const { values: v, positional } = parseWithPositional(argv, {
    issue: { type: 'string' },
    harness: { type: 'string' },
    model: { type: 'string' },
    keep: { type: 'boolean' },
    repo: { type: 'string' },
    timeout: { type: 'string' },
  });
  const timeoutMinutes = parseTimeout(v['timeout']);
  if (typeof v['model'] === 'string' && !modelId.safeParse(v['model']).success) throw new UsageError('--model must be a model id of letters, digits and . _ : / - starting with a letter or digit (128 at most)');
  let changeId: string;
  if (typeof v['issue'] === 'string') {
    if (positional !== undefined) throw new UsageError('give either a change id or --issue, not both');
    if (!/^[1-9][0-9]*$/.test(v['issue'])) throw new UsageError('--issue must be a positive integer');
    changeId = `issue-${v['issue']}`;
  } else {
    if (positional === undefined) throw new UsageError('usage: factory run <change-id> | --issue <n> [--harness <id>] [--model <id>] [--keep] [--timeout <minutes>] [--repo <owner/name>]');
    changeId = positional;
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(changeId) || changeId.endsWith('.lock') || changeId.includes('..')) throw new UsageError(`invalid change id "${changeId}"`);
  const repo = resolveRepo(typeof v['repo'] === 'string' ? v['repo'] : null, await gitRunner(process.cwd())(['remote', 'get-url', 'origin']).catch(() => ''));
  let gh: GhCliClient;
  try {
    gh = new GhCliClient(spawnRunner, repo);
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  return runLocal(
    {
      changeId, repo, cwd: process.cwd(), keep: v['keep'] === true, timeoutMinutes, selfPath: selfPath(),
      ...(typeof v['harness'] === 'string' ? { harness: v['harness'] } : {}),
      ...(typeof v['model'] === 'string' ? { model: v['model'] } : {}),
    },
    { gh },
  );
}
