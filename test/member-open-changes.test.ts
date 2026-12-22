// `factory update --open-changes`, against a stand-in for gh and git that runs in this process.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FullRunner } from '../src/cli/runner.js';
import { memberMain } from '../src/member/main.js';

const WF = '.github/workflows/factory.yml';
const sha = (c: string): string => c.repeat(40);
const USAGE = 'usage: factory update [--version <v>] [--yes] [--replace <file>] [--owner <@owner>] [--allow-older] [--dry-run] [--repo <owner>/<name>] | --open-changes [--yes] [--repo <owner>/<name>]\n';

afterEach(() => vi.restoreAllMocks());

interface Pull { number: number; ref: string; sha: string; repo?: string }
interface Hub {
  pages?: Pull[][];
  /** The tree ids of .github/workflows and .factory at a head; the default branch has w1 and f1. */
  trees?: Record<string, { workflows?: string; factory?: string }>;
  /** GitHub's answer to update-branch, by pull request: a message with status 422. */
  refuses?: Record<number, string>;
  runs?: Record<string, unknown[]>;
  scopes?: string;
}
interface Ran { code: number; out: string; err: string; asked: string[]; puts: string[]; calls: string[] }

const pull = (number: number, at = 'a', ref = `factory/issue-${number}`, repo = 'o/r'): Pull => ({ number, ref, sha: sha(at), repo });
/** Heads at `b` have old workflow files, at `c` old factory files; every other head is up to date. */
const TREES = { [sha('b')]: { workflows: 'w0' }, [sha('c')]: { factory: 'f0' } };

