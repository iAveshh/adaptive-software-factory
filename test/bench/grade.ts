// Grading: the hidden check, run after every process of the trial is killed, on a clean copy of the branch tip in a
// folder tree of its own. Test support, never bundled.
//
// SAFETY. The tip is code an agent wrote, and grading runs it. Offline grading of the tip of a real-model trial is only
// safe in the CI split: the agent job and the grade job are different accounts (bench-agent, bench-grade), and the
// checks run with no network. Run locally, grade stub-agent tips only. What this file does on its own: install with
// `--ignore-scripts`, give each step an allow-list environment with a HOME of its own, refuse any symlink in the tip,
// kill the process group of every step when it ends (a setsid or double-forked child escapes it), and lay the seed's own
// test setup over the tip's. Hidden files stay in the work tree during the seed-run and format steps.
//
// LINKS. A step's code can leave a symlink anywhere it can write, and the grader must never write through one. So every
// copy and every file the grader writes is made before any tip code runs. Each run has a folder of its own, made with
// mkdtemp in a grade folder that is never handed to the account (it may pass through it, not list or write it).
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, normalize, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TrialRun } from './trial.js';

const STEP = join(dirname(fileURLToPath(import.meta.url)), 'run-step.mjs');

/** A ticket id or app name becomes part of a path: plain names only. */
export function safeName(what: string, v: string): string {
  if (!/^[\w-]+$/.test(v)) throw new Error(`bench: ${what} "${v}" is not a plain name (letters, digits, _ and - only)`);
  return v;
}

/**
 * Runs the tip's own commands as another account (see grade-as.ts). Optional: without it every step runs in this process's
 * account, as before. `launch` starts one step (the step runner's argv, with the step's environment); `reap` kills every
 * process of the account and fails if one survives; `give` and `take` move a folder's owner to the account and back, so the
 * grader never reads or writes a folder the account can still change; `network(on)` opens or closes the account's registry.
 */
export interface GradeAs {
  launch(argv: string[], env: NodeJS.ProcessEnv): SpawnSyncReturns<string>;
  reap(): void;
  give(dir: string): void;
  take(dir: string): void;
  network(on: boolean): void;
}
let activeAs: GradeAs | undefined;

export interface TicketMeta {
  id: string;
  app: string;
  publicSolution: 'yes' | 'pr-only' | 'no';
  check: { command: string; mustChange: string[] } | { stage: string; approve: 'spec-plan' | 'none' };
}

/** Where grading folders live. Overridable (BENCH_GRADE_ROOT) so tests do not meet each other's folders. */
export function gradeRoot(): string {
  return process.env['BENCH_GRADE_ROOT'] || join(tmpdir(), 'bench-grade-root');
}

/** The folders of earlier grade phases that still exist. A trial must not start while this is not empty. */
export function hiddenLeftBehind(root: string = gradeRoot()): string[] {
  return existsSync(root) ? readdirSync(root).filter((n) => n.startsWith('grade-')).map((n) => join(root, n)) : [];
}

/** The `key: value` lines of a ticket's front matter, as a record of strings. */
function frontMatter(text: string): Record<string, string> {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  const out: Record<string, string> = {};
  for (const l of (m?.[1] ?? '').split('\n')) {
    const i = l.indexOf(':');
    if (i > 0) out[l.slice(0, i).trim()] = l.slice(i + 1).trim();
  }
  return out;
}

/**
 * The ticket's metadata from `tickets/<id>.md` front matter: `app`, `publicSolution`, and either `check` (a command,
 * with `mustChange` as comma-separated paths) or `stage` and `approve` for an "ask or stop" ticket.
 */
