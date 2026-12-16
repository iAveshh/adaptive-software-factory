import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { factoryConfigSchema } from '../src/config/schema.js';
import {
  httpRequest, parseHeader, ReviewHttpRefused, reviewOrigin, reviewUrl, runScreenshot, screenshotArgv, type SpawnLike,
} from '../src/review/http.js';
import { main } from '../src/cli/main.js';
import { reviewScreenshot } from '../src/cli/review.js';

const base = {
  client: 'c', harness: 'claude-code', stack: { language: 'ts', testCommand: 'npm test' },
  codeHost: { kind: 'github', defaultBranch: 'main' }, deploy: { adapter: 'command', command: 'echo', environment: 'prod' },
};
const cfg = (e2e: unknown) => factoryConfigSchema.parse({ ...base, aiReview: { enabled: true, e2e } });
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

describe('screenshot', () => {
  it('builds the argv with no shell and a numbered output path', () => {
    expect(screenshotArgv('http://localhost:8787/', 3)).toEqual({
      command: 'npx', args: ['--no-install', 'playwright', 'screenshot', '--full-page', 'http://localhost:8787/', 'factory-work/e2e/review-e2e-3.png'],
    });
    for (const n of [0, 100, 1.5]) expect(() => screenshotArgv('http://localhost:8787/', n)).toThrow(ReviewHttpRefused);
  });

  it('spawns without a shell and without credentials in the env', async () => {
    const calls: { command: string; args: string[]; opts: Parameters<SpawnLike>[2] }[] = [];
    const spawnImpl: SpawnLike = (command, args, opts) => {
      calls.push({ command, args, opts });
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() as never, stderr: new EventEmitter() as never, kill: () => true });
      setImmediate(() => child.emit('close', 0));
      return child as never;
    };
    const r = await runScreenshot({ url: 'http://localhost:8787/x', n: 1, cwd: '/w', secrets: [], spawnImpl, parentEnv: { PATH: '/bin', HOME: '/h', GH_TOKEN: 't', ANTHROPIC_API_KEY: 'k' } });
    expect(r.exitCode).toBe(0);
    expect(calls[0]!.command).toBe('npx');
    expect(calls[0]!.opts.shell).toBe(false);
    expect(Object.keys(calls[0]!.opts.env)).not.toContain('GH_TOKEN');
    expect(Object.keys(calls[0]!.opts.env)).not.toContain('ANTHROPIC_API_KEY');
  });
});

describe('factory review http / screenshot CLI', () => {
  let dir = '';
  const cwd = process.cwd();
  const write = (e2e: unknown): string => {
    const p = join(dir, `factory-${Math.random().toString(36).slice(2)}.yaml`);
    writeFileSync(p, JSON.stringify({ ...base, aiReview: { enabled: true, e2e } }));
    return p;
  };
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'review-http-'));
    mkdirSync(join(dir, 'factory-work/review'), { recursive: true });
    writeFileSync(join(dir, 'factory-work/review/body.json'), '{}');
    writeFileSync(join(dir, 'outside.json'), '{}');
    process.chdir(dir);
  });
  afterAll(() => { process.chdir(cwd); rmSync(dir, { recursive: true, force: true }); });
  afterEach(() => vi.restoreAllMocks());
  const quiet = () => {
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  };

  it('refuses a path that leaves the origin, a missing api use, a bad method and a data file outside factory-work (exit 2)', async () => {
    quiet();
    const api = write({ start: 'x', ready: 'http://localhost:1/', use: ['api'] });
    expect(await main(['review', 'http', 'GET', 'http://evil.com/', '--config', api])).toBe(2);
    expect(await main(['review', 'http', 'GET', '//evil.com/', '--config', api])).toBe(2);
    expect(await main(['review', 'http', 'TRACE', '/', '--config', api])).toBe(2);
    expect(await main(['review', 'http', 'GET', '/', '--header', 'Host: evil.com', '--config', api])).toBe(2);
    expect(await main(['review', 'http', 'POST', '/', '--data-file', 'outside.json', '--config', api])).toBe(2);
    expect(await main(['review', 'http', 'POST', '/', '--data-file', 'factory-work/../outside.json', '--config', api])).toBe(2);
    const browserOnly = write({ start: 'x', ready: 'http://localhost:1/', use: ['browser'] });
    expect(await main(['review', 'http', 'GET', '/', '--config', browserOnly])).toBe(2);
    expect(await main(['review', 'screenshot', '/', '1', '--config', api])).toBe(2);
    expect(await main(['review', 'screenshot', '//evil.com', '1', '--config', browserOnly])).toBe(2);
    expect(await main(['review', 'screenshot', '/', '0', '--config', browserOnly])).toBe(2);
  });

  it('screenshot runs the stubbed browser and prints the saved path', async () => {
    let out = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => { out += String(s); return true; });
    const browserOnly = write({ start: 'x', ready: 'http://localhost:8787/', use: ['browser'] });
    let argv: string[] = [];
    const spawnImpl: SpawnLike = (_c, args) => {
      argv = args;
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() as never, stderr: new EventEmitter() as never, kill: () => true });
      setImmediate(() => child.emit('close', 0));
      return child as never;
    };
    expect(await reviewScreenshot(['/dash', '2', '--config', browserOnly], { spawnImpl })).toBe(0);
    expect(argv).toEqual(['--no-install', 'playwright', 'screenshot', '--full-page', 'http://localhost:8787/dash', 'factory-work/e2e/review-e2e-2.png']);
    expect(out).toBe('factory-work/e2e/review-e2e-2.png\n');
  });
});
