import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { writeEvidence } from '../evidence/folder.js';
import { secretValuesFrom } from '../evidence/secrets.js';
import { verifyEvidence } from '../evidence/verify.js';
import { requiredGates, type RunFacts } from '../gates/gates.js';
import { getAdapter } from '../harness/index.js';
import { readFromFile } from './input.js';
import { spawnRunner } from './runner.js';
import { Blocked, COMMON_OPTS, config, folderFor, parse, required, requireInitialised, tierFromMeta } from './context.js';

function nonBlank(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).size > 0 && readFileSync(path, 'utf8').trim() !== '';
  } catch {
    return false;
  }
}

/** Committer date of the last commit touching `path`; falls back to the file mtime. Undefined when the file is absent. */
async function updatedAt(path: string): Promise<string | undefined> {
  if (!existsSync(path)) return undefined;
  const r = await spawnRunner('git', ['log', '-1', '--format=%cI', '--', path]);
  const d = r.stdout.trim();
  if (r.exitCode === 0 && d !== '' && !Number.isNaN(Date.parse(d))) return d;
  return new Date(statSync(path).mtimeMs).toISOString();
}

export async function factsCmd(argv: string[]): Promise<number> {
  const v = parse(argv, COMMON_OPTS);
  const folder = folderFor(v);
  const tier = tierFromMeta(folder);
  const cfg = config(v);
  const p = (n: string): string => join(folder.root, n);
  let deployed = false;
  try {
    deployed = (JSON.parse(readFileSync(p('deploy.json'), 'utf8')) as { success?: unknown } | null)?.success === true;
  } catch {
    /* missing or unreadable: not deployed */
  }
  const facts: RunFacts = {
    specDrafted: nonBlank(p('spec.md')),
    planDrafted: nonBlank(p('plan.md')),
    built: nonBlank(p('test-output.txt')),
    verified: verifyEvidence(folder, tier, requiredGates(cfg, tier), { exclude: ['deploy.json'] }).complete,
    deployed,
  };
  const s = await updatedAt(p('spec.md'));
  const pl = await updatedAt(p('plan.md'));
  if (s !== undefined) facts.specUpdatedAt = s;
  if (pl !== undefined) facts.planUpdatedAt = pl;
  process.stdout.write(JSON.stringify(facts) + '\n');
  return 0;
}

export async function costRecord(argv: string[]): Promise<number> {
  const v = parse(argv, { ...COMMON_OPTS, from: { type: 'string' } });
  const folder = folderFor(v);
  const from = required(v, 'from');
  requireInitialised(folder);
  const cfg = config(v);
  const adapter = getAdapter(cfg.harness);
  const text = readFromFile(from, join(folder.root, '..'));
  const run = adapter.parseRun(text);
  if (run.isError) throw new Blocked('run result is an error; cost not recorded');
  if (run.costUsd === null) throw new Blocked('run result has no cost; cost not recorded');
  let prior = 0;
  try {
    const c = (JSON.parse(readFileSync(join(folder.root, 'cost.json'), 'utf8')) as { costUsd?: unknown } | null)?.costUsd;
    if (typeof c === 'number' && Number.isFinite(c) && c >= 0) prior = c;
  } catch {
    /* absent or invalid: start from zero */
  }
  const total = prior + run.costUsd;
  writeEvidence(folder, 'cost.json', JSON.stringify({ costUsd: total }), secretValuesFrom());
  process.stdout.write(`${total}\n`);
  return 0;
}
