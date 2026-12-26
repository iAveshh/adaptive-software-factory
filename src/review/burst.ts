import { scrubSecrets } from '../evidence/scrub.js';
import { holdsSecret, HTTP_METHODS, HTTP_TIMEOUT_MS, parseHeader, readCapped, ReviewHttpRefused, reviewUrl, type FetchLike, type HttpMethod } from './http.js';

/**
 * `zforge review burst`: many requests to the app zforge started, all at once, while the ready URL is probed, so the
 * reviewer can see deadlocks, lost or double writes and stalls. Every request passes the guards of `review http`.
 */

export const BURST_MAX_REQUESTS = 50;
export const BURST_MAX_TOTAL = 100;
export const BURST_TOTAL_MS = 60_000;
const PROBE_EVERY_MS = 250;
const PROBES_BEFORE = 3;
const PROBE_BEFORE_TIMEOUT_MS = 5_000;
const SAMPLES = 3;
const SAMPLE_CAP = 500;

export interface BurstRequest { method: HttpMethod; path: string; url: string; headers: [string, string][]; body?: Uint8Array }

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const refuse = (why: string): never => { throw new ReviewHttpRefused(why); };

/** The requests of a burst file, each `times` over, interleaved; refused as a whole when any of them may not be sent. */
export function parseBurst(text: string, origin: string, secrets: string[]): BurstRequest[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    return refuse('the burst file is not valid JSON');
  }
  const list = isObject(raw) ? raw['requests'] : undefined;
  if (!Array.isArray(list) || list.length < 1 || list.length > BURST_MAX_REQUESTS) return refuse(`"requests" must be a list of 1 to ${BURST_MAX_REQUESTS} requests`);
  const times = (raw as Record<string, unknown>)['times'] ?? 1;
  if (typeof times !== 'number' || !Number.isInteger(times) || times < 1) return refuse('"times" must be a whole number above 0');
  if (list.length * times > BURST_MAX_TOTAL) return refuse(`a burst sends at most ${BURST_MAX_TOTAL} requests in total (requests times "times")`);
  const clean = (what: string, s: string): string => (holdsSecret(s, secrets) ? refuse(`a ${what} holds a secret value or a malformed %-escape; nothing was sent`) : s);
  const requests = list.map((r): BurstRequest => {
    if (!isObject(r) || typeof r['method'] !== 'string' || typeof r['path'] !== 'string') return refuse('each request needs a "method" and a "path"');
    const method = r['method'].toUpperCase();
    if (!(HTTP_METHODS as readonly string[]).includes(method)) return refuse(`method must be one of ${HTTP_METHODS.join('|')}`);
    const url = reviewUrl(r['path'], origin);
    const given = r['headers'] ?? {};
    if (!isObject(given)) return refuse('"headers" must be an object of header names and values');
    const headers = Object.entries(given).map(([name, value]) => {
      if (!/^[A-Za-z0-9-]{1,64}$/.test(name) || typeof value !== 'string') return refuse(`invalid header ${JSON.stringify(name)}`);
      const h = parseHeader(`${name}: ${value}`);
      clean('header', h[1]);
      return h;
    });
    const body = r['body'];
    if (body !== undefined && typeof body !== 'string') return refuse('"body" must be a string');
    if (body !== undefined && (method === 'GET' || method === 'HEAD')) return refuse(`a ${method} request takes no body`);
    clean('path', r['path']);
    return { method: method as HttpMethod, path: r['path'], url, headers, ...(body === undefined ? {} : { body: new TextEncoder().encode(clean('body', body)) }) };
  });
  return Array.from({ length: times }, () => requests).flat();
}

interface Answer { status: number | null; timedOut: boolean; ms: number; body: string }

export interface BurstResult {
  answers: (Answer & { method: HttpMethod; path: string })[];
  before: Answer[];
  during: Answer[];
}

