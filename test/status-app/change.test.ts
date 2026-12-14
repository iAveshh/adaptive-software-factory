import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GithubReadError, type ReadClient } from '../../src/status-app/github.js';
import { readChange, readConfig, type PullSummary } from '../../src/status-app/change.js';
import { factsFromCommits, parseCommits } from '../../src/status-app/trailers.js';
import type { FactoryConfig } from '../../src/config/schema.js';

const REPO = 'iAveshh/factory-trial-pastebin';
const DIR = 'test/fixtures/status-app';
const HEAD16 = 'f3393a6293cc67c2c58a8e7aad2002d95b61428a';
const RUN16 = 49399463597;

/** Fixture file name of an API path: the repository prefix dropped, every other run of odd characters made `_`. */
const fixtureName = (path: string): string =>
  path.replace(`/repos/${REPO}/`, '').replace(/[^A-Za-z0-9.-]+/g, '_') + '.json';

const recorded = (path: string): unknown => JSON.parse(readFileSync(`${DIR}/${fixtureName(path)}`, 'utf8'));

type Override = unknown | 404;

/** A ReadClient serving the recorded fixtures by path; `over` replaces a path's answer (404 = not found). */
function fake(over: Record<string, Override> = {}): ReadClient & { paths: string[] } {
  const paths: string[] = [];
  const serve = (path: string): unknown => {
    paths.push(path);
    const short = path.replace(`/repos/${REPO}`, '');
    if (short in over) {
      if (over[short] === 404) throw new GithubReadError(404, `404 ${short}`);
      return over[short];
    }
    if (!existsSync(`${DIR}/${fixtureName(path)}`)) throw new GithubReadError(404, `404 ${short}`);
    return recorded(path);
  };
  return {
    paths,
    async get<T>(path: string) {
      return { status: 200 as const, data: serve(path) as T, changed: true };
    },
    async getAll<T>(path: string) {
      return serve(path) as T[];
    },
    rateLimited: () => null,
  };
}

const file = (text: string) => ({ type: 'file', encoding: 'base64', content: Buffer.from(text).toString('base64') });

type RawCommit = { sha: string; commit: { message: string; committer: { date: string } } };
type RawEvent = { event: string; label?: { name: string }; created_at: string };
type RawRun = { id: number; status: string; conclusion: string | null; updated_at: string };

const commits16 = recorded(`/repos/${REPO}/pulls/16/commits`) as RawCommit[];
const events16 = recorded(`/repos/${REPO}/issues/16/events`) as RawEvent[];
const runs16 = recorded(`/repos/${REPO}/actions/workflows/factory.yml/runs?branch=factory%2Fissue-15&per_page=1`) as {
  workflow_runs: RawRun[];
};
const pr16 = recorded(`/repos/${REPO}/pulls/16`) as PullSummary;

/** PR 16's commits up to and including the one whose sha starts with `upTo`. */
const upTo = (sha: string): RawCommit[] => commits16.slice(0, commits16.findIndex((c) => c.sha.startsWith(sha)) + 1);
/** Label events before `iso` (the approvals a person had given by then). */
const eventsBefore = (iso: string): RawEvent[] => events16.filter((e) => Date.parse(e.created_at) < Date.parse(iso));
const runsWith = (patch: Partial<RawRun>) => ({ ...runs16, workflow_runs: [{ ...runs16.workflow_runs[0], ...patch }] });
const RUN_OK = runsWith({ conclusion: 'success' });

async function config(patch: (c: FactoryConfig) => FactoryConfig = (c) => c): Promise<FactoryConfig> {
  return patch(await readConfig(fake(), REPO, 'goshujin'));
}

/** PR 16 cut back to the commit `sha`: head moves there, so no evidence file is found at it. */
async function at(sha: string, extra: Record<string, Override> = {}, cfg?: FactoryConfig) {
  const cs = upTo(sha);
  const last = cs[cs.length - 1];
  const pr = { ...pr16, head: { ...pr16.head, sha: last.sha } };
  const over = {
    '/pulls/16/commits': cs,
    '/issues/16/events': eventsBefore(last.commit.committer.date),
    '/actions/workflows/factory.yml/runs?branch=factory%2Fissue-15&per_page=1': RUN_OK,
    ...extra,
  };
  return readChange(fake(over), REPO, pr, cfg ?? (await config()));
}

