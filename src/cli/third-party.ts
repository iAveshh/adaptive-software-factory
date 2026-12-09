import { checkRegistry, loadRegistry } from '../third-party/registry.js';
import { Blocked, parse } from './context.js';

export async function thirdPartyCheck(argv: string[]): Promise<number> {
  const v = parse(argv, { file: { type: 'string' } });
  const file = typeof v['file'] === 'string' ? v['file'] : 'third-party.json';
  const r = checkRegistry(loadRegistry(file));
  if (!r.ok) throw new Blocked('third-party registry check failed', r.problems);
  process.stdout.write('ok\n');
  return 0;
}
