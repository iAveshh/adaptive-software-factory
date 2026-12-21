// (L-5) Everything the bench writes into REVIEW_BENCH_OUT goes through `writeOut`, so a model that echoes its environment
// into a finding cannot carry the model credential into a trial file, a summary, to-confirm.json or the artifact.
// Test support, never bundled. Only the NAMES of the two variables are written here; their values are read, never kept.
import { writeFileSync } from 'node:fs';

export const CREDENTIAL_NAMES = ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'] as const;
/** A value shorter than this is not replaced (it would mangle ordinary text, and no real credential is this short). */
export const MIN_CREDENTIAL_LENGTH = 8;
export const CREDENTIAL_MARK = '[credential]';

/** The credential values set in the given environments (this process's by default), the JSON-escaped form of each too. */
export function credentialValues(...envs: (Record<string, string | undefined> | undefined)[]): string[] {
  const out = new Set<string>();
  for (const env of envs.length === 0 ? [process.env] : envs) {
    for (const k of CREDENTIAL_NAMES) {
      const v = env?.[k] ?? '';
      if (v.length < MIN_CREDENTIAL_LENGTH) continue;
      out.add(v);
      out.add(JSON.stringify(v).slice(1, -1));
    }
  }
  // The longest first: a value that holds another is replaced as a whole.
  return [...out].sort((a, b) => b.length - a.length);
}

/** `text` with every occurrence of every credential value replaced by `[credential]`. */
export function redactCredential(text: string, values: string[] = credentialValues()): string {
  let t = text;
  for (const v of values) t = t.split(v).join(CREDENTIAL_MARK);
  return t;
}

/** The one way to write a file of the results folder. */
export function writeOut(path: string, text: string, values: string[] = credentialValues()): void {
  writeFileSync(path, redactCredential(text, values));
}
