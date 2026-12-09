import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ConfigError } from './config/load.js';
import { checkpointCheck, checkpointRecord } from './cli/checkpoint.js';
import { Blocked, UsageError } from './cli/context.js';
import { deployCmd } from './cli/deploy.js';
import { evidenceInit, evidenceVerify, evidenceWrite } from './cli/evidence.js';
import { classify, nextStageCmd, validateConfig } from './cli/stage.js';
import { SUBCOMMANDS } from './cli/subcommands.js';

type Handler = (argv: string[]) => Promise<number>;

// hook stop / hook pre-deploy are registered here and implemented by task 13B (which replaces these stubs).
const notImplemented: Handler = async () => {
  process.stderr.write('not implemented\n');
  return 1;
};

const HANDLERS: Record<(typeof SUBCOMMANDS)[number], Handler> = {
  'validate-config': validateConfig,
  classify,
  'next-stage': nextStageCmd,
  'evidence init': evidenceInit,
  'evidence write': evidenceWrite,
  'evidence verify': evidenceVerify,
  'checkpoint record': checkpointRecord,
  'checkpoint check': checkpointCheck,
  deploy: deployCmd,
  'hook stop': notImplemented,
  'hook pre-deploy': notImplemented,
};

export async function main(argv: string[]): Promise<number> {
  try {
    const sub = SUBCOMMANDS.find((s) => {
      const parts = s.split(' ');
      return parts.every((p, i) => argv[i] === p);
    });
    if (!sub) throw new UsageError(`usage: factory <${SUBCOMMANDS.join('|')}> [options]`);
    return await HANDLERS[sub](argv.slice(sub.split(' ').length));
  } catch (e) {
    if (e instanceof UsageError) {
      process.stderr.write(`usage error: ${e.message}\n`);
      return 2;
    }
    if (e instanceof Blocked) {
      process.stderr.write(e.lines.length ? e.lines.join('\n') + '\n' : `${e.message}\n`);
      process.stdout.write(JSON.stringify({ ok: false, reasons: e.lines.length ? e.lines : [e.message] }) + '\n');
      return 1;
    }
    process.stderr.write(`${e instanceof ConfigError ? '' : 'error: '}${(e as Error).message}\n`);
    return 1;
  }
}

function isEntry(): boolean {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}
if (isEntry()) process.exitCode = await main(process.argv.slice(2));
