// The paid-pass guard of the review bench (moved out of record.ts; record.ts re-exports reviewBinFor and ReviewBin).
// A paid pass runs the real claude, so it is allowed only when the real binary is a usable file and the agent cannot
// read the answer keys: it runs as another account and a probe proved it, or the person said so (REVIEW_BENCH_SAME_USER_OK=1).
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { agentAccount, agentSpawn, runProbe, type AgentAccount, type ProbeResult } from './isolation.js';

export type ReviewBin =
  | { kind: 'stub' }
  | { kind: 'real'; bin: string; credential: 'ANTHROPIC_API_KEY' | 'CLAUDE_CODE_OAUTH_TOKEN'; ceilingUsd: number; model: string };

/**
 * Exactly one of the stub (BENCH_STUB=1) and the paid real binary. A paid pass also needs a ceiling above 0, a model, and
 * exactly one of the two model credentials in the environment. The texts name variables, never values.
 */
export function reviewBinFor(env: Record<string, string | undefined>): ReviewBin {
  const real = env['REVIEW_BENCH_REAL_CLAUDE'] ?? '';
  const stubWanted = env['BENCH_STUB'] === '1';
  if (real && stubWanted) throw new Error('review bench: both REVIEW_BENCH_REAL_CLAUDE and BENCH_STUB=1 are set; pick one');
  if (!real) {
    if (stubWanted) return { kind: 'stub' };
    throw new Error('review bench: REVIEW_BENCH_REAL_CLAUDE is not set (the path of the real claude); for a run with the fake reviewer set BENCH_STUB=1');
  }
  if (!isAbsolute(real)) throw new Error('review bench: REVIEW_BENCH_REAL_CLAUDE must be an absolute path');
  if (env['REVIEW_BENCH_PAID'] !== '1') throw new Error('review bench: a pass with the real claude needs REVIEW_BENCH_PAID=1');
  const ceilingText = env['REVIEW_BENCH_CEILING_USD'] ?? '';
  const ceilingUsd = Number(ceilingText);
  if (ceilingText === '' || !Number.isFinite(ceilingUsd) || !(ceilingUsd > 0)) throw new Error('review bench: a paid pass needs REVIEW_BENCH_CEILING_USD above 0');
  const model = env['REVIEW_BENCH_MODEL'] ?? '';
  if (model === '') throw new Error('review bench: a paid pass needs REVIEW_BENCH_MODEL');
  const have = (['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'] as const).filter((k) => (env[k] ?? '') !== '');
  if (have.length !== 1) throw new Error(`review bench: a paid pass needs exactly one of ANTHROPIC_API_KEY and CLAUDE_CODE_OAUTH_TOKEN in the environment (${have.length === 0 ? 'neither is set' : 'both are set'})`);
  return { kind: 'real', bin: real, credential: have[0]!, ceilingUsd, model };
}


/**
 * (L4) REVIEW_BENCH_REAL_CLAUDE after its symlinks are resolved: an existing regular file the runner can execute and, when
 * the agent has an account of its own, that account can execute (checked as that account). Returns the resolved path,
 * which the pass then uses (a link swapped later does not change what runs).
 */
