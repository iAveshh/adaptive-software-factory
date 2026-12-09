#!/usr/bin/env node
// Phase 1 sandbox deploy: build, copy into .sandbox-deploy/<env>/, start on a free port,
// check /health, then tear the process down. Exit 0 only if the health check returned 200.
// SANDBOX_FORCE_FAIL=1 makes the health check fail on purpose (used by the tests).
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env.FACTORY_ENVIRONMENT || 'staging';
if (!/^[A-Za-z0-9._-]{1,40}$/.test(env) || env === '.' || env === '..') {
  console.error(`invalid FACTORY_ENVIRONMENT ${JSON.stringify(env)}: expected 1-40 of A-Z a-z 0-9 . _ -`);
  process.exit(2);
}
const forceFail = process.env.SANDBOX_FORCE_FAIL === '1';

let child;
function cleanup() {
  if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
}
process.on('exit', cleanup);
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    cleanup();
    process.exit(130);
  });
}

function fail(msg) {
  console.error(msg);
  cleanup();
  process.exit(1);
}

function freePort() {
  return new Promise((res, rej) => {
    const s = createServer();
    s.once('error', rej);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => res(port));
    });
  });
}

const build = spawnSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
if (build.status !== 0) fail('build failed');

const target = join(root, '.sandbox-deploy', env);
rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
cpSync(join(root, 'dist'), join(target, 'dist'), { recursive: true });
cpSync(join(root, 'package.json'), join(target, 'package.json'));

const port = await freePort();
child = spawn(process.execPath, ['dist/server.js'], {
  cwd: target,
  env: { ...process.env, PORT: String(port) },
  stdio: ['ignore', 'ignore', 'inherit'],
});
let exited = false;
child.once('exit', () => (exited = true));

// In force-fail mode probe a path the app does not serve, with a short deadline.
const probe = forceFail ? '/__sandbox_force_fail' : '/health';
const deadline = Date.now() + (forceFail ? 1500 : 10000);
let ok = false;
let last = 'no response';
while (Date.now() < deadline && !exited) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}${probe}`, { signal: AbortSignal.timeout(1000) });
    last = `status ${r.status}`;
    if (r.status === 200) {
      ok = true;
      break;
    }
  } catch (e) {
    last = e instanceof Error ? e.message : String(e);
  }
  await new Promise((r) => setTimeout(r, 200));
}

if (!ok) fail(`health check failed for ${env} on port ${port}: ${exited ? 'process exited early' : last}`);
console.log(`deployed ${env} on port ${port}`);
cleanup();
process.exit(0);
