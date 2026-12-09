import { readFileSync } from 'node:fs';
import { createEvidenceFolder, writeEvidence } from '../evidence/folder.js';
import { secretValuesFrom } from '../evidence/secrets.js';
import { verifyEvidence } from '../evidence/verify.js';
import { requiredGates } from '../gates/gates.js';
import { FACTORY_VERSION } from '../version.js';
import { Blocked, COMMON_OPTS, config, folderFor, parse, parseChangeId, parseTier, required, tierFromMeta, UsageError } from './context.js';
import { resolve } from 'node:path';

export async function evidenceInit(argv: string[]): Promise<number> {
  const v = parse(argv, { ...COMMON_OPTS, tier: { type: 'string' } });
  const folder = folderFor(v);
  const tier = parseTier(required(v, 'tier'));
  const cfg = config(v);
  const base = typeof v['evidence-dir'] === 'string' ? v['evidence-dir'] : 'factory-evidence';
  createEvidenceFolder(resolve(base), parseChangeId(folder.changeId), {
    factoryVersion: FACTORY_VERSION,
    harness: cfg.harness,
    tier,
    gates: requiredGates(cfg, tier),
  });
  process.stdout.write(`${folder.root}\n`);
  return 0;
}

export async function evidenceWrite(argv: string[]): Promise<number> {
  const v = parse(argv, { ...COMMON_OPTS, name: { type: 'string' }, from: { type: 'string' } });
  const folder = folderFor(v);
  const name = required(v, 'name');
  let content: string;
  try {
    content = readFileSync(typeof v['from'] === 'string' ? v['from'] : 0, 'utf8');
  } catch (e) {
    throw new Blocked(`cannot read input: ${(e as Error).message}`);
  }
  const path = writeEvidence(folder, name, content, secretValuesFrom());
  process.stdout.write(path + '\n');
  return 0;
}

export async function evidenceVerify(argv: string[]): Promise<number> {
  const v = parse(argv, { ...COMMON_OPTS, exclude: { type: 'string' } });
  const folder = folderFor(v);
  const cfg = config(v);
  const tier = tierFromMeta(folder);
  const ex = v['exclude'];
  if (ex !== undefined && ex !== 'deploy.json') throw new UsageError('--exclude only accepts deploy.json');
  const r = verifyEvidence(folder, tier, requiredGates(cfg, tier), ex ? { exclude: ['deploy.json'] } : undefined);
  if (!r.complete) throw new Blocked('evidence incomplete', r.missing);
  process.stdout.write('complete\n');
  return 0;
}
