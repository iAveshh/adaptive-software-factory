import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { thirdPartyEntry, type ThirdPartyEntry } from '../config/schema.js';

export const MAX_AGE_DAYS = 180;
const DAY_MS = 86_400_000;
const ACTIONS_SOURCE = 'https://github.com/actions/';

const IMAGE_DIGEST = /^sha256:[0-9a-f]{64}$/;
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;

/** Parses a strict YYYY-MM-DD date to UTC midnight ms, or undefined if malformed/impossible. */
function parseDate(s: string): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return undefined;
  const t = Date.parse(`${s}T00:00:00Z`);
  return Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== s ? undefined : t;
}

export function checkRegistry(entries: ThirdPartyEntry[], now: Date = new Date()): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const seen = new Set<string>();
  for (const e of entries) {
    const id = `${e.name}@${e.version}`;
    const actionsTag = e.source.startsWith(ACTIONS_SOURCE) && /^v\d+(\.\d+)*$/.test(e.version);
    if (e.name.startsWith('image:')) {
      if (!IMAGE_DIGEST.test(e.version)) problems.push(`${id}: image entries are pinned by digest (sha256:<64 hex>)`);
    } else if (!actionsTag && !SEMVER.test(e.version)) {
      problems.push(`${id}: version must be an exact semver pin (X.Y.Z), not a range or tag`);
    }
    const lic = e.license.trim();
    if (!lic) problems.push(`${id}: license is missing`);
    else if (/^(unverified|unknown)$/i.test(lic)) problems.push(`${id}: license is ${lic}, review it first`);
    const at = parseDate(e.reviewedAt);
    if (at === undefined) problems.push(`${id}: reviewedAt must be a valid YYYY-MM-DD date`);
    else if (at > today) problems.push(`${id}: reviewedAt is in the future`);
    else if ((today - at) / DAY_MS > MAX_AGE_DAYS) problems.push(`${id}: reviewedAt is older than ${MAX_AGE_DAYS} days, re-review`);
    if (!e.source.startsWith('https://')) problems.push(`${id}: source must be an https:// URL`);
    if (seen.has(id)) problems.push(`${id}: duplicate entry`);
    seen.add(id);
  }
  return { ok: problems.length === 0, problems };
}

export function loadRegistry(path: string): ThirdPartyEntry[] {
  const parsed = z.array(thirdPartyEntry).safeParse(JSON.parse(readFileSync(path, 'utf8')));
  if (!parsed.success) {
    throw new Error(`${path}: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  return parsed.data;
}
