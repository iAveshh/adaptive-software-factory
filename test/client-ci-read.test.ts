import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  cleanCiText, jobResult, safeUrl, missingOnDefaultWarnings, readClientCi, type CheckOutput, type ClientCiApi, type JobInfo, type RunInfo,
} from '../src/client-ci/read.js';
import { clientCiRead as readCmd } from '../src/cli/client-ci.js';
import { Blocked, UsageError } from '../src/cli/context.js';
import { main } from '../src/cli/main.js';
import { GhCliClient, type CommandRunner } from '../src/github/client.js';

const REPO = 'acme/app';
const sha = (c: string): string => c.repeat(40);
const A = sha('a');
const B = sha('b');
const D = sha('d');

interface Fake extends ClientCiApi {
  calls: string[];
}
/** runs by commit; jobs by run id; output by job id. */
function fake(o: { runs?: Record<string, RunInfo[]>; jobs?: Record<number, JobInfo[]>; out?: Record<number, CheckOutput>; failOn?: string }): Fake {
  const calls: string[] = [];
  const f = (what: string): void => {
    calls.push(what);
    if (o.failOn !== undefined && what.startsWith(o.failOn)) throw new Error(`API error on ${what}`);
  };
  return {
    calls,
    async workflowRuns(s) {
      f(`runs ${s}`);
      return o.runs?.[s] ?? [];
    },
    async runJobs(id) {
      f(`jobs ${id}`);
      return o.jobs?.[id] ?? [];
    },
    async checkOutput(id) {
      f(`annotations ${id}`);
      return o.out?.[id] ?? { title: '', summary: '', annotations: [] };
    },
  };
}
const run = (id: number, p: Partial<RunInfo> = {}): RunInfo => ({ id, workflowPath: '.github/workflows/pr.yml', event: 'pull_request', status: 'completed', conclusion: 'success', headRepo: REPO, url: `https://github.com/${REPO}/actions/runs/${id}`, ...p });
const job = (id: number, name: string, conclusion: string | null, p: Partial<JobInfo> = {}): JobInfo => ({ id, name, status: conclusion === null ? 'in_progress' : 'completed', conclusion, url: `https://github.com/${REPO}/actions/runs/1/job/${id}`, startedAt: '2026-12-20T10:00:00Z', ...p });
const check = { workflow: 'pr.yml', job: 'test' };
const read = (api: ClientCiApi, commits: { sha: string; codeSig: string }[], checks = [check], defaultTip = D) => readClientCi({ checks, commits, defaultTip, repo: REPO, gh: api });

describe('jobResult', () => {
  it('success, neutral and skipped are passed (from GitHub docs; not yet seen: row C10)', () => {
    for (const c of ['success', 'neutral', 'skipped']) expect(jobResult('completed', c), c).toBe('passed');
  });
  it('failure, timed_out, cancelled and action_required are failed', () => {
    for (const c of ['failure', 'timed_out', 'cancelled', 'action_required']) expect(jobResult('completed', c), c).toBe('failed');
  });
  it('a job not finished is pending; an unknown answer is never passed', () => {
    for (const s of ['queued', 'in_progress', 'waiting', 'pending', 'requested']) expect(jobResult(s, null), s).toBe('pending');
    for (const c of [null, 'stale', 'startup_failure', 'banana']) expect(jobResult('completed', c), String(c)).toBe('missing');
    expect(jobResult('weird', 'success')).toBe('missing');
  });
});

