// The review bench runner: `npm run bench:review` (vitest with vitest.bench.config.ts). It is not part of `npm test`.
// Inputs come from the environment (names only are printed; a credential is passed on by name and never written):
//   REVIEW_BENCH_OUT          folder for the results (not under the temp folder; it must be empty or new: a pass never resumes). With
//                             an agent account each trial file is written when its run ends, else all of it when the pass has ended
//   REVIEW_BENCH_WALL_MINUTES optional: no new run is started after this many minutes; the pass is then INCOMPLETE
//                             ("stopped by the time limit") and the summaries and to-confirm are still written
//   REVIEW_BENCH_TRIALS       repeats per case
//   REVIEW_BENCH_CEILING_USD  spend ceiling of the whole pass (above 0)
//   REVIEW_BENCH_MODEL        model name (required for a paid pass)
//   REVIEW_BENCH_CASES        optional, comma-separated case ids
//   REVIEW_BENCH_MATRIX       optional, a JSON list of cells { name, level, model?, secondLook? }
//   the agent: BENCH_STUB=1 with REVIEW_BENCH_FAKE (the fake reviewer's JSON file), or
//              REVIEW_BENCH_REAL_CLAUDE=<path> with REVIEW_BENCH_PAID=1 and exactly one of
//              ANTHROPIC_API_KEY / CLAUDE_CODE_OAUTH_TOKEN
//   REVIEW_BENCH_AGENT_USER   an OS account the agent runs as; before the first run a probe proves it cannot read the keys, the
//                             checkout (root, .git, docs, test) or the results folder
//   REVIEW_BENCH_AGENT_USER_DEDICATED=1  that account is the bench's alone: every process of it is killed after each run (a paid
//                             pass with an account needs this switch)
//   REVIEW_BENCH_NODE         optional: the node binary the agent runs (its PATH folder, the wrapper's and run-group's `node`); ci.sh
//                             gives a copy in a folder no other account can write. The probe refuses a pass when the agent's account
//                             can write that node, this process's node, the real claude or a folder above any of them
//   REVIEW_BENCH_SAME_USER_OK=1  a paid pass without that account (every result then says the keys were readable)
//   REVIEW_BENCH_PROBE_ONLY=1 only the isolation probe and the guard checks (`npm run bench:review:probe`); nothing is run
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { bundle, usePipelineBundle } from '../../helpers/workflow-exec-pipeline.js';
import { copiedWrapperLauncher } from '../budget.js';
import { safeName } from '../grade.js';
import { runPass } from '../pass.js';
import { cellsNeedModel, nearMisses, passBound, passEnd, reviewSummary, reviewTrialJson, summaryMarkdown, trialFileText, type ReviewTrialJson } from './record.js';
import { checkRealClaude, dryCheck, establishIsolation, nodeFor, reviewBinFor } from './guard.js';
import { agentWritableFolders, cleanAccountFiles, flagJsonText, ISOLATION_FILE, isolationText, openForAgent, probePaths, SAME_USER_NOTE } from './isolation.js';
import { keepResult, neutralRoot, refuseOutInTemp, removeTrustedHome, runCase, trustedBinDir, type Cell } from './run-case.js';
import { loadSet, SET_DIR } from './set.js';
import { writeToConfirm } from './confirm.js';
import { writeOut } from './out.js';
import { resolveTools, RUNNER_COMMANDS, TRUSTED_PATH, TRUSTED_PATH_ENTRIES } from './trusted-path.js';

usePipelineBundle();

const HERE = dirname(fileURLToPath(import.meta.url));
const FAKE = join(HERE, 'fake-claude.mjs');
const LEVELS = ['low', 'balanced', 'max'];
/** The checkout the keys are in (the set is test/bench/review/set). */
const CHECKOUT = resolve(SET_DIR, '..', '..', '..', '..');

/**
 * (L-env) The PATH of this process for everything it starts without an environment of its own (the runner-side git of
 * src/install/install.ts and of the workflow pipeline helper): this process's own node folder and the system folders, never
 * the inherited PATH (a hosted runner's lists world-writable /opt folders first). Called before anything is spawned. The
 * probe checks as the agent's account that none of these folders can be written (`probePath`).
 */
function pinPath(): void {
  process.env['PATH'] = `${probePath()[0]}:${TRUSTED_PATH}`;
}
/** The folders of the PATH pinned above, for the probe. */
const probePath = (): string[] => [dirname(process.execPath), ...TRUSTED_PATH_ENTRIES];

