// The bench runner: `npm run bench` (vitest with vitest.bench.config.ts). It is not part of `npm test`.
// Inputs come from the environment:
//   BENCH_SET      path of a factory-bench checkout (tickets/, seeds/, ...)
//   BENCH_TICKETS  comma-separated ticket ids
//   BENCH_TRIALS   trials per ticket
//   BENCH_MODEL    model name, recorded with each trial
//   BENCH_CEILING_USD  spend ceiling of the whole pass
//   BENCH_OUT      folder for the results
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLAUDE, root, usePipelineBundle } from '../helpers/workflow-exec-pipeline.js';
import { realBinFor, wrapperLauncher } from './budget.js';
import { safeName } from './grade.js';
import { runPass } from './pass.js';
import { runTrial } from './trial.js';

usePipelineBundle();

const need = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`bench: ${name} is not set`);
  return v;
};

/** `key: value` lines of the front matter of a ticket file. */
function frontMatter(text: string): Record<string, string> {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  const out: Record<string, string> = {};
  for (const l of (m?.[1] ?? '').split('\n')) {
    const i = l.indexOf(':');
    if (i > 0) out[l.slice(0, i).trim()] = l.slice(i + 1).trim();
  }
  return out;
}

describe('bench pass', () => {
  it('runs the chosen tickets', () => {
    const set = resolve(need('BENCH_SET'));
    const ids = need('BENCH_TICKETS').split(',').map((s) => s.trim()).filter(Boolean).map((id) => safeName('ticket id', id));
    const trials = Number(need('BENCH_TRIALS'));
    const out = resolve(need('BENCH_OUT'));
    need('BENCH_MODEL');
    const ceiling = Number(need('BENCH_CEILING_USD'));
    expect(ceiling > 0).toBe(true);
    expect(Number.isInteger(trials) && trials > 0).toBe(true);
    mkdirSync(out, { recursive: true });
    // The real binary sits behind the budget wrapper; the wrapper lowers --max-budget-usd to each trial's share.
    // A pass without BENCH_REAL_CLAUDE is refused unless BENCH_STUB=1 (a stub pass costs nothing and is no result).
    const stub = join(root, 'bench-agent-claude');
    writeFileSync(stub, CLAUDE, { mode: 0o755 });
    const realBin = realBinFor(process.env, stub);
    const agent = wrapperLauncher(root);
    // The model credential the real binary needs, by name only; nothing else of this environment reaches the agent.
    const credential = Object.fromEntries(['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'].filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
    // A planning number for the share of each run, not a limit: the ceiling is checked between trials, so a trial
    // that makes more runs can overshoot it. The low-limit key of the bench account is the only hard stop.
    const RUNS_PER_TRIAL = 6;
    const pass = runPass({
      ids,
      trials,
      ceilingUsd: ceiling,
      runsPerTrial: RUNS_PER_TRIAL,
      runOne: (id, t, shareUsd) => {
        const ticketFile = join(set, 'tickets', `${id}.md`);
        expect(existsSync(ticketFile), ticketFile).toBe(true);
        const ticket = readFileSync(ticketFile, 'utf8');
        const seedDir = join(set, 'seeds', safeName('ticket app', frontMatter(ticket)['app'] ?? ''));
        const yaml = readFileSync(join(seedDir, 'factory.yaml'), 'utf8');
        const r = runTrial({ seedDir, yaml, ticket, agentBin: agent, maxJobs: 12, approve: 'all', env: { ...credential, BENCH_REAL_CLAUDE: realBin, BENCH_SHARE_USD: shareUsd.toFixed(2) } });
        writeFileSync(join(out, `${id}-${t}.json`), JSON.stringify({ id, trial: t, stage: r.stage, jobs: r.jobs, ended: r.ended }, null, 2));
        return { ended: r.ended, resultFiles: r.resultFiles };
      },
    });
    writeFileSync(join(out, 'pass.json'), JSON.stringify({ incomplete: pass.incomplete, stoppedBy: pass.stoppedBy, spentUsd: pass.spentUsd, notRun: pass.notRun }, null, 2));
    // An incomplete pass is a failed run of the runner: its numbers are no result.
    expect(pass.incomplete, 'INCOMPLETE: the pass was stopped by the ceiling').toBe(false);
  });
});
