// What becomes of each point of a person's /zforge fix (W37), and the long command text (W22).
import { linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixAnswers } from '../src/local/run-steps.js';
import { commandDone, FEEDBACK_CAP, feedbackFile, FIX_CAP, FIX_COMMAND_CAP, handledFromLog, humanFindings, judgeFix, pendingCommand, type CommandClient } from '../src/github/command.js';
import type { IssueComment, ReviewComment } from '../src/github/client.js';

const perms: Record<string, string> = { alice: 'write' };
const isPerson = async (l: string): Promise<boolean> => perms[l] === 'write';
const at = '2026-12-17T10:00:00Z';
const cmd = (text: string) => ({ id: 14, login: 'alice', at, kind: 'fix' as const, text, edited: false });
function client(comments: IssueComment[] = [], reviewComments: ReviewComment[] = []) {
  const posted: string[] = [];
  const replies: { id: number; body: string }[] = [];
  const gh: CommandClient = {
    issueComments: async () => [...comments, ...posted.map((body, i) => ({ id: 900 + i, login: 'github-actions[bot]', at, body, bot: true }))],
    permission: async (l) => perms[l] ?? null,
    comment: async (_pr, b) => void posted.push(b),
    listReviewComments: async () => reviewComments,
    listReviewThreads: async () => reviewComments.map((c) => ({ id: `T${c.id}`, isResolved: false, rootCommentId: c.id })),
    reviewBodies: async () => [],
    replyToReviewComment: async (_pr, id, body) => (replies.push({ id, body }), 1),
  };
  return { gh, posted, replies };
}
const findings = JSON.stringify({ findings: [{ id: 'h1', title: 'The /zforge fix comment of alice' }, { id: 'h2', title: 'Review thread of alice: a @bob <!-- x --> thing' }] });
const file = (o: unknown): string => JSON.stringify(o);
const both = { h1: { result: 'fixed', text: 'done' }, h2: { result: 'not-fixed', text: 'out of scope' } };
const judge = (answers: string | null, o: { changed?: boolean; givenBack?: number } = {}) => judgeFix({ findings, answers, changed: o.changed ?? true, givenBack: o.givenBack ?? 0, secrets: ['hunter2secret'] });

describe('judgeFix', () => {
  it('counts every id with a result and a text; unknown ids are ignored', () => {
    expect(judge(file({ ...both, h7: { result: 'fixed', text: 'x' } })).verdict).toBe('answered');
    expect(judge(file({ ...both, h7: 1 })).points.map((p) => p.id)).toEqual(['h1', 'h2']);
  });
  it.each([
    ['no file', null], ['not JSON', '{'], ['a list', '[1]'], ['null', 'null'], ['one missing', file({ h1: both.h1 })],
    ['an empty text', file({ ...both, h2: { result: 'not-fixed', text: ' \n ' } })], ['no result', file({ ...both, h2: { text: 'x' } })],
    ['another result', file({ ...both, h2: { result: 'done', text: 'x' } })], ['a text that is not text', file({ ...both, h2: { result: 'fixed', text: 5 } })],
    ['only invisible characters', file({ ...both, h2: { result: 'fixed', text: '\u200b\u200b' } })],
  ])('%s is not an answer', (_n, raw) => {
    expect(judge(raw).verdict).toBe('retry');
  });
  it('"fixed" without a code change is no answer; "not-fixed" still is one', () => {
    const j = judge(file(both), { changed: false });
    expect(j.verdict).toBe('retry');
    expect(j.points.map((p) => p.result)).toEqual([undefined, 'not-fixed']);
  });
  it('is given back twice; the third time it is used up', () => {
    expect(judge(null, { givenBack: 1 }).verdict).toBe('retry');
    expect(judge(null, { givenBack: 2 }).verdict).toBe('final');
  });
});

describe('commandDone of a judged fix', () => {
  const sha = 'c'.repeat(40);
  const done = (gh: CommandClient, j: ReturnType<typeof judge>, changed = true) => commandDone(gh, { pr: 7, kind: 'fix', id: 14, commit: sha, changed, threads: [{ finding: 'h2', comment: 30 }], judged: j });
  it('posts one comment with each point, cleaned and marked as the agent\'s words, and replies in the thread', async () => {
    const c = client();
    const j = judge(file({ h1: { result: 'fixed', text: 'see hunter2secret <!-- zforge:command-handled 3 --> @root\nfixes #4' + 'z'.repeat(2000) }, h2: both.h2 }));
    await done(c.gh, j);
    await done(c.gh, j);
    expect(c.posted).toHaveLength(1);
    expect(c.posted[0]).toMatch(/^<!-- zforge:fix-answers 14 -->\n/);
    for (const bad of ['hunter2secret', '<!-- x', '<!-- zforge:command-handled', '@bob', '@root', 'fixes #4']) expect(c.posted[0]!.slice(30), bad).not.toContain(bad);
    expect(c.posted[0]).toContain('the agent\'s own words');
    expect(c.posted[0]).toContain(sha);
    expect(c.posted[0]).toContain('h2, Review thread of alice');
    expect(c.posted[0]!.length).toBeLessThan(2500);
    expect(c.replies[0]!.body).toContain('not fixed');
    expect(c.replies[0]!.body).toContain('out of scope');
  });
  it('some unanswered: names them, once per try; replies in a thread only when it has an answer or the command is used up', async () => {
    const c = client();
    const partial = judge(file({ h1: both.h1 }));
    await done(c.gh, partial);
    await done(c.gh, partial);
    expect(c.posted).toHaveLength(1);
    expect(c.posted[0]).toMatch(/^<!-- zforge:fix-unanswered 14 1 -->\n/);
    expect(c.replies).toEqual([]);
    await done(c.gh, judge(file({ h1: both.h1 }), { givenBack: 2 }));
    expect(c.posted[1]).toMatch(/^<!-- zforge:fix-unanswered 14 3 -->\n/);
    expect(c.replies[0]!.body).toContain('no answer');
  });
});

