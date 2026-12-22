// Renders the shipped trusted steps for rows N15 and N20 to N26 (the app under AI review): `tsx acceptance/scratch/gen-app-review.ts <out dir>`.
// config.sh, setup.sh, deps.sh: the steps as they are (config without the last check, which compares the render with the
// installed workflow; the scratch workflow is no install). prelude.sh: the shared prelude of a render with the limit on, plus the
// AI review functions of the run step (prelude-cmd.sh: with an e2e command). tools.sh: the reviewer's browser.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG_SCRIPT, PRELUDE_CORE, REVIEW_TOOLS_SCRIPT, depsScript, netSetupScript, runHarnessScript } from '../../src/ci/script.js';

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
writeFileSync(join(out, 'deps.sh'), depsScript('', true));
for (const [name, command] of [['prelude.sh', false], ['prelude-cmd.sh', true]] as const) {
  writeFileSync(join(out, name), `${setup.slice(0, -'net_setup\n'.length)}${cut(run(command), 'REVIEW_TREE=""\n', 'run_harness() {')}`);
}
writeFileSync(join(out, 'tools.sh'), REVIEW_TOOLS_SCRIPT);
writeFileSync(join(out, 'factory-prelude.sh'), PRELUDE_CORE);
