// The `factory` command on a member's computer. The factory it runs comes from the default branch, not the checkout.
// That factory's `run-tests` and `run-format` run the project's own commands, by design.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { main } from '../cli/main.js';
import { fullRunner, spawnRunner, type FullRunner } from '../cli/runner.js';
import { plain } from '../cli/settings.js';
import { SUBCOMMANDS } from '../cli/subcommands.js';
import { FACTORY_VERSION } from '../version.js';
import { CLI_PATH, exitCode, inspect, render } from './check.js';
import { changeSettings, WrongUse, type Deps } from './set.js';
import { checkoutRoot, checkDefaultBranch, findProject, originRepo, ProjectError, trustedFile, validRepo, type Runner } from './project.js';

const notYet = (instead: string): string => `not available yet; until then, in a clone: factory install --target .${instead}`;
/** What to do while a command is not built. */
const NOT_YET: Record<string, string> = { setup: notYet(' --harness claude-code --client <name> --owner @<you>'), update: notYet('') };
const COMMANDS: [string, string][] = [
  ['setup', `set up the factory in a project (${NOT_YET['setup']})`],
  ['check', 'list what is missing or wrong in a project, and the fix'],
  ['settings', "show the settings of the project's factory.yaml, or change one (settings set, settings unset)"],
  ['update', `update the factory in a project (${NOT_YET['update']})`],
  ['run', 'run the next stage of a change on this computer'],
];

function help(all: boolean): string {
  const lines = ['usage: factory <command> [options]', '', ...COMMANDS.map(([name, what]) => `  ${name.padEnd(10)}${what}`), '', '--version prints the version.'];
  if (all) lines.push('', 'Also, as in .factory/factory.mjs:', ...SUBCOMMANDS.map((s) => `  ${s}`));
  else lines.push('--help --all lists every other command.');
  return `${lines.join('\n')}\n`;
}

const isRepo = (a: string): boolean => a === '--repo' || a.startsWith('--repo=');

/** The value of `--repo <v>` or `--repo=<v>`. */
function repoOption(argv: string[]): string | undefined {
  const at = argv.findIndex(isRepo);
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
    process.on('SIGHUP', pass);
    const done = (): void => {
      process.off('SIGINT', stay);
      process.off('SIGTERM', pass);
      process.off('SIGHUP', pass);
    };
    child.on('error', (e) => {
      done();
      reject(e);
    });
    child.on('close', (code, signal) => {
      done();
      resolve(signal === null ? (code ?? 1) : 128 + constants.signals[signal]);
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
  await checkDefaultBranch(project, run);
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

/** `factory settings`: the factory.yaml at the top of the checkout; with --remote, the repository of origin. */
async function settings(argv: string[], cwd: string, run: Runner): Promise<number> {
  if (argv.includes('--markdown')) return main(argv);
  // A file that was named may belong to another project than this folder.
  if (argv.some((a) => a === '--config' || a.startsWith('--config='))) return main(argv);
  const root = await checkoutRoot(cwd, run);
  const config = root === undefined ? undefined : join(root, 'factory.yaml');
  if (root === undefined || config === undefined || !existsSync(config)) throw new ProjectError('this folder has no factory.yaml: go to your project, or pass --config <file>');
  const extra = ['--config', config];
  if (argv.includes('--remote') && !argv.some(isRepo)) extra.push('--repo', await originRepo(root, run));
  return main([...argv, ...extra]);
}

const CHECK_USAGE = 'usage: factory check [--repo <owner>/<name>] [--json]';

/** `factory check`; undefined for wrong use. */
async function check(argv: string[], cwd: string, run: Runner): Promise<number | undefined> {
  let v: { repo?: string; json?: boolean };
  try {
    v = parseArgs({ args: argv, options: { repo: { type: 'string' }, json: { type: 'boolean' } } }).values;
  } catch {
    return undefined;
  }
  if (v.repo !== undefined && !validRepo(v.repo)) return undefined;
  const project = await findProject({ cwd, run, ...(v.repo === undefined ? {} : { repo: v.repo }) });
  const { lines, projectVersion } = await inspect(project, run, new Date());
  process.stdout.write(v.json === true ? `${JSON.stringify({ repo: project.repo, version: FACTORY_VERSION, projectVersion, lines }, null, 2)}\n` : render(lines, project.repo));
  return exitCode(lines);
}

export async function memberMain(argv: string[], deps: Partial<Omit<Deps, 'run'>> & { run?: Runner; settingsRun?: FullRunner } = {}): Promise<number> {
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
    // The factory would take the last one, not the one checked here.
    if (command === 'run') return rest.filter(isRepo).length > 1 ? usage('give --repo once') : await runTrusted(rest, cwd, run);
    if (command === 'check') return await check(rest, cwd, run) ?? usage(CHECK_USAGE);
    if (command === 'settings' && (rest[0] === 'set' || rest[0] === 'unset')) {
      return await changeSettings(rest.slice(1), rest[0] === 'unset', { ...deps, cwd, run: deps.settingsRun ?? fullRunner });
    }
    if (command === 'settings') return await settings(argv, cwd, run);
    if (Object.hasOwn(NOT_YET, command)) return usage(`factory ${command} is ${NOT_YET[command]!}`);
    if (SUBCOMMANDS.some((s) => s.split(' ').every((part, i) => argv[i] === part))) return await main(argv);
    return usage('usage: factory <command> [options]; factory --help lists the commands');
  } catch (e) {
    if (e instanceof WrongUse) return usage(e.message);
    process.stderr.write(`${e instanceof ProjectError ? '' : 'error: '}${plain((e as Error).message)}\n`);
    return 1;
  }
}
