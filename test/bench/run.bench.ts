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
    const ids = need('BENCH_TICKETS').split(',').map((s) => s.trim()).filter(Boolean);
    const trials = Number(need('BENCH_TRIALS'));
    const out = resolve(need('BENCH_OUT'));
    need('BENCH_MODEL');
    need('BENCH_CEILING_USD');
    expect(Number.isInteger(trials) && trials > 0).toBe(true);
    mkdirSync(out, { recursive: true });
    const agent = join(root, 'bench-agent-claude');
    writeFileSync(agent, CLAUDE, { mode: 0o755 });
    for (const id of ids) {
      const ticketFile = join(set, 'tickets', `${id}.md`);
      expect(existsSync(ticketFile), ticketFile).toBe(true);
      const ticket = readFileSync(ticketFile, 'utf8');
      const seedDir = join(set, 'seeds', frontMatter(ticket)['app'] ?? '');
      const yaml = readFileSync(join(seedDir, 'factory.yaml'), 'utf8');
      for (let t = 1; t <= trials; t++) {
        const r = runTrial({ seedDir, yaml, ticket, agentBin: agent, maxJobs: 12, approve: 'all' });
        writeFileSync(join(out, `${id}-${t}.json`), JSON.stringify({ id, trial: t, stage: r.stage, jobs: r.jobs, ended: r.ended }, null, 2));
      }
    }
  });
});
