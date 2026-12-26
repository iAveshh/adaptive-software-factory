import { createServer, type Server, type ServerResponse } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../src/cli/main.js';
import { reviewBurst } from '../src/cli/review.js';

const SEEDED = 'sk-test-SEEDEDBURSTSECRET';
const cwd = process.cwd();
let dir = '';
let server: Server;
let port = 0;
let inflight = 0;
let peak = 0;
let seen: { method: string; url: string; body: string; header: string }[] = [];
let waiting: ServerResponse[] = [];

const out = (): string => vi.mocked(process.stdout.write).mock.calls.map((c) => String(c[0])).join('');
const errors = (): string => vi.mocked(process.stderr.write).mock.calls.map((c) => String(c[0])).join('');
const config = (use = 'api', p = port): void => writeFileSync('zforge.yaml',
  `client: c\nharness: claude-code\nstack: { language: ts, testCommand: npm test }\ncodeHost: { kind: github, defaultBranch: main }\ndeploy: { adapter: command, command: echo, environment: staging }\naiReview: { enabled: true, e2e: { start: 'x', ready: 'http://127.0.0.1:${p}/health', use: [${use}] } }\n`);
const data = (content: unknown, name = 'load.json'): string => {
  const p = `zforge-work/review/data/${name}`;
  writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content));
  return p;
};
const log = (): Record<string, unknown>[] => (existsSync('log.jsonl') ? readFileSync('log.jsonl', 'utf8').trim().split('\n').filter((l) => l !== '').map((l) => JSON.parse(l) as Record<string, unknown>) : []);

beforeEach(async () => {
  inflight = 0;
  peak = 0;
  seen = [];
  waiting = [];
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += String(d); });
    req.on('end', () => {
      const url = req.url!;
      // The ready URL: answers late while a request to /hold is open, as an app whose shared pool is used up.
      if (url === '/health') {
        const answer = (): void => { res.end('ok'); };
        if (waiting.length > 0) setTimeout(answer, 700);
        else answer();
        return;
      }
      seen.push({ method: req.method!, url, body, header: String(req.headers['x-test'] ?? '') });
      inflight++;
      peak = Math.max(peak, inflight);
      const done = (status: number, text: string): void => { inflight--; res.writeHead(status); res.end(text); };
      if (url === '/hang') return;
      if (url === '/hold') {
        waiting.push(res);
        setTimeout(() => { waiting = waiting.filter((r) => r !== res); done(200, 'held'); }, 900);
        return;
      }
      if (url === '/fail') { done(500, `boom ${SEEDED} ${'z'.repeat(460)}${SEEDED}${'z'.repeat(400)}`); return; }
      setTimeout(() => done(201, 'made'), 150);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  port = (server.address() as { port: number }).port;
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'review-burst-')));
  process.chdir(dir);
  mkdirSync('zforge-work/review/data', { recursive: true });
  config();
  process.env['REVIEW_TEST_TOKEN'] = SEEDED;
  process.env['ZFORGE_REVIEW_LOG'] = join(dir, 'log.jsonl');
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});
afterEach(async () => {
  vi.restoreAllMocks();
  process.chdir(cwd);
  delete process.env['REVIEW_TEST_TOKEN'];
  delete process.env['ZFORGE_REVIEW_LOG'];
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(dir, { recursive: true, force: true });
});

const burst = (file: string): Promise<number> => main(['review', 'burst', file]);

