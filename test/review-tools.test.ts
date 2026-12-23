// The step that installs the reviewer's browser, executed with a stub npm: each part has a time limit.
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REVIEW_TOOLS_SCRIPT } from '../src/ci/script.js';

/** The script with every time limit set to one second, run with a stub npm that installs a stub playwright doing `browser`. */
function install(browser: string): { rc: number | null; out: string; tries: number; tools: boolean; calls: string[] } {
  const dir = mkdtempSync(join(tmpdir(), 'rt-'));
  try {
    mkdirSync(join(dir, 'bin'));
    const bin = join(dir, 'factory-tools', 'node_modules', '.bin');
    writeFileSync(join(dir, 'bin', 'npm'), `#!/bin/bash\nmkdir -p '${bin}'\nprintf '#!/bin/bash\\necho "$*" >> "${dir}/tries"\\n%s\\n' '${browser}' > '${bin}/playwright'\nchmod +x '${bin}/playwright'\n`, { mode: 0o755 });
    // sudo and node are stubs: each records or forwards to the stub playwright.
    writeFileSync(join(dir, 'bin', 'sudo'), `#!/bin/bash\n[ "$1" = -n ] && shift\necho "sudo $*" >> '${dir}/tries'\nexec "$@"\n`, { mode: 0o755 });
    writeFileSync(join(dir, 'bin', 'node'), `#!/bin/bash\nshift\nexec '${bin}/playwright' "$@"\n`, { mode: 0o755 });
    const script = REVIEW_TOOLS_SCRIPT.replace(/timeout -k \d+ \d+ /g, 'timeout -k 1 1 ');
    const r = spawnSync('bash', ['-c', script], { env: { PATH: `${join(dir, 'bin')}:/usr/bin:/bin`, RUNNER_TEMP: dir }, encoding: 'utf8', timeout: 60_000 });
    const calls = existsSync(join(dir, 'tries')) ? readFileSync(join(dir, 'tries'), 'utf8').split('\n').filter(Boolean) : [];
    const tries = calls.filter((c) => c.startsWith('sudo ')).length;
    return { rc: r.status, out: r.stdout + r.stderr, calls, tries, tools: existsSync(join(dir, 'factory-tools')) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('review-tools', () => {
  it('limits each part in time', () => {
    expect(REVIEW_TOOLS_SCRIPT.match(/timeout -k \d+ \d+ /g)).toHaveLength(3);
  });

  it('the system packages are installed under a timeout that runs as root (an unprivileged one cannot stop apt)', () => {
    const r = install('exit 0');
    expect(r.calls[0]).toMatch(/^sudo timeout -k 1 1 .*\/playwright\/cli\.js install-deps chromium$/);
    expect(r.calls.at(-1)).toBe('install chromium');
    expect(REVIEW_TOOLS_SCRIPT).not.toContain('--with-deps');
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
