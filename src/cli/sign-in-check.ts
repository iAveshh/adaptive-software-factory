import { commandsFingerprint, signInFingerprint } from '../ci/sign-in.js';
import { Blocked, config, parse } from './context.js';

/**
 * Trusted, workflow only, before every agent run. `--fingerprint` is the sign-in the harness step was rendered with;
 * `model` / `agents` / `harness` is read from the default branch at run time. When they differ (or there is no fingerprint) the
 * agent would run with the installed model and credential while the evidence names the configured ones: refused.
 */
export async function signInCheckCmd(argv: string[]): Promise<number> {
  const v = parse(argv, { fingerprint: { type: 'string' }, commands: { type: 'string' } });
  const cfg = config(v);
  if (typeof v['commands'] === 'string') {
    if (v['commands'] !== commandsFingerprint(cfg)) {
      const m =
        'this workflow was not installed for the stack commands factory.yaml configures now (testCommand, buildCommand, ' +
        'installCommand or formatCommand, stack.tools, aiReview: on, e2e start, command, browser, secondLook or levelByTier, environments, network, clientCi, or ci.enabled), or the factory was updated since; ' +
        're-run the factory install and commit the workflow';
      throw new Blocked(m, [m]);
    }
    process.stdout.write('ok: the workflow was installed for the configured stack commands\n');
    return 0;
  }
  if (v['fingerprint'] !== signInFingerprint(cfg)) {
    const m =
      'this workflow was not installed for the sign-in factory.yaml configures now (model, agents or harness: harness, auth, ' +
      'model, version, baseUrl or secret name); re-run the factory install and commit the workflow';
    throw new Blocked(m, [m]);
  }
  process.stdout.write('ok: the workflow was installed for the configured sign-in\n');
  return 0;
}
