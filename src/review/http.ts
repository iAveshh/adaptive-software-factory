import { spawn as nodeSpawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import type { ZforgeConfig } from '../config/schema.js';
import { minimalEnv } from '../cli/run-tests.js';
import { scrubSecrets } from '../evidence/scrub.js';

/**
 * The reviewer's only ways to reach the app zforge started (`zforge review http` and `review screenshot`). The
 * reviewer gets no raw curl or browser: a prefix rule cannot hold those to one host, and the reviewer's environment
 * holds the agent credential. Every URL here is the `aiReview.e2e.ready` origin plus a path, checked again after joining.
 */

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

export const BODY_CAP = 64 * 1024;
export const HTTP_TIMEOUT_MS = 30_000;
export const SCREENSHOT_TIMEOUT_MS = 120_000;

/** A request the reviewer may not make (exit 2). */
export class ReviewHttpRefused extends Error {}

/**
 * The origin of `aiReview.e2e.ready`, when `aiReview.e2e.use` includes `need`. Only `http://localhost` and
 * `http://127.0.0.1` (any port) count, as validate-config requires.
 */
export function reviewOrigin(cfg: ZforgeConfig, need: 'api' | 'browser'): string {
  const e2e = cfg.aiReview.e2e;
  if (e2e === undefined || e2e.ready === undefined) throw new ReviewHttpRefused('aiReview.e2e.ready is not configured');
  if (!e2e.use.includes(need)) throw new ReviewHttpRefused(`aiReview.e2e.use does not include ${need}`);
  let u: URL;
  try {
    u = new URL(e2e.ready);
  } catch {
    throw new ReviewHttpRefused('aiReview.e2e.ready is not a URL');
  }
  if (u.protocol !== 'http:' || (u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') || u.username !== '' || u.password !== '') {
    throw new ReviewHttpRefused('aiReview.e2e.ready must be an http://localhost or http://127.0.0.1 URL');
  }
  return u.origin;
}

/** The URL for `path` on `origin`; refused unless the path starts with one `/` and the joined URL keeps the origin. */
export function reviewUrl(path: string, origin: string): string {
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\') || /[\u0000- \u007f]/.test(path)) {
    throw new ReviewHttpRefused(`the path must start with a single "/" and hold no spaces, control characters or backslashes: ${JSON.stringify(path)}`);
  }
  let u: URL;
  try {
    u = new URL(path, origin);
  } catch {
    throw new ReviewHttpRefused(`not a valid path: ${JSON.stringify(path)}`);
  }
  if (u.origin !== origin || u.username !== '' || u.password !== '') throw new ReviewHttpRefused(`the path leaves ${origin}: ${JSON.stringify(path)}`);
  return u.href;
}

/** One `Name: value` request header. Host, and headers that change the connection or the target, are refused. */
export function parseHeader(h: string): [string, string] {
  const i = h.indexOf(':');
  const name = i < 0 ? '' : h.slice(0, i).trim();
  const value = i < 0 ? '' : h.slice(i + 1).trim();
  if (!/^[A-Za-z0-9-]{1,64}$/.test(name) || /[\r\n\u0000]/.test(value)) throw new ReviewHttpRefused(`invalid header ${JSON.stringify(h)}`);
  if (/^(host|connection|proxy-.*|transfer-encoding|content-length|upgrade|te|trailer|keep-alive)$/i.test(name)) {
    throw new ReviewHttpRefused(`header ${name} is not allowed`);
  }
  return [name, value];
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: Uint8Array; redirect: 'manual'; signal: AbortSignal }) => Promise<Response>;

/** The body of `res` as text, at most BODY_CAP bytes of it. */
export async function readCapped(res: Response): Promise<{ body: string; cut: boolean }> {
  if (res.body === null) return { body: '', cut: false };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  let cut = false;
  for (;;) {
    const r = await reader.read();
    if (r.done) break;
    chunks.push(r.value);
    n += r.value.byteLength;
    if (n > BODY_CAP) {
      cut = true;
      await reader.cancel();
      break;
    }
  }
  return { body: Buffer.concat(chunks).subarray(0, BODY_CAP).toString('utf8'), cut };
}

/**
 * Sends one request and returns the response as text: the status line, the headers (set-cookie values hidden), a blank
 * line and up to BODY_CAP bytes of body, scrubbed of `secrets`. Redirects are never followed (the Location is shown).
 */
