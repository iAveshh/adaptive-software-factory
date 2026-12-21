import { rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readClientCi, type ClientCiApi } from '../client-ci/read.js';
import { codeSig, type Git } from '../local/trusted-facts.js';
import { GhCliClient } from '../github/client.js';
import { Blocked, config, parse, required, UsageError } from './context.js';
import { spawnRunner } from './runner.js';

/** Own commits read at most (the tip and what the factory's record commits left on the same code). */
const MAX_COMMITS = 40;
const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

export interface ClientCiDeps {
  gh?: ClientCiApi;
  /** The repository to read git from (default: the working directory). */
  cwd?: string;
}

/** The host of GITHUB_SERVER_URL (GitHub Enterprise), else github.com. */
function serverHost(): string {
  try {
    return new URL(process.env['GITHUB_SERVER_URL'] ?? 'https://github.com').hostname;
  } catch {
    return 'github.com';
  }
}

function gitIn(cwd: string | undefined): Git {
  return async (args) => {
    const { stdout, exitCode } = await spawnRunner('git', cwd === undefined ? args : ['-C', cwd, ...args]);
    if (exitCode !== 0) throw new Error(`git ${args[0]} failed (exit ${exitCode})`);
    return stdout;
  };
}

/**
 * `factory client-ci read --repo <R> --branch <B> --default-branch <D> --config <f> --out <file>`
 *
 * Reads the check results of the client's CI for the change's tip and for the default branch's tip, from the refs
 * `refs/remotes/origin/<B>` and `refs/remotes/origin/<D>` of the fresh repository. The commits and their CODE SIG are
 * computed here, by trusted code. Exit 0 and the file only when every call worked; an API or git error is exit 1, with
 * no file (an older file at `--out` is removed first), so a failed read is never taken for a result.
 */
export async function clientCiRead(argv: string[], deps: ClientCiDeps = {}): Promise<number> {
  // A result file from an earlier read must never be mistaken for this one, even when this call is a usage error
  // (so it goes before the arguments are even parsed).
  const outIdx = argv.findIndex((a) => a === '--out' || a.startsWith('--out='));
  const outArg = outIdx < 0 ? undefined : argv[outIdx]!.startsWith('--out=') ? argv[outIdx]!.slice(6) : argv[outIdx + 1];
  if (outArg !== undefined && outArg !== '') rmSync(resolve(outArg), { force: true });
  const v = parse(argv, { repo: { type: 'string' }, branch: { type: 'string' }, 'default-branch': { type: 'string' }, config: { type: 'string' }, out: { type: 'string' }, change: { type: 'string' } });
  const branch = required(v, 'branch');
  const def = required(v, 'default-branch');
  for (const [n, b] of [['--branch', branch], ['--default-branch', def]] as const) {
    if (!BRANCH_RE.test(b) || b.includes('..') || b.endsWith('/')) throw new UsageError(`${n} is not a plain branch name`);
  }
  const m = /^factory\/([A-Za-z0-9][A-Za-z0-9._-]{0,63})$/.exec(branch);
  const changeId = typeof v['change'] === 'string' ? v['change'] : m?.[1];
  if (changeId === undefined || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(changeId)) throw new UsageError('--branch must be factory/<change id>, or give --change');
  const cfg = config(v);
  if (cfg.clientCi === undefined) throw new UsageError('factory.yaml has no clientCi section');
  const repo = required(v, 'repo');
  const out = resolve(required(v, 'out'));
  let gh: ClientCiApi;
  try {
    gh = deps.gh ?? new GhCliClient(spawnRunner, repo);
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const git = gitIn(deps.cwd);
  const rev = async (ref: string): Promise<string> => {
    const s = (await git(['rev-parse', '--verify', '-q', `${ref}^{commit}`])).trim();
    if (!/^[0-9a-f]{40,64}$/.test(s)) throw new Error(`${ref} is not a commit`);
    return s;
  };
  try {
    const tip = await rev(`refs/remotes/origin/${branch}`);
    const defaultTip = await rev(`refs/remotes/origin/${def}`);
    // The change's own commits, newest first (a commit merged in from the default branch is not one of them).
    const own = (await git(['rev-list', '--topo-order', `--max-count=${MAX_COMMITS}`, tip, '--not', defaultTip])).split('\n').filter((l) => l !== '');
    if (own[0] !== tip) throw new Error('the branch has no commits of its own');
    const tipSig = await codeSig(git, tip, changeId);
    const commits: { sha: string; codeSig: string }[] = [{ sha: tip, codeSig: tipSig }];
    for (const sha of own.slice(1)) {
      const s = await codeSig(git, sha, changeId);
      if (s !== tipSig) break;
      commits.push({ sha, codeSig: s });
    }
    const checks = await readClientCi({ checks: cfg.clientCi.checks, commits, defaultTip, repo, gh, host: serverHost() });
    writeFileSync(out, JSON.stringify({ tip, codeSig: tipSig, defaultTip, checks }, null, 2) + '\n');
    return 0;
  } catch (e) {
    rmSync(out, { force: true });
    process.stderr.write(`client-ci read failed: ${(e as Error).message.split('\n')[0]!.slice(0, 300)}\n`);
    throw new Blocked('client-ci read failed', [`client-ci read failed: nothing was written and no check counts as passed`]);
  }
}
