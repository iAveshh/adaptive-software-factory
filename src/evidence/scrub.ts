// No leading \b on token patterns: `_` is a word char, so `x_ghp_...` must still match.
const TOKEN_PATTERNS: RegExp[] = [
  /gh[pousr]_[A-Za-z0-9_]{16,}/g,
  /github_pat_[A-Za-z0-9_]{16,}/g,
  /sk-ant-[A-Za-z0-9_-]{10,}/g,
  /AKIA[0-9A-Z]{16}/g,
];

// Credential-shaped value of an Authorization header, plain or JSON form: the first token after the prefix and an
// optional scheme word (kept) is hidden when it holds a digit or is 20+ characters long, wherever it sits, or when it is
// 8+ letters that end the value. It always ends at a character no token holds. A value of ordinary words
// ("Authorization: requests without a token are rejected") is prose, not a credential, and stays.
const TOKEN_CHAR = '[A-Za-z0-9._~+/=-]';
const AUTH_HEADER = new RegExp(
  `("?Authorization"?\\s*[:=]\\s*"?(?:[A-Za-z]+[ \\t]+)?)` +
    `(?:(?=${TOKEN_CHAR}*\\d)${TOKEN_CHAR}{8,}|${TOKEN_CHAR}{20,}|${TOKEN_CHAR}{8,}(?=[ \\t]*(?:["'\`,;)\\]}\\r\\n]|$)))(?!${TOKEN_CHAR})`,
  'gi',
);
// A header value in which something was hidden and more of the credential follows the mark: the whole value goes.
const AUTH_HEADER_AFTER_HIDDEN = /("?Authorization"?\s*[:=]\s*"?)[^\r\n"',]*\[REDACTED\][A-Za-z0-9._~+/=-][^\r\n"',]*/gi;
// Credential after a scheme word in any context; the scheme word is kept.
const SCHEME_CRED = /(\b(?:Bearer|Basic)\s+)[A-Za-z0-9._~+/=-]{8,}/gi;

// Values shorter than this are ignored: redacting 1-3 char strings would mangle ordinary text.
const MIN_SECRET_LEN = 4;

// Longer than the tokens only a pattern can recognise (no known value to measure).
const CUT_MARGIN = 4096;

/**
 * [start, end) of everything to hide, merged where they overlap. All of it is found on the ORIGINAL text, so hiding
 * one secret never stops another from being recognised or moves it.
 */
function secretRanges(text: string, secretValues: string[]): [number, number][] {
  const found: [number, number][] = [];
  for (const v of new Set(secretValues)) {
    if (v.length < MIN_SECRET_LEN) continue;
    for (let i = text.indexOf(v); i !== -1; i = text.indexOf(v, i + 1)) found.push([i, i + v.length]);
  }
  for (const re of TOKEN_PATTERNS) for (const m of text.matchAll(re)) found.push([m.index, m.index + m[0].length]);
  // Group 1 is the prefix that stays.
  for (const re of [AUTH_HEADER, SCHEME_CRED]) for (const m of text.matchAll(re)) found.push([m.index + m[1]!.length, m.index + m[0].length]);
  found.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [start, end] of found) {
    const last = merged[merged.length - 1];
    if (last && start < last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

/** `text` from offset `from` of the original, with every secret range hidden. */
function hide(text: string, ranges: [number, number][], from: number): string {
  let out = '';
  let at = from;
  for (const [start, end] of ranges) {
    if (end <= from) continue;
    out += `${text.slice(at, Math.max(start, from))}[REDACTED]`;
    at = end;
  }
  out += text.slice(at);
  // Once more over the result: a header value ends at a quote, comma or newline, and a secret holding one (now hidden)
  // would otherwise leave what follows it.
  for (const re of [AUTH_HEADER, AUTH_HEADER_AFTER_HIDDEN, SCHEME_CRED]) out = out.replace(re, '$1[REDACTED]');
  return out;
}

/**
 * Scrubs collected output whose start may have been cut off at an arbitrary point. A secret split by that cut no
 * longer matches, so its remainder would be kept: when `cut`, the head of the text is dropped as well, by at least
 * the length of the longest secret.
 */
export function scrubTail(text: string, secretValues: string[], cut: boolean): string {
  const margin = cut ? secretValues.reduce((n, v) => Math.max(n, v.length), CUT_MARGIN) : 0;
  return hide(text, secretRanges(text, secretValues), margin);
}

export function scrubSecrets(text: string, secretValues: string[] = []): string {
  return scrubTail(text, secretValues, false);
}