export async function httpRequest(o: {
  method: HttpMethod; url: string; headers: [string, string][]; body?: Uint8Array; secrets: string[];
  fetchImpl?: FetchLike; timeoutMs?: number;
}): Promise<string> {
  const f: FetchLike = o.fetchImpl ?? ((url, init) => fetch(url, init as RequestInit));
  const headers: Record<string, string> = {};
  for (const [k, v] of o.headers) headers[k] = v;
  const res = await f(o.url, {
    method: o.method, headers, ...(o.body === undefined ? {} : { body: o.body }), redirect: 'manual',
    signal: AbortSignal.timeout(o.timeoutMs ?? HTTP_TIMEOUT_MS),
  });
  const lines = [`HTTP ${res.status} ${res.statusText}`.trimEnd()];
  res.headers.forEach((value, name) => {
    lines.push(`${name}: ${name.toLowerCase() === 'set-cookie' ? '[value hidden]' : value}`);
  });
  const { body, cut } = o.method === 'HEAD' ? { body: '', cut: false } : await readCapped(res);
  const text = `${lines.join('\n')}\n\n${body}${cut ? `\n[body cut at ${BODY_CAP} bytes]` : ''}\n`;
  return scrubSecrets(text, o.secrets);
}

/**
 * True when `text` holds a secret value, as is or percent-decoded, or cannot be percent-decoded (a malformed escape
 * could hide one from the check). The wrappers refuse such a request before it goes out: a prompt-injected reviewer
 * must not send the credential even to the app.
 */
export function holdsSecret(text: string, secrets: string[]): boolean {
  let decoded: string;
  try {
    decoded = decodeURIComponent(text);
  } catch {
    return true;
  }
  return secrets.some((v) => v !== '' && (text.includes(v) || decoded.includes(v)));
}

/** Where screenshot `n` is saved, relative to the repository root. */
export function screenshotPath(n: number): string {
  return `zforge-work/e2e/review-e2e-${n}.png`;
}

/**
 * The browser's route guard: a request or navigation may go out only to `origin` (data:, blob: of the origin and
 * about: stay in the page), and a redirect response (`status` 3xx) is let through only when its `location`, resolved
 * against `url`, stays on the origin too. Self-contained (no outside names): its source is embedded in SCREENSHOT_SCRIPT.
 */
export function hopAllowed(url: string, origin: string, status?: number, location?: string): boolean {
  const ok = (target: string, base?: string): boolean => {
    let u;
    try {
      u = base === undefined ? new URL(target) : new URL(target, base);
    } catch {
      return false;
    }
    if (u.protocol === 'data:' || u.protocol === 'about:') return true;
    return u.origin === origin;
  };
  if (!ok(url)) return false;
  if (status !== undefined && status >= 300 && status < 400 && location !== undefined) return ok(location, url);
  return true;
}

/** Whether a request to `url` may go out (hopAllowed without a response). */
export function routeAllowed(url: string, origin: string): boolean {
  return hopAllowed(url, origin);
}

/**
 * The screenshot driver, run as `node -e` with argv [playwright dir, url, origin, out, proxy?]. It loads Playwright from the
 * trusted install outside the repository, aborts every request and navigation that leaves the origin and every redirect
 * whose Location leaves it (service workers blocked, so none bypasses the route), and saves a full-page screenshot.
 * UNVERIFIED(cc-pw-websocket): WebSocket connections are not covered by `context.route`. With `proxy` (network limits:
 * ZFORGE_REVIEW_PROXY, the port whose list is empty) the browser's own connections, WebSocket included (seen offline
 * 2026-12-21 with Playwright 1.63.0 and 1.65.2: ws and wss of a page and of a worker arrive as CONNECT), go through it;
 * loopback stays direct. The WebRTC switch is Chromium's and was not tried.
 */
