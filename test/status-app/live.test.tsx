// @vitest-environment jsdom
/**
 * The card over the real server and store (GitHub reads faked): what a person sees after the tool that opened it,
 * without the pull request changing.
 */
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PullSummary } from '../../src/status-app/change.js';
import type { ReadClient } from '../../src/status-app/github.js';
import { createStatusServer } from '../../src/status-app/server.js';
import { createStore, type PollResult } from '../../src/status-app/store.js';
import { initialFrom, type Bridge } from '../../src/status-app/view/bridge.js';
import { mount } from '../../src/status-app/view/main.js';
import { aiChange, NOW, REPO, reviewText } from './view-fixtures.js';

const cfg = { reviewers: [], deploy: { approval: 'environment' }, gates: {}, aiReview: { enabled: true } } as never;
const pull: PullSummary = {
  number: 33, title: 'Change 33', html_url: `https://github.com/${REPO}/pull/33`, head: { ref: 'zforge/issue-33', sha: 's', repo: { full_name: REPO } }, base: { repo: { full_name: REPO } },
  updated_at: '2026-12-14T11:00:00Z', created_at: '2026-12-14T10:00:00Z', merged_at: null, state: 'open',
};
const client: ReadClient = {
  async get<T>(path: string) {
    const data = path === '/user' ? { login: 'me' } : path === `/repos/${REPO}` ? { default_branch: 'main' } : path.includes('/branches/') ? { commit: { sha: 'h' } } : {};
    return { status: 200 as const, data: data as T, changed: true };
  },
  async getAll<T>() {
    return [pull] as unknown as T[];
  },
  rateLimited: () => null,
};

let root: HTMLElement;
let stop: (() => void)[] = [];
const q = (sel: string) => [...root.querySelectorAll<HTMLElement>(sel)];
/** Lets the in-memory transport and the render run, with no time passing for the card. */
const settle = async () => {
  for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(0);
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  root = document.createElement('div');
  document.body.append(root);
});
afterEach(async () => {
  for (const s of stop.splice(0)) s();
  root.remove();
  await vi.advanceTimersByTimeAsync(100);
  vi.useRealTimers();
});

/** The card opened by `tool`, polling the same server. */
async function openCard(tool: 'zforge_overview' | 'zforge_in_flight') {
  const store = createStore({
    client, repo: REPO,
    deps: {
      readChange: async () => ({ view: aiChange(33), reviewText: reviewText() }),
      readClosed: async () => ({ changes: [], leftOut: 0 }),
      readConfig: async () => cfg,
      readProgress: () => [],
    },
  });
  const server = createStatusServer({ store, viewHtml: '' });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  const mcp = new Client({ name: 'test', version: '1.0.0' });
  await mcp.connect(ct);
  const call = async (name: string, args: Record<string, unknown> = {}) =>
    (await mcp.callTool({ name, arguments: args })) as unknown as Parameters<typeof initialFrom>[0];
  const answer = await call(tool);
  const polls: PollResult[] = [];
  const bridge: Bridge = {
    initial: async () => initialFrom(answer),
    poll: async (cursor, o) => {
      const p = (await call('zforge_poll', { cursor, ...o })).structuredContent as unknown as PollResult;
      polls.push(p);
      return p;
    },
    openLink: async () => true,
    theme: () => 'dark',
    onTheme: () => undefined,
  };
  stop.push(mount(root, bridge), () => store.stop());
  await settle();
  return { answer, polls };
}

const TITLE = 'Expiry limit: spec says 30 days, config allows 90';

describe('the card over the real server', () => {
  it("the board's decision call-out has its question at once, though the pull request did not change", async () => {
    const { answer, polls } = await openCard('zforge_overview');
    expect(JSON.stringify(answer)).not.toContain(TITLE);
    expect(polls[0]?.changed).toEqual([]);
    expect(q('[data-decision="33"] .attn-t')[0]?.textContent).toBe(TITLE);
    // Asked once: the next poll has no texts.
    await vi.advanceTimersByTimeAsync(5000);
    await settle();
    expect(polls.at(-1)?.reviewText).toEqual({});
    expect(q('[data-decision="33"] .attn-t')[0]?.textContent).toBe(TITLE);
  });

  it('a finding has its title in a chip opened on the in-flight screen', async () => {
    const { answer } = await openCard('zforge_in_flight');
    expect(JSON.stringify(answer)).not.toContain(TITLE);
    q('.chip')[0]!.click();
    await settle();
    expect(q('[data-item="d1"] .body')[0]?.textContent).toBe(TITLE);
  });
});
