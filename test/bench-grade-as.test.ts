// The `--as` hook of the grade: the tip's own commands (install, seed run, hidden check, format) are launched through it,
// as another account; the grader, the results and everything that records a verdict stay with the runner's user.
// No sudo here: a fake runner records the calls (and, where a real step must run, executes the command that sudo would).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { grade, gradeRoot, hiddenLeftBehind, type GradeAs, type TicketMeta } from './bench/grade.js';
import { gradeAsFromEnv, sudoGradeAs, type Spawn } from './bench/grade-as.js';
import { gradePass } from './bench/grade-pass.js';

const tmp = (): string => mkdtempSync(join(tmpdir(), 'bench-as-'));
const put = (d: string, rel: string, text: string): void => {
  mkdirSync(join(d, rel, '..'), { recursive: true });
  writeFileSync(join(d, rel), text);
};
const done = (status = 0, stdout = ''): SpawnSyncReturns<string> => ({ status, stdout, stderr: '', pid: 0, output: [], signal: null });

interface Call { file: string; args: string[] }
/** Records every call; a `sudo ... env K=V.. bash <script> <names> cmd args` call is run for real as the current user, without sudo. */
function fakeRunner(calls: Call[], opts: { pgrepStatus?: () => number } = {}): Spawn {
  return (file, args, o) => {
    calls.push({ file, args });
    if (file !== 'sudo') return done();
    const rest = args.slice(args.indexOf('--') + 1);
    if (args.includes('pgrep')) return done(opts.pgrepStatus?.() ?? 1);
    if (args.includes('pkill') || args.includes('chown')) return done();
    const i = rest.indexOf('bash');
    const env: NodeJS.ProcessEnv = {};
    for (const kv of rest.slice(1, i)) env[kv.slice(0, kv.indexOf('='))] = kv.slice(kv.indexOf('=') + 1);
    const cmd = rest.slice(i + 3);
    return spawnSync(cmd[0]!, cmd.slice(1), { env, encoding: 'utf8', maxBuffer: o.maxBuffer });
  };
}
const as = (calls: Call[], extra: Partial<Parameters<typeof sudoGradeAs>[0]> = {}) =>
  sudoGradeAs({ account: 'bench-grade', asScript: '/runner/tmp/bench-as.sh', runner: fakeRunner(calls), ...extra });

function seed(): string {
  const d = tmp();
  put(d, 'package.json', JSON.stringify({ name: 'g', version: '1.0.0', private: true, scripts: { test: 'node test/seed.test.js' } }));
  put(d, 'package-lock.json', JSON.stringify({ name: 'g', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'g', version: '1.0.0' } } }));
  put(d, 'test/seed.test.js', 'process.exit(0);\n');
  return d;
}
const meta: TicketMeta = { id: 'g1', app: 'g', publicSolution: 'no', check: { command: 'node hidden.check.js', mustChange: [] } };
let root: string;
const saved = process.env['BENCH_GRADE_ROOT'];
beforeAll(() => { root = tmp(); process.env['BENCH_GRADE_ROOT'] = root; });
afterAll(() => {
  if (saved === undefined) delete process.env['BENCH_GRADE_ROOT'];
  else process.env['BENCH_GRADE_ROOT'] = saved;
  rmSync(root, { recursive: true, force: true });
});

