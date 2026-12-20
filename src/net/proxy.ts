import { appendFileSync, readFileSync } from 'node:fs';
import { lookup } from 'node:dns/promises';
import net from 'node:net';
import { isHostName } from './hosts.js';

/** A request head over this size is refused (the request line and headers together). */
export const MAX_HEAD_BYTES = 8192;
const HEAD_WAIT_MS = 15_000;
const CONNECT_PORT = 443;
const HTTP_PORT = 80;

/** The eight 16-bit groups of an IPv6 address, or null when it does not parse. An embedded IPv4 tail is two groups. */
function groups6(ip: string): number[] | null {
  let s = ip.split('%')[0]!;
  const dot = s.lastIndexOf('.');
  if (dot !== -1) {
    const colon = s.lastIndexOf(':');
    const v4 = s.slice(colon + 1);
    if (net.isIPv4(v4) === false) return null;
    const [a, b, c, d] = v4.split('.').map(Number) as [number, number, number, number];
    s = `${s.slice(0, colon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] === '' ? [] : halves[0]!.split(':');
  const tail = halves.length === 2 ? (halves[1] === '' ? [] : halves[1]!.split(':')) : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 2 ? fill < 1 : fill !== 0) return null;
  const all = [...head, ...Array<string>(halves.length === 2 ? fill : 0).fill('0'), ...tail];
  if (all.length !== 8 || !all.every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return null;
  return all.map((g) => parseInt(g, 16));
}

function forbiddenV4(o: [number, number, number, number]): boolean {
  const [a, b, c] = o;
  return (
    (a === 192 && b === 0 && c === 0) || (a === 198 && (b === 18 || b === 19)) ||
    a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) || a >= 224
  );
}

/**
 * True for loopback, link-local, private and unique-local addresses, the unspecified address, the carrier-grade NAT
 * range, multicast and reserved ranges, IPv4-mapped (and NAT64) forms of them, and anything that does not parse.
 */
export function forbiddenAddress(ip: string): boolean {
  if (net.isIPv4(ip)) return forbiddenV4(ip.split('.').map(Number) as [number, number, number, number]);
  if (!net.isIPv6(ip)) return true;
  const g = groups6(ip);
  if (g === null) return true;
  const embedded = (hi: number, lo: number): boolean => forbiddenV4([hi >> 8, hi & 255, lo >> 8, lo & 255]);
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) {
    // ::ffff:a.b.c.d (mapped), ::a.b.c.d (compatible), :: and ::1
    return g[5] === 0xffff ? embedded(g[6]!, g[7]!) : g.slice(0, 7).every((x) => x === 0) || embedded(g[6]!, g[7]!) || g[6] === 0;
  }
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return embedded(g[6]!, g[7]!);
  const first = g[0]!;
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return true; // 64:ff9b:1::/48 (local-use NAT64)
  if (first === 0x2002) return true; // 6to4
  if (first === 0x2001 && g[1] === 0xdb8) return true; // documentation
  if (first === 0x100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // discard-only 100::/64
  if (g.slice(0, 4).every((x) => x === 0) && g[4] === 0xffff && g[5] === 0) return true; // ::ffff:0:0:0/96 (SIIT)
  if ((first & 0xffc0) === 0xfec0) return true; // fec0::/10 (site-local)
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00;
}

interface List {
  phase: string;
  mode: 'enforce' | 'report';
  hosts: Set<string>;
}

/** The list file, read again on every request. Missing, unreadable or malformed: an empty enforcing list, so it refuses all. */
function readList(file: string): List {
  const none: List = { phase: '?', mode: 'enforce', hosts: new Set() };
  try {
    const j = JSON.parse(readFileSync(file, 'utf8')) as { phase?: unknown; mode?: unknown; hosts?: unknown };
    if (!Array.isArray(j.hosts) || !j.hosts.every((h) => typeof h === 'string')) return none;
    const phase = typeof j.phase === 'string' && /^[a-z]{1,16}$/.test(j.phase) ? j.phase : '?';
    return { phase, mode: j.mode === 'report' ? 'report' : 'enforce', hosts: new Set((j.hosts as string[]).map((h) => h.toLowerCase())) };
  } catch {
    return none;
  }
}

export interface ProxyOptions {
  port: number;
  listFile: string;
  logFile: string;
  resolve?: (host: string) => Promise<string[]>;
  dial?: (ip: string, port: number) => net.Socket;
}

const defaultResolve = async (host: string): Promise<string[]> => (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);
const defaultDial = (ip: string, port: number): net.Socket => net.connect({ host: ip, port });

interface Target {
  kind: 'connect' | 'http';
  host: string;
  port: number;
  /** For plain HTTP: the request line to send upstream. */
  line?: string;
}

/** The request line's target, or null when the request is malformed (the caller then closes the socket). */
function parseTarget(line: string): Target | null {
  let m = /^CONNECT ([^\s/@?#]+):(\d{1,5}) HTTP\/1\.[01]$/.exec(line);
  if (m !== null) return validTarget('connect', m[1]!, m[2]!);
  m = /^([A-Z]{3,10}) http:\/\/([^\s/:@?#]+)(?::(\d{1,5}))?(\/[^\s]*)? (HTTP\/1\.[01])$/.exec(line);
  if (m !== null) {
    const t = validTarget('http', m[2]!, m[3] ?? String(HTTP_PORT));
    return t === null ? null : { ...t, line: `${m[1]} ${m[4] ?? '/'} ${m[5]}` };
  }
  return null;
}

function validTarget(kind: Target['kind'], rawHost: string, rawPort: string): Target | null {
  const host = rawHost.toLowerCase();
  const port = Number(rawPort);
  if (!isHostName(host) || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { kind, host, port };
}

export async function startProxy(o: ProxyOptions): Promise<{ port: number; close(): Promise<void> }> {
  const resolve = o.resolve ?? defaultResolve;
  const dial = o.dial ?? defaultDial;
  const sockets = new Set<net.Socket>();
  const log = (phase: string, verdict: string, host: string, port: string): void => {
    try {
      appendFileSync(o.logFile, `${new Date().toISOString()} ${phase} ${verdict} ${host} ${port}\n`);
    } catch {
      // A log that cannot be written must not open the proxy: the decision was already made.
    }
  };

  const handle = async (client: net.Socket, head: Buffer, rest: Buffer): Promise<void> => {
    const lines = head.toString('latin1').split('\r\n');
    const list = readList(o.listFile);
    // Control characters anywhere in the head (a forged line, a terminal escape, a workflow command) close the socket.
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|\n/.test(lines.join('')) || lines.some((l) => l.includes('\r'))) return refuseClosed(client, list.phase);
    const target = parseTarget(lines[0]!);
    if (target === null) return refuseClosed(client, list.phase);
    const portOk = target.kind === 'connect' ? target.port === CONNECT_PORT : target.port === HTTP_PORT;
    const listed = list.hosts.has(target.host);
    const wouldRefuse = !listed || !portOk;
    if (wouldRefuse && list.mode === 'enforce') {
      log(list.phase, 'refused', target.host, String(target.port));
      deny(client);
      return;
    }
    let ip: string;
    try {
      const answers = await resolve(target.host);
      if (answers.length === 0 || answers.some(forbiddenAddress)) throw new Error('refused address');
      ip = answers[0]!;
    } catch {
      log(list.phase, 'refused', target.host, String(target.port));
      deny(client);
      return;
    }
    log(list.phase, wouldRefuse ? 'would-refuse' : 'allowed', target.host, String(target.port));
    const up = dial(ip, target.port);
    sockets.add(up);
    up.on('close', () => sockets.delete(up));
    up.on('error', () => client.destroy());
    client.on('error', () => up.destroy());
    client.on('close', () => up.destroy());
    up.on('close', () => client.destroy());
    up.once('connect', () => {
      if (target.kind === 'connect') {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      } else {
        // One request per connection, to the host the request line named: the client's own Host header is dropped.
        const keep = lines.slice(1).filter((l) => l !== '' && !/^(host|connection|proxy-connection|proxy-authorization|keep-alive):/i.test(l));
        up.write([target.line!, `Host: ${target.host}`, ...keep, 'Connection: close', '', ''].join('\r\n'), 'latin1');
      }
      if (rest.length > 0) up.write(rest);
      up.pipe(client);
      client.pipe(up);
    });
  };

  /** A 403 and close. The client was paused: it is resumed (and its data dropped) so that the close can finish. */
  const deny = (client: net.Socket): void => {
    client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    client.resume();
  };

  const refuseClosed = (client: net.Socket, phase: string): void => {
    log(phase, 'refused', '?', '?');
    client.destroy();
  };

  const server = net.createServer((client) => {
    sockets.add(client);
    client.on('close', () => sockets.delete(client));
    client.on('error', () => undefined);
    let buf = Buffer.alloc(0);
    client.setTimeout(HEAD_WAIT_MS, () => client.destroy());
    const onData = (d: Buffer): void => {
      buf = Buffer.concat([buf, d]);
      const end = buf.indexOf('\r\n\r\n');
      if (end === -1 && buf.length <= MAX_HEAD_BYTES) return;
      client.off('data', onData);
      client.pause();
      client.setTimeout(0);
      // The client stays paused until pipe() attaches (after the upstream connects): a body that arrives sooner waits.
      if (end === -1 || end + 4 > MAX_HEAD_BYTES) {
        refuseClosed(client, readList(o.listFile).phase);
        return;
      }
      handle(client, buf.subarray(0, end), buf.subarray(end + 4)).catch(() => client.destroy());
    };
    client.on('data', onData);
  });
  await new Promise<void>((res, rej) => {
    server.once('error', rej);
    server.listen(o.port, '127.0.0.1', res);
  });
  return {
    port: (server.address() as net.AddressInfo).port,
    close: () =>
      new Promise<void>((res) => {
        for (const s of sockets) s.destroy();
        server.close(() => res());
      }),
  };
}
