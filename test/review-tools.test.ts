// The step that installs the reviewer's browser, executed with a stub npm: each part has a time limit.
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REVIEW_TOOLS_SCRIPT } from '../src/ci/script.js';

/** The script with every time limit set to one second, run with a stub npm that installs a stub playwright doing `browser`. */
function install(browser: string): { rc: number | null; out: string; tries: number; tools: boolean } {
  const dir = mkdtempSync(join(tmpdir(), 'rt-'));
  try {
    mkdirSync(join(dir, 'bin'));
    const bin = join(dir, 'factory-tools', 'node_modules', '.bin');
    writeFileSync(join(dir, 'bin', 'npm'), `#!/bin/bash\nmkdir -p '${bin}'\nprintf '#!/bin/bash\\necho x >> "${dir}/tries"\\n%s\\n' '${browser}' > '${bin}/playwright'\nchmod +x '${bin}/playwright'\n`, { mode: 0o755 });
    const script = REVIEW_TOOLS_SCRIPT.replace(/timeout -k \d+ \d+ /g, 'timeout -k 1 1 ');
    const r = spawnSync('bash', ['-c', script], { env: { PATH: `${join(dir, 'bin')}:/usr/bin:/bin`, RUNNER_TEMP: dir }, encoding: 'utf8', timeout: 60_000 });
    const tries = existsSync(join(dir, 'tries')) ? readFileSync(join(dir, 'tries'), 'utf8').split('\n').filter(Boolean).length : 0;
    return { rc: r.status, out: r.stdout + r.stderr, tries, tools: existsSync(join(dir, 'factory-tools')) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('review-tools', () => {
  it('limits both downloads in time', () => {
    expect(REVIEW_TOOLS_SCRIPT.match(/timeout -k \d+ \d+ /g)).toHaveLength(2);
  });

  it('a browser install that hangs is stopped, tried once more, and then warned about; the step goes on', () => {
    const r = install('sleep 30');
    expect(r.rc, r.out).toBe(0);
    expect(r.tries).toBe(2);
    expect(r.tools).toBe(false);
    expect(r.out).toContain('::warning::');
    expect(r.out).toContain('time limit');
  });

  it('an install that works runs once and stays', () => {
    const r = install('exit 0');
    expect(r.rc, r.out).toBe(0);
    expect(r.tries).toBe(1);
    expect(r.tools).toBe(true);
    expect(r.out).not.toContain('::warning::');
  });
});
