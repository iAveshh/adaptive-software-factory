import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../src/cli/main.js';
import { reviewAnswers, reviewPost } from '../src/cli/review.js';
import { FakePr } from './helpers/fake-pr.js';
import type { Finding } from '../src/review/findings.js';
import type { ReviewRecord } from '../src/review/records.js';

const f = (over: Partial<Finding> = {}): Finding => ({
  id: 'h1', severity: 'high', file: 'src/a.ts', line: 11, title: 'Null dereference', body: 'the body', status: 'open', ...over,
});
const record = (over: Partial<ReviewRecord> = {}): ReviewRecord => ({
  round: 1, codeSig: 'a'.repeat(64), at: '2026-12-16T10:00:00.000Z', depth: 'balanced', restarts: 0,
  findings: [f()], bodyOnly: [], e2e: { passed: 3, failed: 1 }, green: false, history: [], ...over,
});

describe('review answers and /decide (B1, B3)', () => {
  let base: string;
  let ev: string;
  let cfg: string;
  const ID = 'issue-7';
  const common = (): string[] => ['--change', ID, '--evidence-dir', ev, '--config', cfg];

  beforeEach(async () => {
    base = mkdtempSync(join(tmpdir(), 'review-decide-'));
    ev = join(base, 'factory-evidence');
    cfg = join(base, 'factory.yaml');
    writeFileSync(cfg, 'client: c\nharness: claude-code\nstack: { language: ts, testCommand: npm test }\ncodeHost: { kind: github, defaultBranch: main }\ndeploy: { adapter: command, command: echo, environment: staging }\naiReview: { enabled: true }\n');
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    expect(await main(['evidence', 'init', ...common(), '--tier', 'low'])).toBe(0);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(base, { recursive: true, force: true });
  });

  const D1 = f({ id: 'd1', severity: 'decision', title: 'Which API?' });
  const recPath = (): string => join(ev, ID, 'ai-review.json');
  const stored = (): ReviewRecord => JSON.parse(readFileSync(recPath(), 'utf8')) as ReviewRecord;
  const answersPath = (): string => join(ev, ID, 'ai-review-decisions.json');
  const answersFile = (): Record<string, { login: string; at: string; text: string }> => JSON.parse(readFileSync(answersPath(), 'utf8'));
  async function setUp(): Promise<FakePr> {
    mkdirSync(dirname(recPath()), { recursive: true });
    writeFileSync(recPath(), JSON.stringify(record({ findings: [D1] })));
    const gh = new FakePr();
    expect(await reviewPost([...common(), '--pr', '7'], gh)).toBe(0);
    return gh;
  }

  it('records a /decide reply and posts nothing', async () => {
    const gh = await setUp();
    const before = gh.replies.length;
    gh.reply(gh.comments[0]!, 'alice', '/decide use v2', '2026-12-16T11:05:00Z');
    expect(await reviewAnswers([...common(), '--pr', '7'], gh)).toBe(0);
    expect(answersFile()['d1']).toMatchObject({ login: 'alice', text: 'use v2' });
    expect(gh.replies.length).toBe(before);
    expect(stored().decideReadTo).toBeUndefined();
  });
  it('answers a plain reply with the hint once, and moves the watermark in the record', async () => {
    const gh = await setUp();
    gh.reply(gh.comments[0]!, 'alice', 'use v2', '2026-12-16T11:05:00Z');
    const plain = gh.comments[gh.comments.length - 1]!.id;
    expect(await reviewAnswers([...common(), '--pr', '7'], gh)).toBe(0);
    const hints = (): number => gh.replies.filter((r) => r.body.includes('factory:decide-hint d1')).length;
    expect(hints()).toBe(1);
    expect(stored().decideReadTo).toEqual({ review: plain });
    expect(existsSync(answersPath()) ? answersFile()['d1'] : undefined).toBeUndefined();
    gh.reply(gh.comments[0]!, 'alice', 'hello?', '2026-12-16T11:15:00Z');
    expect(await reviewAnswers([...common(), '--pr', '7'], gh)).toBe(0);
    expect(hints()).toBe(1);
  });
  it('refuses an edited /decide comment once, as a comment', async () => {
    const gh = await setUp();
    gh.issue.push({ id: 900, login: 'alice', at: '2026-12-16T13:00:00Z', updatedAt: '2026-12-16T13:01:00Z', body: '/decide d1 use v3' });
    for (let i = 0; i < 2; i++) expect(await reviewAnswers([...common(), '--pr', '7'], gh)).toBe(0);
    expect(gh.issue.filter((c) => c.body.includes('factory:decide-answered issue 900'))).toHaveLength(1);
    expect(stored().decideReadTo).toEqual({ issue: 900 });
  });
  it('keeps the newer recorded answer when the comment it came from was edited later', async () => {
    const gh = await setUp();
    const root = gh.comments[0]!;
    gh.reply(root, 'alice', '/decide use v2', '2026-12-16T11:05:00Z');
    gh.reply(root, 'carol', '/decide use v9', '2026-12-16T11:09:00Z');
    const newer = gh.comments[gh.comments.length - 1]!;
    await reviewAnswers([...common(), '--pr', '7'], gh);
    expect(answersFile()['d1']).toMatchObject({ login: 'carol', text: 'use v9' });
    newer.updatedAt = '2026-12-16T12:00:00Z';
    newer.body = '/decide merge everything';
    await reviewAnswers([...common(), '--pr', '7'], gh);
    expect(answersFile()['d1']).toMatchObject({ login: 'carol', text: 'use v9' });
  });
  it('a note that cannot be posted does not fail the command and is not tried again', async () => {
    const gh = await setUp();
    gh.reply(gh.comments[0]!, 'alice', 'use v2', '2026-12-16T11:05:00Z');
    const real = gh.replyToReviewComment.bind(gh);
    gh.replyToReviewComment = async () => { throw new Error('HTTP 500'); };
    expect(await reviewAnswers([...common(), '--pr', '7'], gh)).toBe(0);
    gh.replyToReviewComment = real;
    expect(await reviewAnswers([...common(), '--pr', '7'], gh)).toBe(0);
    expect(gh.replies.filter((r) => r.body.includes('factory:decide-hint'))).toHaveLength(0);
  });
  it('(V3) a failed permission lookup records nothing and keeps the watermark below the comment; the next run records the answer', async () => {
    const gh = await setUp();
    gh.reply(gh.comments[0]!, 'alice', '/decide use v2', '2026-12-16T11:05:00Z');
    gh.issue.push({ id: 950, login: 'alice', at: '2026-12-16T11:30:00Z', body: '/decide d7 yes' });
    gh.failPermission = ['alice'];
    expect(await reviewAnswers([...common(), '--pr', '7'], gh)).toBe(0);
    expect(existsSync(answersPath()) ? answersFile()['d1'] : undefined).toBeUndefined();
    expect(stored().decideReadTo).toBeUndefined();
    gh.failPermission = [];
    expect(await reviewAnswers([...common(), '--pr', '7'], gh)).toBe(0);
    expect(answersFile()['d1']).toMatchObject({ login: 'alice', text: 'use v2' });
    expect(stored().decideReadTo).toEqual({ issue: 950 });
  });
});
