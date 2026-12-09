// No leading \b on token patterns: `_` is a word char, so `x_ghp_...` must still match.
const TOKEN_PATTERNS: RegExp[] = [
  /gh[pousr]_[A-Za-z0-9_]{16,}/g,
  /github_pat_[A-Za-z0-9_]{16,}/g,
  /sk-ant-[A-Za-z0-9_-]{10,}/g,
  /AKIA[0-9A-Z]{16}/g,
];

// Whole value of an Authorization header, plain or JSON form.
const AUTH_HEADER = /("?Authorization"?\s*[:=]\s*"?)[^\r\n"',]+/gi;
// Credential after a scheme word in any context; the scheme word is kept.
const SCHEME_CRED = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;

// Values shorter than this are ignored: redacting 1-3 char strings would mangle ordinary text.
const MIN_SECRET_LEN = 4;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function scrubSecrets(text: string, secretValues: string[] = []): string {
  let out = text;
  // Longest first so a value containing another is fully removed.
  const values = secretValues
    .filter((v) => v.length >= MIN_SECRET_LEN)
    .sort((a, b) => b.length - a.length);
  for (const v of values) out = out.replace(new RegExp(escapeRe(v), 'g'), '[REDACTED]');
  for (const re of TOKEN_PATTERNS) out = out.replace(re, '[REDACTED]');
  out = out.replace(AUTH_HEADER, '$1[REDACTED]');
  out = out.replace(SCHEME_CRED, '$1 [REDACTED]');
  return out;
}
