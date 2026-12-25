import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zforgeConfigSchema } from '../src/config/schema.js';
import {
  holdsSecret, hopAllowed, httpRequest, parseHeader, ReviewHttpRefused, reviewOrigin, reviewUrl, routeAllowed, runScreenshot,
  SCREENSHOT_SCRIPT, screenshotArgv, type SpawnLike,
} from '../src/review/http.js';
import { main } from '../src/cli/main.js';
import { reviewHttp, reviewScreenshot } from '../src/cli/review.js';

const base = {
  client: 'c', harness: 'claude-code', stack: { language: 'ts', testCommand: 'npm test' },
  codeHost: { kind: 'github', defaultBranch: 'main' }, deploy: { adapter: 'command', command: 'echo', environment: 'prod' },
};
const cfg = (e2e: unknown) => zforgeConfigSchema.parse({ ...base, aiReview: { enabled: true, e2e } });
const ORIGIN = 'http://localhost:8787';

describe('reviewOrigin', () => {
  it('is the ready origin when use includes what is needed', () => {
    expect(reviewOrigin(cfg({ start: 'x', ready: 'http://localhost:8787/health', use: ['api'] }), 'api')).toBe(ORIGIN);
    expect(reviewOrigin(cfg({ start: 'x', ready: 'http://127.0.0.1:3000/', use: ['browser'] }), 'browser')).toBe('http://127.0.0.1:3000');
  });
  it('refuses without e2e, without the use, or with a ready that is not local http', () => {
    expect(() => reviewOrigin(cfg(undefined), 'api')).toThrow(ReviewHttpRefused);
    expect(() => reviewOrigin(cfg({ start: 'x', ready: 'http://localhost:8787/', use: ['browser'] }), 'api')).toThrow(/use does not include api/);
    expect(() => reviewOrigin(cfg({ start: 'x', ready: 'http://localhost:8787/', use: ['api'] }), 'browser')).toThrow(/browser/);
    expect(() => reviewOrigin(cfg({ start: 'x', ready: 'https://example.com/', use: ['api'] }), 'api')).toThrow(ReviewHttpRefused);
  });
});

describe('reviewUrl', () => {
  it('joins a path to the origin', () => {
    expect(reviewUrl('/api/items?q=1', ORIGIN)).toBe('http://localhost:8787/api/items?q=1');
    expect(reviewUrl('/../../etc', ORIGIN)).toBe('http://localhost:8787/etc');
  });
  it('refuses absolute URLs, protocol-relative paths, backslashes and anything that leaves the origin', () => {
    for (const p of ['http://evil.com/', 'evil.com', '//evil.com/x', '/\\evil.com', '\\\\evil.com', '/a b', '', 'api/x', '@evil.com', '/\t/evil.com']) {
      expect(() => reviewUrl(p, ORIGIN), JSON.stringify(p)).toThrow(ReviewHttpRefused);
    }
    expect(reviewUrl('/%2F%2Fevil.com', ORIGIN)).toBe('http://localhost:8787/%2F%2Fevil.com');
  });
});

describe('parseHeader', () => {
  it('accepts a plain header and refuses Host, connection headers and CRLF', () => {
    expect(parseHeader('Content-Type: application/json')).toEqual(['Content-Type', 'application/json']);
    for (const h of ['Host: evil.com', 'Proxy-Authorization: x', 'Connection: close', 'X: a\r\nHost: evil', 'no colon', 'Bad Name: x'])
      expect(() => parseHeader(h), h).toThrow(ReviewHttpRefused);
  });
});

