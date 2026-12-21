/**
 * The work-tree steps of `factory run` (src/local/run.ts): the trusted meta.json, the agent's work files, the
 * protected-path check and the evidence commit.
 */
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { metaSignIn } from '../cli/evidence.js';
import type { FactoryConfig, Harness, Tier } from '../config/schema.js';
import { createEvidenceFolder, writeEvidence, type EvidenceFolder } from '../evidence/folder.js';
import { requiredGates } from '../gates/gates.js';
import { PROTECTED_PATHS } from '../install/install.js';
import { raiseOnly } from '../risk/tier.js';
import { FACTORY_VERSION } from '../version.js';
import type { Git } from './trusted-facts.js';

const FLAT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
/**
 * Records only the workflow writes (trusted test results, the deploy record and the AI review records): a local run
 * never commits them.
 */
export const CI_OWNED: readonly string[] = [
  'deploy.json', 'test-output.txt', 'test-result.json', 'ai-review.json', 'ai-review-replies.json', 'ai-review-decisions.json', 'ai-review-posted.json',
  // The ticket snapshot (factory run writes it itself at draft-spec, never the agent) and the baseline (CI's).
  'ticket.md', 'baseline.json',
  // The network record (the workflow's trusted steps write it; a local run has no limit and says so in meta.json).
  'network.json',
];
const MAX_EVIDENCE = 5 * 1024 * 1024;

const isLink = (p: string): boolean => {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

export interface PreparedEvidence {
  folder: EvidenceFolder;
  /** meta.json as this command wrote it before the run: the agent's edits to it never reach the commit. */
  meta: Record<string, unknown>;
  /** cost.json before the run. */
  cost: string | null;
}

/**
 * As the workflow's effective_tier: `evidence init` when meta.json is missing, a raise when the trusted tier is higher
 * (localStage's tier is never lower than meta.json's). Written directly: meta.json is reserved for trusted commands.
 */
export function prepareEvidence(worktree: string, changeId: string, config: FactoryConfig, tier: Tier): PreparedEvidence {
  const base = join(worktree, 'factory-evidence');
  const root = join(base, changeId);
  if (isLink(base) || isLink(root)) throw new Error('the evidence folder is a symlink');
  const folder: EvidenceFolder = { root, changeId };
  const metaPath = join(root, 'meta.json');
  if (!existsSync(metaPath)) {
    createEvidenceFolder(base, changeId, { factoryVersion: FACTORY_VERSION, ...metaSignIn(config), tier, gates: requiredGates(config, tier), docStandard: 2 });
  } else {
    let old: Record<string, unknown> = {};
    try {
      old = JSON.parse(readFileSync(metaPath, 'utf8')) as Record<string, unknown>;
    } catch {
      /* unreadable: rewritten */
    }
    const t = old['tier'];
    const current: Tier | null = t === 'low' || t === 'medium' || t === 'high' ? t : null;
    if (current === null || raiseOnly(current, tier) !== current) {
      const meta = { ...old, factoryVersion: typeof old['factoryVersion'] === 'string' ? old['factoryVersion'] : FACTORY_VERSION, tier, gates: requiredGates(config, tier) };
      writeEvidence(folder, 'meta.json', JSON.stringify(meta, null, 2));
    }
  }
  const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as Record<string, unknown>;
  const costPath = join(root, 'cost.json');
  return { folder, meta, cost: existsSync(costPath) && !isLink(costPath) ? readFileSync(costPath, 'utf8') : null };
}

/**
 * factory-work/ (git-ignored, removed before the commit): the ticket text as the workflow's ticket step writes it,
 * and the files this change touches since the default branch.
 */
export async function writeWorkFiles(git: Git, worktree: string, baseSha: string, ticketText: string): Promise<void> {
  if ((await git(['ls-tree', '--name-only', 'HEAD', '--', 'factory-work'])).trim() !== '') {
    throw new Error('factory-work/ is tracked by git; it is reserved for a run\'s temporary files');
  }
  const exclude = (await git(['rev-parse', '--git-path', 'info/exclude'])).trim();
  const excludePath = isAbsolute(exclude) ? exclude : join(worktree, exclude);
  const current = existsSync(excludePath) ? readFileSync(excludePath, 'utf8') : '';
  if (!current.split('\n').includes('/factory-work/')) {
    mkdirSync(join(excludePath, '..'), { recursive: true });
    writeFileSync(excludePath, `${current}${current === '' || current.endsWith('\n') ? '' : '\n'}/factory-work/\n`);
  }
  const work = join(worktree, 'factory-work');
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work);
  writeFileSync(join(work, '.gitignore'), '*\n');
  // The text the workflow's ticket step writes (ticketFile in src/github/ticket.ts): it starts with the untrusted header.
  writeFileSync(join(work, 'ticket.md'), ticketText);
  writeFileSync(join(work, 'changed-files.txt'), await git(['diff', '--name-only', '--no-renames', `${baseSha}...HEAD`, '--', '.', ':(exclude)factory-evidence']));
}

