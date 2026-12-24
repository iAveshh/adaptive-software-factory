import { request } from 'node:http';
import { describe, expect, it } from 'vitest';
import { defaultAppName, manifestOf, registerApp, type RegistrationDeps } from '../src/member/app-registration.js';

const PEM = '-----BEGIN RSA PRIVATE KEY-----\nSECRETSECRETSECRET\n-----END RSA PRIVATE KEY-----\n';
const MADE = { id: 7, slug: 'zforge-acme-1', client_id: 'Iv23liAbCdEf', pem: PEM, html_url: 'https://github.com/apps/zforge-acme-1', client_secret: 'CLIENTSECRET', webhook_secret: null, owner: { login: 'acme' } };
const ME = { owner: 'acme', organisation: false, name: 'zforge-acme' };

interface Run {
  /** The local page's address. */
  url: URL;
  result: ReturnType<typeof registerApp>;
  calls: { url: string; init: RequestInit | undefined }[];
  said: string[];
}

async function begin(o: { answer?: () => Promise<Response> | Response; app?: typeof ME; deps?: Partial<RegistrationDeps> } = {}): Promise<Run> {
  const calls: Run['calls'] = [];
  const said: string[] = [];
  let opened!: (url: string) => void;
  const page = new Promise<string>((resolve) => (opened = resolve));
  const answer = o.answer ?? (() => new Response(JSON.stringify(MADE), { status: 201 }));
  const result = registerApp(o.app ?? ME, {
    fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return answer();
    }) as typeof fetch,
    open: (url) => opened(url),
    say: (line) => void said.push(line),
    ...o.deps,
  });
  // A rejection before the test looks is no unhandled one.
  result.catch(() => {});
  return { url: new URL(await page), result, calls, said };
}