describe('readClientCi', () => {
  it('reads a passed and a failed check with link, commit, time, title, summary and annotations', async () => {
    const api = fake({
      runs: { [A]: [run(1)] },
      jobs: { 1: [job(11, 'test', 'failure'), job(12, 'lint', 'success')] },
      out: { 11: { title: '3 tests failed', summary: 'see below', annotations: [{ path: 'src/a.ts', line: 7, message: 'expected 1, got 2' }] } },
    });
    const [t, l] = await read(api, [{ sha: A, codeSig: 'S' }], [check, { workflow: 'pr.yml', job: 'lint' }]);
    expect(t).toMatchObject({ workflow: 'pr.yml', job: 'test', result: 'failed', commit: A, url: `https://github.com/${REPO}/actions/runs/1/job/11`, startedAt: '2026-12-20T10:00:00Z', title: '3 tests failed', summary: 'see below', annotations: [{ path: 'src/a.ts', line: 7, message: 'expected 1, got 2' }], defaultCommit: D, onDefault: 'missing' });
    expect(l).toMatchObject({ job: 'lint', result: 'passed', title: '', annotations: [] });
    expect(api.calls.filter((c) => c.startsWith('annotations'))).toEqual(['annotations 11']);
  });

  it('only a job of the named workflow file counts: same job name in another workflow, or the factory\'s own, does not', async () => {
    const api = fake({
      runs: { [A]: [run(1, { workflowPath: '.github/workflows/other.yml' }), run(2, { workflowPath: '.github/workflows/factory.yml' })] },
      jobs: { 1: [job(11, 'test', 'success')], 2: [job(12, 'test', 'success')] },
    });
    expect((await read(api, [{ sha: A, codeSig: 'S' }]))[0]!.result).toBe('missing');
  });

  it('a path with an @ref suffix still names its file; a longer name does not match', async () => {
    const api = fake({ runs: { [A]: [run(1, { workflowPath: '.github/workflows/pr.yml@refs/heads/x' }), run(2, { workflowPath: '.github/workflows/xpr.yml' })] }, jobs: { 1: [job(11, 'test', 'success')], 2: [job(12, 'test', 'failure')] } });
    expect((await read(api, [{ sha: A, codeSig: 'S' }]))[0]!.result).toBe('passed');
  });

  it('only events pull_request and push in this repository count', async () => {
    for (const p of [{ event: 'workflow_dispatch' }, { event: 'schedule' }, { event: 'pull_request_target' }, { headRepo: 'evil/app' }, { headRepo: '' }]) {
      const api = fake({ runs: { [A]: [run(1, p)] }, jobs: { 1: [job(11, 'test', 'success')] } });
      expect((await read(api, [{ sha: A, codeSig: 'S' }]))[0]!.result, JSON.stringify(p)).toBe('missing');
    }
    for (const event of ['pull_request', 'push']) {
      const api = fake({ runs: { [A]: [run(1, { event })] }, jobs: { 1: [job(11, 'test', 'success')] } });
      expect((await read(api, [{ sha: A, codeSig: 'S' }]))[0]!.result, event).toBe('passed');
    }
  });

  it('the repository name is compared without regard to case', async () => {
    const api = fake({ runs: { [A]: [run(1, { headRepo: 'ACME/App' })] }, jobs: { 1: [job(11, 'test', 'success')] } });
    expect((await read(api, [{ sha: A, codeSig: 'S' }]))[0]!.result).toBe('passed');
  });

  it('a run that waits for approval is missing, not passed and not failed', async () => {
    for (const p of [{ status: 'completed', conclusion: 'action_required' }, { status: 'waiting', conclusion: null }]) {
      const api = fake({ runs: { [A]: [run(1, p)] }, jobs: { 1: [job(11, 'test', 'success')] } });
      const r = (await read(api, [{ sha: A, codeSig: 'S' }]))[0]!;
      expect(r.result, JSON.stringify(p)).toBe('missing');
      expect(r.commit).toBeNull();
    }
  });

  it('a job with the right name but no job behind it, or a different name, does not count; names are exact', async () => {
    const api = fake({ runs: { [A]: [run(1)] }, jobs: { 1: [job(11, 'test (node 22)', 'success'), job(12, 'Test', 'success'), job(13, 'test ', 'success')] } });
    expect((await read(api, [{ sha: A, codeSig: 'S' }]))[0]!.result).toBe('missing');
    expect((await read(fake({ runs: { [A]: [run(1)] }, jobs: { 1: [] } }), [{ sha: A, codeSig: 'S' }]))[0]!.result).toBe('missing');
  });

  it('walks back through commits of the same CODE SIG and stops at the first commit with an answer', async () => {
    const api = fake({ runs: { [B]: [], [A]: [run(1)] }, jobs: { 1: [job(11, 'test', 'success')] } });
    const r = (await read(api, [{ sha: B, codeSig: 'S' }, { sha: A, codeSig: 'S' }]))[0]!;
    expect(r.result).toBe('passed');
    expect(r.commit).toBe(A);
    // the newer commit has an answer: the older one is never read
    const api2 = fake({ runs: { [B]: [run(2)], [A]: [run(1)] }, jobs: { 2: [job(22, 'test', null)], 1: [job(11, 'test', 'failure')] } });
    const r2 = (await read(api2, [{ sha: B, codeSig: 'S' }, { sha: A, codeSig: 'S' }]))[0]!;
    expect(r2).toMatchObject({ result: 'pending', commit: B });
    expect(api2.calls).not.toContain(`runs ${A}`);
  });

  it('a commit with another CODE SIG is never read, even if it is in the list', async () => {
    const api = fake({ runs: { [A]: [run(1)] }, jobs: { 1: [job(11, 'test', 'success')] } });
    const r = (await read(api, [{ sha: B, codeSig: 'S' }, { sha: A, codeSig: 'OTHER' }]))[0]!;
    expect(r.result).toBe('missing');
    expect(api.calls).not.toContain(`runs ${A}`);
    const api2 = fake({ runs: { [A]: [run(1)] }, jobs: { 1: [job(11, 'test', 'success')] } });
    await read(api2, [{ sha: B, codeSig: 'S' }, { sha: A, codeSig: 'OTHER' }, { sha: sha('c'), codeSig: 'S' }]);
    expect(api2.calls).not.toContain(`runs ${sha('c')}`);
  });

  it('two runs of one workflow: the worst answer wins (failed over pending over passed)', async () => {
    const mk = (a: string | null, b: string | null) => fake({ runs: { [A]: [run(1, { event: 'push' }), run(2)] }, jobs: { 1: [job(11, 'test', a)], 2: [job(12, 'test', b)] } });
    expect((await read(mk('success', 'failure'), [{ sha: A, codeSig: 'S' }]))[0]).toMatchObject({ result: 'failed' });
    expect((await read(mk('success', null), [{ sha: A, codeSig: 'S' }]))[0]!.result).toBe('pending');
    expect((await read(mk('success', 'skipped'), [{ sha: A, codeSig: 'S' }]))[0]!.result).toBe('passed');
  });

  it('onDefault is the same check on the default tip: failed there is "failed"; missing or pending there is never "failed"', async () => {
    const mk = (conclusion: string | null, runs = [run(9, { event: 'push' })]) => fake({ runs: { [A]: [run(1)], [D]: runs }, jobs: { 1: [job(11, 'test', 'failure')], 9: [job(99, 'test', conclusion)] } });
    expect((await read(mk('failure'), [{ sha: A, codeSig: 'S' }]))[0]).toMatchObject({ result: 'failed', onDefault: 'failed', defaultCommit: D });
    expect((await read(mk('success'), [{ sha: A, codeSig: 'S' }]))[0]!.onDefault).toBe('passed');
    expect((await read(mk(null), [{ sha: A, codeSig: 'S' }]))[0]!.onDefault).toBe('pending');
    expect((await read(mk('failure', []), [{ sha: A, codeSig: 'S' }]))[0]!.onDefault).toBe('missing');
  });

  it('an API error anywhere rejects; no result is returned (Review Focus 3)', async () => {
    const base = { runs: { [A]: [run(1)], [D]: [run(9, { event: 'push' })] }, jobs: { 1: [job(11, 'test', 'failure')], 9: [job(99, 'test', 'success')] } };
    for (const failOn of ['runs ' + A, 'jobs 1', 'annotations 11', 'runs ' + D, 'jobs 9']) {
      await expect(read(fake({ ...base, failOn }), [{ sha: A, codeSig: 'S' }]), failOn).rejects.toThrow(/API error/);
    }
  });

  it('the default tip is read once for all checks', async () => {
    const api = fake({ runs: { [D]: [run(9, { event: 'push' })] }, jobs: { 9: [job(99, 'test', 'success'), job(98, 'lint', 'success')] } });
    await read(api, [{ sha: A, codeSig: 'S' }], [check, { workflow: 'pr.yml', job: 'lint' }]);
    expect(api.calls.filter((c) => c === `runs ${D}`)).toHaveLength(1);
    expect(api.calls.filter((c) => c === 'jobs 9')).toHaveLength(1);
  });

  it('check output from the client is data: control chars, mentions, html, workflow commands and length are dealt with', async () => {
    const evil = '::error::boom\u001b[31m @octocat <img src=x onerror=1> `tick` fixes #5\u0000end';
    const api = fake({
      runs: { [A]: [run(1)] },
      jobs: { 1: [job(11, 'test', 'failure')] },
      out: { 11: { title: `T ${evil}\n${'x'.repeat(5000)}`, summary: `${evil}\n::warning::x\n${'y'.repeat(5000)}`, annotations: Array.from({ length: 80 }, (_, i) => ({ path: `p${i}\n.ts`, line: i + 1, message: `${evil}${'z'.repeat(5000)}` })) } },
    });
    const r = (await read(api, [{ sha: A, codeSig: 'S' }]))[0]!;
    const all = JSON.stringify([r.title, r.summary, r.annotations]);
    expect(all).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f]/);
    expect(all).not.toMatch(/@octocat|<img|\n::|"::/);
    expect(r.title.length).toBeLessThanOrEqual(200);
    expect(r.title).not.toContain('\n');
    expect(r.summary.length).toBeLessThanOrEqual(2000);
    expect(r.annotations).toHaveLength(50);
    for (const a of r.annotations) {
      expect(a.message.length).toBeLessThanOrEqual(2000);
      expect(a.path).not.toContain('\n');
    }
  });

  it('a failed job beats a pending one, which beats a passed one, whatever the order of the jobs', async () => {
    for (const order of [['failure', null, 'success'], ['success', null, 'failure'], [null, 'failure', 'success']] as const) {
      const jobs = order.map((c, i) => job(20 + i, 'test', c, { startedAt: `2026-12-20T10:0${i}:00Z` }));
      const api = fake({ runs: { [A]: [run(1)] }, jobs: { 1: jobs } });
      expect((await read(api, [{ sha: A, codeSig: 'S' }]))[0]!.result, order.join()).toBe('failed');
    }
    const api = fake({ runs: { [A]: [run(1)] }, jobs: { 1: [job(30, 'test', 'success'), job(31, 'test', null)] } });
    expect((await read(api, [{ sha: A, codeSig: 'S' }]))[0]!.result).toBe('pending');
  });

  it('a run waiting for approval whose job has failed is still missing', async () => {
    for (const r of [run(1, { status: 'waiting', conclusion: null }), run(1, { status: 'completed', conclusion: 'action_required' })]) {
      const api = fake({ runs: { [A]: [r] }, jobs: { 1: [job(11, 'test', 'failure')] } });
      const [x] = await read(api, [{ sha: A, codeSig: 'S' }]);
      expect(x!.result).toBe('missing');
      expect(x!.commit).toBeNull();
    }
  });

  it('a link that is not an https URL is dropped', async () => {
    const api = fake({ runs: { [A]: [run(1)] }, jobs: { 1: [job(11, 'test', 'success', { url: 'javascript:alert(1)' })] } });
    expect((await read(api, [{ sha: A, codeSig: 'S' }]))[0]!.url).toBeNull();
    const plain = fake({ runs: { [A]: [run(1)] }, jobs: { 1: [job(11, 'test', 'success', { url: 'http://github.com/acme/app/actions/runs/1' })] } });
    expect((await read(plain, [{ sha: A, codeSig: 'S' }]))[0]!.url).toBeNull();
  });
});

