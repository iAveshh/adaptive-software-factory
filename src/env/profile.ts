import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { parse } from 'yaml';
import { profileSchema, type EnvironmentsConfig, type LocalResource } from './schema.js';

export interface Profile { name: string; version: string; types: Record<string, { local: LocalResource }> }

/** Reads a profile file; the bytes must hash to `expectedSha256` (environments.profileSha256) and the content must be valid. */
export function loadProfile(path: string, expectedSha256: string): Profile {
  const bytes = readFileSync(path);
  if (createHash('sha256').update(bytes).digest('hex') !== expectedSha256) {
    throw new Error(`factory-packs/profiles/${basename(path)} does not match environments.profileSha256`);
  }
  let raw: unknown;
  try {
    raw = parse(bytes.toString('utf8'));
  } catch (e) {
    throw new Error(`${path}: ${(e as Error).message}`);
  }
  const r = profileSchema.safeParse(raw);
  if (!r.success) throw new Error(`${path}: ${r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')}`);
  return { name: r.data.name, version: r.data.version, types: r.data.types as Profile['types'] };
}

/** needs -> resources through the profile's types; throws naming every need whose type the profile lacks. */
export function expandNeeds(env: EnvironmentsConfig, profile: Profile | null): Record<string, { local: LocalResource }> {
  const names = Object.keys(env.needs).sort();
  if (names.length === 0) return {};
  if (profile === null) throw new Error('needs need a profile (environments.profile and environments.profileSha256)');
  const have = Object.keys(profile.types).sort();
  const out: Record<string, { local: LocalResource }> = {};
  const problems: string[] = [];
  for (const name of names) {
    const type = env.needs[name]!.type;
    const t = profile.types[type];
    if (t === undefined) problems.push(`${name}: the profile ${profile.name} has no type ${type} (it has: ${have.join(', ')})`);
    else out[name] = { local: { ...t.local } };
  }
  if (problems.length > 0) throw new Error(problems.join('\n'));
  return out;
}
