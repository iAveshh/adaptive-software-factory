// replay_on, executed with a stub fgit.
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { KEEP_UNPUSHED } from '../src/ci/script.js';

describe('replay_on', () => {
  it('fails when the commits cannot be listed, instead of returning the tip unchanged', () => {
    const fn = KEEP_UNPUSHED.slice(KEEP_UNPUSHED.indexOf('replay_on() {'), KEEP_UNPUSHED.indexOf('keep_unpushed() {'));
    const r = spawnSync('bash', ['-c', `set -euo pipefail\nfgit() { return 1; }\n${fn}\nif new="$(replay_on fork tip head)"; then echo "kept $new"; else echo refused; fi`], { encoding: 'utf8' });
    expect(r.stdout.trim(), r.stderr).toBe('refused');
  });
});
