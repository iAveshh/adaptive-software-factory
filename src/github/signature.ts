/**
 * The zforge line: a small logo and the name, so a person sees zforge's work also where GitHub shows
 * `github-actions[bot]`. It is the first thing a reader sees in every description, comment, review and reply; hidden
 * marker lines stay before it, for the readers that know a comment by its start. GitHub draws its markdown there too: an
 * HTML comment block ends at the line with `-->`, and `<img` with text after it on its line starts no HTML block.
 * Versions up to 2.x wrote it last, so every reader takes both places (`unsigned`). Added before a body's hash is taken.
 * The text holds no quote, `$`, backtick or backslash: the workflow writes it inside its shell strings.
 */
import { ZFORGE_VERSION } from '../version.js';

const PATH = 'https://raw.githubusercontent.com/iAveshh/zenith-forge/v';
export const SIGNATURE = `<img width=16 alt=logo src=${PATH}${ZFORGE_VERSION}/docs/images/zforge-logo.png> **zforge**`;

/** The line of any release: a body that has one keeps it. */
const LINE = `<img width=16 alt=logo src=${PATH.replace(/[./]/g, '\\$&')}[0-9A-Za-z.-]+/docs/images/zforge-logo\\.png> \\*\\*zforge\\*\\*`;
const AT_END = new RegExp(`(?:(?:\\r?\\n){1,2}|^)${LINE}\\s*$`);
const AT_START = new RegExp(`^${LINE}(?:\\r?\\n(?:\\r?\\n)?|$)`);
/** The lines a body starts with that hold only hidden comments. The workflow's shell takes them the same way (`sign`). */
const MARKERS = /^(?:<!--(?:(?!-->)[^\n])*-->\r?(?:\n|$))*/;

/** A body with the line before its first visible text, once. */
export function signed(body: string): string {
  const head = MARKERS.exec(body)![0];
  const rest = body.slice(head.length);
  if (AT_START.test(rest) || AT_END.test(body)) return body;
  return `${head}${head === '' || head.endsWith('\n') ? '' : '\n'}${SIGNATURE}${rest === '' ? '' : `\n\n${rest}`}`;
}

/** A body without the line, wherever a release put it: what a reader that goes by position or exact text looks at. */
export function unsigned(body: string): string {
  const head = MARKERS.exec(body)![0];
  const rest = body.slice(head.length);
  return AT_START.test(rest) ? head + rest.replace(AT_START, '') : body.replace(AT_END, '');
}
