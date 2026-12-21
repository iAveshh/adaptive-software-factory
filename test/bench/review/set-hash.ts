// `npm run bench:review:hash`: prints the sha256 of the known-bug set's files and, with `--write`, stores it in set/SET_SHA256.
// Edit a key, a case, the app or a fixture, bump set/VERSION, then run this with --write.
import '../../../src/review/records.js'; // first: the review modules import each other in a cycle
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordedSha256, SET_DIR, setSha256 } from './set.js';

const hash = setSha256();
if (process.argv.includes('--write')) {
  writeFileSync(join(SET_DIR, 'SET_SHA256'), `${hash}\n`);
  process.stdout.write(`written set/SET_SHA256: ${hash}\n`);
} else {
  const was = recordedSha256();
  process.stdout.write(`${hash}\n${was === hash ? 'matches set/SET_SHA256' : `differs from set/SET_SHA256 (${was ?? 'none'}): bump set/VERSION and run with --write`}\n`);
}
