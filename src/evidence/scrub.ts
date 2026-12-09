const PATTERNS: RegExp[] = [
  /\bgh[po]_[A-Za-z0-9_]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bsk-ant-[A-Za-z0-9_-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /(Authorization:\s*Bearer\s+)[^\s"']+/gi,
];

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function scrubSecrets(text: string, secretValues: string[] = []): string {
  let out = text;
  // Longest first so a value containing another is fully removed.
  const values = secretValues.filter((v) => v.length > 0).sort((a, b) => b.length - a.length);
  for (const v of values) out = out.replace(new RegExp(escapeRe(v), 'g'), '[REDACTED]');
  for (const re of PATTERNS) {
    out = out.replace(re, (_m, prefix?: unknown) =>
      typeof prefix === 'string' ? `${prefix}[REDACTED]` : '[REDACTED]',
    );
  }
  return out;
}
