/** Who is zforge on GitHub: the workflow's bot, or the project's own App (github.app.botId). */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { GhCliClient, REVOKE_MARKER, type CommandRunner, type IssueComment, type ReviewComment } from '../src/github/client.js';
import { humanFindings } from '../src/github/command.js';
import { identityOf, isGateRecord, isZforge, isZforgeAuthorEmail } from '../src/github/identity.js';
import { markerLines } from '../src/jira/report.js';
import { pendingLocalRun } from '../src/local/run.js';
import { readDismissals } from '../src/review/dismiss.js';
import { bodyHash, PostedLog } from '../src/review/post.js';
import { emptyPosted } from '../src/review/records.js';

const BOT = 'github-actions[bot]';
const APP = 'zforge-acme[bot]';
const APP_ID = 4242;
const who = { appId: APP_ID };

/** [name, login, author id, is zforge with the App, is a gate record's author] */
const AUTHORS: [string, string, number | undefined, boolean, boolean][] = [
  ['the old name', BOT, 41898282, true, true],
  ['the old name without an id', BOT, undefined, true, true],
  ['the App', APP, APP_ID, true, false],
  ['the App after a rename', 'zforge[bot]', APP_ID, true, false],
  ["a stranger's App", 'other[bot]', 7, false, false],
  ["a stranger's App under the App's name", APP, 7, false, false],
  ['the App name without an id', APP, undefined, false, false],
  ['a person', 'alice', 1, false, false],
];

describe('isZforge and isGateRecord', () => {
  it.each(AUTHORS)('%s', (_name, login, authorId, own, gate) => {
    expect(isZforge({ login, ...(authorId === undefined ? {} : { authorId }) }, who)).toBe(own);
    expect(isGateRecord({ login })).toBe(gate);
  });
  it('without an App only the workflow bot is zforge', () => {
    expect(isZforge({ login: APP, authorId: APP_ID }, {})).toBe(false);
    expect(isZforge({ login: BOT }, {})).toBe(true);
  });
  it('identityOf takes botId, also with enabled: false (old comments stay zforge)', () => {
    const app = { enabled: false, slug: 'zforge-acme', clientId: 'Iv23liabc', botId: APP_ID };
    expect(identityOf({ github: { app } })).toEqual({ appId: APP_ID });
    expect(identityOf({})).toEqual({});
  });
  it("the App's commit address is matched by its number, not its name", () => {
    expect(isZforgeAuthorEmail(`${APP_ID}+old-name[bot]@users.noreply.github.com`, who)).toBe(true);
    expect(isZforgeAuthorEmail(`4+zforge-acme[bot]@users.noreply.github.com`, who)).toBe(false);
    expect(isZforgeAuthorEmail(`${APP_ID}+alice@users.noreply.github.com`, who)).toBe(false);
    expect(isZforgeAuthorEmail(`${APP_ID}+zforge-acme[bot]@users.noreply.github.com`, {})).toBe(false);
  });
});

const gh = (answer: unknown): GhCliClient => new GhCliClient((async () => ({ stdout: JSON.stringify(answer), exitCode: 0 })) as CommandRunner, 'o/r');

describe("the author's id in the client", () => {
  const user = { login: APP, id: APP_ID, type: 'Bot' };
  const at = '2026-01-01T00:00:00Z';
  it('is read for issue comments, review comments, reviews and one comment by id', async () => {
    expect((await gh([[{ id: 1, user, created_at: at, body: 'x' }]]).issueComments(1))[0]!.authorId).toBe(APP_ID);
    expect((await gh([[{ id: 1, user, created_at: at, body: 'x', path: 'a' }]]).listReviewComments(1))[0]!.authorId).toBe(APP_ID);
    expect((await gh([[{ id: 1, user, state: 'COMMENTED', body: 'x' }]]).reviewBodies(1))[0]!.authorId).toBe(APP_ID);
    expect((await gh([[{ id: 1, user, state: 'COMMENTED' }]]).reviews(1))[0]!.authorId).toBe(APP_ID);
    expect((await gh({ id: 3, user, body: 'x' }).issueComment(3)).authorId).toBe(APP_ID);
  });
  it("a revocation counts from the workflow bot only: the App's copy counts for nothing", async () => {
    const c = (login: string, id: number, when: string): object => ({ id, user: { login, id }, created_at: when, body: REVOKE_MARKER });
    const list = [[c(APP, APP_ID, '2026-01-02T00:00:00Z'), c(BOT, 41898282, at), c('alice', 1, '2026-01-03T00:00:00Z')]];
    expect(await gh(list).revocations(1)).toEqual([at]);
  });
});

