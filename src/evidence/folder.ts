import { existsSync, lstatSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, relative, resolve, dirname, sep } from 'node:path';
import type { AuthKind, Gate, Harness, Tier } from '../config/schema.js';
import { scrubSecrets } from './scrub.js';

export interface EvidenceFolder {
  root: string;
  changeId: string;
}

function within(base: string, target: string): string {
  const full = resolve(base, target);
  const rel = relative(resolve(base), full);
  if (rel === '' || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel) || isAbsolute(target)) {
    throw new Error(`Path escapes evidence folder: ${target}`);
  }
  return full;
}

export function createEvidenceFolder(
  baseDir: string,
  changeId: string,
  meta: { factoryVersion: string; harness: Harness | null; auth?: AuthKind | null; model?: string; tier: Tier; gates?: Gate[] },
): EvidenceFolder {
  if (/[\\/]/.test(changeId)) throw new Error(`Invalid changeId: ${changeId}`);
  const root = within(baseDir, changeId);
  mkdirSync(root, { recursive: true });
  const folder = { root, changeId };
  writeEvidence(folder, 'meta.json', JSON.stringify(meta, null, 2));
  return folder;
}

export function writeEvidence(
  folder: EvidenceFolder,
  name: string,
  content: string,
  secretValues: string[] = [],
): string {
  const path = within(folder.root, name);
  // Symlink escape check: the deepest existing ancestor of the target's parent must
  // resolve inside the folder root (checked before mkdir so nothing is created outside).
  let anc = dirname(path);
  while (!existsSync(anc)) anc = dirname(anc);
  const realRoot = realpathSync(folder.root);
  const realAnc = realpathSync(anc);
  const rel = relative(realRoot, realAnc);
  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
    throw new Error(`Path escapes evidence folder: ${name}`);
  }
  // lstat (not existsSync) so a dangling symlink is caught too. Check-then-write is racy; assumes no concurrent attacker.
  try {
    if (lstatSync(path).isSymbolicLink()) throw new Error(`Path escapes evidence folder: ${name}`);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, scrubSecrets(content, secretValues));
  return path;
}
