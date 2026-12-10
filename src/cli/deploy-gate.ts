import { Blocked, config, parse } from './context.js';
import { ghClient } from './stage.js';

/**
 * Trusted, workflow only. In `deploy.approval: environment` mode the deploy approval IS the environment's required
 * reviewers; GitHub runs an environment without them (or one it just created) with no approval at all, so the deploy is
 * refused then, and whenever the rules cannot be read. Label mode has its own approval gate and passes.
 */
export async function deployGateCmd(argv: string[]): Promise<number> {
  const v = parse(argv, { repo: { type: 'string' } });
  const cfg = config(v);
  if (cfg.deploy.approval === 'label') {
    process.stdout.write('ok: the deploy is approved by label\n');
    return 0;
  }
  const name = cfg.deploy.environment;
  const wayOut = 'add required reviewers to it, or set deploy.approval: label in factory.yaml';
  let gated: boolean;
  try {
    gated = await ghClient(v).environmentHasReviewers(name);
  } catch (e) {
    const m = `could not read the protection rules of environment "${name}"; ${wayOut}`;
    throw new Blocked(m, [m, (e as Error).message]);
  }
  if (!gated) {
    const m = `environment "${name}" has no required reviewers, so nothing would approve the deploy; ${wayOut}`;
    throw new Blocked(m, [m]);
  }
  process.stdout.write(`ok: environment "${name}" has required reviewers\n`);
  return 0;
}
