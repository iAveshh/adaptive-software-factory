export type CommandRunner = (cmd: string, args: string[]) => Promise<{ stdout: string; exitCode: number }>;

/** The GitHub token: GH_TOKEN, then GITHUB_TOKEN, then `gh auth token`. */
export async function resolveToken(env: NodeJS.ProcessEnv, run: CommandRunner): Promise<string> {
  for (const name of ['GH_TOKEN', 'GITHUB_TOKEN']) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  try {
    const r = await run('gh', ['auth', 'token']);
    const token = r.stdout.trim();
    if (r.exitCode === 0 && token) return token;
  } catch {
    // gh missing or failing: fall through to the no-login error
  }
  throw new Error('no GitHub login: set GH_TOKEN or run gh auth login');
}

/** The repository as owner/name: `--repo owner/name` wins, else the origin URL. */
export function resolveRepo(argv: string[], originUrl: string | null): string {
  const i = argv.indexOf('--repo');
  if (i >= 0) {
    const v = argv[i + 1] ?? '';
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(v)) throw new Error('--repo must be owner/name');
    return v;
  }
  const m = originUrl?.trim().match(/^(?:https:\/\/github\.com\/|git@github\.com:)([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/);
  if (m) return `${m[1]}/${m[2]}`;
  throw new Error('cannot determine the repository: pass --repo owner/name or run inside a clone of a GitHub repository');
}