describe('safeUrl: the host', () => {
  it('only https://github.com/ by default, or the given host', () => {
    expect(safeUrl('https://github.com/acme/app/actions/runs/1')).not.toBeNull();
    expect(safeUrl('https://evil.example/acme')).toBeNull();
    expect(safeUrl('https://github.com.evil.example/x')).toBeNull();
    expect(safeUrl('https://ghe.corp.example/acme/app', 'ghe.corp.example')).not.toBeNull();
    expect(safeUrl('https://github.com/acme/app', 'ghe.corp.example')).toBeNull();
  });
});

describe('cleanCiText', () => {
  it('keeps a plain sentence and newlines of a multi-line text', () => {
    expect(cleanCiText('ok line\nsecond', 100, true)).toBe('ok line\nsecond');
    expect(cleanCiText('ok  line\nsecond', 100, false)).toBe('ok line second');
  });
  it('removes bidi overrides and zero-width tricks, and caps without cutting a surrogate pair', () => {
    expect(cleanCiText('a\u202Eb\u2066c', 100, false)).toBe('a b c'.replace(/ /g, ''));
    expect(cleanCiText('😀'.repeat(10), 3, false)).toBe('😀');
  });
  it('a token with an invisible character inside is still redacted (invisibles go first, then the scrub)', () => {
    const tok = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0';
    for (const bad of ['ghp_\u200b' + tok.slice(4), tok.slice(0, 10) + '\u202e' + tok.slice(10), 'gh\u2060p_' + tok.slice(4), tok.slice(0, 8) + '\ufeff' + tok.slice(8), tok.slice(0, 6) + '\u2066\u200d' + tok.slice(6)]) {
      const out = cleanCiText(`x ${bad} y`, 200, false);
      expect(out, JSON.stringify(bad)).toBe('x [REDACTED] y');
      expect(out).not.toContain('A1b2');
    }
  });
  it('a closing keyword with an issue number is made neutral and a backtick becomes a quote', () => {
    expect(cleanCiText('fixes #5 and `x`', 100, false)).toBe("f\u200bixes #\u200b5 and 'x'");
  });
});

