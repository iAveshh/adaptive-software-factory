/**
 * `factory lesson ...` (trusted, workflow only; a local run calls the same functions in src/evidence/lessons.ts):
 * - `collect --git-dir <fresh repo> --ref <commit> --out <file>`: the agent's factory-work/lessons.md from the lessons on
 *   the default-branch commit --ref; no file when there are none.
 * - `comment --change <id> --git-dir <fresh repo> --tip <commit> --base <commit> --repo R --pr n`: the pull request comment
 *   about the lessons the change adds or edits, once per content.
 */
import { writeFileSync } from 'node:fs';
import { lessonsFile, postLesson } from '../evidence/lessons.js';
import { secretValuesFrom } from '../evidence/secrets.js';
import { bareGit, type RunGit } from '../git/branch-update.js';
import { GhCliClient } from '../github/client.js';
import { COMMON_OPTS, folderFor, parse, parsePr, required, UsageError } from './context.js';
import { spawnRunner } from './runner.js';

const commit = (v: Record<string, unknown>, name: string): string => {
  const c = required(v, name);
  if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(c)) throw new UsageError(`--${name} must be a commit id`);
  return c;
};
const repository = (v: Record<string, unknown>): RunGit => {
  const d = required(v, 'git-dir');
  if (!d.startsWith('/')) throw new UsageError('--git-dir must be an absolute path');
  return bareGit(d);
};

export async function lessonCollect(argv: string[]): Promise<number> {
  const v = parse(argv, { 'git-dir': { type: 'string' }, ref: { type: 'string' }, out: { type: 'string' } });
  const out = required(v, 'out');
  const text = await lessonsFile(repository(v), commit(v, 'ref'), secretValuesFrom());
  if (text !== null) writeFileSync(out, text);
  process.stdout.write(`lessons: ${text === null ? 'none' : 'written'}\n`);
  return 0;
}

export async function lessonCommentCmd(argv: string[]): Promise<number> {
  const v = parse(argv, { ...COMMON_OPTS, 'git-dir': { type: 'string' }, tip: { type: 'string' }, base: { type: 'string' }, repo: { type: 'string' }, pr: { type: 'string' } });
  const pr = parsePr(required(v, 'pr'));
  const o = { id: folderFor(v).changeId, tip: commit(v, 'tip'), base: commit(v, 'base'), secrets: secretValuesFrom() };
  process.stdout.write(`lesson comment: ${await postLesson(new GhCliClient(spawnRunner, required(v, 'repo')), repository(v), pr, o)}\n`);
  return 0;
}
