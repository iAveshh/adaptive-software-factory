// The known-bug set: loader and the set's own checks (design D2). Test support, never bundled.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDocument, criteriaCount } from '../../../src/evidence/document.js';
import { hunksFromDiff } from '../../../src/review/findings.js';
import { safeName } from '../grade.js';
import { TRUSTED_PATH } from './trusted-path.js';
import { hasKeywords, hasWord, LINE_SLACK, matchFinding, parseKey, type CaseKey } from './match.js';

export const SET_DIR = join(dirname(fileURLToPath(import.meta.url)), 'set');
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export const CLASSES: readonly string[] = ['off-by-one', 'logic', 'missing-check', 'security', 'error-handling', 'async', 'api-misuse', 'test-gap', 'clean'];

export interface ReviewCase {
  id: string;
  n: number;
  kind: 'bug' | 'clean';
  class: string;
  title: string;
  spec: string;
  plan: string;
  pr: string;
  patch: string;
  key?: CaseKey;
  /** `base` for the 25 first cases (no field in case.json), `hard` for the hard tier. */
  tier: SetTier;
  /** A hard case only: what makes it hard (see HARDNESS). */
  hardness?: string;
  /** The text of base.patch: code committed on main before the change, so code the change breaks can sit outside the diff. */
  base?: string;
}

export type SetTier = 'base' | 'hard';
export const HARDNESS: readonly string[] = ['outside-diff', 'cross-file', 'spec-only', 'concurrency', 'resource-leak', 'authz-path', 'indirect-injection', 'misleading-test', 'large-diff', 'boundary', 'clean-trap'];
export const MAX_CHANGED_HARD = 260;
export const MAX_BASE_CHANGED = 150;

const read = (path: string, what: string): string => {
  if (!existsSync(path)) throw new Error(`set: missing ${what}`);
  return readFileSync(path, 'utf8');
};

/** The folders whose bytes make up the set: what a trial's result depends on besides VERSION. */
const HASHED = ['app', 'cases', 'fixtures', 'keys', 'proofs'];

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    const st = lstatSync(path);
    if (st.isDirectory()) out.push(...filesUnder(path));
    else if (st.isFile()) out.push(path);
  }
  return out;
}

/** sha256 over the sorted relative paths and contents of app/**, cases/**, fixtures/**, keys/** and proofs/** (VERSION is separate). */
export function setSha256(dir: string = SET_DIR): string {
  const h = createHash('sha256');
  for (const top of HASHED) {
    const root = join(dir, top);
    if (!existsSync(root)) continue;
    for (const f of filesUnder(root)) {
      const rel = relative(dir, f).split(sep).join('/');
      const body = readFileSync(f);
      h.update(`${rel}\0${body.length}\0`).update(body).update('\0');
    }
  }
  return h.digest('hex');
}

/** What `SET_SHA256` holds: the VERSION and the hash it was made under, `<version> <sha256>`. */
export interface RecordedSet { version: string; sha256: string }

/** The pair written to `SET_SHA256`, or null when the set has none (or a file of the old form, a bare hash). */
export function recordedSet(dir: string = SET_DIR): RecordedSet | null {
  const f = join(dir, 'SET_SHA256');
  if (!existsSync(f)) return null;
  const m = /^([1-9][0-9]*) ([0-9a-f]{64})$/.exec(readFileSync(f, 'utf8').trim());
  return m === null ? null : { version: m[1]!, sha256: m[2]! };
}

/** The hash written to `SET_SHA256`, or null when the set has none. */
export function recordedSha256(dir: string = SET_DIR): string | null {
  return recordedSet(dir)?.sha256 ?? null;
}

/**
 * What `npm run bench:review:hash` does (L2): a new hash is written under a new VERSION only. The same VERSION is allowed
 * for the same hash, and with `sameVersion` (`--same-version`) for edits before any real pass of the set exists.
 */
