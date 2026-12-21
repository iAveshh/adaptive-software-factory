// The review bench runner: `npm run bench:review` (vitest with vitest.bench.config.ts). It is not part of `npm test`.
// Inputs come from the environment (names only are printed; a credential is passed on by name and never written):
//   REVIEW_BENCH_OUT          folder for the results (not under the temp folder; written once, when the whole pass has ended)
//   REVIEW_BENCH_TRIALS       repeats per case
//   REVIEW_BENCH_CEILING_USD  spend ceiling of the whole pass (above 0)
//   REVIEW_BENCH_MODEL        model name (required for a paid pass)
//   REVIEW_BENCH_CASES        optional, comma-separated case ids
//   REVIEW_BENCH_MATRIX       optional, a JSON list of cells { name, level, model?, secondLook? }
//   the agent: BENCH_STUB=1 with REVIEW_BENCH_FAKE (the fake reviewer's JSON file), or
//              REVIEW_BENCH_REAL_CLAUDE=<path> with REVIEW_BENCH_PAID=1 and exactly one of
//              ANTHROPIC_API_KEY / CLAUDE_CODE_OAUTH_TOKEN
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { bundle, usePipelineBundle } from '../../helpers/workflow-exec-pipeline.js';
import { copiedWrapperLauncher } from '../budget.js';
import { safeName } from '../grade.js';
import { runPass } from '../pass.js';
import { cellsNeedModel, nearMisses, passBound, passEnd, reviewBinFor, reviewSummary, reviewTrialJson, summaryMarkdown, trialFileText, type ReviewTrialJson } from './record.js';
import { neutralRoot, refuseOutInTemp, runCase, type Cell } from './run-case.js';
import { loadSet } from './set.js';

usePipelineBundle();

const HERE = dirname(fileURLToPath(import.meta.url));
const FAKE = join(HERE, 'fake-claude.mjs');
const LEVELS = ['low', 'balanced', 'max'];

const need = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`review bench: ${name} is not set`);
  return v;
};

/** The cells: REVIEW_BENCH_MATRIX, or one cell `default` at balanced with REVIEW_BENCH_MODEL. */
function cellsOf(env: Record<string, string | undefined>): Cell[] {
  const text = env['REVIEW_BENCH_MATRIX'];
  if (text === undefined || text === '') {
    const model = env['REVIEW_BENCH_MODEL'];
    return [{ name: 'default', level: 'balanced', ...(model ? { model } : {}) }];
  }
  const raw = JSON.parse(text) as unknown;
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('review bench: REVIEW_BENCH_MATRIX must be a JSON list of cells');
  const cells = raw.map((x: Record<string, unknown>): Cell => {
    if (typeof x['name'] !== 'string' || typeof x['level'] !== 'string' || !LEVELS.includes(x['level'])) throw new Error('review bench: a cell needs a name and a level of low, balanced or max');
    if (x['model'] !== undefined && typeof x['model'] !== 'string') throw new Error('review bench: a cell model must be text');
    if (x['secondLook'] !== undefined && typeof x['secondLook'] !== 'boolean') throw new Error('review bench: a cell secondLook must be true or false');
    return { name: safeName('cell name', x['name']), level: x['level'] as Cell['level'], ...(x['model'] === undefined ? {} : { model: x['model'] }), ...(x['secondLook'] === undefined ? {} : { secondLook: x['secondLook'] }) };
  });
  if (new Set(cells.map((c) => c.name)).size !== cells.length) throw new Error('review bench: cell names must differ');
  return cells;
}

