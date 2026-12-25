import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GOOD_PR, GOOD_SPEC } from './helpers/docs.js';

const CLI = resolve('src/cli.ts');
const FIXTURE = resolve('test/fixtures/zforge.valid.yaml');
let dir: string;
let extra: string[] = [];

function run(args: string[], opts: { env?: Record<string, string>; input?: string | Buffer } = {}) {
  const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), CLI, ...args], {
    cwd: dir,
    encoding: 'utf8',
    input: opts.input ?? '',
    env: { ...process.env, ...opts.env },
    maxBuffer: 64 * 1024 * 1024,
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zforge-clifix-'));
  copyFileSync(FIXTURE, join(dir, 'zforge.yaml'));
  extra = [];
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  for (const e of extra) rmSync(e, { recursive: true, force: true });
});
const ev = (id: string, f: string) => join(dir, 'zforge-evidence', id, f);
const init = (id: string, tier = 'low') => expect(run(['evidence', 'init', '--change', id, '--tier', tier]).code).toBe(0);
const wr = (id: string, args: string[], input = 'x') => run(['evidence', 'write', '--change', id, ...args], { input });
const MIB = 1024 * 1024;

describe('evidence write --from restrictions', () => {
  it('rejects /etc/passwd, symlink to it, .git/config, .env; nothing written', () => {
    init('f1');
    expect(wr('f1', ['--name', 'a.txt', '--from', '/etc/passwd']).code).toBe(1);
    symlinkSync('/etc/passwd', join(dir, 'link.txt'));
    expect(wr('f1', ['--name', 'b.txt', '--from', 'link.txt']).code).toBe(1);
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, '.git', 'config'), 'secret');
    writeFileSync(join(dir, '.env'), 'secret');
    expect(wr('f1', ['--name', 'c.txt', '--from', '.git/config']).code).toBe(1);
    expect(wr('f1', ['--name', 'd.txt', '--from', '.env']).code).toBe(1);
    for (const n of ['a', 'b', 'c', 'd']) expect(existsSync(ev('f1', `${n}.txt`))).toBe(false);
  });
  it('accepts a file in os.tmpdir() outside cwd', () => {
    init('f2');
    const other = mkdtempSync(join(tmpdir(), 'zforge-other-'));
    extra.push(other);
    writeFileSync(join(other, 'in.txt'), 'hello');
    expect(wr('f2', ['--name', 'a.txt', '--from', join(other, 'in.txt')]).code).toBe(0);
    expect(readFileSync(ev('f2', 'a.txt'), 'utf8')).toBe('hello');
  });
  it('rejects > 5 MiB file and a file inside the evidence dir', () => {
    init('f3');
    writeFileSync(join(dir, 'big.bin'), Buffer.alloc(6 * MIB, 97));
    expect(wr('f3', ['--name', 'a.txt', '--from', 'big.bin']).code).toBe(1);
    writeFileSync(ev('f3', 'orig.txt'), 'x');
    const r = wr('f3', ['--name', 'copy.txt', '--from', 'zforge-evidence/f3/orig.txt']);
    expect(r.code).toBe(1);
    expect(existsSync(ev('f3', 'copy.txt'))).toBe(false);
  });
});

describe('stdin', () => {
  it('rejects > 5 MiB piped input', () => {
    init('s1');
    const r = wr('s1', ['--name', 'a.txt'], 'a'.repeat(6 * MIB));
    expect(r.code).toBe(1);
    expect(existsSync(ev('s1', 'a.txt'))).toBe(false);
  });
});

describe('flat evidence names', { timeout: 60000 }, () => {
  it('rejects every non-flat or reserved probe; anchors byte-identical', () => {
    init('n1');
    run(['checkpoint', 'record', '--change', 'n1', '--id', 'pre-design', '--source', 'advisor', '--summary', 's']);
    writeFileSync(ev('n1', 'deploy.json'), '{"success":false}');
    const files = ['meta.json', 'checkpoints.json', 'deploy.json'];
    const before = files.map((f) => readFileSync(ev('n1', f), 'utf8'));
    const probes = ['meta.json/', 'deploy.json/', 'checkpoints.json//', './meta.json/', 'meta.json/.', 'META.JSON', 'sub/x.md', 'x\\y', 'meta.json.', 'meta.json ', '..', '.hidden', 'a..b.'];
    for (const n of probes) expect(wr('n1', ['--name', n], '{"tier":"low"}').code, n).toBe(1);
    expect(run(['evidence', 'write', '--change', 'n1', '--name', ''], { input: 'x' }).code).not.toBe(0);
    expect(files.map((f) => readFileSync(ev('n1', f), 'utf8'))).toEqual(before);
    for (const n of ['spec.md', 'test-output.txt', 'cost.json']) expect(wr('n1', ['--name', n], n === 'spec.md' ? GOOD_SPEC : 'x').code, n).toBe(0);
  });
});

