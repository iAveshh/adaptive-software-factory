import { afterEach, describe, expect, it } from 'vitest';
import net from 'node:net';
import os from 'node:os';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { forbiddenAddress, startProxy } from '../src/net/proxy.js';
import { main } from '../src/cli/main.js';

describe('forbiddenAddress', () => {
  it('is true for loopback, link-local, private, unique-local, unspecified and IPv4-mapped forms', () => {
    const bad = ['127.0.0.1', '127.9.9.9', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '0.0.0.0', '100.64.0.1', '224.0.0.1', '255.255.255.255',
      '::1', '::', 'fe80::1', 'febf::1', 'fc00::1', 'fd12:3456::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', '0:0:0:0:0:ffff:192.168.0.1', 'not an ip', ''];
    for (const ip of bad) expect(forbiddenAddress(ip), ip).toBe(true);
  });
  it('is true for the special-purpose ranges, IPv4 and IPv6', () => {
    const bad = ['192.0.0.1', '192.0.0.170', '198.18.0.1', '198.19.255.254', '64:ff9b:1::1', '64:ff9b:1:ffff::1', '2002::1', '2002:808:808::1', 'fec0::1', 'feff::1', '::ffff:0:0:0', '::ffff:0:808:808', '100::1', '100::ffff', '2001:db8::1', '2001:db8:ffff::1'];
    for (const ip of bad) expect(forbiddenAddress(ip), ip).toBe(true);
  });
  it('checks the IPv4 address inside NAT64 and the ::a.b.c.d form', () => {
    for (const ip of ['64:ff9b::7f00:1', '64:ff9b::10.0.0.1', '64:ff9b::a9fe:a9fe', '::127.0.0.1', '::10.0.0.1', '::192.168.1.1']) expect(forbiddenAddress(ip), ip).toBe(true);
    expect(forbiddenAddress('64:ff9b::808:808')).toBe(false);
  });
  it('keeps the neighbours of the special ranges open', () => {
    for (const ip of ['192.0.1.1', '198.17.0.1', '198.20.0.1', '100:0:0:1::1', '2001:db9::1', '2003::1', '2606:4700:4700::1111']) expect(forbiddenAddress(ip), ip).toBe(false);
  });
  it('is false for public addresses', () => {
    for (const ip of ['1.1.1.1', '8.8.8.8', '172.15.0.1', '172.32.0.1', '203.0.113.5', '2606:4700:4700::1111', '::ffff:8.8.8.8']) expect(forbiddenAddress(ip), ip).toBe(false);
  });
});

interface Rig {
  port: number;
  dir: string;
  listFile: string;
  logFile: string;
  dialed: { ip: string; port: number }[];
  resolved: string[];
  setList(o: unknown): void;
  setAnswers(a: Record<string, string[]>): void;
  log(): string[];
  /** Sends bytes, returns everything the proxy answered until it closed the socket (or the idle wait ran out). */
  send(raw: string, o?: { then?: string }): Promise<string>;
}

let closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c();
});

