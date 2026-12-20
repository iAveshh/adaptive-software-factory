import { closeSync, existsSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs';
import { Blocked, UsageError, parse, required } from './context.js';
import { isHostName } from '../net/hosts.js';
import { startProxy } from '../net/proxy.js';
import { NETWORK_KINDS, networkRecordSchema, runRefused, selfcheck, type NetworkRecord } from '../net/report.js';

/** `factory net proxy --port n --list file --log file`: runs until killed. */
export async function netProxy(argv: string[]): Promise<number> {
  const v = parse(argv, { port: { type: 'string' }, list: { type: 'string' }, log: { type: 'string' } });
  const portText = required(v, 'port');
  if (!/^\d{1,5}$/.test(portText) || Number(portText) > 65535) throw new UsageError('--port must be a whole number from 0 to 65535');
  const p = await startProxy({ port: Number(portText), listFile: required(v, 'list'), logFile: required(v, 'log') });
  process.stdout.write(`listening 127.0.0.1:${p.port}\n`);
  const stop = (): void => {
    void p.close().then(() => process.exit(0));
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  return new Promise<number>(() => undefined);
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost']);

/** `factory net selfcheck --proxy <url> --refused-host <host>`: exit 0 only when the limit holds, as this account sees it. */
export async function netSelfcheck(argv: string[]): Promise<number> {
  const v = parse(argv, { proxy: { type: 'string' }, 'refused-host': { type: 'string' } });
  const proxy = required(v, 'proxy');
  const host = required(v, 'refused-host');
  let u: URL;
  try {
    u = new URL(proxy);
  } catch {
    throw new UsageError('--proxy must be a URL such as http://127.0.0.1:8899');
  }
  if (u.protocol !== 'http:' || !LOOPBACK.has(u.hostname) || !/^\d{1,5}$/.test(u.port)) throw new UsageError('--proxy must be http://127.0.0.1:<port>');
  if (!isHostName(host)) throw new UsageError('--refused-host must be an exact host name');
  const code = await selfcheck({ proxy, refusedHost: host });
  process.stderr.write(code === 0 ? '' : 'network self-check failed: a direct call was not refused, or the proxy did not refuse the test host\n');
  return code;
}

const STAGE_RE = /^[a-z][a-z0-9-]{0,39}$/;
const MAX_LOG = 8 << 20;

function readLines(file: string): string[] {
  try {
    const fd = openSync(file, 'r');
    try {
      const buf = Buffer.alloc(MAX_LOG);
      const n = readSync(fd, buf, 0, MAX_LOG, 0);
      const lines = buf.subarray(0, n).toString('utf8').split('\n');
      if (lines[lines.length - 1] === '') lines.pop();
      return lines;
    } finally {
      closeSync(fd);
    }
  } catch {
    return [];
  }
}

/**
 * `factory net report --proxy-log f --kernel-log f --from-line n --stage s --kind k --mode m --record network.json`:
 * adds this run to the record and prints the next --from-line. `--from-line` counts lines of the proxy log already
 * reported; the kernel log is read whole (the trusted step passes only this run's reject lines).
 */
export async function netReport(argv: string[]): Promise<number> {
  const v = parse(argv, {
    'proxy-log': { type: 'string' }, 'kernel-log': { type: 'string' }, 'from-line': { type: 'string' }, stage: { type: 'string' },
    kind: { type: 'string' }, mode: { type: 'string' }, record: { type: 'string' },
  });
  const [plog, klog, from, stage, kind, mode, recordFile] = ['proxy-log', 'kernel-log', 'from-line', 'stage', 'kind', 'mode', 'record'].map((k) => required(v, k)) as [string, string, string, string, string, string, string];
  if (!/^\d{1,9}$/.test(from)) throw new UsageError('--from-line must be a whole number');
  if (!STAGE_RE.test(stage)) throw new UsageError('--stage must be a stage name');
  if (!(NETWORK_KINDS as readonly string[]).includes(kind)) throw new UsageError(`--kind must be one of ${NETWORK_KINDS.join(', ')}`);
  if (!['off', 'report', 'enforce'].includes(mode)) throw new UsageError('--mode must be off, report or enforce');
  let record: NetworkRecord = { runs: [] };
  if (existsSync(recordFile)) {
    const parsed = networkRecordSchema.safeParse(safeJson(readFileSync(recordFile, 'utf8')));
    if (!parsed.success) throw new Blocked('network record unreadable', [`${recordFile} is not a network record`]);
    record = parsed.data;
  }
  const lines = readLines(plog);
  const kernel = readLines(klog).join('\n');
  record.runs.push({ stage, kind, mode, refused: runRefused(lines.slice(Number(from)).join('\n'), kernel) });
  writeFileSync(recordFile, `${JSON.stringify(record)}\n`);
  process.stdout.write(`${lines.length}\n`);
  return 0;
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s) as unknown;
  } catch {
    return null;
  }
}
