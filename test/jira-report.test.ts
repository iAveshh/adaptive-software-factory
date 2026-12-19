import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { isNotFound, WORKFLOW_BOT, type HeadPr, type IssueComment } from '../src/github/client.js';
import { JiraError, type JiraClient, type JiraComment } from '../src/jira/client.js';
import { gatherState, linkTitle, markerLines, noticesFor, pickPr, reconcile, type ReportGithub, type ReportState } from '../src/jira/report.js';
import { jiraCheck, jiraReport, serverUrl } from '../src/cli/jira.js';

const adf = (text: string) => ({ type: 'doc', content: text.split('\n').map((l) => ({ type: 'paragraph', content: l === '' ? [] : [{ type: 'text', text: l }] })) });

/** An in-memory Jira: comments, posted texts and remote links. */
function memJira(o: { comments?: JiraComment[]; failPost?: boolean; myself?: () => Promise<{ accountId: string; displayName: string }> } = {}) {
  const comments: JiraComment[] = [...(o.comments ?? [])];
  const posted: string[] = [];
  const links: { url: string; title: string }[] = [];
  const j: JiraClient = {
    issue: async () => { throw new Error('not used'); },
    comments: async () => comments,
    allComments: async () => comments,
    children: async () => [],
    addComment: async (_k, text) => {
      if (o.failPost) throw new JiraError('unreachable', 'Jira could not be reached');
      posted.push(text);
      comments.push({ id: String(comments.length + 1), author: { accountId: 'me', displayName: 'F' }, body: adf(text), created: '' });
    },
    addRemoteLink: async (_k, url, title) => void links.push({ url, title }),
    myself: o.myself ?? (async () => ({ accountId: 'me', displayName: 'F' })),
  };
  return { j, posted, links };
}

const base: ReportState = {
  key: 'ABC-12', repo: 'o/r', server: 'https://github.com', runId: '99',
  pr: { number: 5, open: true, merged: false }, branchExists: true, delivered: false, markers: [], deployedCommit: null, runFailed: false, deployNext: false,
};
const firsts = (s: Partial<ReportState>) => noticesFor({ ...base, ...s }).map((n) => n.first);

describe('jira report: notices from state', () => {
  it('the proof rule: no PR, no branch and no delivered stop means no notice at all', () => {
    expect(noticesFor({ ...base, pr: null, branchExists: false, runFailed: true, markers: ['<!-- factory:spec-ready s1 -->'] })).toEqual([]);
    expect(firsts({ pr: null, branchExists: false, delivered: true })).toEqual(['Factory: ticket ABC-12 was already delivered; the dispatch did not run it again.']);
  });

  it('each gate marker becomes one notice, with its discriminator in the first line; repeats collapse', () => {
    const f = firsts({ markers: ['<!-- factory:spec-ready s1 -->', '<!-- factory:spec-ready s1 -->', '<!-- factory:plan-ready p1 -->', `<!-- factory:review-ready ${'a'.repeat(40)} -->`, '<!-- factory:await-review -->', '<!-- factory:ticket-changed 0123456789abcdef -->'] });
    expect(f).toEqual([
      'Factory: spec ready for approval on pull request #5 (s1).',
      'Factory: plan ready for approval on pull request #5 (p1).',
      `Factory: change verified and ready for review on pull request #5 (${'a'.repeat(12)}).`,
      "Factory: waiting for a reviewer's approval on pull request #5.",
      'Factory: ticket changed after the spec was drafted on pull request #5 (0123456789ab).',
    ]);
    for (const x of f) expect(x).toMatch(/^Factory:/);
  });

  it('deploy next, deployed and a failed run; bodies carry the PR and run links only', () => {
    const n = noticesFor({ ...base, deployNext: true, deployedCommit: 'b'.repeat(40), runFailed: true });
    expect(n.map((x) => x.first)).toEqual(['Factory: deploy approval waiting on pull request #5.', `Factory: deployed on pull request #5 (${'b'.repeat(12)}).`, 'Factory: a run failed (run 99).']);
    expect(n[0]!.body).toContain('Pull request: https://github.com/o/r/pull/5\nRun: https://github.com/o/r/actions/runs/99');
    // the same notice from the marker and from the deploy hint is one notice
    expect(firsts({ deployNext: true, markers: ['<!-- factory:await-deploy-approval -->'] })).toHaveLength(1);
  });

  it('markers count only from the workflow bot, exact lines only', () => {
    const c = (login: string, body: string): IssueComment => ({ login, at: '', body });
    expect(markerLines([
      c(WORKFLOW_BOT, 'Spec ready\n<!-- factory:spec-ready s1 -->'),
      c('mallory', '<!-- factory:review-ready x -->'),
      c(WORKFLOW_BOT, 'text <!-- factory:plan-ready p1 -->'),
      c(WORKFLOW_BOT, '<!-- factory:unknown-thing -->'),
      c(WORKFLOW_BOT, '<!-- factory:spec-ready has space -->'),
    ])).toEqual(['<!-- factory:spec-ready s1 -->']);
  });

  it('the PR followed is this repository\'s open one, else its newest', () => {
    const p = (number: number, state: string, headRepo = 'o/r', merged = false): HeadPr => ({ number, state, merged, headRepo });
    expect(pickPr([p(3, 'closed'), p(7, 'open'), p(9, 'open', 'fork/r')], 'o/r')).toEqual({ number: 7, open: true, merged: false });
    expect(pickPr([p(3, 'closed', 'o/r', true), p(4, 'closed')], 'O/R')).toEqual({ number: 4, open: false, merged: false });
    expect(pickPr([p(9, 'open', 'fork/r')], 'o/r')).toBeNull();
  });

  it('the link title is fixed text, never the PR title', () => {
    expect(linkTitle('o/r', 5)).toBe('Pull request #5 (o/r)');
  });
});