export const SCREENSHOT_SCRIPT = `"use strict";
const [dir, url, origin, out, proxy] = process.argv.slice(1);
const hopAllowed = ${hopAllowed.toString()};
const { chromium } = require(dir);
(async () => {
  const browser = await chromium.launch(proxy ? { proxy: { server: proxy, bypass: "localhost,127.0.0.1" }, args: ["--force-webrtc-ip-handling-policy=disable_non_proxied_udp"] } : undefined);
  try {
    const context = await browser.newContext({ serviceWorkers: "block" });
    await context.route("**/*", async (route) => {
      const u = route.request().url();
      if (!hopAllowed(u, origin)) return route.abort();
      // Fetched here without following redirects, so an off-origin Location is refused before the browser sees it.
      const res = await route.fetch({ maxRedirects: 0 });
      if (!hopAllowed(u, origin, res.status(), res.headers()["location"])) return route.abort();
      return route.fulfill({ response: res });
    });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: "load", timeout: 60000 });
    await page.screenshot({ path: out, fullPage: true });
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error(String((e && e.message) || e)); process.exit(1); });
`;

/** The driver's argv: this node, the script, then the Playwright dir, the URL, the origin, the output path and, when set, the proxy. */
export function screenshotArgv(o: { url: string; origin: string; n: number; playwrightDir: string; node?: string; proxy?: string | undefined }): { command: string; args: string[] } {
  if (!Number.isInteger(o.n) || o.n < 1 || o.n > 99) throw new ReviewHttpRefused('the screenshot number must be 1 to 99');
  return { command: o.node ?? process.execPath, args: ['-e', SCREENSHOT_SCRIPT, o.playwrightDir, o.url, o.origin, screenshotPath(o.n), ...(o.proxy === undefined ? [] : [o.proxy])] };
}

export type SpawnLike = (command: string, args: string[], opts: { cwd: string; env: Record<string, string>; stdio: ['ignore', 'pipe', 'pipe']; shell: false }) => {
  stdout: NodeJS.ReadableStream | null; stderr: NodeJS.ReadableStream | null;
  on(event: 'close', cb: (code: number | null) => void): unknown; on(event: 'error', cb: (e: Error) => void): unknown;
  kill(signal?: NodeJS.Signals): unknown;
};

/**
 * Runs the screenshot driver (argv, no shell) with a minimal environment: no token or key reaches it. Resolves to the
 * exit code and the scrubbed, capped output. ZFORGE_REVIEW_PROXY (set by the trusted step with the network limit) must be
 * http://127.0.0.1:<port>, else nothing runs.
 */
export function runScreenshot(o: { url: string; origin: string; n: number; playwrightDir: string; cwd: string; secrets: string[]; spawnImpl?: SpawnLike; parentEnv?: NodeJS.ProcessEnv; timeoutMs?: number }): Promise<{ exitCode: number | null; output: string }> {
  const parent = o.parentEnv ?? process.env;
  const proxy = parent['ZFORGE_REVIEW_PROXY'] || undefined;
  if (proxy !== undefined && !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(proxy)) throw new ReviewHttpRefused('ZFORGE_REVIEW_PROXY must be http://127.0.0.1:<port>');
  const { command, args } = screenshotArgv({ ...o, proxy });
  const env: Record<string, string> = { ...minimalEnv(parent['HOME'] ?? tmpdir(), parent), TMPDIR: tmpdir() };
  // The trusted PATH, never the reviewer's stack PATH (package and tool folders).
  if (parent['ZFORGE_TRUSTED_PATH']) env['PATH'] = parent['ZFORGE_TRUSTED_PATH'];
  if (parent['PLAYWRIGHT_BROWSERS_PATH']) env['PLAYWRIGHT_BROWSERS_PATH'] = parent['PLAYWRIGHT_BROWSERS_PATH'];
  const sp = o.spawnImpl ?? (nodeSpawn as unknown as SpawnLike);
  return new Promise((resolve) => {
    const child = sp(command, args, { cwd: o.cwd, env, stdio: ['ignore', 'pipe', 'pipe'], shell: false });
    let out = '';
    const add = (d: Buffer | string): void => { if (out.length < BODY_CAP) out += String(d); };
    child.stdout?.on('data', add);
    child.stderr?.on('data', add);
    const timer = setTimeout(() => child.kill('SIGKILL'), o.timeoutMs ?? SCREENSHOT_TIMEOUT_MS);
    child.on('error', (e) => { clearTimeout(timer); resolve({ exitCode: null, output: scrubSecrets(e.message, o.secrets) }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ exitCode: code, output: scrubSecrets(out.slice(0, BODY_CAP), o.secrets) }); });
  });
}
