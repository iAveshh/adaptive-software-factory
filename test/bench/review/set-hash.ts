// `npm run bench:review:hash`: prints the sha256 of the known-bug set's files and, with `--write`, stores `<VERSION> <sha256>` in
// set/SET_SHA256. Edit a key, a case, the app or a fixture, bump set/VERSION, then run this. A new hash under an unchanged VERSION is
// refused unless `--same-version` is given (for edits before any real pass of the set exists).
import '../../../src/review/records.js'; // first: the review modules import each other in a cycle
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hashDecision, recordedSet, SET_DIR, setSha256 } from './set.js';

const version = readFileSync(join(SET_DIR, 'VERSION'), 'utf8').trim();
const hash = setSha256();
if (process.argv.includes('--write')) {
  const d = hashDecision({ version, sha256: hash, recorded: recordedSet(), sameVersion: process.argv.includes('--same-version') });
  if (d.write) writeFileSync(join(SET_DIR, 'SET_SHA256'), `${version} ${hash}\n`);
  process.stdout.write(`${d.message}\n`);
  if (!d.write) process.exitCode = 1;
} else {
  const was = recordedSet();
  process.stdout.write(`${version} ${hash}\n${was?.sha256 === hash && was.version === version ? 'matches set/SET_SHA256' : `differs from set/SET_SHA256 (${was === null ? 'none' : `${was.version} ${was.sha256}`}): bump set/VERSION and run with --write`}\n`);
}