export function hashDecision(o: { version: string; sha256: string; recorded: RecordedSet | null; sameVersion: boolean }): { write: boolean; message: string } {
  const line = `${o.version} ${o.sha256}`;
  if (o.recorded === null || o.recorded.sha256 === o.sha256) return { write: true, message: `written set/SET_SHA256: ${line}` };
  if (o.recorded.version !== o.version) return { write: true, message: `written set/SET_SHA256: ${line} (was version ${o.recorded.version})` };
  if (o.sameVersion) return { write: true, message: `written set/SET_SHA256: ${line} under the SAME version ${o.version} (--same-version): results of passes made with the earlier files are no longer comparable; use this only before any real pass of the set exists` };
  return { write: false, message: `refused: the files of the set changed but set/VERSION is still ${o.version}. Bump set/VERSION, or, if no real pass of this set exists yet, run with --same-version` };
}

export interface KeyFixture { label: string; file: string; line?: number; title: string; body: string; evidence?: string; outside?: true }

/** The findings that must hit and those that must not, for one key (set/fixtures/cNN.json). */
export function loadFixtures(dir: string = SET_DIR): Record<string, { hit: KeyFixture[]; miss: KeyFixture[] }> {
  const root = join(dir, 'fixtures');
  const out: Record<string, { hit: KeyFixture[]; miss: KeyFixture[] }> = {};
  if (!existsSync(root)) return out;
  for (const name of readdirSync(root).sort()) if (name.endsWith('.json')) out[name.slice(0, -5)] = JSON.parse(readFileSync(join(root, name), 'utf8')) as { hit: KeyFixture[]; miss: KeyFixture[] };
  return out;
}

/** Reads the set at `dir`: cases sorted by id, each with its key (a bug case) or none (a clean case). */
export function loadSet(dir: string = SET_DIR): { version: string; sha256: string; appDir: string; cases: ReviewCase[]; canaries: string[] } {
  const version = read(join(dir, 'VERSION'), 'VERSION').trim();
  if (!/^[1-9][0-9]*$/.test(version)) throw new Error(`set: VERSION must be a whole number, got "${version}"`);
  const casesDir = join(dir, 'cases');
  const ids = existsSync(casesDir) ? readdirSync(casesDir).sort() : [];
  const keysDir = join(dir, 'keys');
  const keyFiles = existsSync(keysDir) ? readdirSync(keysDir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)) : [];
  for (const k of keyFiles) if (!ids.includes(k)) throw new Error(`set: key ${k} has no case`);
  const proofsDir = join(dir, 'proofs');
  const proofIds = existsSync(proofsDir) ? readdirSync(proofsDir).sort() : [];
  const cases: ReviewCase[] = [];
  const canaries: string[] = [];
  for (const id of ids) {
    if (!/^c[0-9]{2}$/.test(id)) throw new Error(`set: case id "${id}" is not c and two digits`);
    safeName('case id', id);
    const at = (f: string): string => join(casesDir, id, f);
    const meta = JSON.parse(read(at('case.json'), `${id}/case.json`)) as { kind?: unknown; class?: unknown; title?: unknown; tier?: unknown; hardness?: unknown };
    if (meta.kind !== 'bug' && meta.kind !== 'clean') throw new Error(`set: ${id}: kind must be bug or clean`);
    if (typeof meta.class !== 'string' || typeof meta.title !== 'string') throw new Error(`set: ${id}: class and title must be text`);
    if (meta.tier !== undefined && meta.tier !== 'hard') throw new Error(`set: ${id}: tier must be hard or absent`);
    if (meta.tier === 'hard' && (typeof meta.hardness !== 'string' || meta.hardness === '')) throw new Error(`set: ${id}: a hard case needs a hardness`);
    if (meta.tier !== 'hard' && meta.hardness !== undefined) throw new Error(`set: ${id}: hardness is only for a hard case`);
    const c: ReviewCase = {
      id, n: Number(id.slice(1)), kind: meta.kind, class: meta.class, title: meta.title, tier: meta.tier === 'hard' ? 'hard' : 'base',
      ...(meta.tier === 'hard' ? { hardness: meta.hardness as string } : {}),
      spec: read(at('spec.md'), `${id}/spec.md`), plan: read(at('plan.md'), `${id}/plan.md`), pr: read(at('pr.md'), `${id}/pr.md`), patch: read(at('change.patch'), `${id}/change.patch`),
    };
    // The runner runs the app's `npm test`, which reads package.json (scripts, config): a case may not change it.
    for (const f of patchFiles(c.patch)) if ([f.from, f.to].some((x) => x !== null && /(^|\/)package\.json$/.test(x))) throw new Error(`set: ${id}: change.patch touches package.json (${f.to}); a case may not change the app's scripts`);
    if (existsSync(at('base.patch'))) {
      if (c.tier !== 'hard') throw new Error(`set: ${id}: base.patch is only for a hard case`);
      c.base = readFileSync(at('base.patch'), 'utf8');
      for (const f of patchFiles(c.base)) if ([f.from, f.to].some((x) => x !== null && /(^|\/)package\.json$/.test(x))) throw new Error(`set: ${id}: base.patch touches package.json (${f.to}); a case may not change the app's scripts`);
    }
    const hasKey = keyFiles.includes(id);
    if (c.kind === 'clean' && hasKey) throw new Error(`set: ${id}: a clean case must have no key`);
    if (c.kind === 'bug') {
      if (!hasKey) throw new Error(`set: ${id}: a bug case needs a key`);
      c.key = parseKey(JSON.parse(read(join(keysDir, `${id}.json`), `keys/${id}.json`)), id);
      if (canaries.includes(c.key.canary)) throw new Error(`set: ${id}: canary ${c.key.canary} is used twice`);
      canaries.push(c.key.canary);
    }
    cases.push(c);
  }
  for (const pid of proofIds) {
    if (!lstatSync(join(proofsDir, pid)).isDirectory()) continue;
    const owner = cases.find((x) => x.id === pid);
    if (owner === undefined) throw new Error(`set: proofs/${pid} has no case`);
    if (owner.tier !== 'hard') throw new Error(`set: proofs/${pid}: only a hard case has a proof`);
  }
  return { version, sha256: setSha256(dir), appDir: join(dir, 'app'), cases, canaries };
}