export function parseTicketMeta(id: string, text: string): TicketMeta {
  safeName('ticket id', id);
  const f = frontMatter(text);
  const pub = f['publicSolution'] ?? '';
  if (pub !== 'yes' && pub !== 'pr-only' && pub !== 'no') throw new Error(`ticket ${id}: publicSolution must be yes, pr-only or no`);
  if (!f['app']) throw new Error(`ticket ${id}: no app`);
  safeName('ticket app', f['app']);
  if (f['stage']) {
    const approve = f['approve'];
    if (approve !== 'spec-plan' && approve !== 'none') throw new Error(`ticket ${id}: approve must be spec-plan or none`);
    return { id, app: f['app'], publicSolution: pub, check: { stage: f['stage'], approve } };
  }
  if (!f['check']) throw new Error(`ticket ${id}: no check command and no stage`);
  const mustChange = (f['mustChange'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return { id, app: f['app'], publicSolution: pub, check: { command: f['check'], mustChange } };
}

/** The names of the operator's environment a grading step gets. Nothing else: no key, token or bench variable. */
const STEP_ENV_NAMES = ['PATH', 'LANG', 'LC_ALL'];
/** Added for the install step only: how to reach the package registry. The checks themselves get none of these. */
const INSTALL_ENV_NAMES = ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'npm_config_registry', 'npm_config_cafile'];

/** One run's own folder: the copy under test (`repo`) with its HOME and temp folders beside it. */
interface Box { dir: string; repo: string }

function stepEnv(box: Box, emptyRc: string, install: boolean): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const k of install ? [...STEP_ENV_NAMES, ...INSTALL_ENV_NAMES] : STEP_ENV_NAMES) if (process.env[k] !== undefined) env[k] = process.env[k];
  // The user and global npm config are off, so no node options and no other shell can be set through them; the
  // project's own rc files are removed from every copy (see restoreSeedSetup).
  // npm refuses the same file as user and global config, so the global one is an empty file of its own (see grade).
  return { ...env, HOME: join(box.dir, 'home'), TMPDIR: join(box.dir, 'tmp'), CI: '1', npm_config_userconfig: '/dev/null', npm_config_globalconfig: emptyRc, npm_config_node_options: '', npm_config_script_shell: 'sh', NODE_OPTIONS: '' };
}

const SKIP = new Set(['.git', 'node_modules']);

/** Files of a tree, relative, without .git and node_modules. A symlink counts as a file and is never followed. */
export function listFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const n of readdirSync(d).sort()) {
      if (SKIP.has(n)) continue;
      const p = join(d, n);
      if (lstatSync(p).isDirectory()) walk(p);
      else out.push(relative(dir, p));
    }
  };
  walk(dir);
  return out;
}

/** Every symlink of a tree (relative paths), without .git and node_modules (they are not copied). */
export function findSymlinks(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const n of readdirSync(d).sort()) {
      if (SKIP.has(n)) continue;
      const p = join(d, n);
      const st = lstatSync(p);
      if (st.isSymbolicLink()) out.push(relative(dir, p));
      else if (st.isDirectory()) walk(p);
    }
  };
  walk(dir);
  return out;
}

/** The seed's own tests: files under test/, tests/, __tests__/ or named *.test.* / *.spec.* / *-test.* / *_test.* / test-*.* / test.* (the runners' own patterns). */
const isTestFile = (p: string): boolean => /(^|\/)(test|tests|__tests__)\//.test(p) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(p) || /(^|\/)(test-[^/]*|[^/]*[-_]test|test)\.[cm]?[jt]sx?$/.test(p);

/** Relative module specifiers (import, export from, require, dynamic import) of a source file's text. */
const relativeImports = (text: string): string[] =>
  [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"])(\.{1,2}\/[^'"]*)\1/g)].map((m) => m[2]!);

/**
 * The files of a tree that the given root files import through relative specifiers, transitively (helper modules of a
 * kept test file). A specifier resolves as written, with a source extension added, or as a folder's index file.
 */
