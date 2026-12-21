// `bench selfcheck`: for every ticket of a set, the bare seed fails the check, the reference patch passes it, and no
// hidden or reference file is in the seed. No model money. Test support, never bundled.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { grade, listFiles, parseTicketMeta, safeName } from './grade.js';

const sha = (p: string): string => createHash('sha256').update(readFileSync(p)).digest('hex');

export interface SelfcheckRow { id: string; seedFails: boolean; referencePasses: boolean; leak: string[] }

/**
 * Layout of a set: tickets/<id>.md, seeds/<app>/, hidden/<id>/, reference/<id>.patch.
 * For an "ask or stop" ticket there is no hidden folder and no patch: both flags are true (nothing to check), and
 * only the leak test applies.
 */
export function selfcheck(setDir: string): SelfcheckRow[] {
  const rows: SelfcheckRow[] = [];
  for (const f of readdirSync(join(setDir, 'tickets')).filter((n) => n.endsWith('.md')).sort()) {
    const id = safeName('ticket id', f.slice(0, -3));
    const meta = parseTicketMeta(id, readFileSync(join(setDir, 'tickets', f), 'utf8'));
    const seedDir = join(setDir, 'seeds', meta.app);
    const hiddenDir = join(setDir, 'hidden', id);
    const patch = join(setDir, 'reference', `${id}.patch`);
    // Leak: any file of hidden/<id>/ or the patch found in the seed, by content hash.
    const secret = new Set<string>();
    if (existsSync(hiddenDir)) for (const p of listFiles(hiddenDir)) secret.add(sha(join(hiddenDir, p)));
    if (existsSync(patch)) secret.add(sha(patch));
    const leak = listFiles(seedDir).filter((p) => secret.has(sha(join(seedDir, p))));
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