/** A path the agent may never change (the workflow's PROTECTED_RE over PROTECTED_PATHS). */
export function isProtected(path: string): boolean {
  return PROTECTED_PATHS.some((p) => (p.endsWith('*') ? !path.includes('/') && path.startsWith(p.slice(0, -1)) : path === p || path.startsWith(`${p}/`)));
}

/** Every file and link under the protected paths on disk, with its content hash (links: their target). */
function diskFiles(worktree: string): Map<string, string> {
  const out = new Map<string, string>();
  // A directory that is not protected itself is entered only when a protected path lies below it (.github/workflows).
  const leadsTo = (rel: string): boolean => PROTECTED_PATHS.some((p) => p.startsWith(`${rel}/`));
  const visit = (rel: string, inside: boolean): void => {
    const abs = join(worktree, rel);
    let st;
    try {
      st = lstatSync(abs);
    } catch {
      return;
    }
    const prot = inside || isProtected(rel);
    if (st.isDirectory() && !st.isSymbolicLink()) {
      if (prot || leadsTo(rel)) for (const n of readdirSync(abs)) visit(`${rel}/${n}`, prot);
      return;
    }
    if (!prot) return;
    if (st.isSymbolicLink()) out.set(rel, `link:${readlinkSync(abs)}`);
    else if (st.isFile()) out.set(rel, `${st.mode & 0o111 ? 'x' : '-'}${createHash('sha256').update(readFileSync(abs)).digest('hex')}`);
    else out.set(rel, 'special');
  };
  for (const n of readdirSync(worktree)) if (n !== '.git') visit(n, false);
  return out;
}

/** The protected-path signature: the commit's ls-tree records of protected paths, and the work tree's files. */
export async function protectedSig(git: Git, worktree: string, rev: string): Promise<{ tree: string; disk: Map<string, string> }> {
  const records = (await git(['ls-tree', '-r', '-z', rev])).split('\0').filter((r) => r !== '' && isProtected(r.slice(r.indexOf('\t') + 1)));
  return { tree: records.join('\n'), disk: diskFiles(worktree) };
}

/** The protected paths that differ between `start` and HEAD, or in the work tree since `before`. */
export async function protectedViolations(git: Git, worktree: string, start: string, before: { tree: string; disk: Map<string, string> }): Promise<string[]> {
  const names = new Set<string>();
  for (const n of (await git(['diff', '--name-only', '--no-renames', '-z', start, 'HEAD', '--', ...PROTECTED_PATHS])).split('\0')) if (n !== '') names.add(n);
  const after = await protectedSig(git, worktree, 'HEAD');
  if (after.tree !== before.tree && names.size === 0) names.add('(the protected tree changed)');
  for (const [p, h] of after.disk) if (before.disk.get(p) !== h) names.add(p);
  for (const p of before.disk.keys()) if (!after.disk.has(p)) names.add(p);
  return [...names].sort();
}