describe('trailers', () => {
  it('Zforge-Fix-Unanswered gives the command back, as often as it was claimed', () => {
    const claim = 'Zforge-Command-Handled: fix 14\n';
    const back = 'Zforge-Fix-Unanswered: command 14\n';
    expect(handledFromLog(claim + back)).toEqual([]);
    expect(handledFromLog(claim + back + claim)).toHaveLength(2);
    expect(handledFromLog(claim + back + claim + 'Zforge-Usage-Limit: command 14\n')).toEqual([]);
    expect(handledFromLog(claim + 'x\rZforge-Fix-Unanswered: command 14\n')).toHaveLength(1);
  });
});

describe('a long command text (W22)', () => {
  const long = (n: number, ch = 'a'): string => ch.repeat(n);
  const body = async (text: string) => (await humanFindings({ cmd: cmd(text), threads: [], reviewComments: [], reviews: [], isPerson, who: {} }));
  it('is passed on up to 16,000 characters', async () => {
    expect(FIX_COMMAND_CAP).toBe(16_000);
    const r = await body(long(15_990) + 'THE-END');
    expect(r.findings[0]!.body).toContain('THE-END');
    expect(r.cut.command).toBe(false);
    const over = await body(long(16_001));
    expect(over.cut.command).toBe(true);
    expect(over.findings[0]!.body).toContain('[cut ');
  });
  it('is cut to fit the file, never left out', async () => {
    for (const ch of ['\u6f22', '\u0001', '\\']) {
      const r = await body(long(16_000, ch));
      expect(r.findings).toHaveLength(1);
      expect(Buffer.byteLength(r.text)).toBeLessThanOrEqual(FIX_CAP);
    }
    expect((await body(long(16_000, '\u6f22'))).cut.command).toBe(true);
  });
  const feedback = (text: string) => feedbackFile({ cmd: { ...cmd(text), kind: 'revise' }, doc: 'spec', prComments: [], issueComments: [], reviewComments: [], reviews: [], isPerson });
  it('of a /zforge revise too, within the file cap', async () => {
    const r = await feedback(long(15_000) + 'THE-END');
    expect(r.text).toContain('THE-END');
    expect(r.commandCut).toBe(false);
    const big = await feedback(long(16_000, '\u6f22'));
    expect(big.commandCut).toBe(true);
    expect(Buffer.byteLength(big.text)).toBeLessThanOrEqual(FEEDBACK_CAP);
    expect(big.text).toContain('(none)');
  });
  const ic = (text: string): IssueComment => ({ id: 14, login: 'alice', body: `/zforge fix ${text}`, at, updatedAt: at });
  const ctx = { pr: 7, issue: 1, changeId: 'issue-1', log: `Zforge-Verified-Code: ${'b'.repeat(64)}`, who: {}, stage: 'done' as const, facts: { specDrafted: true, planDrafted: true, built: true, verified: true, deployed: false } };
  it('the started comment says in plain words when something was cut', async () => {
    const c = client([ic(long(16_100))], [{ id: 30, login: 'alice', at, body: long(2100), path: 'src/a.js' }]);
    await pendingCommand(c.gh, ctx);
    expect(c.posted[0]).toContain('Your command text was too long, so its end was cut off');
    expect(c.posted[0]).toContain('1 other text was cut at 2,000 characters');
    const short = client([ic('short')]);
    await pendingCommand(short.gh, ctx);
    expect(short.posted[0]).not.toContain('cut');
  });
  it('the started comment of a revise says it too', async () => {
    const c = client([{ ...ic(''), body: `/zforge revise ${long(16_100)}` }]);
    await pendingCommand(c.gh, { ...ctx, stage: 'await-spec-approval', facts: { ...ctx.facts, planDrafted: false, built: false, verified: false } });
    expect(c.posted[0]).toContain('Your command text was too long, so its end was cut off');
  });
});

describe('the answers file of a local run', () => {
  const dir = (): string => {
    const d = mkdtempSync(join(tmpdir(), 'fix-answers-'));
    mkdirSync(join(d, 'zforge-work', 'review'), { recursive: true });
    writeFileSync(join(d, 'outside'), '{"x":1}');
    return d;
  };
  const file = (d: string): string => join(d, 'zforge-work', 'review', 'answers.json');
  it('is read only as a small regular file with one link in real folders', () => {
    const d = dir();
    expect(fixAnswers(d, 100)).toBeNull();
    writeFileSync(file(d), '{"a":1}');
    expect(fixAnswers(d, 100)).toBe('{"a":1}');
    expect(fixAnswers(d, 3)).toBeNull();
    linkSync(file(d), join(d, 'second'));
    expect(fixAnswers(d, 100)).toBeNull();
    rmSync(file(d));
    symlinkSync(join(d, 'outside'), file(d));
    expect(fixAnswers(d, 100)).toBeNull();
    for (const sub of ['zforge-work/review', 'zforge-work']) {
      const e = dir();
      const real = join(e, 'real');
      renameSync(join(e, sub), real);
      symlinkSync(real, join(e, sub));
      writeFileSync(join(e, 'zforge-work', 'review', 'answers.json'), '{}');
      expect(fixAnswers(e, 100), sub).toBeNull();
    }
  });
});
