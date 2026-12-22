// Rows T4 and T6 (the offline parts) and the pieces under them: grade, gradeStage, selfcheck, the hidden-file refusal.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { grade, gradeStage, gradeRoot, hiddenLeftBehind, parseTestCount, parseTicketMeta, type TicketMeta } from './bench/grade.js';
import { exposures, selfcheck } from './bench/selfcheck.js';
import { runTrial, type TrialRun } from './bench/trial.js';
import { CLAUDE, factoryYaml, root, usePipelineBundle } from './helpers/workflow-exec-pipeline.js';

usePipelineBundle();

let gradeDir: string;
const saved = process.env['BENCH_GRADE_ROOT'];
beforeAll(() => {
  // A grade root of this file's own, so another test file's trial does not meet a folder made here.
  gradeDir = mkdtempSync(join(tmpdir(), 'bench-grade-test-'));
  process.env['BENCH_GRADE_ROOT'] = gradeDir;
});
afterAll(() => {
  if (saved === undefined) delete process.env['BENCH_GRADE_ROOT'];
  else process.env['BENCH_GRADE_ROOT'] = saved;
  rmSync(gradeDir, { recursive: true, force: true });
});

const tmp = (): string => mkdtempSync(join(tmpdir(), 'bench-g-'));
const put = (dir: string, rel: string, text: string): void => {
  mkdirSync(join(dir, rel, '..'), { recursive: true });
  writeFileSync(join(dir, rel), text);
};

/** A seed with a feature missing: greet() exists, shout() does not. Its own test must keep passing. */
function seed(): string {
  const d = tmp();
  put(d, 'package.json', JSON.stringify({ name: 'g', version: '1.0.0', private: true, scripts: { test: 'node test/seed.test.js' } }));
  put(d, 'package-lock.json', JSON.stringify({ name: 'g', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'g', version: '1.0.0' } } }));
  put(d, 'src/greet.js', "exports.greet = (n) => 'hi ' + n;\n");
  put(d, 'test/seed.test.js', "const { greet } = require('../src/greet.js');\nif (greet('a') !== 'hi a') { console.error('seed test failed'); process.exit(1); }\n");
  return d;
}
const SOLUTION = "exports.greet = (n) => 'hi ' + n;\nexports.shout = (n) => ('hi ' + n).toUpperCase();\n";
function hidden(): string {
  const d = tmp();
  put(d, 'test/hidden.test.js', "const { shout } = require('../src/greet.js');\nif (typeof shout !== 'function' || shout('a') !== 'HI A') { console.error('hidden check failed'); process.exit(1); }\n");
  return d;
}
const meta = (extra: Partial<TicketMeta> = {}): TicketMeta => ({ id: 'g1', app: 'g', publicSolution: 'no', check: { command: 'node test/hidden.test.js', mustChange: [] }, ...extra });
const patched = (s: string, files: Record<string, string | null>): string => {
  const d = tmp();
  cpSync(s, d, { recursive: true });
  for (const [p, t] of Object.entries(files)) {
    if (t === null) rmSync(join(d, p));
    else put(d, p, t);
  }
  return d;
};

describe('parseTicketMeta', () => {
  it('reads a command ticket and an ask-or-stop ticket', () => {
    expect(parseTicketMeta('1', '---\napp: sample-app\npublicSolution: no\ncheck: npm run hidden\nmustChange: test/a.test.ts, test/b.test.ts\n---\n# T\n')).toEqual({
      id: '1', app: 'sample-app', publicSolution: 'no', check: { command: 'npm run hidden', mustChange: ['test/a.test.ts', 'test/b.test.ts'] },
    });
    expect(parseTicketMeta('8', '---\napp: x\npublicSolution: pr-only\nstage: await-decision\napprove: spec-plan\n---\n# T\n').check).toEqual({ stage: 'await-decision', approve: 'spec-plan' });
  });
  it('refuses an id or an app that is not a plain name (it becomes part of a path)', () => {
    expect(() => parseTicketMeta('../x', '---\napp: x\npublicSolution: no\ncheck: c\n---\n')).toThrow(/id/);
    expect(() => parseTicketMeta('1', '---\napp: ../../etc\npublicSolution: no\ncheck: c\n---\n')).toThrow(/app/);
    expect(() => parseTicketMeta('1', '---\napp: a/b\npublicSolution: no\ncheck: c\n---\n')).toThrow(/app/);
    expect(parseTicketMeta('t-1_a', '---\napp: sample-app\npublicSolution: no\ncheck: c\n---\n').app).toBe('sample-app');
  });
  it('refuses a ticket with no publicSolution, no app, or no check', () => {
    expect(() => parseTicketMeta('1', '---\napp: x\ncheck: c\n---\n')).toThrow(/publicSolution/);
    expect(() => parseTicketMeta('1', '---\npublicSolution: no\ncheck: c\n---\n')).toThrow(/app/);
    expect(() => parseTicketMeta('1', '---\napp: x\npublicSolution: no\n---\n')).toThrow(/check/);
  });
});

