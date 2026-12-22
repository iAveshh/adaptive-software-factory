import { createHash } from 'node:crypto';
import { lstatSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scrubSecrets } from '../evidence/scrub.js';
import { secretValuesFrom } from '../evidence/secrets.js';
import { removeTree } from '../stack/remove-tree.js';
import { UsageError, config, parse, required } from './context.js';
import { minimalEnv, readRedactions, runOne } from './run-tests.js';

const TIMEOUT_MS = 10 * 60 * 1000;
/** The format command's output goes to the Actions log only; its tail is kept. */
const MAX_LOG = 64 * 1024;

/** One record of `git ls-tree -r -z`. */
export interface TreeEntry {
  mode: string;
  type: string;
  oid: string;
  path: string;
}

/** What the work tree holds at a path: a regular file (no symlink on the way), nothing, or anything else. */
export type Probe = (path: string) => { kind: 'file'; exec: boolean; content: Buffer } | { kind: 'missing' } | { kind: 'other' };

/** Parses `git ls-tree -r -z` output. A record that does not parse is skipped (never kept). */
export function parseLsTree(z: string): TreeEntry[] {
  const out: TreeEntry[] = [];
  for (const rec of z.split('\0')) {
    const m = /^([0-7]{6}) (blob|tree|commit) ([0-9a-f]{40}|[0-9a-f]{64})\t([\s\S]+)$/.exec(rec);
    if (m) out.push({ mode: m[1]!, type: m[2]!, oid: m[3]!, path: m[4]! });
  }
  return out;
}

/** Parses a NUL-separated list (`git diff --name-only -z`). */
export function parseZList(z: string): string[] {
  return z.split('\0').filter((p) => p !== '');
}

/** The git blob id of `content`: SHA-1 for a 40-character oid, SHA-256 for a 64-character one. */
export function gitBlobId(content: Buffer, oidLength: number): string {
  return createHash(oidLength === 64 ? 'sha256' : 'sha1').update(`blob ${content.length}\0`).update(content).digest('hex');
}

/** A PROTECTED entry covers the path itself and everything under it; `.yarnrc*` covers top-level names starting so. */
export function isProtected(path: string, list: readonly string[]): boolean {
  return list.some((p) => (p.endsWith('*') ? !path.includes('/') && path.startsWith(p.slice(0, -1)) : path === p || path.startsWith(`${p}/`)));
}

const RESERVED = ['factory-evidence', 'factory-work'];

/**
 * The formatter's changes the factory keeps (fail closed: anything ambiguous is dropped). A path is kept only when it
 * is in the change's changed set, outside factory-evidence/, factory-work/ and every protected path, a regular file
 * (mode 100644 or 100755) on the tip, still a regular file in the work tree with no symlink on the way and the same
 * exec bit, and its content differs from the tip's. New files never qualify (they are not on the tip), nor do
 * deletions, symlinks, submodules or mode changes. `dropped` names the candidates the formatter changed in a way that
 * is not kept; changes outside the changed set are not listed (the workflow restores every one of them).
 */
export function selectFormatted(o: { tree: readonly TreeEntry[]; changed: readonly string[]; protected: readonly string[]; probe: Probe }): { keep: { mode: string; path: string }[]; dropped: string[] } {
  const byPath = new Map(o.tree.map((e) => [e.path, e]));
  const keep: { mode: string; path: string }[] = [];
  const dropped: string[] = [];
  for (const path of new Set(o.changed)) {
    if (RESERVED.some((r) => path === r || path.startsWith(`${r}/`)) || isProtected(path, o.protected)) continue;
    const e = byPath.get(path);
    // Not a regular file on the tip (deleted by the change, a symlink or a submodule): its content is not ours to set.
    if (e === undefined || e.type !== 'blob' || (e.mode !== '100644' && e.mode !== '100755')) continue;
    const w = o.probe(path);
    if (w.kind !== 'file' || w.exec !== (e.mode === '100755')) {
      dropped.push(path);
      continue;
    }
    if (gitBlobId(w.content, e.oid.length) !== e.oid) keep.push({ mode: e.mode, path });
  }
  return { keep, dropped };
}

/** Probes the work tree at `root` without following any symlink: each folder on the way must be a real folder. */
export function fsProbe(root: string): Probe {
  return (path) => {
    const parts = path.split('/');
    if (parts.some((s) => s === '' || s === '.' || s === '..')) return { kind: 'other' };
    try {
      for (let i = 1; i < parts.length; i++) {
        const st = lstatSync(join(root, ...parts.slice(0, i)));
        if (!st.isDirectory()) return { kind: 'other' };
      }
      const st = lstatSync(join(root, path));
      if (!st.isFile()) return { kind: 'other' };
      return { kind: 'file', exec: (st.mode & 0o100) !== 0, content: readFileSync(join(root, path)) };
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'ENOENT' ? { kind: 'missing' } : { kind: 'other' };
    }
  };
}