// ---- GhCliClient: the three calls, with a fake gh ----
function ghFake(answers: Record<string, { stdout: string; exitCode?: number }>): { run: CommandRunner; seen: string[][] } {
  const seen: string[][] = [];
  const run: CommandRunner = async (cmd, args) => {
    seen.push([cmd, ...args]);
    const key = Object.keys(answers).find((k) => args.some((a) => a.includes(k)));
    if (key === undefined) return { stdout: '{"message":"Not Found"}', exitCode: 1 };
    return { stdout: answers[key]!.stdout, exitCode: answers[key]!.exitCode ?? 0 };
  };
  return { run, seen };
}
const rawRun = (id: number, extra: Record<string, unknown> = {}) => ({ id, path: '.github/workflows/pr.yml', event: 'pull_request', status: 'completed', conclusion: 'success', head_repository: { full_name: REPO }, html_url: `https://github.com/${REPO}/actions/runs/${id}`, ...extra });

describe('GhCliClient: workflowRuns, runJobs, annotations', () => {
  it('workflowRuns reads every page and asks for the commit by full sha', async () => {
    const { run: r, seen } = ghFake({ [`head_sha=${A}`]: { stdout: JSON.stringify([{ total_count: 3, workflow_runs: [rawRun(1), rawRun(2)] }, { total_count: 3, workflow_runs: [rawRun(3)] }]) } });
    const runs = await new GhCliClient(r, REPO).workflowRuns(A);
    expect(runs.map((x) => x.id)).toEqual([1, 2, 3]);
    expect(runs[0]).toMatchObject({ workflowPath: '.github/workflows/pr.yml', event: 'pull_request', headRepo: REPO });
    expect(seen[0]).toContain('--paginate');
    expect(seen[0]).toContain('--slurp');
  });
  it('fewer runs than total_count (a cut list) throws instead of answering', async () => {
    const { run: r } = ghFake({ [`head_sha=${A}`]: { stdout: JSON.stringify([{ total_count: 150, workflow_runs: [rawRun(1)] }]) } });
    await expect(new GhCliClient(r, REPO).workflowRuns(A)).rejects.toThrow(/150/);
  });
  it('an API error or a bad body throws; a sha that is not hex is refused before any call', async () => {
    await expect(new GhCliClient(ghFake({ [`head_sha=${A}`]: { stdout: '{"message":"rate limit"}', exitCode: 1 } }).run, REPO).workflowRuns(A)).rejects.toThrow(/command failed/);
    await expect(new GhCliClient(ghFake({ [`head_sha=${A}`]: { stdout: 'not json' } }).run, REPO).workflowRuns(A)).rejects.toThrow();
    await expect(new GhCliClient(ghFake({ [`head_sha=${A}`]: { stdout: '[{"workflow_runs":"x"}]' } }).run, REPO).workflowRuns(A)).rejects.toThrow();
    const g = ghFake({});
    await expect(new GhCliClient(g.run, REPO).workflowRuns('main; rm -rf /')).rejects.toThrow(/sha/);
    expect(g.seen).toEqual([]);
  });
  it('runJobs reads every page and checks the count', async () => {
    const j = (id: number) => ({ id, name: `job${id}`, status: 'completed', conclusion: 'success', html_url: `https://github.com/${REPO}/actions/runs/1/job/${id}`, started_at: '2026-12-20T10:00:00Z' });
    const ok = ghFake({ 'runs/7/jobs': { stdout: JSON.stringify([{ total_count: 3, jobs: [j(1), j(2)] }, { total_count: 3, jobs: [j(3)] }]) } });
    expect((await new GhCliClient(ok.run, REPO).runJobs(7)).map((x) => x.id)).toEqual([1, 2, 3]);
    const cut = ghFake({ 'runs/7/jobs': { stdout: JSON.stringify([{ total_count: 9, jobs: [j(1)] }]) } });
    await expect(new GhCliClient(cut.run, REPO).runJobs(7)).rejects.toThrow(/9/);
    await expect(new GhCliClient(ok.run, REPO).runJobs(-1)).rejects.toThrow();
  });
  it('annotations reads the check run output and every page of annotations', async () => {
    const { run: r } = ghFake({
      'check-runs/11/annotations': { stdout: JSON.stringify([[{ path: 'a.ts', start_line: 3, message: 'm1' }], [{ path: 'b.ts', start_line: 4, message: 'm2' }, { path: 'c.ts', message: 'no line' }]]) },
      'check-runs/11': { stdout: JSON.stringify({ output: { title: 'T', summary: 'S' } }) },
    });
    const o = await new GhCliClient(r, REPO).checkOutput(11);
    expect(o.title).toBe('T');
    expect(o.summary).toBe('S');
    expect(o.annotations).toEqual([{ path: 'a.ts', line: 3, message: 'm1' }, { path: 'b.ts', line: 4, message: 'm2' }, { path: 'c.ts', line: 1, message: 'no line' }]);
  });
  it('annotations: an API error on either call throws', async () => {
    const { run: r } = ghFake({ 'check-runs/11/annotations': { stdout: '{}', exitCode: 1 }, 'check-runs/11': { stdout: '{"output":{}}' } });
    await expect(new GhCliClient(r, REPO).checkOutput(11)).rejects.toThrow(/command failed/);
  });
});

