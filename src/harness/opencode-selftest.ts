import { spawn } from 'node:child_process';
import { stackCommandPrefixes } from '../ci/prefixes.js';
import type { FactoryConfig } from '../config/schema.js';
import { LOCAL_DENY, opencodeConfig, opencodeLocalConfig } from './opencode.js';

/**
 * The OpenCode config self-test (defect D7). OpenCode 2.5.1 ignores an unknown key or action and drops a malformed rule
 * with a WARN that only `--print-logs` shows, so a typo in the generated config would remove the deny-all posture without
 * failing the run. Before an OpenCode agent runs, `opencode debug config` must show every rule the factory generated, in
 * the same order, and print no WARN or ERROR line; otherwise the run stops before the agent starts.
 * UNVERIFIED(oc-selftest-output): the output shape is assumed (the resolved config as one JSON object with `permissions`
 * and `policies` arrays of `{action, resource, effect}`, logs as lines outside it). Any other shape fails closed.
 */
export const OPENCODE_SELFTEST_ARGS = ['debug', 'config', '--standalone', '--print-logs', '--log-level', 'warn'];

type Rule = { action: string; resource: string; effect: string };
export interface RuleSet { name: string; permissions: Rule[]; policies: Rule[] }

/** The rules the factory generated for this run: CI reads the managed config; a local run adds its push denies. */
export function expectedRuleSets(config: FactoryConfig, local: boolean): RuleSet[] {
  const prefixes = stackCommandPrefixes(config);
  const entry = config.agents[0];
  const installed = entry?.harness === 'opencode' ? opencodeConfig(entry, prefixes) : opencodeLocalConfig(prefixes);
  const sets: RuleSet[] = [{ name: 'opencode.json', permissions: installed['permissions'] as Rule[], policies: installed['policies'] as Rule[] }];
  if (local) sets.push({ name: 'the local push denies', ...LOCAL_DENY });
  return sets;
}

/** The loaded config and the log lines: the JSON object runs from the first line that starts with `{` to the last `}` line. */
function split(stdout: string): { json: string | null; logs: string[] } {
  const lines = stdout.split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith('{'));
  let end = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i]!.startsWith('}')) { end = i; break; }
  if (start < 0 || end < start) return { json: null, logs: lines };
  return { json: lines.slice(start, end + 1).join('\n'), logs: [...lines.slice(0, start), ...lines.slice(end + 1)] };
}

const same = (a: Rule, b: unknown): boolean => {
  const r = b as Partial<Rule> | null;
  return r !== null && typeof r === 'object' && r.action === a.action && r.resource === a.resource && r.effect === a.effect;
};

/** The first rule of `want` that is not in `got` in order (other rules may come between), or null. */
function missing(want: Rule[], got: unknown[]): Rule | null {
  let j = 0;
  for (const w of want) {
    while (j < got.length && !same(w, got[j])) j++;
    if (j === got.length) return w;
    j++;
  }
  return null;
}

/** What is wrong with the output of `opencode debug config`; empty when every expected rule is loaded and no WARN shows. */
export function checkOpencodeConfig(expected: RuleSet[], stdout: string, stderr: string): string[] {
  const problems: string[] = [];
  const { json, logs } = split(stdout);
  for (const l of [...logs, ...stderr.split(/\r?\n/)]) {
    if (/\b(WARN|ERROR)\b/.test(l)) problems.push(`OpenCode logged a warning while loading its config: ${l.trim().slice(0, 300)}`);
  }
  let loaded: Record<string, unknown> | null = null;
  try {
    const v: unknown = json === null ? null : JSON.parse(json);
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) loaded = v as Record<string, unknown>;
  } catch {
    loaded = null;
  }
  if (loaded === null) return [...problems, 'the output of opencode debug config holds no config object'];
  for (const key of ['permissions', 'policies'] as const) {
    const got = loaded[key];
    if (!Array.isArray(got)) {
      problems.push(`the loaded config has no ${key} list`);
      continue;
    }
    for (const set of expected) {
      const m = missing(set[key], got);
      if (m !== null) problems.push(`OpenCode did not load the ${key} rule ${JSON.stringify(m)} of ${set.name} (or not in its order)`);
    }
  }
  return problems;
}

export type SelftestSpawn = (cmd: string, args: string[], o: { cwd: string; env: NodeJS.ProcessEnv }) => Promise<{ exitCode: number; stdout: string; stderr: string }>;

/** Runs a command and collects both streams; a start failure is exit code 127. */
export const spawnCollect: SelftestSpawn = (cmd, args, o) =>
  new Promise((resolve) => {
    const p = spawn(cmd, args, { cwd: o.cwd, env: o.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d: Buffer) => (stdout += d.toString('utf8')));
    p.stderr.on('data', (d: Buffer) => (stderr += d.toString('utf8')));
    p.on('error', (e) => resolve({ exitCode: 127, stdout, stderr: stderr + String(e) }));
    p.on('close', (code) => resolve({ exitCode: code ?? 1, stdout, stderr }));
  });

/** Runs `opencode debug config` with the run's env and checks it; returns the problems (empty: the agent may run). */
export async function opencodeSelftest(expected: RuleSet[], o: { cwd: string; env: NodeJS.ProcessEnv; spawn?: SelftestSpawn }): Promise<string[]> {
  const env = { ...o.env, OPENCODE_DISABLE_FREE_MODELS: '1', OPENCODE_DISABLE_MODELS_FETCH: '1' };
  const r = await (o.spawn ?? spawnCollect)('opencode', OPENCODE_SELFTEST_ARGS, { cwd: o.cwd, env });
  const problems = checkOpencodeConfig(expected, r.stdout, r.stderr);
  if (r.exitCode !== 0) problems.unshift(`opencode debug config failed (exit ${r.exitCode})`);
  return problems;
}
