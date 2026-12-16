import { expectedRuleSets, opencodeSelftest } from '../harness/opencode-selftest.js';
import { Blocked, config, parse } from './context.js';

/**
 * Trusted, workflow only, in the harness setup after the managed config is written: `opencode debug config` must load
 * every rule the factory generated and log no WARN (defect D7). Fails closed, so the agent never starts otherwise.
 */
export async function opencodeSelftestCmd(argv: string[]): Promise<number> {
  const cfg = config(parse(argv, {}));
  const problems = await opencodeSelftest(expectedRuleSets(cfg, false), { cwd: process.cwd(), env: process.env });
  if (problems.length > 0) throw new Blocked(`the OpenCode config self-test failed: ${problems[0]}`, ['the OpenCode config self-test failed; the agent was not run:', ...problems]);
  process.stdout.write('ok: OpenCode loaded every generated rule without a warning\n');
  return 0;
}
