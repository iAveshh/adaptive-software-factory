// `zforge stale-labels`: who may vouch for a stamp, and whose removal comment counts. The step: workflow-exec-pipeline-stale.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { staleLabelsCmd } from '../src/cli/stale-labels.js';

const AFTER = 'a'.repeat(40);
const BLOB = 'b'.repeat(40);
const STAMP = `<!-- zforge:stamped spec=${BLOB} plan=none -->`;
const comment = (login: string, body: string): unknown => ({ body, user: { login }, created_at: '2026-01-01T00:00:00Z' });

const stale = async (comments: unknown[], o: { pushed?: string; committed?: string; tip?: string; events?: unknown[] } = {}): Promise<{ out: string; posted: string[] }> => {
  const posted: string[] = [];
  let out = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((s) => { out += String(s); return true; });
  const run = async (_c: string, args: string[]): Promise<{ stdout: string; exitCode: number }> => {
    const k = args.join(' ');
    if (k.startsWith('pr comment')) posted.push(args[args.indexOf('--body') + 1]!);
    const stdout = k.includes('/events') ? JSON.stringify([o.events ?? [{ event: 'labeled', label: { name: 'zforge:spec-approved' }, actor: { login: 'alice' }, created_at: '2026-01-03T00:00:00Z' }]])
      : k.includes('/comments') ? JSON.stringify([comments])
      : k.includes('--json labels') ? '{"labels":[{"name":"zforge:local"}]}'
      : k.includes('/commits?') ? JSON.stringify([{ commit: { committer: { date: o.committed ?? '2026-01-01T00:00:00Z' } } }])
      : k.includes('/contents/') ? JSON.stringify({ sha: k.includes('ref=zforge/') ? (o.tip ?? BLOB) : BLOB }) : '';
    return { stdout, exitCode: 0 };
  };
  const event = join(mkdtempSync(join(tmpdir(), 'stale-')), 'event.json');
  writeFileSync(event, JSON.stringify({ pull_request: { updated_at: o.pushed ?? '2026-01-02T00:00:00Z' } }));
  await staleLabelsCmd(['spec'], run, { GITHUB_REPOSITORY: 'o/r', ZFORGE_PR: '5', ZFORGE_CHANGE_ID: 'issue-1', AFTER_SHA: AFTER, GITHUB_EVENT_PATH: event });
  vi.restoreAllMocks();
  return { out, posted };
};

describe('stale-labels', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  it("a stamp counts only from zforge's own comment; a person cannot vouch for a document", async () => {
    expect((await stale([comment('github-actions[bot]', STAMP)])).out).toBe('');
    expect((await stale([comment('mallory', STAMP)])).out).toBe('spec\n');
  });
  it('keeps only a label set after the push and after the commit, on the document the branch still holds, stamped before', async () => {
    const ok = [comment('github-actions[bot]', STAMP)];
    for (const o of [{ pushed: '2026-01-03T00:00:00Z' }, { committed: '2026-01-04T00:00:00Z' }, { tip: 'c'.repeat(40) }]) {
      expect((await stale(ok, o)).out, JSON.stringify(o)).toBe('spec\n');
    }
    expect((await stale([comment('github-actions[bot]', STAMP.replace(BLOB, 'c'.repeat(40)))])).out).toBe('spec\n');
  });
  it('says nothing when no approval label was on', async () => {
    expect((await stale([], { events: [] })).posted).toEqual([]);
  });
  it("a person's copy of the removal marker does not silence the comment", async () => {
    const r = await stale([comment('mallory', `<!-- zforge:approval-removed ${AFTER} -->`)]);
    expect(r.posted).toHaveLength(1);
    expect((await stale([comment('github-actions[bot]', `<!-- zforge:approval-removed ${AFTER} -->`)])).posted).toEqual([]);
  });
});
