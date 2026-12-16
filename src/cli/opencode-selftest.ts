import { expectedRuleSets, opencodeSelftest, REINSTALL_HINT } from '../harness/opencode-selftest.js';
import { Blocked, config, parse } from './context.js';

/**
 * Trusted, workflow only, in the harness setup after the managed config is written: `opencode debug config` must load
 * every rule the factory generated and log no WARN (defect D7). Fails closed, so the agent never starts otherwise.
 * OpenCode's log lines go to stderr (the Actions log) only, apart from the problems, which carry no OpenCode text.
 */
export async function opencodeSelftestCmd(argv: string[]): Promise<number> {
  const cfg = config(parse(argv, {}));
  const { problems, logs } = await opencodeSelftest(expectedRuleSets(cfg, false), { cwd: process.cwd(), env: process.env });
  for (const l of logs) process.stderr.write(`opencode log: ${l}\n`);
  if (problems.length > 0) {
    throw new Blocked(`the OpenCode config self-test failed: ${problems[0]}`, ['the OpenCode config self-test failed; the agent was not run:', ...problems, REINSTALL_HINT]);
  }
  process.stdout.write('ok: OpenCode loaded every generated rule without a warning\n');
  return 0;
}
