import { spawn } from 'node:child_process';
import type { FactoryConfig } from '../config/schema.js';
import { scrubSecrets } from '../evidence/scrub.js';
import type { DeployAdapter, DeployRecord } from './adapter.js';

const MAX_OUTPUT = 64 * 1024;

export class CommandDeployAdapter implements DeployAdapter {
  readonly name = 'command';

  constructor(private readonly cfg: FactoryConfig['deploy']) {}

  deploy(ctx: { environment: string; cwd: string }): Promise<DeployRecord> {
    const startedAt = new Date().toISOString();
    const command = scrubSecrets(this.cfg.command);
    return new Promise((resolve) => {
      let tail = '';
      let timedOut = false;
      let settled = false;
      let timer: NodeJS.Timeout | undefined;

      const finish = (exitCode: number | null, extra = '') => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        let output = scrubSecrets(tail + extra);
        if (output.length > MAX_OUTPUT) output = output.slice(-MAX_OUTPUT);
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

      const append = (chunk: Buffer) => {
        tail += chunk.toString('utf8');
        if (tail.length > MAX_OUTPUT * 2) tail = tail.slice(-MAX_OUTPUT);
      };

      let child;
      try {
        child = spawn('sh', ['-c', this.cfg.command], {
          cwd: ctx.cwd,
          env: { ...process.env, FACTORY_ENVIRONMENT: ctx.environment },
          detached: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (e) {
        finish(null, `spawn failed: ${(e as Error).message}`);
        return;
      }
      child.stdout.on('data', append);
      child.stderr.on('data', append);
      child.on('error', (e) => finish(null, `spawn failed: ${e.message}`));
      // 'exit' may fire while grandchildren still hold the pipes; resolve on close,
      // but the timeout path force-resolves after killing the group.
      child.on('close', (code) => finish(code));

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
