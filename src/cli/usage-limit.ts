/**
 * `zforge usage-limit --from <file> --stage <stage> [--pr <n>] --run-id <n> --run-url <url> [--counted] --config <path>`
 * (workflow only): for a run result that stopped at a usage limit, the comment on stdout and an ::error:: line on stderr;
 * for any other result nothing, exit 0. --counted: the claim of this run could not be taken back.
 */
import { resolve } from 'node:path';
import { getAdapter } from '../harness/index.js';
import { limitComment, limitLine } from '../harness/usage-limit.js';
import { COMMON_OPTS, config, parse, parsePr, required, UsageError } from './context.js';
import { MAX_RUN_OUTPUT, readFromFile } from './input.js';

export async function usageLimitCmd(argv: string[]): Promise<number> {
  const v = parse(argv, {
    ...COMMON_OPTS, from: { type: 'string' }, stage: { type: 'string' }, pr: { type: 'string' },
    'run-id': { type: 'string' }, 'run-url': { type: 'string' }, counted: { type: 'boolean' },
  });
  const from = required(v, 'from');
  const stage = required(v, 'stage');
  if (!/^[a-z][a-z-]{0,39}$/.test(stage)) throw new UsageError(`--stage must be a stage name, not ${JSON.stringify(stage)}`);
  const runId = required(v, 'run-id');
  if (!/^[0-9]{1,20}$/.test(runId)) throw new UsageError('--run-id must be digits');
  const runUrl = required(v, 'run-url');
  // GITHUB_SERVER_URL of the runner; file: is the pipeline tests' server (the merge line fetches from it).
  if (!/^(https?|file):\/\/[^\s()<>]+$/.test(runUrl)) throw new UsageError('--run-url must be a URL');
  const cfg = config(v);
  const runnerTemp = process.env['RUNNER_TEMP'];
  const limit = getAdapter(cfg.harness).usageLimit?.(readFromFile(from, resolve('zforge-evidence'), runnerTemp ? [runnerTemp] : [], MAX_RUN_OUTPUT)) ?? null;
  if (limit === null) return 0;
  // As cost record: who is billed is the sign-in the agent has in zforge.yaml.
  const licence = cfg.agents.find((a) => a.harness === cfg.harness)?.auth === 'claude-licence';
  const pr = typeof v['pr'] === 'string' ? parsePr(v['pr']) : null;
  process.stderr.write(`::error::${limitLine({ limit, licence })}\n`);
  process.stdout.write(`${limitComment({ limit, licence, stage, pr, runId, runUrl, counted: v['counted'] === true })}\n`);
  return 0;
}