/** (M1) REVIEW_BENCH_WALL_MINUTES: a number above 0, or null when it is not set. */
function wallMinutes(env: Record<string, string | undefined>): number | null {
  const text = env['REVIEW_BENCH_WALL_MINUTES'] ?? '';
  if (text === '') return null;
  const n = Number(text);
  if (!Number.isFinite(n) || !(n > 0)) throw new Error('review bench: REVIEW_BENCH_WALL_MINUTES must be a number above 0');
  return n;
}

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
    pinPath();
    if (process.env['REVIEW_BENCH_PROBE_ONLY'] === '1') {
      probeOnly();
      return;
    }
    const agent = reviewBinFor(process.env); // refuses first, naming the variable that is missing
    const out = resolve(need('REVIEW_BENCH_OUT'));
    refuseOutInTemp(out);
    // (M1) A pass never resumes: an old folder would mix two passes.
    if (existsSync(out) && readdirSync(out).length > 0) throw new Error(`review bench: REVIEW_BENCH_OUT ${out} is not empty; a pass does not resume, use a new or empty folder`);
    const wall = wallMinutes(process.env);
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
    const factoryCommit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', env: { PATH: TRUSTED_PATH, HOME: tmpdir(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }).trim();

    // On a pull_request run HEAD is the merge commit; the workflow passes the PR head SHA (a 40-hex string, else ignored).
    const headText = (process.env['REVIEW_BENCH_HEAD_SHA'] ?? '').trim();
    const prHeadSha = /^[0-9a-f]{40}$/.test(headText) ? headText : undefined;

    // (M-C) The node the agent runs, and the tools the probe tries to write: it, this process's node and the real claude.
    const nodeBin = nodeFor(process.env, null);
    // The npm shim folder is in a mode 700 home the account cannot enter: it is `hidden` (the runner checks the chain above it), not a tool the account is tried to write.
    const hidden = [trustedBinDir()];
    const tools = [nodeBin, ...resolveTools(RUNNER_COMMANDS), ...(agent.kind === 'real' ? [agent.bin] : [])];
    // The agent's folder (outside this checkout) holds the file `claude`: the fake, or the budget wrapper.
    const agentDir = mkdtempSync(join(tmpdir(), 'agent-'));
    const markDir = mkdtempSync(join(tmpdir(), 'mark-'));
    const mark = join(markDir, 'ceiling');
    let agentEnv: (shareUsd: number) => NodeJS.ProcessEnv;
    if (agent.kind === 'stub') {
      const given = resolve(need('REVIEW_BENCH_FAKE'));
      expect(existsSync(given), 'REVIEW_BENCH_FAKE is not a file').toBe(true);
      const fakeFile = join(agentDir, 'fake-review.json'); // a copy in the agent's folder, which its account can read
      copyFileSync(given, fakeFile);
      const f = join(agentDir, 'claude');
      copyFileSync(FAKE, join(agentDir, 'fake-claude.mjs'));
      writeFileSync(f, `#!/bin/sh\nexec "${nodeBin}" "${join(agentDir, 'fake-claude.mjs')}" "$@"\n`);
      chmodSync(f, 0o755);
      agentEnv = () => ({ FAKE_REVIEW: fakeFile, BENCH_CEILING_MARK: mark });
    } else {
      copiedWrapperLauncher(agentDir, nodeBin); // a copy of the wrapper: no path into this checkout in any file the agent can read
      // The credential is passed on by its name from this environment: never read from a file, printed or logged.
      const credential: NodeJS.ProcessEnv = { [agent.credential]: process.env[agent.credential] };
      agentEnv = (shareUsd) => ({ ...credential, BENCH_REAL_CLAUDE: agent.bin, BENCH_SHARE_USD: shareUsd.toFixed(2), BENCH_CEILING_MARK: mark });
    }
    const effectiveCeiling = agent.kind === 'real' ? agent.ceilingUsd : ceiling;

    // (H4, M1) The results folder exists before the probe, with a file in it, so the probe really tries it.
    mkdirSync(out, { recursive: true, mode: 0o700 });
    chmodSync(out, 0o700);
    const sentinel = join(out, '.probe');
    writeFileSync(sentinel, 'probe\n', { mode: 0o600 });
    // (H4, M5) The agent's account, and the proof that it cannot read the keys, the fixtures, the cases, the checkout, the marks or the results.
    let iso: ReturnType<typeof establishIsolation>;
    try {
      iso = establishIsolation(process.env, agent, { binDir: agentDir, paths: probePaths(SET_DIR, [markDir, out], CHECKOUT), control: join(agentDir, 'probe-agent.mjs'), tools, hidden, trustedPath: probePath() });
    } finally {
      rmSync(sentinel, { force: true });
    }
    // With an account whose probe found the results folder unreadable, each trial file is written when its run ends; without
    // one the agent could read it, so everything stays in memory until the pass has ended.
    const incremental = iso.account !== null;
    // (M2) Once, after the probe: the folders the account could create a file in. The sweep after each run looks at these (and /tmp, /var/tmp, /dev/shm); the end of the pass walks everything.
    const sweepFolders = iso.account !== null && iso.dedicated ? agentWritableFolders(iso.account) : undefined;
    const flag0 = (text: string): string => (iso.sameUser ? flagJsonText(text, SAME_USER_NOTE) : text);
    const writeTrial = (cell: Cell, t: ReviewTrialJson): void => {
      const cellDir = join(out, cell.name);
      mkdirSync(cellDir, { recursive: true });
      writeOut(join(cellDir, `${t.case}-${t.trial}.json`), flag0(trialFileText(t)));
    };
    if (agent.kind === 'real') agent.bin = checkRealClaude(agent.bin, iso.account); // (L4)
    nodeFor(process.env, iso.account); // (M-C) the agent's account can run it
    if (iso.account !== null) openForAgent(agentDir);
    const isolationNote = iso.sameUser ? SAME_USER_NOTE : null;
    if (isolationNote !== null) process.stderr.write(`review bench: ${isolationNote}\n`);
    else if (iso.account !== null) process.stderr.write(`review bench: the agent runs as ${iso.account.name}; the probe found none of ${iso.probe!.checked.length} paths readable\n`);

    const bound = passBound({ cases: cases.length, trials, cells, ceilingUsd: effectiveCeiling });
    process.stderr.write(`review bench: ${bound.runs} runs at most (${cases.length} cases x ${trials} trials, cells: ${cells.map((c) => c.name).join(', ')}), at most ${bound.boundUsd} USD\n`);

    const started = Date.now();
    const timeUp = (): boolean => wall !== null && Date.now() - started >= wall * 60_000;
    const summaries = [];
    const allTrials: ReviewTrialJson[] = [];
    const perCell: { cell: Cell; trials: ReviewTrialJson[]; pass: ReturnType<typeof runPass> }[] = [];
    let spent = 0;
    let anyIncomplete = false;
    let endStrays: { strays: string[]; count: number; remaining: string[]; expected: string[] } = { strays: [], count: 0, remaining: [], expected: [] };
    try {
      for (const cell of cells) {
        const done: ReviewTrialJson[] = [];
        const pass = runPass({
          ids: cases.map((c) => c.id),
          trials,
          ceilingUsd: Math.max(0, effectiveCeiling - spent),
          runsPerTrial: cell.secondLook === true ? 2 : 1,
          order: 'trial', // all cases of repeat 1, then repeat 2, and so on
          stop: timeUp,
          runOne: (id, trial, shareUsd) => {
            const c = cases.find((x) => x.id === id)!;
            rmSync(mark, { force: true });
            const root = neutralRoot();
            try {
              const run = runCase({ c, appDir: set.appDir, cell, root, cli: bundle, agentDir, nodeBin, env: agentEnv(shareUsd), agentUser: iso.account, agentUserDedicated: iso.dedicated, ...(sweepFolders === undefined ? {} : { sweepFolders }) });
              const t = reviewTrialJson({ c, trial, cell, setVersion: set.version, setSha256: set.sha256, factoryCommit, ...(prHeadSha === undefined ? {} : { prHeadSha }), run, canaries: set.canaries, notes: set.cases.flatMap((x) => (x.key ? [x.key.note] : [])) });
              done.push(t);
              if (incremental) writeTrial(cell, t);
              return { ended: passEnd(run.ended), resultFiles: run.resultFiles.map((f) => keepResult(f, markDir)) };
            } finally {
              rmSync(root, { recursive: true, force: true });
            }
          },
        });
        spent += pass.spentUsd;
        const expected = cases.flatMap((c) => Array.from({ length: trials }, (_, i) => ({ id: c.id, trial: i + 1 })));
        const summary = reviewSummary(done, { version: set.version, sha256: set.sha256, cell, expected, stoppedBy: pass.stoppedBy });
        perCell.push({ cell, trials: done, pass });
        summaries.push(summary);
        allTrials.push(...done);
        anyIncomplete ||= summary.incomplete || pass.incomplete;
        // A run whose cost is unknown may have spent anything: no further cell starts (the share of a cell is a ceiling only).
        if (pass.stoppedBy === 'cost-unknown') break;
      }
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
      rmSync(markDir, { recursive: true, force: true });
      removeTrustedHome(); // (L6)
      // (M-stray) The last sweep of the pass: whatever the account still owns outside its folders is deleted and named.
      if (iso.account !== null && iso.dedicated) endStrays = cleanAccountFiles(iso.account);
    }
    if (endStrays.remaining.length > 0) process.stderr.write(`review bench: FAILED: ${endStrays.remaining.length} file(s) of the agent's account could not be deleted at the end of the pass: ${endStrays.remaining.slice(0, 20).join(', ')}\n`);
    if (endStrays.count > 0) {
      anyIncomplete = true;
      writeOut(join(out, 'strays.json'), `${JSON.stringify({ note: 'Files the agent account owned outside its own folders at the end of the pass; they were deleted, except those named in remaining.', ...endStrays }, null, 2)}\n`);
    }
    const flag = (text: string): string => (isolationNote === null ? text : flagJsonText(text, isolationNote));
    for (const [i, { cell, trials: done, pass }] of perCell.entries()) {
      const cellDir = join(out, cell.name);
      mkdirSync(cellDir, { recursive: true });
      if (!incremental) for (const t of done) writeTrial(cell, t);
      writeOut(join(cellDir, 'summary.json'), flag(`${JSON.stringify(summaries[i], null, 2)}\n`));
      writeOut(join(cellDir, 'pass.json'), `${JSON.stringify({ incomplete: pass.incomplete, stoppedBy: pass.stoppedBy, spentUsd: pass.spentUsd, notRun: pass.notRun }, null, 2)}\n`);
    }
    writeOut(join(out, 'summary.md'), `${isolationNote === null ? '' : `${isolationNote}\n\n`}${endStrays.count === 0 ? '' : `STRAY FILES: at the end of the pass the agent's account owned ${endStrays.count} file(s) outside its own folders (deleted unless strays.json names them under remaining; see strays.json): INCOMPLETE.${endStrays.remaining.length === 0 ? '' : ` ${endStrays.remaining.length} COULD NOT BE DELETED.`}\n\n`}${summaryMarkdown(summaries, nearMisses(allTrials))}`);
    // The candidates a judge confirms (confirm.ts): keywords are only a pre-filter, the owner's figures are the confirmed ones.
    writeToConfirm(out, allTrials, Object.fromEntries(set.cases.flatMap((x) => (x.key ? [[x.id, x.key] as const] : []))));
    writeOut(join(out, ISOLATION_FILE), isolationText({ account: iso.account, probe: iso.probe }));
    process.stderr.write(isolationText({ account: iso.account, probe: iso.probe }));
    // An incomplete pass is a failed run of the runner: its numbers are no result.
    expect(anyIncomplete, 'INCOMPLETE: a pass was stopped, a trial did not finish, a finding held an answer key, or the agent\'s account left files outside its folders').toBe(false);
  });
});

/** `npm run bench:review:probe`: the guard checks and the isolation probe, nothing else. */
function probeOnly(): void {
  pinPath();
  const agentDir = mkdtempSync(join(tmpdir(), 'agent-'));
  const markDir = mkdtempSync(join(tmpdir(), 'mark-'));
  try {
    const outText = process.env['REVIEW_BENCH_OUT'] ?? '';
    const out = outText === '' ? null : resolve(outText);
    if (out !== null) {
      refuseOutInTemp(out);
      mkdirSync(out, { recursive: true, mode: 0o700 });
    }
    const lines = dryCheck(process.env, { binDir: agentDir, paths: probePaths(SET_DIR, [markDir, ...(out === null ? [] : [out])], CHECKOUT), control: join(agentDir, 'probe-agent.mjs'), tools: [nodeFor(process.env, null), ...resolveTools(RUNNER_COMMANDS)], hidden: [trustedBinDir()], trustedPath: probePath() });
    process.stdout.write(`${lines.join('\n')}\n`);
    if (lines.some((l) => l.includes('FAILED'))) throw new Error('review bench: the isolation probe failed');
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
    rmSync(markDir, { recursive: true, force: true });
  }
}