// ---- the CLI: a real git repository, a fake client ----
/** The handler as main() runs it: a usage error is exit 2, a refusal exit 1. */
async function clientCiRead(argv: string[], deps: Parameters<typeof readCmd>[1]): Promise<number> {
  try {
    return await readCmd(argv, deps);
  } catch (e) {
    if (e instanceof UsageError) return 2;
    if (e instanceof Blocked) return 1;
    throw e;
  }
}
function repoWithChange(): { dir: string; tip: string; first: string; def: string } {
  const dir = mkdtempSync(join(tmpdir(), 'cci-'));
  const g = (...a: string[]): string => execFileSync('git', a, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
  g('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.txt'), '1');
  g('add', '.');
  g('commit', '-q', '-m', 'base');
  const def = g('rev-parse', 'HEAD');
  g('update-ref', 'refs/remotes/origin/main', def);
  g('checkout', '-q', '-b', 'factory/issue-3');
  writeFileSync(join(dir, 'a.txt'), '2');
  g('commit', '-qam', 'code');
  const first = g('rev-parse', 'HEAD');
  g('commit', '-q', '--allow-empty', '-m', 'empty');
  g('commit', '-q', '--allow-empty', '-m', 'empty2');
  const tip = g('rev-parse', 'HEAD');
  g('update-ref', 'refs/remotes/origin/factory/issue-3', tip);
  return { dir, tip, first, def };
}
const CFG = `client: c\nharness: claude-code\nstack: { language: ts, testCommand: npm test }\ncodeHost: { kind: github, defaultBranch: main }\ndeploy: { adapter: command, command: echo, environment: staging }\naiReview: { enabled: false }\nclientCi: { checks: [{ workflow: pr.yml, job: test }] }\n`;

