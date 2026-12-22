import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FactoryConfig } from '../config/schema.js';
import { joinStreams, streamCapture } from '../evidence/capture.js';
import { scrubSecrets } from '../evidence/scrub.js';
import { secretValuesFrom } from '../evidence/secrets.js';
import { projectShell } from '../stack/shell.js';
import { killTree, releaseChild } from '../stack/win-processes.js';
import type { DeployAdapter, DeployRecord } from './adapter.js';

const MAX_OUTPUT = 64 * 1024;
// Working buffer is larger than the stored cap so scrubbing sees whole tokens before the cut.
const WORK_BUF = 128 * 1024;

/**
 * The workflow runs the trusted CLI with git pinned to its own directories and XDG_CONFIG_HOME=/nonexistent. The
 * client's deploy command is not part of that: a tool there (wrangler) failed creating its folder, and one that
 * clones would have acted on the pinned repository. It gets a fresh, empty config folder instead.
 */
function deployEnv(environment: string): { env: NodeJS.ProcessEnv; cleanup: () => void } {
  const env: NodeJS.ProcessEnv = { ...process.env, FACTORY_ENVIRONMENT: environment };
  delete env['GIT_DIR'];
  delete env['GIT_COMMON_DIR'];
  delete env['GIT_WORK_TREE'];
  // What the install step installed (declared tools first); HOME is already the real one here.
  if (env['FACTORY_STACK_PATH']) env['PATH'] = env['FACTORY_STACK_PATH'];
  if (env['XDG_CONFIG_HOME'] !== '/nonexistent') return { env, cleanup: () => {} };
  const dir = mkdtempSync(join(tmpdir(), 'factory-deploy-config-'));
  env['XDG_CONFIG_HOME'] = dir;
  return { env, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
export class CommandDeployAdapter implements DeployAdapter {
  readonly name = 'command';

  constructor(private readonly cfg: Omit<FactoryConfig['deploy'], 'secrets' | 'approval'> & { secrets?: string[] }) {}

  deploy(ctx: { environment: string; cwd: string }): Promise<DeployRecord> {
    const startedAt = new Date().toISOString();
    const { env, cleanup } = deployEnv(ctx.environment);
    // Values of the configured deploy secrets are scrubbed whatever their names.
    const secrets = [...secretValuesFrom(env), ...(this.cfg.secrets ?? []).map((n) => (env as NodeJS.ProcessEnv)[n] ?? '').filter((x) => x.length >= 4)];
    const command = scrubSecrets(this.cfg.command, secrets);
    return new Promise((resolve) => {
      const out = streamCapture(WORK_BUF);
      const err = streamCapture(WORK_BUF);
      let timedOut = false;
      let settled = false;
      let timer: NodeJS.Timeout | undefined;

      const finish = (exitCode: number | null, extra = '') => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        cleanup();
        // Each stream is scrubbed whole before anything is cut, so no token fragment survives a cut.
        const last = scrubSecrets(extra, secrets);
        const output = joinStreams(out.end(secrets).text, err.end(secrets).text, MAX_OUTPUT - last.length).text + last;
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

      let child;
      try {
        child = spawn(projectShell(), ['-c', this.cfg.command], {
          cwd: ctx.cwd,
          env,
          detached: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (e) {
        finish(null, `spawn failed: ${(e as Error).message}`);
        return;
      }
      child.stdout.on('data', out.push);
      child.stderr.on('data', err.push);
      child.on('error', (e) => finish(null, `spawn failed: ${e.message}`));
      // 'exit' may fire while grandchildren still hold the pipes; resolve on close,
      // but the timeout path force-resolves after killing the group.
      child.on('close', (code, signal) => finish(code, signal ? `\nkilled by ${signal}` : ''));

      timer = setTimeout(() => {
        timedOut = true;
        try {
          killTree(child, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
        // Don't wait on pipes a stray descendant might hold open.
        setTimeout(() => {
          releaseChild(child);
          finish(null);
        }, 500).unref();
      }, this.cfg.timeoutSeconds * 1000);
    });
  }
}
