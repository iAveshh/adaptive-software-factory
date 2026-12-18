/** The documentation standard: a pure check that a spec or pull-request description has the required sections. */

export type DocKind = 'spec' | 'pr';

export const SPEC_HEADINGS: readonly string[] = [
  'Problem', 'Goals', 'Non-goals', 'Design', 'Alternatives', 'Acceptance criteria', 'Risks and rollback', 'Assumptions', 'Open questions',
];
export const PR_HEADINGS: readonly string[] = ['Why', 'What changed', 'How verified', 'Risk and rollback', 'Out of scope'];

/** Sections that may say "None". */
const OPTIONAL: ReadonlySet<string> = new Set(['Assumptions', 'Open questions', 'Out of scope']);
const FILLER = /^(n\/a|na|none|-|tbd|_no response_|(?:\.\s*){3,}|…+)$/;

const isFiller = (body: string): boolean => {
  const t = body.trim().toLowerCase();
  return t === '' || FILLER.test(t) || FILLER.test(t.replace(/[.!,;:]+$/, '').trim() || t);
};

interface Parsed { title: string | null; sections: { name: string; body: string }[] }

function parse(text: string): Parsed {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length && lines[i]!.trim() === '') i++;
  const first = lines[i];
  const title = first !== undefined && /^# \S/.test(first) ? first.slice(2).trim() : null;
  if (title !== null) i++;
  const sections: Parsed['sections'] = [];
  // Fences as CommonMark has them: up to 3 spaces, 3+ of one character; only the same character, at least as long,
  // with nothing after it, closes.
  let open: string | null = null;
  for (; i < lines.length; i++) {
    const line = lines[i]!;
    const f = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    let inFence = open !== null;
    if (f !== null) {
      if (open === null) {
        if (!(f[1]![0] === '`' && f[2]!.includes('`'))) {
          open = f[1]!;
          inFence = true;
        }
      } else if (f[1]![0] === open[0] && f[1]!.length >= open.length && f[2]!.trim() === '') open = null;
    }
    const m = !inFence ? /^ {0,3}## +(.*?)\s*#*\s*$/.exec(line) : null;
    if (m) sections.push({ name: m[1]!, body: '' });
    else if (sections.length > 0) sections[sections.length - 1]!.body += line + '\n';
  }
  return { title, sections };
}

/**
 * The body of a document's `## <name>` section (fences respected as in the check), or null when it has none; `empty`
 * when it is blank or says None/N/A (the documentation standard's emptiness rule).
 */
export function sectionOf(text: string, name: string): { body: string; empty: boolean } | null {
  const s = parse(text).sections.find((x) => x.name === name);
  return s === undefined ? null : { body: s.body, empty: isFiller(s.body) };
}

/**
 * How many open questions the spec lists: the top-level list items of its "## Open questions" section (a plain
 * paragraph counts as one); 0 when the section is missing or says None/N/A (the documentation standard's emptiness rule).
 */
export function openQuestionCount(text: string): number {
  const s = parse(text).sections.find((x) => x.name === 'Open questions');
  if (s === undefined || isFiller(s.body)) return 0;
  const items = s.body.split('\n').filter((l) => /^ ?(?:[-*+]|\d+[.)])\s+\S/.test(l)).length;
  return Math.max(1, items);
}

const JIRA_ANY = /(?:^|[\s(,])([A-Z][A-Z0-9_]{1,9}-[1-9][0-9]*)(?=$|[\s),])/;

/** The title line of a spec and the Jira id in it (null when none), or null when there is no title line. */
export function specTitle(text: string): { title: string; jiraId: string | null } | null {
  const { title } = parse(text);
  if (title === null) return null;
  return { title, jiraId: JIRA_ANY.exec(title)?.[1] ?? null };
}

/** Problems with a spec or pr.md (empty when it is well-formed). */
export function checkDocument(kind: DocKind, text: string, opts: { jiraKey?: string } = {}): string[] {
  const required = kind === 'spec' ? SPEC_HEADINGS : PR_HEADINGS;
  const { title, sections } = parse(text);
  const problems: string[] = [];
  if (title === null) problems.push('missing title line');
  else if (kind === 'spec' && opts.jiraKey !== undefined) {
    const id = new RegExp(`(?:^|[\\s(,])${opts.jiraKey}-[1-9][0-9]*(?=$|[\\s),])`);
    if (!id.test(title)) problems.push(`spec title needs a Jira id like ${opts.jiraKey}-123`);
  }
  const seen = new Set<string>();
  for (const s of sections) {
    if (!required.includes(s.name)) problems.push(`unknown section: ${s.name}`);
    else if (seen.has(s.name)) problems.push(`section out of order: ${s.name}`);
    seen.add(s.name);
  }
  // Walk the required order; a section placed before one already kept is out of order.
  let last = -1;
  for (const name of required) {
    const at = sections.findIndex((s) => s.name === name);
    if (at < 0) {
      problems.push(`missing section: ${name}`);
      continue;
    }
    if (at < last) problems.push(`section out of order: ${name}`);
    else last = at;
    if (!OPTIONAL.has(name) && isFiller(sections[at]!.body)) problems.push(`empty section: ${name}`);
  }
  return problems;
}