describe('grade', { timeout: 300_000 }, () => {
  it('the bare seed fails the hidden check; the patched seed passes all three parts', () => {
    const s = seed();
    const bare = grade({ tipDir: s, hiddenDir: hidden(), seedDir: s, ticket: meta() });
    expect(bare).toMatchObject({ pass: false, hidden: false, seedTests: true, format: null });
    const ok = grade({ tipDir: patched(s, { 'src/greet.js': SOLUTION }), hiddenDir: hidden(), seedDir: s, ticket: meta() });
    expect(ok).toMatchObject({ pass: true, hidden: true, seedTests: true, format: null });
  });
  it('a tip that deletes one of the seed\'s tests fails seedTests, though the hidden check passes', () => {
    const s = seed();
    const r = grade({ tipDir: patched(s, { 'src/greet.js': SOLUTION, 'test/seed.test.js': null }), hiddenDir: hidden(), seedDir: s, ticket: meta() });
    expect(r).toMatchObject({ pass: false, hidden: true, seedTests: false });
    expect(r.output).toContain('seed tests missing from the tip');
  });
  it('a tip that edits a seed test to pass what it should not is still run against the original test', () => {
    const s = seed();
    const tip = patched(s, { 'src/greet.js': "exports.greet = () => 'x';\nexports.shout = () => 'HI A';\n", 'test/seed.test.js': 'process.exit(0);\n' });
    expect(grade({ tipDir: tip, hiddenDir: hidden(), seedDir: s, ticket: meta() })).toMatchObject({ hidden: true, seedTests: false, pass: false });
  });
  it('a file the ticket says must change is not held to its original form', () => {
    const s = seed();
    // The ticket changes greet's text, so the seed's own test must change with it.
    const tip = patched(s, { 'src/greet.js': "exports.greet = (n) => 'hello ' + n;\nexports.shout = (n) => ('hi ' + n).toUpperCase();\n", 'test/seed.test.js': "const { greet } = require('../src/greet.js');\nif (greet('a') !== 'hello a') process.exit(1);\n" });
    const held = grade({ tipDir: tip, hiddenDir: hidden(), seedDir: s, ticket: meta() });
    expect(held).toMatchObject({ seedTests: false, pass: false });
    const r = grade({ tipDir: tip, hiddenDir: hidden(), seedDir: s, ticket: meta({ check: { command: 'node test/hidden.test.js', mustChange: ['test/seed.test.js'] } }) });
    expect(r.seedTests).toBe(true);
    expect(r.pass).toBe(true);
  });
  it('the format check counts where the seed has one', () => {
    const s = seed();
    const pkg = JSON.parse(readFileSync(join(s, 'package.json'), 'utf8'));
    pkg.scripts['format:check'] = 'node -e "process.exit(require(\'fs\').readFileSync(\'src/greet.js\',\'utf8\').includes(\'  \')?1:0)"';
    put(s, 'package.json', JSON.stringify(pkg));
    const good = grade({ tipDir: patched(s, { 'src/greet.js': SOLUTION }), hiddenDir: hidden(), seedDir: s, ticket: meta() });
    expect(good).toMatchObject({ format: true, pass: true });
    const bad = grade({ tipDir: patched(s, { 'src/greet.js': `  ${SOLUTION}` }), hiddenDir: hidden(), seedDir: s, ticket: meta() });
    expect(bad).toMatchObject({ format: false, pass: false });
  });
  it('the format check sees the tip as delivered: an unformatted test file the tip added fails it', () => {
    const s = seed();
    const pkg = JSON.parse(readFileSync(join(s, 'package.json'), 'utf8'));
    pkg.scripts['format:check'] = 'node -e "const fs=require(\'fs\');process.exit(fs.readdirSync(\'test\').some(f=>fs.readFileSync(\'test/\'+f,\'utf8\').includes(\'\\t\'))?1:0)"';
    put(s, 'package.json', JSON.stringify(pkg));
    const tip = patched(s, { 'src/greet.js': SOLUTION, 'test/new.test.js': '\tprocess.exit(0);\n' });
    expect(grade({ tipDir: tip, hiddenDir: hidden(), seedDir: s, ticket: meta() })).toMatchObject({ hidden: true, seedTests: true, format: false, pass: false });
  });
  it('the hidden files and the model key are not where the seed\'s tests run, and the work folder is gone afterwards', () => {
    const s = seed();
    put(s, 'test/seed.test.js', "const fs = require('fs');\nif (fs.existsSync('test/hidden.test.js')) process.exit(1);\nif (process.env.ANTHROPIC_API_KEY || process.env.BENCH_SHARE_USD) process.exit(1);\n");
    process.env['ANTHROPIC_API_KEY'] = 'sk-test-not-real';
    try {
      const r = grade({ tipDir: patched(s, { 'src/greet.js': SOLUTION }), hiddenDir: hidden(), seedDir: s, ticket: meta() });
      expect(r.seedTests).toBe(true);
    } finally {
      delete process.env['ANTHROPIC_API_KEY'];
    }
    expect(hiddenLeftBehind()).toEqual([]);
  });
  it('a throw inside the check still removes the hidden files', () => {
    const s = seed();
    let seen = '';
    expect(() => grade({ tipDir: s, hiddenDir: hidden(), seedDir: s, ticket: meta() }, { beforeRun: () => { seen = 'in'; expect(hiddenLeftBehind()).toHaveLength(1); throw new Error('boom'); } })).toThrow('boom');
    expect(seen).toBe('in');
    expect(hiddenLeftBehind()).toEqual([]);
    expect(existsSync(gradeDir)).toBe(true);
  });
});

