import { mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, relative, resolve, dirname } from 'node:path';
import type { Harness, Tier } from '../config/schema.js';
import { scrubSecrets } from './scrub.js';

export interface EvidenceFolder {
  root: string;
  changeId: string;
}

function within(base: string, target: string): string {
  const full = resolve(base, target);
  const rel = relative(resolve(base), full);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel) || isAbsolute(target)) {
    throw new Error(`Path escapes evidence folder: ${target}`);
  }
  return full;
}

export function createEvidenceFolder(
  baseDir: string,
  changeId: string,
  meta: { factoryVersion: string; harness: Harness; tier: Tier },
): EvidenceFolder {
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
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, scrubSecrets(content, secretValues));
  return path;
}
