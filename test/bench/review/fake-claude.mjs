#!/usr/bin/env node
// A fake `claude` for the review bench's tests (design D6). It never reaches a model or the network.
// FAKE_REVIEW names a JSON file: { findings, verdicts?, touch?, exit?, cost? }. It writes factory-work/review/findings.json
// (or, for the second look, factory-work/review/data/second-look.json), prints one result line and appends to FAKE_LOG:
// its argv, the NAMES of its environment variables and the value of its PATH (no other value). Test hooks: `watch`,
// `orphanMark`, `hang`, `staleVerdicts` (left in data/ by the first run).
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const spec = JSON.parse(readFileSync(process.env.FAKE_REVIEW, 'utf8'));
const secondLook = args.some((a) => a.includes('Second look:'));

if (process.env.FAKE_LOG) {
  appendFileSync(
    process.env.FAKE_LOG,
    `ARGV: ${args.join(' ')}\nENV: ${Object.keys(process.env).sort().join(',')}\nPATH=${process.env.PATH ?? ''}\n`,
  );
}

// `watch` names a folder: the log says whether it exists now (a test that no result is on disk while the pass runs).
if (process.env.FAKE_LOG && typeof spec.watch === 'string') appendFileSync(process.env.FAKE_LOG, `WATCH: ${existsSync(spec.watch)}\n`);
// A test of the timeout: `orphanMark` starts a helper that writes that file after 3 s unless it is killed, `hang` never ends.
if (typeof spec.orphanMark === 'string') spawn('sh', ['-c', `sleep 3; touch "${spec.orphanMark}"`], { stdio: 'ignore' });
if (spec.hang === true) await new Promise(() => setInterval(() => {}, 1000));

if (secondLook) {
  if (spec.verdicts !== undefined && spec.verdicts !== null) {
    mkdirSync('factory-work/review/data', { recursive: true });
    writeFileSync('factory-work/review/data/second-look.json', JSON.stringify(spec.verdicts));
  }
} else {
  if (spec.findings !== undefined && spec.findings !== null) {
    mkdirSync('factory-work/review', { recursive: true });
    writeFileSync('factory-work/review/findings.json', JSON.stringify(spec.findings));
    // `padBytes`: trailing spaces after the JSON (a findings file of any size; still valid JSON).
    if (typeof spec.padBytes === 'number') appendFileSync('factory-work/review/findings.json', ' '.repeat(spec.padBytes));
  }
  if (spec.staleVerdicts !== undefined && spec.staleVerdicts !== null) {
    mkdirSync('factory-work/review/data', { recursive: true });
    writeFileSync('factory-work/review/data/second-look.json', JSON.stringify(spec.staleVerdicts));
  }
  if (typeof spec.touch === 'string') appendFileSync(spec.touch, '\n// touched\n');
}

// `stderr`: text written on stderr (an auth error, say); `subtype` and `isError` override the result's fields.
if (typeof spec.stderr === 'string') process.stderr.write(spec.stderr);
// As the real CLI does for `--output-format stream-json --verbose` (the factory's local runs): one JSON object per line, an
// init line and an assistant line before the result line. `--output-format json` prints the result object alone.
// `noResult` leaves the result line out (a run that was killed, or a stream that ends early).
const streamed = args.includes('stream-json');
if (streamed) {
  process.stdout.write(`${JSON.stringify({ type: 'system', subtype: 'init', session_id: 'fake', tools: [], model: 'fake' })}\n`);
  process.stdout.write(`${JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'working' }] }, session_id: 'fake' })}\n`);
}
if (spec.noResult !== true) process.stdout.write(`${JSON.stringify({ type: 'result', subtype: spec.subtype ?? 'success', is_error: spec.isError ?? false, total_cost_usd: typeof spec.cost === 'number' ? spec.cost : 0.01, num_turns: 1, result: 'done' })}\n`);
process.exit(typeof spec.exit === 'number' ? spec.exit : 0);
