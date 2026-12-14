import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import type { FactoryConfig } from '../config/schema.js';
import { scrubSecrets, scrubTail } from '../evidence/scrub.js';
import { secretValuesFrom } from '../evidence/secrets.js';
import type { DeployAdapter, DeployRecord } from './adapter.js';

const MAX_OUTPUT = 64 * 1024;
// Working buffer is larger than the stored cap so scrubbing sees whole tokens before the cut.
const WORK_BUF = 128 * 1024;
export class CommandDeployAdapter implements DeployAdapter {
  readonly name = 'command';

  constructor(private readonly cfg: Omit<FactoryConfig['deploy'], 'secrets' | 'approval'> & { secrets?: string[] }) {}

  deploy(ctx: { environment: string; cwd: string }): Promise<DeployRecord> {
    const startedAt = new Date().toISOString();
    const env = { ...process.env, FACTORY_ENVIRONMENT: ctx.environment };
    // Values of the configured deploy secrets are scrubbed whatever their names.
    const secrets = [...secretValuesFrom(env), ...(this.cfg.secrets ?? []).map((n) => (env as NodeJS.ProcessEnv)[n] ?? '').filter((x) => x.length >= 4)];
    const command = scrubSecrets(this.cfg.command, secrets);
    return new Promise((resolve) => {
      let tail = '';
      let cut = false;
      // One decoder per stream so a partial multibyte sequence on one never corrupts the other.
      const outDecoder = new StringDecoder('utf8');
      const errDecoder = new StringDecoder('utf8');
      let timedOut = false;
      let settled = false;
      let timer: NodeJS.Timeout | undefined;

      const finish = (exitCode: number | null, extra = '') => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        tail += outDecoder.end() + errDecoder.end();
        // Scrub the whole working buffer first, then cut, so no token fragment survives either cut.
        let output = scrubTail(tail + extra, secrets, cut);
        if (output.length > MAX_OUTPUT) {
          output = output.slice(-MAX_OUTPUT);
          const nl = output.indexOf('\n');
          // Drop the leading partial line, but never empty the output.
          if (nl >= 0 && nl < output.length - 1) output = output.slice(nl + 1);
        }
        resolve({
          adapter: this.name,
          command,
          startedAt,
          finishedAt: new Date().toISOString(),
          exitCode,
          timedOut,
          output,
          success: exitCode === 0 && !timedOut,
        });
      };

      const append = (decoder: StringDecoder) => (chunk: Buffer) => {
        tail += decoder.write(chunk);
        if (tail.length > WORK_BUF * 2) {
          tail = tail.slice(-WORK_BUF);
          cut = true;
        }
      };

      let child;
      try {
        child = spawn('sh', ['-c', this.cfg.command], {
          cwd: ctx.cwd,
          env,
          detached: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (e) {
        finish(null, `spawn failed: ${(e as Error).message}`);
        return;
      }
      child.stdout.on('data', append(outDecoder));
      child.stderr.on('data', append(errDecoder));
      child.on('error', (e) => finish(null, `spawn failed: ${e.message}`));
      // 'exit' may fire while grandchildren still hold the pipes; resolve on close,
      // but the timeout path force-resolves after killing the group.
      child.on('close', (code, signal) => finish(code, signal ? `\nkilled by ${signal}` : ''));

      timer = setTimeout(() => {
        timedOut = true;
        try {
          if (child.pid) process.kill(-child.pid, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
        // Don't wait on pipes a stray descendant might hold open.
        setTimeout(() => finish(null), 500).unref();
      }, this.cfg.timeoutSeconds * 1000);
    });
  }
}
