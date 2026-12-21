// `npm run bench:review:confirm -- <passDir> <verdicts.json> --judge "<who judged>" [--allow-incomplete]`: writes
// summary-confirmed.md and summary-confirmed.json into the pass folder (and into each cell folder) from the verdicts of
// judge/to-confirm.json.
import '../../../src/review/records.js'; // first: the review modules import each other in a cycle
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { confirmSummary } from './confirm.js';

const argv = process.argv.slice(2);
const at = argv.indexOf('--judge');
const judge = at < 0 ? undefined : argv[at + 1];
const args = argv.filter((a, i) => !a.startsWith('--') && i !== at + 1);
if (args.length !== 2 || judge === undefined || judge.trim() === '' || judge.startsWith('--')) {
  process.stderr.write('usage: npm run bench:review:confirm -- <passDir> <verdicts.json> --judge "<who judged: a person, or a model name that is not the model under test>" [--allow-incomplete]\n');
  process.exit(2);
}
try {
  const verdictsText = readFileSync(resolve(args[1]!), 'utf8');
  const r = confirmSummary(resolve(args[0]!), JSON.parse(verdictsText) as never, { judge, verdictsSha256: createHash('sha256').update(verdictsText).digest('hex'), allowIncomplete: argv.includes('--allow-incomplete') });
  process.stdout.write(`written summary-confirmed.md and summary-confirmed.json for ${r.cells.length} cell(s)${r.allowedIncomplete ? ' (INCOMPLETE pass)' : ''}\n`);
} catch (e) {
  process.stderr.write(`${(e as Error).message}\n`);
  process.exit(1);
}
