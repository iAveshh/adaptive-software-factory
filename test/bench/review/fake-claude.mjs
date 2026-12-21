#!/usr/bin/env node
// A fake `claude` for the review bench's tests (design D6). It never reaches a model or the network.
// FAKE_REVIEW names a JSON file: { findings, verdicts?, touch?, exit?, cost? }. It writes factory-work/review/findings.json
// (or, for the second look, factory-work/review/data/second-look.json), prints one result line and appends to FAKE_LOG:
// its argv, the NAMES of its environment variables and the value of its PATH (no other value).
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const spec = JSON.parse(readFileSync(process.env.FAKE_REVIEW, 'utf8'));
const secondLook = args.some((a) => a.includes('Second look:'));

if (process.env.FAKE_LOG) {
  appendFileSync(
    process.env.FAKE_LOG,
    `ARGV: ${args.join(' ')}\nENV: ${Object.keys(process.env).sort().join(',')}\nPATH=${process.env.PATH ?? ''}\n`,
  );
}

if (secondLook) {
  if (spec.verdicts !== undefined && spec.verdicts !== null) {
    mkdirSync('factory-work/review/data', { recursive: true });
    writeFileSync('factory-work/review/data/second-look.json', JSON.stringify(spec.verdicts));
  }
} else {
  if (spec.findings !== undefined && spec.findings !== null) {
    mkdirSync('factory-work/review', { recursive: true });
    writeFileSync('factory-work/review/findings.json', JSON.stringify(spec.findings));
  }
  if (typeof spec.touch === 'string') appendFileSync(spec.touch, '\n// touched\n');
}

process.stdout.write(`${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: typeof spec.cost === 'number' ? spec.cost : 0.01, num_turns: 1, result: 'done' })}\n`);
process.exit(typeof spec.exit === 'number' ? spec.exit : 0);
