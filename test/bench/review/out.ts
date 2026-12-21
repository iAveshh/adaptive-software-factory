// (L-5) Everything the bench writes into REVIEW_BENCH_OUT goes through `writeOut`, so a model that echoes its environment
// into a finding cannot carry the model credential into a trial file, a summary, to-confirm.json or the artifact.
// Test support, never bundled. Only the NAMES of the two variables are written here; their values are read, never kept.
import { writeFileSync } from 'node:fs';

export const CREDENTIAL_NAMES = ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'] as const;
/** A value shorter than this is not replaced (it would mangle ordinary text, and no real credential is this short). */
export const MIN_CREDENTIAL_LENGTH = 8;
export const CREDENTIAL_MARK = '[credential]';
/** (L4) A string holding the first or the last this many characters of a credential is refused as a whole. */
export const CREDENTIAL_EDGE = 12;
export const CREDENTIAL_REFUSED = '[refused: holds part of a credential]';

/** The credential values set in the given environments (this process's by default), the JSON-escaped form of each too. */
export function credentialValues(...envs: (Record<string, string | undefined> | undefined)[]): string[] {
  const out = new Set<string>();
  for (const env of envs.length === 0 ? [process.env] : envs) {
    for (const k of CREDENTIAL_NAMES) {
      const v = env?.[k] ?? '';
      if (v.length < MIN_CREDENTIAL_LENGTH) continue;
      out.add(v);
      out.add(JSON.stringify(v).slice(1, -1));
      // (L4) the encodings a model could print it in
      out.add(Buffer.from(v).toString('base64'));
      out.add(Buffer.from(v).toString('base64url'));
      out.add(Buffer.from(v).toString('base64').replace(/=+$/, ''));
    }
  }
  // The longest first: a value that holds another is replaced as a whole.
  return [...out].sort((a, b) => b.length - a.length);
}

/** `text` with every occurrence of every credential value replaced by `[credential]`; the whole text is replaced by a marker (unless `refuseEdges` is false, for a first pass of a caller that cleans the text and redacts again) when it still holds the first or last 12 characters of one. */
export function redactCredential(text: string, values: string[] = credentialValues(), refuseEdges = true): string {
  let t = text;
  for (const v of values) t = t.split(v).join(CREDENTIAL_MARK);
  // (L4) What is left after the whole values are replaced must hold no edge of one.
  for (const v of refuseEdges ? values : []) {
    if (v.length < CREDENTIAL_EDGE) continue;
    if (t.includes(v.slice(0, CREDENTIAL_EDGE)) || t.includes(v.slice(-CREDENTIAL_EDGE))) return CREDENTIAL_REFUSED;
  }
  return t;
}

/** The one way to write a file of the results folder. */
export function writeOut(path: string, text: string, values: string[] = credentialValues()): void {
  writeFileSync(path, redactCredential(text, values));
}
