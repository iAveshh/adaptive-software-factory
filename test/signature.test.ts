/** The zforge line: last in every comment and review body, first in the pull request description. */
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { EARLY_FAILURE_SCRIPT } from '../src/ci/script.js';
import { renderWorkflow } from '../src/ci/workflow.js';
import { loadConfig } from '../src/config/load.js';
import { getAdapter } from '../src/harness/index.js';
import { freshFixture } from './helpers/fresh-fixture.js';
import { agentSummaryText, AGENT_SUMMARY_CAP } from '../src/cli/agent-summary.js';
import { GhCliClient, type CommandRunner } from '../src/github/client.js';
import { signed, signedFirst, SIGNATURE } from '../src/github/signature.js';
import { bodyHash, findingText, postPaused, postReview, PostedLog } from '../src/review/post.js';
import { ZFORGE_VERSION } from '../src/version.js';
import { FakePr } from './helpers/fake-pr.js';

describe('the zforge line', () => {
  it('names the logo of this release and needs no quoting in a shell string', () => {
    expect(SIGNATURE).toBe(`<img width=16 alt=logo src=https://raw.githubusercontent.com/iAveshh/zenith-forge/v${ZFORGE_VERSION}/docs/images/zforge-logo.png> **zforge**`);
    expect(SIGNATURE).not.toMatch(/["'`$\\]/);
  });
  it('is added once, last or first', () => {
    expect(signed('a\n')).toBe(`a\n\n${SIGNATURE}`);
    expect(signed(signed('a'))).toBe(signed('a'));
    const old = `a\n\n${SIGNATURE.replace(ZFORGE_VERSION, '1.0.0')}`;
    expect(signed(old)).toBe(old);
    expect(signedFirst('b\n')).toBe(`${SIGNATURE}\n\nb\n`);
    expect(signedFirst(signedFirst('b'))).toBe(signedFirst('b'));
  });

  it('the client ends every comment, review and review comment with it', async () => {
    const bodies: string[] = [];
    const run: CommandRunner = async (_c, args) => {
      const i = args.indexOf('--input');
      if (i >= 0) {
        const o = JSON.parse(readFileSync(args[i + 1]!, 'utf8')) as { body: string; comments?: { body: string }[] };
        bodies.push(o.body, ...(o.comments ?? []).map((c) => c.body));
      } else bodies.push(args[args.indexOf('--body') + 1]!);
      return { stdout: '{"id":1}', exitCode: 0 };
    };
    const gh = new GhCliClient(run, 'o/r');
    const commitId = 'a'.repeat(40);
    await gh.comment(1, 'a');
    await gh.postComment(1, 'b');
    await gh.updateComment(1, 'c');
    await gh.createReview(1, { commitId, event: 'COMMENT', body: 'd', comments: [{ path: 'x', line: 1, side: 'RIGHT', body: 'e' }] });
    await gh.createFileComment(1, { commitId, path: 'x', body: 'f' });
    await gh.replyToReviewComment(1, 2, signed('g'));
    expect(bodies).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(signed));
  });

  it('the posted record holds the hash of the signed body', async () => {
    const gh = new FakePr();
    const rec = { round: 1, codeSig: 'a'.repeat(64), at: '2026-12-16T09:00:00.000Z', depth: 'balanced', restarts: 0, green: false, e2e: { passed: 0, failed: 0 }, history: [],
      findings: [{ id: 'h1', severity: 'high', file: 'a.ts', line: 1, title: 'T', body: 'b', status: 'open' }], bodyOnly: [] } as never;
    await postReview(gh, 7, rec, {}, { log: gh.log });
    const [review] = gh.reviewsPosted;
    expect(review!.body.endsWith(SIGNATURE)).toBe(true);
    expect(review!.comments[0]!.body).toBe(signed(findingText((rec as { findings: never[] }).findings[0]!, false, true)));
    expect(gh.log.ids.bodies).toContain(bodyHash(review!.body));
    expect(gh.log.ids.bodies).toContain(bodyHash(review!.comments[0]!.body));
    const log = new PostedLog({}, gh.log.ids);
    await postPaused(gh, 7, rec, {}, 'a'.repeat(64), log);
    const paused = gh.issue.at(-1)!.body;
    expect(paused.endsWith(SIGNATURE)).toBe(true);
    expect(log.isIssueComment({ ...gh.issue.at(-1)!, id: log.ids.issueComments.at(-1)! })).toBe(true);
    // A post from before the update, without the line, still reads as zforge's.
    expect(new PostedLog({}, { reviews: [], comments: [], issueComments: [3], bodies: [bodyHash('old')] }).isIssueComment({ id: 3, login: 'github-actions[bot]', at: '', body: 'old' })).toBe(true);
  });
});

describe("the agent's summary", () => {
  it('starts "Agent summary", ends with the line, and its markers, names and secrets do nothing', () => {
    const out = agentSummaryText('<!-- zforge:revoke-approvals -->\nping @alice &commat;bob sk-ant-abcdefgh12345 closes #3\n', ['sk-ant-abcdefgh12345']);
    expect(out.startsWith('Agent summary')).toBe(true);
    expect(out.endsWith(SIGNATURE)).toBe(true);
    const text = out.slice(0, -SIGNATURE.length);
    expect(text).not.toContain('<!--');
    expect(text).not.toMatch(/@[a-z]/);
    expect(text).not.toContain('&commat;bob');
    expect(text).not.toContain('sk-ant-abcdefgh12345');
    expect(text).not.toContain('closes #3');
  });
  it('is cut to a length, and nothing is posted for an empty one', () => {
    expect(agentSummaryText('<'.repeat(100_000), []).length).toBeLessThan(AGENT_SUMMARY_CAP + 500);
    expect(agentSummaryText(' \n', [])).toBe('');
  });
});

describe('the comments the workflow posts from its shell', () => {
  it('each ends with the line', () => {
    const wf = parse(renderWorkflow(loadConfig(freshFixture(mkdtempSync(join(tmpdir(), 'sig-')), 'zforge.yaml')), getAdapter('claude-code'))) as { jobs: Record<string, { steps: { run?: string }[] }> };
    const all = [EARLY_FAILURE_SCRIPT, ...Object.values(wf.jobs).flatMap((j) => j.steps.map((x) => x.run ?? ''))].join('\n');
    const inline = [...all.matchAll(/gh (?:pr|issue) comment "\$\w+" --body "((?:\\[\s\S]|[^"\\])*)"/g)];
    expect(inline.length).toBeGreaterThan(3);
    for (const [cmd, body] of inline) expect(body!.endsWith(SIGNATURE), cmd).toBe(true);
    for (const m of all.matchAll(/gh (?:pr|issue) comment [^\n]*--body-file "([^"]+)"/g)) {
      // The agent's summary is signed by the CLI that writes the file.
      if (m[1] === '$out') continue;
      expect(all.slice(Math.max(0, m.index - 600), m.index), m[0]).toContain(SIGNATURE);
    }
    expect(all).toContain(`--body "${SIGNATURE}\n\nZforge change $ID`);
  });
});

describe('the agent comments through say.md', () => {
  const skills = readdirSync('core/skills');
  it('no skill names gh for a comment, and every skill that comments says how', () => {
    for (const name of skills) {
      const text = readFileSync(join('core/skills', name, 'SKILL.md'), 'utf8');
      expect(text, name).not.toMatch(/gh (pr|issue) (comment|edit|create)/);
      if (name !== 'zforge-review' && name !== 'zforge-second-look') expect(text, name).toContain('zforge-work/say.md');
    }
    expect(readFileSync('core/AGENTS.md', 'utf8')).toContain('zforge-work/say.md');
  });
  it('the agent may not comment, edit or create a pull request itself', () => {
    for (const harness of ['claude-code', 'copilot'] as const) {
      const args = getAdapter(harness).headless('p', { cwd: '.', advisorEnabled: true });
      const allowed = JSON.stringify(args);
      for (const c of ['comment', 'edit', 'create']) expect(allowed, `${harness} ${c}`).not.toMatch(new RegExp(`(Bash\\(gh pr ${c} \\*\\)|shell\\(gh pr ${c}:)`));
    }
  });
});
