import { openDeploy } from '../deploy/waiting.js';
import type { CommandRunner } from '../github/client.js';
import { spawnRunner } from './runner.js';
import { parse, parseChangeId, required, UsageError } from './context.js';

/**
 * `zforge deploy-waiting --repo o/r --run id --change id --code sig --default-branch b` (the job `deploy-check`):
 * prints `ask=no`, with a notice that links the run, when an earlier run already has a deploy of this change and code
 * open; else `ask=yes`, also when GitHub cannot be read (with a warning): the deploy is then asked for as always. `run` is for tests.
 */
export async function deployWaitingCmd(argv: string[], run: CommandRunner = spawnRunner): Promise<number> {
  const v = parse(argv, { repo: { type: 'string' }, run: { type: 'string' }, change: { type: 'string' }, code: { type: 'string' }, 'default-branch': { type: 'string' } });
  const repo = required(v, 'repo');
  const ownRun = required(v, 'run');
  const code = required(v, 'code');
  const defaultBranch = required(v, 'default-branch');
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new UsageError('--repo must be owner/name');
  if (!/^[0-9]+$/.test(ownRun)) throw new UsageError('--run must be a run id');
  if (!/^[0-9a-f]{64}$/.test(code)) throw new UsageError('--code must be a CODE SIG (64 lowercase hex characters)');
  const change = parseChangeId(required(v, 'change'));
  let open: { url: string } | null = null;
  try {
    open = await openDeploy(run, { repo, ownRun, change, code, defaultBranch });
  } catch (e) {
    process.stdout.write(`::warning::open deploy requests could not be read, so the deploy is asked for: ${(e as Error).message.split('\n', 1)[0]}\n`);
  }
  process.stdout.write(open === null ? 'ask=yes\n' : `::notice::no second deploy request: this code already has one open: ${open.url}\nask=no\n`);
  return 0;
}
