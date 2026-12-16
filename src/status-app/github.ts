export type Fetch = (
  url: string,
  init: { headers: Record<string, string> },
) => Promise<{ status: number; headers: { get(n: string): string | null }; json(): Promise<unknown> }>;

export interface ReadClient {
  get<T>(path: string): Promise<{ status: 200 | 304; data: T; changed: boolean }>;
  /** Every item of a paginated list, following Link rel="next". */
  getAll<T>(path: string): Promise<T[]>;
  /** Set while GitHub's rate limit is exhausted: `until` is the reset time in epoch milliseconds. */
  rateLimited(): { until: number } | null;
}

/** A failed GitHub read. The message carries the status and path only, never the token or the response body. */
export class GithubReadError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'GithubReadError';
  }
}

/** A read refused because GitHub's rate limit is spent (as the client marks it, or as GitHub says). */
export const isRateLimitError = (c: ReadClient, e: GithubReadError): boolean =>
  (e.status === 403 || e.status === 429) && (c.rateLimited() !== null || /rate limit/i.test(e.message));

/** A failed fetch (Node's fetch rejects with TypeError('fetch failed') and the socket error as its cause) or an aborted one; not any other TypeError. */
export const isNetworkError = (e: unknown): boolean => {
  const x = e as { name?: string; message?: string; cause?: unknown } | null;
  if (x?.name === 'AbortError') return true;
  return e instanceof TypeError && (x?.message === 'fetch failed' || x?.cause !== undefined);
};

/** How long to wait after a secondary rate limit that names no retry-after time (GitHub asks for at least a minute). */
const SECONDARY_WAIT_MS = 60_000;

interface Cached {
  etag: string;
  data: unknown;
  next: string | null;
}

const nextLink = (link: string | null): string | null => {
  for (const part of (link ?? '').split(',')) {
    const m = part.match(/<([^>]+)>\s*;\s*rel="next"/);
    if (m) return m[1];
  }
  return null;
};

export function createReadClient(opts: { token: string; fetch?: Fetch; base?: string }): ReadClient {
  const doFetch: Fetch = opts.fetch ?? ((url, init) => fetch(url, init));
  const base = opts.base ?? 'https://api.github.com';
  const cache = new Map<string, Cached>();
  let limitedUntil: number | null = null;

  async function page(url: string): Promise<{ status: 200 | 304; data: unknown; next: string | null }> {
    if (url !== base && !url.startsWith(base + '/')) {
      throw new GithubReadError(0, 'refusing to send the GitHub token to another host');
    }
    const cached = cache.get(url);
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${opts.token}`,
      'User-Agent': 'factory-status-app',
    };
    if (cached) headers['If-None-Match'] = cached.etag;
    const res = await doFetch(url, { headers });
    const path = url.startsWith(base) ? url.slice(base.length) : url;
    if (res.status === 304 && cached) return { status: 304, data: cached.data, next: cached.next };
    if (res.status === 200) {
      const data = await res.json();
      const next = nextLink(res.headers.get('link'));
      const etag = res.headers.get('etag');
      if (etag) cache.set(url, { etag, data, next });
      return { status: 200, data, next };
    }
    if ((res.status === 403 || res.status === 429) && res.headers.get('x-ratelimit-remaining') === '0') {
      const reset = Number(res.headers.get('x-ratelimit-reset'));
      if (Number.isFinite(reset) && reset > 0) limitedUntil = reset * 1000;
      throw new GithubReadError(res.status, `GitHub rate limit reached reading ${path}`);
    }
    if (res.status === 403 || res.status === 429) {
      // GitHub's secondary rate limit: a retry-after header, or only its message. The body is read for that test only
      // and never put in the error.
      const retry = Number(res.headers.get('retry-after'));
      const body = (await res.json().catch(() => null)) as { message?: unknown } | null;
      if (res.headers.get('retry-after') !== null || (typeof body?.message === 'string' && /secondary rate limit/i.test(body.message))) {
        limitedUntil = Date.now() + (Number.isFinite(retry) && retry > 0 ? retry * 1000 : SECONDARY_WAIT_MS);
        throw new GithubReadError(res.status, `GitHub secondary rate limit reached reading ${path}`);
      }
    }
    throw new GithubReadError(res.status, `GitHub read of ${path} failed with status ${res.status}`);
  }

  const absolute = (path: string): string => (/^https?:\/\//.test(path) ? path : base + path);

  return {
    async get<T>(path: string) {
      const r = await page(absolute(path));
      return { status: r.status, data: r.data as T, changed: r.status === 200 };
    },
    async getAll<T>(path: string) {
      const first = absolute(path);
      let url: string | null = first + (first.includes('?') ? '&' : '?') + 'per_page=100';
      const items: T[] = [];
      while (url) {
        const r = await page(url);
        if (!Array.isArray(r.data)) throw new GithubReadError(0, `GitHub list read of ${path} did not return an array`);
        items.push(...(r.data as T[]));
        url = r.next;
      }
      return items;
    },
    rateLimited() {
      if (limitedUntil !== null && Date.now() >= limitedUntil) limitedUntil = null;
      return limitedUntil === null ? null : { until: limitedUntil };
    },
  };
}
