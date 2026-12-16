import type { Harness } from '../config/schema.js';
import { claudeCodeAdapter } from './claude-code.js';
import { copilotAdapter } from './copilot.js';
import { opencodeAdapter } from './opencode.js';
import type { CommandRunner } from '../github/client.js';
import type { HarnessAdapter } from './types.js';

export * from './types.js';
export { loadCoreBundle } from './bundle.js';

/**
 * Harnesses with an adapter. Cursor is DEFERRED by owner decision (official docs unreachable; see
 * docs/harness-research/cursor.md), so `getAdapter('cursor')` refuses. test/conformance.test.ts runs every shared
 * guarantee over this list.
 */
export const IMPLEMENTED_HARNESSES = ['claude-code', 'copilot', 'opencode'] as const satisfies readonly Harness[];

/**
 * Harnesses whose adapter has the reviewer allowance (`HeadlessOpts.reviewer`). OpenCode has none: its support is being
 * removed (owner decision), and its adapter would ignore `reviewer` and give the builder's allowance. Copilot has none:
 * it documents no path-scoped read deny, so its reviewer could read /proc/self/environ (the credential).
 */
export const REVIEWER_HARNESSES = ['claude-code'] as const satisfies readonly Harness[];

/** Whether the reviewer's HTTP tool use can be limited to the `ready` host (needed for `aiReview.e2e.use: [api]`). */
export function reviewerCanLimitHttp(h: Harness): boolean {
  return (REVIEWER_HARNESSES as readonly Harness[]).includes(h);
}

export function getAdapter(id: Harness): HarnessAdapter {
  if (id === 'claude-code') return claudeCodeAdapter;
  if (id === 'copilot') return copilotAdapter;
  if (id === 'opencode') return opencodeAdapter;
  throw new Error(`adapter not implemented: ${id}`);
}

function parse(v: string): [number, number, number] {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(v);
  if (!m) throw new Error(`invalid version: ${JSON.stringify(v)}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function compareVersions(a: string, b: string): -1 | 0 | 1 {
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i]! !== pb[i]!) return pa[i]! > pb[i]! ? 1 : -1;
  }
  return 0;
}

const VERSION_ARGS: Record<string, string[]> = { 'claude-code': ['--version'], copilot: ['version'], opencode: ['--version'] };

/** Runs the harness's own version command; ok when it is at least `minVersion` (any successful run when there is none). */
export async function localVersionOk(adapter: HarnessAdapter, run: CommandRunner): Promise<{ ok: boolean; found: string | null }> {
  let r: { stdout: string; exitCode: number };
  try {
    r = await run(adapter.id === 'claude-code' ? 'claude' : adapter.id, VERSION_ARGS[adapter.id] ?? ['--version']);
  } catch {
    return { ok: false, found: null };
  }
  const found = /\d+\.\d+\.\d+/.exec(r.stdout)?.[0] ?? null;
  if (r.exitCode !== 0) return { ok: false, found };
  if (adapter.minVersion === null) return { ok: true, found };
  return { ok: found !== null && compareVersions(found, adapter.minVersion) >= 0, found };
}