describe('trust anchor', () => {
  it('rejects reserved names in any spelling and leaves files unchanged', () => {
    init('t1');
    const before = readFileSync(ev('t1', 'meta.json'), 'utf8');
    for (const n of ['meta.json', './meta.json', 'META.JSON', 'checkpoints.json', './Checkpoints.JSON', 'deploy.json', 'a/../deploy.json']) {
      expect(wr('t1', ['--name', n], '{"tier":"low"}').code, n).toBe(1);
    }
    expect(readFileSync(ev('t1', 'meta.json'), 'utf8')).toBe(before);
    expect(existsSync(ev('t1', 'checkpoints.json'))).toBe(false);
    expect(existsSync(ev('t1', 'deploy.json'))).toBe(false);
  });
  it('init refuses re-initialisation, same or different tier', () => {
    init('t2', 'high');
    const before = readFileSync(ev('t2', 'meta.json'));
    for (const tier of ['high', 'low']) {
      const r = run(['evidence', 'init', '--change', 't2', '--tier', tier]);
      expect(r.code).toBe(1);
      expect(r.err).toContain('already initialised');
    }
    expect(readFileSync(ev('t2', 'meta.json')).equals(before)).toBe(true);
  });
});

describe('deploy idempotency and missing folder', { timeout: 30000 }, () => {
  function ready(id: string) {
    const y = readFileSync(join(dir, 'zforge.yaml'), 'utf8').replace('./scripts/deploy.sh', 'echo run >> marker');
    writeFileSync(join(dir, 'zforge.yaml'), y);
    init(id);
    for (const n of ['spec.md', 'pr.md', 'plan.md', 'test-output.txt', 'review.md', 'security.md']) wr(id, ['--name', n], n === 'spec.md' ? GOOD_SPEC : n === 'pr.md' ? GOOD_PR : 'c');
    wr(id, ['--name', 'cost.json'], '{"costUsd":1}');
    writeFileSync(ev(id, 'test-result.json'), '{"exitCode":0}');
    for (const c of ['pre-design', 'pre-done', 'pre-deploy']) {
      run(['checkpoint', 'record', '--change', id, '--id', c, '--source', 'reviewer-subagent', '--summary', 'ok']);
    }
  }
  it('refuses a second deploy after success', () => {
    ready('i1');
    expect(run(['deploy', '--change', 'i1'], { env: { ZFORGE_DEPLOY_ALLOWED: '1' } }).code).toBe(0);
    const r = run(['deploy', '--change', 'i1'], { env: { ZFORGE_DEPLOY_ALLOWED: '1' } });
    expect(r.code).toBe(1);
    expect(r.err).toContain('already deployed');
    expect(readFileSync(join(dir, 'marker'), 'utf8')).toBe('run\n');
  });
  it('allows retry after a failed deploy', () => {
    ready('i2');
    writeFileSync(ev('i2', 'deploy.json'), JSON.stringify({ success: false }));
    expect(run(['deploy', '--change', 'i2'], { env: { ZFORGE_DEPLOY_ALLOWED: '1' } }).code).toBe(0);
    expect(JSON.parse(readFileSync(ev('i2', 'deploy.json'), 'utf8')).success).toBe(true);
  });
  it('missing change folder exits 1', () => {
    expect(run(['deploy', '--change', 'nope'], { env: { ZFORGE_DEPLOY_ALLOWED: '1' } }).code).toBe(1);
  });
});

describe('next-stage flags and gh stub', () => {
  const FACTS = '{"specDrafted":true,"planDrafted":false,"built":false,"verified":false,"deployed":false}';
  function stubGh(): string {
    const d = mkdtempSync(join(tmpdir(), 'zforge-gh-'));
    extra.push(d);
    const events = [[{ id: 1, event: 'labeled', label: { name: 'zforge:spec-approved' }, actor: { login: 'alice' }, created_at: '2026-01-01T00:00:00Z' }]];
    writeFileSync(
      join(d, 'gh'),
      `#!/bin/sh
case "$*" in
  "api repos/o/r/pulls/7/files?per_page=100 --paginate --jq "*) printf '["src/payments/a.ts",null]\\n["README.md",null]\\n';;
  "pr view 7 --repo o/r --json labels") echo '{"labels":[{"name":"x"}]}';;
  "api repos/o/r/issues/7/events --paginate --slurp") echo '${JSON.stringify(events)}';;
  "api repos/o/r/collaborators/alice/permission") echo '{"permission":"write","role_name":"write"}';;
  *) echo "unexpected: $*" >&2; exit 9;;
esac
`,
    );
    chmodSync(join(d, 'gh'), 0o755);
    return d + ':' + process.env['PATH'];
  }
  it('rejects --approvals with --pr', () => {
    expect(run(['next-stage', '--tier', 'medium', '--facts', FACTS, '--pr', '7', '--repo', 'o/r', '--approvals', '[]']).code).toBe(2);
  });
  it('classify --pr uses gh', () => {
    const r = run(['classify', '--pr', '7', '--repo', 'o/r'], { env: { PATH: stubGh() } });
    expect(r.out).toBe('high\n');
  });
  it('next-stage --pr reads label events via gh', () => {
    const r = run(['next-stage', '--tier', 'medium', '--facts', FACTS, '--pr', '7'], { env: { PATH: stubGh(), GITHUB_REPOSITORY: 'o/r' } });
    expect(r.out).toBe('draft-plan\n');
  });
});

describe('main is importable', () => {
  it('exports main and does not auto-run on import', async () => {
    const mod = await import('../src/cli/main.js');
    expect(typeof mod.main).toBe('function');
    expect(await mod.main(['bogus'])).toBe(2);
  });
});
