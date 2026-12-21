#!/usr/bin/env node
// The `claude` the bench puts on the path. It lowers the value after --max-budget-usd to this run's share and starts
// the real binary with the same arguments and environment. The factory's command line always carries
// `--max-budget-usd 10`; this is the only place that value is changed, and no shipped code is touched.
//
// Inputs, by name: BENCH_SHARE_USD (what this run may spend) and BENCH_REAL_CLAUDE (absolute path of the real binary).
// It refuses to start (exit 2, one line on stderr) when a variable is missing or wrong, when the flag has no value,
// when the flag is given more than once, or when the share is 0 (the line is then exactly `bench: ceiling reached`,
// and, when BENCH_CEILING_MARK names a file, that file is written: the runner decides "ceiling" from the file, never
// from text). The real binary gets no BENCH_ and no REVIEW_BENCH_ variable in its environment, and SIGTERM, SIGINT and
// SIGHUP sent to this wrapper are passed on to it.
import { spawn } from 'node:child_process';
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';

const FLAG = '--max-budget-usd';
const refuse = (why) => {
  process.stderr.write(`bench: ${why}\n`);
  process.exit(2);
};

const markPath = process.env.BENCH_CEILING_MARK;
const shareText = process.env.BENCH_SHARE_USD;
const real = process.env.BENCH_REAL_CLAUDE;
if (shareText === undefined || shareText === '') refuse('BENCH_SHARE_USD is not set');
if (real === undefined || real === '') refuse('BENCH_REAL_CLAUDE is not set');

const args = process.argv.slice(2);
const flagCount = args.filter((a) => a === FLAG || a.startsWith(`${FLAG}=`)).length;
if (flagCount > 1) refuse(`the command line has ${FLAG} more than once`);
const at = args.findIndex((a) => a === FLAG || a.startsWith(`${FLAG}=`));
if (at < 0) refuse(`the command line has no ${FLAG}`);
if (args[at] === FLAG && (args[at + 1] === undefined || args[at + 1].startsWith('--'))) refuse(`${FLAG} has no value`);

if (!/^\d+(\.\d{1,2})?$/.test(shareText)) refuse('BENCH_SHARE_USD is not an amount in dollars and cents');
const share = Number(shareText);
if (share > 1) refuse('BENCH_SHARE_USD is more than 1 USD, the largest share there is');
if (share === 0) {
  if (markPath) {
    try { writeFileSync(markPath, 'ceiling\n'); } catch { /* the line below still stops the run */ }
  }
  refuse('ceiling reached');
}
if (!isAbsolute(real) || !existsSync(real) || !statSync(real).isFile()) refuse('BENCH_REAL_CLAUDE is not the path of an existing file');

const out = args.map((a, i) => {
  if (a === `${FLAG}=${a.slice(FLAG.length + 1)}` && a.startsWith(`${FLAG}=`)) return `${FLAG}=${shareText}`;
  if (i === at + 1 && args[at] === FLAG) return shareText;
  return a;
});
// The real binary gets no BENCH_ or REVIEW_BENCH_ variable (not the share, not its own path, not the mark): an agent that
// reads its environment learns nothing of the bench. Credentials and everything else pass on.
const childEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('BENCH_') && !k.startsWith('REVIEW_BENCH_')));
const child = spawn(real, out, { stdio: 'inherit', env: childEnv });
// A runner that stops this wrapper (a timeout) must stop the real binary too: forward the signal.
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => { try { child.kill(sig); } catch { /* already gone */ } });
child.on('error', (e) => refuse(`the real binary could not be started: ${e.code ?? 'error'}`));
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 128 : 1)));
