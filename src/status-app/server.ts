import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { McpServer, type CallToolResult } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { ChangeView } from './change.js';
import type { createStore, PollResult, Snapshot } from './store.js';
import { changeText, inFlightText, overviewText, waitingText } from './text.js';
import { inFlightOrder, waitingFor } from './waiting.js';

export const VIEW_URI = 'ui://zforge-status/view.html';

type Store = ReturnType<typeof createStore>;

const PAUSED_TEXT = 'Cannot reach GitHub right now; updates are paused and will retry.';

const result = (text: string, structuredContent?: Record<string, unknown>): CallToolResult => ({
  content: [{ type: 'text', text }],
  ...(structuredContent === undefined ? {} : { structuredContent }),
});

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** Why nothing could be loaded, as one line; null when a snapshot is available. */
function failure(store: Store, s: { error: string | null; paused: boolean }): string | null {
  if (store.snapshot() !== null) return null;
  if (s.error) return oneLine(s.error);
  return PAUSED_TEXT;
}

/** Starts (or joins) the live loop, then returns the snapshot and the cursor the view continues from. */
async function live(store: Store): Promise<{ snapshot: Snapshot; cursor: number } | { text: string }> {
  const p = await store.poll(null);
  const s = store.snapshot();
  if (s === null) return { text: failure(store, p) ?? PAUSED_TEXT };
  return { snapshot: s, cursor: p.cursor };
}

/** The snapshot's status fields, for screens that carry their own list instead of the whole snapshot. */
const status = (s: Snapshot) => ({ repo: s.repo, login: s.login, reviewers: s.reviewers, updatedAt: s.updatedAt, paused: s.paused, error: s.error });

/** Counts only: the poll's agent lines must never reach text the model may read. */
function pollText(p: PollResult): string {
  const parts = [`${p.changed.length} changed, ${p.removed.length} removed`];
  if (p.paused) parts.push('updates paused');
  if (p.error) parts.push(oneLine(p.error));
  return parts.join('; ');
}

export function createStatusServer(o: { store: Store; viewHtml: string }): McpServer {
  const { store, viewHtml } = o;
  const server = new McpServer({ name: 'zforge-status', version: '1.0.0' });
  const ui = (visibility: ('model' | 'app')[]) => ({ ui: { resourceUri: VIEW_URI, visibility } });

  registerAppResource(server, 'Zforge status view', VIEW_URI, { description: 'Cards for the zforge status tools.', mimeType: RESOURCE_MIME_TYPE }, async () => ({
    contents: [{ uri: VIEW_URI, mimeType: RESOURCE_MIME_TYPE, text: viewHtml }],
  }));

  registerAppTool(
    server,
    'zforge_overview',
    {
      title: 'Zforge overview',
      description: 'zforge at a glance: the last 14 days of figures, then every open change and where it stands.',
      _meta: ui(['model', 'app']),
    },
    async () => {
      const l = await live(store);
      if ('text' in l) return result(l.text);
      return result(overviewText(l.snapshot), { screen: 'board', snapshot: l.snapshot, cursor: l.cursor });
    },
  );

  registerAppTool(
    server,
    'zforge_in_flight',
    {
      title: 'Zforge changes in flight',
      description: 'Every open zforge change: yours and waiting on you first, then other waiting and failed changes, then those an agent is working on, longest first.',
      _meta: ui(['model', 'app']),
    },
    async () => {
      const l = await live(store);
      if ('text' in l) return result(l.text);
      const s = l.snapshot;
      const list = inFlightOrder(s.open, s.login, s.reviewers, Date.now());
      return result(inFlightText(list), { screen: 'in-flight', list, snapshot: status(s), cursor: l.cursor });
    },
  );

  registerAppTool(
    server,
    'zforge_waiting',
    {
      title: 'Waiting on people',
      description: 'Zforge changes waiting on a person (an approval or a review), yours first.',
      _meta: ui(['model', 'app']),
    },
    async () => {
      const l = await live(store);
      if ('text' in l) return result(l.text);
      const s = l.snapshot;
      const list = waitingFor(s.open, s.login, s.reviewers, Date.now());
      return result(waitingText(list, Date.now(), s.open.filter((c) => c.status === 'limited').length), {
        screen: 'waiting',
        list,
        snapshot: status(s),
        cursor: l.cursor,
      });
    },
  );

  registerAppTool(
    server,
    'zforge_change',
    {
      title: 'Zforge change',
      description: 'One zforge change by pull request number (pr) or change id (id, e.g. issue-15 or a Jira key such as ABC-12): stage, what it waits on, tests, review, cost and link.',
      inputSchema: z.object({
        pr: z.number().int().positive().optional().describe('Pull request number'),
        id: z.string().min(1).optional().describe('Change id, e.g. issue-15 or a Jira key such as ABC-12'),
      }),
      _meta: ui(['model', 'app']),
    },
    async ({ pr, id }) => {
      if (pr === undefined && id === undefined) return result('Give a pull request number (pr) or a change id (id).');
      const c = await live(store);
      if ('text' in c) return result(c.text);
      const change: ChangeView | undefined = c.snapshot.open.find((v) => (pr !== undefined ? v.pr === pr : v.id === id));
      if (change === undefined) return result(pr !== undefined ? `No open zforge change #${pr}` : `No open zforge change ${id}`);
      return result(changeText(change), { screen: 'change', change, cursor: null });
    },
  );

  registerAppTool(
    server,
    'zforge_poll',
    {
      title: 'Poll zforge status',
      description: 'For the status view: what changed since the cursor, a new cursor, and the latest line of each running local agent.',
      inputSchema: z.object({
        cursor: z.number().int().nonnegative().nullable(),
        merged: z.boolean().optional().describe('Send the merged changes even when they did not change'),
        reviewText: z.boolean().optional().describe('Send the review text of every open change, changed or not'),
      }),
      _meta: ui(['app']),
    },
    async ({ cursor, merged, reviewText }) => {
      const p = await store.poll(cursor, { merged, reviewText });
      return result(pollText(p), p as unknown as Record<string, unknown>);
    },
  );

  return server;
}