describe('trailers', () => {
  it('parses evidence commits, oldest first, with changed files and the verified code', () => {
    const cs = parseCommits(commits16);
    expect(cs).toHaveLength(8);
    expect(cs[0]).toEqual({
      sha: commits16[0].sha,
      at: '2026-12-14T21:27:38Z',
      subject: 'factory: evidence for issue-15 (draft-spec)',
      changed: ['checkpoints.json', 'cost.json', 'meta.json', 'spec.md'],
      verifiedCode: null,
      verifiedTrailer: true,
    });
    expect(cs[2]).toMatchObject({ subject: 'test: cover formatSize for 0 and 1 byte sizes', changed: [], verifiedCode: null });
    expect(cs[5].verifiedCode).toBe('dc90ef6637daf79509648d9c608b4aa1924e3ec88a43ae86489c40e2d3e64a76');
  });

  it('dates verification from the oldest commit of the newest run carrying the same code', () => {
    const facts = factsFromCommits(parseCommits(commits16), { success: true });
    expect(facts).toMatchObject({
      specDrafted: true,
      planDrafted: true,
      built: true,
      verified: true,
      deployed: true,
      specUpdatedAt: '2026-12-14T21:27:38Z',
      planUpdatedAt: '2026-12-14T21:31:33Z',
      deployUpdatedAt: '2026-12-14T21:35:56Z',
    });
    expect(factsFromCommits([], null)).toMatchObject({ specDrafted: false, verified: false, deployed: false });
  });
});

