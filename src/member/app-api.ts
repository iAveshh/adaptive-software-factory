// The calls that zforge makes as the GitHub App itself, with a short token signed with the App's key. An error holds
// GitHub's status and nothing of its answer, the key or the token.
import { createSign } from 'node:crypto';
import { LOGIN } from './app-registration.js';

const ASK_MS = 30_000;

/** A JSON web token of the App: nine minutes, started a minute back for a clock that is off. */
export function appJwt(clientId: string, pem: string, now: Date): string {
  const part = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');
  const t = Math.floor(now.getTime() / 1000);
  const signed = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iat: t - 60, exp: t + 9 * 60, iss: clientId })}`;
  return `${signed}.${createSign('RSA-SHA256').update(signed).sign(pem, 'base64url')}`;
}

async function get(path: string, clientId: string, pem: string, f: typeof fetch): Promise<Response> {
  return f(`https://api.github.com${path}`, {
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${appJwt(clientId, pem, new Date())}`, 'user-agent': 'zforge', 'x-github-api-version': '2022-11-28' },
    signal: AbortSignal.timeout(ASK_MS),
  });
}

const answered = (r: Response): Error => new Error(`GitHub answered ${r.status}`);

/** The App that this key and client id belong to. */
export async function appOf(clientId: string, pem: string, f: typeof fetch): Promise<{ slug: string; htmlUrl: string; owner: string }> {
  const r = await get('/app', clientId, pem, f);
  if (r.status !== 200) throw answered(r);
  const { slug, html_url: htmlUrl, owner } = (await r.json()) as { slug?: unknown; html_url?: unknown; owner?: { login?: unknown } | null };
  const login = owner?.login;
  if (typeof slug !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,33})$/.test(slug) || typeof htmlUrl !== 'string') throw new Error('GitHub answered without the name of the App');
  if (typeof login !== 'string' || !LOGIN.test(login)) throw new Error('GitHub answered without the account of the App');
  return { slug, htmlUrl, owner: login };
}

/** Whether the App is installed on the repository. */
export async function installedOn(repo: string, clientId: string, pem: string, f: typeof fetch): Promise<boolean> {
  const r = await get(`/repos/${repo}/installation`, clientId, pem, f);
  if (r.status === 404) return false;
  if (r.status !== 200) throw answered(r);
  return true;
}
