import { execFile } from 'node:child_process';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { resolveRepo, resolveToken, type CommandRunner } from './env.js';
import { createReadClient } from './github.js';
import { createStatusServer } from './server.js';
import { createStore } from './store.js';

/** The bundled view, injected at build time (esbuild define); undefined when running from source. */
declare const __FACTORY_STATUS_VIEW__: string | undefined;

const PLACEHOLDER_VIEW = '<!doctype html><title>factory status</title><p>View not bundled.</p>';

const run: CommandRunner = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, args, { encoding: 'utf8' }, (err, stdout) => {
      const code = err === null ? 0 : typeof err.code === 'number' ? err.code : 1;
      resolve({ stdout: stdout ?? '', exitCode: code });
    });
  });

async function originUrl(): Promise<string | null> {
  try {
    const r = await run('git', ['remote', 'get-url', 'origin']);
    return r.exitCode === 0 ? r.stdout.trim() || null : null;
  } catch {
    return null;
  }
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  try {
    const repo = resolveRepo(argv, await originUrl());
    const token = await resolveToken(process.env, run);
    const store = createStore({ client: createReadClient({ token }), repo });
    const viewHtml = typeof __FACTORY_STATUS_VIEW__ === 'string' ? __FACTORY_STATUS_VIEW__ : PLACEHOLDER_VIEW;
    const server = createStatusServer({ store, viewHtml });
    server.server.onclose = () => store.stop();
    await server.connect(new StdioServerTransport());
  } catch (e) {
    process.stderr.write(`factory status: ${(e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ').trim()}\n`);
    process.exit(1);
  }
}

await main();