export function checkRealClaude(bin: string, account: AgentAccount | null = null): string {
  if (!isAbsolute(bin)) throw new Error('review bench: REVIEW_BENCH_REAL_CLAUDE must be an absolute path');
  let real: string;
  try {
    real = realpathSync(bin);
  } catch {
    throw new Error(`review bench: REVIEW_BENCH_REAL_CLAUDE ${bin} does not exist`);
  }
  if (!statSync(real).isFile()) throw new Error(`review bench: REVIEW_BENCH_REAL_CLAUDE ${bin} is not a regular file (it resolves to ${real})`);
  try {
    accessSync(real, constants.X_OK);
  } catch {
    throw new Error(`review bench: REVIEW_BENCH_REAL_CLAUDE ${real} is not executable`);
  }
  if (account !== null) {
    const r = agentSpawn(account, '/usr/bin/test', ['-f', real, '-a', '-x', real], { env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`review bench: the agent account ${account.name} cannot execute REVIEW_BENCH_REAL_CLAUDE ${real}`);
  }
  return real;
}

/**
 * (M-C) REVIEW_BENCH_NODE: the node binary the agent runs (its PATH folder, the wrapper's and the run-group's `node`). Not set: the
 * runner's own. An existing regular executable file with an absolute path, which the agent's account can execute too.
 * The folder holds only `node` when ci.sh made it: the real claude is not on the agent's PATH (L-1: it can still be called by its
 * absolute path, which the 20-minute kill, the kill of the account's processes and the credential's own spend limit bound).
 */
export function nodeFor(env: Record<string, string | undefined>, account: AgentAccount | null = null): string {
  const given = env['REVIEW_BENCH_NODE'] ?? '';
  if (given === '') return process.execPath;
  if (!isAbsolute(given)) throw new Error('review bench: REVIEW_BENCH_NODE must be an absolute path');
  let real: string;
  try {
    real = realpathSync(given);
  } catch {
    throw new Error(`review bench: REVIEW_BENCH_NODE ${given} does not exist`);
  }
  if (!statSync(real).isFile()) throw new Error(`review bench: REVIEW_BENCH_NODE ${given} is not a regular file`);
  try {
    accessSync(real, constants.X_OK);
  } catch {
    throw new Error(`review bench: REVIEW_BENCH_NODE ${real} is not executable`);
  }
  if (account !== null) {
    const r = agentSpawn(account, '/usr/bin/test', ['-f', real, '-a', '-x', real], { env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`review bench: the agent account ${account.name} cannot execute REVIEW_BENCH_NODE ${real}`);
  }
  return given; // the path as given: its folder is the agent's PATH entry; the probe resolves links itself
}

export interface Isolation { account: AgentAccount | null; probe: ProbeResult | null; sameUser: boolean; /** (M4) the account is the bench's alone: its processes are killed after each run */ dedicated: boolean }

/**
 * (H4) The agent account and the proof. REVIEW_BENCH_AGENT_USER set: the account is checked, the probe runs, and a probe that
 * reads any of the paths refuses the pass (in every mode). Not set: a paid pass is refused unless REVIEW_BENCH_SAME_USER_OK=1;
 * a stub pass runs as before. `bin` is the result of reviewBinFor.
 */
export function establishIsolation(env: Record<string, string | undefined>, bin: ReviewBin, o: { binDir: string; paths: string[]; control: string; tools?: string[]; node?: string; hidden?: string[]; trustedPath?: readonly string[] }): Isolation {
  const user = env['REVIEW_BENCH_AGENT_USER'] ?? '';
  if (user === '') {
    if (bin.kind === 'real' && env['REVIEW_BENCH_SAME_USER_OK'] !== '1') {
      throw new Error('review bench: a paid pass needs REVIEW_BENCH_AGENT_USER (an account the agent runs as, which cannot read the answer keys), or REVIEW_BENCH_SAME_USER_OK=1 to run as the runner\'s own account; the keys are then readable by the agent');
    }
    return { account: null, probe: null, sameUser: bin.kind === 'real', dedicated: false };
  }
  // (M4) Without the switch nothing kills the processes an agent leaves behind (killing every process of a shared account
  // would hit other work), so a paid pass does not run: name a dedicated account, or choose the runner's own account.
  const dedicated = env['REVIEW_BENCH_AGENT_USER_DEDICATED'] === '1';
  if (bin.kind === 'real' && !dedicated) {
    throw new Error('review bench: a paid pass needs REVIEW_BENCH_AGENT_USER_DEDICATED=1 (the account is used by the bench alone, so every process of it is killed after each run), or REVIEW_BENCH_SAME_USER_OK=1 without an agent account; an agent could leave a process that holds the credential into the next run');
  }
  const account = agentAccount(user);
  const probe = runProbe(account, o);
  if (!probe.ok) throw new Error(`review bench: the isolation probe failed, no run started: ${probe.problem ?? 'unknown'}`);
  return { account, probe, sameUser: false, dedicated };
}

/** What `bench:review:probe` runs: the real claude check when one is named, and the isolation probe. No pass, no model, no cost. */
export function dryCheck(env: Record<string, string | undefined>, o: { binDir: string; paths: string[]; control: string; tools?: string[]; node?: string; hidden?: string[]; trustedPath?: readonly string[] }): string[] {
  const lines: string[] = [];
  const user = env['REVIEW_BENCH_AGENT_USER'] ?? '';
  const account = user === '' ? null : agentAccount(user);
  const real = env['REVIEW_BENCH_REAL_CLAUDE'] ?? '';
  if (real !== '') lines.push(`real claude: ${checkRealClaude(real, account)} (a regular file${account === null ? '' : `, ${account.name} can execute it`})`);
  else lines.push('real claude: REVIEW_BENCH_REAL_CLAUDE is not set (not needed for the probe)');
  if (account === null) {
    lines.push(env['REVIEW_BENCH_SAME_USER_OK'] === '1' ? 'isolation: none (REVIEW_BENCH_SAME_USER_OK=1): a paid pass would carry the warning that keys were readable by the agent\'s account' : 'isolation: REVIEW_BENCH_AGENT_USER is not set: a paid pass would be refused');
    return lines;
  }
  lines.push(env['REVIEW_BENCH_AGENT_USER_DEDICATED'] === '1' ? `dedicated: yes, every process of ${account.name} is killed after each run` : `dedicated: no (REVIEW_BENCH_AGENT_USER_DEDICATED is not 1): a paid pass would be refused`);
  const probe = runProbe(account, { ...o, tools: [...(o.tools ?? []), ...(real === '' ? [] : [real])] });
  lines.push(`isolation: account ${account.name} (${account.mode}), uid ${probe.uid ?? '?'}: ${probe.ok ? 'PASSED, none of the probed paths can be read and none of the tools can be written' : `FAILED: ${probe.problem ?? 'unknown'}`}`);
  for (const p of probe.checked) lines.push(`  probed ${p}`);
  for (const p of probe.tools) lines.push(`  tool (it and every folder above it must not be writable) ${p}`);
  return lines;
}

