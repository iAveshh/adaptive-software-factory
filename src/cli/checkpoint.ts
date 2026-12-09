import { CHECKPOINT_IDS, missingCheckpoints, recordCheckpoint, requiredCheckpointsBefore, type CheckpointId, type CheckpointRecord } from '../checkpoints/checkpoints.js';
import { scrubSecrets } from '../evidence/scrub.js';
import { secretValuesFrom } from '../evidence/secrets.js';
import { Blocked, COMMON_OPTS, folderFor, parse, required, tierFromMeta, UsageError } from './context.js';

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
  tierFromMeta(folder); // the change must have been initialised
  recordCheckpoint(folder, rec);
  process.stdout.write(`recorded ${id}${rec.advisorError !== undefined ? ' (advisor error: still missing)' : ''}\n`);
  return 0;
}

export function missingBefore(argv: string[], stage: unknown, folder: ReturnType<typeof folderFor>): string[] {
  if (stage !== 'plan' && stage !== 'build' && stage !== 'done' && stage !== 'deploy') {
    throw new UsageError('--before must be plan, build, done or deploy');
  }
  void argv;
  return missingCheckpoints(folder, requiredCheckpointsBefore(stage, tierFromMeta(folder))).map((id) => `checkpoint:${id}`);
}

export async function checkpointCheck(argv: string[]): Promise<number> {
  const v = parse(argv, { ...COMMON_OPTS, before: { type: 'string' } });
  const folder = folderFor(v);
  const missing = missingBefore(argv, required(v, 'before'), folder);
  if (missing.length > 0) throw new Blocked('checkpoints missing', missing);
  process.stdout.write('ok\n');
  return 0;
}
