import type { Harness } from '../config/schema.js';
import { claudeCodeAdapter } from './claude-code.js';
import { copilotAdapter } from './copilot.js';
import { opencodeAdapter } from './opencode.js';
import type { HarnessAdapter } from './types.js';

export * from './types.js';
export { loadCoreBundle } from './bundle.js';

/**
 * Harnesses with an adapter. Cursor is DEFERRED by owner decision (official docs unreachable; see
 * docs/harness-research/cursor.md), so `getAdapter('cursor')` refuses. test/conformance.test.ts runs every shared
 * guarantee over this list.
 */
export const IMPLEMENTED_HARNESSES = ['claude-code', 'copilot', 'opencode'] as const satisfies readonly Harness[];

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
