import { z } from 'zod';
import { defang, sliceSafe, unmention } from '../cli/pr-body.js';
import { scrubSecrets } from '../evidence/scrub.js';

export type Severity = 'high' | 'medium' | 'low' | 'decision';

export interface Finding {
  id: string;
  severity: Severity;
  file: string;
  line?: number;
  criterion?: number;
  title: string;
  body: string;
  suggestion?: string;
  status: 'open' | 'fixed' | 'accepted';
}

/** The `file` of a finding about the pull request's description rather than a changed file. */
export const PR_DESCRIPTION = 'PR description';

const CAPS = { title: 120, body: 2000, suggestion: 4000 } as const;

const rawFinding = z.object({
  // Ids are quoted back in replies and decision answers: plain tokens only.
  id: z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/),
  severity: z.enum(['high', 'medium', 'low', 'decision']),
  file: z.string().min(1),
  line: z.number().int().positive().optional(),
  criterion: z.number().int().positive().optional(),
  title: z.string().min(1),
  body: z.string(),
  suggestion: z.string().optional(),
  status: z.enum(['open', 'fixed', 'accepted']).default('open'),
});

/** Untrusted agent text made safe to post: secrets scrubbed, no links, closing keywords, mentions or HTML, capped. */
function clean(s: string, cap: number, secrets: string[]): string {
  return sliceSafe(unmention(defang(scrubSecrets(s, secrets))), cap);
}

export function fingerprint(f: Finding): string {
  return `${f.file}\u0000${f.title}`;
}

/**
 * The agent's findings, checked against the change. `findings` can be posted inline (line inside a hunk of a changed
 * file); `bodyOnly` go in the review body (no line, a line outside every hunk, or the PR description). `dropped`
 * counts entries that fail the schema, name a file that did not change, or repeat an id. A repeated fingerprint is
 * merged into the first and not counted.
 */
export function validateFindings(
  raw: unknown,
  ctx: { changedFiles: string[]; hunks: Record<string, [number, number][]>; secrets?: string[] },
): { findings: Finding[]; bodyOnly: Finding[]; dropped: number } {
  const list: unknown[] = Array.isArray(raw)
    ? raw
    : raw !== null && typeof raw === 'object' && Array.isArray((raw as { findings?: unknown }).findings)
      ? (raw as { findings: unknown[] }).findings
      : [];
  const changed = new Set(ctx.changedFiles);
  const secrets = ctx.secrets ?? [];
  const findings: Finding[] = [];
  const bodyOnly: Finding[] = [];
  const ids = new Set<string>();
  const seen = new Set<string>();
  let dropped = 0;
  for (const item of list) {
    const p = rawFinding.safeParse(item);
    if (!p.success || ids.has(p.data.id) || (p.data.file !== PR_DESCRIPTION && !changed.has(p.data.file))) {
      dropped++;
      continue;
    }
    ids.add(p.data.id);
    const r = p.data;
    const f: Finding = {
      id: r.id,
      severity: r.severity,
      file: r.file,
      title: clean(r.title, CAPS.title, secrets),
      body: clean(r.body, CAPS.body, secrets),
      status: r.status,
    };
    if (r.criterion !== undefined) f.criterion = r.criterion;
    if (r.suggestion !== undefined) f.suggestion = clean(r.suggestion, CAPS.suggestion, secrets);
    const fp = fingerprint(f);
    if (seen.has(fp)) continue;
    seen.add(fp);
    const line = r.line;
    if (line !== undefined && (ctx.hunks[r.file] ?? []).some(([a, b]) => line >= a && line <= b)) {
      f.line = line;
      findings.push(f);
    } else bodyOnly.push(f);
  }
  return { findings, bodyOnly, dropped };
}

/** No open high or medium, no unanswered open decision, and every low fixed or accepted. */
export function isGreen(findings: Finding[], answeredDecisionIds: ReadonlySet<string>): boolean {
  return findings.every((f) => f.status !== 'open' || (f.severity === 'decision' && answeredDecisionIds.has(f.id)));
}

export function counts(findings: Finding[]): { high: number; medium: number; low: number; decision: number } {
  const out = { high: 0, medium: 0, low: 0, decision: 0 };
  for (const f of findings) if (f.status === 'open') out[f.severity]++;
  return out;
}

/**
 * The no-progress pause. `rounds` oldest first; `open` holds the fingerprints of open high, medium and low findings
 * (decisions never count). True when the last two rounds have the same non-empty open set on the same code, or a
 * fingerprint is open in each of the last three rounds.
 */
export function noProgress(rounds: { codeSig: string; open: string[] }[]): boolean {
  const n = rounds.length;
  if (n >= 2) {
    const prev = new Set(rounds[n - 2]!.open);
    const last = new Set(rounds[n - 1]!.open);
    if (rounds[n - 2]!.codeSig === rounds[n - 1]!.codeSig && last.size > 0 && last.size === prev.size
      && [...last].every((x) => prev.has(x))) return true;
  }
  if (n >= 3) {
    const [a, b, c] = rounds.slice(-3).map((r) => new Set(r.open));
    if ([...c!].some((x) => a!.has(x) && b!.has(x))) return true;
  }
  return false;
}

/** Path from a `+++` line: `b/x` or `"b/x"`; null for `/dev/null`. */
function newPath(s: string): string | null {
  const p = s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1) : s;
  if (p === '/dev/null') return null;
  return p.startsWith('b/') ? p.slice(2) : p;
}

/**
 * The new-side line ranges [first, last] of each file's hunks in a unified diff (deletion-only hunks have none). Hunk
 * bodies are skipped by their line counts, so a changed line that starts with `+++` or `@@` is never read as a header.
 */
export function hunksFromDiff(unifiedDiff: string): Record<string, [number, number][]> {
  const out: Record<string, [number, number][]> = {};
  let file: string | null = null;
  let oldLeft = 0;
  let newLeft = 0;
  for (const raw of unifiedDiff.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (oldLeft > 0 || newLeft > 0) {
      if (line.startsWith('\\')) continue; // "\ No newline at end of file"
      if (line.startsWith('+')) newLeft--;
      else if (line.startsWith('-')) oldLeft--;
      else { oldLeft--; newLeft--; }
      continue;
    }
    if (line.startsWith('diff --git ')) file = null;
    else if (line.startsWith('+++ ')) file = newPath(line.slice(4));
    else {
      const m = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (m === null) continue;
      oldLeft = m[1] === undefined ? 1 : Number(m[1]);
      newLeft = m[3] === undefined ? 1 : Number(m[3]);
      const start = Number(m[2]);
      if (file !== null && newLeft > 0) (out[file] ??= []).push([start, start + newLeft - 1]);
    }
  }
  return out;
}
