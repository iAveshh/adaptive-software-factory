// The builder's run is streamed in CI: every reader of its result file reads a stream, and overruling a STOP is a person's act.
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { outputCheck } from '../src/ci/script.js';
import { claudeCodeAdapter } from '../src/harness/claude-code.js';
import { costRecord } from '../src/cli/facts.js';
import { usageLimitCmd } from '../src/cli/usage-limit.js';
import { checkpointStops } from '../src/cli/checkpoint.js';
import { readDismissals } from '../src/review/dismiss.js';
import type { IssueComment, ReviewClient } from '../src/github/client.js';
import type { ReviewRecord } from '../src/review/records.js';
import { RESULT, stream } from './helpers/checkpoint-stream.js';

const FIXTURE = resolve('test/fixtures/zforge.valid.yaml');
const headless = (o: object) => claudeCodeAdapter.headless('p', { advisorEnabled: true, ...o } as never).args;

describe('output format', () => {
  it("the builder's run is streamed in CI and locally; the CI reviewer's is one object", () => {
    for (const o of [{}, { local: true }, { local: true, reviewer: {} }]) {
      expect(headless(o).join(' ')).toContain('--output-format stream-json --verbose');
    }
    expect(headless({ reviewer: {} }).join(' ')).toContain('--output-format json');
  });
});

const good = (out: string): boolean => {
  const dir = mkdtempSync(join(tmpdir(), 'oc-'));
  writeFileSync(join(dir, 'r'), out);
  const r = spawnSync(process.execPath, ['-e', outputCheck(), join(dir, 'r')]);
  rmSync(dir, { recursive: true, force: true });
  return r.status === 0;
};

describe('outputCheck of a stream', () => {
  const retry = JSON.stringify({ type: 'system', subtype: 'api_retry', attempt: 1, error: 'overloaded' });
  const failedTool = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', is_error: true, content: 'x' }] } });
  it('a retried API call and a failed tool call do not fail a run whose result is good', () => {
    expect(good(stream(retry, failedTool))).toBe(true);
  });
  it('the last result line decides', () => {
    expect(good(`${retry}\n${JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: true })}\n`)).toBe(false);
  });
  it('without a result line any error marker is bad, and a Copilot result line has no subtype', () => {
    expect(good(`${retry}\n`)).toBe(false);
    expect(good(`{"type":"error","message":"x"}\n{"type":"result"}\n`)).toBe(false);
    expect(good(RESULT)).toBe(true);
    expect(good('not json')).toBe(false);
  });
});

let dir: string;
const cwd = process.cwd();
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ro-'));
  copyFileSync(FIXTURE, join(dir, 'zforge.yaml'));
  mkdirSync(join(dir, 'zforge-evidence', 'c1'), { recursive: true });
  writeFileSync(join(dir, 'zforge-evidence', 'c1', 'meta.json'), JSON.stringify({ changeId: 'c1', zforgeVersion: '1', harness: 'claude-code', tier: 'low' }));
  process.chdir(dir);
});
afterEach(() => {
  process.chdir(cwd);
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const quiet = (): string[] => {
  const out: string[] = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((s) => (out.push(String(s)), true));
  vi.spyOn(process.stderr, 'write').mockImplementation((s) => (out.push(String(s)), true));
  return out;
};

describe('a large run output', () => {
  const big = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: 'x'.repeat(1024 * 1024) }] } });

  it('cost record reads it and still says what the run did', async () => {
    writeFileSync('run.json', stream(...Array(7).fill(big)));
    const out = quiet();
    expect(await costRecord(['--change', 'c1', '--from', 'run.json', '--stage', 'build'])).toBe(0);
    expect(out.join('')).toContain('agent> turns 2, success');
    expect(out.join('')).not.toContain('xxxxxxxxxx');
    expect(JSON.parse(readFileSync('zforge-evidence/c1/cost.json', 'utf8')).costUsd).toBe(0.5);
  });

  it('usage-limit reads it', async () => {
    writeFileSync('run.json', stream(...Array(7).fill(big)));
    quiet();
    expect(await usageLimitCmd(['--from', 'run.json', '--stage', 'build', '--run-id', '1', '--run-url', 'https://x/1'])).toBe(0);
  });
});

describe('/dismiss stop', () => {
  const STOP = { id: 'pre-done', source: 'reviewer-subagent', summary: 's', at: '2026-01-01T00:00:00.000Z', verdict: 'stop', subject: `code:${'a'.repeat(64)}` };
  const comment = (o: Partial<IssueComment> = {}): IssueComment => ({ id: 1, login: 'alice', body: '/dismiss stop it is a test table', at: '2026-01-02T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z', bot: false, ...o } as IssueComment);
  const gh = (comments: IssueComment[], posted: string[]): ReviewClient => ({
    issueComments: async () => [...comments, ...posted.map((body, i) => ({ id: 100 + i, login: 'github-actions[bot]', body, at: '2026-01-03T00:00:00Z', bot: true }))],
    permissionStrict: async (l: string) => (l === 'alice' ? 'write' : 'read'),
    postComment: async (_: number, b: string) => posted.push(b),
  }) as unknown as ReviewClient;
  const file = 'zforge-evidence/c1/checkpoints.json';
  const stops = (client: ReviewClient, code = 'a') => checkpointStops(['--change', 'c1', '--code', code.repeat(64), '--before', 'done', '--pr', '5', '--repo', 'o/r', '--note-out', 'note'], client);

  it('a person with write access overrules it, for that code, once', async () => {
    writeFileSync(file, JSON.stringify([STOP]));
    const posted: string[] = [];
    quiet();
    expect(await stops(gh([comment()], posted))).toBe(0);
    expect(JSON.parse(readFileSync(file, 'utf8'))[0].overruled).toMatchObject({ login: 'alice', reason: 'it is a test table', comment: 1 });
    expect(posted.join()).toContain('overruled by @alice');
    expect(await stops(gh([comment()], posted))).toBe(0);
    expect(posted).toHaveLength(1);
  });

  for (const [what, c] of [
    ['a person without write access', comment({ login: 'mallory' })],
    ['a bot', comment({ bot: true })],
    ['an edited comment', comment({ updatedAt: '2026-01-02T01:00:00Z' })],
    ['a comment older than the STOP', comment({ at: '2025-12-31T00:00:00Z', updatedAt: '2025-12-31T00:00:00Z' })],
    ['a comment with no reason', comment({ body: '/dismiss stop' })],
    ['a comment whose reason is only invisible characters', comment({ body: '/dismiss stop \u200b\u200b' })],
  ] as const) {
    it(`${what} does not`, async () => {
      writeFileSync(file, JSON.stringify([STOP]));
      quiet();
      expect(await stops(gh([c], []))).toBe(3);
      expect(readFileSync(file, 'utf8')).not.toContain('overruled');
    });
  }

  it('the comment about the STOP is written once', async () => {
    writeFileSync(file, JSON.stringify([STOP]));
    const posted: string[] = [];
    quiet();
    expect(await stops(gh([], posted))).toBe(3);
    posted.push(readFileSync('note', 'utf8'));
    expect(posted[0]).toContain('reviewer said STOP');
    expect(await stops(gh([], posted))).toBe(3);
    expect(readFileSync('note', 'utf8')).toBe('');
  });

  it("is not read as an AI review finding's dismissal", async () => {
    const rec = { findings: [], bodyOnly: [], history: [], at: '2026-01-01T00:00:00Z', round: 1 } as unknown as ReviewRecord;
    const r = await readDismissals(gh([comment()], []), 5, rec, {});
    expect(r.outcomes.map((o) => o.result)).toEqual(['ignored']);
  });
});
