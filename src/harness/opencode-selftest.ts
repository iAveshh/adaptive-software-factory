import { spawn } from 'node:child_process';
import { stackCommandPrefixes } from '../ci/prefixes.js';
import type { FactoryConfig } from '../config/schema.js';
import { LOCAL_DENY, opencodeConfig, opencodeLocalConfig } from './opencode.js';

/**
 * The OpenCode config self-test (defect D7). OpenCode 2.5.1 ignores an unknown key or action and drops a malformed rule
 * with a WARN that only `--print-logs` shows, so a typo in the generated config would remove the deny-all posture without
 * failing the run. Before an OpenCode agent runs, `opencode debug config` must show every rule the factory generated, in
 * the same order, as one block with only denies after it, and print no WARN or ERROR line; otherwise the run stops
 * before the agent starts.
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

/** The index after the last place `want` appears in `got` as one unbroken block, or -1. */
function blockEnd(want: Rule[], got: unknown[]): number {
  for (let i = got.length - want.length; i >= 0; i--) if (want.every((w, k) => same(w, got[i + k]))) return i + want.length;
  return -1;
}

/** A log line for the Actions log: workflow commands and control characters blanked, cut to 300 characters. */
const logLine = (l: string): string => l.replace(/::|##\[|[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 300);

/** Install hint, for a committed opencode.json or a workflow older than this factory. */
export const REINSTALL_HINT = 'if the factory or factory.yaml changed since the install, re-run the factory install (node dist/factory.mjs install, see docs/onboarding.md) and commit the result';

/**
 * What is wrong with the output of `opencode debug config`. Each expected set must be loaded as one block (a file is
 * loaded whole), in order; rules before it are overridden by its leading deny-all, and after it only a deny may follow
 * (last match wins, so a later allow or ask would loosen it). Any WARN or ERROR line fails. `problems` never holds
 * OpenCode's own text: its log lines are in `logs`, for the Actions log only.
 */
export function checkOpencodeConfig(expected: RuleSet[], stdout: string, stderr: string): { problems: string[]; logs: string[] } {
  const problems: string[] = [];
  const { json, logs: other } = split(stdout);
  const logs = [...other, ...stderr.split(/\r?\n/)].filter((l) => /\b(WARN|ERROR)\b/.test(l)).map(logLine);
  if (logs.length > 0) problems.push(`OpenCode logged ${logs.length} warning or error line${logs.length === 1 ? '' : 's'} while loading its config (the lines are in the log above)`);
  let loaded: Record<string, unknown> | null = null;
  try {
    const v: unknown = json === null ? null : JSON.parse(json);
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) loaded = v as Record<string, unknown>;
  } catch {
    loaded = null;
  }
  if (loaded === null) return { problems: [...problems, 'the output of opencode debug config holds no config object'], logs };
  for (const key of ['permissions', 'policies'] as const) {
    const got = loaded[key];
    if (!Array.isArray(got)) {
      problems.push(`the loaded config has no ${key} list`);
      continue;
    }
    for (const set of expected) {
      const m = missing(set[key], got);
      if (m !== null) {
        problems.push(`OpenCode did not load the ${key} rule ${JSON.stringify(m)} of ${set.name} (or not in its order)`);
        continue;
      }
      const end = blockEnd(set[key], got);
      if (end < 0) {
        problems.push(`the ${key} of ${set.name} were not loaded as one block (other rules sit between them)`);
        continue;
      }
      const loose = got.slice(end).find((r) => (r as Partial<Rule> | null)?.effect !== 'deny');
      if (loose !== undefined) problems.push(`a ${key} rule after ${set.name} is not a deny: ${JSON.stringify(loose).slice(0, 200)}`);
    }
  }
  return { problems, logs };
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

/** Runs `opencode debug config` with the run's env and checks it; no problems: the agent may run. */
export async function opencodeSelftest(expected: RuleSet[], o: { cwd: string; env: NodeJS.ProcessEnv; spawn?: SelftestSpawn }): Promise<{ problems: string[]; logs: string[] }> {
  const env = { ...o.env, OPENCODE_DISABLE_FREE_MODELS: '1', OPENCODE_DISABLE_MODELS_FETCH: '1' };
  const r = await (o.spawn ?? spawnCollect)('opencode', OPENCODE_SELFTEST_ARGS, { cwd: o.cwd, env });
  const out = checkOpencodeConfig(expected, r.stdout, r.stderr);
  if (r.exitCode !== 0) out.problems.unshift(`opencode debug config failed (exit ${r.exitCode})`);
  return out;
}