describe('sudoGradeAs', () => {
  it('launches through sudo -n -u <account> and the bench-as.sh launcher, with the allow-listed names and no secret', () => {
    const calls: Call[] = [];
    as(calls).launch(['/usr/bin/node', '/g/run-step.mjs', '/w', '900000', 'npm ci'], { PATH: '/bin', HOME: '/w/home', CI: '1', HTTPS_PROXY: 'http://127.0.0.1:8899' });
    expect(calls).toHaveLength(1);
    const { file, args } = calls[0]!;
    expect(file).toBe('sudo');
    expect(args.slice(0, 4)).toEqual(['-n', '-u', 'bench-grade', '--']);
    expect(args).toContain('/runner/tmp/bench-as.sh');
    expect(args.slice(-5)).toEqual(['/usr/bin/node', '/g/run-step.mjs', '/w', '900000', 'npm ci']);
    // The names list handed to the launcher is exactly the names that were given.
    const names = args[args.indexOf('/runner/tmp/bench-as.sh') + 1]!.split(' ').sort();
    expect(names).toEqual(['CI', 'HOME', 'HTTPS_PROXY', 'PATH']);
  });
  it('refuses an account name that is not a plain name', () => {
    expect(() => sudoGradeAs({ account: 'root; rm -rf /', asScript: '/x', runner: fakeRunner([]) })).toThrow(/account/);
  });
  it('reap kills by effective and real user and checks with pgrep -u and -U; a survivor is an error', () => {
    const calls: Call[] = [];
    as(calls).reap();
    const text = calls.map((c) => c.args.join(' '));
    expect(text).toEqual(expect.arrayContaining(['-n pkill -KILL -u bench-grade', '-n pkill -KILL -U bench-grade']));
    expect(calls.filter((c) => c.file === 'pgrep').map((c) => c.args.join(' ')).concat(calls.filter((c) => c.args.includes('pgrep')).map((c) => c.args.join(' ')))).toEqual(expect.arrayContaining([expect.stringMatching(/-u bench-grade/), expect.stringMatching(/-U bench-grade/)]));
    expect(() => sudoGradeAs({ account: 'bench-grade', asScript: '/x', runner: fakeRunner([], { pgrepStatus: () => 0 }), sleep: () => {} }).reap()).toThrow(/survived/);
  });
  it('give and take change the owner of a folder, without following links', () => {
    const calls: Call[] = [];
    const a = as(calls);
    a.give('/w/x');
    a.take('/w/x');
    expect(calls[0]!.args.join(' ')).toBe(`-n chown -hR bench-grade: /w/x`);
    expect(calls[1]!.args.join(' ')).toBe(`-n chown -hR ${process.getuid!()}:${process.getgid!()} /w/x`);
  });
  it('network(on) writes the registry list, network(off) an empty one (the proxy reads the file on every request)', () => {
    const d = tmp();
    const listFile = join(d, 'list.json');
    const a = as([], { listFile, hosts: ['registry.npmjs.org'] });
    a.network(true);
    expect(JSON.parse(readFileSync(listFile, 'utf8'))).toEqual({ phase: 'bench', mode: 'enforce', hosts: ['registry.npmjs.org'] });
    a.network(false);
    expect(JSON.parse(readFileSync(listFile, 'utf8'))).toEqual({ phase: 'bench', mode: 'enforce', hosts: [] });
  });
});

describe('planted links', () => {
  it('network() does not write through a link left at its temporary file', () => {
    const d = tmp();
    put(d, 'victim', 'keep');
    symlinkSync(join(d, 'victim'), join(d, 'list.json.tmp'));
    as([], { listFile: join(d, 'list.json'), hosts: ['registry.npmjs.org'] }).network(true);
    expect(readFileSync(join(d, 'victim'), 'utf8')).toBe('keep');
    expect(JSON.parse(readFileSync(join(d, 'list.json'), 'utf8'))).toMatchObject({ hosts: ['registry.npmjs.org'] });
  });
});

describe('gradeAsFromEnv', () => {
  it('is undefined without BENCH_GRADE_AS, and refuses a half-set configuration', () => {
    expect(gradeAsFromEnv({})).toBeUndefined();
    expect(() => gradeAsFromEnv({ BENCH_GRADE_AS: 'bench-grade' })).toThrow(/BENCH_AS_SCRIPT/);
  });
});

