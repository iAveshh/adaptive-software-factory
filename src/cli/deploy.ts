import { CommandDeployAdapter } from '../deploy/command.js';
import { writeEvidence } from '../evidence/folder.js';
import { secretValuesFrom } from '../evidence/secrets.js';
import { verifyEvidence } from '../evidence/verify.js';
import { requiredGates } from '../gates/gates.js';
import { missingBefore } from './checkpoint.js';
import { Blocked, COMMON_OPTS, config, folderFor, parse, tierFromMeta } from './context.js';

export async function deployCmd(argv: string[]): Promise<number> {
  const v = parse(argv, { ...COMMON_OPTS, environment: { type: 'string' } });
  const folder = folderFor(v);
  const cfg = config(v);
  const tier = tierFromMeta(folder);
  const ev = verifyEvidence(folder, tier, requiredGates(cfg, tier), { exclude: ['deploy.json'] });
  const cks = missingBefore(argv, 'deploy', folder);
  const reasons = [...ev.missing, ...cks.filter((c) => !ev.missing.includes(c))];
  if (reasons.length > 0) throw new Blocked('deploy refused', reasons);
  const environment = typeof v['environment'] === 'string' ? v['environment'] : cfg.deploy.environment;
  const record = await new CommandDeployAdapter(cfg.deploy).deploy({ environment, cwd: process.cwd() });
  writeEvidence(folder, 'deploy.json', JSON.stringify(record, null, 2), secretValuesFrom());
  process.stdout.write(`deploy ${record.success ? 'succeeded' : 'failed'} (environment ${environment}, exit ${record.exitCode ?? 'none'}${record.timedOut ? ', timed out' : ''})\n`);
  if (!record.success) process.stderr.write(`deploy failed; see deploy.json\n`);
  return record.success ? 0 : 1;
}