describe('review bench pass', () => {
  it('runs the chosen cases in every cell', () => {
    const agent = reviewBinFor(process.env); // refuses first, naming the variable that is missing
    const out = resolve(need('REVIEW_BENCH_OUT'));
    refuseOutInTemp(out);
    const trials = Number(need('REVIEW_BENCH_TRIALS'));
    const ceiling = Number(need('REVIEW_BENCH_CEILING_USD'));
    expect(Number.isInteger(trials) && trials > 0, 'REVIEW_BENCH_TRIALS must be a whole number above 0').toBe(true);
    expect(ceiling > 0, 'REVIEW_BENCH_CEILING_USD must be above 0').toBe(true);
    const set = loadSet();
    const wanted = (process.env['REVIEW_BENCH_CASES'] ?? '').split(',').map((s) => s.trim()).filter(Boolean).map((id) => safeName('case id', id));
    for (const id of wanted) expect(set.cases.some((c) => c.id === id), `no case ${id}`).toBe(true);
    const cases = set.cases.filter((c) => wanted.length === 0 || wanted.includes(c.id));
    const cells = cellsOf(process.env);
    cellsNeedModel(cells, agent);
    const factoryCommit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

    // The agent's folder (outside this checkout) holds the file `claude`: the fake, or the budget wrapper.
    const agentDir = mkdtempSync(join(tmpdir(), 'agent-'));
    const markDir = mkdtempSync(join(tmpdir(), 'mark-'));
    const mark = join(markDir, 'ceiling');
    let agentEnv: (shareUsd: number) => NodeJS.ProcessEnv;
    if (agent.kind === 'stub') {
      const fakeFile = resolve(need('REVIEW_BENCH_FAKE'));
      expect(existsSync(fakeFile), 'REVIEW_BENCH_FAKE is not a file').toBe(true);
      const f = join(agentDir, 'claude');
      copyFileSync(FAKE, join(agentDir, 'fake-claude.mjs'));
      writeFileSync(f, `#!/bin/sh\nexec "${process.execPath}" "${join(agentDir, 'fake-claude.mjs')}" "$@"\n`);
      chmodSync(f, 0o755);
      agentEnv = () => ({ FAKE_REVIEW: fakeFile, BENCH_CEILING_MARK: mark });
    } else {
      copiedWrapperLauncher(agentDir); // a copy of the wrapper: no path into this checkout in any file the agent can read
      // The credential is passed on by its name from this environment: never read from a file, printed or logged.
      const credential: NodeJS.ProcessEnv = { [agent.credential]: process.env[agent.credential] };
      agentEnv = (shareUsd) => ({ ...credential, BENCH_REAL_CLAUDE: agent.bin, BENCH_SHARE_USD: shareUsd.toFixed(2), BENCH_CEILING_MARK: mark });
    }
    const effectiveCeiling = agent.kind === 'real' ? agent.ceilingUsd : ceiling;

    const bound = passBound({ cases: cases.length, trials, cells, ceilingUsd: effectiveCeiling });
    process.stderr.write(`review bench: ${bound.runs} runs at most (${cases.length} cases x ${trials} trials, cells: ${cells.map((c) => c.name).join(', ')}), at most ${bound.boundUsd} USD\n`);

    // Every result stays in memory until the whole pass has ended: the agents read files freely, so nothing graded may be on disk meanwhile.
    const summaries = [];
    const allTrials: ReviewTrialJson[] = [];
    const perCell: { cell: Cell; trials: ReviewTrialJson[]; pass: ReturnType<typeof runPass> }[] = [];
    let spent = 0;
    let anyIncomplete = false;
    try {
      for (const cell of cells) {
        const done: ReviewTrialJson[] = [];
        const pass = runPass({
          ids: cases.map((c) => c.id),
          trials,
          ceilingUsd: Math.max(0, effectiveCeiling - spent),
          runsPerTrial: cell.secondLook === true ? 2 : 1,
          order: 'trial', // all cases of repeat 1, then repeat 2, and so on
          runOne: (id, trial, shareUsd) => {
            const c = cases.find((x) => x.id === id)!;
            rmSync(mark, { force: true });
            const root = neutralRoot();
            try {
              const run = runCase({ c, appDir: set.appDir, cell, root, cli: bundle, agentDir, env: agentEnv(shareUsd) });
              done.push(reviewTrialJson({ c, trial, cell, setVersion: set.version, setSha256: set.sha256, factoryCommit, run, canaries: set.canaries }));
              return { ended: passEnd(run.ended), resultFiles: run.resultFiles.map((f) => keepResult(f, markDir)) };
            } finally {
              rmSync(root, { recursive: true, force: true });
            }
          },
        });
        spent += pass.spentUsd;
        const expected = cases.flatMap((c) => Array.from({ length: trials }, (_, i) => ({ id: c.id, trial: i + 1 })));
        const summary = reviewSummary(done, { version: set.version, sha256: set.sha256, cell, expected });
        perCell.push({ cell, trials: done, pass });
        summaries.push(summary);
        allTrials.push(...done);
        anyIncomplete ||= summary.incomplete || pass.incomplete;
      }
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
      rmSync(markDir, { recursive: true, force: true });
    }
    mkdirSync(out, { recursive: true });
    for (const [i, { cell, trials: done, pass }] of perCell.entries()) {
      const cellDir = join(out, cell.name);
      mkdirSync(cellDir, { recursive: true });
      for (const t of done) writeFileSync(join(cellDir, `${t.case}-${t.trial}.json`), trialFileText(t));
      writeFileSync(join(cellDir, 'summary.json'), `${JSON.stringify(summaries[i], null, 2)}\n`);
      writeFileSync(join(cellDir, 'pass.json'), `${JSON.stringify({ incomplete: pass.incomplete, stoppedBy: pass.stoppedBy, spentUsd: pass.spentUsd, notRun: pass.notRun }, null, 2)}\n`);
    }
    writeFileSync(join(out, 'summary.md'), summaryMarkdown(summaries, nearMisses(allTrials)));
    // An incomplete pass is a failed run of the runner: its numbers are no result.
    expect(anyIncomplete, 'INCOMPLETE: a pass was stopped, a trial did not finish, or a finding held an answer key').toBe(false);
  });
});

/** The result files live under the case's root, which is deleted when the case is done; the pass loop reads the costs after runOne, so keep a copy. */
function keepResult(file: string, dir: string): string {
  const target = join(mkdtempSync(join(dir, 'r-')), 'result.json');
  try {
    writeFileSync(target, readFileSync(file));
  } catch {
    // an unreadable result stays unreadable: the pass loop then counts the run's whole share
  }
  return target;
}
