/**
 * The layout of what zforge writes for a person on GitHub: one box for what the reader must do, folds for the rest,
 * and the same text for every stop.
 */

/** The text in GitHub's alert box; only zforge's own text can start one (pr-body's defang breaks `[!`). */
export const box = (kind: 'IMPORTANT' | 'WARNING', text: string): string =>
  [`> [!${kind}]`, ...text.split(/\r\n?|\n/).map((l) => (l === '' ? '>' : `> ${l}`))].join('\n');

/** The fence that closes a code block still open at the end of `text` (with a leading newline), or ''. */
export function closer(text: string): string {
  let open: string | null = null;
  for (const line of text.split('\n')) {
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (m === null) continue;
    if (open === null) {
      if (!(m[1]![0] === '`' && m[2]!.includes('`'))) open = m[1]!;
    } else if (m[1]![0] === open[0] && m[1]!.length >= open.length && m[2]!.trim() === '') open = null;
  }
  return open === null ? '' : `\n${open}`;
}

/** A folded section. `summary` is trusted HTML; a fence open in `body` is closed inside the fold. */
export function fold(summary: string, body: string): string {
  const text = body.replace(/\r\n?/g, '\n').trim();
  return `<details>\n<summary>${summary}</summary>\n\n${text}${closer(text)}\n\n</details>`;
}

/**
 * A table cell's text: one line, every `|` escaped (GitHub splits on it also inside a code span). Backslashes before a
 * pipe or at the end are doubled, so they cannot undo an escape or take the cell's closing pipe.
 */
export const cell = (s: string): string =>
  s
    .replace(/[\s\u0000-\u001f\u007f]+/g, ' ')
    .trim()
    .replace(/(\\*)(\||$)/g, (_, slashes: string, pipe: string) => `${slashes}${slashes}${pipe && '\\|'}`);

/** Why zforge stopped, what to do about it, and anything more. */
export const stopText = (o: { why: string; todo: string; more?: string }): string =>
  [`**zforge stopped: ${o.why}.**`, box('WARNING', `**What to do:** ${o.todo}`), ...(o.more ? [o.more] : [])].join('\n\n');
