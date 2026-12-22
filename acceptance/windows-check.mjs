// Manual check of `factory run` on a real Windows PC. It touches only folders and processes that it made itself.
// Run in a checkout of the factory after `npm ci`: npx tsx acceptance/windows-check.mjs
// (needs Node 22, git, and sh.exe from Git for Windows on the PATH)
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// First: the review modules import each other, and this order loads them.
import '../src/local/run.ts';
import { removeRunFolder } from '../src/local/remove-run-folder.ts';
import { startApp, stopApp } from '../src/review/e2e.ts';

let failed = 0;
const check = (name, ok) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) failed++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const freePort = () => new Promise((resolve) => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});
const slash = (p) => p.replace(/\\/g, '/');
// One clean-up step: a failure is printed, and neither hides the results nor stops the other steps.
const cleanUp = (what, step) => {
  try {
    step();
  } catch (e) {
    console.log(`could not ${what}: ${e.code ?? e.message}`);
  }
};
const removeDir = (p) => cleanUp(`remove ${p}`, () => rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

async function stopCheck() {
  console.log('\n(a) start a fake app through sh, with a detached grandchild whose parent dies, then stop it');
  const run = mkdtempSync(join(tmpdir(), 'factory-run-wincheck-'));
  const port = await freePort();
  // The server is in the run folder; its own child names neither the folder nor the port.
  writeFileSync(join(run, 'server.cjs'), `
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process');
const child = cp.spawn(process.execPath, ['-e', 'setTimeout(() => {}, 600000)'], { stdio: 'ignore', cwd: require('node:os').tmpdir() });
fs.writeFileSync(path.join(__dirname, 'child.pid'), String(child.pid));
fs.writeFileSync(path.join(__dirname, 'server.pid'), String(process.pid));
require('node:http').createServer((q, r) => r.end('ok')).listen(${port}, '127.0.0.1');
setTimeout(() => process.exit(0), 600000);
`);
  // Starts the server detached and ends at once, so that the server has no living parent.
  writeFileSync(join(run, 'launcher.cjs'), `
require('node:child_process').spawn(process.execPath, [require('node:path').join(__dirname, 'server.cjs')], { detached: true, stdio: 'ignore' }).unref();
`);
  const ready = `http://127.0.0.1:${port}/`;
  const startedAt = Date.now();
  const app = await startApp({ cmd: `node "${slash(run)}/launcher.cjs"; sleep 600`, ready, timeoutMs: 30_000, cwd: run, env: process.env });
  const pids = ['server.pid', 'child.pid'].map((f) => (existsSync(join(run, f)) ? Number(readFileSync(join(run, f), 'utf8')) : 0));
  check('the app answered', app.ok);
  if (!app.ok) console.log(app.finding.body);
  else {
    const warning = stopApp(app.pid, 5000, { cwd: run, ready, startedAt, exited: app.exited });
    console.log(`warning from stopApp: ${warning ?? '(none)'}`);
    await sleep(1000);
    check('no warning', warning === null);
    check(`the started sh (pid ${app.pid}) is gone`, !alive(app.pid));
    check(`the orphaned server (pid ${pids[0]}) is gone`, pids[0] > 0 && !alive(pids[0]));
    check(`its child (pid ${pids[1]}) is gone`, pids[1] > 0 && !alive(pids[1]));
  }
  // Only the two this script started.
  for (const pid of pids) if (pid > 0 && alive(pid)) cleanUp(`stop pid ${pid}`, () => process.kill(pid));
  await sleep(500);
  removeDir(run);
}

async function removeCheck() {
  console.log('\n(b) remove a run folder with a path over 260 characters and a junction to an outside folder');
  const tmp = tmpdir();
  const repo = mkdtempSync(join(tmp, 'factory-wincheck-repo-'));
  const outside = mkdtempSync(join(tmp, 'factory-wincheck-outside-'));
  const run = join(tmp, `factory-run-wincheck-${Date.now().toString(36)}`);
  // A second worktree of the throwaway repo, moved away before the removal, like one on an unplugged drive.
  const other = join(tmp, `factory-wincheck-other-${Date.now().toString(36)}`);
  const git = (args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  try {
    git(['init', '--quiet']);
    git(['-c', 'user.name=check', '-c', 'user.email=check@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '--allow-empty', '--no-verify', '-m', 'check']);
    git(['worktree', 'add', '--quiet', '--detach', run]);
    git(['worktree', 'add', '--quiet', '--detach', other]);
    renameSync(other, `${other}-moved`);
    let deep = run;
    while (deep.length < 300) deep = join(deep, 'x'.repeat(50));
    mkdirSync(deep, { recursive: true });
    writeFileSync(join(deep, 'file'), 'x');
    const marker = join(outside, 'marker');
    writeFileSync(marker, 'keep me');
    symlinkSync(outside, join(run, 'junction-out'), 'junction');
    symlinkSync(outside, join(deep, 'junction-out'), 'junction');
    console.log(`longest path: ${join(deep, 'file').length} characters`);
    await removeRunFolder({ git: async (args) => git(args), path: run, tmp, warn: (l) => console.log(l) });
    check('the run folder is gone', !existsSync(run));
    check('the marker outside survived', existsSync(marker) && readFileSync(marker, 'utf8') === 'keep me');
    const list = git(['worktree', 'list']);
    check('git forgot the worktree', !list.includes('factory-run-wincheck-'));
    check('the record of the other, moved worktree survived', list.includes('factory-wincheck-other-'));
  } finally {
    // Only what this function made.
    for (const p of [run, repo, outside, other, `${other}-moved`]) removeDir(p);
  }
}

if (process.platform !== 'win32') console.log('Note: this is meant for Windows. Elsewhere part (a) fails: the detached server leaves the session.');
await stopCheck();
await removeCheck();
console.log(failed === 0 ? '\nAll checks passed.' : `\n${failed} check(s) failed.`);
process.exit(failed === 0 ? 0 : 1);