describe('readChange', () => {
  it('after draft-spec only: waiting on spec approval since the spec commit', async () => {
    const v = await at('81953e3');
    expect(v).toMatchObject({ stage: 'await-spec-approval', status: 'waiting', waitingSince: '2026-12-14T21:27:38Z' });
  });

  it('a spec approval older than a redraft is stale', async () => {
    const spec = events16.find((e) => e.label?.name === 'factory:spec-approved')!;
    const early = { ...spec, created_at: '2026-12-14T21:27:00Z' };
    expect(early.label?.name).toBe('factory:spec-approved');
    const v = await at('81953e3', { '/issues/16/events': [early] });
    expect(v.stage).toBe('await-spec-approval');
  });

  it('build evidence without a verified trailer is not verified', async () => {
    const v = await at('0aa1ec8');
    expect(v.stage).toBe('verify');
    expect(v.status).toBe('agent');
    expect(v.waitingSince).toBeNull();
  });

  it('verified, label mode, no deploy label: waiting on deploy approval since the marker comment', async () => {
    const v = await at('3e463c0');
    expect(v).toMatchObject({ stage: 'await-deploy-approval', status: 'waiting', waitingSince: '2026-12-14T21:36:05Z' });
  });

  it('full PR 16: deployed, tests passed, APPROVE, cost 0.061828', async () => {
    const v = await readChange(fake(), REPO, pr16, await config());
    expect(v).toMatchObject({
      pr: 16,
      id: 'issue-15',
      title: 'Show sensible file sizes for empty and one-byte pastes',
      url: 'https://github.com/iAveshh/factory-trial-pastebin/pull/16',
      issue: 15,
      issueAuthor: 'iAveshh',
      stage: 'done',
      tests: 'passed',
      verdict: 'APPROVE',
      costUsd: 0.061828,
      deployed: true,
      tier: 'medium',
      branch: 'factory/issue-15',
      updatedAt: '2026-12-14T21:43:16Z',
    });
  });

  it('full PR 11: the latest pre-done verdict counts and its cost is read', async () => {
    const pr11 = recorded(`/repos/${REPO}/pulls/11`) as PullSummary;
    const v = await readChange(fake(), REPO, pr11, await config());
    expect(v).toMatchObject({ pr: 11, id: 'issue-9', issue: 9, stage: 'done', verdict: 'APPROVE', costUsd: 0.143095, tests: 'passed' });
  });

  it('a code commit after verification makes it unverified again', async () => {
    const code = { ...commits16[2], sha: 'a'.repeat(40), commit: { ...commits16[2].commit, committer: { date: '2026-12-14T21:40:00Z' } } };
    const v = await readChange(fake({ '/pulls/16/commits': [...commits16, code] }), REPO, pr16, await config());
    expect(v.stage).toBe('verify');
  });

  it('environment mode with a pending deployment is waiting on a person', async () => {
    const cfg = await config((c) => ({ ...c, deploy: { ...c.deploy, approval: 'environment' } }));
    const waiting = runsWith({ status: 'waiting', conclusion: null, updated_at: '2026-12-14T21:36:30Z' });
    const v = await at('3e463c0', { '/actions/workflows/factory.yml/runs?branch=factory%2Fissue-15&per_page=1': waiting }, cfg);
    expect(v).toMatchObject({ stage: 'pending-deployment', status: 'waiting', waitingSince: '2026-12-14T21:36:30Z' });
  });

  it('a waiting run with no pending deployment falls back to the stage', async () => {
    const cfg = await config((c) => ({ ...c, deploy: { ...c.deploy, approval: 'environment' } }));
    const waiting = runsWith({ status: 'waiting', conclusion: null });
    const v = await at('3e463c0', {
      '/actions/workflows/factory.yml/runs?branch=factory%2Fissue-15&per_page=1': waiting,
      [`/actions/runs/${RUN16}/pending_deployments`]: [],
    }, cfg);
    expect(v).toMatchObject({ stage: 'deploy', status: 'agent' });
  });

  it('a running workflow shows the agent at work', async () => {
    const v = await at('81953e3', {
      '/actions/workflows/factory.yml/runs?branch=factory%2Fissue-15&per_page=1': runsWith({ status: 'in_progress', conclusion: null }),
    });
    expect(v).toMatchObject({ stage: 'await-spec-approval', status: 'agent' });
  });

  it('a failed run newer than the last commit shows failed', async () => {
    // Recorded: the latest factory.yml run on the branch failed at 21:41:27, after the last commit (21:39:13).
    const v = await readChange(fake(), REPO, pr16, await config());
    expect(v.status).toBe('failed');
    // The same failure before a newer commit is history, not the current state.
    const older = await at('81953e3', { '/actions/workflows/factory.yml/runs?branch=factory%2Fissue-15&per_page=1': runsWith({ updated_at: '2026-12-14T21:20:00Z' }) });
    expect(older.status).toBe('waiting');
  });

  it('missing or malformed evidence shows unknown, not an error', async () => {
    const ref = `?ref=${HEAD16}`;
    const v = await readChange(
      fake({
        [`/contents/factory-evidence/issue-15/cost.json${ref}`]: file('{'),
        [`/contents/factory-evidence/issue-15/test-result.json${ref}`]: 404,
        [`/contents/factory-evidence/issue-15/checkpoints.json${ref}`]: file('[{"id":"pre-done","summary":"Looks fine overall"}]'),
        [`/contents/factory-evidence/issue-15/meta.json${ref}`]: file('{"tier":"enormous"}'),
        [`/contents/factory-evidence/issue-15/deploy.json${ref}`]: 404,
      }),
      REPO,
      pr16,
      await config(),
    );
    expect(v).toMatchObject({ tests: 'unknown', costUsd: null, verdict: 'see review', tier: 'medium', deployed: null });
  });

  it('reads a verdict after "Reviewer verdict" and a failed test result', async () => {
    const ref = `?ref=${HEAD16}`;
    const v = await readChange(
      fake({
        [`/contents/factory-evidence/issue-15/test-result.json${ref}`]: file('{"exitCode":1}'),
        [`/contents/factory-evidence/issue-15/checkpoints.json${ref}`]: file('[{"id":"pre-deploy","summary":"Reviewer verdict BLOCKING: no tests"}]'),
      }),
      REPO,
      pr16,
      await config(),
    );
    expect(v).toMatchObject({ tests: 'failed', verdict: 'BLOCKING' });
  });

  it('a change without an issue keeps the pull request title', async () => {
    const pr = { ...pr16, title: 'Factory change hotfix', head: { ...pr16.head, ref: 'factory/hotfix' } };
    const v = await readChange(fake({ '/actions/workflows/factory.yml/runs?branch=factory%2Fhotfix&per_page=1': { workflow_runs: [] } }), REPO, pr, await config());
    expect(v).toMatchObject({ id: 'hotfix', issue: null, issueAuthor: null, title: 'Factory change hotfix' });
  });
});

describe('readConfig', () => {
  it('decodes factory.yaml from the default branch', async () => {
    const c = fake();
    const cfg = await readConfig(c, REPO, 'goshujin');
    expect(c.paths).toEqual([`/repos/${REPO}/contents/factory.yaml?ref=goshujin`]);
    expect(cfg).toMatchObject({ client: 'trial-pastebin', reviewers: ['iAveshh'], deploy: { approval: 'label' } });
  });
});