/** A fake upstream that answers every connection with `UP:` + what it read first, then echoes. */
async function fakeUpstream(): Promise<number> {
  const srv = net.createServer((s) => {
    let first = true;
    s.on('data', (d) => {
      s.write(first ? `UP:${d.toString()}` : d);
      first = false;
    });
    s.on('error', () => undefined);
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  closers.push(() => new Promise<void>((r) => srv.close(() => r())));
  return (srv.address() as net.AddressInfo).port;
}

async function rig(initial: unknown = { phase: 'deps', mode: 'enforce', hosts: ['registry.npmjs.org'] }): Promise<Rig> {
  const upstream = await fakeUpstream();
  const dir = mkdtempSync(join(tmpdir(), 'net-proxy-'));
  const listFile = join(dir, 'list.json');
  const logFile = join(dir, 'proxy.log');
  const dialed: { ip: string; port: number }[] = [];
  const resolved: string[] = [];
  let answers: Record<string, string[]> = { 'registry.npmjs.org': ['203.0.113.5'], 'example.com': ['203.0.113.6'] };
  writeFileSync(listFile, JSON.stringify(initial));
  const p = await startProxy({
    port: 0,
    listFile,
    logFile,
    resolve: async (h) => {
      resolved.push(h);
      return answers[h] ?? [];
    },
    dial: (ip, port) => {
      dialed.push({ ip, port });
      return net.connect(upstream, '127.0.0.1');
    },
  });
  closers.push(() => p.close());
  const send = (raw: string, o: { then?: string } = {}): Promise<string> =>
    new Promise((resolve) => {
      const s = net.connect(p.port, '127.0.0.1');
      let out = '';
      let done = false;
      const end = (): void => {
        if (!done) {
          done = true;
          s.destroy();
          resolve(out);
        }
      };
      s.on('data', (d) => {
        out += d.toString();
        if (o.then !== undefined && out.includes('\r\n\r\n') && !out.includes('UP-SENT')) {
          out += 'UP-SENT';
          s.write(o.then);
        }
      });
      s.on('close', end);
      s.on('error', end);
      s.write(raw);
      setTimeout(end, 700);
    });
  return {
    port: p.port,
    dir,
    listFile,
    logFile,
    dialed,
    resolved,
    setList: (o) => writeFileSync(listFile, JSON.stringify(o)),
    setAnswers: (a) => {
      answers = a;
    },
    log: () => (existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n').filter((l) => l !== '') : []),
    send,
  };
}

const LINE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z (?:\?|[a-z]+) (allowed|refused|would-refuse) (\?|[a-z0-9.-]+) (\?|\d+)$/;

describe('startProxy', () => {
  it('forwards CONNECT to a listed host on 443, to the address it checked, resolving once', async () => {
    const r = await rig();
    const out = await r.send('CONNECT registry.npmjs.org:443 HTTP/1.1\r\nHost: registry.npmjs.org:443\r\n\r\n', { then: 'hello' });
    expect(out).toMatch(/^HTTP\/1\.1 200 /);
    expect(out).toContain('UP:hello');
    expect(r.dialed).toEqual([{ ip: '203.0.113.5', port: 443 }]);
    expect(r.resolved).toEqual(['registry.npmjs.org']);
    expect(r.log()).toHaveLength(1);
    expect(r.log()[0]).toMatch(LINE);
    expect(r.log()[0]).toMatch(/ deps allowed registry\.npmjs\.org 443$/);
  });

  it('forwards a plain-HTTP request body that arrives after the head, even while the name is still being resolved', async () => {
    const upstream = await fakeUpstream();
    const dir = mkdtempSync(join(tmpdir(), 'net-proxy-body-'));
    const listFile = join(dir, 'list.json');
    writeFileSync(listFile, JSON.stringify({ phase: 'deps', mode: 'enforce', hosts: ['registry.npmjs.org'] }));
    const p = await startProxy({
      port: 0,
      listFile,
      logFile: join(dir, 'proxy.log'),
      resolve: async () => {
        await new Promise((res) => setTimeout(res, 150));
        return ['203.0.113.5'];
      },
      dial: () => net.connect(upstream, '127.0.0.1'),
    });
    closers.push(() => p.close());
    const out = await new Promise<string>((resolve) => {
      const s = net.connect(p.port, '127.0.0.1');
      let o = '';
      s.on('data', (d) => (o += d.toString()));
      s.on('error', () => undefined);
      s.write('POST http://registry.npmjs.org/up HTTP/1.1\r\nContent-Length: 8\r\n\r\n');
      setTimeout(() => s.write('BODYDATA'), 30);
      setTimeout(() => {
        s.destroy();
        resolve(o);
      }, 800);
    });
    expect(out).toContain('UP:POST /up HTTP/1.1');
    expect(out).toContain('BODYDATA');
  });

  it('refuses CONNECT to any other port with 403, and does not dial', async () => {
    const r = await rig();
    const out = await r.send('CONNECT registry.npmjs.org:8443 HTTP/1.1\r\n\r\n');
    expect(out).toMatch(/^HTTP\/1\.1 403 /);
    expect(r.dialed).toEqual([]);
    expect(r.log()).toHaveLength(1);
    expect(r.log()[0]).toMatch(/ deps refused registry\.npmjs\.org 8443$/);
  });

  it('refuses a host that is not listed with 403', async () => {
    const r = await rig();
    const out = await r.send('CONNECT example.com:443 HTTP/1.1\r\n\r\n');
    expect(out).toMatch(/^HTTP\/1\.1 403 /);
    expect(r.dialed).toEqual([]);
    expect(r.resolved).toEqual([]);
    expect(r.log()[0]).toMatch(/ deps refused example\.com 443$/);
  });

  it('matches the host name in any case', async () => {
    const r = await rig();
    const out = await r.send('CONNECT Registry.NPMJS.org:443 HTTP/1.1\r\n\r\n');
    expect(out).toMatch(/^HTTP\/1\.1 200 /);
    expect(r.log()[0]).toMatch(/ allowed registry\.npmjs\.org 443$/);
  });

  it('forwards plain HTTP with an absolute URL to a listed host on port 80, and decides on the URL, never the Host header', async () => {
    const r = await rig();
    const ok = await r.send('GET http://registry.npmjs.org/pkg HTTP/1.1\r\nHost: example.com\r\nProxy-Connection: keep-alive\r\n\r\n');
    expect(ok).toContain('UP:GET /pkg HTTP/1.1');
    expect(ok).toContain('Host: registry.npmjs.org');
    expect(ok).not.toContain('example.com');
    expect(r.dialed).toEqual([{ ip: '203.0.113.5', port: 80 }]);
    const lie = await r.send('GET http://example.com/ HTTP/1.1\r\nHost: registry.npmjs.org\r\n\r\n');
    expect(lie).toMatch(/^HTTP\/1\.1 403 /);
    expect(r.dialed).toHaveLength(1);
    const port = await r.send('GET http://registry.npmjs.org:8080/ HTTP/1.1\r\n\r\n');
    expect(port).toMatch(/^HTTP\/1\.1 403 /);
  });

  it('refuses when any answer is a forbidden address, and never dials; also in report mode', async () => {
    const r = await rig();
    r.setAnswers({ 'registry.npmjs.org': ['203.0.113.5', '169.254.169.254'], 'example.com': ['127.0.0.1'] });
    expect(await r.send('CONNECT registry.npmjs.org:443 HTTP/1.1\r\n\r\n')).toMatch(/^HTTP\/1\.1 403 /);
    r.setList({ phase: 'deps', mode: 'report', hosts: [] });
    expect(await r.send('CONNECT example.com:443 HTTP/1.1\r\n\r\n')).toMatch(/^HTTP\/1\.1 403 /);
    expect(r.dialed).toEqual([]);
    expect(r.log().every((l) => LINE.test(l) && l.includes(' refused '))).toBe(true);
  });

  it('refuses a name that does not resolve', async () => {
    const r = await rig({ phase: 'deps', mode: 'enforce', hosts: ['nowhere.example'] });
    expect(await r.send('CONNECT nowhere.example:443 HTTP/1.1\r\n\r\n')).toMatch(/^HTTP\/1\.1 403 /);
    expect(r.log()[0]).toMatch(/ refused nowhere\.example 443$/);
  });

  it('report mode lets an unlisted host through and logs would-refuse', async () => {
    const r = await rig({ phase: 'tests', mode: 'report', hosts: [] });
    const out = await r.send('CONNECT example.com:443 HTTP/1.1\r\n\r\n', { then: 'x' });
    expect(out).toMatch(/^HTTP\/1\.1 200 /);
    expect(r.dialed).toEqual([{ ip: '203.0.113.6', port: 443 }]);
    expect(r.log()[0]).toMatch(/ tests would-refuse example\.com 443$/);
  });

  it('reads the list file again on every request (the trusted step changes the phase by replacing it)', async () => {
    const r = await rig();
    expect(await r.send('CONNECT registry.npmjs.org:443 HTTP/1.1\r\n\r\n')).toMatch(/^HTTP\/1\.1 200 /);
    r.setList({ phase: 'tests', mode: 'enforce', hosts: [] });
    expect(await r.send('CONNECT registry.npmjs.org:443 HTTP/1.1\r\n\r\n')).toMatch(/^HTTP\/1\.1 403 /);
    expect(r.log().map((l) => l.split(' ')[1])).toEqual(['deps', 'tests']);
  });

  it('a missing, unreadable or malformed list file refuses everything', async () => {
    const r = await rig();
    for (const bad of [() => writeFileSync(r.listFile, '{not json'), () => writeFileSync(r.listFile, JSON.stringify({ phase: 'deps', mode: 'enforce', hosts: 'registry.npmjs.org' })), () => writeFileSync(r.listFile, JSON.stringify({ phase: 'deps', mode: 'enforce', hosts: [1] }))]) {
      bad();
      expect(await r.send('CONNECT registry.npmjs.org:443 HTTP/1.1\r\n\r\n')).toMatch(/^HTTP\/1\.1 403 /);
    }
    const dirList = join(r.dir, 'asdir');
    mkdirSync(dirList);
    const p2 = await startProxy({ port: 0, listFile: dirList, logFile: join(r.dir, 'p2.log'), resolve: async () => ['203.0.113.5'], dial: () => net.connect(1, '127.0.0.1') });
    closers.push(() => p2.close());
    const s = await new Promise<string>((res) => {
      const c = net.connect(p2.port, '127.0.0.1');
      let o = '';
      c.on('data', (d) => (o += d));
      c.on('close', () => res(o));
      c.on('error', () => res(o));
      c.write('CONNECT registry.npmjs.org:443 HTTP/1.1\r\n\r\n');
      setTimeout(() => c.destroy(), 500);
    });
    expect(s).toMatch(/^HTTP\/1\.1 403 /);
    expect(r.dialed).toEqual([]);
  });

  it('closes the socket and logs exactly one "refused ?" line for malformed requests (Review Focus 4)', async () => {
    const evil = [
      `CONNECT registry.npmjs.org:443 ${'A'.repeat(9000)} HTTP/1.1\r\n\r\n`,
      `CONNECT ${'a'.repeat(9000)}:443 HTTP/1.1\r\n\r\n`,
      'CONNECT 1.1.1.1:443 HTTP/1.1\r\n\r\n',
      'CONNECT [::1]:443 HTTP/1.1\r\n\r\n',
      'GET http://127.0.0.1/ HTTP/1.1\r\n\r\n',
      'CONNECT evil.com\n2020-01-01T00:00:00.000Z deps allowed registry.npmjs.org 443:443 HTTP/1.1\r\n\r\n',
      'CONNECT evil.com\r\n2020-01-01T00:00:00.000Z deps allowed registry.npmjs.org 443 HTTP/1.1\r\n\r\n',
      'CONNECT evil\x00.com:443 HTTP/1.1\r\n\r\n',
      'CONNECT evil\x1b[31m.com:443 HTTP/1.1\r\n\r\n',
      'CONNECT *.npmjs.org:443 HTTP/1.1\r\n\r\n',
      'CONNECT user@registry.npmjs.org:443 HTTP/1.1\r\n\r\n',
      'GET http://user:pw@registry.npmjs.org/ HTTP/1.1\r\n\r\n',
      'GET /relative HTTP/1.1\r\nHost: registry.npmjs.org\r\n\r\n',
      'GET https://registry.npmjs.org/ HTTP/1.1\r\n\r\n',
      'CONNECT registry.npmjs.org:443 HTTP/1.1\r\nX: ::error::boom\x07\r\n\r\n',
      'hello\r\n\r\n',
    ];
    for (const raw of evil) {
      const r = await rig();
      const out = await r.send(raw);
      expect(out, JSON.stringify(raw.slice(0, 60))).toBe('');
      const log = r.log();
      expect(log, JSON.stringify(raw.slice(0, 60))).toHaveLength(1);
      expect(log[0]).toMatch(LINE);
      expect(log[0]).toMatch(/ refused \? \?$/);
      expect(r.dialed).toEqual([]);
    }
  });

  it('never writes a value of the request to the log but a validated host name and a numeric port', async () => {
    const r = await rig();
    await r.send('CONNECT evil.example:443 HTTP/1.1\r\nUser-Agent: `rm -rf` @everyone <b>\r\n\r\n');
    await r.send('GET http://evil.example/@x?`a`=<b> HTTP/1.1\r\n\r\n');
    expect(r.log().join('\n')).not.toMatch(/[@`<>]|rm -rf|everyone/);
    expect(r.log().every((l) => LINE.test(l))).toBe(true);
  });

  const EXT = Object.values(os.networkInterfaces()).flat().find((i) => i !== undefined && i.family === 'IPv4' && !i.internal);
  it.skipIf(EXT === undefined)('listens on 127.0.0.1 only (skipped: this machine has no non-loopback IPv4 address to try)', async () => {
    const r = await rig();
    const ext = EXT!;
    const err = await new Promise<string>((res) => {
      const c = net.connect(r.port, ext.address);
      c.on('connect', () => {
        c.destroy();
        res('connected');
      });
      c.on('error', (e) => res((e as NodeJS.ErrnoException).code ?? 'error'));
    });
    expect(err).toBe('ECONNREFUSED');
  });
});

describe('factory net proxy (CLI)', () => {
  it('refuses a missing or a bad option', async () => {
    expect(await main(['net', 'proxy', '--port', '0'])).toBe(2);
    expect(await main(['net', 'proxy', '--port', 'x', '--list', 'a', '--log', 'b'])).toBe(2);
  });
});
