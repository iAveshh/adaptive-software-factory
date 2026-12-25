/**
 * `zforge say --repo <o/r> --number <n> --body-file <file>` (trusted, workflow only): posts a comment on an issue or a
 * pull request by the project's GitHub App, and by the job token when the App cannot (voice.ts).
 */
import { readFileSync } from 'node:fs';
import { PostUnclear } from '../github/client.js';
import { parse, parsePr, required } from './context.js';
import { ghClient } from './stage.js';

/** The App may have posted it and that cannot be looked up: the workflow's shell then posts nothing more. */
export const SAY_UNCLEAR = 75;

export async function sayCmd(argv: string[]): Promise<number> {
  const v = parse(argv, { repo: { type: 'string' }, number: { type: 'string' }, 'body-file': { type: 'string' } });
  try {
    await ghClient(v).postComment(parsePr(required(v, 'number')), readFileSync(required(v, 'body-file'), 'utf8'));
  } catch (e) {
    if (!(e instanceof PostUnclear)) throw e;
    process.stderr.write(`${e.message}\n`);
    return SAY_UNCLEAR;
  }
  return 0;
}
