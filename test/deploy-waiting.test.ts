import { afterEach, describe, expect, it, vi } from 'vitest';
import { deployWaitingCmd } from '../src/cli/deploy-waiting.js';
import { main } from '../src/cli/main.js';
import { openDeploy } from '../src/deploy/waiting.js';
import type { CommandRunner } from '../src/github/client.js';

const CODE = 'a'.repeat(64);
type Job = { name: string; status: string; conclusion: string | null };
type Head = { head_branch?: string; head_repository?: { full_name: string } | null };
const check = (change = 'issue-1', code = CODE): Job => ({ name: `deploy-check (${change} ${code})`, status: 'completed', conclusion: 'success' });
const deploy = (status = 'waiting', conclusion: string | null = null): Job => ({ name: 'deploy', status, conclusion });

/** A `gh api` stand-in: the runs by their status, and each run's jobs. Records the paths asked for. */
function fake(runs: Record<string, { id: number; status: string; jobs: Job[]; head?: Head }>, fail?: RegExp): { run: CommandRunner; paths: string[] } {
  const paths: string[] = [];
  const run: CommandRunner = async (cmd, args) => {
    expect(cmd).toBe('gh');
    const path = args[1]!;
    paths.push(path);
    if (fail?.test(path)) return { stdout: '', exitCode: 1 };
    const list = /\/actions\/workflows\/zforge\.yml\/runs\?status=(\w+)&per_page=100$/.exec(path);
    if (list !== null) {
      const workflow_runs = Object.values(runs).filter((r) => r.status === list[1]).map((r) => ({ id: r.id, html_url: `https://github.com/o/r/actions/runs/${r.id}`, head_branch: 'main', head_repository: { full_name: 'o/r' }, ...r.head }));
      return { stdout: JSON.stringify({ workflow_runs }), exitCode: 0 };
    }
    const id = /\/actions\/runs\/(\d+)\/jobs\?per_page=100$/.exec(path)![1]!;
    return { stdout: JSON.stringify({ jobs: Object.values(runs).find((r) => String(r.id) === id)!.jobs }), exitCode: 0 };
  };
  return { run, paths };
}
const ask = { repo: 'o/r', ownRun: '9', change: 'issue-1', code: CODE, defaultBranch: 'main' };
const one = (jobs: Job[], status = 'waiting', id = 5, head?: Head) => fake({ a: { id, status, jobs, ...(head ? { head } : {}) } });

describe('openDeploy (T9)', () => {
  it('finds a waiting deploy of the same change and code', async () => {
    for (const status of ['waiting', 'pending', 'queued', 'in_progress']) {
      const g = one([check(), deploy()], status);
      expect(await openDeploy(g.run, ask), status).toEqual({ url: 'https://github.com/o/r/actions/runs/5' });
    }
  });

  it('ignores another change', async () => {
    expect(await openDeploy(one([check('issue-2'), deploy()]).run, ask)).toBeNull();
  });

  it('ignores other code', async () => {
    expect(await openDeploy(one([check('issue-1', 'b'.repeat(64)), deploy()]).run, ask)).toBeNull();
  });

  it('ignores its own run', async () => {
    const g = one([check(), deploy()], 'in_progress', 9);
    expect(await openDeploy(g.run, ask)).toBeNull();
    expect(g.paths.some((p) => p.includes('/jobs'))).toBe(false);
  });

  it('ignores a finished or skipped deploy', async () => {
    for (const c of ['success', 'failure', 'cancelled', 'skipped']) {
      expect(await openDeploy(one([check(), deploy('completed', c)], 'in_progress').run, ask), c).toBeNull();
    }
    expect(await openDeploy(one([check()]).run, ask), 'no deploy job').toBeNull();
    // A deploy-check that did not succeed says nothing about the deploy of that run.
    expect(await openDeploy(one([{ ...check(), conclusion: 'failure' }, deploy()]).run, ask), 'failed check').toBeNull();
  });

  // A pull request can carry its own copy of zforge.yml with any job names.
  it('does not count a run of a foreign repository or of another branch', async () => {
    const at = async (head: Head) => openDeploy(one([check(), deploy()], 'waiting', 5, head).run, ask);
    expect(await at({ head_repository: { full_name: 'evil/r' } }), 'fork').toBeNull();
    expect(await at({ head_repository: null }), 'deleted fork').toBeNull();
    expect(await at({ head_branch: 'feature/x' }), 'other branch').toBeNull();
    expect(await at({ head_branch: 'zforge/issue-12' }), 'another change').toBeNull();
    expect(await at({ head_branch: 'zforge/issue-1' }), 'the change').not.toBeNull();
    expect(await at({ head_repository: { full_name: 'O/R' } }), 'case').not.toBeNull();
  });

  it('matches a job name GitHub cut to 100 characters', async () => {
    const change = 'c'.repeat(30);
    const full = `deploy-check (${change} ${CODE})`;
    const cut = { name: `${full.slice(0, 97)}...`, status: 'completed', conclusion: 'success' };
    expect(cut.name).toHaveLength(100);
    expect(await openDeploy(one([cut, deploy()]).run, { ...ask, change })).not.toBeNull();
    expect(await openDeploy(one([cut, deploy()]).run, { ...ask, change, code: 'b'.repeat(64) })).toBeNull();
  });

  it('an id that is only the start of another id does not match', async () => {
    expect(await openDeploy(one([check('issue-12'), deploy()]).run, ask)).toBeNull();
    expect(await openDeploy(one([check('issue-1'), deploy()]).run, { ...ask, change: 'issue-12' })).toBeNull();
  });
});

describe('zforge deploy-waiting', () => {
  afterEach(() => vi.restoreAllMocks());
  const argv = ['--repo', 'o/r', '--run', '9', '--change', 'issue-1', '--code', CODE, '--default-branch', 'main'];
  const output = async (g: { run: CommandRunner }): Promise<{ out: string; err: string }> => {
    const out: string[] = [];
    const err: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => { out.push(String(s)); return true; });
    vi.spyOn(process.stderr, 'write').mockImplementation((s) => { err.push(String(s)); return true; });
    expect(await deployWaitingCmd(argv, g.run)).toBe(0);
    return { out: out.join(''), err: err.join('') };
  };

  it('prints ask=no and a notice with the link', async () => {
    const { out } = await output(one([check(), deploy()]));
    expect(out).toBe('::notice::no second deploy request: this code already has one open: https://github.com/o/r/actions/runs/5\nask=no\n');
  });

  it('prints ask=yes when there is none', async () => {
    expect((await output(fake({}))).out).toBe('ask=yes\n');
  });

  it('an API error gives ask=yes and a warning', async () => {
    for (const fail of [/status=waiting/, /\/jobs/]) {
      const { out } = await output(fake({ a: { id: 5, status: 'waiting', jobs: [check(), deploy()] } }, fail));
      expect(out.endsWith('ask=yes\n')).toBe(true);
      expect(out).toContain('::warning::');
      vi.restoreAllMocks();
    }
  });

  it('refuses bad arguments', async () => {
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    for (const bad of [['--repo', 'o'], ['--run', 'x'], ['--code', 'abc'], ['--change', '../x']]) {
      expect(await main(['deploy-waiting', ...argv, ...bad]), bad.join(' ')).toBe(2);
    }
  });
});
