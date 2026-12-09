import type { Harness } from '../config/schema.js';
import { installFactory } from '../install/install.js';
import { UsageError, parse, required } from './context.js';

export async function installCmd(argv: string[]): Promise<number> {
  const v = parse(argv, {
    harness: { type: 'string' }, target: { type: 'string' }, client: { type: 'string' }, owner: { type: 'string' },
    cli: { type: 'string' }, 'default-branch': { type: 'string' }, force: { type: 'boolean' },
    registry: { type: 'string' }, core: { type: 'string' },
  });
  const harness = required(v, 'harness');
  if (harness !== 'claude-code' && harness !== 'copilot' && harness !== 'cursor') {
    throw new UsageError('--harness must be claude-code, copilot or cursor');
  }
  const str = (k: string): string | undefined => (typeof v[k] === 'string' ? (v[k] as string) : undefined);
  const r = installFactory({
    target: required(v, 'target'), harness: harness as Harness, client: required(v, 'client'),
    coreDir: str('core'), cliPath: str('cli'), owner: str('owner'), defaultBranch: str('default-branch'),
    force: v['force'] === true, registryPath: str('registry'),
  });
  for (const p of r.written) process.stdout.write(`written ${p}\n`);
  for (const p of r.unchanged) process.stdout.write(`unchanged ${p}\n`);
  for (const p of r.skipped) process.stdout.write(`skipped ${p}\n`);
  for (const w of r.warnings) process.stderr.write(`warning: ${w}\n`);
  return 0;
}