describe('factory client-ci read', () => {
  const setup = (cfg = CFG) => {
    const r = repoWithChange();
    const cfgFile = join(r.dir, 'factory.yaml');
    writeFileSync(cfgFile, cfg);
    return { ...r, cfgFile, out: join(r.dir, 'out.json') };
  };
  const argv = (s: { cfgFile: string; out: string; dir: string }) => ['--repo', REPO, '--branch', 'factory/issue-3', '--default-branch', 'main', '--config', s.cfgFile, '--out', s.out];

  it('reads the tip, walks the same-code commits, and writes the result file', async () => {
    const s = setup();
    // the first commit (code) and the empty ones share one CODE SIG, so the older commits are read too
    const api = fake({ runs: { [s.first]: [run(1)] }, jobs: { 1: [job(11, 'test', 'success')] } });
    const code = await clientCiRead(argv(s), { gh: api, cwd: s.dir });
    expect(code).toBe(0);
    const o = JSON.parse(readFileSync(s.out, 'utf8')) as { tip: string; defaultTip: string; checks: { result: string; commit: string; defaultCommit: string }[] };
    expect(o.tip).toBe(s.tip);
    expect(o.defaultTip).toBe(s.def);
    expect(o.checks[0]).toMatchObject({ result: 'passed', commit: s.first, defaultCommit: s.def });
    expect(api.calls[0]).toBe(`runs ${s.tip}`);
  });

  it('an API error exits 1, writes no file, and removes an older one', async () => {
    const s = setup();
    writeFileSync(s.out, '{"old":true}');
    const code = await clientCiRead(argv(s), { gh: fake({ failOn: 'runs' }), cwd: s.dir });
    expect(code).toBe(1);
    expect(existsSync(s.out)).toBe(false);
  });

  it('an API error while reading only the default tip also exits 1 with no file', async () => {
    const s = setup();
    const api = fake({ runs: { [s.tip]: [run(1)] }, jobs: { 1: [job(11, 'test', 'success')] }, failOn: `runs ${s.def}` });
    expect(await clientCiRead(argv(s), { gh: api, cwd: s.dir })).toBe(1);
    expect(existsSync(s.out)).toBe(false);
  });

  it('a usage error (exit 2) removes an older result file too', async () => {
    const s = setup(CFG.split('clientCi')[0]!);
    writeFileSync(s.out, '{"old":true}');
    expect(await clientCiRead(argv(s), { gh: fake({}), cwd: s.dir })).toBe(2);
    expect(existsSync(s.out)).toBe(false);
    const s2 = setup();
    writeFileSync(s2.out, '{"old":true}');
    expect(await clientCiRead(argv(s2).map((a) => (a === 'factory/issue-3' ? '--upload-pack=x' : a)), { gh: fake({}), cwd: s2.dir })).toBe(2);
    expect(existsSync(s2.out)).toBe(false);
  });

  it('a config with no clientCi, a bad branch name and a missing ref are refused with no file', async () => {
    const s = setup(CFG.split('clientCi')[0]!);
    expect(await clientCiRead(argv(s), { gh: fake({}), cwd: s.dir })).toBe(2);
    const s2 = setup();
    expect(await clientCiRead([...argv(s2).map((a) => (a === 'factory/issue-3' ? '--upload-pack=x' : a))], { gh: fake({}), cwd: s2.dir })).toBe(2);
    expect(await clientCiRead(argv(s2).map((a) => (a === 'factory/issue-3' ? 'factory/issue-9' : a)), { gh: fake({}), cwd: s2.dir })).toBe(1);
    expect(existsSync(s2.out)).toBe(false);
  });

  it('is a subcommand of main: no flags is a usage error', async () => {
    expect(await main(['client-ci', 'read'])).toBe(2);
  });
});

describe('validate-config --remote: names with no result on the default tip', () => {
  it('warns for each name with no result there, and not for one that has any (even failed)', async () => {
    const api = fake({ runs: { [D]: [run(9, { event: 'push' })] }, jobs: { 9: [job(99, 'test', 'failure')] } });
    const w = await missingOnDefaultWarnings({ checks: [check, { workflow: 'pr.yml', job: 'lint' }], defaultTip: D, repo: REPO, gh: api });
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('"lint"');
  });
  it('rejects on an API error', async () => {
    await expect(missingOnDefaultWarnings({ checks: [check], defaultTip: D, repo: REPO, gh: fake({ failOn: 'runs' }) })).rejects.toThrow();
  });
});