/** Sends every request at once, probing `ready` before and while they run. Ends within `totalMs`. */
export async function runBurst(o: { requests: BurstRequest[]; ready: string; fetchImpl?: FetchLike; timeoutMs?: number; totalMs?: number }): Promise<BurstResult> {
  const f: FetchLike = o.fetchImpl ?? ((url, init) => fetch(url, init as RequestInit));
  const timeoutMs = o.timeoutMs ?? HTTP_TIMEOUT_MS;
  const end = AbortSignal.timeout(o.totalMs ?? BURST_TOTAL_MS);
  const send = async (r: { method: string; url: string; headers: [string, string][]; body?: Uint8Array }, ms: number): Promise<Answer> => {
    const started = Date.now();
    const signal = AbortSignal.any([end, AbortSignal.timeout(ms)]);
    try {
      const res = await f(r.url, { method: r.method, headers: Object.fromEntries(r.headers), ...(r.body === undefined ? {} : { body: r.body }), redirect: 'manual', signal });
      const { body } = await readCapped(res);
      return { status: res.status, timedOut: false, ms: Date.now() - started, body };
    } catch {
      return { status: null, timedOut: signal.aborted, ms: Date.now() - started, body: '' };
    }
  };
  const probe = (ms: number): Promise<Answer> => send({ method: 'GET', url: o.ready, headers: [] }, ms);
  const before: Answer[] = [];
  for (let i = 0; i < PROBES_BEFORE && !end.aborted; i++) before.push(await probe(Math.min(timeoutMs, PROBE_BEFORE_TIMEOUT_MS)));
  const running = o.requests.map(async (r) => ({ ...(await send(r, timeoutMs)), method: r.method, path: r.path }));
  const probes = [probe(timeoutMs)];
  const timer = setInterval(() => { probes.push(probe(timeoutMs)); }, PROBE_EVERY_MS);
  let answers: BurstResult['answers'];
  try {
    answers = await Promise.all(running);
  } finally {
    clearInterval(timer);
  }
  return { answers, before, during: await Promise.all(probes) };
}

const slowest = (a: Answer[]): number => a.reduce((m, x) => Math.max(m, x.ms), 0);

/** The result as the reviewer reads it: counts, times, the ready URL and up to SAMPLES scrubbed 5xx bodies. */
export function burstText(r: BurstResult, secrets: string[]): string {
  const counts = new Map<string, number>();
  for (const a of r.answers) {
    const key = a.status === null ? `no answer (${a.timedOut ? 'timed out' : 'error'})` : String(a.status);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const times = r.answers.map((a) => a.ms).sort((a, b) => a - b);
  const unanswered = r.during.filter((p) => p.status === null).length;
  const lines = [
    `Sent ${r.answers.length} requests at once.`,
    ...[...counts].map(([k, n]) => `${k}: ${n}`),
    `Time: slowest ${times.at(-1) ?? 0} ms, median ${times[Math.floor((times.length - 1) / 2)] ?? 0} ms`,
    `Ready URL: slowest before ${slowest(r.before)} ms, slowest during ${slowest(r.during)} ms (${r.during.length} probes during${unanswered > 0 ? `, ${unanswered} unanswered` : ''})`,
  ];
  for (const a of r.answers.filter((x) => x.status !== null && x.status >= 500).slice(0, SAMPLES)) {
    // Scrubbed before the cut, so a secret the cut would split is still found.
    lines.push('', `Sample of a ${a.status} (${a.method} ${a.path}):`, scrubSecrets(a.body, secrets).slice(0, SAMPLE_CAP));
  }
  return `${scrubSecrets(lines.join('\n'), secrets)}\n`;
}

/** The lines of a burst for the trusted log: one per path and status that answered, one for the burst when it reached the app. */
export function burstLog(r: BurstResult): Record<string, unknown>[] {
  const paths = new Map<string, Record<string, unknown> & { count: number }>();
  for (const a of r.answers) {
    if (a.status === null) continue;
    const path = a.path.slice(0, 200);
    const key = `${a.method} ${path} ${a.status}`;
    const had = paths.get(key);
    if (had === undefined) paths.set(key, { kind: 'burst-request', method: a.method, path, status: a.status, count: 1 });
    else had.count++;
  }
  const reached = r.answers.some((a) => a.status !== null || a.timedOut);
  return [...paths.values(), ...(reached ? [{ kind: 'burst', sent: r.answers.length }] : [])];
}