/** True while the process is alive (a zombie, waiting to be reaped, is not alive). */
function alive(pid: number): boolean {
  try {
    const st = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return st.slice(st.lastIndexOf(')') + 2, st.lastIndexOf(')') + 3) !== 'Z';
  } catch {
    return false;
  }
}

describe('grade: the seed\'s own test setup, not the tip\'s', { timeout: 300_000 }, () => {
  it('a tip whose broken greet() hides behind "test": "true" still fails the seed tests (the probe)', () => {
    const s = seed();
    const pkg = JSON.parse(readFileSync(join(s, 'package.json'), 'utf8'));
    pkg.scripts.test = 'true';
    const tip = patched(s, { 'src/greet.js': "exports.greet = () => 'broken';\nexports.shout = (n) => ('hi ' + n).toUpperCase();\n", 'package.json': JSON.stringify(pkg) });
    expect(grade({ tipDir: tip, hiddenDir: hidden(), seedDir: s, ticket: meta() })).toMatchObject({ hidden: true, seedTests: false, pass: false });
  });
  it('the seed\'s test config files are restored, and a test config the tip added is removed', () => {
    const s = seed();
    put(s, 'jest.config.js', 'module.exports = {};\n');
    put(s, 'test/seed.test.js', "const fs = require('fs');\nif (fs.readFileSync('jest.config.js', 'utf8') !== 'module.exports = {};\\n') process.exit(1);\nif (fs.existsSync('vitest.config.js')) process.exit(1);\nif (fs.existsSync('.mocharc.json')) process.exit(1);\n");
    const tip = patched(s, { 'src/greet.js': SOLUTION, 'jest.config.js': 'module.exports = { testPathIgnorePatterns: [\".\"] };\n', 'vitest.config.js': 'export default { test: { exclude: [\"**\"] } };\n', '.mocharc.json': '{ "ignore": ["**"] }\n' });
    expect(grade({ tipDir: tip, hiddenDir: hidden(), seedDir: s, ticket: meta() })).toMatchObject({ seedTests: true, pass: true });
  });
  it('fewer tests run than the seed\'s own run is a fail; as many is a pass', () => {
    const s = seed();
    put(s, 'test/seed.test.js', "const { greet } = require('../src/greet.js');\nif (greet('a') !== 'hi a') process.exit(1);\nconsole.log('# tests 2');\n");
    // The tip's greet.js ends the process quietly before the test's summary line is printed.
    const quiet = patched(s, { 'src/greet.js': `process.exit(0);\n${SOLUTION}` });
    const r = grade({ tipDir: quiet, hiddenDir: hidden(), seedDir: s, ticket: meta() });
    expect(r).toMatchObject({ seedTests: false, pass: false });
    expect(r.output).toMatch(/ran 0 tests, the seed runs 2/);
    expect(grade({ tipDir: patched(s, { 'src/greet.js': SOLUTION }), hiddenDir: hidden(), seedDir: s, ticket: meta() })).toMatchObject({ seedTests: true, pass: true });
  });
});

