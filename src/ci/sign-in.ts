import { createHash } from 'node:crypto';
import { agentSecretName, hasCiAgent, type FactoryConfig } from '../config/schema.js';

/**
 * What the workflow fixes at install from `agents[0]`: the harness step's env and secret, `--model`, the base URL and
 * the version pin. The factory reads factory.yaml again at run time (and records that in meta.json), so the render
 * puts this fingerprint into every harness step and `sign-in-check` compares it before the agent starts. It covers the
 * secret's NAME only, never a value. The legacy `harness` / `harnessVersion` form is already normalised into
 * `agents` by the schema. With no CI agent (`agents: []`) it is the hash of `["none"]`.
 */
export function signInFingerprint(config: FactoryConfig): string {
  if (!hasCiAgent(config)) return createHash('sha256').update(JSON.stringify(['none'])).digest('hex');
  const a = config.agents[0]!;
  const parts = [a.harness, a.auth, a.model ?? null, a.version ?? null, a.baseUrl ?? null, agentSecretName(a)];
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

/**
 * The stack commands are also fixed at install: the deps step, the agent's allow list, its prompt and the format step
 * are rendered with them. Editing factory.yaml without re-installing ran the old ones, so the config step compares this first.
 */
export function commandsFingerprint(config: FactoryConfig): string {
  const { testCommand, buildCommand, installCommand, formatCommand } = config.stack;
  // formatCommand only when set: the workflow renders the format step (and its prompt note) for it, and an install
  // without it keeps the fingerprint it had before the field existed.
  const parts = [testCommand, buildCommand ?? null, installCommand ?? null, ...(formatCommand === undefined ? [] : [formatCommand])];
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}