describe('jira report: reading GitHub', () => {
  const gh = (o: Partial<{ prs: HeadPr[]; comments: IssueComment[]; branch: boolean; deploy: string | null }> = {}): ReportGithub & { files: string[] } => {
    const files: string[] = [];
    return {
      files,
      pullsByHead: async () => o.prs ?? [{ number: 5, state: 'open', merged: false, headRepo: 'o/r' }],
      issueComments: async () => o.comments ?? [],
      branchExists: async () => o.branch ?? true,
      fileOnBranch: async (_b, p) => (files.push(p), o.deploy ?? null),
    };
  };
  const opts = { key: 'ABC-12', repo: 'o/r', server: 'https://github.com', runId: '1', delivered: false, runFailed: false, deployNext: false };

  it('reads a successful deploy.json only; anything else is no deploy', async () => {
    const sha = 'c'.repeat(40);
    const g = gh({ deploy: JSON.stringify({ success: true, commit: sha }) });
    expect((await gatherState(g, opts)).deployedCommit).toBe(sha);
    expect(g.files).toEqual(['factory-evidence/ABC-12/deploy.json']);
    for (const d of [JSON.stringify({ success: false, commit: sha }), JSON.stringify({ success: true, commit: 'HEAD' }), 'not json', null]) {
      expect((await gatherState(gh({ deploy: d }), opts)).deployedCommit).toBeNull();
    }
    const nb = gh({ branch: false, deploy: JSON.stringify({ success: true, commit: sha }) });
    expect((await gatherState(nb, opts)).deployedCommit).toBeNull();
    expect(nb.files).toEqual([]);
  });

  it('REST 404 bodies are told apart from other failures', () => {
    expect(isNotFound('{"message":"Branch not found","status":"404"}')).toBe(true);
    expect(isNotFound('{"message":"Bad credentials","status":"401"}')).toBe(false);
    expect(isNotFound('HTTP 404 Not Found')).toBe(false);
    expect(isNotFound('null')).toBe(false);
  });
});

describe('jira report: reconcile', () => {
  const notices = noticesFor({ ...base, markers: ['<!-- factory:spec-ready s1 -->'], runFailed: true });

  it('posts the missing notices and the link; a second call posts nothing', async () => {
    const m = memJira();
    expect(await reconcile(m.j, 'ABC-12', notices, { url: 'u', title: 't' }, () => undefined)).toBe(2);
    expect(await reconcile(m.j, 'ABC-12', notices, null, () => undefined)).toBe(0);
    expect(m.posted).toHaveLength(2);
    expect(m.links).toEqual([{ url: 'u', title: 't' }]);
  });

  it('a notice by someone else with the same first line does not count as posted', async () => {
    const m = memJira({ comments: [{ id: '1', author: { accountId: 'mallory', displayName: 'M' }, body: adf(notices[0]!.first), created: '' }] });
    expect(await reconcile(m.j, 'ABC-12', notices, null, () => undefined)).toBe(2);
  });

  it('a failed post is a warning, never a throw', async () => {
    const m = memJira({ failPost: true });
    const w: string[] = [];
    expect(await reconcile(m.j, 'ABC-12', notices, null, (x) => w.push(x))).toBe(0);
    expect(w).toHaveLength(2);
  });
});

