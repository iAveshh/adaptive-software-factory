// Registers a GitHub App with GitHub's manifest flow: a page on this computer posts the description of the App to
// GitHub, the person presses "Create" there, and GitHub sends the browser back with a code that gives the App's key.
// The key stays in memory: it is never written to disk or printed, and no error holds a word of GitHub's answer.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';

export interface RegisteredApp { slug: string; clientId: string; pem: string; settingsUrl: string }
export interface RegistrationDeps { fetch: typeof fetch; open(url: string): void; say(line: string): void; timeoutMs?: number; signal?: AbortSignal }

const HOMEPAGE = 'https://github.com/iAveshh/zenith-forge';
/** GitHub's limit for the name of an App. */
export const MAX_APP_NAME = 34;
const CODE = /^[A-Za-z0-9_-]{1,100}$/;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,33})$/;
const CLIENT_ID = /^[A-Za-z0-9._]{5,64}$/;
const WAIT_MS = 10 * 60_000;
const ASK_MS = 30_000;

/** What the App is to be: three rights, private to its owner, and no webhook or events. */
export function manifestOf(o: { name: string; redirectUrl: string }): Record<string, unknown> {
  return {
    name: o.name,
    url: HOMEPAGE,
    redirect_url: o.redirectUrl,
    public: false,
    default_permissions: { pull_requests: 'write', issues: 'write', contents: 'read' },
    default_events: [],
  };
}

export const defaultAppName = (owner: string): string => `zforge-${owner}`.slice(0, MAX_APP_NAME).replace(/-+$/, '');

const escape = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const same = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

function page(res: ServerResponse, status: number, body: string, done?: () => void): void {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; form-action https://github.com; base-uri 'none'; frame-ancestors 'none'",
    connection: 'close',
  });
  res.end(`<!doctype html><meta charset="utf-8"><title>zforge</title>${body}`, done);
}

/** The new App for this code. Only its slug, client id and key are read. */
async function convert(code: string, o: { owner: string; organisation: boolean }, d: RegistrationDeps): Promise<RegisteredApp> {
  const apps = o.organisation ? `https://github.com/organizations/${o.owner}/settings/apps` : 'https://github.com/settings/apps';
  const failed = (why: string): Error => new Error(`GitHub did not hand over the new App (${why}). If it is listed at ${apps}, delete it there, then run this again`);
  let status: number;
  let answer: { slug?: unknown; client_id?: unknown; pem?: unknown };
  try {
    const signals = [AbortSignal.timeout(ASK_MS), ...(d.signal === undefined ? [] : [d.signal])];
    const r = await d.fetch(`https://api.github.com/app-manifests/${code}/conversions`, {
      method: 'POST',
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'zforge', 'x-github-api-version': '2022-11-28' },
      signal: AbortSignal.any(signals),
    });
    status = r.status;
    answer = (status === 201 ? await r.json() : {}) as typeof answer;
  } catch {
    // The cause may quote the answer, which holds the key.
    throw failed('no answer that could be read');
  }
  const { slug, client_id: clientId, pem } = answer ?? {};
  if (status !== 201) throw failed(`answer ${status}`);
  if (typeof slug !== 'string' || !SLUG.test(slug) || typeof clientId !== 'string' || !CLIENT_ID.test(clientId) || typeof pem !== 'string' || !pem.startsWith('-----BEGIN ')) {
    throw failed('an answer of another shape');
  }
  return { slug, clientId, pem, settingsUrl: `${apps}/${slug}` };
}

/**
 * Serves the form on 127.0.0.1 and resolves with the App that GitHub made. One answer is taken, with the `state` that
 * was sent; the server is closed however this ends.
 */
export async function registerApp(o: { owner: string; organisation: boolean; name: string }, d: RegistrationDeps): Promise<RegisteredApp> {
  const stopped = (): Error => new Error('stopped before the App was made: nothing was changed');
  if (d.signal?.aborted === true) throw stopped();
  const state = randomBytes(32).toString('hex');
  const path = `/${randomBytes(32).toString('hex')}`;
  const target = `https://github.com/${o.organisation ? `organizations/${encodeURIComponent(o.owner)}/` : ''}settings/apps/new?state=${state}`;
  let host = '';
  let used = false;
  let end!: (result: RegisteredApp | Error) => void;
  const ended = new Promise<RegisteredApp | Error>((resolve) => (end = resolve));

  const server = createServer((req, res) => {
    if (req.headers.host !== host) return page(res, 400, '<p>Refused.</p>');
    const url = new URL(req.url ?? '/', `http://${host}`);
    if (req.method === 'GET' && url.pathname === path) {
      const manifest = JSON.stringify(manifestOf({ name: o.name, redirectUrl: `http://${host}/created` }));
      return page(res, 200, `<h1>zforge</h1><p>GitHub shows you the App ${escape(o.name)} before it is made.</p>`
        + `<form method="post" action="${escape(target)}"><input type="hidden" name="manifest" value="${escape(manifest)}"><button type="submit">Go to GitHub</button></form>`);
    }
    if (req.method !== 'GET' || url.pathname !== '/created') return page(res, 404, '<p>Not found.</p>');
    const code = url.searchParams.get('code') ?? '';
    if (used || !same(url.searchParams.get('state') ?? '', state) || !CODE.test(code)) return page(res, 400, '<p>Refused.</p>');
    used = true;
    void convert(code, o, d).then(
      (app) => page(res, 200, '<p>The App is made. Go back to your terminal.</p>', () => end(app)),
      (e: Error) => page(res, 502, '<p>That did not work. Your terminal says why.</p>', () => end(e)),
    );
  });

  const stop = (): void => end(stopped());
  const timer = setTimeout(() => end(new Error("no answer from GitHub's page in time: nothing was changed")), d.timeoutMs ?? WAIT_MS);
  d.signal?.addEventListener('abort', stop, { once: true });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    host = `127.0.0.1:${(server.address() as { port: number }).port}`;
    const url = `http://${host}${path}`;
    d.say(`Open this page in your browser, and press the button there and then "Create" on GitHub:\n  ${url}\nCtrl+C stops.`);
    d.open(url);
    const result = await ended;
    if (result instanceof Error) throw result;
    return result;
  } finally {
    clearTimeout(timer);
    d.signal?.removeEventListener('abort', stop);
    server.close();
    server.closeAllConnections();
  }
}