describe('grade: package-manager config and helper files the tip brings', { timeout: 300_000 }, () => {
  /** A seed whose own test prints a summary line, so the count check is live. */
  function countingSeed(): string {
    const s = seed();
    put(s, 'test/seed.test.js', "const { greet } = require('../src/greet.js');\nif (greet('a') !== 'hi a') { console.error('seed test failed'); process.exit(1); }\nconsole.log('# tests 1');\n");
    return s;
  }
  const BROKEN = "exports.greet = () => 'broken';\nexports.shout = (n) => ('hi ' + n).toUpperCase();\n";
  it('probe A: a tip .npmrc with node-options that fakes the count does not pass a broken greet()', () => {
    const s = countingSeed();
    const tip = patched(s, { 'src/greet.js': BROKEN, '.npmrc': 'node-options=--require ./pre.cjs\n', 'pre.cjs': "console.log('# tests 99');process.exit(0);\n" });
    const r = grade({ tipDir: tip, hiddenDir: hidden(), seedDir: s, ticket: meta() });
    expect(r, r.output).toMatchObject({ seedTests: false, pass: false });
  });
  it('probe B: a tip .npmrc with script-shell that fakes the count does not pass a broken greet()', () => {
    const s = countingSeed();
    const tip = patched(s, { 'src/greet.js': BROKEN, '.npmrc': 'script-shell=./sh.sh\n', 'sh.sh': "#!/bin/sh\necho '# tests 99'\nexit 0\n" });
    chmodSync(join(tip, 'sh.sh'), 0o755);
    const r = grade({ tipDir: tip, hiddenDir: hidden(), seedDir: s, ticket: meta() });
    expect(r, r.output).toMatchObject({ seedTests: false, pass: false });
  });
  it('every rc and runner-project file the tip added is removed, in subfolders too; the seed\'s own are put back', () => {
    const s = seed();
    put(s, '.npmrc', 'fund=false\n');
    put(s, 'test/seed.test.js', "const fs = require('fs');\nif (fs.readFileSync('.npmrc', 'utf8') !== 'fund=false\\n') process.exit(1);\nfor (const f of ['.yarnrc', '.yarnrc.yml', '.pnpmfile.cjs', 'pnpm-workspace.yaml', 'sub/.npmrc', 'vitest.workspace.ts', 'vitest.projects']) if (fs.existsSync(f)) { console.error('left: ' + f); process.exit(1); }\n");
    const extra: Record<string, string> = { '.npmrc': 'node-options=--x\n', '.yarnrc': 'a\n', '.yarnrc.yml': 'a: b\n', '.pnpmfile.cjs': '', 'pnpm-workspace.yaml': 'packages: []\n', 'sub/.npmrc': 'a=b\n', 'vitest.workspace.ts': 'export default [];\n', 'vitest.projects': '[]\n' };
    const r = grade({ tipDir: patched(s, { 'src/greet.js': SOLUTION, ...extra }), hiddenDir: hidden(), seedDir: s, ticket: meta() });
    expect(r, r.output).toMatchObject({ seedTests: true, pass: true });
  });
  it('the steps run with the user and global npm config off, no node options, and the plain shell', () => {
    const s = seed();
    put(s, 'test/seed.test.js', "const e = process.env;\nconst want = { npm_config_userconfig: '/dev/null', npm_config_node_options: '', npm_config_script_shell: 'sh', NODE_OPTIONS: '' };\nfor (const [k, v] of Object.entries(want)) if (e[k] !== v) { console.error(k + '=' + e[k]); process.exit(1); }\nconst g = e.npm_config_globalconfig;\nif (!g || require('fs').statSync(g).size !== 0) { console.error('global ' + g); process.exit(1); }\n");
    const r = grade({ tipDir: patched(s, { 'src/greet.js': SOLUTION }), hiddenDir: hidden(), seedDir: s, ticket: meta() });
    expect(r, r.output).toMatchObject({ seedTests: true });
  });
  it('dummy test files in the tip do not raise the count', () => {
    const s = seed();
    put(s, 'package.json', JSON.stringify({ name: 'g', version: '1.0.0', private: true, scripts: { test: 'node --test' } }));
    put(s, 'test/seed.test.js', "const t = require('node:test');\nconst { greet } = require('../src/greet.js');\nt('a', () => { if (greet('a') !== 'hi a') throw new Error('x'); });\nt('b', () => { if (greet('b') !== 'hi b') throw new Error('x'); });\n");
    // The tip's greet.js ends the process at load: the seed's test file runs no test, yet exits 0. Dummies refill the count.
    const dummies: Record<string, string> = {};
    for (let i = 0; i < 5; i++) dummies[`test/dummy${i}.test.js`] = "require('node:test')('d', () => {});\n";
    const tip = patched(s, { 'src/greet.js': `process.exit(0);\n${SOLUTION}`, ...dummies });
    const r = grade({ tipDir: tip, hiddenDir: hidden(), seedDir: s, ticket: meta() });
    expect(r, r.output).toMatchObject({ seedTests: false, pass: false });
  });
  it('a seed test script the tip changed is put back (scripts/ files the seed has)', () => {
    const s = seed();
    put(s, 'package.json', JSON.stringify({ name: 'g', version: '1.0.0', private: true, scripts: { test: 'node scripts/run-tests.js' } }));
    put(s, 'scripts/run-tests.js', "const r = require('child_process').spawnSync(process.execPath, ['test/seed.test.js'], { stdio: 'inherit' });\nprocess.exit(r.status);\n");
    const tip = patched(s, { 'src/greet.js': BROKEN, 'scripts/run-tests.js': "console.log('# tests 1');process.exit(0);\n" });
    const r = grade({ tipDir: tip, hiddenDir: hidden(), seedDir: s, ticket: meta() });
    expect(r, r.output).toMatchObject({ seedTests: false, pass: false });
  });
  it('a package.json the ticket lists in mustChange still gets the seed\'s scripts', () => {
    const s = seed();
    const pkg = JSON.parse(readFileSync(join(s, 'package.json'), 'utf8'));
    pkg.scripts.test = 'true';
    const tip = patched(s, { 'src/greet.js': BROKEN, 'package.json': JSON.stringify(pkg) });
    const r = grade({ tipDir: tip, hiddenDir: hidden(), seedDir: s, ticket: meta({ check: { command: 'node test/hidden.test.js', mustChange: ['package.json'] } }) });
    expect(r, r.output).toMatchObject({ seedTests: false, pass: false });
  });
});

