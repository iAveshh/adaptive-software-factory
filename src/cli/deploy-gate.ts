import { Blocked, config, parse } from './context.js';
import { ghClient } from './stage.js';

/**
 * Trusted, workflow only. In `deploy.approval: environment` mode the deploy approval IS the environment's required
 * reviewers; GitHub runs an environment without them (or one it just created) with no approval at all, so the deploy is
 * refused then, and whenever the rules cannot be read. Label mode has its own approval gate and passes.
 *
 * `--environment` is the environment the deploy job RUNS in, fixed when the workflow was rendered; `deploy.environment`
 * is read at run time. They must be equal (in both modes), or the rules checked here are not the ones that apply.
 * `deploy.approval` is not split like this: only the job deploy-check is rendered from it, which changes no approval.
 */
export async function deployGateCmd(argv: string[]): Promise<number> {
  const v = parse(argv, { repo: { type: 'string' }, environment: { type: 'string' } });
  const cfg = config(v);
  const name = cfg.deploy.environment;
  if (v['environment'] !== name) {
    const m =
      `the deploy job does not run in the configured environment "${name}" (it runs in ` +
      `${JSON.stringify(v['environment'] ?? '')}); re-run the zforge install and commit the workflow`;
    throw new Blocked(m, [m]);
  }
  if (cfg.deploy.approval === 'label') {
    process.stdout.write('ok: the deploy is approved by label\n');
    return 0;
  }
  const wayOut = 'add required reviewers to it, or set deploy.approval: label in zforge.yaml';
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
