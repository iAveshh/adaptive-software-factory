/**
 * The zforge line: a small logo and the name, so a person sees zforge's work also where GitHub shows
 * `github-actions[bot]`. Last in a comment or review body (some readers take the first lines by position), first in a
 * pull request description. Added before a body's hash is taken. The text holds no quote, `$`, backtick or backslash:
 * the workflow writes it inside its shell strings.
 */
import { ZFORGE_VERSION } from '../version.js';

const PATH = 'https://raw.githubusercontent.com/iAveshh/zenith-forge/v';
export const SIGNATURE = `<img width=16 alt=logo src=${PATH}${ZFORGE_VERSION}/docs/images/zforge-logo.png> **zforge**`;

/** The line of any release: a body that has one keeps it. */
const LINE = `<img width=16 alt=logo src=${PATH.replace(/[./]/g, '\\$&')}[0-9A-Za-z.-]+/docs/images/zforge-logo\\.png> \\*\\*zforge\\*\\*`;
const AT_END = new RegExp(`(?:^|\\n)${LINE}\\s*$`);
const AT_START = new RegExp(`^${LINE}(?:\\r?\\n|$)`);

/** A comment or review body with the line at its end, once. */
export const signed = (body: string): string => (AT_END.test(body) ? body : `${body.replace(/\s+$/, '')}\n\n${SIGNATURE}`);

/** A pull request description with the line at its start, once. */
export const signedFirst = (body: string): string => (AT_START.test(body) ? body : `${SIGNATURE}\n\n${body}`);