describe('zforge\'s own posts in the readers', () => {
  const log = (): PostedLog => new PostedLog(who, { ...emptyPosted(), reviews: [9], comments: [2], issueComments: [1], bodies: [bodyHash('b')] });
  it.each(AUTHORS)('the posted record: %s', (_name, login, authorId, own) => {
    const id = authorId === undefined ? {} : { authorId };
    expect(log().isReview({ id: 9, login, ...id })).toBe(own);
    expect(log().isComment({ id: 2, login, at: '', body: 'b', path: 'a', ...id } as ReviewComment)).toBe(own);
    expect(log().isIssueComment({ id: 1, login, at: '', body: 'b', ...id })).toBe(own);
  });

  it.each(AUTHORS)('/dismiss: %s is a person only when it is one', async (name, login, authorId, own) => {
    const c: IssueComment = { id: 5, login, at: '2026-01-01T00:00:00Z', body: '/dismiss h1 x', ...(authorId === undefined ? {} : { authorId }) };
    const r = await readDismissals({ issueComments: async () => [c], permissionStrict: async () => null }, 1, { findings: [], bodyOnly: [], history: [] } as never, who);
    // `ignored` either way (no write access, or not a person): a bot is never looked up.
    expect(r.outcomes.map((o) => o.result)).toEqual(['ignored']);
    let looked = 0;
    await readDismissals({ issueComments: async () => [c], permissionStrict: async () => (looked++, null) }, 1, { findings: [], bodyOnly: [], history: [] } as never, who);
    expect(looked, name).toBe(!own && !login.endsWith('[bot]') ? 1 : 0);
  });

  it("a thread the App opened is the AI reviewer's own, not a person's", async () => {
    const root = (login: string, authorId: number): ReviewComment => ({ id: 1, login, authorId, at: '2026-01-01T00:00:00Z', body: 'x', path: 'a' });
    const read = (c: ReviewComment) => humanFindings({
      cmd: { id: 9, login: 'alice', at: '2026-01-01T00:00:00Z', kind: 'fix', text: '', edited: false },
      threads: [{ id: 't', isResolved: false, rootCommentId: 1 }], reviewComments: [c], reviews: [], isPerson: async () => true, who,
    });
    expect((await read(root('renamed', APP_ID))).findings).toEqual([]);
    expect((await read(root('alice', 1))).findings).toHaveLength(1);
  });

  it.each(AUTHORS)('the Jira notices read markers of %s', (_name, login, authorId, own) => {
    const c: IssueComment = { login, at: '', body: '<!-- zforge:await-review -->', ...(authorId === undefined ? {} : { authorId }) };
    expect(markerLines([c], who)).toEqual(own ? ['<!-- zforge:await-review -->'] : []);
  });

  it('a review commit authored by the App is not a member\'s local run', async () => {
    const commit = 'a'.repeat(40);
    const git = (author: string) => async (a: string[]): Promise<string> => {
      if (a[0] === 'log' && a[1] === '--topo-order') return `${commit} zforge: evidence for c (ai-fix)\n`;
      if (a.includes('--format=%B')) return 'zforge: evidence for c (ai-fix)\n\nZforge-Local-Run: x\n';
      if (a[0] === 'log') return `${author}\nalice\nalice@x\n`;
      return 'zforge-evidence/c/ai-review-replies.json\n';
    };
    const app = `zforge-acme[bot]\n${APP_ID}+zforge-acme[bot]@users.noreply.github.com`;
    expect(await pendingLocalRun(git(app), 'HEAD', 'base', 'c', who)).toBeNull();
    expect(await pendingLocalRun(git('alice\nalice@x'), 'HEAD', 'base', 'c', who)).toBe('ai-fix');
  });
});

describe('validate-config --app-bot-id', () => {
  it('prints github.app.botId of the given config, 0 without an App', () => {
    const d = mkdtempSync(join(tmpdir(), 'app-id-'));
    try {
      const raw = parse(readFileSync(resolve('test/fixtures/zforge.valid.yaml'), 'utf8')) as Record<string, unknown>;
      writeFileSync(join(d, 'a.yaml'), stringify({ ...raw, network: { mode: 'report' }, github: { app: { slug: 'zforge-acme', clientId: 'Iv23liabc', botId: APP_ID } } }));
      writeFileSync(join(d, 'b.yaml'), stringify(raw));
      const run = (f: string) => spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), resolve('src/cli.ts'), 'validate-config', '--app-bot-id', '--config', join(d, f)], { encoding: 'utf8' });
      expect(run('a.yaml').stdout.trim()).toBe(String(APP_ID));
      expect(run('b.yaml').stdout.trim()).toBe('0');
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });
});