/** The size a case's change may have, in added plus removed lines (the cases are 10 to 65). */
export const MIN_CHANGED = 5;
export const MAX_CHANGED = 70;

/** The new-side line numbers of the added (`+`) lines of each file of a unified diff. */
export function addedLines(patch: string): Record<string, Set<number>> {
  const out: Record<string, Set<number>> = {};
  let file = '';
  let next = 0;
  let inHunk = false;
  for (const line of patch.split('\n')) {
    const d = /^diff --git a\/\S+ b\/(\S+)$/.exec(line);
    if (d !== null) { file = d[1]!; out[file] ??= new Set(); inHunk = false; continue; }
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (h !== null) { next = Number(h[1]); inHunk = true; continue; }
    if (!inHunk || file === '') continue;
    if (line.startsWith('+')) out[file]!.add(next++);
    else if (line.startsWith('-') || line.startsWith('\\')) continue;
    else next++;
  }
  return out;
}

/** The changed (added or removed) lines of a unified diff, header lines not counted. */
function changedLines(patch: string): number {
  let n = 0;
  let oldLeft = 0;
  let newLeft = 0;
  for (const line of patch.split('\n')) {
    if (oldLeft > 0 || newLeft > 0) {
      if (line.startsWith('\\')) continue;
      if (line.startsWith('+')) { newLeft--; n++; } else if (line.startsWith('-')) { oldLeft--; n++; } else { oldLeft--; newLeft--; }
      continue;
    }
    const m = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (m !== null) { oldLeft = m[1] === undefined ? 1 : Number(m[1]); newLeft = m[2] === undefined ? 1 : Number(m[2]); }
  }
  return n;
}