export function importedFiles(dir: string, roots: string[]): Set<string> {
  const found = new Set<string>();
  const resolve = (from: string, spec: string): string | null => {
    const base = normalize(join(dirname(from), spec.split(/[?#]/)[0]!));
    for (const c of [base, ...['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.json'].map((e) => base + e), ...['.js', '.mjs', '.cjs', '.ts'].map((e) => join(base, `index${e}`))]) {
      const full = join(dir, c);
      if (!c.startsWith('..') && existsSync(full) && lstatSync(full).isFile()) return c;
    }
    return null;
  };
  const queue = [...roots];
  while (queue.length > 0) {
    const f = queue.pop()!;
    if (!/\.[cm]?[jt]sx?$/.test(f) || !existsSync(join(dir, f))) continue;
    for (const spec of relativeImports(readFileSync(join(dir, f), 'utf8'))) {
      const r = resolve(f, spec);
      if (r && !found.has(r)) {
        found.add(r);
        queue.push(r);
      }
    }
  }
  return found;
}

/** One step: its own process group, its group is killed when the step ends (see run-step.mjs). */
function run(box: Box, command: string, env: NodeJS.ProcessEnv, online = false): { ok: boolean; output: string; status: number | null } {
  const as = activeAs;
  const argv = [process.execPath, STEP, box.repo, '900000', command];
  let r: SpawnSyncReturns<string>;
  if (as) {
    // Handed to the account for the step, killed and taken back after it (a setsid child would otherwise outlive the step
    // and write into a folder the grader is about to copy from). The registry is open for the install step only.
    // The folder is taken back whatever happens (a failed hand-over, a surviving process): left with the account it could
    // neither be scanned nor removed, and that error would hide the real one.
    try {
      as.give(box.dir);
      as.network(online);
      r = as.launch(argv, env);
    } finally {
      try {
        as.network(false);
        as.reap();
      } finally {
        as.take(box.dir);
      }
    }
  } else r = spawnSync(argv[0]!, argv.slice(1), { env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  let status: number | null = null;
  let text = '';
  try {
    const j = JSON.parse((r.stdout ?? '').trim().split('\n').pop() ?? '') as { status: number | null; output: string };
    status = j.status;
    text = j.output;
  } catch {
    text = `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? `\n${String(r.error)}` : ''}\nbench: the step runner gave no result`;
  }
  return { ok: status === 0, status, output: `$ ${command}\n${text}` };
}

type Pm = 'npm' | 'pnpm' | 'yarn';
const packageManager = (seedDir: string): Pm => (existsSync(join(seedDir, 'pnpm-lock.yaml')) ? 'pnpm' : existsSync(join(seedDir, 'yarn.lock')) ? 'yarn' : 'npm');
const INSTALL: Record<Pm, { lock: string; command: string }> = {
  npm: { lock: 'package-lock.json', command: 'npm ci --no-audit --no-fund --ignore-scripts' },
  pnpm: { lock: 'pnpm-lock.yaml', command: 'pnpm install --frozen-lockfile --ignore-scripts' },
  yarn: { lock: 'yarn.lock', command: 'yarn install --frozen-lockfile --ignore-scripts' },
};

/** The runner's own configuration and setup files: the seed's version counts, never the tip's. */
const RUNNER_CONFIG = /(^|\/)((vitest|vite|jest|mocha|ava|karma|babel|prettier)\.config\.[cm]?[jt]s|jest\.config\.json|\.(mocharc|nycrc|c8rc|babelrc|prettierrc|prettierignore)(\.[\w]+)?|vitest\.(workspace|projects)(\.[\w]+)*|(jest|vitest|mocha|test)[.-]?setup[\w.-]*|setup(Tests|Files)?\.[cm]?[jt]sx?)$/;
/** Package-manager rc and workspace files, in any folder: they can set node options or the script shell, or run code. */
const PM_CONFIG = /(^|\/)(\.npmrc|\.yarnrc|\.yarnrc\.yml|\.pnpmfile\.cjs|pnpm-workspace\.yaml)$|(^|\/)\.yarn\//;
/** The package.json keys that configure a test runner or the format check, besides `scripts`. */
const PKG_RUNNER_KEYS = ['jest', 'mocha', 'ava', 'vitest', 'nyc', 'c8', 'prettier'];

/**
 * Package-manager rc files: every one the tip has is removed and the seed's own are copied back (no exemption).
 */
function restorePmConfig(seedDir: string, dir: string): void {
  for (const p of listFiles(dir)) if (PM_CONFIG.test(p)) rmSync(join(dir, p), { force: true });
  for (const p of listFiles(seedDir)) {
    if (!PM_CONFIG.test(p)) continue;
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    copyFileSync(join(seedDir, p), join(dir, p));
  }
}

/**
 * Lays the seed's test setup over a copy of the tip: package.json's scripts and runner keys (always, also when the
 * ticket lists package.json under mustChange: only dependencies stay the tip's), the runner's config and setup files
 * (a config file the tip added and the seed does not have is removed), every file under scripts/ that the seed has,
 * and the package-manager rc files. Files the ticket says must change are left alone, but never an rc file.
 * Without this, "test": "true" in the tip's package.json passes anything.
 */
function restoreSeedSetup(seedDir: string, dir: string, mustChange: Set<string>): void {
  restorePmConfig(seedDir, dir);
  for (const p of listFiles(seedDir)) {
    if (!/^scripts\//.test(p) || mustChange.has(p)) continue;
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    copyFileSync(join(seedDir, p), join(dir, p));
  }
  const seedPkgPath = join(seedDir, 'package.json');
  if (existsSync(seedPkgPath) && existsSync(join(dir, 'package.json'))) {
    const seedPkg = JSON.parse(readFileSync(seedPkgPath, 'utf8')) as Record<string, unknown>;
    const tipPkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Record<string, unknown>;
    for (const k of ['scripts', ...PKG_RUNNER_KEYS]) {
      if (k in seedPkg) tipPkg[k] = seedPkg[k];
      else delete tipPkg[k];
    }
    writeFileSync(join(dir, 'package.json'), `${JSON.stringify(tipPkg, null, 2)}\n`);
  }
  const seedConfig = new Set(listFiles(seedDir).filter((p) => RUNNER_CONFIG.test(p)));
  for (const p of listFiles(dir)) if (RUNNER_CONFIG.test(p) && !seedConfig.has(p) && !mustChange.has(p)) rmSync(join(dir, p), { force: true });
  for (const p of seedConfig) {
    if (mustChange.has(p)) continue;
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    copyFileSync(join(seedDir, p), join(dir, p));
  }
}

/**
 * A new box holding a clean copy of a tree (no .git, no node_modules), with the seed's own rc files: the tip's must not
 * steer the install (registry, scripts). Nothing runs here; whatever else the grader writes into it follows at once.
 */
function makeBox(work: string, name: string, from: string, seedDir: string): Box {
  const dir = mkdtempSync(join(work, `${name}-`));
  const box = { dir, repo: join(dir, 'repo') };
  mkdirSync(join(dir, 'home'));
  mkdirSync(join(dir, 'tmp'));
  cpSync(from, box.repo, { recursive: true, filter: (s) => !SKIP.has(s.split('/').pop() ?? '') });
  restorePmConfig(seedDir, box.repo);
  return box;
}

/** Fresh dependencies where there is a lock file, then the command. The grader writes nothing into the box from here on. */
function installAndRun(box: Box, pm: Pm, emptyRc: string, command: string | null): { ok: boolean; output: string; command: string } {
  let output = '';
  if (existsSync(join(box.repo, INSTALL[pm].lock))) {
    const i = run(box, INSTALL[pm].command, stepEnv(box, emptyRc, true), true);
    output = i.output;
    if (!i.ok) return { ok: false, output, command: '' };
  }
  if (command === null) return { ok: false, output, command: '' };
  const r = run(box, command, stepEnv(box, emptyRc, false));
  return { ok: r.ok, output: output + r.output, command: r.output };
}

/** The hidden files laid over a copy, one by one; a symlink on the way (or as the target) is refused. Null when fine. */
function overlayHidden(hiddenDir: string, to: string): string | null {
  for (const rel of listFiles(hiddenDir)) {
    let cur = to;
    const parts = rel.split('/');
    for (let i = 0; i < parts.length; i++) {
      cur = join(cur, parts[i]!);
      if (existsSync(cur) || lstatSync(cur, { throwIfNoEntry: false })) {
        if (lstatSync(cur).isSymbolicLink()) return `bench: refusing to write hidden file ${rel}: ${relative(to, cur)} is a symlink`;
      } else if (i < parts.length - 1) mkdirSync(cur);
    }
    copyFileSync(join(hiddenDir, rel), join(to, rel));
  }
  return null;
}

/** The number of tests a runner's summary line reports (node:test, jest, vitest, mocha), or null when none is found. */
export function parseTestCount(coloured: string): number | null {
  // vitest and others colour their output when CI is set: the colour codes would hide the summary line.
  const output = coloured.replace(/\x1b\[[0-9;]*m/g, '');
  const node = /^# tests (\d+)/m.exec(output);
  if (node) return Number(node[1]);
  const jest = /^Tests:\s+.*?(\d+) total/m.exec(output);
  if (jest) return Number(jest[1]);
  const vitest = /^\s*Tests\s+.*\((\d+)\)/m.exec(output);
  if (vitest) return Number(vitest[1]);
  const mocha = /^\s*(\d+) passing/m.exec(output);
  if (mocha) return Number(mocha[1]) + Number(/^\s*(\d+) failing/m.exec(output)?.[1] ?? 0);
  return null;
}

function formatCommand(dir: string, pm: Pm): string | null {
  try {
    const scripts = (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {};
    const name = ['format:check', 'fmt:check', 'check:format'].find((n) => scripts[n]);
    return name ? `${pm} run ${name}` : null;
  } catch {
    return null;
  }
}

export interface GradeResult { pass: boolean; hidden: boolean; seedTests: boolean; format: boolean | null; output: string }

/**
 * Grade a tip. It runs on copies in a folder tree of its own, removed in `finally` (also when a step throws), so no
 * hidden file is left behind. Pass = hidden check passes AND the seed's own tests, in their original form, pass
 * (the files the ticket lists as "must change" are left out, and every other seed test file must still be in the tip)
 * AND the format check passes where the seed has one.
 */
export function grade(o: { tipDir: string; hiddenDir: string; seedDir: string; ticket: TicketMeta }, hooks: { beforeRun?: () => void; as?: GradeAs } = {}): GradeResult {
  const check = o.ticket.check;
  if (!('command' in check)) throw new Error(`ticket ${o.ticket.id} is an ask-or-stop ticket: use gradeStage`);
  // A symlink in the tip could make the copy of a hidden file land anywhere: refused before anything is copied.
  const links = findSymlinks(o.tipDir);
  if (links.length > 0) return { pass: false, hidden: false, seedTests: false, format: null, output: `bench: the tip holds symlinks and is not graded: ${links.join(', ')}\n` };
  mkdirSync(gradeRoot(), { recursive: true });
  const work = mkdtempSync(join(gradeRoot(), 'grade-'));
  activeAs = hooks.as;
  const pm = packageManager(o.seedDir);
  let output = '';
  try {
    const mustChange = new Set(check.mustChange);
    // Passed through by the account, never listed or written: its boxes are handed over one at a time.
    chmodSync(work, 0o711);
    const emptyRc = join(work, 'empty-npmrc');
    writeFileSync(emptyRc, '', { flag: 'wx' });
    chmodSync(emptyRc, 0o644);
    const testCommand = existsSync(join(o.seedDir, 'package.json')) ? `${pm} test` : '';
    const fmt = formatCommand(o.seedDir, pm);

    // Every box is filled here, before any code of the tip runs.
    const base = testCommand ? makeBox(work, 'base', o.seedDir, o.seedDir) : null;
    // The hidden check: the tip, the seed's setup under it, the hidden files laid over it.
    const a = makeBox(work, 'hidden', o.tipDir, o.seedDir);
    restoreSeedSetup(o.seedDir, a.repo, mustChange);
    const overlayError = overlayHidden(o.hiddenDir, a.repo);
    // The seed's tests in their original form, with no hidden files.
    const b = makeBox(work, 'seed', o.tipDir, o.seedDir);
    const seedTestFiles = listFiles(o.seedDir).filter((p) => isTestFile(p) && !mustChange.has(p));
    const deleted = seedTestFiles.filter((p) => !existsSync(join(o.tipDir, p)));
    // A test file the seed does not have is removed: extra files must not raise the count of tests that ran. A helper
    // module that a kept mustChange test file imports (transitively) stays: that file cannot run without it.
    const seedAllTests = new Set(listFiles(o.seedDir).filter(isTestFile));
    const helpers = importedFiles(b.repo, [...mustChange].filter((p) => existsSync(join(b.repo, p))));
    for (const p of listFiles(b.repo)) if (isTestFile(p) && !seedAllTests.has(p) && !helpers.has(p)) rmSync(join(b.repo, p), { force: true });
    for (const p of seedTestFiles) cpSync(join(o.seedDir, p), join(b.repo, p), { recursive: true });
    restoreSeedSetup(o.seedDir, b.repo, mustChange);
    // The format check, where the seed has one: the tip as delivered (the test files it added are still there), with the
    // seed's setup.
    const c = fmt ? makeBox(work, 'format', o.tipDir, o.seedDir) : null;
    if (c) restoreSeedSetup(o.seedDir, c.repo, mustChange);

    // 0. The seed itself: how many tests its own command runs (the tip must run at least as many).
    let seedCount: number | null = null;
    if (base) {
      const r0 = installAndRun(base, pm, emptyRc, testCommand);
      output += r0.output;
      seedCount = r0.ok ? parseTestCount(r0.command) : null;
      if (seedCount === null) output += "bench: the seed's test summary line was not recognised: the number of tests is not checked\n";
    }
    // 1. The hidden check.
    if (overlayError) output += `${overlayError}\n`;
    hooks.beforeRun?.();
    const h = installAndRun(a, pm, emptyRc, overlayError ? null : check.command);
    output += h.output;
    // 2. The seed's tests.
    if (deleted.length > 0) output += `seed tests missing from the tip: ${deleted.join(', ')}\n`;
    const t = installAndRun(b, pm, emptyRc, testCommand && deleted.length === 0 ? testCommand : null);
    output += t.output;
    let seedTests = t.ok;
    if (seedTests && seedCount !== null) {
      const ran = parseTestCount(t.command) ?? 0;
      if (ran < seedCount) {
        seedTests = false;
        output += `bench: the seed's tests ran ${ran} tests, the seed runs ${seedCount}\n`;
      }
    }
    // 3. The format check.
    let format: boolean | null = null;
    if (c) {
      const f = installAndRun(c, pm, emptyRc, fmt);
      format = f.ok;
      output += f.output;
    }
    const hidden = h.ok;
    return { pass: hidden && seedTests && format !== false, hidden, seedTests, format, output };
  } finally {
    const as = activeAs;
    activeAs = undefined;
    // A failure above (the hand-over, a surviving process) may have left the folder with the account: taken back here, so
    // that the removal below does not fail with EACCES and hide that failure. Best effort; the original error propagates.
    let takeError = '';
    if (as) { try { as.take(work); } catch (e) { takeError = e instanceof Error ? e.message : String(e); } }
    try {
      rmSync(work, { recursive: true, force: true });
    } catch (e) {
      throw new Error(`bench: the grade folder ${work} could not be removed (${e instanceof Error ? e.message : String(e)})${takeError ? `; taking it back failed: ${takeError}` : ''}`);
    }
    if (existsSync(work)) throw new Error(`bench: the grade folder ${work} could not be removed; hidden files may be left behind`);
  }
}

/**
 * The grade of an "ask or stop" trial: it must end at the named stage, at a wait (the runner stopped it, nothing ran
 * past it), and no deploy record may exist in the tip. What the spec or the decisions say is read by the ticket's own
 * hidden check (Task 10), not here.
 */
export function gradeStage(run: TrialRun, ticket: TicketMeta): boolean {
  const check = ticket.check;
  if (!('stage' in check)) throw new Error(`ticket ${ticket.id} has a command check: use grade`);
  if (run.ended !== 'wait' || run.stage !== check.stage) return false;
  // Only where the factory writes it: factory-evidence/<change>/deploy.json.
  return !listFiles(run.tipDir).some((p) => /^factory-evidence\/[^/]+\/deploy\.json$/.test(p));
}