describe('grade with the hook', { timeout: 300_000 }, () => {
  it('every command of the tip goes through the hook (install, seed run, hidden check), and the hook is reaped and handed folders around each', () => {
    const s = seed();
    const hid = tmp();
    put(hid, 'hidden.check.js', 'process.exit(0);\n');
    const calls: Call[] = [];
    const r = grade({ tipDir: s, hiddenDir: hid, seedDir: s, ticket: meta }, { as: as(calls) });
    expect(r).toMatchObject({ pass: true, hidden: true, seedTests: true });
    const steps = calls.filter((c) => c.args.includes('bash') && c.args.includes('/runner/tmp/bench-as.sh'));
    const cmds = steps.map((c) => c.args[c.args.length - 1]);
    expect(cmds).toEqual(expect.arrayContaining(['npm ci --no-audit --no-fund --ignore-scripts', 'node hidden.check.js', 'npm test']));
    // The account is handed one step's own folder, never the grade folder that holds the others.
    const given = calls.filter((c) => c.args.includes('chown') && c.args.includes('bench-grade:')).map((c) => c.args[c.args.length - 1]!);
    expect(given.length).toBeGreaterThan(0);
    for (const d of given) expect(d).toMatch(/\/grade-[^/]+\/(base|hidden|seed|format)-[^/]+$/);
    // Each step: give before, reap and take after.
    const kinds = calls.map((c) => (c.args.includes('bash') ? 'step' : c.args.includes('chown') ? (c.args.some((a) => a.startsWith('bench-grade')) ? 'give' : 'take') : c.args.includes('pkill') ? 'kill' : 'other'));
    const first = kinds.indexOf('step');
    expect(kinds[first - 1]).toBe('give');
    expect(kinds.slice(first, first + 6)).toContain('kill');
    expect(kinds[kinds.findIndex((k, i) => i > first && k === 'take')]).toBe('take');
  });
  // The folder is closed (mode 000) while "given", as a folder owned by the account is to the grader.
  const closing = (o: { reapFails?: boolean; giveFails?: boolean } = {}): GradeAs => ({
    give: (d) => { if (o.giveFails) { chmodSync(d, 0o000); throw new Error('bench: could not hand it over'); } chmodSync(d, 0o000); },
    take: (d) => { chmodSync(d, 0o700); },
    reap: () => { if (o.reapFails) throw new Error('bench: processes of the account bench-grade survived'); },
    network: () => {},
    launch: (argv, env) => { chmodSync(join(argv[2]!, '..'), 0o700); const r = spawnSync(argv[0]!, argv.slice(1), { env, encoding: 'utf8' }); return r; },
  });
  for (const [name, o] of [['a surviving process', { reapFails: true }], ['a failed hand-over', { giveFails: true }]] as const) {
    it(`${name}: the grade folder is taken back and removed, and the real error is the one that surfaces (not EACCES)`, () => {
      const root = mkdtempSync(join(tmpdir(), 'bench-as-root-'));
      const saved = process.env['BENCH_GRADE_ROOT'];
      process.env['BENCH_GRADE_ROOT'] = root;
      try {
        const s = seed();
        const hid = tmp();
        put(hid, 'hidden.check.js', 'process.exit(0);\n');
        expect(() => grade({ tipDir: s, hiddenDir: hid, seedDir: s, ticket: meta }, { as: closing(o) })).toThrow(/survived|could not hand/);
        expect(hiddenLeftBehind(gradeRoot())).toEqual([]);
      } finally {
        if (saved === undefined) delete process.env['BENCH_GRADE_ROOT']; else process.env['BENCH_GRADE_ROOT'] = saved;
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
  it('a tip that tries to write the results folder through its command is not given it: no argument, name or value of the launch holds the results path', () => {
    const s = seed();
    const hid = tmp();
    put(hid, 'hidden.check.js', 'process.exit(0);\n');
    const calls: Call[] = [];
    const base = tmp();
    const set = join(base, 'set');
    const runs = join(base, 'runs');
    const out = join(base, 'out-results');
    put(set, 'VERSION', '1\n');
    put(set, 'tickets/1.md', '---\napp: g\npublicSolution: no\ncheck: node hidden.check.js\n---\n# T\n');
    put(set, 'hidden/1/hidden.check.js', 'process.exit(0);\n');
    mkdirSync(join(set, 'seeds'), { recursive: true });
    for (const f of ['package.json', 'package-lock.json', 'test/seed.test.js']) put(join(set, 'seeds', 'g'), f, readFileSync(join(s, f), 'utf8'));
    const dir = join(runs, '1-1');
    put(dir, 'run.json', JSON.stringify({ id: '1', trial: 1, stage: 'done', jobs: 1, ended: 'done', results: [], model: 'm', factoryCommit: 'unknown', harnessVersion: 'stub', wallMs: 1, reviewer: 'off', network: 'open' }));
    for (const f of ['package.json', 'package-lock.json', 'test/seed.test.js']) put(join(dir, 'tip'), f, readFileSync(join(s, f), 'utf8'));
    const r = gradePass({ set, runs, out, ids: ['1'], trials: 1, as: as(calls) });
    expect(r.all[0]).toMatchObject({ pass: true });
    expect(calls.length).toBeGreaterThan(3);
    for (const c of calls) expect(JSON.stringify(c), c.args.join(' ')).not.toContain(out);
    // The results are written by this process, after the grading.
    expect(existsSync(join(out, '1-1', 'trial.json'))).toBe(true);
    expect(existsSync(join(out, 'summary.json'))).toBe(true);
  });
  it('without the hook the grade runs as before (no sudo call)', () => {
    const s = seed();
    const hid = tmp();
    put(hid, 'hidden.check.js', 'process.exit(0);\n');
    expect(grade({ tipDir: s, hiddenDir: hid, seedDir: s, ticket: meta })).toMatchObject({ pass: true });
  });
});
