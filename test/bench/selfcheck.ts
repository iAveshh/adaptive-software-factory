// `bench selfcheck`: for every ticket of a set, the bare seed fails the check, the reference patch passes it, no
// hidden or reference file is in any seed, and no seed holds the ticket's solution unless `exposed.json` declares it
// (the workflow then refuses to put that seed and that ticket on one machine). No model money. Test support, never bundled.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { grade, listFiles, parseTicketMeta, safeName } from './grade.js';

const sha = (p: string): string => createHash('sha256').update(readFileSync(p)).digest('hex');

export interface SelfcheckRow { id: string; seedFails: boolean; referencePasses: boolean; leak: string[] }

/** Per file of a patch, its distinct added lines that are long enough to tell something. */
function addedLines(patch: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  let file = '';
  for (const l of readFileSync(patch, 'utf8').split('\n')) {
    const head = /^\+\+\+ b\/(.+)$/.exec(l);
    if (head) file = head[1]!;
    else if (file && l.startsWith('+') && l.slice(1).trim().length >= 20) out.set(file, (out.get(file) ?? new Set()).add(l.slice(1).trim()));
  }
  return out;
}

/** The files of a seed that already hold the solution: at least half of the lines the patch adds to that file (of two or more). */
function solutionIn(seedDir: string, patch: string): string[] {
  if (!existsSync(patch)) return [];
  return [...addedLines(patch)].filter(([file, lines]) => {
    const p = join(seedDir, file);
    if (lines.size < 2 || !existsSync(p)) return false;
    const have = new Set(readFileSync(p, 'utf8').split('\n').map((l) => l.trim()));
    return [...lines].filter((l) => have.has(l)).length * 2 >= lines.size;
  }).map(([file]) => file);
}

const ticketFiles = (setDir: string): string[] => readdirSync(join(setDir, 'tickets')).filter((n) => n.endsWith('.md')).sort();
const metaOf = (setDir: string, f: string) => {
  const id = safeName('ticket id', f.slice(0, -3));
  return parseTicketMeta(id, readFileSync(join(setDir, 'tickets', f), 'utf8'));
};

/** For each ticket, the seeds other than its own that hold its solution. What `exposed.json` of a set must say. */
export function exposures(setDir: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const apps = readdirSync(join(setDir, 'seeds')).sort();
  for (const f of ticketFiles(setDir)) {
    const { id, app } = metaOf(setDir, f);
    const hit = apps.filter((a) => a !== app && solutionIn(join(setDir, 'seeds', a), join(setDir, 'reference', `${id}.patch`)).length > 0);
    if (hit.length > 0) out[id] = hit;
  }
  return out;
}

/**
 * Layout of a set: tickets/<id>.md, seeds/<app>/, hidden/<id>/, reference/<id>.patch.
 * For an "ask or stop" ticket there is no hidden folder and no patch: both flags are true (nothing to check), and
 * only the leak test applies.
 */
export function selfcheck(setDir: string): SelfcheckRow[] {
  const rows: SelfcheckRow[] = [];
  const declaredFile = join(setDir, 'exposed.json');
  const declared = (existsSync(declaredFile) ? JSON.parse(readFileSync(declaredFile, 'utf8')) : {}) as Record<string, string[]>;
  const apps = readdirSync(join(setDir, 'seeds')).sort();
  for (const f of ticketFiles(setDir)) {
    const meta = metaOf(setDir, f);
    const id = meta.id;
    const seedDir = join(setDir, 'seeds', meta.app);
    const hiddenDir = join(setDir, 'hidden', id);
    const patch = join(setDir, 'reference', `${id}.patch`);
    // Leak: a file of hidden/<id>/ or the patch found whole in any seed (by content hash), or the solution inside a seed's
    // files. Only another seed that exposed.json names for this ticket is excused, and only for the latter.
    const secret = new Set<string>();
    if (existsSync(hiddenDir)) for (const p of listFiles(hiddenDir)) secret.add(sha(join(hiddenDir, p)));
    if (existsSync(patch)) secret.add(sha(patch));
    const leak: string[] = [];
    for (const app of apps) {
      const dir = join(setDir, 'seeds', app);
      const found = new Set(listFiles(dir).filter((p) => secret.has(sha(join(dir, p)))));
      if (app === meta.app || !declared[id]?.includes(app)) for (const p of solutionIn(dir, patch)) found.add(p);
      for (const p of found) leak.push(app === meta.app ? p : `seeds/${app}/${p}`);
    }
    if (!('command' in meta.check)) {
      rows.push({ id, seedFails: true, referencePasses: true, leak });
      continue;
    }
    const bare = grade({ tipDir: seedDir, hiddenDir, seedDir, ticket: meta });
    const tmp = mkdtempSync(join(tmpdir(), 'bench-selfcheck-'));
    try {
      const patched = join(tmp, 'tree');
      cpSync(seedDir, patched, { recursive: true });
      const ap = spawnSync('git', ['apply', patch], { cwd: patched, encoding: 'utf8' });
      const ref = ap.status === 0 ? grade({ tipDir: patched, hiddenDir, seedDir, ticket: meta }) : null;
      rows.push({ id, seedFails: !bare.pass, referencePasses: ref?.pass === true, leak });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  return rows;
}