describe('zforge review burst', () => {
  it('sends all requests at once and counts them per status', async () => {
    const file = data({ requests: [{ method: 'post', path: '/items', headers: { 'X-Test': 'hi', 'Content-Type': 'application/json' }, body: '{"a":1}' }, { method: 'GET', path: '/fail' }], times: 10 });
    expect(await burst(file), errors()).toBe(0);
    expect(seen).toHaveLength(20);
    expect(peak).toBeGreaterThanOrEqual(8);
    expect(seen.filter((s) => s.url === '/items')[0]).toEqual({ method: 'POST', url: '/items', body: '{"a":1}', header: 'hi' });
    const t = out();
    expect(t).toContain('Sent 20 requests');
    expect(t).toContain('201: 10');
    expect(t).toContain('500: 10');
    expect(t).toMatch(/Time: slowest \d+ ms, median \d+ ms/);
    expect(t.match(/Sample of a 500/g)).toHaveLength(3);
    expect(t).not.toContain('sk-test-');
    expect(t).not.toContain('z'.repeat(501));
    expect(log().filter((e) => e['kind'] === 'burst-request').map((e) => [e['method'], e['path'], e['status'], e['count']]))
      .toEqual([['POST', '/items', 201, 10], ['GET', '/fail', 500, 10]]);
    expect(log().filter((e) => e['kind'] === 'burst')).toMatchObject([{ sent: 20 }]);
  });
  it('shows a stall of the ready URL while the burst runs', async () => {
    expect(await burst(data({ requests: [{ method: 'GET', path: '/hold' }] })), errors()).toBe(0);
    const m = /Ready URL: slowest before (\d+) ms, slowest during (\d+) ms/.exec(out())!;
    expect(Number(m[1])).toBeLessThan(500);
    expect(Number(m[2])).toBeGreaterThanOrEqual(600);
  });
  it('counts timeouts, and ends at the total time', async () => {
    const t0 = Date.now();
    expect(await reviewBurst([data({ requests: [{ method: 'GET', path: '/hang' }], times: 3 })], { timeoutMs: 400, totalMs: 5000 }), errors()).toBe(0);
    expect(out()).toContain('no answer (timed out): 3');
    expect(Date.now() - t0).toBeLessThan(4000);
    expect(log().filter((e) => e['kind'] === 'burst')).toMatchObject([{ sent: 3 }]);
    vi.mocked(process.stdout.write).mockClear();
    const t1 = Date.now();
    expect(await reviewBurst([data({ requests: [{ method: 'GET', path: '/hang' }] })], { timeoutMs: 20_000, totalMs: 500 })).toBe(0);
    expect(Date.now() - t1).toBeLessThan(5000);
    expect(out()).toContain('no answer (timed out): 1');
  });
  it('logs nothing when nothing reached the app', async () => {
    config('api', 1);
    expect(await burst(data({ requests: [{ method: 'GET', path: '/items' }] })), errors()).toBe(0);
    expect(out()).toContain('no answer (error): 1');
    expect(log()).toEqual([]);
  });
  it('refuses what review http refuses, more than 50 requests or 100 in total, and a file outside the data folder or behind a link', async () => {
    const get = { method: 'GET', path: '/items' };
    writeFileSync('outside.json', JSON.stringify({ requests: [get] }));
    symlinkSync(join(dir, 'outside.json'), 'zforge-work/review/data/link.json');
    writeFileSync('zforge-work/review/data/real.json', JSON.stringify({ requests: [get] }));
    symlinkSync('real.json', 'zforge-work/review/data/inner-link.json');
    const bad: [unknown, RegExp][] = [
      [{ requests: [] }, /1 to 50/],
      [{ requests: Array.from({ length: 51 }, () => get) }, /1 to 50/],
      [{ requests: [get, get], times: 51 }, /100/],
      [{ requests: [get], times: 0 }, /times/],
      [{ requests: [get], times: 1.5 }, /times/],
      [{ requests: [{ method: 'TRACE', path: '/x' }] }, /METHOD|method/],
      [{ requests: [{ method: 'GET', path: 'http://evil.example/' }] }, /path/],
      [{ requests: [{ method: 'GET', path: '//evil.example/x' }] }, /path/],
      [{ requests: [{ ...get, headers: { Host: 'evil.example' } }] }, /not allowed/],
      [{ requests: [{ ...get, headers: { 'X:Y': 'a' } }] }, /header/],
      [{ requests: [{ ...get, headers: { 'X-A': SEEDED } }] }, /secret/],
      [{ requests: [{ method: 'POST', path: '/x', body: SEEDED }] }, /secret/],
      [{ requests: [{ method: 'GET', path: `/x?t=${SEEDED}` }] }, /secret/],
      [{ requests: [{ method: 'POST', path: '/x', body: { a: 1 } }] }, /body/],
      [{ requests: [{ ...get, body: 'x' }] }, /takes no body/],
      [{ requests: [get], pad: 'x'.repeat(1024 * 1024) }, /at most/],
      ['not json', /JSON/],
    ];
    for (const [content, why] of bad) {
      vi.mocked(process.stderr.write).mockClear();
      expect(await burst(data(content)), JSON.stringify(content).slice(0, 80)).not.toBe(0);
      expect(errors(), JSON.stringify(content).slice(0, 80)).toMatch(why);
    }
    for (const f of ['outside.json', 'zforge-work/review/data/link.json', 'zforge-work/review/data/inner-link.json']) {
      expect(await burst(f), f).not.toBe(0);
    }
    writeFileSync('log.jsonl.blocked', 'port in use\n');
    expect(await burst(data({ requests: [get] }))).not.toBe(0);
    rmSync('log.jsonl.blocked');
    config('browser');
    expect(await burst(data({ requests: [get] }))).not.toBe(0);
    expect(seen).toEqual([]);
  });

  it('a whole round: what review http and review burst logged is the proof review record reads', async () => {
    expect(await main(['evidence', 'init', '--change', 'issue-1', '--tier', 'low']), errors()).toBe(0);
    writeFileSync('zforge-evidence/issue-1/spec.md', '# Spec\n\n## Acceptance criteria\n\n- One\n- Two\n');
    expect(await main(['review', 'http', 'GET', '/items?page=2'])).toBe(0);
    expect(await burst(data({ requests: [{ method: 'POST', path: '/items', body: 'x' }], times: 5 })), errors()).toBe(0);
    writeFileSync('e2e.json', '{"passed":2,"failed":0}');
    writeFileSync('diff', '');
    writeFileSync('changed', '');
    writeFileSync('findings.json', JSON.stringify({ findings: [], criteria: [
      { criterion: 1, verdict: 'met', evidence: '200', by: 'live', request: 'GET /items?page=2' },
      { criterion: 2, verdict: 'met', evidence: '201', by: 'live', request: 'POST /items' },
    ], load: { needed: true, why: 'writes a row', by: 'burst', evidence: '5 writes, all 201' } }));
    expect(await main(['review', 'record', '--change', 'issue-1', '--findings', 'findings.json', '--e2e', 'e2e.json', '--diff', 'diff',
      '--changed-files', 'changed', '--code', 'a'.repeat(64), '--e2e-log', 'log.jsonl']), errors()).toBe(0);
    const rec = JSON.parse(readFileSync('zforge-evidence/issue-1/ai-review.json', 'utf8')) as { green: boolean; criteria: { verdict: string }[] };
    expect(rec.criteria.map((c) => c.verdict)).toEqual(['met', 'met']);
    expect(rec.green).toBe(true);
  });
});
