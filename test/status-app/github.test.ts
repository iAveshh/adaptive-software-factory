import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createReadClient, GithubReadError, type Fetch } from '../../src/status-app/github.js';
import { resolveRepo, resolveToken } from '../../src/status-app/env.js';

type Call = { url: string; init: { headers: Record<string, string> } };
type Reply = { status: number; headers?: Record<string, string>; body?: unknown };

function stub(replies: Reply[]): { fetch: Fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: Fetch = async (url, init) => {
    calls.push({ url, init });
    const r = replies[calls.length - 1];
    const h = r.headers ?? {};
    return { status: r.status, headers: { get: (n) => h[n.toLowerCase()] ?? null }, json: async () => r.body };
  };
  return { fetch, calls };
}

afterEach(() => vi.useRealTimers());

describe('read client', () => {
  it('sends only GET with the token and an ETag on repeat', async () => {
    const firstBody = [{ number: 1 }];
    const { fetch, calls } = stub([
      { status: 200, headers: { etag: '"a"' }, body: firstBody },
      { status: 304, headers: { etag: '"a"' } },
    ]);
    const c = createReadClient({ token: 'tok_secret', fetch });
    const r1 = await c.get('/repos/o/r/pulls');
    const r2 = await c.get('/repos/o/r/pulls');
    expect(calls.map((x) => (x.init as { method?: string }).method ?? 'GET')).toEqual(['GET', 'GET']);
    expect(calls[0].url).toBe('https://api.github.com/repos/o/r/pulls');
    expect(calls[0].init.headers.Authorization).toBe('Bearer tok_secret');
    expect(calls[0].init.headers['If-None-Match']).toBeUndefined();
    expect(calls[1].init.headers['If-None-Match']).toBe('"a"');
    expect(r1).toMatchObject({ status: 200, changed: true });
    expect(r2).toMatchObject({ status: 304, changed: false });
    expect(r2.data).toEqual(firstBody);
  });

  it('has no way to send another method', () => {
    const c = createReadClient({ token: 't', fetch: stub([]).fetch });
    expect(Object.keys(c).sort()).toEqual(['get', 'getAll', 'rateLimited']);
    expect(readFileSync('src/status-app/github.ts', 'utf8')).not.toMatch(/method\s*:/);
  });

  it('follows Link rel="next" pages', async () => {
    const page = (n: number) => Array.from({ length: n }, (_, i) => i);
    const { fetch, calls } = stub([
      { status: 200, headers: { link: '<https://api.github.com/x?page=2>; rel="next", <https://api.github.com/x?page=3>; rel="last"' }, body: page(100) },
      { status: 200, headers: { link: '<https://api.github.com/x?page=1>; rel="prev", <https://api.github.com/x?page=3>; rel="next"' }, body: page(100) },
      { status: 200, headers: { link: '<https://api.github.com/x?page=2>; rel="prev"' }, body: page(7) },
    ]);
    const c = createReadClient({ token: 't', fetch });
    expect((await c.getAll('/x')).length).toBe(207);
    expect(calls.map((x) => x.url)).toEqual([
      'https://api.github.com/x?per_page=100',
      'https://api.github.com/x?page=2',
      'https://api.github.com/x?page=3',
    ]);
  });

  it('caches each page by URL and serves 304 pages from cache', async () => {
    const link = { link: '<https://api.github.com/x?page=2>; rel="next"' };
    const { fetch, calls } = stub([
      { status: 200, headers: { etag: '"p1"', ...link }, body: [1] },
      { status: 200, headers: { etag: '"p2"' }, body: [2] },
      { status: 304 },
      { status: 304 },
    ]);
    const c = createReadClient({ token: 't', fetch });
    expect(await c.getAll('/x')).toEqual([1, 2]);
    expect(await c.getAll('/x')).toEqual([1, 2]);
    expect(calls[2].init.headers['If-None-Match']).toBe('"p1"');
    expect(calls[3].init.headers['If-None-Match']).toBe('"p2"');
  });

  it('keeps the token out of errors', async () => {
    const { fetch } = stub([{ status: 401, body: { message: 'Bad credentials tok_secret' } }]);
    const c = createReadClient({ token: 'tok_secret', fetch });
    const err = await c.get('/x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GithubReadError);
    expect((err as GithubReadError).status).toBe(401);
    expect((err as Error).message).not.toContain('tok_secret');
  });

  it('reports a rate limit until the reset time', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1797289000_000);
    const { fetch } = stub([{ status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1797290000' } }]);
    const c = createReadClient({ token: 't', fetch });
    expect(c.rateLimited()).toBeNull();
    await expect(c.get('/x')).rejects.toThrow(GithubReadError);
    expect(c.rateLimited()).toEqual({ until: 1797290000_000 });
    vi.setSystemTime(1797290001_000);
    expect(c.rateLimited()).toBeNull();
  });

  it('treats a secondary rate limit as a rate limit: by retry-after, or by the message when there is none', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1797289000_000);
    const { fetch } = stub([
      { status: 403, headers: { 'retry-after': '30' }, body: { message: 'You have exceeded a secondary rate limit.' } },
      { status: 429, body: { message: 'You have exceeded a secondary rate limit. Please wait.' } },
      { status: 403, body: { message: 'Resource not accessible by integration' } },
    ]);
    const c = createReadClient({ token: 't', fetch });
    const first = await c.get('/x').catch((e: unknown) => e);
    expect(first).toBeInstanceOf(GithubReadError);
    expect((first as Error).message).toMatch(/rate limit/i);
    expect((first as Error).message).not.toContain('exceeded');
    expect(c.rateLimited()).toEqual({ until: 1797289030_000 });
    vi.setSystemTime(1797289031_000);
    expect(c.rateLimited()).toBeNull();
    const second = await c.get('/y').catch((e: unknown) => e);
    expect((second as Error).message).toMatch(/rate limit/i);
    expect(c.rateLimited()).toEqual({ until: 1797289031_000 + 60_000 });
    vi.setSystemTime(1797289031_000 + 61_000);
    const plain = await c.get('/z').catch((e: unknown) => e);
    expect((plain as GithubReadError).status).toBe(403);
    expect((plain as Error).message).not.toMatch(/rate limit/i);
    expect(c.rateLimited()).toBeNull();
  });

  it('never sends the token to another host', async () => {
    const { fetch, calls } = stub([
      { status: 200, headers: { link: '<https://evil.example/x>; rel="next"' }, body: [1] },
    ]);
    const c = createReadClient({ token: 'tok_secret', fetch });
    const err = await c.getAll('/x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GithubReadError);
    expect((err as GithubReadError).status).toBe(0);
    expect(calls.map((x) => x.url)).toEqual(['https://api.github.com/x?per_page=100']);
    for (const url of ['https://evil.example/x', 'https://api.github.com.evil.example/x']) {
      await expect(c.get(url)).rejects.toMatchObject({ status: 0 });
      await expect(c.getAll(url)).rejects.toMatchObject({ status: 0 });
    }
    expect(calls).toHaveLength(1);
  });

  it('throws a GithubReadError when getAll gets a non-array body', async () => {
    const { fetch } = stub([{ status: 200, body: { message: 'x' } }]);
    const c = createReadClient({ token: 't', fetch });
    await expect(c.getAll('/x')).rejects.toThrow(GithubReadError);
  });

  it('rejects a 304 it has no cached body for', async () => {
    const { fetch } = stub([{ status: 304 }]);
    const c = createReadClient({ token: 't', fetch });
    await expect(c.get('/x')).rejects.toThrow(GithubReadError);
  });
});

describe('resolveToken', () => {
  const ok = (stdout: string) => async () => ({ stdout, exitCode: 0 });
  const fail = async () => ({ stdout: '', exitCode: 1 });
  it('prefers GH_TOKEN, then GITHUB_TOKEN, then gh auth token', async () => {
    expect(await resolveToken({ GH_TOKEN: 'a', GITHUB_TOKEN: 'b' }, fail)).toBe('a');
    expect(await resolveToken({ GITHUB_TOKEN: 'b' }, fail)).toBe('b');
    const run = vi.fn(ok('c\n'));
    expect(await resolveToken({}, run)).toBe('c');
    expect(run).toHaveBeenCalledWith('gh', ['auth', 'token']);
  });
  it('throws when there is no login', async () => {
    await expect(resolveToken({}, fail)).rejects.toThrow('no GitHub login: set GH_TOKEN or run gh auth login');
    await expect(resolveToken({}, ok('  \n'))).rejects.toThrow('no GitHub login');
  });
});

describe('resolveRepo', () => {
  it('resolves the repository from --repo or the origin URL', () => {
    expect(resolveRepo(['--repo', 'a/b'], null)).toBe('a/b');
    expect(resolveRepo([], 'git@github.com:iAveshh/factory-trial-pastebin.git')).toBe('iAveshh/factory-trial-pastebin');
    expect(resolveRepo([], 'https://github.com/o/r')).toBe('o/r');
    expect(resolveRepo([], 'https://github.com/o/r.git\n')).toBe('o/r');
    expect(() => resolveRepo([], 'https://gitlab.com/a/b')).toThrow();
    expect(() => resolveRepo([], null)).toThrow();
    for (const bad of ['foo', 'a/b/c', 'a/', '/b', 'a b/c', 'a/b;rm']) expect(() => resolveRepo(['--repo', bad], null)).toThrow();
  });
});
