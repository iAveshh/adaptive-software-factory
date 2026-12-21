// `npm run bench:review:confirm -- <passDir> <verdicts.json> [--allow-incomplete]`: writes summary-confirmed.md and
// summary-confirmed.json into the pass folder (and into each cell folder) from the verdicts of to-confirm.json.
import '../../../src/review/records.js'; // first: the review modules import each other in a cycle
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { confirmSummary } from './confirm.js';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
if (args.length !== 2) {
  process.stderr.write('usage: npm run bench:review:confirm -- <passDir> <verdicts.json> [--allow-incomplete]\n');
  process.exit(2);
}
try {
  const r = confirmSummary(resolve(args[0]!), JSON.parse(readFileSync(resolve(args[1]!), 'utf8')) as never, { allowIncomplete: process.argv.includes('--allow-incomplete') });
  process.stdout.write(`written summary-confirmed.md and summary-confirmed.json for ${r.cells.length} cell(s)${r.allowedIncomplete ? ' (INCOMPLETE pass)' : ''}\n`);
} catch (e) {
  process.stderr.write(`${(e as Error).message}\n`);
  process.exit(1);
}
