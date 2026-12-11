import { createHash } from 'node:crypto';
import { agentSecretName, type FactoryConfig } from '../config/schema.js';

/**
 * What the workflow fixes at install from `agents[0]`: the harness step's env and secret, `--model`, the base URL and
 * the version pin. The factory reads factory.yaml again at run time (and records that in meta.json), so the render
 * puts this fingerprint into every harness step and `sign-in-check` compares it before the agent starts. It covers the
 * secret's NAME only, never a value. The legacy `harness` / `harnessVersion` form is already normalised into
 * `agents` by the schema.
 */
export function signInFingerprint(config: FactoryConfig): string {
  const a = config.agents[0]!;
  const parts = [a.harness, a.auth, a.model ?? null, a.version ?? null, a.baseUrl ?? null, agentSecretName(a)];
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}
