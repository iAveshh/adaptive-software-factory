// `factory update --open-changes`, against a stand-in for gh and git that runs in this process.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FullRunner } from '../src/cli/runner.js';
import { memberMain } from '../src/member/main.js';

const WF = '.github/workflows/factory.yml';
const sha = (c: string): string => c.repeat(40);
const USAGE = 'usage: factory update [--version <v>] [--yes] [--replace <file>] [--owner <@owner>] [--allow-older] [--dry-run] [--repo <owner>/<name>] | --open-changes [--yes] [--repo <owner>/<name>]\n';

afterEach(() => vi.restoreAllMocks());

interface Pull { number: number; ref: string; sha: string; repo?: string; base?: string }
interface Hub {
  pages?: Pull[][];
  /** The tree ids of .github/workflows and .factory at a head; the default branch has w1 and f1. */
  trees?: Record<string, { workflows?: string; factory?: string }>;
  /** GitHub's answer to update-branch, by pull request: a message with status 422. */
  refuses?: Record<number, string>;
  runs?: Record<string, unknown[]>;
  scopes?: string;
  /** The merge base of a head with main; none: the head itself, so its files are the ones it started from. */
  mergeBase?: Record<string, string>;
  /** Branches whose evidence says they were deployed. */
  deployed?: string[];
  /** Branches whose deploy.json is not JSON. */
  broken?: string[];
  /** The factory version of the project. */
  project?: string;
  /** Requests that GitHub refuses for its rate limit. */
  limited?: RegExp;
  /** Answers of update-branch as they are, by pull request. */
  bodies?: Record<number, unknown>;
  /** The member is in a checkout of o/r and gives no --repo. */
  checkout?: boolean;
}
interface Ran { code: number; out: string; err: string; asked: string[]; puts: string[]; calls: string[]; most: number; saidFirst: string }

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
  let now = 0;
  let most = 0;
  let saidFirst: string | undefined;
  const run: FullRunner = async (cmd, a) => {
    now += 1;
    most = Math.max(most, now);
    await new Promise((r) => setImmediate(r));
    now -= 1;
    const line = `${cmd} ${a.join(' ')}`;
    calls.push(line);
    if (cmd === 'git' && hub.checkout === true) return { stdout: a.includes('get-url') ? 'https://github.com/o/r.git\n' : '/nowhere\n', stderr: '', exitCode: 0 };
    if (cmd === 'git') return { stdout: '', stderr: '', exitCode: 1 };
    if (hub.limited?.test(line) === true) return no(403, 'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.');
    if (/compare\/|contents.*\?ref=/.test(line)) saidFirst ??= out;
    if (a[1] === '-i') return { stdout: `HTTP/2.0 200 OK\r\nX-Oauth-Scopes: ${hub.scopes ?? 'repo, workflow'}\r\n\r\n{}`, stderr: '', exitCode: 0 };
    if (a[1] === '-X') {
      puts.push(a.slice(1).join(' '));
      const number = Number(/pulls\/(\d+)\//.exec(a[3]!)![1]);
      const body = hub.bodies?.[number];
      if (body !== undefined) return { stdout: JSON.stringify(body), stderr: '', exitCode: 1 };
      const message = hub.refuses?.[number];
      return message === undefined ? ok({ message: 'Updating pull request branch.' }) : no(message.includes('workflow') ? 403 : 422, message);
    }
    const path = a[1]!.replace(/^repos\/o\/r\/?/, '');
    if (path === '') return ok({ default_branch: 'main' });
    if (path === 'branches/main') return ok({ commit: { sha: sha('0') } });
    if (path.startsWith('pulls?state=open')) {
      return ok((hub.pages ?? [[]]).map((page) => page.map((p) => ({ number: p.number, head: { ref: p.ref, sha: p.sha, repo: { full_name: p.repo } }, base: { ref: p.base ?? 'main' } }))));
    }
    const compare = /^compare\/main\.\.\.(\w+)\?per_page=1$/.exec(path);
    if (compare !== null) return ok({ merge_base_commit: { sha: hub.mergeBase?.[compare[1]!] ?? compare[1] }, behind_by: 1 });
    const file = (body: unknown): { stdout: string; stderr: string; exitCode: number } => ok({ encoding: 'base64', content: Buffer.from(JSON.stringify(body)).toString('base64') });
    if (path.startsWith('contents/.factory/MANIFEST.json')) return file({ factoryVersion: hub.project ?? '1.2.0', cliSha256: 'x', files: {} });
    const record = /^contents\/factory-evidence\/([^/]+)\/deploy\.json\?ref=/.exec(path);
    if (record !== null && hub.broken?.includes(`factory/${record[1]!}`) === true) return ok({ encoding: 'base64', content: Buffer.from('{').toString('base64') });
    if (record !== null) return hub.deployed?.includes(`factory/${record[1]!}`) === true ? file({ success: true, commit: sha('e') }) : no(404, 'Not Found');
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
  const code = await memberMain(['update', '--open-changes', ...(hub.checkout === true ? [] : ['--repo', 'o/r']), ...args], { cwd: '/nowhere', settingsRun: run, ask });
  stdout.mockRestore();
  stderr.mockRestore();
  return { code, out, err, asked, puts, calls, most, saidFirst: saidFirst ?? '' };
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
      'o/r: looking at 4 open factory changes',
      'o/r: 3 open changes are behind the workflow or factory files of main:',
      '  #31  factory/issue-31',
      '  #35  factory/issue-35',
      '  #36  factory/jira[31m-1',
      '',
      'Updating merges main into each of these branches, with your GitHub login. Each update starts a factory run.',
      'A change that was already verified runs its tests and verification again, and the AI review when it is on (more agent runs). A change that is run locally needs its member\'s own `factory run` for that.',
      'Its review and deploy approvals must be given again; spec and plan approvals stay.',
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
      expect(r).toMatchObject({ code: 0, err: '', asked: [], puts: [] });
      expect(r.out).toBe(pages[0]!.length === 0 ? 'no open change needs updating\n' : 'o/r: looking at 1 open factory change\nno open change needs updating\n');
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
    expect(r.out).toContain('#31 (factory/issue-31): nothing to merge, it has every commit of main\n');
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
    expect(r.err).toBe('pull request #40 (factory-update/1.3.0) of o/r is still open: merge it first, or close it with `gh pr close 40 --repo o/r`\nThen run `factory update --open-changes --repo o/r` again.\n');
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

  it('a change that edited the factory files itself is listed apart, and not sent to update-branch', async () => {
    const hub: Hub = { pages: [[pull(31, 'b'), pull(32, 'c')]], mergeBase: { [sha('b')]: sha('9'), [sha('c')]: sha('9') } };
    for (let i = 0; i < 2; i++) {
      const r = await update(hub, ['--yes']);
      expect(r).toMatchObject({ code: 0, err: '', puts: [], asked: [] });
      expect(r.out).toBe([
        'o/r: looking at 2 open factory changes',
        'Changed the workflow or factory files on its own branch, which stops the factory and no update repairs: on each of these branches, revert its own changes to .github/workflows and .factory, then comment /factory: #31 (factory/issue-31), #32 (factory/issue-32)',
        'no open change needs updating',
        '',
      ].join('\n'));
    }
  });

  it('a change that is behind and edited the files too is updated, and listed apart', async () => {
    const r = await update({ pages: [[pull(31, 'b')]], mergeBase: { [sha('b')]: sha('c') } }, ['--yes']);
    expect(r.puts).toEqual([put(31, 'b')]);
    expect(r.out).toContain('then comment /factory: #31 (factory/issue-31)\n');
  });

  it('a change whose pull request goes into another branch is named, and left alone', async () => {
    const r = await update({ pages: [[{ ...pull(31, 'b'), base: 'release' }, pull(32, 'b')]] }, ['--yes']);
    expect(r.code, r.err).toBe(0);
    expect(r.puts).toEqual([put(32, 'b')]);
    expect(r.out).toContain('Left out, because their pull request does not go into main: #31 (factory/issue-31, into release)\n');
    expect(r.calls.join('\n')).not.toContain(sha('a'));
  });

  it('a change that is deployed is left out: it is merged, not updated', async () => {
    const r = await update({ pages: [[pull(31, 'b'), pull(32, 'b')]], deployed: ['factory/issue-31'] }, ['--yes']);
    expect(r.code, r.err).toBe(0);
    expect(r.puts).toEqual([put(32, 'b')]);
    expect(r.out).toContain('Already deployed, so left out: merge these, do not update them (a change deploys once, so code merged into them would not be deployed): #31 (factory/issue-31)\n');
  });

  it('a deploy.json that is not JSON is no deploy, and does not hide the list', async () => {
    const r = await update({ pages: [[pull(31, 'b')]], broken: ['factory/issue-31'] }, ['--yes']);
    expect(r.code, r.err).toBe(0);
    expect(r.puts).toEqual([put(31, 'b')]);
  });

  it('reads several changes at once, at most 8, and says a line before it starts', async () => {
    const r = await update({ pages: [Array.from({ length: 30 }, (_, i) => pull(i + 1, 'b'))] }, ['--yes']);
    expect(r.code, r.err).toBe(0);
    expect(r.most).toBeGreaterThan(1);
    expect(r.most).toBeLessThanOrEqual(8);
    expect(r.saidFirst).toBe('o/r: looking at 30 open factory changes\n');
  });

  const LIMIT = "GitHub's rate limit is reached";

  it('a rate limit while it reads stops with one line', async () => {
    const r = await update({ pages: [Array.from({ length: 30 }, (_, i) => pull(i + 1, 'b'))], limited: /compare/ }, ['--yes']);
    expect(r.code).toBe(1);
    expect(r.err).toBe(`${LIMIT}, so nothing was changed: wait a while, then run \`factory update --open-changes --repo o/r\` again\n`);
    expect(r.puts).toEqual([]);
    expect(r.calls.filter((c) => c.includes('compare')).length).toBeLessThanOrEqual(8);
  });

  it('a rate limit while it updates stops with one line', async () => {
    const r = await update({ pages: [[pull(31, 'b'), pull(32, 'b'), pull(33, 'b')]], refuses: { 32: 'You have exceeded a secondary rate limit.' } }, ['--yes']);
    expect(r.code).toBe(1);
    expect(r.puts).toHaveLength(2);
    expect(r.err).toBe(`${LIMIT}, so 2 of 3 changes were not updated: wait a while, then run \`factory update --open-changes --repo o/r\` again\n`);
  });

  it('reads the reason of a refusal from errors[] too', async () => {
    const r = await update({
      pages: [[pull(31, 'b'), pull(32, 'b')]],
      bodies: { 31: { message: 'Validation Failed', errors: [{ message: 'merge conflict between base and head' }] }, 32: { message: 'Validation Failed', errors: ['Something else'] } },
    }, ['--yes']);
    expect(r.out).toContain('#31 (factory/issue-31): not updated, it conflicts with main');
    expect(r.out).toContain('#32 (factory/issue-32): not updated, GitHub says: Validation Failed: Something else\n');
  });

  it('keeps no --repo when none was given', async () => {
    const r = await update({ checkout: true, pages: [[pull(40, 'a', 'factory-update/1.3.0')]] }, ['--yes']);
    expect(r.err).toContain('Then run `factory update --open-changes` again.\n');
  });

  it('names every open update, and says to close one that is not newer than the project', async () => {
    const r = await update({ project: '1.2.0', pages: [[pull(39, 'a', 'factory-update/1.0.0'), pull(38, 'a', 'factory-update/1.2.0'), pull(40, 'a', 'factory-update/1.3.0'), pull(31, 'b')]] }, ['--yes']);
    expect(r.code).toBe(1);
    expect(r.puts).toEqual([]);
    expect(r.err).toBe([
      "pull request #39 (factory-update/1.0.0) of o/r is still open, and is not newer than the project's factory 1.2.0: close it with `gh pr close 39 --repo o/r`",
      "pull request #38 (factory-update/1.2.0) of o/r is still open, and is not newer than the project's factory 1.2.0: close it with `gh pr close 38 --repo o/r`",
      'pull request #40 (factory-update/1.3.0) of o/r is still open: merge it first, or close it with `gh pr close 40 --repo o/r`',
      'Then run `factory update --open-changes --repo o/r` again.',
      '',
    ].join('\n'));
  });

  it.each([[['--version', '1.3.0']], [['--dry-run']], [['--replace', WF]], [['now']]])('takes no %j', async (args) => {
    const r = await update({ pages: mixed }, args);
    expect(r).toMatchObject({ code: 2, err: USAGE, calls: [] });
  });
});
