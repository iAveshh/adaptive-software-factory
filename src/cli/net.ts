import { UsageError, parse, required } from './context.js';
import { startProxy } from '../net/proxy.js';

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
