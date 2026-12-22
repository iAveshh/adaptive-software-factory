// Renders the shipped trusted steps for rows N15 and N20 to N27 (the app under AI review): `tsx acceptance/scratch/gen-app-review.ts <out dir>`.
// config.sh, setup.sh, deps.sh: the steps as they are (config without the last check, which compares the render with the
// installed workflow; the scratch workflow is no install). prelude.sh: the shared prelude of a render with the limit on, plus the
// AI review functions of the run step (prelude-cmd.sh: with an e2e command). tools.sh: the reviewer's browser.
// stack-tools.sh: the step after the setup actions of `stack.tools` (node). setup-timed.sh: setup.sh, net_lock_tools timed.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG_SCRIPT, PRELUDE_CORE, REVIEW_TOOLS_SCRIPT, depsScript, netSetupScript, runHarnessScript, stackToolsScript } from '../../src/ci/script.js';

const out = process.argv[2]!;
mkdirSync(out, { recursive: true });
const cut = (s: string, from: string, to: string): string => {
  const a = from === '' ? 0 : s.indexOf(from);
  const b = s.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error(`not found: ${from} .. ${to}`);
  return s.slice(a, b);
};
const setup = netSetupScript();
if (!setup.endsWith('\nnet_setup\n')) throw new Error('the set-up step changed');
const run = (e2eCommand: boolean): string => runHarnessScript('false', '', null, [], 'agent', false, { harness: 'claude-code', e2eStart: true, e2eCommand }, [], false, true);
writeFileSync(join(out, 'config.sh'), cut(CONFIG_SCRIPT, '', '# Before anything installs or runs: the workflow must'));
writeFileSync(join(out, 'setup.sh'), setup);
writeFileSync(join(out, 'stack-tools.sh'), stackToolsScript({ node: '20' }));
const call = '  net_lock_tools || return 1\n';
if (setup.split(call).length !== 2) throw new Error('net_lock_tools is not called once');
writeFileSync(join(out, 'setup-timed.sh'), setup.replace(call, () => `  local fxt; fxt=$(date +%s%N)\n${call}  echo "net_lock_tools took $(( ($(date +%s%N) - fxt) / 1000000 )) ms"\n`));
writeFileSync(join(out, 'deps.sh'), depsScript('', true));
for (const [name, command] of [['prelude.sh', false], ['prelude-cmd.sh', true]] as const) {
  writeFileSync(join(out, name), `${setup.slice(0, -'net_setup\n'.length)}${cut(run(command), 'REVIEW_TREE=""\n', 'run_harness() {')}`);
}
writeFileSync(join(out, 'tools.sh'), REVIEW_TOOLS_SCRIPT);
writeFileSync(join(out, 'factory-prelude.sh'), PRELUDE_CORE);