/** The trusted run record: meta.json as before the run plus localRun, and the cost added to cost.json. */
export function recordRun(e: PreparedEvidence, localRun: { harness: Harness; version: string; model: string | null }, costUsd: number | null): void {
  // `network: none`: a member's own machine has no network limit (network design, "Local runs"); the facts never claim one.
  writeEvidence(e.folder, 'meta.json', JSON.stringify({ ...e.meta, localRun: { ...localRun, network: 'none' } }, null, 2));
  let prior = 0;
  let priorReported = true;
  if (e.cost !== null) {
    let c: { costUsd?: unknown; reported?: unknown } | null | undefined;
    try {
      c = JSON.parse(e.cost) as typeof c;
    } catch {
      c = undefined;
    }
    const v = c?.costUsd;
    const rep = c?.reported;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || (rep !== undefined && typeof rep !== 'boolean')) throw new Error('cost.json is corrupt');
    prior = v;
    priorReported = rep !== false;
  }
  const total = Math.round((prior + (costUsd ?? 0)) * 1e6) / 1e6;
  const reported = costUsd !== null || (e.cost !== null && priorReported);
  writeEvidence(e.folder, 'cost.json', JSON.stringify(reported ? { costUsd: total } : { costUsd: total, reported: false }));
}

/**
 * Commits factory-evidence/<id>/ (flat regular files of at most 5 MiB; nothing else the agent staged, and none of the
 * CI-owned records, which are left out and named in `dropped`) as the member, after removing factory-work/.
 * `anything` is false when there is neither an evidence change nor an agent commit.
 */
export async function commitEvidence(
  git: Git, worktree: string, changeId: string, stage: string, runLabel: string, start: string,
  snapshot: { record: string; sig: string } | null = null,
): Promise<{ problem: string | null; anything: boolean; uncommitted: string[]; dropped: string[] }> {
  const none = (problem: string) => ({ problem, anything: false, uncommitted: [], dropped: [] });
  try {
    rmSync(join(worktree, 'factory-work'), { recursive: true, force: true });
  } catch (e) {
    return none(`could not remove factory-work/: ${(e as Error).message}`);
  }
  const forged = (await git(['log', '--format=%B', `${start}..HEAD`])).split('\n').some((l) => /^Factory-(Verified-Code|Local-Run|Ticket-Sig|Command-Handled):/.test(l));
  if (forged) return none('an agent commit carries a Factory-Verified-Code, Factory-Local-Run, Factory-Ticket-Sig or Factory-Command-Handled line');
  const evRel = `factory-evidence/${changeId}`;
  const ev = join(worktree, evRel);
  if (isLink(join(worktree, 'factory-evidence')) || isLink(ev)) return none('the evidence folder is a symlink');
  for (const n of readdirSync(ev)) {
    const st = lstatSync(join(ev, n));
    if (!FLAT_RE.test(n) || !st.isFile() || st.size > MAX_EVIDENCE) return none(`${evRel}/${n} is not a flat file of at most 5 MiB`);
  }
  // Only the evidence is committed: whatever else the agent staged stays uncommitted (and is not pushed).
  await git(['reset', '-q']);
  await git(['add', '-A', '--', evRel]);
  const staged = async (): Promise<string[]> => (await git(['diff', '--cached', '--name-only', '-z', '--', evRel])).split('\0').filter(Boolean).map((p) => p.slice(evRel.length + 1)).sort();
  const dropped = (await staged()).filter((n) => CI_OWNED.includes(n)).map((n) => `${evRel}/${n}`);
  if (dropped.length > 0) await git(['reset', '-q', '--', ...dropped]);
  // The ticket snapshot of a draft-spec run (item 1): written here, after the agent, from the ticket read before it.
  if (snapshot !== null) {
    writeFileSync(join(ev, 'ticket.md'), snapshot.record);
    await git(['add', '--', `${evRel}/ticket.md`]);
  }
  const changed = await staged();
  const head = (await git(['rev-parse', 'HEAD'])).trim();
  const startSha = (await git(['rev-parse', `${start}^{commit}`])).trim();
  if (changed.length === 0 && head === startSha) return { problem: null, anything: false, uncommitted: [], dropped };
  const trailers = [
    ...(changed.length > 0 ? [`Factory-Evidence-Changed: ${changed.join(' ')}`] : []),
    ...(snapshot !== null && /^[0-9a-f]{64}$/.test(snapshot.sig) ? [`Factory-Ticket-Sig: ${snapshot.sig}`] : []),
    `Factory-Local-Run: ${runLabel}`,
  ].join('\n');
  await git(['-c', 'core.hooksPath=/dev/null', 'commit', '-q', '--no-verify', '--allow-empty', '-m', `factory: evidence for ${changeId} (${stage})`, '-m', trailers]);
  const uncommitted = (await git(['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all'])).split('\0').filter(Boolean).map((l) => l.slice(3)).filter((p) => !dropped.includes(p));
  return { problem: null, anything: true, uncommitted, dropped };
}