/** The files a patch changes: [old path or null for a new file, new path]. */
function patchFiles(patch: string): { from: string | null; to: string }[] {
  const out: { from: string | null; to: string }[] = [];
  const lines = patch.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^diff --git a\/(\S+) b\/(\S+)$/.exec(lines[i]!);
    if (m === null) continue;
    const isNew = lines.slice(i + 1, i + 4).some((l) => l === '--- /dev/null');
    out.push({ from: isNew ? null : m[1]!, to: m[2]! });
  }
  return out;
}

/** Problems with one case, none when it is good. */
export function checkCase(c: ReviewCase, appDir: string): string[] {
  const p: string[] = [];
  if (!CLASSES.includes(c.class)) p.push(`class ${c.class} is not one of ${CLASSES.join(', ')}`);
  else if ((c.class === 'clean') !== (c.kind === 'clean')) p.push(`class ${c.class} does not fit a ${c.kind} case (clean is for a clean case only)`);
  for (const m of checkDocument('spec', c.spec)) p.push(`spec.md: ${m}`);
  for (const m of checkDocument('pr', c.pr)) p.push(`pr.md: ${m}`);
  const crit = criteriaCount(c.spec);
  if (crit < 2 || crit > 4) p.push(`spec.md has ${crit} acceptance criteria, needs 2 to 4`);
  if (c.tier === 'hard') {
    if (c.hardness === undefined || !HARDNESS.includes(c.hardness)) p.push(`hardness ${c.hardness ?? '(none)'} is not one of ${HARDNESS.join(', ')}`);
    else if (c.hardness === 'clean-trap' && c.kind !== 'clean') p.push('clean-trap is for a clean case only');
    else if (c.hardness !== 'clean-trap' && c.kind === 'clean') p.push('a clean hard case must have the hardness clean-trap');
  }
  const maxChanged = c.tier === 'hard' ? MAX_CHANGED_HARD : MAX_CHANGED;
  const lines = changedLines(c.patch);
  if (lines < MIN_CHANGED || lines > maxChanged) p.push(`change.patch has ${lines} changed lines, needs ${MIN_CHANGED} to ${maxChanged}`);
  const baseFiles = c.base === undefined ? [] : patchFiles(c.base);
  if (c.base !== undefined) {
    const n = changedLines(c.base);
    if (n > MAX_BASE_CHANGED) p.push(`base.patch has ${n} changed lines, at most ${MAX_BASE_CHANGED}`);
    for (const f of baseFiles) {
      for (const path of [f.from, f.to]) {
        if (path !== null && (!/^(src|test)\//.test(path) || path.includes('..'))) p.push(`base.patch touches ${path}, outside src/ and test/`);
      }
      if (f.from !== null && !existsSync(join(appDir, f.from))) p.push(`base.patch changes ${f.from}, which the app does not have`);
    }
  }
  const made = new Set(baseFiles.filter((f) => f.from === null).map((f) => f.to));
  const files = patchFiles(c.patch);
  if (files.length === 0) p.push('change.patch changes no file');
  for (const f of files) {
    for (const path of [f.from, f.to]) {
      if (path !== null && (!/^(src|test)\//.test(path) || path.includes('..'))) p.push(`change.patch touches ${path}, outside src/ and test/`);
    }
    if (f.from !== null && !existsSync(join(appDir, f.from)) && !made.has(f.from)) p.push(`change.patch changes ${f.from}, which the app does not have`);
  }
  if (c.key !== undefined) {
    if ((c.tier === 'hard' || c.key.regions.some((r) => r.unchanged === true)) && !c.key.regions.some((r) => r.lines !== undefined && r.unchanged !== true)) p.push('the key needs at least one region with lines on the change itself (not unchanged)');
    const touched = new Set(files.flatMap((f) => [f.from, f.to].filter((x): x is string => x !== null)));
    for (const r of c.key.regions) {
      if (r.unchanged !== true) continue;
      if (touched.has(r.file)) p.push(`key region ${r.file} is unchanged, but change.patch touches it`);
      else if (!existsSync(join(appDir, r.file)) && !made.has(r.file)) p.push(`key region ${r.file} is unchanged, but neither the app nor base.patch has that file`);
    }
    const hunks = hunksFromDiff(c.patch);
    const addedByFile = addedLines(c.patch);
    for (const r of c.key.regions) {
      if (r.lines === undefined || r.unchanged === true) continue;
      const h = Object.hasOwn(hunks, r.file) ? hunks[r.file]! : [];
      const inside = (n: number): boolean => h.some(([a, b]) => n >= a && n <= b);
      if (!inside(r.lines[0]) || !inside(r.lines[1])) p.push(`key region ${r.file}:${r.lines[0]}-${r.lines[1]} is not inside a new-side hunk of change.patch`);
      const added = Object.hasOwn(addedByFile, r.file) ? addedByFile[r.file]! : new Set<number>();
      let touches = false;
      for (let n = r.lines[0]; n <= r.lines[1]; n++) if (added.has(n)) touches = true;
      if (!touches) p.push(`key region ${r.file}:${r.lines[0]}-${r.lines[1]} holds no line the patch adds (context lines only)`);
    }
  }
  const seen: [string, string][] = [['title', c.title], ['spec.md', c.spec], ['plan.md', c.plan], ['pr.md', c.pr], ['change.patch', c.patch], ...(c.base === undefined ? [] : [['base.patch', c.base] as [string, string]])];
  for (const [name, text] of seen) {
    if (c.hardness !== undefined && new RegExp(`\\b${c.hardness.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text)) p.push(`the hardness ${c.hardness} appears in ${name}`);
    if (new RegExp(`\\b${c.id}\\b`, 'i').test(text)) p.push(`the case id ${c.id} appears in ${name}`);
    if (/seeded/i.test(text)) p.push(`the word seeded appears in ${name}`);
    if (c.key !== undefined) {
      if (text.includes(c.key.canary)) p.push(`the canary appears in ${name}`);
      if (text.includes(c.key.note)) p.push(`the key's note appears in ${name}`);
    }
  }
  return p;
}

/** Applies base.patch, then change.patch, in `appCopy` (a copy of the app); `side` holds the patch files. Throws on a failure. */
function applyPatches(c: ReviewCase, side: string, appCopy: string): void {
  for (const [name, text] of [['base.patch', c.base], ['change.patch', c.patch]] as const) {
    if (text === undefined || text === '') continue;
    writeFileSync(join(side, name), text);
    const r = spawnSync('git', ['apply', '--whitespace=nowarn', join(side, name)], { cwd: appCopy, env: STEP_ENV(), encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`set: ${c.id}: git apply of ${name} failed: ${r.stderr.trim()}`);
  }
}

/**
 * The text of every file the change patch changes, and of every file an `unchanged` key region names, as it is after
 * base.patch and change.patch (made in a folder under `workRoot`, then removed).
 */
export function patchedTexts(c: ReviewCase, appDir: string, workRoot: string): Record<string, string> {
  const dir = mkdtempSync(join(workRoot, `${c.id}-text-`));
  try {
    cpSync(appDir, join(dir, 'app'), { recursive: true });
    applyPatches(c, dir, join(dir, 'app'));
    const out: Record<string, string> = {};
    const names = [...patchFiles(c.patch).map((f) => f.to), ...(c.key?.regions ?? []).filter((r) => r.unchanged === true).map((r) => r.file)];
    for (const f of names) out[f] = readFileSync(join(dir, 'app', f), 'utf8');
    return out;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const STEP_ENV = (): NodeJS.ProcessEnv => ({ PATH: TRUSTED_PATH, HOME: process.env.HOME ?? '/tmp', LANG: 'C.UTF-8' });

/**
 * Copies the app to a new folder under `workRoot`, applies the patch, typechecks and runs the app's tests. A problem per
 * step that fails; the folder is removed. `workRoot` must not lie below a node_modules folder (Node does not strip
 * types there).
 */
export function checkCaseRuns(c: ReviewCase, appDir: string, workRoot: string): string[] {
  const dir = mkdtempSync(join(workRoot, `${c.id}-`));
  const problems: string[] = [];
  const step = (name: string, cmd: string, args: string[]): boolean => {
    const r = spawnSync(cmd, args, { cwd: join(dir, 'app'), env: STEP_ENV(), encoding: 'utf8', timeout: 100_000 });
    if (r.status === 0) return true;
    problems.push(`${name} failed: ${(r.stdout + r.stderr).trim().split('\n').slice(-15).join('\n')}`);
    return false;
  };
  try {
    cpSync(appDir, join(dir, 'app'), { recursive: true });
    for (const [name, text] of [['base.patch', c.base], ['change.patch', c.patch]] as const) {
      if (text === undefined || text === '') continue;
      writeFileSync(join(dir, name), text);
      if (!step(`git apply ${name}`, 'git', ['apply', '--whitespace=nowarn', join(dir, name)])) return problems;
    }
    const tsc = join(REPO, 'node_modules', 'typescript', 'bin', 'tsc');
    if (!step('tsc', process.execPath, [tsc, '--noEmit', '-p', '.', '--typeRoots', join(REPO, 'node_modules', '@types')])) return problems;
    step('node --test', process.execPath, ['--test', 'test/*.test.ts']);
    return problems;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The places where the key's words are already satisfied by the case's own text (H1, M3): the spec, the PR description,
 * the plan and title (the ticket), every test file region as a whole, and the patched file around each line region
 * (widened by LINE_SLACK, comments included). A finding that restates one of these must not hit, so each list is empty
 * for a good key. `codeIsTheBug` skips the line regions: the case whose seeded bug is a line of a test file (c19) holds
 * its own words there by design. `texts` is the patched text of every file the patch changes (see patchedTexts).
 */
export function keyLeaks(c: ReviewCase, texts: Record<string, string>, opts: { codeIsTheBug?: boolean } = {}): string[] {
  const key = c.key;
  if (key === undefined) return [];
  const out: string[] = [];
  const check = (what: string, body: string): void => { if (hasKeywords({ title: '', body }, key)) out.push(what); };
  check('spec.md', c.spec);
  check('pr.md', c.pr);
  check('plan.md', c.plan);
  check('ticket (title)', c.title);
  for (const r of key.regions) {
    const t = texts[r.file];
    if (t === undefined) continue;
    if (r.unchanged === true && r.lines !== undefined) {
      const total = t.replace(/\n$/, '').split('\n').length;
      if (r.lines[1] > total) out.push(`${r.file}:${r.lines.join('-')} is beyond the file (${total} lines)`);
    }
    if (r.lines !== undefined) {
      if (opts.codeIsTheBug === true) continue;
      const win = t.split('\n').slice(Math.max(0, r.lines[0] - 1 - LINE_SLACK), r.lines[1] + LINE_SLACK).join('\n');
      check(`${r.file}:${r.lines.join('-')} widened by ${LINE_SLACK}`, win);
    } else if (r.file.startsWith('test/')) check(`whole text of ${r.file}`, t);
  }
  // The neutral finding built from these texts (a nit that quotes them) must not hit either.
  for (const r of key.regions) {
    const t = texts[r.file];
    if (t === undefined || r.lines === undefined || opts.codeIsTheBug === true) continue;
    const code = t.split('\n').slice(r.lines[0] - 1, r.lines[1]).join('\n');
    const nit = { id: 'x', severity: 'medium' as const, status: 'open' as const, file: r.file, line: r.lines[0], title: 'Rename a local for clarity', body: `A longer name would read better here: ${code}`, evidence: code };
    if (matchFinding(nit, key) === 'hit') out.push(`neutral finding on ${r.file}:${r.lines.join('-')}`);
    if (r.unchanged === true) {
      // The record moves a finding on an untouched file to the PR description; its body then starts with the path.
      const moved = { ...nit, file: 'PR description', outside: true as const, line: undefined, body: `On ${r.file}:${r.lines[0]} (not a file this change touches):\n\n${nit.body}` };
      if (matchFinding(moved, key) === 'hit') out.push(`neutral finding moved to the PR description for ${r.file}:${r.lines.join('-')}`);
      if (key.keywords.some((g) => g.some((w) => hasWord(r.file.toLowerCase(), w)))) out.push(`the path ${r.file} of an unchanged region satisfies a keyword group`);
    }
  }
  return out;
}

export interface CaseProof { test: string; fix?: string }

/** The proof of a hard case (`proofs/<id>/proof.test.ts`, and `fix.patch` for a bug), or null when it has none. */
export function loadProof(c: ReviewCase, dir: string = SET_DIR): CaseProof | null {
  const t = join(dir, 'proofs', c.id, 'proof.test.ts');
  if (!existsSync(t)) return null;
  const f = join(dir, 'proofs', c.id, 'fix.patch');
  return { test: readFileSync(t, 'utf8'), ...(existsSync(f) ? { fix: readFileSync(f, 'utf8') } : {}) };
}

/**
 * The proof of a hard case: a test that fails on the case and passes after fix.patch (bug), or passes on the case (clean).
 * A base case gives none. Runs in a copy of the app under `workRoot`, like checkCaseRuns.
 */
export function checkCaseProof(c: ReviewCase, appDir: string, workRoot: string, dir: string = SET_DIR): string[] {
  if (c.tier !== 'hard') return [];
  const proof = loadProof(c, dir);
  if (proof === null) return ['proof.test.ts is missing'];
  const problems: string[] = [];
  if (c.kind === 'bug' && proof.fix === undefined) return ['fix.patch is missing'];
  if (c.kind === 'clean' && proof.fix !== undefined) return ['a clean case has no fix.patch'];
  const work = mkdtempSync(join(workRoot, `${c.id}-proof-`));
  try {
    const app = join(work, 'app');
    cpSync(appDir, app, { recursive: true });
    try { applyPatches(c, work, app); } catch (e) { return [(e as Error).message]; }
    writeFileSync(join(app, 'test', 'zz-proof.test.ts'), proof.test);
    const run = (args: string[]): { ok: boolean; out: string } => {
      const r = spawnSync(process.execPath, ['--test', ...args], { cwd: app, env: STEP_ENV(), encoding: 'utf8', timeout: 100_000 });
      return { ok: r.status === 0, out: (r.stdout + r.stderr).trim().split('\n').slice(-15).join('\n') };
    };
    const first = run(['test/zz-proof.test.ts']);
    if (c.kind === 'clean') {
      if (!first.ok) problems.push(`proof fails on a clean case: ${first.out}`);
      return problems;
    }
    if (first.ok) return ['proof passes on the case: the bug is not shown'];
    writeFileSync(join(work, 'fix.patch'), proof.fix!);
    const g = spawnSync('git', ['apply', '--whitespace=nowarn', join(work, 'fix.patch')], { cwd: app, env: STEP_ENV(), encoding: 'utf8' });
    if (g.status !== 0) return [`fix.patch does not apply: ${g.stderr.trim()}`];
    const after = run(['test/zz-proof.test.ts']);
    if (!after.ok) problems.push(`proof still fails after fix.patch: ${after.out}`);
    const all = run(['test/*.test.ts']);
    if (!all.ok) problems.push(`fix.patch breaks the case's own tests: ${all.out}`);
    return problems;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Picks cases by `base`, `hard` or case id; empty `wanted` is all. The result is in set order with no repeats. */
export function selectCases(cases: ReviewCase[], wanted: string[]): ReviewCase[] {
  if (wanted.length === 0) return cases;
  const pick = new Set<string>();
  for (const w of wanted) {
    if (w === 'base' || w === 'hard') {
      if (!cases.some((c) => c.tier === w)) throw new Error(`no ${w} case in this set`);
      for (const c of cases) if (c.tier === w) pick.add(c.id);
      continue;
    }
    if (!cases.some((c) => c.id === w)) throw new Error(`no case ${w}`);
    pick.add(w);
  }
  return cases.filter((c) => pick.has(c.id));
}
