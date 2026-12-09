import { existsSync } from 'node:fs';
import { posix } from 'node:path';
import { readFromFile, readStdin } from './input.js';
import { createEvidenceFolder, writeEvidence } from '../evidence/folder.js';
import { secretValuesFrom } from '../evidence/secrets.js';
import { verifyEvidence } from '../evidence/verify.js';
import { requiredGates } from '../gates/gates.js';
import { FACTORY_VERSION } from '../version.js';
import { Blocked, COMMON_OPTS, config, folderFor, parse, parseTier, required, tierFromMeta, UsageError } from './context.js';
import { resolve } from 'node:path';

export async function evidenceInit(argv: string[]): Promise<number> {
  const v = parse(argv, { ...COMMON_OPTS, tier: { type: 'string' } });
  const folder = folderFor(v);
  const tier = parseTier(required(v, 'tier'));
  const cfg = config(v);
  const base = typeof v['evidence-dir'] === 'string' ? v['evidence-dir'] : 'factory-evidence';
  if (existsSync(resolve(folder.root, 'meta.json'))) {
    throw new Blocked(`change id ${folder.changeId} is already initialised`, [`change id ${folder.changeId} is already initialised`]);
  }
  createEvidenceFolder(resolve(base), folder.changeId, {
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
  const reserved = new Set(['meta.json', 'checkpoints.json', 'deploy.json']);
  if (reserved.has(posix.normalize(name.replace(/\\/g, '/')).replace(/^(\.\/)+/, '').toLowerCase())) {
    throw new Blocked(`${name} is reserved: written only by evidence init, checkpoint record or deploy`);
  }
  const content =
    typeof v['from'] === 'string' ? readFromFile(v['from'], resolve(folder.root, '..')) : await readStdin();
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