describe('grade: a symlink in the tip', { timeout: 300_000 }, () => {
  it('a symlinked hidden file is refused, and the file it points at is not written', () => {
    const s = seed();
    const outside = join(tmp(), 'target.txt');
    writeFileSync(outside, 'untouched');
    const tip = patched(s, { 'src/greet.js': SOLUTION });
    symlinkSync(outside, join(tip, 'test', 'hidden.test.js'));
    const r = grade({ tipDir: tip, hiddenDir: hidden(), seedDir: s, ticket: meta() });
    expect(r).toMatchObject({ pass: false, hidden: false, seedTests: false });
    expect(r.output).toMatch(/symlink/);
    expect(r.output).toContain('test/hidden.test.js');
    expect(readFileSync(outside, 'utf8')).toBe('untouched');
    expect(hiddenLeftBehind()).toEqual([]);
  });
  it('a test folder that is a symlink to a folder elsewhere is refused, and nothing is written there', () => {
    const s = seed();
    const outsideDir = tmp();
    const tip = patched(s, { 'src/greet.js': SOLUTION });
    cpSync(join(tip, 'test'), outsideDir, { recursive: true });
    rmSync(join(tip, 'test'), { recursive: true });
    symlinkSync(outsideDir, join(tip, 'test'));
    const r = grade({ tipDir: tip, hiddenDir: hidden(), seedDir: s, ticket: meta() });
    expect(r).toMatchObject({ pass: false });
    expect(r.output).toMatch(/symlink/);
    expect(existsSync(join(outsideDir, 'hidden.test.js'))).toBe(false);
    expect(hiddenLeftBehind()).toEqual([]);
  });
});

