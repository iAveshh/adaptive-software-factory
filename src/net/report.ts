import net from 'node:net';
import { z } from 'zod';
import { isHostName } from './hosts.js';

export const NETWORK_KINDS = ['deps', 'tests', 'build', 'format', 'baseline', 'review', 'deploy'] as const;
export type NetworkKind = (typeof NETWORK_KINDS)[number];

/** `network.json`, a CI-owned record: per run, the hosts the limit refused (or would have, in report mode). */
export interface NetworkRecord {
  runs: { stage: string; kind: string; mode: string; refused: { host: string; count: number }[] }[];
}

export const networkRecordSchema = z.strictObject({
  runs: z.array(
    z.strictObject({
      stage: z.string().max(40),
      kind: z.string().max(20),
      mode: z.string().max(20),
      refused: z.array(z.strictObject({ host: z.string().max(253), count: z.number().int().min(1) })).max(51),
    }),
  ),
});

/** At most this many distinct hosts per run are kept; the rest are counted under `?`. */
const MAX_HOSTS_PER_RUN = 50;
/** At most this many hosts are named in the pull request's line. */
const MAX_HOSTS_SHOWN = 20;
const PROXY_LINE = /^(\S+) (\S+) (refused|would-refuse|allowed) (.+) (\S+)$/;

function add(into: Map<string, number>, host: string, n = 1): void {
  const key = host === '?' || into.has(host) || into.size < MAX_HOSTS_PER_RUN ? host : '?';
  into.set(key, (into.get(key) ?? 0) + n);
}

const sorted = (m: Map<string, number>): { host: string; count: number }[] =>
  [...m.entries()].map(([host, count]) => ({ host, count })).sort((a, b) => b.count - a.count);

/**
 * The refused hosts of the proxy's log lines (see src/net/proxy.ts for the format). The text after the verdict is the
 * host only when it is a valid host name, else `?`: a forged line inside a host name is one entry, not two.
 */
export function parseProxyLog(text: string): { host: string; count: number }[] {
  const m = new Map<string, number>();
  for (const line of text.split('\n')) {
    const p = PROXY_LINE.exec(line);
    if (p === null || p[3] === 'allowed') continue;
    add(m, isHostName(p[4]!) ? p[4]! : '?');
  }
  return sorted(m);
}

/** Kernel reject lines (the rule's log prefix FXNET) carry an address, not a name: each is one call to `?`. */
export function countKernelLog(text: string): number {
  return text.split('\n').filter((l) => l.includes('FXNET ')).length;
}

/** The refused hosts of one run: the proxy's new lines and the kernel's new reject lines. */
export function runRefused(proxyText: string, kernelText: string): { host: string; count: number }[] {
  const m = new Map<string, number>();
  for (const e of parseProxyLog(proxyText)) add(m, e.host, e.count);
  const k = countKernelLog(kernelText);
  if (k > 0) add(m, '?', k);
  return sorted(m);
}

/**
 * The line (or two) of the pull request's facts block. null: no record, or the limit is off. The second line is
 * always there with the first: the deploy list reports and never enforces (design, "Deploy").
 */
export function networkFactLine(r: NetworkRecord | null, mode: string): string | null {
  if (r === null || mode === 'off') return null;
  const byKind = new Map<string, Map<string, number>>();
  let total = 0;
  for (const run of r.runs) {
    const hosts = byKind.get(run.kind) ?? new Map<string, number>();
    byKind.set(run.kind, hosts);
    for (const e of run.refused) {
      const host = isHostName(e.host) ? e.host : '?';
      hosts.set(host, (hosts.get(host) ?? 0) + e.count);
      total += e.count;
    }
  }
  let shown = 0;
  let more = 0;
  const parts: string[] = [];
  for (const [kind, hosts] of byKind) {
    const names: string[] = [];
    for (const { host } of sorted(hosts)) {
      if (shown < MAX_HOSTS_SHOWN) {
        names.push(`\`${host}\``);
        shown++;
      } else more++;
    }
    if (names.length > 0) parts.push(`${kind}: ${names.join(', ')}`);
  }
  const detail = total === 0 ? '' : ` (${parts.join('; ')}${more > 0 ? `${parts.length > 0 ? ', ' : ''}and ${more} more` : ''})`;
  const count = total === 0 ? 'no call refused' : `${total} ${total === 1 ? 'call' : 'calls'} refused${detail}`;
  return `Network: ${count}${mode === 'report' ? ' (reported, not enforced)' : ''}\nDeploy network: reported, not enforced`;
}

/** What `selfcheck` does: a direct call to a public address and a proxy request for a host that must be refused. */
export interface SelfcheckOptions {
  proxy: string;
  refusedHost: string;
  direct?: { host: string; port: number };
  timeoutMs?: number;
}

/** A public address the direct call goes to; only the connect is tried, nothing is sent. */
const DIRECT_DEFAULT = { host: '1.1.1.1', port: 443 };

/** True only when the connection failed with an error (a refusal). A timeout is not a refusal: it proves nothing. */
function directFails(t: { host: string; port: number }, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect(t.port, t.host);
    const done = (blocked: boolean): void => {
      s.destroy();
      resolve(blocked);
    };
    s.setTimeout(timeoutMs, () => done(false));
    s.once('connect', () => done(false));
    s.once('error', () => done(true));
  });
}

/** True only when the proxy answered `403` to a CONNECT for the host. Anything else, no answer included, is false. */
function proxyRefuses(proxy: URL, host: string, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect(Number(proxy.port), proxy.hostname);
    let out = '';
    const done = (ok: boolean): void => {
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(timeoutMs, () => done(false));
    s.once('error', () => done(false));
    s.once('close', () => done(/^HTTP\/1\.[01] 403 /.test(out)));
    s.on('data', (d) => {
      out += d.toString('latin1');
      if (out.includes('\r\n')) done(/^HTTP\/1\.[01] 403 /.test(out));
    });
    s.once('connect', () => s.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\n\r\n`));
  });
}

/** Exit code: 0 only when both hold. Run as the limited account. */
export async function selfcheck(o: SelfcheckOptions): Promise<number> {
  const timeoutMs = o.timeoutMs ?? 5000;
  const [blocked, refused] = await Promise.all([directFails(o.direct ?? DIRECT_DEFAULT, timeoutMs), proxyRefuses(new URL(o.proxy), o.refusedHost, timeoutMs)]);
  return blocked && refused ? 0 : 1;
}
