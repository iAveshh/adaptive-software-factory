// Another version of the factory: its release is downloaded with the member's gh, checked, unpacked into a private
// temporary folder and started. Nothing of the file is unpacked or started before its sha256 and its GitHub
// attestation were both right. The sha256 comes from the same release, so the attestation is the proof.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { constants } from 'node:os';
import { join } from 'node:path';
import { findOnPath } from '../cli/runner.js';
import { compareVersions } from '../harness/index.js';
import { FACTORY_VERSION } from '../version.js';
import { RELEASES } from './check.js';
import { api, ProjectError, type Runner } from './project.js';
import { tempFolder } from './temp.js';

export const FACTORY_REPO = 'iAveshh/adaptive-software-factory';
const SIGNER = `${FACTORY_REPO}/.github/workflows/release.yml`;
/** The flags of `gh attestation verify` that are used; an older gh lacks the command or some of them. */
const VERIFY_FLAGS = ['--repo', '--signer-workflow', '--source-ref', '--deny-self-hosted-runners'];
const VERSION = /^\d+\.\d+\.\d+$/;
const NOTHING_RUN = 'so nothing of it was run';

const noAccess = (): ProjectError => new ProjectError(`your login cannot read ${FACTORY_REPO}, where the releases are: ask for access to it`);

export interface Release { version: string; notes: string }

/** The published releases, newest first; no draft and no pre-release. */
async function releases(run: Runner): Promise<Release[]> {
  const list = await api(`repos/${FACTORY_REPO}/releases?per_page=100`, FACTORY_REPO, run);
  if (!Array.isArray(list)) throw noAccess();
  return (list as { tag_name?: unknown; body?: unknown; draft?: unknown; prerelease?: unknown }[])
    .flatMap((r) => {
      const version = typeof r.tag_name === 'string' && r.tag_name.startsWith('v') ? r.tag_name.slice(1) : '';
      return r.draft === false && r.prerelease === false && VERSION.test(version) ? [{ version, notes: typeof r.body === 'string' ? r.body : '' }] : [];
    })
    .sort((a, b) => compareVersions(b.version, a.version));
}

export async function newestRelease(run: Runner): Promise<Release> {
  const [first] = await releases(run);
  if (first === undefined) throw new ProjectError(`${FACTORY_REPO} has no release yet`);
  return first;
}

/** Every release from `from` (not included) to `to`, newest first. The notes are GitHub's text, not yet cleaned. */
export async function releasesBetween(from: string, to: string, run: Runner): Promise<Release[]> {
  return (await releases(run)).filter((r) => compareVersions(r.version, from) > 0 && compareVersions(r.version, to) <= 0);
}

/** The tar of the system, by its absolute path: never one that lies in the folder we are in. */
function tarPath(): string {
  const found = process.platform === 'win32'
    // Windows' own: another tar on PATH may take `C:` for the name of a computer.
    ? join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tar.exe')
    : findOnPath('tar', process.env);
  if (found === undefined) throw new ProjectError('tar is not installed');
  return found;
}

/** Only plain files and folders under `package/`: nothing that could be written outside the folder it goes to. */
async function onlyInside(tar: string, file: string, name: string, run: Runner): Promise<void> {
  const names = await run(tar, ['-tzf', file]);
  const types = await run(tar, ['-tvzf', file]);
  if (names.exitCode !== 0 || types.exitCode !== 0) throw new ProjectError(`${name} could not be unpacked, ${NOTHING_RUN}`);
  const lines = (s: string): string[] => s.split(/\r?\n/).filter((l) => l !== '');
  const inside = (entry: string): boolean => entry.startsWith('package/') && !entry.includes('\\') && !entry.split('/').includes('..');
  // The first letter of a long listing is the kind of entry: a link is `l` or `h`.
  if (!lines(names.stdout).every(inside) || !lines(types.stdout).every((l) => /^[-d]/.test(l))) {
    throw new ProjectError(`${name} holds a file that could be written outside its folder, ${NOTHING_RUN}`);
  }
}

const isFile = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false })?.isFile() === true;

