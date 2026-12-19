import type { FetchLike } from '../../src/jira/client.js';

/** One canned answer: a status and a JSON body, or a thrown error (a lost connection or a timeout). */
export type FakeAnswer = { status: number; body?: unknown; headers?: Record<string, string> } | { throws: string };
export interface FakeCall { method: string; url: string; headers: Record<string, string>; body: unknown }

/**
 * A stand-in for Jira Cloud's REST API: routes are `METHOD path` (path without the query, after /rest/api/3) mapped to
 * a list of answers used in turn (the last one repeats). Every call is recorded.
 */
export function fakeJira(routes: Record<string, FakeAnswer | FakeAnswer[]>): { fetch: FetchLike; calls: FakeCall[] } {
  const calls: FakeCall[] = [];
  const used: Record<string, number> = {};
  const fetch: FetchLike = async (url, init) => {
    calls.push({ method: init.method, url, headers: init.headers, body: init.body === undefined ? undefined : JSON.parse(init.body) });
    const path = new URL(url).pathname.replace(/^.*\/rest\/api\/3/, '');
    const k = `${init.method} ${path}`;
    const list = routes[k];
    if (list === undefined) return answer({ status: 404, body: { errorMessages: ['no route'] } });
    const all = Array.isArray(list) ? list : [list];
    const i = Math.min(used[k] ?? 0, all.length - 1);
    used[k] = (used[k] ?? 0) + 1;
    const a = all[i]!;
    if ('throws' in a) throw new Error(a.throws);
    return answer(a);
  };
  return { fetch, calls };
}

function answer(a: { status: number; body?: unknown; headers?: Record<string, string> }) {
  const h = Object.fromEntries(Object.entries(a.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  return { status: a.status, headers: { get: (n: string) => h[n.toLowerCase()] ?? null }, text: async () => (a.body === undefined ? '' : JSON.stringify(a.body)) };
}

/** A Jira issue as GET /issue/<key> answers it. */
export function jiraIssueBody(o: { key: string; summary?: string; description?: unknown; labels?: string[]; parent?: string; links?: { type: string; key: string; category: string }[]; assignee?: string; reporter?: string; updated?: string; category?: string }) {
  const project = o.key.replace(/-\d+$/, '');
  return {
    key: o.key,
    fields: {
      summary: o.summary ?? 'Show sizes in TB',
      description: o.description ?? null,
      labels: o.labels ?? ['factory'],
      updated: o.updated ?? '2026-12-19T10:00:00.000+0000',
      project: { key: project },
      status: { statusCategory: { key: o.category ?? 'new' } },
      ...(o.parent ? { parent: { key: o.parent } } : {}),
      issuelinks: (o.links ?? []).map((l) => ({ type: { name: l.type }, inwardIssue: { key: l.key, fields: { status: { statusCategory: { key: l.category } } } } })),
      assignee: o.assignee ? { accountId: o.assignee, displayName: 'A' } : null,
      reporter: o.reporter ? { accountId: o.reporter, displayName: 'R' } : null,
    },
  };
}
