import type { Harness } from '../config/schema.js';
import { PROMPT_PLACEHOLDER } from '../ci/script.js';
import { getAdapter, REVIEWER_HARNESSES } from '../harness/index.js';
import { config, parse, required, UsageError } from './context.js';

/**
 * `factory harness-args --stage ai-review --harness <h> [--host <host:port>] [--browser] [--prompt <text>]`: prints the
 * reviewer's harness command as JSON `{ command, args, env }`, from the adapter's reviewer allowance. Trusted workflow
 * code; the prompt defaults to the workflow's prompt placeholder. The model is `aiReview.model`, else the harness's
 * agent entry's.
 */
export async function harnessArgsCmd(argv: string[]): Promise<number> {
  const v = parse(argv, {
    stage: { type: 'string' }, harness: { type: 'string' }, host: { type: 'string' },
    browser: { type: 'boolean' }, prompt: { type: 'string' },
  });
  const stage = required(v, 'stage');
  if (stage !== 'ai-review') throw new UsageError(`--stage must be ai-review, not ${JSON.stringify(stage)}`);
  const h = required(v, 'harness');
  if (!(REVIEWER_HARNESSES as readonly string[]).includes(h)) throw new Error(`harness ${h} has no reviewer allowance`);
  const cfg = config(v);
  const adapter = getAdapter(h as Harness);
  const model = cfg.aiReview.model ?? cfg.agents?.find((a) => a.harness === h)?.model;
  const out = adapter.headless(typeof v['prompt'] === 'string' ? v['prompt'] : PROMPT_PLACEHOLDER, {
    cwd: '.',
    advisorEnabled: cfg.advisor.enabled && adapter.advisor === 'native',
    ...(model === undefined ? {} : { model }),
    reviewer: { ...(typeof v['host'] === 'string' ? { host: v['host'] } : {}), browser: v['browser'] === true },
  });
  process.stdout.write(JSON.stringify(out) + '\n');
  return 0;
}