/** Downloads release `version` into `dir`, checks it and unpacks it; the program to start. */
async function into(dir: string, version: string, run: Runner): Promise<string> {
  const help = await run('gh', ['attestation', 'verify', '--help']);
  if (help.exitCode !== 0 || !VERIFY_FLAGS.every((f) => help.stdout.includes(f))) {
    // A gh that is not there is said by the next call.
    if (!help.stdout.startsWith('spawn failed')) throw new ProjectError('your gh cannot check where a release comes from, so nothing was downloaded: update gh: https://cli.github.com');
  }
  const tag = `v${version}`;
  if (await api(`repos/${FACTORY_REPO}/releases/tags/${tag}`, FACTORY_REPO, run) === undefined) {
    if (await api(`repos/${FACTORY_REPO}`, FACTORY_REPO, run) === undefined) throw noAccess();
    throw new ProjectError(`there is no release ${tag} of ${FACTORY_REPO}`);
  }
  const name = `factory-${version}.tgz`;
  const download = join(dir, 'download');
  mkdirSync(download);
  const got = await run('gh', ['release', 'download', tag, '--repo', FACTORY_REPO, '--pattern', name, '--pattern', `${name}.sha256`, '--dir', download]);
  if (got.exitCode !== 0) throw new ProjectError(`could not download release ${tag} of ${FACTORY_REPO}: check your network and run this again`);
  const file = join(download, name);
  for (const path of [file, `${file}.sha256`]) {
    if (!isFile(path)) throw new ProjectError(`release ${tag} has no file ${path.slice(download.length + 1)}, ${NOTHING_RUN}`);
  }
  const hash = createHash('sha256').update(readFileSync(file)).digest('hex');
  // As sha256sum writes it: the sum, two spaces (or a space and `*`), the name.
  const sums = readFileSync(`${file}.sha256`, 'utf8').split(/\r?\n/);
  if (!sums.includes(`${hash}  ${name}`) && !sums.includes(`${hash} *${name}`)) throw new ProjectError(`${name} does not have the sha256 of release ${tag}, ${NOTHING_RUN}`);
  const proof = await run('gh', ['attestation', 'verify', file, '--repo', FACTORY_REPO, '--signer-workflow', SIGNER, '--source-ref', `refs/tags/${tag}`, '--deny-self-hosted-runners']);
  if (proof.exitCode !== 0) throw new ProjectError(`gh could not confirm that the release workflow of ${FACTORY_REPO} built ${name}, ${NOTHING_RUN}`);

  // The same file that was checked: it lies in a folder that no other user can open.
  const tar = tarPath();
  await onlyInside(tar, file, name, run);
  const out = join(dir, 'unpacked');
  mkdirSync(out);
  if ((await run(tar, ['-xzf', file, '-C', out])).exitCode !== 0) throw new ProjectError(`${name} could not be unpacked, ${NOTHING_RUN}`);
  const entry = join(out, 'package', 'dist', 'factory-member.mjs');
  const manifest = join(out, 'package', 'package.json');
  let holds: unknown;
  try {
    holds = (JSON.parse(readFileSync(manifest, 'utf8')) as { version?: unknown } | null)?.version;
  } catch {
    holds = undefined;
  }
  if (holds !== version || !isFile(entry)) throw new ProjectError(`${name} does not hold factory ${version}, ${NOTHING_RUN}`);
  return entry;
}

/** `into` a new private folder, which a signal removes until `unhook` or `remove`. */
async function fetched(version: string, run: Runner): Promise<{ entry: string; unhook(): void; remove(): void }> {
  if (!VERSION.test(version)) throw new ProjectError('a version is written X.Y.Z, such as 1.2.0');
  const temp = tempFolder();
  try {
    return { entry: await into(temp.dir, version, run), unhook: temp.unhook, remove: temp.remove };
  } catch (e) {
    temp.remove();
    throw e;
  }
}

/** Downloads, verifies and unpacks the release into a private temporary folder. Throws ProjectError. */
export async function fetchRelease(version: string, run: Runner): Promise<{ entry: string; remove(): void }> {
  const { entry, remove } = await fetched(version, run);
  return { entry, remove };
}

/** Runs the file with node, on this terminal, and gives its exit code. */
export function start(file: string, args: string[], cwd: string, env: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [file, ...args], { cwd, stdio: 'inherit', env: { ...process.env, ...env } });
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

/** Starts that version's `factory` with these arguments on this terminal; its exit code. */
export async function runRelease(version: string, argv: string[], cwd: string, run: Runner): Promise<number> {
  // A program that was started for another version never starts one itself, so this cannot go round.
  if (process.env['FACTORY_HANDED_OVER'] === '1') {
    throw new ProjectError(`this is factory ${FACTORY_VERSION}, already started to do this for factory ${version}, and it is not that version: npm install -g ${RELEASES}/v${version}/factory-${version}.tgz, then run this again`);
  }
  process.stderr.write(`getting factory ${version}: it is checked, then it runs this command\n`);
  const release = await fetched(version, run);
  try {
    const done = start(release.entry, argv, cwd, { FACTORY_HANDED_OVER: '1' });
    // From here `start` answers the signals: it passes them on, and the folder is removed when the program ends.
    release.unhook();
    return await done;
  } finally {
    release.remove();
  }
}