/** The reviewer's outputs a local ai-review run commits (agent-written records, not reserved): CI records them. */
export const REVIEW_OUTPUTS: readonly string[] = ['review-findings.json', 'review-e2e.md', 'review-e2e.json', 'review-e2e-log.jsonl'];
const SCREENSHOT_RE = /^review-e2e-([1-9][0-9]?)\.png$/;
/** What a local ai-fix run that fixed nothing and replied to nothing commits, so CI sees the empty fix: { codeSig, at }. */
export const FIX_EMPTY = 'review-fix-empty.json';
/** The builder's replies a local ai-fix run commits; CI passes them to `review replies` and removes them. */
export const REPLIES_INPUT = 'review-replies-input.json';

/** A regular file (never a link) of at most `max` bytes, else null. */
function regularFile(path: string, max = MAX_EVIDENCE): Buffer | null {
  try {
    const st = lstatSync(path);
    return st.isFile() && st.size <= max ? readFileSync(path) : null;
  } catch {
    return null;
  }
}

/**
 * Removes an earlier round's review outputs and screenshots from the evidence folder. Never the replies input: CI
 * consumes (and removes) it, whatever stage comes next.
 */
export function clearReviewOutputs(folder: EvidenceFolder): void {
  for (const n of readdirSync(folder.root)) {
    if (REVIEW_OUTPUTS.includes(n) || SCREENSHOT_RE.test(n)) rmSync(join(folder.root, n), { force: true });
  }
}

/**
 * Before a local reviewer run, as the workflow's review_open: factory-work/review/diff.patch (the diff of HEAD against
 * the default branch from their merge base, factory-evidence/ excluded) and factory-work/changed-files.txt (the same
 * range), and no earlier outputs. Returns the diff text (the test-integrity counts are read from it, not from the file).
 */
export async function writeReviewInputs(git: Git, worktree: string, baseSha: string): Promise<string> {
  const mb = (await git(['merge-base', baseSha, 'HEAD'])).trim();
  if (!/^[0-9a-f]{40}$/.test(mb)) throw new Error('the branch has no common history with the default branch');
  const review = join(worktree, 'factory-work', 'review');
  mkdirSync(review, { recursive: true });
  for (const n of ['replies.json', 'findings.json', 'e2e.json', 'e2e.md', 'e2e-start-findings.json']) rmSync(join(review, n), { force: true });
  // Paths as they are (no octal quoting of non-ASCII names), so a finding's file matches the changed path.
  const patch = await git(['-c', 'core.quotePath=false', 'diff', '--no-color', '--no-ext-diff', '--no-renames', mb, 'HEAD', '--', '.', ':(exclude)factory-evidence']);
  writeFileSync(join(review, 'diff.patch'), patch);
  writeFileSync(join(worktree, 'factory-work', 'changed-files.txt'), await git(['-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', mb, 'HEAD', '--', '.', ':(exclude)factory-evidence']));
  return patch;
}

/**
 * The work tree outside factory-work/ as a tree id (tracked and untracked files; ignored files, factory-work/ among them
 * (writeWorkFiles), are not seen), through a throwaway index: `withIndex(idx)` is git with GIT_INDEX_FILE=idx.
 */
