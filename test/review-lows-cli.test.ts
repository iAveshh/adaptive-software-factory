import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../src/cli/main.js';
import { reviewAnswers } from '../src/cli/review.js';
import type { IssueComment, ReviewClient } from '../src/github/client.js';
import type { Finding } from '../src/review/findings.js';
import type { Replies, ReviewRecord } from '../src/review/records.js';

const SIG = 'a'.repeat(64);
const FP = 'src/a.ts\u0000Rename tmp';
const DIFF = ['diff --git a/src/a.ts b/src/a.ts', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -10,2 +10,4 @@', ' x', '+y', '+z', ' w', ''].join('\n');
const low = (over: Partial<Finding> = {}): Finding => ({
  id: 'l1', severity: 'low', file: 'src/a.ts', line: 11, title: 'Rename tmp', body: 'b', status: 'open', raisedRound: 1, ...over,
});
const rec = (over: Partial<ReviewRecord> = {}): ReviewRecord => ({
  round: 1, codeSig: SIG, at: '2026-12-20T09:00:00.000Z', depth: 'balanced', restarts: 0, findings: [low()], bodyOnly: [],
  e2e: { passed: 0, failed: 0 }, green: false,
  history: [{ round: 1, codeSig: SIG, at: '2026-12-20T09:00:00.000Z', open: [FP], serious: [], counts: { high: 0, medium: 0, low: 1, decision: 0 } }],
  ...over,
});
const R: Replies = { l1: { text: 'tmp is the name the spec uses', at: '2026-12-20T09:30:00.000Z' } };
const c = (id: number, login: string, body: string): IssueComment => ({ id, login, at: '2026-12-20T10:00:00Z', updatedAt: '2026-12-20T10:00:00Z', url: `https://github.com/o/r/pull/7#issuecomment-${id}`, body });

class Gh {
  posted: string[] = [];
  constructor(public comments: IssueComment[]) {}
  async permissionStrict(l: string): Promise<string | null> { return ({ alice: 'write', bob: 'read' } as Record<string, string>)[l] ?? null; }
  async issueComments(): Promise<IssueComment[]> { return this.comments; }
  async postComment(_pr: number, body: string): Promise<number> { this.posted.push(body); return 900 + this.posted.length; }
}
const client = (g: Gh): ReviewClient => g as unknown as ReviewClient;

describe('a builder reply closes its low (CLI)', () => {
  let base: string;
  let ev: string;
  let cfg: string;
  let n = 0;
  const ID = 'issue-7';
  const common = (): string[] => ['--change', ID, '--evidence-dir', ev, '--config', cfg];
  const path = (name: string): string => join(ev, ID, name);
  const write = (r: ReviewRecord): void => { mkdirSync(dirname(path('ai-review.json')), { recursive: true }); writeFileSync(path('ai-review.json'), JSON.stringify(r)); };
  const read = (): ReviewRecord => JSON.parse(readFileSync(path('ai-review.json'), 'utf8')) as ReviewRecord;
  const printed = (): string => (process.stdout.write as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((x) => String(x[0])).join('');
  const writeReplies = (r: Replies): void => writeFileSync(path('ai-review-replies.json'), JSON.stringify(r));
  const file = (name: string, content: unknown): string => {
    const p = join(base, 'in', `${n++}-${name}`);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content));
    return p;
  };

  beforeEach(async () => {
    base = mkdtempSync(join(tmpdir(), 'review-lows-'));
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

  it('review answers closes a replied low, writes the record and says so once', async () => {
    write(rec());
    writeReplies(R);
    const g = new Gh([]);
    expect(await reviewAnswers([...common(), '--pr', '7'], client(g))).toBe(0);
    expect(read().findings[0]).toMatchObject({ id: 'l1', status: 'accepted', closedBy: 'reply', closedRound: 1 });
    expect(read().green).toBe(true);
    expect(printed()).toContain('lows: 1 closed by a builder reply\n');
    expect(printed()).toContain('no decisions to read\n');
    const after = readFileSync(path('ai-review.json'), 'utf8');
    expect(await reviewAnswers([...common(), '--pr', '7'], client(g))).toBe(0);
    expect(readFileSync(path('ai-review.json'), 'utf8')).toBe(after);
    expect(printed().split('lows: ').length - 1).toBe(1);
  });
  it('review answers writes nothing when no low has a reply', async () => {
    write(rec());
    const before = readFileSync(path('ai-review.json'), 'utf8');
    expect(await reviewAnswers([...common(), '--pr', '7'], client(new Gh([])))).toBe(0);
    expect(readFileSync(path('ai-review.json'), 'utf8')).toBe(before);
    expect(printed()).not.toContain('lows: ');
  });
  it('a /dismiss of a low the reply already closed is refused as closed', async () => {
    write(rec());
    writeReplies(R);
    const g = new Gh([c(501, 'alice', '/dismiss l1 not needed')]);
    expect(await reviewAnswers([...common(), '--pr', '7'], client(g))).toBe(0);
    expect(read().findings[0]!.closedBy).toBe('reply');
    expect(g.posted[0]).toContain('finding `l1` is already closed.');
  });
  it('review replies records no reply for a factory-computed id, and one already in the replies record closes nothing (A4)', async () => {
    write(rec({ findings: [low({ id: 'e2e-none-ran', title: 'No end-to-end check ran' }), low()] }));
    expect(await main(['review', 'replies', ...common(), '--from', file('replies.json', { 'e2e-none-ran': 'not needed here', l1: 'tmp is the name the spec uses' })])).toBe(0);
    expect(Object.keys(JSON.parse(readFileSync(path('ai-review-replies.json'), 'utf8')) as Replies)).toEqual(['l1']);
    writeReplies({ ...R, 'e2e-none-ran': { text: 'not needed here', at: '2026-12-20T09:30:00.000Z' } });
    expect(await reviewAnswers([...common(), '--pr', '7'], client(new Gh([])))).toBe(0);
    expect(read().findings.map((f) => [f.id, f.status])).toEqual([['e2e-none-ran', 'open'], ['l1', 'accepted']]);
    expect(read().green).toBe(false);
    expect(printed()).toContain('lows: 1 closed by a builder reply\n');
  });
  it('review record holds a replied low closed even when review answers did not run first', async () => {
    write(rec());
    writeReplies(R);
    expect(await main(['review', 'record', ...common(), '--findings', file('findings.json', [{ id: 'l1', severity: 'medium', file: 'src/a.ts', line: 11, title: 'Rename tmp', body: 'now worse', status: 'open' }]),
      '--e2e', file('e2e.json', { passed: 0, failed: 0 }), '--diff', file('diff', DIFF), '--changed-files', file('changed', 'src/a.ts\n'), '--code', 'b'.repeat(64)])).toBe(0);
    const r = read();
    expect(r.round).toBe(2);
    expect([...r.findings, ...r.bodyOnly].find((f) => f.id === 'l1')).toMatchObject({ severity: 'low', status: 'accepted', closedBy: 'reply', closedRound: 1 });
    expect(r.green).toBe(true);
  });
  it('review replies keeps a reply only for a low that is open in the latest record', async () => {
    write(rec({ round: 2, findings: [low({ status: 'fixed', closedRound: 2, closedBy: 'fix' }), low({ id: 'l2', title: 'Other nit' })] }));
    expect(await main(['review', 'replies', ...common(), '--from', file('replies.json', { l1: 'stale', l2: 'kept on purpose' })])).toBe(0);
    expect(Object.keys(JSON.parse(readFileSync(path('ai-review-replies.json'), 'utf8')) as Replies)).toEqual(['l2']);
    expect(printed()).toContain('replies: 1 recorded, 1 ignored\n');
  });
  it('a reply to a low that was fixed does not close it when the reviewer reopens it later', async () => {
    write(rec({ round: 2, findings: [low({ status: 'fixed', closedRound: 2, closedBy: 'fix' })] }));
    expect(await main(['review', 'replies', ...common(), '--from', file('replies.json', { l1: 'old text' })])).toBe(0);
    write(rec({ round: 3, at: '2026-12-20T11:00:00.000Z', findings: [low()] }));
    expect(await reviewAnswers([...common(), '--pr', '7'], client(new Gh([])))).toBe(0);
    expect(read().findings[0]).toMatchObject({ id: 'l1', status: 'open' });
    expect(read().green).toBe(false);
  });
  it('a reply left over from before the latest record does not close its low', async () => {
    write(rec({ round: 3, at: '2026-12-20T11:00:00.000Z' }));
    writeReplies(R);
    expect(await reviewAnswers([...common(), '--pr', '7'], client(new Gh([])))).toBe(0);
    expect(read().findings[0]).toMatchObject({ status: 'open' });
  });
  it('review answers records when the low was closed (closedAt), later than the reply', async () => {
    write(rec());
    writeReplies(R);
    const before = Date.now();
    expect(await reviewAnswers([...common(), '--pr', '7'], client(new Gh([])))).toBe(0);
    const at = read().findings[0]!.closedAt!;
    expect(Date.parse(at)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(at)).toBeGreaterThan(Date.parse(R['l1']!.at));
  });
  it('review record says which entries it put aside, once, on stderr', async () => {
    write(rec({ findings: [low({ status: 'accepted', closedRound: 1, closedBy: 'reply' })], green: true }));
    writeReplies(R);
    expect(await main(['review', 'record', ...common(), '--findings', file('findings.json', [{ id: 'l1', severity: 'high', file: 'src/a.ts', line: 11, title: 'Rename tmp', body: 'again', status: 'open' }]),
      '--e2e', file('e2e.json', { passed: 0, failed: 0 }), '--diff', file('diff', DIFF), '--changed-files', file('changed', 'src/a.ts\n'), '--code', 'b'.repeat(64)])).toBe(0);
    const err = (process.stderr.write as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((x) => String(x[0])).join('');
    expect(err.split('put aside (closed by a person or a reply, cannot be reopened): l1\n').length - 1).toBe(1);
  });
});
