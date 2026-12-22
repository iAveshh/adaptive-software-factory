// The `factory` command on a member's computer. It never runs code from the checkout.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../cli/main.js';
import { spawnRunner } from '../cli/runner.js';
import { plain } from '../cli/settings.js';
import { SUBCOMMANDS } from '../cli/subcommands.js';
import { FACTORY_VERSION } from '../version.js';
import { checkoutRoot, findProject, ProjectError, trustedFile, type Runner } from './project.js';

const CLI_PATH = '.factory/factory.mjs';

const NOT_AVAILABLE = '(not available yet)';
const COMMANDS: [string, string][] = [
  ['setup', `set up the factory in a project ${NOT_AVAILABLE}`],
  ['check', `list what is missing or wrong in a project ${NOT_AVAILABLE}`],
  ['settings', "show the settings of the project's factory.yaml"],
  ['update', `update the factory in a project ${NOT_AVAILABLE}`],
  ['run', 'run the next stage of a change on this computer'],
];

function help(all: boolean): string {
  const lines = ['usage: factory <command> [options]', '', ...COMMANDS.map(([name, what]) => `  ${name.padEnd(10)}${what}`), '', '--version prints the version.'];
  if (all) lines.push('', 'Also, as in .factory/factory.mjs:', ...SUBCOMMANDS.map((s) => `  ${s}`));
  else lines.push('--help --all lists every other command.');
  return `${lines.join('\n')}\n`;
}

/** The value of `--repo <v>` or `--repo=<v>`. */
function repoOption(argv: string[]): string | undefined {
  const at = argv.findIndex((a) => a === '--repo' || a.startsWith('--repo='));
  if (at < 0) return undefined;
  return argv[at] === '--repo' ? argv[at + 1] : argv[at]!.slice('--repo='.length);
}

/** Runs the file with node, on this terminal, and gives its exit code. */
function start(file: string, args: string[], cwd: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [file, ...args], { cwd, stdio: 'inherit' });
    // Ctrl-C reaches the child by itself; this process stays, to give its exit code back and remove the file.
    const stay = (): void => {};
    const pass = (signal: NodeJS.Signals): void => void child.kill(signal);
    process.on('SIGINT', stay);
    process.on('SIGTERM', pass);
    const done = (): void => {
      process.off('SIGINT', stay);
      process.off('SIGTERM', pass);
    };
    child.on('error', (e) => {
      done();
      reject(e);
    });
    child.on('close', (code) => {
      done();
      resolve(code ?? 1);
    });
  });
}

/** `factory run`: the default branch's factory, which then checks by itself that the checkout matches it. */
async function runTrusted(argv: string[], cwd: string, run: Runner): Promise<number> {
  const repo = repoOption(argv);
  const project = await findProject({ cwd, run, ...(repo === undefined ? {} : { repo }) });
  if (project.fork === true && repo === undefined) {
    throw new ProjectError(`${project.repo} is a fork, and its default branch is not the project's trusted code: run this in a clone of the project itself, or pass --repo ${project.repo} to trust the fork`);
  }
  const code = await trustedFile(project, CLI_PATH, run);
  if (code === undefined) throw new ProjectError(`${project.repo} has no ${CLI_PATH} on ${project.defaultBranch}: install the factory first`);
  // mkdtemp makes a folder that only this user can read (mode 0700).
  const dir = mkdtempSync(join(tmpdir(), 'factory-member-'));
  try {
    const file = join(dir, 'factory.mjs');
    writeFileSync(file, code, { mode: 0o600 });
    return await start(file, ['run', ...argv], cwd);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function memberMain(argv: string[], deps: { run?: Runner; cwd?: string } = {}): Promise<number> {
  const run = deps.run ?? spawnRunner;
  const cwd = deps.cwd ?? process.cwd();
  const [command, ...rest] = argv;
  const usage = (line: string): number => {
    process.stderr.write(`${plain(line)}\n`);
    return 2;
  };
  try {
    // Two subcommands that start with the name of a command.
    if (command === 'update' && (rest[0] === 'plan' || rest[0] === 'done')) return await main(argv);
    if (command === undefined || command === '--help' || command === '-h') {
      process.stdout.write(help(rest.includes('--all')));
      return 0;
    }
    if (command === '--version') {
      process.stdout.write(`${FACTORY_VERSION}\n`);
      return 0;
    }
    if (command === 'run') return await runTrusted(rest, cwd, run);
    if (command === 'settings') {
      if (rest.some((a) => a === '--config' || a.startsWith('--config='))) return await main(argv);
      const root = await checkoutRoot(cwd, run);
      return await main(root === undefined ? argv : [...argv, '--config', join(root, 'factory.yaml')]);
    }
    if (COMMANDS.some(([name]) => name === command)) return usage(`factory ${command} is not available yet`);
    if (SUBCOMMANDS.some((s) => s.split(' ').every((part, i) => argv[i] === part))) return await main(argv);
    return usage('usage: factory <command> [options]; factory --help lists the commands');
  } catch (e) {
    process.stderr.write(`${e instanceof ProjectError ? '' : 'error: '}${plain((e as Error).message)}\n`);
    return 1;
  }
}