async function update(hub: Hub, args: string[] = [], answer?: boolean): Promise<Ran> {
  const calls: string[] = [];
  const puts: string[] = [];
  const asked: string[] = [];
  const trees = { ...TREES, ...hub.trees };
  const ok = (body: unknown): { stdout: string; stderr: string; exitCode: number } => ({ stdout: JSON.stringify(body), stderr: '', exitCode: 0 });
  const no = (status: number, message: string): { stdout: string; stderr: string; exitCode: number } => ({ stdout: JSON.stringify({ message, status: String(status) }), stderr: '', exitCode: 1 });
  const run: FullRunner = async (cmd, a) => {
    const line = `${cmd} ${a.join(' ')}`;
    calls.push(line);
    if (cmd === 'git') return { stdout: '', stderr: '', exitCode: 1 };
    if (a[1] === '-i') return { stdout: `HTTP/2.0 200 OK\r\nX-Oauth-Scopes: ${hub.scopes ?? 'repo, workflow'}\r\n\r\n{}`, stderr: '', exitCode: 0 };
    if (a[1] === '-X') {
      puts.push(a.slice(1).join(' '));
      const message = hub.refuses?.[Number(/pulls\/(\d+)\//.exec(a[3]!)![1])];
      return message === undefined ? ok({ message: 'Updating pull request branch.' }) : no(message.includes('workflow') ? 403 : 422, message);
    }
    const path = a[1]!.replace(/^repos\/o\/r\/?/, '');
    if (path === '') return ok({ default_branch: 'main' });
    if (path === 'branches/main') return ok({ commit: { sha: sha('0') } });
    if (path.startsWith('pulls?state=open')) {
      return ok((hub.pages ?? [[]]).map((page) => page.map((p) => ({ number: p.number, head: { ref: p.ref, sha: p.sha, repo: { full_name: p.repo } } }))));
    }
    const contents = /^contents(\/\.github)?(?:\?ref=(.*))?$/.exec(path);
    if (contents !== null) {
      const at = trees[contents[2] ?? ''];
      if (at === null) return { stdout: 'not json', stderr: '', exitCode: 0 };
      return ok(contents[1] === undefined ? [{ name: '.factory', sha: at?.factory ?? 'f1' }, { name: 'src', sha: 's' }] : [{ name: 'workflows', sha: at?.workflows ?? 'w1' }]);
    }
    const runs = /^actions\/runs\?status=(\w+)/.exec(path);
    if (runs !== null) return ok({ workflow_runs: hub.runs?.[runs[1]!] ?? [] });
    return no(404, 'Not Found');
  };
  let out = '';
  let err = '';
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((x) => ((out += String(x)), true));
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((x) => ((err += String(x)), true));
  const ask = async (q: string): Promise<boolean | undefined> => (asked.push(q), answer);
  const code = await memberMain(['update', '--open-changes', '--repo', 'o/r', ...args], { cwd: '/nowhere', settingsRun: run, ask });
  stdout.mockRestore();
  stderr.mockRestore();
  return { code, out, err, asked, puts, calls };
}

const put = (number: number, at: string): string => `-X PUT repos/o/r/pulls/${number}/update-branch -f expected_head_sha=${sha(at)}`;

describe('factory update --open-changes', () => {
  const mixed: Pull[][] = [
    [pull(31, 'b'), pull(32), pull(33, 'b', 'factory/x', 'me/r'), pull(34, 'b', 'feature/y')],
    [pull(35, 'c'), pull(36, 'b', 'factory/jira\u001b[31m-1')],
  ];

  it('lists the changes behind, of all pages and of this repository only, says what it costs, asks once and updates each', async () => {
    const r = await update({ pages: mixed }, [], true);
    expect(r.code, r.err).toBe(0);
    expect(r.asked).toEqual(['Update these 3 branches? [y/N] ']);
    expect(r.out).toBe([
      'o/r: 3 open changes are behind the workflow or factory files of main:',
      '  #31  factory/issue-31',
      '  #35  factory/issue-35',
      '  #36  factory/jira[31m-1',
      '',
      'Updating merges main into each of these branches, with your GitHub login. Each update starts a factory run.',
      'A change that was already verified is tested and verified again, and approvals given after the build (the review and the deploy approval) must be given again. Spec and plan approvals stay.',
      '',
      '#31 (factory/issue-31): GitHub is merging main into it',
      '#35 (factory/issue-35): GitHub is merging main into it',
      '#36 (factory/jira[31m-1): GitHub is merging main into it',
      '',
    ].join('\n'));
    expect(r.err).toBe('');
    expect(r.puts).toEqual([put(31, 'b'), put(35, 'c'), put(36, 'b')]);
  });

  it('--yes answers the question', async () => {
    const r = await update({ pages: mixed }, ['--yes']);
    expect(r).toMatchObject({ code: 0, asked: [] });
    expect(r.puts).toHaveLength(3);
  });

  it('one change is said as one', async () => {
    const r = await update({ pages: [[pull(31, 'b')]] }, [], true);
    expect(r.out).toContain('o/r: 1 open change is behind the workflow or factory files of main:\n');
    expect(r.asked).toEqual(['Update this branch? [y/N] ']);
  });

  it('no: nothing is changed', async () => {
    const r = await update({ pages: mixed }, [], false);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/\nNothing was changed\.\n$/);
    expect(r.puts).toEqual([]);
  });

  it('without a terminal and without --yes: exit 2, and names --yes', async () => {
    const r = await update({ pages: mixed });
    expect(r.code).toBe(2);
    expect(r.err).toBe('there is no terminal to ask on: add --yes to update these branches\n');
    expect(r.puts).toEqual([]);
  });

  it('takes more than the 50 changes that check looks at', async () => {
    const r = await update({ pages: [Array.from({ length: 60 }, (_, i) => pull(i + 1, 'b'))] }, ['--yes']);
    expect(r.code, r.err).toBe(0);
    expect(r.puts).toHaveLength(60);
  });

  it('none behind: says so, and asks nothing', async () => {
    for (const pages of [[[]], [[pull(32), pull(33, 'b', 'factory/x', 'me/r')]]]) {
      const r = await update({ pages });
      expect(r).toMatchObject({ code: 0, out: 'no open change needs updating\n', err: '', asked: [], puts: [] });
    }
  });

  it('names a conflict and a moved branch, goes on with the others, and exits 1', async () => {
    const r = await update({
      pages: [[pull(31, 'b'), pull(32, 'b'), pull(33, 'b'), pull(34, 'b')]],
      refuses: { 31: 'merge conflict between base and head', 32: 'expected head sha didn’t match current head ref.', 33: 'Something \u001b[2Jelse' },
    }, ['--yes']);
    expect(r.code).toBe(1);
    expect(r.puts).toHaveLength(4);
    expect(r.out).toContain([
      '#31 (factory/issue-31): not updated, it conflicts with main: merge main into factory/issue-31 by hand, resolve the conflicts and push',
      '#32 (factory/issue-32): not updated, the branch moved after it was listed: run this command again',
      '#33 (factory/issue-33): not updated, GitHub says: Something [2Jelse',
      '#34 (factory/issue-34): GitHub is merging main into it',
      '',
    ].join('\n'));
    expect(r.err).toBe('3 of 4 changes were not updated\n');
  });

  it('a branch that already has every commit of main is no failure', async () => {
    const r = await update({ pages: [[pull(31, 'b')]], refuses: { 31: 'There are no new commits on the base branch.' } }, ['--yes']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('#31 (factory/issue-31): nothing to merge, it has every commit of main: the branch itself changed the workflow or factory files\n');
  });

  it('a refusal for the workflow permission stops at once, with what to run', async () => {
    const r = await update({ pages: [[pull(31, 'b'), pull(32, 'b')]], refuses: { 31: 'refusing to allow an OAuth App to create or update workflow `.github/workflows/factory.yml` without `workflow` scope' } }, ['--yes']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('gh auth refresh -s workflow');
    expect(r.puts).toHaveLength(1);
  });

  it('while the update itself is open it refuses; a fork cannot stop it', async () => {
    const r = await update({ pages: [[pull(31, 'b')], [pull(40, 'a', 'factory-update/1.3.0')]] }, ['--yes']);
    expect(r.code).toBe(1);
    expect(r.err).toBe('pull request #40 (factory-update/1.3.0) of o/r is still open: merge it first (or close it), then run `factory update --open-changes` again\n');
    expect(r.puts).toEqual([]);
    const fork = await update({ pages: [[pull(31, 'b'), pull(41, 'a', 'factory-update/1.3.0', 'me/r')]] }, ['--yes']);
    expect(fork.puts).toEqual([put(31, 'b')]);
  });

  it('asks for the workflow permission first', async () => {
    const r = await update({ pages: mixed, scopes: 'repo' }, ['--yes']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('gh auth refresh -s workflow');
    expect(r.calls.filter((c) => c.includes('pulls'))).toEqual([]);
  });

  it('names factory runs that are not over in one warning, before it asks', async () => {
    const run = { path: WF };
    const r = await update({ pages: [[pull(31, 'b')]], runs: { in_progress: [run, { path: '.github/workflows/ci.yml' }], queued: [run], waiting: [run] } }, ['--yes']);
    expect(r.code).toBe(0);
    expect(r.err).toBe('warning: 2 factory runs are going and 1 waits for an approval: which change a run belongs to cannot be told for sure, a new run waits for the one before it of the same change, and an update can disturb a run of its change that is going\n');
  });

  it('a list that cannot be read is said, and nothing is changed', async () => {
    const r = await update({ pages: [[pull(31, 'd')]], trees: { [sha('d')]: null as never } }, ['--yes']);
    expect(r.code).toBe(1);
    expect(r.err).toBe('could not read the open factory changes of o/r: run this again\n');
    expect(r.puts).toEqual([]);
  });

  it.each([[['--version', '1.3.0']], [['--dry-run']], [['--replace', WF]], [['now']]])('takes no %j', async (args) => {
    const r = await update({ pages: mixed }, args);
    expect(r).toMatchObject({ code: 2, err: USAGE, calls: [] });
  });
});
