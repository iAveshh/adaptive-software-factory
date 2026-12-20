import { addProfile } from '../install/install.js';
import { UsageError, parseWithPositional, required } from './context.js';

/** `factory profile add <name> --target <dir> [--core <dir>] [--force]` */
export async function profileAddCmd(argv: string[]): Promise<number> {
  const { values: v, positional: name } = parseWithPositional(argv, { target: { type: 'string' }, core: { type: 'string' }, force: { type: 'boolean' } });
  if (name === undefined) throw new UsageError('usage: factory profile add <name> --target <dir> [--core <dir>] [--force]');
  const core = typeof v['core'] === 'string' ? (v['core'] as string) : undefined;
  const r = addProfile({ target: required(v, 'target'), name, ...(core === undefined ? {} : { coreDir: core }), force: v['force'] === true });
  process.stdout.write(`${r.written ? 'written' : 'kept'} ${r.path}\n`);
  process.stdout.write(`put these two lines under environments: in factory.yaml\n  profile: ${name}\n  profileSha256: ${r.sha256}\n`);
  process.stdout.write('then re-run the install\n');
  return 0;
}