export async function treeOutsideWork(withIndex: (idx: string) => Git, tmp: string): Promise<string> {
  const dir = mkdtempSync(join(tmp, 'factory-idx-'));
  try {
    const g = withIndex(join(dir, 'index'));
    // No exclude pathspec: naming the ignored factory-work/ makes `git add` fail.
    await g(['add', '-A', '--', '.']);
    return (await g(['write-tree'])).trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The work tree outside factory-work/ := `tree` (files not in it removed). */
export async function restoreOutsideWork(withIndex: (idx: string) => Git, tmp: string, tree: string): Promise<void> {
  const dir = mkdtempSync(join(tmp, 'factory-idx-'));
  try {
    const g = withIndex(join(dir, 'index'));
    await g(['read-tree', tree]);
    await g(['clean', '-fdq', '--', '.']);
    await g(['checkout-index', '-a', '-f', '-q']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Makes `paths` (relative to `worktree`; directories recursively, links never followed) read-only; the returned
 * function puts every mode back as it was.
 */
export function makeReadOnly(worktree: string, paths: readonly string[]): () => void {
  const modes = new Map<string, number>();
  const visit = (abs: string): void => {
    let st;
    try {
      st = lstatSync(abs);
    } catch {
      return;
    }
    if (st.isSymbolicLink()) return;
    modes.set(abs, st.mode & 0o7777);
    if (st.isDirectory()) for (const n of readdirSync(abs)) visit(join(abs, n));
  };
  for (const p of paths) visit(join(worktree, p));
  for (const [p, m] of modes) chmodSync(p, m & ~0o222);
  let restored = false;
  return () => {
    if (restored) return;
    restored = true;
    for (const [p, m] of modes) {
      try {
        chmodSync(p, m);
      } catch {
        /* gone */
      }
    }
  };
}

const findingsList = (x: unknown): unknown[] | null =>
  Array.isArray(x) ? x : x !== null && typeof x === 'object' && Array.isArray((x as { findings?: unknown }).findings) ? (x as { findings: unknown[] }).findings : null;

/**
 * After a local reviewer run, as the workflow's review_take and review_record inputs: writes review-findings.json (the
 * reviewer's findings list, or an empty list when it changed files outside factory-work/, and the `factory` facts
 * { reviewerChangedFiles, startFinding } that CI's `review record --local-facts` turns into the factory findings), review-e2e.json (its counts, when written), review-e2e.md and the
 * screenshots review-e2e-<n>.png into the evidence folder. CI validates and records them. Returns a problem, or null.
 */
export function writeReviewEvidence(worktree: string, folder: EvidenceFolder, o: { tampered: boolean; startFinding: object | null; secrets: string[]; e2eLog?: string; verdicts?: unknown[] }): string | null {
  const work = join(worktree, 'factory-work');
  // As the workflow's review_take: outputs behind a link are never read.
  for (const rel of ['factory-work', 'factory-work/review', 'factory-work/e2e']) if (isLink(join(worktree, rel))) return `${rel} is a symlink`;
  clearReviewOutputs(folder);
  // The trusted e2e log (kept outside the worktree, where the reviewer cannot write): CI reads what ran from it.
  if (o.e2eLog !== undefined) {
    const log = regularFile(o.e2eLog, 64 * 1024);
    if (log !== null) writeEvidence(folder, 'review-e2e-log.jsonl', log.toString('utf8'), o.secrets);
  }
  let list: unknown[];
  // The reviewer's criteria list, copied as it is (the trusted record step validates it); never after tampering.
  let criteria: unknown[] | undefined;
  if (o.tampered) {
    list = [];
    writeEvidence(folder, 'review-e2e.json', '{"passed":0,"failed":0}\n');
  } else {
    const raw = regularFile(join(work, 'review', 'findings.json'));
    if (raw === null) return 'the reviewer wrote no factory-work/review/findings.json (a regular file of at most 5 MiB)';
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.toString('utf8'));
    } catch {
      parsed = null;
    }
    const l = findingsList(parsed);
    if (l === null) return 'factory-work/review/findings.json holds no findings list';
    list = l;
    const c = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>).criteria : undefined;
    if (Array.isArray(c)) criteria = c;
    const e2e = regularFile(join(work, 'review', 'e2e.json'), 64 * 1024);
    if (e2e !== null) writeEvidence(folder, 'review-e2e.json', e2e.toString('utf8'), o.secrets);
    const md = regularFile(join(work, 'review', 'e2e.md'));
    if (md !== null) writeEvidence(folder, 'review-e2e.md', md.toString('utf8'), o.secrets);
    const shots = join(work, 'e2e');
    let names: string[] = [];
    try {
      if (!lstatSync(shots).isSymbolicLink()) names = readdirSync(shots);
    } catch {
      /* none */
    }
    for (const n of names) if (SCREENSHOT_RE.test(n) && regularFile(join(shots, n)) !== null) copyFileSync(join(shots, n), join(folder.root, n));
  }
  // The second look's verdicts travel next to the findings (never the reviewer's own `verdicts` key; never after tampering).
  const verdicts = o.tampered ? undefined : o.verdicts;
  writeEvidence(folder, 'review-findings.json', JSON.stringify({ findings: list, ...(criteria === undefined ? {} : { criteria }), ...(verdicts === undefined ? {} : { verdicts }), factory: { reviewerChangedFiles: o.tampered, startFinding: o.startFinding } }, null, 2), o.secrets);
  return null;
}

/** The reviewer's outputs a local second look must not change, kept in memory: path relative to the worktree to content. */
export type ReviewSnapshot = Map<string, Buffer>;
const SNAP_FILES = ['factory-work/review/findings.json', 'factory-work/review/e2e.json', 'factory-work/review/e2e.md'];
const SNAP_DIRS = ['factory-work', 'factory-work/review', 'factory-work/e2e'];
const SNAP_SHOT_RE = /^review-e2e-([1-9][0-9]?)\.png$/;

function shotNames(dir: string): string[] {
  try {
    return readdirSync(dir).filter((n) => SNAP_SHOT_RE.test(n));
  } catch {
    return [];
  }
}

/** The files `writeReviewEvidence` reads (regular files only). Empty when factory-work, its review or e2e folder is a link. */
export function snapshotReviewOutputs(worktree: string): ReviewSnapshot {
  const snap: ReviewSnapshot = new Map();
  if (SNAP_DIRS.some((d) => isLink(join(worktree, d)))) return snap;
  for (const rel of SNAP_FILES) {
    const b = regularFile(join(worktree, rel));
    if (b !== null) snap.set(rel, b);
  }
  for (const n of shotNames(join(worktree, 'factory-work', 'e2e'))) {
    const rel = `factory-work/e2e/${n}`;
    const b = regularFile(join(worktree, rel));
    if (b !== null) snap.set(rel, b);
  }
  return snap;
}

/** Puts each of those paths back as the snapshot has it, or removes it when the snapshot has none. */
export function restoreReviewOutputs(worktree: string, snap: ReviewSnapshot): void {
  if (SNAP_DIRS.some((d) => isLink(join(worktree, d)))) return;
  const paths = new Set([...SNAP_FILES, ...snap.keys(), ...shotNames(join(worktree, 'factory-work', 'e2e')).map((n) => `factory-work/e2e/${n}`)]);
  for (const rel of paths) {
    const full = join(worktree, rel);
    rmSync(full, { recursive: true, force: true });
    const b = snap.get(rel);
    if (b !== undefined) {
      mkdirSync(join(full, '..'), { recursive: true });
      writeFileSync(full, b);
    }
  }
}

/**
 * The second look's `factory-work/review/data/second-look.json`: the `verdicts` list of a regular file (at most 1 MiB,
 * no link on its path) that parses to `{ "verdicts": [...] }`. Else null (a bare list too).
 */
export function readSecondLook(worktree: string): unknown[] | null {
  for (const d of ['factory-work', 'factory-work/review', 'factory-work/review/data']) if (isLink(join(worktree, d))) return null;
  const raw = regularFile(join(worktree, 'factory-work', 'review', 'data', 'second-look.json'), 1024 * 1024);
  if (raw === null) return null;
  try {
    const x: unknown = JSON.parse(raw.toString('utf8'));
    const list = x !== null && typeof x === 'object' && !Array.isArray(x) ? (x as { verdicts?: unknown }).verdicts : undefined;
    return Array.isArray(list) ? list : null;
  } catch {
    return null;
  }
}

/** After a local ai-fix run that fixed and replied to nothing: review-fix-empty.json with the code sig and the time. */
export function writeFixEmpty(folder: EvidenceFolder, codeSig: string, at: Date): void {
  writeEvidence(folder, FIX_EMPTY, JSON.stringify({ codeSig, at: at.toISOString() }, null, 2));
}

/** After a local ai-fix run: the builder's factory-work/review/replies.json, when it wrote one, as review-replies-input.json. */
export function takeReplies(worktree: string, folder: EvidenceFolder, secrets: string[]): boolean {
  rmSync(join(folder.root, REPLIES_INPUT), { force: true });
  const raw = regularFile(join(worktree, 'factory-work', 'review', 'replies.json'));
  if (raw === null) return false;
  writeEvidence(folder, REPLIES_INPUT, raw.toString('utf8'), secrets);
  return true;
}
