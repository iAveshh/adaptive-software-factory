import { CHECKPOINT_IDS, dropCheckpoint, recordCheckpoint, type CheckpointId, type CheckpointRecord } from '../checkpoints/checkpoints.js';
import { scrubSecrets } from '../evidence/scrub.js';
import { secretValuesFrom } from '../evidence/secrets.js';
import { missingBefore } from './checkpoints-shared.js';
import { Blocked, COMMON_OPTS, folderFor, parse, required, requireInitialised, tierFromMeta, UsageError } from './context.js';

export async function checkpointRecord(argv: string[]): Promise<number> {
  const v = parse(argv, {
    ...COMMON_OPTS,
    id: { type: 'string' },
    source: { type: 'string' },
    'advisor-error': { type: 'string' },
    summary: { type: 'string' },
  });
  const folder = folderFor(v);
  const id = required(v, 'id');
  if (!(CHECKPOINT_IDS as readonly string[]).includes(id)) throw new UsageError(`--id must be one of ${CHECKPOINT_IDS.join(', ')}`);
  const source = required(v, 'source');
  if (source !== 'advisor' && source !== 'reviewer-subagent') throw new UsageError('--source must be advisor or reviewer-subagent');
  const advErr = v['advisor-error'];
  if (advErr !== undefined) {
    if (typeof advErr !== 'string' || advErr.trim() === '') throw new UsageError('--advisor-error must be non-empty');
    if (source !== 'advisor') throw new UsageError('--advisor-error is only valid with --source advisor');
  }
  const summaryRaw = v['summary'];
  if (summaryRaw === undefined && advErr === undefined) throw new UsageError('--summary is required');
  const secrets = secretValuesFrom();
  const rec: CheckpointRecord = {
    id: id as CheckpointId,
    source,
    summary: scrubSecrets(typeof summaryRaw === 'string' ? summaryRaw : '', secrets),
    at: new Date().toISOString(),
  };
  if (typeof advErr === 'string') rec.advisorError = scrubSecrets(advErr, secrets);
  requireInitialised(folder);
  tierFromMeta(folder); // meta.json must also be readable
  recordCheckpoint(folder, rec);
  process.stdout.write(`recorded ${id}${rec.advisorError !== undefined ? ' (advisor error: still missing)' : ''}\n`);
  return 0;
}

export async function checkpointCheck(argv: string[]): Promise<number> {
  const v = parse(argv, { ...COMMON_OPTS, before: { type: 'string' } });
  const folder = folderFor(v);
  const missing = missingBefore(required(v, 'before'), folder);
  if (missing.length > 0) throw new Blocked('checkpoints missing', missing);
  process.stdout.write('ok\n');
  return 0;
}

/**
 * Trusted, workflow only: before a verify run the earlier pre-deploy records go. Verify runs only for code that is not
 * verified, so what they said was about other code; a later STOP (which records nothing) must not be covered by them.
 */
export async function checkpointDrop(argv: string[]): Promise<number> {
  const v = parse(argv, { ...COMMON_OPTS, id: { type: 'string' } });
  if (required(v, 'id') !== 'pre-deploy') throw new UsageError('--id must be pre-deploy');
  process.stdout.write(dropCheckpoint(folderFor(v), 'pre-deploy') ? 'dropped pre-deploy\n' : 'none\n');
  return 0;
}