describe('httpRequest against a local server', () => {
  let server: Server;
  let origin = '';
  const seen: string[] = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      seen.push(`${req.method} ${req.url}`);
      if (req.url === '/redirect') { res.writeHead(302, { Location: 'http://evil.example/steal' }); res.end(); return; }
      if (req.url === '/big') { res.writeHead(200); res.end('x'.repeat(100 * 1024)); return; }
      let body = '';
      req.on('data', (d) => { body += String(d); });
      req.on('end', () => {
        res.writeHead(201, { 'Set-Cookie': 'session=SECRETCOOKIE', 'X-Echo': req.headers['x-test'] ?? '' });
        res.end(`got ${body} token=sk-test-SEEDEDSECRET`);
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const a = server.address();
    origin = `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('prints status, headers with set-cookie hidden, and the scrubbed body', async () => {
    const t = await httpRequest({ method: 'POST', url: reviewUrl('/items', origin), headers: [['X-Test', 'hi']], body: new TextEncoder().encode('{"a":1}'), secrets: ['sk-test-SEEDEDSECRET'] });
    expect(t).toMatch(/^HTTP 201/);
    expect(t).toContain('set-cookie: [value hidden]');
    expect(t).not.toContain('SECRETCOOKIE');
    expect(t).toContain('x-echo: hi');
    expect(t).toContain('got {"a":1}');
    expect(t).not.toContain('sk-test-SEEDEDSECRET');
  });

  it('never follows a redirect to another origin', async () => {
    const t = await httpRequest({ method: 'GET', url: reviewUrl('/redirect', origin), headers: [], secrets: [] });
    expect(t).toMatch(/^HTTP 302/);
    expect(t).toContain('location: http://evil.example/steal');
    expect(seen.filter((s) => s.includes('steal'))).toEqual([]);
  });

  it('caps the body at 64 KB', async () => {
    const t = await httpRequest({ method: 'GET', url: reviewUrl('/big', origin), headers: [], secrets: [] });
    expect(t).toContain('[body cut at 65536 bytes]');
    expect(t.length).toBeLessThan(70 * 1024);
  });
});

describe('holdsSecret', () => {
  it('finds a secret as is or percent-encoded', () => {
    expect(holdsSecret('/x?k=sk-SEEDED-1234', ['sk-SEEDED-1234'])).toBe(true);
    expect(holdsSecret('/x?k=sk%2DSEEDED%2D1234', ['sk-SEEDED-1234'])).toBe(true);
    expect(holdsSecret('/x', ['sk-SEEDED-1234'])).toBe(false);
    // A malformed escape cannot be checked, so it counts as holding one.
    expect(holdsSecret('/x?k=%2Dsk&z=%', ['sk-SEEDED-1234'])).toBe(true);
  });
});

describe('screenshot driver', () => {
  it('the route guard lets only the pinned origin through', () => {
    expect(routeAllowed('http://localhost:8787/app.js', ORIGIN)).toBe(true);
    expect(routeAllowed('data:image/png;base64,AA', ORIGIN)).toBe(true);
    for (const u of ['http://evil.com/x', 'https://localhost:8787/', 'http://localhost:8788/', 'http://127.0.0.1:8787/', 'ws://localhost:8787/', 'file:///etc/passwd', 'not a url'])
      expect(routeAllowed(u, ORIGIN), u).toBe(false);
  });

  it('a redirect is let through only when its Location stays on the origin', () => {
    expect(hopAllowed('http://localhost:8787/a', ORIGIN, 302, '/b')).toBe(true);
    expect(hopAllowed('http://localhost:8787/a', ORIGIN, 301, 'http://localhost:8787/c')).toBe(true);
    for (const loc of ['http://evil.com/steal', '//evil.com/x', 'https://localhost:8787/', 'http://localhost:8788/', 'http://[bad'])
      expect(hopAllowed('http://localhost:8787/a', ORIGIN, 302, loc), loc).toBe(false);
    expect(hopAllowed('http://localhost:8787/a', ORIGIN, 200, 'http://evil.com/')).toBe(true); // not a redirect
    expect(hopAllowed('http://evil.com/a', ORIGIN, 200)).toBe(false);
  });

  it('the script embeds the guard, blocks service workers, fetches without redirects and aborts what the guard refuses', () => {
    expect(SCREENSHOT_SCRIPT).toContain(`const hopAllowed = ${hopAllowed.toString()}`);
    expect(SCREENSHOT_SCRIPT).toContain('serviceWorkers: "block"');
    expect(SCREENSHOT_SCRIPT).toContain('route.fetch({ maxRedirects: 0 })');
    expect(SCREENSHOT_SCRIPT).toContain('res.headers()["location"]');
    expect(SCREENSHOT_SCRIPT).toContain('route.abort()');
    // The embedded guard is runnable on its own (it names nothing outside itself).
    const guard = new Function(`return (${hopAllowed.toString()})`)() as typeof hopAllowed;
    expect(guard('http://evil.com/', ORIGIN)).toBe(false);
    expect(guard('http://localhost:8787/a', ORIGIN)).toBe(true);
    expect(guard('http://localhost:8787/a', ORIGIN, 302, 'http://evil.com/')).toBe(false);
  });

  it('builds the argv: this node, the script, the Playwright dir, the URL, the origin and a numbered path', () => {
    expect(screenshotArgv({ url: 'http://localhost:8787/', origin: ORIGIN, n: 3, playwrightDir: '/opt/pw', node: '/usr/bin/node' })).toEqual({
      command: '/usr/bin/node', args: ['-e', SCREENSHOT_SCRIPT, '/opt/pw', 'http://localhost:8787/', ORIGIN, 'zforge-work/e2e/review-e2e-3.png'],
    });
    for (const n of [0, 100, 1.5]) expect(() => screenshotArgv({ url: 'http://localhost:8787/', origin: ORIGIN, n, playwrightDir: '/opt/pw' })).toThrow(ReviewHttpRefused);
  });

  it('spawns without a shell and without credentials in the env', async () => {
    const calls: { command: string; args: string[]; opts: Parameters<SpawnLike>[2] }[] = [];
    const spawnImpl: SpawnLike = (command, args, opts) => {
      calls.push({ command, args, opts });
      return stubChild(0);
    };
    const r = await runScreenshot({ url: 'http://localhost:8787/x', origin: ORIGIN, n: 1, playwrightDir: '/opt/pw', cwd: '/w', secrets: [], spawnImpl, parentEnv: { PATH: '/bin', HOME: '/h', GH_TOKEN: 't', ANTHROPIC_API_KEY: 'k', NODE_OPTIONS: '--require /x' } });
    expect(r.exitCode).toBe(0);
    expect(calls[0]!.command).toBe(process.execPath);
    expect(calls[0]!.opts.shell).toBe(false);
    for (const k of ['GH_TOKEN', 'ANTHROPIC_API_KEY', 'NODE_OPTIONS']) expect(Object.keys(calls[0]!.opts.env)).not.toContain(k);
  });

  it('gives the driver the trusted PATH, not the reviewer stack PATH', async () => {
    let path = '';
    const spawnImpl: SpawnLike = (_c, _a, opts) => { path = opts.env['PATH'] ?? ''; return stubChild(0); };
    await runScreenshot({ url: 'http://localhost:8787/x', origin: ORIGIN, n: 1, playwrightDir: '/opt/pw', cwd: '/w', secrets: [], spawnImpl, parentEnv: { PATH: '/stack/bin:/usr/bin', ZFORGE_TRUSTED_PATH: '/usr/bin:/bin', HOME: '/h' } });
    expect(path).toBe('/usr/bin:/bin');
  });
});

describe('the browser under the network limit (H8)', () => {
  /** The driver with a stand-in Playwright that only writes down what the browser was launched with. */
  const launched = (proxy?: string): unknown => {
    const dir = mkdtempSync(join(tmpdir(), 'pw-fake-'));
    try {
      writeFileSync(join(dir, 'index.js'), 'exports.chromium = { launch: async (o) => { require("fs").writeFileSync(__dirname + "/launch.json", JSON.stringify(o === undefined ? "none" : o)); throw new Error("stop here"); } };');
      const a = screenshotArgv({ url: 'http://localhost:8787/', origin: ORIGIN, n: 1, playwrightDir: dir, proxy });
      spawnSync(a.command, a.args, { cwd: dir });
      return JSON.parse(readFileSync(join(dir, 'launch.json'), 'utf8'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('launches through the proxy with loopback direct and no WebRTC around it; without a proxy, as before', () => {
    expect(launched('http://127.0.0.1:8899')).toEqual({ proxy: { server: 'http://127.0.0.1:8899', bypass: 'localhost,127.0.0.1' }, args: ['--force-webrtc-ip-handling-policy=disable_non_proxied_udp'] });
    expect(launched()).toBe('none');
  });

  const run = async (parentEnv: NodeJS.ProcessEnv): Promise<string[]> => {
    let args: string[] = [];
    const spawnImpl: SpawnLike = (_c, a) => { args = a; return stubChild(0); };
    await runScreenshot({ url: 'http://localhost:8787/x', origin: ORIGIN, n: 1, playwrightDir: '/opt/pw', cwd: '/w', secrets: [], spawnImpl, parentEnv });
    return args;
  };

  it('ZFORGE_REVIEW_PROXY reaches the driver; unset or empty, no proxy argument', async () => {
    expect((await run({ ZFORGE_REVIEW_PROXY: 'http://127.0.0.1:8899' })).at(-1)).toBe('http://127.0.0.1:8899');
    for (const env of [{}, { ZFORGE_REVIEW_PROXY: '' }]) expect((await run(env)).at(-1)).toBe('zforge-work/e2e/review-e2e-1.png');
  });

  it('a proxy that is not on 127.0.0.1 runs nothing', async () => {
    for (const p of ['http://example.com:80', 'http://127.0.0.1:8899/x', 'https://127.0.0.1:1']) await expect(run({ ZFORGE_REVIEW_PROXY: p }), p).rejects.toThrow(ReviewHttpRefused);
  });
});

function stubChild(code: number): ReturnType<SpawnLike> {
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() as never, stderr: new EventEmitter() as never, kill: () => true });
  setImmediate(() => child.emit('close', code));
  return child as never;
}

describe('zforge review http / screenshot CLI', () => {
  let dir = '';
  let pwDir = '';
  const cwd = process.cwd();
  const SEEDED = 'sk-SEEDED-SECRET-VALUE';
  let ciBefore: string | undefined;
  const useConfig = (e2e: unknown): void => {
    writeFileSync(join(dir, 'zforge.yaml'), JSON.stringify({ ...base, aiReview: { enabled: true, e2e } }));
  };
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'review-http-'));
    pwDir = mkdtempSync(join(tmpdir(), 'review-pw-'));
    mkdirSync(join(dir, 'zforge-work/review/data'), { recursive: true });
    mkdirSync(join(dir, 'node_modules/playwright'), { recursive: true });
    writeFileSync(join(dir, 'zforge-work/review/data/request.json'), '{"a":1}');
    writeFileSync(join(dir, 'zforge-work/review/data/secret.json'), `{"k":"${SEEDED}"}`);
    writeFileSync(join(dir, 'zforge-work/review/other.json'), '{}');
    process.chdir(dir);
    process.env['REVIEW_TEST_TOKEN'] = SEEDED;
    ciBefore = process.env['CI'];
    delete process.env['CI'];
  });
  afterAll(() => {
    process.chdir(cwd);
    delete process.env['REVIEW_TEST_TOKEN'];
    delete process.env['ZFORGE_PLAYWRIGHT_DIR'];
    if (ciBefore !== undefined) process.env['CI'] = ciBefore;
    rmSync(dir, { recursive: true, force: true });
    rmSync(pwDir, { recursive: true, force: true });
  });
  afterEach(() => vi.restoreAllMocks());
  const quiet = () => {
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  };
  const noFetch = vi.fn(async () => new Response('ok'));

  it('refuses --config: the origin always comes from ./zforge.yaml', async () => {
    quiet();
    useConfig({ start: 'x', ready: 'http://localhost:1/', use: ['api', 'browser'] });
    expect(await main(['review', 'http', 'GET', '/', '--config', 'other.yaml'])).toBe(2);
    expect(await main(['review', 'screenshot', '/', '1', '--playwright', pwDir, '--config', 'other.yaml'])).toBe(2);
  });

  it('refuses a path that leaves the origin, a missing use, a bad method, header or data file (exit 2, nothing sent)', async () => {
    quiet();
    useConfig({ start: 'x', ready: 'http://localhost:1/', use: ['api'] });
    const http = (...a: string[]) => reviewHttp(a, { fetchImpl: noFetch }).catch((e: Error) => (e.name === 'UsageError' ? 2 : 1));
    expect(await http('GET', 'http://evil.com/')).toBe(2);
    expect(await http('GET', '//evil.com/')).toBe(2);
    expect(await http('GET', '/\\evil.com')).toBe(2);
    expect(await http('TRACE', '/')).toBe(2);
    expect(await http('GET', '/', '--header', 'Host: evil.com')).toBe(2);
    expect(await http('POST', '/', '--data-file', 'zforge-work/review/other.json')).toBe(2);
    expect(await http('POST', '/', '--data-file', 'zforge-work/review/data/../other.json')).toBe(2);
    expect(await http('POST', '/', '--data-file', 'zforge-work/review/data/missing.json')).toBe(2);
    expect(noFetch).not.toHaveBeenCalled();
    useConfig({ start: 'x', ready: 'http://localhost:1/', use: ['browser'] });
    expect(await http('GET', '/')).toBe(2);
    expect(noFetch).not.toHaveBeenCalled();
  });

  it('refuses a request carrying a secret value in the path, a header or the body (exit 2, nothing sent)', async () => {
    quiet();
    useConfig({ start: 'x', ready: 'http://localhost:1/', use: ['api', 'browser'] });
    const http = (...a: string[]) => reviewHttp(a, { fetchImpl: noFetch }).catch((e: Error) => (e.name === 'UsageError' ? 2 : 1));
    expect(await http('GET', `/x?k=${SEEDED}`)).toBe(2);
    expect(await http('GET', `/x?k=${encodeURIComponent(SEEDED).replace(/-/g, '%2D')}`)).toBe(2);
    expect(await http('GET', '/x?k=%2Dsk&z=%')).toBe(2);
    expect(await http('GET', '/x', '--header', `Authorization: Bearer ${SEEDED}`)).toBe(2);
    expect(await http('POST', '/x', '--data-file', 'zforge-work/review/data/secret.json')).toBe(2);
    expect(noFetch).not.toHaveBeenCalled();
    expect(await http('POST', '/x', '--data-file', 'zforge-work/review/data/request.json')).toBe(0);
    expect(noFetch).toHaveBeenCalledTimes(1);
    const spawnImpl = vi.fn(() => stubChild(0));
    await expect(reviewScreenshot([`/x?k=${SEEDED}`, '1', '--playwright', pwDir], { spawnImpl })).rejects.toThrow(/secret/);
    expect(spawnImpl).not.toHaveBeenCalled();
  });

  it('--form builds a multipart body with its own boundary; --form-file sends a file part; misuse is a usage error', async () => {
    quiet();
    useConfig({ start: 'x', ready: 'http://localhost:1/', use: ['api'] });
    const sent: { headers: Record<string, string>; body: string }[] = [];
    const fetchImpl = vi.fn(async (_u: string, init?: { headers?: Record<string, string>; body?: unknown }) => {
      sent.push({ headers: init?.headers ?? {}, body: Buffer.from(init?.body as Uint8Array).toString('utf8') });
      return new Response('ok');
    });
    const http = (...a: string[]) => reviewHttp(a, { fetchImpl: fetchImpl as never }).catch((e: Error) => (e.name === 'UsageError' ? 2 : 1));
    expect(await http('POST', '/x', '--form', 'c=hello', '--form', 'e=30s', '--form-file', 'up=zforge-work/review/data/request.json')).toBe(0);
    const ct = sent[0]!.headers['Content-Type']!;
    const boundary = /^multipart\/form-data; boundary=(.+)$/.exec(ct)![1]!;
    expect(sent[0]!.body).toContain(`--${boundary}\r\nContent-Disposition: form-data; name="c"\r\n\r\nhello\r\n`);
    expect(sent[0]!.body).toContain('name="e"\r\n\r\n30s\r\n');
    expect(sent[0]!.body).toContain('name="up"; filename="request.json"\r\nContent-Type: application/octet-stream\r\n\r\n{"a":1}\r\n');
    expect(sent[0]!.body.endsWith(`--${boundary}--\r\n`)).toBe(true);
    // misuse: nothing more is sent
    expect(await http('POST', '/x', '--form', 'c=1', '--data', 'x')).toBe(2);
    expect(await http('POST', '/x', '--form', 'c=1', '--data-file', 'zforge-work/review/data/request.json')).toBe(2);
    expect(await http('POST', '/x', '--form', 'c=1', '--header', 'content-type: text/plain')).toBe(2);
    expect(await http('POST', '/x', '--form', 'bad name=1')).toBe(2);
    expect(await http('POST', '/x', '--form', 'novalue')).toBe(2);
    expect(await http('POST', '/x', '--form-file', 'up=zforge-work/review/other.json')).toBe(2);
    expect(await http('POST', '/x', '--form', `k=${SEEDED}`)).toBe(2);
    expect(await http('POST', '/x', '--form-file', 'up=zforge-work/review/data/secret.json')).toBe(2);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('logs one JSON line per call that got a response to ZFORGE_REVIEW_LOG; nothing when unset or refused', async () => {
    quiet();
    useConfig({ start: 'x', ready: 'http://localhost:1/', use: ['api'] });
    const logFile = join(pwDir, 'review-log.jsonl');
    const http = (...a: string[]) => reviewHttp(a, { fetchImpl: noFetch }).catch((e: Error) => (e.name === 'UsageError' ? 2 : 1));
    expect(await http('GET', '/health')).toBe(0);
    expect(existsSync(logFile)).toBe(false);
    process.env['ZFORGE_REVIEW_LOG'] = logFile;
    try {
      expect(await http('GET', '//evil.com/')).toBe(2);
      expect(existsSync(logFile)).toBe(false);
      expect(await http('POST', '/items?q=1', '--form', 'c=1')).toBe(0);
    } finally {
      delete process.env['ZFORGE_REVIEW_LOG'];
    }
    const lines = readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ kind: 'http', method: 'POST', path: '/items?q=1', status: 200 });
    expect(typeof lines[0]!.time).toBe('string');
  });

  it('--query (repeatable) is encoded and joined by the CLI, after any query of the path (R6)', async () => {
    quiet();
    useConfig({ start: 'x', ready: 'http://localhost:1/', use: ['api'] });
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (u: string) => {
      urls.push(u);
      return new Response('ok');
    });
    const logFile = join(pwDir, 'query-log.jsonl');
    const http = (...a: string[]) => reviewHttp(a, { fetchImpl: fetchImpl as never }).catch((e: Error) => (e.name === 'UsageError' ? 2 : 1));
    process.env['ZFORGE_REVIEW_LOG'] = logFile;
    try {
      expect(await http('GET', '/links', '--query', 'url=http://a.test/x?y=1', '--query', 'q=two words', '--query', 'p=100%')).toBe(0);
      expect(await http('GET', '/links?a=1', '--query', 'b=', '--query', 'b=2=3')).toBe(0);
    } finally {
      delete process.env['ZFORGE_REVIEW_LOG'];
    }
    expect(urls[0]).toBe('http://localhost:1/links?url=http%3A%2F%2Fa.test%2Fx%3Fy%3D1&q=two%20words&p=100%25');
    expect(urls[1]).toBe('http://localhost:1/links?a=1&b=&b=2%3D3');
    expect(readFileSync(logFile, 'utf8')).toContain('"path":"/links?a=1&b=&b=2%3D3"');
    for (const bad of ['novalue', '=x', `k=${SEEDED}`, `${SEEDED}=1`, 'k=\ud800']) expect(await http('GET', '/links', '--query', bad), bad).toBe(2);
    expect(await http('GET', '/links#frag', '--query', 'a=1')).toBe(2);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('refuses every request while the port-in-use marker next to the trusted log exists (nothing sent)', async () => {
    quiet();
    useConfig({ start: 'x', ready: 'http://localhost:1/', use: ['api', 'browser'] });
    const logFile = join(pwDir, 'blocked-log.jsonl');
    writeFileSync(`${logFile}.blocked`, 'port in use\n');
    process.env['ZFORGE_REVIEW_LOG'] = logFile;
    try {
      const f = vi.fn(async () => new Response('ok'));
      await expect(reviewHttp(['GET', '/'], { fetchImpl: f as never })).rejects.toThrow(/port was already in use/);
      expect(f).not.toHaveBeenCalled();
      const spawnImpl = vi.fn(() => stubChild(0));
      await expect(reviewScreenshot(['/', '1', '--playwright', pwDir], { spawnImpl })).rejects.toThrow(/port was already in use/);
      expect(spawnImpl).not.toHaveBeenCalled();
    } finally {
      delete process.env['ZFORGE_REVIEW_LOG'];
    }
  });

  it('logs a screenshot with its number, so a criterion can name it', async () => {
    quiet();
    useConfig({ start: 'x', ready: 'http://localhost:1/', use: ['browser'] });
    const logFile = join(pwDir, 'shot-log.jsonl');
    process.env['ZFORGE_REVIEW_LOG'] = logFile;
    try {
      expect(await reviewScreenshot(['/page', '4', '--playwright', pwDir], { spawnImpl: () => stubChild(0) })).toBe(0);
    } finally {
      delete process.env['ZFORGE_REVIEW_LOG'];
    }
    expect(JSON.parse(readFileSync(logFile, 'utf8').trim())).toMatchObject({ kind: 'screenshot', path: '/page', n: 4 });
  });

  it('--form-file naming a directory or a missing file is a usage error; the built body is capped at 1 MiB', async () => {
    quiet();
    useConfig({ start: 'x', ready: 'http://localhost:1/', use: ['api'] });
    mkdirSync(join(dir, 'zforge-work/review/data/sub'), { recursive: true });
    writeFileSync(join(dir, 'zforge-work/review/data/big.bin'), Buffer.alloc(1024 * 1024 + 1, 97));
    const fetchImpl = vi.fn(async () => new Response('ok'));
    const http = (...a: string[]) => reviewHttp(a, { fetchImpl: fetchImpl as never }).catch((e: Error) => (e.name === 'UsageError' ? 2 : 1));
    expect(await http('POST', '/x', '--form-file', 'up=zforge-work/review/data/sub')).toBe(2);
    expect(await http('POST', '/x', '--form-file', 'up=zforge-work/review/data/missing')).toBe(2);
    expect(await http('POST', '/x', '--form-file', 'up=zforge-work/review/data/big.bin')).toBe(2);
    expect(await http('POST', '/x', '--form', `c=${'a'.repeat(1024 * 1024 + 1)}`)).toBe(2);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('screenshot refuses a missing browser use, a bad number, and a Playwright inside the repository', async () => {
    quiet();
    useConfig({ start: 'x', ready: 'http://localhost:1/', use: ['api'] });
    expect(await main(['review', 'screenshot', '/', '1', '--playwright', pwDir])).toBe(2);
    useConfig({ start: 'x', ready: 'http://localhost:1/', use: ['browser'] });
    expect(await main(['review', 'screenshot', '//evil.com', '1', '--playwright', pwDir])).toBe(2);
    expect(await main(['review', 'screenshot', '/', '0', '--playwright', pwDir])).toBe(2);
    expect(await main(['review', 'screenshot', '/', '1'])).toBe(2);
    expect(await main(['review', 'screenshot', '/', '1', '--playwright', 'node_modules/playwright'])).toBe(2);
    expect(await main(['review', 'screenshot', '/', '1', '--playwright', '.'])).toBe(2);
    process.env['ZFORGE_PLAYWRIGHT_DIR'] = pwDir;
    try {
      expect(await main(['review', 'screenshot', '/', '1', '--playwright', 'node_modules/playwright'])).toBe(2);
    } finally {
      delete process.env['ZFORGE_PLAYWRIGHT_DIR'];
    }
  });

  it('a browser that was not installed tells the reviewer to go on without screenshots', async () => {
    process.env['ZFORGE_PLAYWRIGHT_DIR'] = join(pwDir, 'gone');
    try {
      await expect(reviewScreenshot(['/', '1'], {})).rejects.toThrow(/the browser is not installed in this run .*review without screenshots/);
    } finally {
      delete process.env['ZFORGE_PLAYWRIGHT_DIR'];
    }
  });

  it('in CI, a --playwright flag without ZFORGE_PLAYWRIGHT_DIR is refused', async () => {
    quiet();
    useConfig({ start: 'x', ready: 'http://localhost:8787/', use: ['browser'] });
    const spawnImpl = vi.fn(() => stubChild(0));
    process.env['CI'] = 'true';
    try {
      await expect(reviewScreenshot(['/', '1', '--playwright', pwDir], { spawnImpl })).rejects.toThrow(/ZFORGE_PLAYWRIGHT_DIR/);
      process.env['ZFORGE_PLAYWRIGHT_DIR'] = pwDir;
      expect(await reviewScreenshot(['/', '1'], { spawnImpl })).toBe(0);
    } finally {
      delete process.env['CI'];
      delete process.env['ZFORGE_PLAYWRIGHT_DIR'];
    }
    expect(spawnImpl).toHaveBeenCalledTimes(1);
  });

  it('screenshot runs the stubbed driver with the trusted Playwright and prints the saved path', async () => {
    let out = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => { out += String(s); return true; });
    useConfig({ start: 'x', ready: 'http://localhost:8787/', use: ['browser'] });
    let argv: string[] = [];
    const spawnImpl: SpawnLike = (_c, args) => {
      argv = args;
      return stubChild(0);
    };
    process.env['ZFORGE_PLAYWRIGHT_DIR'] = pwDir;
    try {
      expect(await reviewScreenshot(['/dash', '2'], { spawnImpl })).toBe(0);
    } finally {
      delete process.env['ZFORGE_PLAYWRIGHT_DIR'];
    }
    expect(argv).toEqual(['-e', SCREENSHOT_SCRIPT, realpathSync(pwDir), 'http://localhost:8787/dash', ORIGIN, 'zforge-work/e2e/review-e2e-2.png']);
    expect(out).toBe('zforge-work/e2e/review-e2e-2.png\n');
  });

  it('a missing zforge-work folder is a usage error', async () => {
    quiet();
    useConfig({ start: 'x', ready: 'http://localhost:1/', use: ['api'] });
    rmSync(join(dir, 'zforge-work'), { recursive: true, force: true });
    expect(await main(['review', 'http', 'POST', '/', '--data-file', 'zforge-work/review/data/request.json'])).toBe(2);
  });
});