describe('factory jira report and jira check (CLI)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jira-report-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const cfg = join(dir, 'factory.yaml');
  const valid = readFileSync('test/fixtures/factory.valid.yaml', 'utf8');
  writeFileSync(cfg, `${valid}\njira:\n  projectKey: ABC\n  tickets: true\n  email: f@acme.example\n  site: acme.atlassian.net\n`);
  const off = join(dir, 'off.yaml');
  writeFileSync(off, valid);
  const ghOk: ReportGithub = {
    pullsByHead: async () => [{ number: 5, state: 'open', merged: false, headRepo: 'o/r' }],
    issueComments: async () => [{ login: WORKFLOW_BOT, at: '', body: '<!-- factory:spec-ready s1 -->' }],
    branchExists: async () => true,
    fileOnBranch: async () => null,
  };
  const quiet = async <T>(f: () => Promise<T>): Promise<{ r: T; err: string; out: string }> => {
    const e = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const o = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      const r = await f();
      return { r, err: e.mock.calls.map((c) => String(c[0])).join(''), out: o.mock.calls.map((c) => String(c[0])).join('') };
    } finally {
      e.mockRestore();
      o.mockRestore();
    }
  };
  const args = (over: string[] = []) => ['--change', 'ABC-12', '--repo', 'o/r', '--run-id', '99', '--job', 'run', '--outcome', 'success', '--stage', 'spec-ready', '--jira-stop', '', '--config', cfg, ...over];

  it('reports from GitHub state with the trusted config, and links the PR with a fixed title', async () => {
    const m = memJira();
    const { r } = await quiet(() => jiraReport(args(), { makeJira: () => m.j, makeGithub: () => ghOk, env: { JIRA_API_TOKEN: 't', GITHUB_SERVER_URL: 'https://github.com' } }));
    expect(r).toBe(0);
    expect(m.posted.map((p) => p.split('\n')[0])).toEqual(['Factory: spec ready for approval on pull request #5 (s1).']);
    expect(m.links).toEqual([{ url: 'https://github.com/o/r/pull/5', title: 'Pull request #5 (o/r)' }]);
  });

  it('the run job ending at deploy says deploy approval waits; the deploy job does not', async () => {
    const m = memJira();
    await quiet(() => jiraReport(args(['--stage', 'deploy']), { makeJira: () => m.j, makeGithub: () => ghOk, env: { JIRA_API_TOKEN: 't' } }));
    expect(m.posted.some((p) => p.startsWith('Factory: deploy approval waiting'))).toBe(true);
    const d = memJira();
    await quiet(() => jiraReport(args(['--stage', 'deploy', '--job', 'deploy']), { makeJira: () => d.j, makeGithub: () => ghOk, env: { JIRA_API_TOKEN: 't' } }));
    expect(d.posted.some((p) => p.startsWith('Factory: deploy approval waiting'))).toBe(false);
  });

  it('a key of another project, Jira off, or no token: nothing is written and the job does not fail', async () => {
    for (const [a, env] of [[args(['--change', 'XYZ-1']), { JIRA_API_TOKEN: 't' }], [args(['--config', off]), { JIRA_API_TOKEN: 't' }], [args(), {}]] as const) {
      const m = memJira();
      const { r } = await quiet(() => jiraReport([...a], { makeJira: () => m.j, makeGithub: () => ghOk, env }));
      expect(r).toBe(0);
      expect(m.posted).toEqual([]);
    }
  });

  it('a GitHub or Jira failure is a warning, exit 0', async () => {
    const m = memJira({ myself: async () => { throw new JiraError('refused', 'Jira token refused or expired'); } });
    const bad: ReportGithub = { ...ghOk, pullsByHead: async () => { throw new Error('gh failed'); } };
    const a = await quiet(() => jiraReport(args(), { makeJira: () => m.j, makeGithub: () => bad, env: { JIRA_API_TOKEN: 't' } }));
    expect(a.r).toBe(0);
    expect(a.err).toContain('::warning::the report on ABC-12 could not be made: gh failed');
    const b = await quiet(() => jiraReport(args(), { makeJira: () => m.j, makeGithub: () => ghOk, env: { JIRA_API_TOKEN: 't' } }));
    expect(b.r).toBe(0);
    expect(b.err).toContain('::warning::');
  });

  it('refuses bad flags', async () => {
    for (const a of [args(['--run-id', '9x']), args(['--job', 'other']), args(['--outcome', 'odd']), args(['--jira-stop', 'other']), args(['--repo', 'bad'])]) {
      await expect(jiraReport(a, { env: {} })).rejects.toThrow();
    }
  });

  it('jira check: works, refused fails, empty token fails, outage warns, off does nothing', async () => {
    const run = (env: NodeJS.ProcessEnv, myself?: () => Promise<{ accountId: string; displayName: string }>, c = cfg) =>
      quiet(() => jiraCheck(['--config', c], { makeJira: () => memJira({ myself }).j, env }));
    expect((await run({ JIRA_API_TOKEN: 't' })).r).toBe(0);
    const refused = await run({ JIRA_API_TOKEN: 't' }, async () => { throw new JiraError('refused', 'x'); });
    expect(refused.r).toBe(1);
    expect(refused.err).toContain('Jira token refused or expired');
    const empty = await run({ JIRA_API_TOKEN: '' });
    expect(empty.r).toBe(1);
    expect(empty.err).toContain('JIRA_API_TOKEN is empty');
    const down = await run({ JIRA_API_TOKEN: 't' }, async () => { throw new JiraError('unreachable', 'down'); });
    expect(down.r).toBe(0);
    expect(down.err).toContain('::warning::');
    expect((await run({}, undefined, off)).r).toBe(0);
  });

  it('the server URL is a plain https origin or github.com', () => {
    expect(serverUrl({ GITHUB_SERVER_URL: 'https://ghe.acme.example' })).toBe('https://ghe.acme.example');
    expect(serverUrl({ GITHUB_SERVER_URL: 'https://x.example/path?q' })).toBe('https://github.com');
    expect(serverUrl({})).toBe('https://github.com');
  });
});