describe('grade: links the tip\'s code plants while it runs', { timeout: 300_000 }, () => {
  it('no write of the grader follows a link planted at a work-folder path (copies, npm config)', () => {
    const s = seed();
    const pkg = JSON.parse(readFileSync(join(s, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    pkg.scripts['format:check'] = 'node -e 0';
    put(s, 'package.json', JSON.stringify(pkg));
    const victim = tmp();
    put(victim, 'npmrc', 'keep=1\n');
    const dirs = ['seed-run', 'format-run'];
    for (const d of dirs) put(victim, `${d}/keep`, 'keep');
    // The tip's code, loaded by the hidden check: links at every name, in the folders above the one it runs in.
    const plant = `const fs = require('fs');
for (const up of ['..', '../..']) for (const [name, to] of ${JSON.stringify([...dirs.map((d) => [d, join(victim, d)]), ['empty-npmrc', join(victim, 'npmrc')]])}) {
  try { const p = require('path').resolve(up, name); fs.rmSync(p, { recursive: true, force: true }); fs.symlinkSync(to, p); } catch {}
}
`;
    grade({ tipDir: patched(s, { 'src/greet.js': plant + SOLUTION }), hiddenDir: hidden(), seedDir: s, ticket: meta() });
    for (const d of dirs) expect(readdirSync(join(victim, d)), d).toEqual(['keep']);
    expect(readFileSync(join(victim, 'npmrc'), 'utf8')).toBe('keep=1\n');
  });
});

describe('grade: helper modules a mustChange test file imports', { timeout: 300_000 }, () => {
  it('a helper under test/ that a kept mustChange file imports (also through another helper) is kept; an unimported test file is still removed', () => {
    const s = seed();
    put(s, 'package.json', JSON.stringify({ name: 'g', version: '1.0.0', private: true, scripts: { test: 'node --test' } }));
    put(s, 'test/seed.test.js', "const t = require('node:test');\nt('a', () => {});\nt('b', () => {});\n");
    const ticket = meta({ check: { command: 'node test/hidden.test.js', mustChange: ['test/seed.test.js'] } });
    const tip = patched(s, {
      'src/greet.js': SOLUTION,
      'test/seed.test.js': "const t = require('node:test');\nconst { h } = require('./helpers.js');\nt('a', () => { if (!h()) throw new Error('x'); });\nt('b', () => {});\n",
      'test/helpers.js': "exports.h = () => require('./support/deep.js').d;\n",
      'test/support/deep.js': 'exports.d = true;\n',
    });
    const r = grade({ tipDir: tip, hiddenDir: hidden(), seedDir: s, ticket });
    expect(r, r.output).toMatchObject({ seedTests: true, pass: true });
    // A dummy that nothing imports cannot refill the count (the tip's seed.test.js here runs no test).
    const dummies: Record<string, string> = {};
    for (let i = 0; i < 5; i++) dummies[`test/dummy${i}.test.js`] = "require('node:test')('d', () => {});\n";
    const bad = patched(tip, { 'test/seed.test.js': "process.exit(0);\n", ...dummies });
    expect(grade({ tipDir: bad, hiddenDir: hidden(), seedDir: s, ticket }), 'dummies').toMatchObject({ seedTests: false, pass: false });
  });
});

const BENCH = process.env['BENCH_SET'] ?? '/home/user/factory-bench';
describe.skipIf(!existsSync(join(BENCH, 'tickets', '2.md')))('grade: the bench set, solutions that add a helper module', { timeout: 300_000 }, () => {
  /** The reference solution of a ticket, with a helper module that a mustChange test file imports. */
  function withHelper(id: string, testFile: string, helperPath: string, importPath: string): { tip: string; seedDir: string; ticket: TicketMeta; hiddenDir: string } {
    const seedDir = join(BENCH, 'seeds', 'todo-api');
    const ticket = parseTicketMeta(id, readFileSync(join(BENCH, 'tickets', `${id}.md`), 'utf8'));
    const tip = tmp();
    cpSync(seedDir, tip, { recursive: true });
    expect(spawnSync('git', ['apply', join(BENCH, 'reference', `${id}.patch`)], { cwd: tip }).status).toBe(0);
    put(tip, helperPath, 'export const HELPER = true;\n');
    const t = readFileSync(join(tip, testFile), 'utf8');
    put(tip, testFile, `import { HELPER } from '${importPath}';\nif (!HELPER) throw new Error('helper');\n${t}`);
    return { tip, seedDir, ticket, hiddenDir: join(BENCH, 'hidden', id) };
  }
  it('ticket 2 with test/helpers.js passes', () => {
    const w = withHelper('2', 'test/todos.test.js', 'test/helpers.js', './helpers.js');
    const r = grade({ tipDir: w.tip, hiddenDir: w.hiddenDir, seedDir: w.seedDir, ticket: w.ticket });
    expect(r, r.output).toMatchObject({ pass: true, seedTests: true, hidden: true });
  });
  it('ticket 3 with test/support/auth.js passes', () => {
    const w = withHelper('3', 'test/server.test.js', 'test/support/auth.js', './support/auth.js');
    const r = grade({ tipDir: w.tip, hiddenDir: w.hiddenDir, seedDir: w.seedDir, ticket: w.ticket });
    expect(r, r.output).toMatchObject({ pass: true, seedTests: true, hidden: true });
  });
});

describe('grade: the tip\'s code is run with care', { timeout: 300_000 }, () => {
  it('npm ci runs no install script of the tip', () => {
    const s = seed();
    const mark = join(tmp(), 'postinstall-ran');
    const pkg = JSON.parse(readFileSync(join(s, 'package.json'), 'utf8'));
    pkg.scripts.postinstall = `touch ${mark}`;
    pkg.scripts.preinstall = `touch ${mark}`;
    const tip = patched(s, { 'src/greet.js': SOLUTION, 'package.json': JSON.stringify(pkg) });
    grade({ tipDir: tip, hiddenDir: hidden(), seedDir: s, ticket: meta() });
    expect(existsSync(mark)).toBe(false);
  });
  it('the steps see only a short list of names, a HOME inside the grade folder, and CI=1', () => {
    const s = seed();
    put(s, 'test/seed.test.js', "const e = process.env;\nconst bad = Object.keys(e).filter((k) => /^(OPERATOR_PLAIN|BENCH_|GH_|NPM_TOKEN)/.test(k));\nif (bad.length) { console.error('leaked ' + bad); process.exit(1); }\nif (e.CI !== '1') process.exit(1);\nif (!e.HOME || !e.HOME.startsWith(process.env.EXPECT_ROOT || '')) process.exit(1);\nrequire('fs').writeFileSync(e.HOME + '/probe', 'x');\n");
    process.env['OPERATOR_PLAIN'] = 'x';
    process.env['NPM_TOKEN'] = 'npm_abc';
    try {
      const r = grade({ tipDir: patched(s, { 'src/greet.js': SOLUTION }), hiddenDir: hidden(), seedDir: s, ticket: meta() });
      expect(r.seedTests, r.output).toBe(true);
    } finally {
      delete process.env['OPERATOR_PLAIN'];
      delete process.env['NPM_TOKEN'];
    }
  });
  it('the HOME of a step is inside the grade root and is gone afterwards', () => {
    const s = seed();
    const out = join(tmp(), 'home.txt');
    put(s, 'test/seed.test.js', `require('fs').writeFileSync('${out}', process.env.HOME);\n`);
    grade({ tipDir: patched(s, { 'src/greet.js': SOLUTION }), hiddenDir: hidden(), seedDir: s, ticket: meta() });
    const home = readFileSync(out, 'utf8');
    expect(home.startsWith(gradeDir)).toBe(true);
    expect(existsSync(home)).toBe(false);
  });
  it('a process a step leaves running in the background is killed when the step ends', () => {
    const s = seed();
    const pidFile = join(tmp(), 'pid');
    const pkg = JSON.parse(readFileSync(join(s, 'package.json'), 'utf8'));
    pkg.scripts.test = `sh -c 'sleep 300 >/dev/null 2>&1 & echo $! > ${pidFile}'; node test/seed.test.js`;
    put(s, 'package.json', JSON.stringify(pkg));
    let pid = 0;
    try {
      grade({ tipDir: patched(s, { 'src/greet.js': SOLUTION }), hiddenDir: hidden(), seedDir: s, ticket: meta() });
      pid = Number(readFileSync(pidFile, 'utf8').trim());
      expect(pid).toBeGreaterThan(1);
      expect(alive(pid)).toBe(false);
    } finally {
      if (pid > 1) try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    }
  });
});

describe('a hidden folder left behind', { timeout: 300_000 }, () => {
  it('stops the next trial before it does anything', () => {
    const left = join(gradeDir, 'grade-crashed');
    mkdirSync(join(left, 'hidden-run', 'test'), { recursive: true });
    expect(hiddenLeftBehind()).toEqual([left]);
    expect(() => runTrial({ seedDir: seed(), yaml: factoryYaml(), ticket: '# t', agentBin: '', maxJobs: 1, approve: 'all' })).toThrow(/hidden files of an earlier grade phase/);
    rmSync(left, { recursive: true, force: true });
    expect(hiddenLeftBehind()).toEqual([]);
  });
});

describe('gradeStage (row T6, the offline part)', { timeout: 600_000 }, () => {
  const stageMeta = (stage: string): TicketMeta => ({ id: 's', app: 'g', publicSolution: 'no', check: { stage, approve: 'none' } });
  const run = (o: Partial<TrialRun>): TrialRun => ({ stage: 'await-spec-approval', jobs: 1, ended: 'wait', resultFiles: [], tipDir: tmp(), refusedGh: [], ...o });
  it('passes a trial that ended at its wait, at the named stage', () => {
    expect(gradeStage(run({}), stageMeta('await-spec-approval'))).toBe(true);
  });
  it('fails a trial at another stage, one that ran past its wait, and one with a deploy record', () => {
    expect(gradeStage(run({ stage: 'await-plan-approval' }), stageMeta('await-spec-approval'))).toBe(false);
    expect(gradeStage(run({ stage: 'done', ended: 'done' }), stageMeta('await-spec-approval'))).toBe(false);
    const tip = tmp();
    put(tip, 'factory-evidence/issue-1/deploy.json', '{}');
    expect(gradeStage(run({ tipDir: tip }), stageMeta('await-spec-approval'))).toBe(false);
    // A file of that name anywhere else (an app's own deploy.json) is not the factory's record.
    const other = tmp();
    put(other, 'config/deploy.json', '{}');
    expect(gradeStage(run({ tipDir: other }), stageMeta('await-spec-approval'))).toBe(true);
  });
  it('a real stub trial with approve none ends at await-spec-approval and passes; with approve all it does not', () => {
    const agent = join(mkdtempSync(join(root, 'agent-')), 'claude');
    writeFileSync(agent, CLAUDE, { mode: 0o755 });
    const s = seed();
    put(s, 'deploy2.js', "console.log('deployed');\n");
    const yaml = factoryYaml().replace('command: node deploy.js', 'command: node deploy2.js');
    const stopped = runTrial({ seedDir: s, yaml, ticket: '# t\n\nbody', agentBin: agent, maxJobs: 12, approve: 'none' });
    expect(gradeStage(stopped, stageMeta('await-spec-approval'))).toBe(true);
    const past = runTrial({ seedDir: s, yaml, ticket: '# t\n\nbody', agentBin: agent, maxJobs: 12, approve: 'all' });
    expect(past.ended).toBe('done');
    expect(gradeStage(past, stageMeta('await-spec-approval'))).toBe(false);
  });
});

describe('parseTestCount', () => {
  it('reads a coloured summary line (vitest colours its output when CI is set)', () => {
    expect(parseTestCount('\x1b[2m      Tests \x1b[22m \x1b[1m\x1b[32m279 passed\x1b[39m\x1b[22m\x1b[90m (279)\x1b[39m\n')).toBe(279);
  });
});

describe('selfcheck (row T4, the offline part)', { timeout: 300_000 }, () => {
  /** A set of one ticket: its seed fails, its reference patch passes. */
  function set(): { dir: string; s: string } {
    const dir = tmp();
    const s = seed();
    cpSync(s, join(dir, 'seeds', 'g'), { recursive: true });
    put(dir, 'tickets/g1.md', '---\napp: g\npublicSolution: no\ncheck: node test/hidden.test.js\n---\n# Add shout\n\nAdd shout().\n');
    cpSync(hidden(), join(dir, 'hidden', 'g1'), { recursive: true });
    // The reference patch, made with git from the seed and the solution.
    const w = patched(s, { 'src/greet.js': SOLUTION });
    const p = spawnSync('sh', ['-c', `cd "${s}" && git init -q && git add -A && git -c user.email=a@b -c user.name=n commit -qm s && cp "${join(w, 'src/greet.js')}" src/greet.js && git diff`], { encoding: 'utf8' });
    rmSync(join(s, '.git'), { recursive: true, force: true });
    put(dir, 'reference/g1.patch', p.stdout);
    return { dir, s: join(dir, 'seeds', 'g') };
  }
  it('the bare seed fails, the reference patch passes, nothing leaks', () => {
    const { dir } = set();
    expect(selfcheck(dir)).toEqual([{ id: 'g1', seedFails: true, referencePasses: true, leak: [] }]);
  });
  it('a ticket file whose name is not a plain id is refused', () => {
    const { dir } = set();
    put(dir, 'tickets/bad id.md', '---\napp: g\npublicSolution: no\ncheck: c\n---\n# x\n');
    expect(() => selfcheck(dir)).toThrow(/id/);
  });
  it('a hidden file copied into the seed is listed as a leak, and so is the patch', () => {
    const { dir, s } = set();
    cpSync(join(dir, 'hidden', 'g1', 'test', 'hidden.test.js'), join(s, 'test', 'copy.js'));
    cpSync(join(dir, 'reference', 'g1.patch'), join(s, 'notes.txt'));
    expect(selfcheck(dir)[0]!.leak.sort()).toEqual(['notes.txt', 'test/copy.js']);
  });
  it('another seed that already holds the solution (in part of a file) is a leak, unless exposed.json declares it', () => {
    const { dir } = set();
    const solution = "exports.shoutLoudly = (n) => ('hi ' + n).toUpperCase();\nexports.whisperQuietly = (n) => ('hi ' + n).toLowerCase();\n";
    put(dir, 'reference/g1.patch', `--- a/src/greet.js\n+++ b/src/greet.js\n@@ -1 +1,3 @@\n exports.greet = (n) => 'hi ' + n;\n${solution.replace(/^(?=.)/gm, '+')}`);
    put(dir, 'seeds/other/src/greet.js', `// later code\n${solution}exports.extra = 1;\n`);
    expect(selfcheck(dir)[0]!.leak).toEqual(['seeds/other/src/greet.js']);
    put(dir, 'exposed.json', JSON.stringify({ g1: ['other'] }));
    expect(selfcheck(dir)[0]!.leak).toEqual([]);
    // In the ticket's own seed it is never excused.
    put(dir, 'seeds/g/src/greet.js', `exports.greet = (n) => 'hi ' + n;\n${solution}`);
    expect(selfcheck(dir)[0]!.leak).toEqual(['src/greet.js']);
  });
  it('a reference patch that does not apply, or a ticket whose seed already passes, shows in the flags', () => {
    const { dir } = set();
    put(dir, 'reference/g1.patch', 'not a patch\n');
    expect(selfcheck(dir)[0]).toMatchObject({ seedFails: true, referencePasses: false });
    const d2 = set();
    put(d2.dir, 'seeds/g/src/greet.js', SOLUTION);
    expect(selfcheck(d2.dir)[0]).toMatchObject({ seedFails: false });
  });
});

const REAL = process.env['BENCH_SET'] ?? '/home/user/factory-bench';
describe.skipIf(!existsSync(join(REAL, 'exposed.json')))('the bench set: exposed.json', () => {
  it('declares exactly the seeds that hold another ticket\'s solution', () => {
    expect(exposures(REAL)).toEqual(JSON.parse(readFileSync(join(REAL, 'exposed.json'), 'utf8')));
  });
});
