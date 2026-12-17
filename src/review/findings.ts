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
/** The most findings one round takes from the reviewer. */
export const MAX_FINDINGS = 50;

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
export function clean(s: string, cap: number, secrets: string[]): string {
  return sliceSafe(unmention(defang(scrubSecrets(s, secrets))), cap);
}

/** One line: control characters and line breaks become spaces, runs of white space one space, trimmed. */
export function oneLine(s: string): string {
  return s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * A suggestion is posted inside a fence, where nothing links, mentions or renders as HTML: only secrets are scrubbed
 * and the text capped, so "Commit suggestion" commits exactly the suggested code.
 */
export function cleanSuggestion(s: string, secrets: string[]): string {
  return sliceSafe(scrubSecrets(s, secrets), CAPS.suggestion);
}

/** Longest shown part of a path a finding named outside the change. */
const NAMED_PATH_CAP = 300;

export function fingerprint(f: Finding): string {
  return `${f.file}\u0000${f.title}`;
}

/** Rank for merging a repeated fingerprint: the most severe finding wins. */
const RANK: Record<Severity, number> = { high: 0, decision: 1, medium: 2, low: 3 };

/**
 * The status the factory gives a finding; the agent's own status is a claim, never taken as is. A finding not in the
 * previous round is open. A carried one may be marked fixed; accepted stays only on a low the builder replied to.
 */
function trustedStatus(r: { id: string; severity: Severity; status: Finding['status'] }, previousIds: ReadonlySet<string>,
  replies: ReadonlySet<string>): Finding['status'] {
  if (!previousIds.has(r.id)) return 'open';
  if (r.status === 'fixed') return 'fixed';
  if (r.status === 'accepted' && r.severity === 'low' && replies.has(r.id)) return 'accepted';
  return 'open';
}

/**
 * The agent's findings, checked against the change. `findings` can be posted inline (line inside a hunk of a changed
 * file); `bodyOnly` go in the review body (no line, a line outside every hunk, or the PR description). A finding on a
 * file that is not a changed path is kept (never silenced): it moves to the PR description, its body starting with the
 * path it named (and line). The title is made one line. `dropped` counts entries that fail the schema, have an empty
 * title, repeat an id, or come after the first 50. A repeated fingerprint is merged into its most severe finding and
 * not counted. `previous` is the previous round's findings and `replies` the
 * ids the builder replied to: they decide which statuses are kept (see `trustedStatus`).
 */
export function validateFindings(
  raw: unknown,
  ctx: {
    changedFiles: string[]; hunks: Record<string, [number, number][]>; secrets?: string[];
    previous?: Finding[]; replies?: ReadonlySet<string>;
  },
): { findings: Finding[]; bodyOnly: Finding[]; dropped: number } {
  const list: unknown[] = Array.isArray(raw)
    ? raw
    : raw !== null && typeof raw === 'object' && Array.isArray((raw as { findings?: unknown }).findings)
      ? (raw as { findings: unknown[] }).findings
      : [];
  const changed = new Set(ctx.changedFiles);
  const secrets = ctx.secrets ?? [];
  const previousIds = new Set((ctx.previous ?? []).map((f) => f.id));
  const replies = ctx.replies ?? new Set<string>();
  const ids = new Set<string>();
  // Insertion order is kept when a more severe finding replaces a less severe one.
  const byFp = new Map<string, { f: Finding; line: number | undefined }>();
  let dropped = 0;
  for (const item of list) {
    const p = rawFinding.safeParse(item);
    // At most MAX_FINDINGS are taken; any more are dropped (and counted).
    const title = p.success ? clean(oneLine(p.data.title), CAPS.title, secrets).trim() : '';
    if (!p.success || title === '' || ids.has(p.data.id) || ids.size >= MAX_FINDINGS) {
      dropped++;
      continue;
    }
    ids.add(p.data.id);
    const r = p.data;
    // A file outside the change (an unchanged caller, a path the change does not name as such): kept on the PR
    // description, the named path first in its body, so a reported problem is never silenced.
    const outside = r.file !== PR_DESCRIPTION && !changed.has(r.file);
    const named = outside ? `${sliceSafe(oneLine(r.file), NAMED_PATH_CAP)}${r.line === undefined ? '' : `:${r.line}`}` : '';
    const f: Finding = {
      id: r.id,
      severity: r.severity,
      file: outside ? PR_DESCRIPTION : r.file,
      title,
      body: clean(outside ? `On ${named} (not a file this change touches):\n\n${r.body}` : r.body, CAPS.body, secrets),
      status: trustedStatus(r, previousIds, replies),
    };
    if (r.criterion !== undefined) f.criterion = r.criterion;
    if (r.suggestion !== undefined) f.suggestion = cleanSuggestion(r.suggestion, secrets);
    const fp = fingerprint(f);
    const had = byFp.get(fp);
    if (had === undefined || RANK[f.severity] < RANK[had.f.severity]) byFp.set(fp, { f, line: outside ? undefined : r.line });
  }
  const findings: Finding[] = [];
  const bodyOnly: Finding[] = [];
  for (const { f, line } of byFp.values()) {
    const hunks = Object.hasOwn(ctx.hunks, f.file) ? ctx.hunks[f.file] : undefined;
    if (line !== undefined && Array.isArray(hunks) && hunks.some(([a, b]) => line >= a && line <= b)) {
      f.line = line;
      findings.push(f);
    } else bodyOnly.push(f);
  }
  return { findings, bodyOnly, dropped };
}

/** Every high and medium fixed, every decision answered (whatever its status), every low fixed or accepted. */
export function isGreen(findings: Finding[], answeredDecisionIds: ReadonlySet<string>): boolean {
  return findings.every((f) => {
    switch (f.severity) {
      case 'decision': return answeredDecisionIds.has(f.id);
      case 'low': return f.status !== 'open';
      default: return f.status === 'fixed';
    }
  });
}

export function counts(findings: Finding[]): { high: number; medium: number; low: number; decision: number } {
  const out = { high: 0, medium: 0, low: 0, decision: 0 };
  for (const f of findings) if (f.status === 'open') out[f.severity]++;
  return out;
}

/** Rounds in a row in which one fingerprint (any severity but decision, lows too) stays open before the review pauses. */
export const BACKSTOP_ROUNDS = 5;

/**
 * The no-progress pause. `rounds` oldest first; `open` holds the fingerprints of open high, medium and low findings
 * and `serious` those of open high and medium only (decisions never count). True when the last two rounds have the
 * same non-empty open set on the same code, a serious fingerprint is open in each of the last three rounds, or any
 * open fingerprint (a low too) is open in each of the last five (the backstop: a low the reviewer keeps open while the
 * code changes every round would otherwise loop for ever).
 */
export function noProgress(rounds: { codeSig: string; open: string[]; serious: string[] }[]): boolean {
  const n = rounds.length;
  if (n >= 2) {
    const prev = new Set(rounds[n - 2]!.open);
    const last = new Set(rounds[n - 1]!.open);
    if (rounds[n - 2]!.codeSig === rounds[n - 1]!.codeSig && last.size > 0 && last.size === prev.size
      && [...last].every((x) => prev.has(x))) return true;
  }
  if (n >= 3) {
    const [a, b, c] = rounds.slice(-3).map((r) => new Set(r.serious));
    if ([...c!].some((x) => a!.has(x) && b!.has(x))) return true;
  }
  if (n >= BACKSTOP_ROUNDS) {
    const sets = rounds.slice(-BACKSTOP_ROUNDS).map((r) => new Set(r.open));
    if (rounds[n - 1]!.open.some((x) => sets.every((s) => s.has(x)))) return true;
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
  const out: Record<string, [number, number][]> = Object.create(null) as Record<string, [number, number][]>;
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
      if (file !== null && newLeft > 0) (Object.hasOwn(out, file) ? out[file]! : (out[file] = [])).push([start, start + newLeft - 1]);
    }
  }
  return out;
}
