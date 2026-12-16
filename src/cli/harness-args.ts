import type { Harness } from '../config/schema.js';
import { PROMPT_PLACEHOLDER } from '../ci/script.js';
import { getAdapter, REVIEWER_HARNESSES } from '../harness/index.js';
import { parseArgs } from 'node:util';
import { config, required, UsageError } from './context.js';

/**
 * `factory harness-args --stage ai-review --harness <h> [--host <host:port>] [--browser] [--prompt <text>] [--secret-env NAME]...`: prints the
 * reviewer's harness command as JSON `{ command, args, env }`, from the adapter's reviewer allowance. Trusted workflow
 * code; the prompt defaults to the workflow's prompt placeholder. The model is `aiReview.model`, else the harness's
 * agent entry's.
 */
export async function harnessArgsCmd(argv: string[]): Promise<number> {
  let v: Record<string, unknown>;
  try {
    const p = parseArgs({
      args: argv, strict: true, allowPositionals: false,
      options: {
        config: { type: 'string' }, stage: { type: 'string' }, harness: { type: 'string' }, host: { type: 'string' },
        browser: { type: 'boolean' }, prompt: { type: 'string' }, 'secret-env': { type: 'string', multiple: true },
      },
    });
    v = p.values;
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const stage = required(v, 'stage');
  if (stage !== 'ai-review') throw new UsageError(`--stage must be ai-review, not ${JSON.stringify(stage)}`);
  const h = required(v, 'harness');
  if (!(REVIEWER_HARNESSES as readonly string[]).includes(h)) throw new Error(`harness ${h} has no reviewer allowance`);
  const secretEnvVars = (v['secret-env'] as string[] | undefined) ?? [];
  for (const n of secretEnvVars) if (!/^[A-Z][A-Z0-9_]*$/.test(n)) throw new UsageError(`invalid --secret-env ${JSON.stringify(n)}`);
  const cfg = config(v);
  const adapter = getAdapter(h as Harness);
  const model = cfg.aiReview.model ?? cfg.agents?.find((a) => a.harness === h)?.model;
  const out = adapter.headless(typeof v['prompt'] === 'string' ? v['prompt'] : PROMPT_PLACEHOLDER, {
    cwd: '.',
    advisorEnabled: cfg.advisor.enabled && adapter.advisor === 'native',
    ...(model === undefined ? {} : { model }),
    // Names (never values) of the variables holding the agent credential, for a harness that redacts by name.
    secretEnvVars,
    reviewer: { ...(typeof v['host'] === 'string' ? { host: v['host'] } : {}), browser: v['browser'] === true },
  });
  process.stdout.write(JSON.stringify(out) + '\n');
  return 0;
}
