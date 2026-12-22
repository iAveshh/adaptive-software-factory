import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { Blocked, UsageError, parse, required } from './context.js';
import { isHostName } from '../net/hosts.js';
import { ownTree } from '../net/own.js';
import { networkLines } from './pr-body.js';
import { startProxy } from '../net/proxy.js';
import { NETWORK_KINDS, NETWORK_MODES, STAGE_RE, networkRecordSchema, runRefused, selfcheckReport, type NetworkRecord } from '../net/report.js';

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
  const { code, lines } = await selfcheckReport({ proxy, refusedHost: host });
  process.stderr.write(lines.map((l) => `${l}\n`).join(''));
  process.stderr.write(code === 0 ? '' : 'network self-check failed: a direct call was not refused, or the proxy did not refuse the test host\n');
  return code;
}

/**
 * `factory net own --tree <abs>` (trusted, the runner's user): no file of the work tree stays writable to another account
 * (see src/net/own.ts). Exit 1 when something is left that is not ours, writable by group or others, or unreadable.
 */
export async function netOwn(argv: string[]): Promise<number> {
  const tree = required(parse(argv, { tree: { type: 'string' } }), 'tree');
  if (!isAbsolute(tree)) throw new UsageError('--tree must be an absolute path');
  const { replaced, bad } = ownTree(tree);
  process.stdout.write(`net own: ${replaced} hard-linked files got a copy of their own\n`);
  if (bad.length === 0) return 0;
  // File names are the change's: no control character and no workflow command reaches the log.
  const shown = bad.slice(0, 20).map((n) => n.replace(/[^\x20-\x7e]/g, '?').replace(/::/g, ': :').slice(0, 200));
  process.stderr.write(`net own: ${bad.length} entries of the work tree are not ours, writable by group or others, or unreadable: ${shown.join(', ')}\n`);
  return 1;
}

const MAX_LOG = 8 << 20;

/** The lines of a log, at most 8 MB of it. `cut`: the file is larger than what was read, or its last line is partial. */
function readLines(file: string): { lines: string[]; cut: boolean } {
  try {
    const fd = openSync(file, 'r');
    try {
      const buf = Buffer.alloc(MAX_LOG);
      const n = readSync(fd, buf, 0, MAX_LOG, 0);
      const cut = fstatSync(fd).size > n || (n > 0 && buf[n - 1] !== 0x0a);
      const lines = buf.subarray(0, n).toString('utf8').split('\n');
      if (lines[lines.length - 1] === '') lines.pop();
      return { lines, cut };
    } finally {
      closeSync(fd);
    }
  } catch {
    return { lines: [], cut: false };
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
    kind: { type: 'string' }, mode: { type: 'string' }, record: { type: 'string' }, unknown: { type: 'boolean' },
  });
  // --unknown: this run's log could not be read (the trusted step's own report failed): record the run as unknown, never as clean.
  const unknown = v['unknown'] === true;
  const [stage, kind, mode, recordFile] = ['stage', 'kind', 'mode', 'record'].map((k) => required(v, k)) as [string, string, string, string];
  const [plog, klog, from] = unknown ? ['', '', '0'] : (['proxy-log', 'kernel-log', 'from-line'].map((k) => required(v, k)) as [string, string, string]);
  if (!/^\d{1,9}$/.test(from)) throw new UsageError('--from-line must be a whole number');
  if (!STAGE_RE.test(stage)) throw new UsageError('--stage must be a stage name');
  if (!(NETWORK_KINDS as readonly string[]).includes(kind)) throw new UsageError(`--kind must be one of ${NETWORK_KINDS.join(', ')}`);
  if (!(NETWORK_MODES as readonly string[]).includes(mode)) throw new UsageError('--mode must be off, report or enforce');
  let record: NetworkRecord = { runs: [] };
  if (existsSync(recordFile)) {
    const parsed = networkRecordSchema.safeParse(safeJson(readFileSync(recordFile, 'utf8')));
    if (!parsed.success) throw new Blocked('network record unreadable', [`${recordFile} is not a network record`]);
    record = parsed.data;
  }
  if (unknown) {
    record.runs.push({ stage, kind, mode, truncated: true, refused: [{ host: '?', count: 0 }] });
    writeFileSync(recordFile, `${JSON.stringify(record)}\n`);
    process.stdout.write('0\n');
    return 0;
  }
  const { lines, cut: plogCut } = readLines(plog);
  const k = readLines(klog);
  // A log too long to read whole (or cut in a line) is unknown, never "nothing refused".
  if (plogCut || k.cut) record.runs.push({ stage, kind, mode, truncated: true, refused: [{ host: '?', count: 0 }] });
  else record.runs.push({ stage, kind, mode, refused: runRefused(lines.slice(Number(from)).join('\n'), k.lines.join('\n')) });
  writeFileSync(recordFile, `${JSON.stringify(record)}\n`);
  process.stdout.write(`${lines.length}\n`);
  return 0;
}

/**
 * `factory net line --record f --mode m`: the facts lines of the record, for the builder's prompt (the first line is the one
 * the prompt uses). Nothing when the mode is off; an absent or unreadable record reads as unknown, never as "nothing refused".
 */
export async function netLine(argv: string[]): Promise<number> {
  const v = parse(argv, { record: { type: 'string' }, mode: { type: 'string' } });
  const mode = required(v, 'mode');
  if (!(NETWORK_MODES as readonly string[]).includes(mode)) throw new UsageError('--mode must be off, report or enforce');
  process.stdout.write(networkLines(required(v, 'record'), mode).map((l) => `${l}\n`).join(''));
  return 0;
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s) as unknown;
  } catch {
    return null;
  }
}
