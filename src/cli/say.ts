/**
 * `zforge say --repo <o/r> --number <n> --body-file <file>` (trusted, workflow only): posts a comment on an issue or a
 * pull request by the project's GitHub App, and by the job token when the App cannot (voice.ts).
 */
import { readFileSync } from 'node:fs';
import { parse, parsePr, required } from './context.js';
import { ghClient } from './stage.js';

export async function sayCmd(argv: string[]): Promise<number> {
  const v = parse(argv, { repo: { type: 'string' }, number: { type: 'string' }, 'body-file': { type: 'string' } });
  await ghClient(v).postComment(parsePr(required(v, 'number')), readFileSync(required(v, 'body-file'), 'utf8'));
  return 0;
}