const unescape = (s: string): string => s.replace(/&#(\d+);/g, (_m, n: string) => String.fromCharCode(Number(n)));

async function form(run: Run): Promise<{ action: URL; manifest: Record<string, unknown>; html: string; headers: Headers }> {
  const r = await fetch(run.url);
  expect(r.status).toBe(200);
  const html = await r.text();
  const action = new URL(unescape(/action="([^"]*)"/.exec(html)![1]!));
  const manifest = JSON.parse(unescape(/name="manifest" value="([^"]*)"/.exec(html)![1]!)) as Record<string, unknown>;
  return { action, manifest, html, headers: r.headers };
}

const created = (run: Run, code: string, state: string | null): Promise<Response> => {
  const to = new URL('/created', run.url);
  to.searchParams.set('code', code);
  if (state !== null) to.searchParams.set('state', state);
  return fetch(to);
};
const stateOf = async (run: Run): Promise<string> => (await form(run)).action.searchParams.get('state')!;

/** The server is gone. */
const closed = (run: Run): Promise<void> => expect(fetch(run.url)).rejects.toThrow();

describe('the manifest and the name', () => {
  it('asks for exactly the three rights, private, with no webhook and no events', () => {
    expect(manifestOf({ name: 'zforge-acme', redirectUrl: 'http://127.0.0.1:1/created' })).toEqual({
      name: 'zforge-acme',
      url: 'https://github.com/iAveshh/zenith-forge',
      redirect_url: 'http://127.0.0.1:1/created',
      public: false,
      default_permissions: { pull_requests: 'write', issues: 'write', contents: 'read' },
      default_events: [],
    });
  });

  it('the default name is zforge-<owner>, at most 34 characters', () => {
    expect(defaultAppName('acme')).toBe('zforge-acme');
    expect(defaultAppName('a'.repeat(40))).toBe(`zforge-${'a'.repeat(27)}`);
    expect(defaultAppName(`${'a'.repeat(26)}-bcd`)).toBe(`zforge-${'a'.repeat(26)}`);
  });
});

describe('registerApp', () => {
  it('serves the form, takes the answer and gives what GitHub made, reading only what it needs', async () => {
    const run = await begin();
    expect(run.url.hostname).toBe('127.0.0.1');
    expect(run.url.pathname).toMatch(/^\/[0-9a-f]{64}$/);
    const f = await form(run);
    expect(f.action.origin + f.action.pathname).toBe('https://github.com/settings/apps/new');
    expect(f.action.searchParams.get('state')).toMatch(/^[0-9a-f]{64}$/);
    expect(f.manifest).toEqual(manifestOf({ name: 'zforge-acme', redirectUrl: `${run.url.origin}/created` }));
    expect(f.html).toContain('method="post"');
    expect(f.headers.get('cache-control')).toBe('no-store');
    expect(f.headers.get('content-security-policy')).toContain('form-action https://github.com');
    expect(f.headers.get('content-security-policy')).toContain("default-src 'none'");
    const r = await created(run, 'abc_-123', f.action.searchParams.get('state'));
    expect(r.status).toBe(200);
    expect(await r.text()).not.toContain('SECRET');
    await expect(run.result).resolves.toEqual({ slug: 'zforge-acme-1', clientId: 'Iv23liAbCdEf', pem: PEM, owner: 'acme', settingsUrl: 'https://github.com/settings/apps/zforge-acme-1' });
    expect(run.calls.map((c) => [c.init?.method, c.url])).toEqual([['POST', 'https://api.github.com/app-manifests/abc_-123/conversions']]);
    expect(run.said.join('\n')).not.toContain('SECRET');
    expect(run.said.join('\n')).toContain(run.url.href);
    await closed(run);
  });

  it('an organisation posts to its own address, and its settings page is the organisation\'s', async () => {
    const run = await begin({ app: { ...ME, organisation: true } });
    const f = await form(run);
    expect(f.action.origin + f.action.pathname).toBe('https://github.com/organizations/acme/settings/apps/new');
    await created(run, 'c', f.action.searchParams.get('state'));
    await expect(run.result).resolves.toMatchObject({ settingsUrl: 'https://github.com/organizations/acme/settings/apps/zforge-acme-1' });
  });

  it('escapes the name on the page', async () => {
    const name = '"><script>x</script>&\'';
    const run = await begin({ app: { ...ME, name } });
    const f = await form(run);
    expect(f.html).not.toContain('<script');
    expect(f.manifest['name']).toBe(name);
    await created(run, 'c', f.action.searchParams.get('state'));
    await run.result;
  });

  it('a wrong or missing state answers 400 and calls nothing; the right one still works', async () => {
    const run = await begin();
    const state = await stateOf(run);
    for (const wrong of [null, '', 'x', `${state.slice(0, -1)}${state.endsWith('0') ? '1' : '0'}`, `${state}0`]) {
      expect((await created(run, 'c', wrong)).status, String(wrong)).toBe(400);
    }
    expect(run.calls).toEqual([]);
    expect((await created(run, 'c', state)).status).toBe(200);
    await run.result;
  });

  it('another Host is refused', async () => {
    const run = await begin();
    const state = await stateOf(run);
    const get = (path: string, host: string): Promise<number> => new Promise((resolve, reject) => {
      request({ host: '127.0.0.1', port: run.url.port, path, headers: { host } }, (r) => { r.resume(); resolve(r.statusCode!); }).on('error', reject).end();
    });
    for (const host of [`localhost:${run.url.port}`, 'evil.example', '127.0.0.1']) {
      expect(await get(run.url.pathname, host), host).toBe(400);
      expect(await get(`/created?code=c&state=${state}`, host), host).toBe(400);
    }
    expect(run.calls).toEqual([]);
    await created(run, 'c', state);
    await run.result;
  });

  it('other paths are not found', async () => {
    const run = await begin();
    const state = await stateOf(run);
    expect((await fetch(new URL('/', run.url))).status).toBe(404);
    expect((await fetch(run.url, { method: 'POST' })).status).toBe(404);
    await created(run, 'c', state);
    await run.result;
  });

  it('a code of another shape is refused and not used', async () => {
    const run = await begin();
    const state = await stateOf(run);
    for (const code of ['', '../x', 'a b', 'a/b', 'x'.repeat(101)]) expect((await created(run, code, state)).status, code).toBe(400);
    expect(run.calls).toEqual([]);
    await created(run, 'x'.repeat(100), state);
    await run.result;
  });

  it('a second answer is refused while the first one is used', async () => {
    let answer!: (r: Response) => void;
    let asked!: () => void;
    const fetched = new Promise<void>((resolve) => (asked = resolve));
    const run = await begin({ answer: () => new Promise<Response>((resolve) => { answer = resolve; asked(); }) });
    const state = await stateOf(run);
    const first = created(run, 'one', state);
    await fetched;
    expect((await created(run, 'two', state)).status).toBe(400);
    answer(new Response(JSON.stringify(MADE), { status: 201 }));
    expect((await first).status).toBe(200);
    await run.result;
    expect(run.calls).toHaveLength(1);
  });

  it('the abort signal rejects and closes the server', async () => {
    const stop = new AbortController();
    const run = await begin({ deps: { signal: stop.signal } });
    await form(run);
    stop.abort();
    await expect(run.result).rejects.toThrow(/nothing was changed/);
    await closed(run);
  });

  it('an already aborted signal opens nothing', async () => {
    const opened: string[] = [];
    await expect(registerApp(ME, { fetch, open: (u) => void opened.push(u), say: () => {}, signal: AbortSignal.abort() })).rejects.toThrow(/nothing was changed/);
    expect(opened).toEqual([]);
  });

  it('the timeout rejects and closes the server', async () => {
    const run = await begin({ deps: { timeoutMs: 50 } });
    await expect(run.result).rejects.toThrow(/nothing was changed/);
    await closed(run);
  });

  it('a target that cannot be read answers 400, and the page still works', async () => {
    const run = await begin();
    const status = await new Promise<number>((resolve, reject) => {
      request({ host: '127.0.0.1', port: run.url.port, path: '//' }, (r) => { r.resume(); resolve(r.statusCode!); }).on('error', reject).end();
    });
    expect(status).toBe(400);
    await created(run, 'c', await stateOf(run));
    await run.result;
  });

  /** An answer of GitHub that the test gives when it wants to. */
  function held() {
    let asked!: () => void;
    const fetched = new Promise<void>((resolve) => (asked = resolve));
    let give!: () => void;
    const answer = (): Promise<Response> => new Promise<Response>((resolve) => { give = () => resolve(new Response(JSON.stringify(MADE), { status: 201 })); asked(); });
    return { answer, fetched, give: () => give() };
  }

  it('the key is kept when the browser goes away while GitHub is asked', async () => {
    const h = held();
    const run = await begin({ answer: h.answer, deps: { timeoutMs: 3_000 } });
    const state = await stateOf(run);
    const browser = request({ host: '127.0.0.1', port: run.url.port, path: `/created?code=c&state=${state}` });
    browser.on('error', () => {});
    browser.end();
    await h.fetched;
    browser.destroy();
    await new Promise((resolve) => setTimeout(resolve, 100));
    h.give();
    await expect(run.result).resolves.toMatchObject({ pem: PEM });
    await closed(run);
  });

  it('once the code is there the wait for the page is over', async () => {
    const h = held();
    const run = await begin({ answer: h.answer, deps: { timeoutMs: 300 } });
    const page = created(run, 'c', await stateOf(run));
    await h.fetched;
    await new Promise((resolve) => setTimeout(resolve, 500));
    h.give();
    await expect(run.result).resolves.toMatchObject({ pem: PEM });
    expect((await page).status).toBe(200);
  });

  it('stopped after the code is there, it says that the App was made and where to delete it', async () => {
    const stop = new AbortController();
    const h = held();
    const run = await begin({ answer: h.answer, deps: { signal: stop.signal } });
    const page = created(run, 'c', await stateOf(run)).catch(() => {});
    await h.fetched;
    stop.abort();
    const why = await run.result.then(() => '', (e: Error) => e.message);
    expect(why).toContain('made the App zforge-acme');
    expect(why).toContain('https://github.com/settings/apps');
    expect(why).not.toContain('nothing was changed');
    await page;
  });

  it.each([
    ['a refusal', () => new Response(`{"message":"BODY ${'SECRET'}"}`, { status: 422 })],
    ['no JSON', () => new Response('BODY SECRET', { status: 201 })],
    ['no key', () => new Response(JSON.stringify({ ...MADE, pem: 'BODY SECRET' }), { status: 201 })],
    ['a slug of another shape', () => new Response(JSON.stringify({ ...MADE, slug: 'BODY SECRET' }), { status: 201 })],
    ['no owner', () => new Response(JSON.stringify({ ...MADE, owner: { login: 'BODY SECRET' } }), { status: 201 })],
    ['a failed request', () => Promise.reject(new Error('BODY SECRET'))],
  ])('%s rejects without the answer, and closes the server', async (_name, answer) => {
    const run = await begin({ answer: answer as () => Promise<Response> });
    const r = await created(run, 'c', await stateOf(run));
    const shown = await r.text();
    const why = await run.result.then(() => '', (e: Error) => `${e.message} ${String(e.cause ?? '')}`);
    expect(why).toContain('https://github.com/settings/apps');
    for (const text of [why, shown, run.said.join()]) expect(text).not.toMatch(/SECRET|BODY/);
    await closed(run);
  });
});
