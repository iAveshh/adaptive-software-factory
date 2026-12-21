// The run check of every case of the known-bug set: apply the patch, typecheck, run the app's tests. No model, no money.
// Not part of `npm test` (the name is not *.test.ts); start it with `npm run bench:review:set`.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { checkCaseProof, checkCaseRuns, loadSet } from './set.js';

const set = loadSet();
// Under the system temp folder: Node does not strip types from files below a node_modules folder.
const work = mkdtempSync(join(tmpdir(), 'review-set-runs-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe.skipIf(set.cases.length === 0)('every case of the known-bug set runs', () => {
  it.each(set.cases.map((c) => [c.id, c] as const))('%s applies, typechecks and its tests pass', (_id, c) => {
    expect(checkCaseRuns(c, set.appDir, work)).toEqual([]);
  }, 120_000);

  it.each(set.cases.filter((c) => c.tier === 'hard').map((c) => [c.id, c] as const))('%s: its proof shows the bug (or that the clean case is clean)', (_id, c) => {
    expect(checkCaseProof(c, set.appDir, work)).toEqual([]);
  }, 240_000);
});