/** Untrusted output made safe for the log: each line prefixed, workflow-command markers and control characters blanked. */
export function logLines(text: string, max = MAX_LOG): string {
  const t = text.length > max ? `[output truncated]\n${text.slice(-max)}` : text;
  return t.replace(/\n$/, '').split('\n').map((l) => `format: ${l.replace(/##\[|::|[\u0000-\u0008\u000a-\u001f\u007f]/g, ' ')}`).join('\n');
}

/**
 * `run-format` (trusted, workflow only): runs stack.formatCommand in the work tree with the minimal environment of the
 * trusted tests and a timeout, and prints its output (scrubbed, capped, made safe) to the log; nothing is written to the
 * evidence. When it exits 0, writes to --keep-out the files to keep (`<mode> <path>` records, NUL-terminated; see
 * selectFormatted) from --tree-file (`git ls-tree -r -z` of the tip), --changed-file (the change's files, NUL-separated)
 * and --protected-file (the PROTECTED entries, NUL-separated), and the commit message to --message-out. Exit 0 when the
 * command passed (or none is configured: nothing to keep), 1 when it failed or timed out (nothing written).
 * `--redact-fd <n>`: further values to mask, as run-tests.
 */
export async function runFormatCmd(argv: string[]): Promise<number> {
  const v = parse(argv, {
    'tree-file': { type: 'string' }, 'changed-file': { type: 'string' }, 'protected-file': { type: 'string' },
    'keep-out': { type: 'string' }, 'message-out': { type: 'string' }, 'timeout-ms': { type: 'string' }, 'redact-fd': { type: 'string' },
  });
  const removed = typeof v['redact-fd'] === 'string' ? readRedactions(v['redact-fd'], 'nothing was formatted') : [];
  const [treeFile, changedFile, protectedFile, keepOut, messageOut] = ['tree-file', 'changed-file', 'protected-file', 'keep-out', 'message-out'].map((n) => required(v, n));
  const cfg = config(v);
  const command = cfg.stack.formatCommand;
  if (command === undefined) {
    writeFileSync(keepOut!, '');
    process.stdout.write('format: no stack.formatCommand is configured; nothing to format\n');
    return 0;
  }
  const t = v['timeout-ms'];
  if (t !== undefined && (typeof t !== 'string' || !/^[1-9][0-9]*$/.test(t))) throw new UsageError('--timeout-ms must be a positive integer');
  const timeoutMs = typeof t === 'string' ? Number(t) : TIMEOUT_MS;
  // Read before the formatter runs: it could rewrite these files (same UID). The workflow checks the commit again anyway.
  const inputs = {
    tree: parseLsTree(readFileSync(treeFile!, 'utf8')),
    changed: parseZList(readFileSync(changedFile!, 'utf8')),
    protected: parseZList(readFileSync(protectedFile!, 'utf8')),
  };
  const secrets = [...removed, ...secretValuesFrom(), ...cfg.deploy.secrets.map((n) => process.env[n] ?? '')];
  const home = mkdtempSync(join(tmpdir(), 'factory-format-'));
  let r: Awaited<ReturnType<typeof runOne>>;
  try {
    r = await runOne(command, minimalEnv(home), secrets, timeoutMs);
  } finally {
    removeTree(home);
  }
  const output = scrubSecrets(r.output, secrets);
  if (output.trim() !== '') process.stdout.write(`${logLines(output)}\n`);
  if (r.timedOut || r.exitCode !== 0) {
    process.stdout.write(`format: the format command failed (${r.timedOut ? 'timed out' : `exit ${r.exitCode ?? 'none'}`}); nothing is kept\n`);
    return 1;
  }
  const sel = selectFormatted({ ...inputs, probe: fsProbe(process.cwd()) });
  writeFileSync(keepOut!, sel.keep.map((k) => `${k.mode} ${k.path}\0`).join(''));
  writeFileSync(messageOut!, `format: ${command}\n`);
  process.stdout.write(`format: the format command passed; ${sel.keep.length} file(s) of the change to keep, ${sel.dropped.length} change(s) to them dropped (deleted, made a symlink or a folder, or a mode change)\n`);
  return 0;
}
