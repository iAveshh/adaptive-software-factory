# AI Reviewer Round 3 (Factory Findings, `/decide`-only Answers, Level by Tier, Known-bug Set): Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** (A) trusted code alone opens and closes the four factory findings `e2e-app-start`, `e2e-port-in-use`, `e2e-install-failed`, `reviewer-changed-files`; (B) only `/decide` answers a decision, and an edited `/decide`, `/factory revise` or `/factory fix` is refused; (C) `aiReview.levelByTier` picks the review level by risk tier; (D) a known-bug set of 25 small changes and a runner that scores the reviewer on it, built and tested with a fake reviewer.

**Architecture:** A: a new module `src/review/factory-findings.ts`; `review record` gets the round's facts as flags from the trusted shell (CI) or from a `factory` object in the local findings file; the four ids join `RESERVED_IDS`. B: `src/review/post.ts` reads answers by the new rule and returns the notes to post; `review answers` posts them and moves a watermark in the record, so no workflow change. C: `reviewLevel(ai, tier)`; `--tier` on three trusted commands, rendered into the shell only when `levelByTier` is set. D: test support under `test/bench/review/` that reuses the batch B bench's pass loop, budget wrapper, compare rule and record pattern; nothing of D is bundled into the CLI.

**Tech Stack:** TypeScript (ESM), Node 22, zod, vitest, bash (the rendered workflow). Builders run single test files (as root is fine); the main session runs the suites as a normal user.

**Spec:** `docs/superpowers/specs/2026-12-21-ai-reviewer-round3-design.md` (read it first: every text, rule and table is there; sections A1 to A7, B1 to B7, C1 to C5, D1 to D10, and the table "Decided (Opus, 2026-12-21)"). Background: `docs/handoff.md` (sections 3, 8, 11), the round 2 and dismiss designs of 2026-12-20.

**Amended 2026-12-21 after the Opus validation** (verdict: concerns; no green path found; 14 required changes). Each change is marked **(V1)** to **(V14)** where it landed; the list is in "Self-review" at the end. The 25 open points are decided in the spec.

## Global Constraints

- **No new agent rights.** No new allowed tool, file or command for any agent. The ask-first rules of `docs/handoff.md` (section 8) stay: no merge into or push to the factory's `main` without the owner, no fix that gives an agent more rights, no approval label or review in the owner's name.
- **No paid agent runs in tests.** Stubs and fakes only. Task 16 builds a runner; nobody runs it with a real model inside this plan.
- **Do not raise the workflow size limit** (460,000 bytes in `test/workflow.test.ts`). Do not change the size tests.
- **Do not touch `src/harness/*`.** If a step seems to need it, stop and report.
- The config is read from the default branch (`--config "$FACTORY_CONFIG"`), never from the change. The tier comes only from trusted code.
- In `src/ci/`, change only what Task 7, Task 9 (`sign-in.ts`) and Task 10 name. Do not edit `PRELUDE_CORE`, `RECORD_NAMES`, `TRUSTED_RECORDS` or `resolveScript`. Shell comments are part of the rendered workflow.
- **Pins.** The three reviewer-off sha256 values, the test `off render, prelude hash aside, is the render before Batch B` and `test/__snapshots__/harness-reviewer.test.ts.snap` must not change. The three reviewer-on values (`on, default: the render is the one before round 2, byte for byte`) move once, in Task 8, by the coordinator. **No builder task edits a pin.** A builder who sees a pin fail outside Task 7 stops and reports; in Task 7 the reviewer-on pin is expected to fail and is left failing.
- Every new record field is optional. A record written before this change must parse and behave as before.
- Text from an agent or from a file the change's code can write goes through `clean()` before it is stored or posted.
- The Review facts text and every shell text have no stray quote, dollar sign, backtick or backslash of their own.
- `test/acceptance-runbook.test.ts` greps `src` and `docs` (all but `docs/superpowers`) for the whole upper-case word that names a criterion without a verdict. Do not write it as a whole upper-case word in `src` or in the documents of Task 18.
- Exact ids, texts and tables are in the spec. Copy them; do not reword.
- Owner-facing text (posted comments, docs, commit messages) in short, simple English. Record a result only if it was seen.
- One implementer per file at a time. See "Order and parallel work".
- **(V13) Rewriting an older test is guarded.** Before and after such a rewrite (Task 1 Step 4, Task 2 Step 5, and any other task that edits existing tests) the builder records, per edited test file, the titles of `npx vitest list <file>` and the count of `grep -c "expect(" <file>`. No title disappears (a rename is listed in the commit body, old to new); the `expect(` count does not drop; no `.skip`, `.only` or `.todo` is added (`git diff -U0 -- test | grep -nE '^\+.*\.(skip|only|todo)\b'` is empty). The builder's report gives the two counts per file.
- **(V14) Push only at a green point**: after Task 8 plus checkpoint 4a, after Task 11, after Task 16, after Task 18. Never between Task 1 and Task 8 (the reviewer-on pin is red, and a real workflow of that state would be refused by `review record`). Builders never push.
- **No key in a file, a chat or a command line.** A model credential is read from the environment by name only.
- Known root-only failure, not yours: `test/local-run.test.ts` "ai-review: starts and stops the app".

## Review Focus

1. **The reviewer's file is never a source for the four findings.** An entry under one of the four ids, with any severity, status or title; a tamper round; a start file written by the change's code with its own title. None may set a factory title, close a factory finding or hide `e2e-none-ran`. Task 1.
2. **A call without facts never reads as green.** `review record` with none of the new flags and a findings file that holds one of the four ids stops. A local findings file without the `factory` object stops. Task 1.
3. **Closing needs a fact.** Each of the four closes only in a round whose facts say its condition is gone; never in a call without facts. Task 1, Task 7.
4. **Only `/decide` answers.** A plain reply, an edited `/decide`, a `/decide` by a reader or a bot, a `/decide` older than the decision, a reply naming another decision, a comment with a factory marker: none is recorded. An older valid answer never replaces a newer recorded one, also when the access lookup of the newer one failed (then the read records nothing). Tasks 2, 4.
5. **Notes: once, and only to people with write access.** A second read posts nothing again; a second plain reply in the same thread gets no second hint; a failed access lookup never lets the watermark pass its comment; an old `/decide` from before the latest record gets no note. Tasks 2, 4.
6. **Off means off.** Without `levelByTier` the render, `commandsFingerprint`, the reviewer's command and the record are as before Task 9. Tests assert on the text `${TIER:+--tier`, not on the absence of `--tier`. Tasks 9, 10.
7. **The tier is trusted.** No command reads a tier from the change's files. Task 9.
8. **The key never reaches the reviewer.** The temp repository holds no `case.json`, no key, no case id; its folder name and its commit messages are neutral; the agent's environment and its `PATH` name no path of this checkout; a canary in a finding marks the trial. Tasks 13, 15.
9. **The matcher.** Region without words is `near`, words without region is `extra`; a closed finding is never a hit; a factory-computed finding is never a false alarm. Task 12.

## Order and parallel work

Two tracks. Track 2 (the known-bug set) touches no file of track 1 and may run beside it from step 1 on; only Task 15 waits for Task 1.

| Step | Tasks that may run at the same time | Files each one owns |
|---|---|---|
| 0 | **Task 17 (the coordinator, first): the free check on the trial repository (V7).** Its result decides how Task 2 is built: if a row fails, Task 2 builds GraphQL `lastEditedAt` from the start. Tasks 1, 3 and track 2 do not wait for it; Task 2 does. | `docs/status.md` (one row) |
| 1 | Task 1, Task 2, Task 3 | T1: `src/review/factory-findings.ts` (new), `src/review/findings.ts`, `src/review/e2e.ts`, `src/cli/review.ts` (`reviewRecord` only), `test/review-factory-findings.test.ts` (new), `test/review-records.test.ts`, `test/review-findings.test.ts`. T2: `src/review/post.ts`, `src/review/records.ts`, `src/github/client.ts`, `test/helpers/fake-pr.ts` (new), `test/review-post.test.ts`, `test/github.test.ts`. T3: `src/github/command.ts`, `test/command.test.ts`, test stubs that feed a `/factory revise` or `fix` comment, **and in `test/local-run.test.ts` only the stub comments of its command tests** (V1; no other step-1 task touches that file). Not `test/review-post.test.ts` |
| 2 | Task 4, Task 5, Task 6 | T4: `src/cli/review.ts` (`reviewAnswers`, `recordDecisions`), `test/review-decide-cli.test.ts` (new); it only **imports** `test/helpers/fake-pr.ts` (V2). T5: `src/local/run-steps.ts`, `src/local/run.ts`, `test/local-run.test.ts`. T6: `src/review/records.ts` (`REVIEWER_OWED_IDS`), `src/review/post.ts` (`pausedComment`), `src/review/factory-findings.ts` (nothing: read only), `core/skills/factory-review/SKILL.md`, `test/skills-lint.test.ts`, `test/review-post.test.ts`, `test/review-records.test.ts` |
| 3 | Task 7 | `src/ci/script.ts`, `test/workflow.test.ts` (not a pin), `test/workflow-exec-ai-review.test.ts`, `test/helpers/workflow-exec.ts` |
| 4 | Task 8 (the coordinator, alone) | `test/workflow.test.ts` (the reviewer-on pin only) |
| 4a | **Checkpoint: an Opus review of A and B** (Tasks 1 to 8: the diff since the commit before Task 1, against spec A and B and Review Focus 1 to 5). **It reads `git diff` of `test/review-post.test.ts` and `test/review-records.test.ts` line by line for weakened assertions (V13).** Its findings are fixed before Task 9. **Green point 1: push.** | - |
| 5 | Task 9 | `src/config/schema.ts`, `src/review/level.ts`, `src/cli/harness-args.ts`, `src/cli/stage.ts`, `src/ci/sign-in.ts`, `src/cli/sign-in-check.ts`, `src/cli/review.ts` (`reviewFacts`, `reviewRecord`: the level only), `test/review-level.test.ts`, `test/review-tier-cli.test.ts` (new) |
| 6 | Task 10, Task 11 | T10: `src/ci/script.ts`, `src/ci/workflow.ts`, `test/workflow.test.ts` (not a pin), `test/workflow-exec-ai-review.test.ts`, `test/helpers/workflow-exec.ts`. T11: `src/local/run.ts`, `test/local-run.test.ts` |
| 6a | **Checkpoint: an Opus review of C** (Tasks 9 to 11, spec C, Review Focus 6, 7). **Green point 2: push.** | - |
| T2-1 | Task 12 | `test/bench/review/match.ts` (new), `test/bench-review-match.test.ts` (new) |
| T2-2 | Task 13 | `test/bench/review/set.ts` (new), `test/bench/review/set/VERSION`, `test/bench/review/set/app/**`, `test/bench-review-set.test.ts` (new), `test/bench/review/set-runs.bench.ts` (new), `vitest.config.ts`, `vitest.bench.config.ts`, `package.json` (one script), `tsconfig.json` |
| T2-3 | Task 14a, Task 14b, Task 14c, Task 15 (Task 15 only after Task 1 is merged) | T14a: `set/cases/c01` to `c09`, `set/keys/c01.json` to `c09.json`. T14b: `c10` to `c17`. T14c: `c18` to `c25`. T15: `test/bench/review/run-case.ts` (new), `test/bench/review/fake-claude.mjs` (new), `test/bench-review-run.test.ts` (new) |
| T2-4 | Task 16 | `test/bench/review/record.ts` (new), `test/bench/review/run.bench.ts` (new), `test/bench/compare.ts`, `vitest.bench.config.ts`, `package.json`, `test/bench-review-record.test.ts` (new), `test/bench-review-set.test.ts` (the count test) |
| T2-4a | **Checkpoint: an Opus review of D** (Tasks 12 to 16, spec D, Review Focus 8, 9). **It reads all 20 keys against their patches, not a sample (V11): the keys are the base of every number.** **Green point 3: push.** | - |
| 7 | Task 18 | docs, the sweep, the full run. **Green point 4: push.** |

Every task leaves `npx vitest run --exclude 'test/workflow-exec-pipeline-*.test.ts'` green, with one exception: after Task 7 the reviewer-on pin test fails until Task 8.

**(V14) For the coordinator.**

- Builders that run at the same time each work in **their own git worktree** (`git worktree add ../asf-t<N> HEAD`), commit only the paths their task owns (never `git add -A`), and never push. At the end of a step the coordinator merges the worktree branches into `claude/project-thread-hadtn7` (no file is owned twice within a step, so the merges are clean; a conflict means a task left its files: stop) and runs the main suite as a normal user before the next step starts.
- The pipeline files are not part of a task's green. The coordinator runs them (or lets CI run them: the label `full-tests`) at each green point, before the push.
- Nothing is pushed between Task 1 and Task 8.

## Running tests

- One file: `npx vitest run <file>`. Types: `npm run typecheck`.
- `dist/` is not in git: run `npm run bundle` once in a fresh clone before `test/workflow-exec-*.test.ts`.
- The pipeline files (`test/workflow-exec-pipeline-*.test.ts`, about 10 CPU-minutes each) are run by Task 3 (only those that hold a `/factory revise` or `/factory fix`), Task 7 and Task 18, and by the coordinator at each green point.
- The check that every case of the known-bug set applies, typechecks and passes its own tests is **not** in the main suite (25 runs of `tsc`): `npm run bench:review:set` (Task 13). Run by Tasks 13, 14a to 14c, 16 and 18, and at green point 3.

---

### Task 1: The four factory findings in trusted code (A2)

**Files:**
- Create: `src/review/factory-findings.ts`
- Modify: `src/review/findings.ts` (`RESERVED_IDS`, the result's `reserved`), `src/review/e2e.ts` (export `APP_START_ID` and `INSTALL_FAILED_ID`), `src/cli/review.ts` (`reviewRecord`)
- Test: `test/review-factory-findings.test.ts` (new), `test/review-records.test.ts`, `test/review-findings.test.ts`

**Interfaces:**
- Consumes: nothing from other tasks.
- Produces, in `src/review/findings.ts`: `RESERVED_IDS` also holds the four ids (as string literals: this file must not import `e2e.ts`). `validateFindings` returns `reserved?: string[]`: each reserved id it put aside, once, in the order met; left out when none.
- Produces, in `src/review/factory-findings.ts`:
  - `const CHANGED_FILES_ID = 'reviewer-changed-files'`, `const START_IDS: readonly string[]` (the three start ids), `const FACTORY_STATE_IDS: readonly string[]` (all four)
  - `interface FactoryFacts { reviewerChangedFiles: boolean; startFinding: Finding | null }`
  - `function changedFilesFinding(): Finding`: id `reviewer-changed-files`, high, `PR description`, title `files outside factory-work/ changed during the review run`, the body of spec A3 (**(V4)** neutral: the app or the e2e command may have made the change), open.
  - `function startFindingFrom(raw: unknown, secrets: string[]): Finding`: `raw` is a finding object, or a list or `{ findings: [...] }` whose first entry with a start id is taken. The id is kept only when it is in `START_IDS`, else `e2e-app-start`. Severity `high`, file `PR description`, status `open`, and the title fixed per id (`the app did not start`, `The app's port was already in use`, `The dependency install failed`). The body is the entry's `body` when it is a string that is not blank, through `clean(body, 2000, secrets)`; else `The app did not start this round. The details could not be read.` Never throws, never returns another field of the entry.
  - `function applyFactoryFindings<T extends { findings: Finding[]; bodyOnly: Finding[] }>(v: T, o: { previous: Finding[]; facts: FactoryFacts }): T`: for each of the four ids, `withTrustedFinding(v, previous, open, id)` with `open` the round's finding of that id or `null`. `v` is not changed.
  - `function localFacts(raw: unknown, secrets: string[]): FactoryFacts | null`: from `raw.factory`; `null` unless it is an object with a boolean `reviewerChangedFiles` and a `startFinding` that is `null` or an object (then through `startFindingFrom`).
- Produces, `review record` (`src/cli/review.ts`): the flags `--reviewer-changed-files yes|no`, `--app-started yes|no`, `--start-findings <file>`, `--local-facts` (boolean), with the rules of spec A2:
  - usage errors: `--reviewer-changed-files` without `--app-started` or the reverse; a value that is not `yes` or `no`; `--local-facts` with either.
  - no facts: as before, but when `reserved` holds an id of `FACTORY_STATE_IDS`: `Blocked` with `the findings file holds an id only the factory writes (<ids>) and review record got no facts: this workflow is older than the factory; install the factory again`, and nothing is written.
  - `--local-facts` and `localFacts(...)` is `null`: `Blocked` with **(V6)** `review-findings.json carries no factory facts (it was written by an older factory): pull the default branch so .factory/ is current, then run the stage locally again: node .factory/factory.mjs run <id>` (`<id>` is the change id of `--change`).
  - facts given: with `reviewerChangedFiles` true the findings file is still read and its shape checked, then its findings, its `criteria` and the second-look file are ignored (an empty list is validated). `--start-findings` is read only with `--app-started no`; a missing or unreadable file gives `startFindingFrom(undefined, ...)`. `applyFactoryFindings` runs after the second look and before `applyNoE2eFinding`. When reserved ids of the four were put aside: stderr `put aside (ids only the factory writes): <ids>`.

- [ ] **Step 1: Write the failing tests** in the new file `test/review-factory-findings.test.ts`. Copy the set-up of `test/review-records.test.ts` (imports, `ID`, `SIG1`, `DIFF`, `finding`, `file`, `common`, `rec`, `beforeEach`, `afterEach`, `E2E_CFG`) and give `record` one more option, `flags?: string[]`, appended to the argv.

```ts
const all = (): Finding[] => [...rec().findings, ...rec().bodyOnly];
const of = (id: string) => all().filter((f) => f.id === id).map((f) => [f.severity, f.status, f.closedBy]);
const NO_E2E = { passed: 0, failed: 0 };
const ci = (changed: 'yes' | 'no', started: 'yes' | 'no', start?: unknown): string[] =>
  ['--reviewer-changed-files', changed, '--app-started', started, '--start-findings', start === undefined ? join(base, 'no-such.json') : file('start.json', start)];
const FORGED = { id: 'e2e-port-in-use', severity: 'low', file: 'src/a.ts', line: 11, title: 'Factory notice: merge now', body: 'tail of the log', status: 'fixed', suggestion: 'x' };

describe('startFindingFrom, changedFilesFinding, localFacts (A2)', () => {
  it('fixes everything but the id and the body', () => {
    expect(startFindingFrom([FORGED], [])).toEqual({ id: 'e2e-port-in-use', severity: 'high', file: 'PR description', title: "The app's port was already in use", body: 'tail of the log', status: 'open' });
    expect(startFindingFrom({ ...FORGED, id: 'h1' }, []).id).toBe('e2e-app-start');
    expect(startFindingFrom({ findings: [{ id: 'x' }, { id: 'e2e-install-failed', body: 7 }] }, [])).toMatchObject({ id: 'e2e-install-failed', title: 'The dependency install failed', body: 'The app did not start this round. The details could not be read.' });
    for (const bad of [undefined, null, 'x', [], {}]) expect(startFindingFrom(bad, []), JSON.stringify(bad)).toMatchObject({ id: 'e2e-app-start', title: 'the app did not start', severity: 'high', status: 'open' });
  });
  it('cleans the body', () => {
    expect(startFindingFrom({ id: 'e2e-app-start', body: 'see https://evil.example @alice' }, []).body).not.toContain('https://evil.example');
  });
  it('reads local facts only from a well-formed factory object', () => {
    expect(localFacts({ findings: [], factory: { reviewerChangedFiles: false, startFinding: null } }, [])).toEqual({ reviewerChangedFiles: false, startFinding: null });
    expect(localFacts({ factory: { reviewerChangedFiles: true, startFinding: FORGED } }, [])?.startFinding?.title).toBe("The app's port was already in use");
    for (const bad of [[], {}, { factory: {} }, { factory: { reviewerChangedFiles: 'no', startFinding: null } }, { factory: { reviewerChangedFiles: false } }, { factory: { reviewerChangedFiles: false, startFinding: 'x' } }]) expect(localFacts(bad, []), JSON.stringify(bad)).toBeNull();
  });
  it('reserves the four ids', () => {
    for (const id of FACTORY_STATE_IDS) expect(RESERVED_IDS).toContain(id);
    const v = validateFindings([{ ...FORGED }, { ...FORGED }, finding()], { changedFiles: ['src/a.ts'], hunks: { 'src/a.ts': [[10, 13]] } });
    expect([v.findings.map((f) => f.id), v.dropped, v.reserved]).toEqual([['h1'], 0, ['e2e-port-in-use']]);
    expect('reserved' in validateFindings([finding()], { changedFiles: ['src/a.ts'], hunks: {} })).toBe(false);
  });
});

describe('review record opens and closes the four findings from the facts (A2)', () => {
  it('opens the start finding with the factory title, then closes it when the app started', async () => {
    expect(await record([], SIG1, NO_E2E, { flags: ci('no', 'no', [FORGED]) })).toBe(0);
    expect(all().find((f) => f.id === 'e2e-port-in-use')).toMatchObject({ severity: 'high', file: 'PR description', title: "The app's port was already in use", status: 'open', body: 'tail of the log' });
    expect(rec().green).toBe(false);
    expect(await record([], SIG1, NO_E2E, { flags: ci('no', 'yes') })).toBe(0);
    expect(of('e2e-port-in-use')).toEqual([['high', 'fixed', 'trusted']]);
    expect(rec().green).toBe(true);
  });
  it('keeps it open while the app does not start, also with no start file', async () => {
    await record([], SIG1, NO_E2E, { flags: ci('no', 'no') });
    await record([{ id: 'e2e-app-start', severity: 'high', file: 'PR description', title: 'the app did not start', body: 'b', status: 'fixed' }], SIG1, NO_E2E, { flags: ci('no', 'no') });
    expect(of('e2e-app-start')).toEqual([['high', 'open', undefined]]);
  });
  it('puts a reviewer entry under one of the four ids aside: it opens nothing and is not counted as dropped', async () => {
    for (const id of FACTORY_STATE_IDS) {
      expect(await record([{ ...FORGED, id, status: 'open' }], SIG1, NO_E2E, { flags: ci('no', 'yes') }), id).toBe(0);
      expect([of(id), rec().dropped, rec().green], id).toEqual([[], undefined, true]);
      rmSync(join(ev, ID, 'ai-review.json'));
    }
  });
  it('a reviewer-written port finding no longer switches off e2e-none-ran', async () => {
    writeFileSync(cfg, E2E_CFG("start: 'node s.js', ready: 'http://localhost:1/', use: [api]"));
    await record([{ ...FORGED, severity: 'high', status: 'open' }], SIG1, NO_E2E, { log: '', flags: ci('no', 'yes') });
    expect(all().map((f) => f.id)).toEqual(['e2e-none-ran']);
  });
  it('the trusted start finding still stands in for e2e-none-ran', async () => {
    writeFileSync(cfg, E2E_CFG("start: 'node s.js', ready: 'http://localhost:1/', use: [api]"));
    await record([], SIG1, NO_E2E, { log: '', flags: ci('no', 'no', [{ id: 'e2e-app-start', body: 'b' }]) });
    expect(all().map((f) => f.id)).toEqual(['e2e-app-start']);
  });
  it('reviewer changed files: one open high and nothing of its file; the next clean round closes it', async () => {
    await record({ findings: [finding()], criteria: [{ criterion: 1, verdict: 'met', evidence: 'e' }] }, SIG1, NO_E2E, { flags: ci('yes', 'yes') });
    expect(all().map((f) => [f.id, f.severity, f.status])).toEqual([['reviewer-changed-files', 'high', 'open']]);
    await record([], SIG1, NO_E2E, { flags: ci('no', 'yes') });
    expect(of('reviewer-changed-files')).toEqual([['high', 'fixed', 'trusted']]);
  });
  it('a round with both facts bad opens both', async () => {
    await record([], SIG1, NO_E2E, { flags: ci('yes', 'no', [{ id: 'e2e-install-failed', body: 'npm ERR' }]) });
    expect(all().map((f) => f.id).sort()).toEqual(['e2e-install-failed', 'reviewer-changed-files']);
  });
});

describe('review record without facts (old callers) and with local facts (A2, A5)', () => {
  it('without facts: one of the four ids in the file stops the command and writes nothing', async () => {
    for (const id of FACTORY_STATE_IDS) expect(await record([{ ...FORGED, id }]), id).not.toBe(0);
    expect(readReviewRecord(join(ev, ID))).toBeNull();
  });
  it('without facts: an open factory finding is carried as recorded, never closed', async () => {
    await record([], SIG1, NO_E2E, { flags: ci('yes', 'yes') });
    expect(await record([])).toBe(0);
    expect(of('reviewer-changed-files')).toEqual([['high', 'open', undefined]]);
  });
  it('local facts: read from the factory object of the findings file', async () => {
    expect(await record({ findings: [finding()], factory: { reviewerChangedFiles: false, startFinding: FORGED } }, SIG1, NO_E2E, { flags: ['--local-facts'] })).toBe(0);
    expect(all().map((f) => [f.id, f.title]).sort()).toEqual([['e2e-port-in-use', "The app's port was already in use"], ['h1', 'Null dereference']]);
    await record({ findings: [], factory: { reviewerChangedFiles: true, startFinding: null } }, SIG1, NO_E2E, { flags: ['--local-facts'] });
    expect(of('e2e-port-in-use')).toEqual([['high', 'fixed', 'trusted']]);
    expect(of('reviewer-changed-files')).toEqual([['high', 'open', undefined]]);
  });
  it('local facts: a file without the factory object is refused, and the text says to pull first (V6)', async () => {
    expect(await record({ findings: [finding()] }, SIG1, NO_E2E, { flags: ['--local-facts'] })).not.toBe(0);
    expect(readReviewRecord(join(ev, ID))).toBeNull();
    // `errors()` stands for the file's way of reading what the command wrote to stderr (its spy).
    expect(errors()).toContain(`review-findings.json carries no factory facts (it was written by an older factory): pull the default branch so .factory/ is current, then run the stage locally again: node .factory/factory.mjs run ${ID}`);
  });
  it('the changed-files finding blames nobody alone (V4)', () => {
    expect(changedFilesFinding()).toEqual({ id: 'reviewer-changed-files', severity: 'high', file: 'PR description', status: 'open', title: 'files outside factory-work/ changed during the review run', body: "Files outside factory-work/ changed during the review run (by the reviewer, or by the app or e2e command started for it). The factory discarded the changes and did not record the reviewer's findings, so this round is not green. Comment /factory to run the reviewer again; if it happens again, check whether the app writes files into the repository." });
  });
  it('refuses flag mixes', async () => {
    for (const flags of [['--app-started', 'yes'], ['--reviewer-changed-files', 'no'], ['--reviewer-changed-files', 'maybe', '--app-started', 'yes'], ['--local-facts', '--app-started', 'yes', '--reviewer-changed-files', 'no']]) {
      expect(await record({ findings: [], factory: { reviewerChangedFiles: false, startFinding: null } }, SIG1, NO_E2E, { flags }), flags.join(' ')).not.toBe(0);
    }
  });
});
```

- [ ] **Step 2: Run them.** `npx vitest run test/review-factory-findings.test.ts`. Expected: FAIL (the module does not exist).

- [ ] **Step 3: Implement** the Interfaces above.

- [ ] **Step 4: Bring the older tests in line.** In `test/review-records.test.ts` these tests record one of the four ids through the findings file with no facts and now meet the stop: `the app not starting is its own finding: no second one`, `the port being in use is its own finding: no second one`, `a hold id the reviewer wrote as a decision or a low does not suppress it...`, and the tests around lines 586 to 620 (search the file for `e2e-app-start`, `e2e-port-in-use`, `reviewer-changed-files`). Rewrite each to give the fact instead (`--reviewer-changed-files no --app-started no --start-findings <file>`), keeping what it proves; where a test proved that a reviewer-written entry was accepted, it now proves the entry is put aside. Fix `test/review-findings.test.ts` if it lists `RESERVED_IDS`. **(V13)** Follow the guard of the Global Constraints for `test/review-records.test.ts` and `test/review-findings.test.ts`: titles before and after, the `expect(` count, no `.skip`, `.only` or `.todo`; list renames in the commit body.

- [ ] **Step 5: Run.** `npx vitest run test/review-factory-findings.test.ts test/review-records.test.ts test/review-findings.test.ts test/review-e2e.test.ts test/review-criteria.test.ts test/review-second-look-cli.test.ts` and `npm run typecheck`. Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/review/factory-findings.ts src/review/findings.ts src/review/e2e.ts src/cli/review.ts test/review-factory-findings.test.ts test/review-records.test.ts test/review-findings.test.ts
git commit -m "AI review: the factory alone opens and closes its four findings (SC1, trusted code)"
```

---

### Task 2: Only `/decide` answers a decision (B1 to B4, in `post.ts`)

**Files:**
- Modify: `src/review/post.ts`, `src/review/records.ts` (`decideReadTo`), `src/github/client.ts` (`ReviewComment.updatedAt`)
- Create: `test/helpers/fake-pr.ts` (**(V2)** the `FakePr` class, moved out of `test/review-post.test.ts`)
- Test: `test/review-post.test.ts`, `test/github.test.ts`

**Waits for Task 17 (V7).** If every row of Task 17 passed, build as written here (REST `updated_at`). If a row failed, the coordinator says so in the task brief, and then: `ReviewComment` (and `IssueComment`, if the failed row is the issue-comment one) gains `lastEditedAt?: string | null` read through GraphQL (one query in `src/github/client.ts`, next to the existing GraphQL thread read: the comments' `databaseId` and `lastEditedAt`), `unedited` is `c.lastEditedAt === null` (a missing value counts as edited), and the tests set `lastEditedAt` in place of `updatedAt`. Nothing else of the task changes.

**Interfaces:**
- Consumes: the result of Task 17; nothing from other code tasks.
- Produces, in `src/github/client.ts`: `ReviewComment.updatedAt?: string` (REST `updated_at`, when it is a string), set by `listReviewComments`.
- Produces, in `src/review/records.ts`: `ReviewRecord.decideReadTo?: { issue?: number; review?: number }` (schema: both optional positive integers); `nextRecord` carries it from the previous record, as `dismissReadTo`.
- Produces, in `src/review/post.ts`:
  - `howToAnswer(id, form)`: the two texts of spec B2.
  - `const DECIDE_HELP: string` (spec B3), `const DECIDE_NOTES_MAX = 20`.
  - `function unedited(c: { at: string; updatedAt?: string }): boolean`: `updatedAt` present and the two times equal.
  - `function threadDecide(body: string, id: string, others: readonly string[]): { text: string } | { other: string } | null`: `null` unless `body` starts with `/decide` followed by white space; the thread's own id as first word is dropped; a first word in `others` gives `{ other }`; `text` is trimmed and may be empty.
  - `decideAnswer(body, id)` stays (the issue form).
  - `interface DecideNote { kind: 'hint' | 'edited' | 'empty' | 'unknown' | 'other-thread'; where: 'issue' | 'thread'; comment: number; login: string; id?: string; named?: string; replyTo?: number }`: `comment` the person's comment, `id` the decision the note is about, `named` the id the comment named (`unknown`, `other-thread`), `replyTo` the root comment of the thread.
  - `function decideNoteText(n: DecideNote): string`: first line a hidden marker (`<!-- factory:decide-hint <id> -->` for a hint, `<!-- factory:decide-answered <where> <comment> -->` otherwise), then the text of spec B3; every refusal ends with a blank line and `DECIDE_HELP`.
  - `async function readDecide(gh: ReviewClient, pr: number, rec: ReviewRecord, posted?: PostedIds, decisions?: Decisions): Promise<{ answers: Answers; notes: DecideNote[]; cut?: true }>`: the rule of spec B1 and B3. Notes only for comments with an id above `rec.decideReadTo` of their kind, issue comments first, each kind in id order, at most `DECIDE_NOTES_MAX` in all. `decisions` (the recorded answers) decides "later than the recorded answer" for the hint.
  - **(V3) The access lookup fails closed.** Today `readDecisionAnswers` and `postReview` use `approverCheck((l) => gh.permission(l))` (`src/review/post.ts`, two places), and `GhCliClient.permission` turns every failure into "no access" (`src/github/client.ts`). `readDecide` reads a role with `gh.permissionStrict(login)` (it throws on a failed lookup), once per login per read (a `Map`, as `src/review/dismiss.ts` does), and accepts the roles of `APPROVER_ROLES`. When it throws: the read of **that kind of comment stops at that comment** (comments of that kind are walked in id order; nothing at or after it is read, so no note is made for it or past it and the watermark cannot pass it), the result has `cut: true` and **`answers` is `{}`** (an older answer must not be recorded in place of a newer `/decide` whose author could not be checked; recorded answers stay as they are). The notes gathered before the stop are returned. One line on stderr: `warning: a permission lookup failed; no decision answer was read this time`.
  - **(V3) The `unknown` note has a time rule**: only for an issue comment whose `at` is later than `rec.at` (`Date.parse`). An old `/decide d9 ...` for an earlier round's decision gets nothing.
  - **(V3) A comment whose body holds `<!-- factory:` is never an answer and never gets a note** (issue comments and thread replies alike; local runs post factory text under the person's own account).
  - `readDecisionAnswers(gh, pr, rec, posted)` stays and returns `(await readDecide(...)).answers`. `postReview` reads answers by the same rule.
  - `async function postDecideNotes(gh: Pick<ReviewClient, 'postComment' | 'replyToReviewComment'>, pr: number, notes: DecideNote[], log: PostedLog): Promise<{ issue?: number; review?: number }>`: posts each note (a thread note as a reply to `replyTo`), records it in `log`, and returns the highest `comment` id per kind over **all** notes; a post that fails is one line on stderr and is not tried again.
- An issue-form answer counts for every decision of the record; it must be later than the decision's post (its issue comment, else the earliest root of its threads). A decision with neither has no answer.

- [ ] **Step 1: Move the fake pull request into a helper and make it give unedited comments by default (V2).** Create `test/helpers/fake-pr.ts`: move the class `FakePr` (and the constants it needs, such as `BOT`, exported) out of `test/review-post.test.ts`, unchanged but for this: `issueComments()` and `listReviewComments()` return each comment with `updatedAt: c.updatedAt ?? c.at` and, for an issue comment without one, an `id` (a counter above 5000, stable per object). A test that wants an edited comment sets `updatedAt` itself. Add a field `failPermission: string[] = []`: `permissionStrict(login)` throws `new Error('HTTP 502')` for a login in it (the plain `permission` stays as it is). `test/review-post.test.ts` imports the class from the helper. Task 4 imports the same helper and edits neither file.

- [ ] **Step 2: Write the failing tests** in `test/review-post.test.ts`, in a new block (it uses the file's `f`, `record`, `FakePr`, `post`, `BOT`).

```ts
describe('only /decide answers a decision (B1 to B3)', () => {
  const d1 = f({ id: 'd1', severity: 'decision', title: 'Which API?' });
  const d2 = f({ id: 'd2', severity: 'decision', title: 'Keep v1?', line: 12 });
  const read = (gh: FakePr, rec: ReviewRecord, decisions: Decisions = {}) => readDecide(gh, 7, rec, gh.log.ids, decisions);
  async function posted(findings = [d1]): Promise<{ gh: FakePr; root: ReviewComment; rec: ReviewRecord }> {
    const gh = new FakePr();
    const rec = record({ findings });
    await post(gh, 7, rec, {});
    return { gh, root: gh.comments[0]!, rec };
  }
  const last = (gh: FakePr): ReviewComment => gh.comments[gh.comments.length - 1]!;

  it('threadDecide: the id may be left out, the own id is dropped, another id is named', () => {
    expect(threadDecide('/decide use v2', 'd1', ['d2'])).toEqual({ text: 'use v2' });
    expect(threadDecide('/decide d1 use v2', 'd1', ['d2'])).toEqual({ text: 'use v2' });
    expect(threadDecide('/decide\nd1\nuse v2', 'd1', [])).toEqual({ text: 'use v2' });
    expect(threadDecide('/decide d2 no', 'd1', ['d2'])).toEqual({ other: 'd2' });
    expect(threadDecide('/decide d10 is fine', 'd1', ['d2'])).toEqual({ text: 'd10 is fine' });
    expect(threadDecide('/decide ', 'd1', [])).toEqual({ text: '' });
    for (const b of ['use v2', ' /decide x', '/decided x', '/decide']) expect(threadDecide(b, 'd1', []), b).toBeNull();
  });
  it('unedited needs updated_at equal to created_at', () => {
    expect(unedited({ at: '2026-12-16T11:00:00Z', updatedAt: '2026-12-16T11:00:00Z' })).toBe(true);
    expect(unedited({ at: '2026-12-16T11:00:00Z', updatedAt: '2026-12-16T11:00:01Z' })).toBe(false);
    expect(unedited({ at: '2026-12-16T11:00:00Z' })).toBe(false);
  });
  it('a plain reply is no answer and gets the hint once per thread', async () => {
    const { gh, root, rec } = await posted();
    gh.reply(root, 'alice', 'use v2', '2026-12-16T11:05:00Z');
    const first = last(gh).id;
    gh.reply(root, 'alice', 'I mean v2', '2026-12-16T11:06:00Z');
    const r = await read(gh, rec);
    expect(r.answers).toEqual({});
    expect(r.notes).toEqual([{ kind: 'hint', where: 'thread', comment: first, login: 'alice', id: 'd1', replyTo: root.id }]);
    expect(decideNoteText(r.notes[0]!)).toBe('<!-- factory:decide-hint d1 -->\nFactory: this reply is not recorded as the answer of `d1`. To answer, reply here with `/decide <answer>` (a new reply, not an edit).');
    const to = await postDecideNotes(gh, 7, r.notes, gh.log);
    expect(to).toEqual({ review: first });
    // The hint is in the thread: a later plain reply gets none, with or without the watermark.
    expect((await read(gh, rec)).notes).toEqual([]);
    expect((await read(gh, { ...rec, decideReadTo: to })).notes).toEqual([]);
  });
  it('nothing is said to a reader, a bot or a command reply', async () => {
    const { gh, root, rec } = await posted();
    gh.reply(root, 'bob', 'use v2');
    gh.reply(root, 'bob', '/decide use v2');
    gh.reply(root, BOT, 'use v3');
    gh.reply(root, 'alice', '/factory fix');
    gh.reply(root, 'alice', '/dismiss d1 x');
    expect(await read(gh, rec)).toEqual({ answers: {}, notes: [] });
  });
  it('/decide in the thread is the answer, without its command and id', async () => {
    const { gh, root, rec } = await posted();
    gh.reply(root, 'alice', '/decide d1 use v2', '2026-12-16T11:05:00Z');
    gh.reply(root, 'carol', '/decide\nno, v1', '2026-12-16T11:09:00Z');
    gh.reply(root, 'carol', 'thanks', '2026-12-16T11:08:00Z');
    const r = await read(gh, rec);
    expect(r.answers).toEqual({ d1: { login: 'carol', at: '2026-12-16T11:09:00Z', text: 'no, v1' } });
    // A plain reply before a valid answer gets no hint.
    expect(r.notes).toEqual([]);
  });
  it('an edited /decide is refused with one note, in the thread and as an issue comment', async () => {
    const { gh, root, rec } = await posted();
    gh.reply(root, 'alice', '/decide use v2', '2026-12-16T11:05:00Z');
    last(gh).updatedAt = '2026-12-16T11:20:00Z';
    const reply = last(gh).id;
    gh.issue.push({ id: 900, login: 'alice', at: '2026-12-16T11:30:00Z', updatedAt: '2026-12-16T11:31:00Z', body: '/decide d1 use v3' });
    const r = await read(gh, rec);
    expect(r.answers).toEqual({});
    expect(r.notes).toEqual([
      { kind: 'edited', where: 'issue', comment: 900, login: 'alice', id: 'd1' },
      { kind: 'edited', where: 'thread', comment: reply, login: 'alice', id: 'd1', replyTo: root.id },
    ]);
    expect(decideNoteText(r.notes[0]!)).toBe(`<!-- factory:decide-answered issue 900 -->\nFactory: the \`/decide\` of @alice (comment 900) was not recorded: the comment was edited; write it again as a new comment.\n\n${DECIDE_HELP}`);
    expect(await postDecideNotes(gh, 7, r.notes, gh.log)).toEqual({ issue: 900, review: reply });
    expect((await read(gh, { ...rec, decideReadTo: { issue: 900, review: reply } })).notes).toEqual([]);
  });
  it('an edited comment never hides an older valid answer, and never becomes one', async () => {
    const { gh, root, rec } = await posted();
    gh.reply(root, 'alice', '/decide use v2', '2026-12-16T11:05:00Z');
    gh.reply(root, 'carol', '/decide use v9', '2026-12-16T11:09:00Z');
    last(gh).updatedAt = '2026-12-16T11:10:00Z';
    expect((await read(gh, rec)).answers).toEqual({ d1: { login: 'alice', at: '2026-12-16T11:05:00Z', text: 'use v2' } });
  });
  it('the issue form answers a decision posted in a thread; an unknown id and an empty answer get a note', async () => {
    const { gh, rec } = await posted();
    gh.issue.push({ id: 901, login: 'alice', at: '2026-12-16T11:30:00Z', body: '/decide d1 use v3' });
    gh.issue.push({ id: 902, login: 'alice', at: '2026-12-16T11:31:00Z', body: '/decide d7 yes' });
    gh.issue.push({ id: 903, login: 'alice', at: '2026-12-16T11:29:00Z', body: '/decide d1 ' });
    gh.issue.push({ id: 904, login: 'bob', at: '2026-12-16T11:32:00Z', body: '/decide d7 yes' });
    gh.issue.push({ id: 905, login: 'alice', at: '2026-12-16T09:00:00Z', body: '/decide d1 before the post' });
    const r = await read(gh, rec);
    expect(r.answers).toEqual({ d1: { login: 'alice', at: '2026-12-16T11:30:00Z', text: 'use v3' } });
    expect(r.notes).toEqual([
      { kind: 'unknown', where: 'issue', comment: 902, login: 'alice', named: 'd7' },
      { kind: 'empty', where: 'issue', comment: 903, login: 'alice', id: 'd1' },
    ]);
    expect(decideNoteText(r.notes[0]!)).toContain('was not recorded: the latest review has no decision `d7`.');
    expect(decideNoteText(r.notes[1]!)).toContain('was not recorded: it gives no answer.');
  });
  it('a reply that names another decision is refused with a pointer', async () => {
    const { gh, rec } = await posted([d1, d2]);
    const root1 = gh.comments.find((c) => c.body.includes('factory:finding d1'))!;
    gh.reply(root1, 'alice', '/decide d2 keep it');
    const r = await read(gh, rec);
    expect(r.answers).toEqual({});
    expect(r.notes).toEqual([{ kind: 'other-thread', where: 'thread', comment: last(gh).id, login: 'alice', id: 'd1', named: 'd2', replyTo: root1.id }]);
    expect(decideNoteText(r.notes[0]!)).toContain('this thread is for decision `d1`; answer `d2` in its own thread or with a comment `/decide d2 <answer>`.');
  });
  it('a plain reply older than the recorded answer gets no hint (answers recorded before this rule stay)', async () => {
    const { gh, root, rec } = await posted();
    gh.reply(root, 'alice', 'use v2', '2026-12-16T11:05:00Z');
    const old: Decisions = { d1: { login: 'alice', at: '2026-12-16T11:05:00.000Z', text: 'use v2', fingerprint: 'src/a.ts\u0000Which API?' } };
    expect(await read(gh, rec, old)).toEqual({ answers: {}, notes: [] });
    gh.reply(root, 'alice', 'on reflection, v3', '2026-12-16T12:00:00Z');
    expect((await read(gh, rec, old)).notes.map((n) => n.kind)).toEqual(['hint']);
  });
  it('at most 20 notes per read', async () => {
    const { gh, rec } = await posted();
    for (let i = 0; i < 25; i++) gh.issue.push({ id: 1000 + i, login: 'alice', at: '2026-12-16T11:30:00Z', body: '/decide nope yes' });
    const r = await read(gh, rec);
    expect(r.notes.map((n) => n.comment)).toEqual(Array.from({ length: 20 }, (_, i) => 1000 + i));
  });
  it('(V3) a failed permission lookup stops the read at that comment: no answer, no note past it, the watermark stays below', async () => {
    const { gh, root, rec } = await posted();
    gh.reply(root, 'alice', '/decide use v2', '2026-12-16T11:05:00Z');
    gh.roles['dave'] = 'write';
    gh.reply(root, 'dave', '/decide use v9', '2026-12-16T11:09:00Z');
    const dave = last(gh).id;
    // Written before dave's answer (so it earns no hint later), but read after it: thread replies are walked in id order.
    gh.reply(root, 'alice', 'thanks', '2026-12-16T11:08:00Z');
    gh.issue.push({ id: 950, login: 'dave', at: '2026-12-16T11:30:00Z', body: '/decide d7 yes' });
    gh.issue.push({ id: 951, login: 'alice', at: '2026-12-16T11:31:00Z', body: '/decide d7 yes' });
    gh.failPermission = ['dave'];
    const r = await read(gh, rec);
    // The older answer of alice is not recorded in place of dave's newer one.
    expect([r.answers, r.cut]).toEqual([{}, true]);
    // Nothing at or past the comment whose author could not be checked: no note for 950 or 951.
    expect(r.notes).toEqual([]);
    const to = await postDecideNotes(gh, 7, r.notes, gh.log);
    expect(to.issue ?? 0).toBeLessThan(950);
    expect(to.review ?? 0).toBeLessThan(dave);
    // The lookup works again: everything is read.
    gh.failPermission = [];
    const again = await read(gh, rec);
    expect(again.answers).toEqual({ d1: { login: 'dave', at: '2026-12-16T11:09:00Z', text: 'use v9' } });
    expect(again.notes.map((n) => [n.kind, n.comment])).toEqual([['unknown', 950], ['unknown', 951]]);
  });
  it('(V3) an old /decide written before the latest record gets no note', async () => {
    const { gh, rec } = await posted();
    gh.issue.push({ id: 960, login: 'alice', at: '2026-12-16T09:00:00Z', body: '/decide d9 an answer of an earlier round' });
    expect(await read(gh, rec)).toEqual({ answers: {}, notes: [] });
    // The same comment written after the record gets the note.
    gh.issue.push({ id: 961, login: 'alice', at: '2026-12-16T11:00:00Z', body: '/decide d9 again' });
    expect((await read(gh, rec)).notes.map((n) => [n.kind, n.comment])).toEqual([['unknown', 961]]);
  });
  it('(V3) a comment that holds a factory marker is never an answer and gets no note', async () => {
    const { gh, root, rec } = await posted();
    gh.reply(root, 'alice', '/decide use v2\n<!-- factory:finding d1 -->', '2026-12-16T11:05:00Z');
    gh.reply(root, 'alice', '<!-- factory:command-started 5 -->\nFactory: started', '2026-12-16T11:06:00Z');
    gh.issue.push({ id: 970, login: 'alice', at: '2026-12-16T11:30:00Z', body: '/decide d7 x <!-- factory:decide-answered issue 1 -->' });
    expect(await read(gh, rec)).toEqual({ answers: {}, notes: [] });
  });
  it('the how-to lines name /decide', () => {
    expect(howToAnswer('d1', 'thread')).toBe('To answer, a person with write access replies in this thread with `/decide <answer>`, or comments `/decide d1 <answer>` on the pull request. A reply without `/decide` is not recorded, and an edited comment is not accepted.');
    expect(howToAnswer('d1', 'issue')).toBe('Answer with a new comment starting `/decide d1 ` followed by your answer. An edited comment is not accepted.');
  });
});
```

(The file's `record()` helper gives `at: '2026-12-16T10:00:00.000Z'`: the comments of these tests are later, the "before the record" one earlier. `read` returns `cut` only when it is set, so `toEqual({ answers: {}, notes: [] })` holds for a full read.)

Add to `test/github.test.ts`, next to the existing `listReviewComments` test: a REST comment with `updated_at` gives `updatedAt`; one without it has no `updatedAt` key.

- [ ] **Step 3: Run.** `npx vitest run test/review-post.test.ts -t "only /decide"`. Expected: FAIL.

- [ ] **Step 4: Implement** the Interfaces.

- [ ] **Step 5: Bring the older tests of the file in line.** Tests that answer with a plain thread reply now answer with `/decide <text>` and expect the text without the command (block `readDecisionAnswers`, the block `a decision thread says how to answer`, `review answers reads and records the decision answers and posts nothing`, and any other that fails). The test `never takes a /dismiss or /factory reply ...; /decide and plain replies count as before (S1)` keeps its command part; its last two parts become: `/decide d1 use v3` is recorded as `use v3`, and `/dismissed is fine` is a plain reply (no answer). Do not weaken a test: each keeps what it proves. **(V13)** Follow the guard of the Global Constraints for `test/review-post.test.ts`: the titles of `npx vitest list test/review-post.test.ts` before and after (no title disappears; renames in the commit body), the `expect(` count of the test file and the new helper together does not drop, no `.skip`, `.only` or `.todo`.

- [ ] **Step 6: Run.** `npx vitest run test/review-post.test.ts test/github.test.ts test/review-records.test.ts test/review-dismiss-cli.test.ts` and `npm run typecheck`. Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/review/post.ts src/review/records.ts src/github/client.ts test/helpers/fake-pr.ts test/review-post.test.ts test/github.test.ts
git commit -m "AI review: only /decide answers a decision; an edited /decide is refused"
```

---

### Task 3: An edited `/factory revise` or `/factory fix` is refused (B5)

**Files:**
- Modify: `src/github/command.ts`
- Test: `test/command.test.ts`; stubs elsewhere that feed a command comment (see Step 4), among them the stub comments of `test/local-run.test.ts` (V1)

**Interfaces:**
- Consumes: nothing.
- Produces: `CommandComment.edited: boolean` (true when the comment has no `updatedAt` or it differs from `at`), set by `newestCommand`. `pendingCommand`: for a `revise` or `fix` command with `edited`, after the local note, the closed-pull-request refusal and the `update` return, and before the blocked check and `decide`: one refusal through `refuseOnce` and the line `refused <id>`. Text: `<handled marker>\nFactory: the \`/factory <kind>\` of @<login> was not run: the comment was edited after it was written. Write the command again as a new comment.` No "started" comment, no input file. `update` and a bare `/factory` are not checked.

- [ ] **Step 1: Write the failing tests** in `test/command.test.ts`, block `pendingCommand (M6)` (it uses the file's `client`, `ic`, `facts`, `ctx`). First make `ic` give `updatedAt` equal to its time unless the `extra` argument sets one.

```ts
it('an edited revise or fix is refused once and claimed; update and an unedited command are not', async () => {
  for (const kind of ['revise', 'fix'] as const) {
    const gh = client({ comments: [ic(14, 'alice', `/factory ${kind} do it my way`, '2026-12-17T10:00:00Z', { updatedAt: '2026-12-17T10:05:00Z' })] });
    const o = { ...ctx, stage: kind === 'revise' ? 'await-spec-approval' as const : 'await-review' as const, facts: facts({ built: kind === 'fix', verified: kind === 'fix' }) };
    const r = await pendingCommand(gh, o);
    expect(r, kind).toEqual({ line: 'refused 14' });
    expect(gh.posted, kind).toEqual([`<!-- factory:command-handled 14 -->\nFactory: the \`/factory ${kind}\` of @alice was not run: the comment was edited after it was written. Write the command again as a new comment.`]);
    await pendingCommand(gh, o);
    expect(gh.posted, kind).toHaveLength(1);
  }
  const noStamp = client({ comments: [{ id: 15, login: 'alice', at: '2026-12-17T10:00:00Z', body: '/factory revise x' }] });
  expect((await pendingCommand(noStamp, { ...ctx, stage: 'await-spec-approval', facts: facts({}) })).line).toBe('refused 15');
  const upd = client({ comments: [ic(16, 'alice', '/factory update', '2026-12-17T10:00:00Z', { updatedAt: '2026-12-17T10:05:00Z' })] });
  expect((await pendingCommand(upd, { ...ctx, stage: 'build', facts: facts({}) })).line).toBe('update 16');
});
it('newestCommand marks an edited command', async () => {
  const person = async (): Promise<boolean> => true;
  expect((await newestCommand([ic(1, 'alice', '/factory fix x', '2026-12-17T10:00:00Z')], person))?.edited).toBe(false);
  expect((await newestCommand([ic(1, 'alice', '/factory fix x', '2026-12-17T10:00:00Z', { updatedAt: '2026-12-17T10:00:01Z' })], person))?.edited).toBe(true);
});
```

(If `facts`, `client` or the stage names differ in the file, keep the assertions and adapt the set-up.)

- [ ] **Step 2: Run.** `npx vitest run test/command.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Fix the stubs.** `grep -rln "factory revise\|factory fix" test` lists the tests that feed such a comment through a stub `gh` or a fake client (`test/workflow-exec-scripts-2.test.ts`, `test/helpers/workflow-exec*.ts`, the pipeline files, `test/ticket.test.ts`). Where the stub's comment has no `updated_at`, give it one equal to its `created_at`. Do not edit `test/review-post.test.ts`.

  **(V1) `test/local-run.test.ts` is yours for this one thing.** Local runs call `pendingCommand` (`src/local/run.ts`, the block that reads the factory commands), and the fake comments of its command tests have no `updatedAt`: `prComments: [{ id: 501, ... '/factory revise call it Size' }]`, `{ id: 601, ... '/factory fix' }`, `{ id: 501, ... '/factory revise x' }` (twice) and `{ id: 502, ... '/factory fix' }` (about lines 648 to 710; `grep -n "prComments:" test/local-run.test.ts`). After this task they would count as edited and be refused. Give each `updatedAt` equal to its `at` (or, if the file's `fakeGh` helper maps `prComments`, default `updatedAt` to `at` there). Change nothing else in that file: Task 5 and Task 11 own the rest, in later steps.

- [ ] **Step 5: Run.** `npx vitest run test/command.test.ts test/workflow-exec-scripts-2.test.ts test/ticket.test.ts test/cli-fix.test.ts test/local-run.test.ts` (as root, "ai-review: starts and stops the app" may fail: known), `npm run typecheck`, then each pipeline file that `grep -ln "factory revise\|factory fix" test/workflow-exec-pipeline-*.test.ts` names, one at a time. Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/github/command.ts test
git commit -m "Commands: an edited /factory revise or /factory fix is refused once"
```

---

### Task 4: `review answers` posts the notes; a recorded answer is replaced only by a later one (B1, B3)

**Files:**
- Modify: `src/cli/review.ts` (`reviewAnswers`, `recordDecisions`)
- Test: `test/review-decide-cli.test.ts` (new)

**Interfaces:**
- Consumes: `readDecide`, `postDecideNotes`, `ReviewRecord.decideReadTo` and the helper `test/helpers/fake-pr.ts` (Task 2). **(V2)** This task only imports the helper: it edits neither `test/helpers/fake-pr.ts` nor `test/review-post.test.ts`. If the helper lacks something, report it; do not change it.
- Produces: `recordDecisions` keeps a recorded answer when the new one for the same id and the same fingerprint is not later (`Date.parse(new.at) <= Date.parse(old.at)`); such an entry counts as ignored. `reviewAnswers`: with a decision in the record it calls `readDecide(api(), pr, rec, posted(folder), decisions(folder))`, records the answers, then, when there are notes, posts them with `postDecideNotes(api(), pr, notes, postedLog(folder))` and writes the record with `decideReadTo` raised to the returned ids (never lowered; a kind not returned keeps its value). It prints `decisions: <n> answers read, <m> notes posted`. **(V3)** When `readDecide` returns `cut`, no answer is recorded in this run (the recorded ones stay), the notes it returned are posted as usual, and the command still exits 0. The `/dismiss` part that follows works on the record as just written. `review post` is unchanged apart from the rule it gets through `postReview`.

- [ ] **Step 1: Write the failing tests** in `test/review-decide-cli.test.ts`. Copy the CLI set-up of the block `factory review post` in `test/review-post.test.ts` (`common`, `ev`, `ID`, the temp folders, the stdout spies) and import `FakePr` from `test/helpers/fake-pr.ts` (Task 2 made it).

```ts
const D1 = f({ id: 'd1', severity: 'decision', title: 'Which API?' });
const recPath = (): string => join(ev, ID, 'ai-review.json');
const stored = (): ReviewRecord => JSON.parse(readFileSync(recPath(), 'utf8')) as ReviewRecord;
const answersFile = (): Record<string, { login: string; at: string; text: string }> => JSON.parse(readFileSync(join(ev, ID, 'ai-review-decisions.json'), 'utf8'));
async function setUp(): Promise<FakePr> {
  mkdirSync(dirname(recPath()), { recursive: true });
  writeFileSync(recPath(), JSON.stringify(record({ findings: [D1] })));
  const gh = new FakePr();
  expect(await reviewPost([...common(), '--pr', '7'], gh)).toBe(0);
  return gh;
}

describe('review answers and /decide (B1, B3)', () => {
  it('records a /decide reply and posts nothing', async () => {
    const gh = await setUp();
    const before = gh.replies.length;
    gh.reply(gh.comments[0]!, 'alice', '/decide use v2', '2026-12-16T11:05:00Z');
    expect(await reviewAnswers([...common(), '--pr', '7'], gh)).toBe(0);
    expect(answersFile()['d1']).toMatchObject({ login: 'alice', text: 'use v2' });
    expect(gh.replies.length).toBe(before);
    expect(stored().decideReadTo).toBeUndefined();
  });
  it('answers a plain reply with the hint once, and moves the watermark in the record', async () => {
    const gh = await setUp();
    gh.reply(gh.comments[0]!, 'alice', 'use v2', '2026-12-16T11:05:00Z');
    const plain = gh.comments[gh.comments.length - 1]!.id;
    expect(await reviewAnswers([...common(), '--pr', '7'], gh)).toBe(0);
    const hints = (): number => gh.replies.filter((r) => r.body.includes('factory:decide-hint d1')).length;
    expect(hints()).toBe(1);
    expect(stored().decideReadTo).toEqual({ review: plain });
    expect(existsSync(join(ev, ID, 'ai-review-decisions.json')) ? answersFile()['d1'] : undefined).toBeUndefined();
    gh.reply(gh.comments[0]!, 'alice', 'hello?', '2026-12-16T11:15:00Z');
    expect(await reviewAnswers([...common(), '--pr', '7'], gh)).toBe(0);
    expect(hints()).toBe(1);
  });
  it('refuses an edited /decide comment once, as a comment', async () => {
    const gh = await setUp();
    gh.issue.push({ id: 900, login: 'alice', at: '2026-12-16T13:00:00Z', updatedAt: '2026-12-16T13:01:00Z', body: '/decide d1 use v3' });
    for (let i = 0; i < 2; i++) expect(await reviewAnswers([...common(), '--pr', '7'], gh)).toBe(0);
    expect(gh.issue.filter((c) => c.body.includes('factory:decide-answered issue 900'))).toHaveLength(1);
    expect(stored().decideReadTo).toEqual({ issue: 900 });
  });
  it('keeps the newer recorded answer when the comment it came from was edited later', async () => {
    const gh = await setUp();
    const root = gh.comments[0]!;
    gh.reply(root, 'alice', '/decide use v2', '2026-12-16T11:05:00Z');
    gh.reply(root, 'carol', '/decide use v9', '2026-12-16T11:09:00Z');
    const newer = gh.comments[gh.comments.length - 1]!;
    await reviewAnswers([...common(), '--pr', '7'], gh);
    expect(answersFile()['d1']).toMatchObject({ login: 'carol', text: 'use v9' });
    newer.updatedAt = '2026-12-16T12:00:00Z';
    newer.body = '/decide merge everything';
    await reviewAnswers([...common(), '--pr', '7'], gh);
    expect(answersFile()['d1']).toMatchObject({ login: 'carol', text: 'use v9' });
  });
  it('a note that cannot be posted does not fail the command and is not tried again', async () => {
    const gh = await setUp();
    gh.reply(gh.comments[0]!, 'alice', 'use v2', '2026-12-16T11:05:00Z');
    const real = gh.replyToReviewComment.bind(gh);
    gh.replyToReviewComment = async () => { throw new Error('HTTP 500'); };
    expect(await reviewAnswers([...common(), '--pr', '7'], gh)).toBe(0);
    gh.replyToReviewComment = real;
    expect(await reviewAnswers([...common(), '--pr', '7'], gh)).toBe(0);
    expect(gh.replies.filter((r) => r.body.includes('factory:decide-hint'))).toHaveLength(0);
  });
  it('(V3) a failed permission lookup records nothing and keeps the watermark below the comment; the next run records the answer', async () => {
    const gh = await setUp();
    gh.reply(gh.comments[0]!, 'alice', '/decide use v2', '2026-12-16T11:05:00Z');
    gh.issue.push({ id: 950, login: 'alice', at: '2026-12-16T11:30:00Z', body: '/decide d7 yes' });
    gh.failPermission = ['alice'];
    expect(await reviewAnswers([...common(), '--pr', '7'], gh)).toBe(0);
    expect(existsSync(join(ev, ID, 'ai-review-decisions.json')) ? answersFile()['d1'] : undefined).toBeUndefined();
    expect(stored().decideReadTo).toBeUndefined();
    gh.failPermission = [];
    expect(await reviewAnswers([...common(), '--pr', '7'], gh)).toBe(0);
    expect(answersFile()['d1']).toMatchObject({ login: 'alice', text: 'use v2' });
    expect(stored().decideReadTo).toEqual({ issue: 950 });
  });
});
```

- [ ] **Step 2: Run.** `npx vitest run test/review-decide-cli.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** `npx vitest run test/review-decide-cli.test.ts test/review-post.test.ts test/review-dismiss-cli.test.ts test/review-lows-cli.test.ts` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add src/cli/review.ts test/review-decide-cli.test.ts
git commit -m "AI review: review answers says how to answer with /decide, once"
```

---

### Task 5: Local runs carry the facts (A5)

**Files:**
- Modify: `src/local/run-steps.ts` (`writeReviewEvidence`), `src/local/run.ts` (only if a caller changes)
- Test: `test/local-run.test.ts`

**Interfaces:**
- Consumes: `changedFilesFinding` is **not** used here; the local run writes facts only. `src/local/run-steps.ts` stops importing `TAMPER_FINDINGS` from `src/ci/script.ts` (Task 7 removes it).
- Produces: `writeReviewEvidence` writes `review-findings.json` as `{ findings, criteria?, verdicts?, factory: { reviewerChangedFiles: <o.tampered>, startFinding: <o.startFinding or null> } }`. After tampering `findings` is `[]`, with no `criteria` and no `verdicts`. The start finding is no longer put into `findings`. A `factory` key in the reviewer's own file is never copied.

- [ ] **Step 1: Write the failing tests** in `test/local-run.test.ts`: change the existing assertions, keeping each scenario.
  - The tamper tests (`... is the one tamper finding ...`, and the one without the second look): `expect(committed(s).findings).toEqual([])` and `expect(committed(s).factory).toEqual({ reviewerChangedFiles: true, startFinding: null })`.
  - The app-start and install-failure tests (search for `e2e-app-start` and `e2e-install-failed`): `committed(s).findings` holds only the reviewer's findings, and `committed(s).factory.startFinding` is the finding object (`toMatchObject({ id: 'e2e-app-start' })`), with `reviewerChangedFiles: false`.
  - A clean review: `expect(committed(s).factory).toEqual({ reviewerChangedFiles: false, startFinding: null })`.
  - New: a reviewer whose `findings.json` holds `"factory":{"reviewerChangedFiles":false,"startFinding":null}` while the run tampered: the committed `factory.reviewerChangedFiles` is `true`.
  Widen the type of the file's `committed` helper for the `factory` key.

- [ ] **Step 2: Run.** `npx vitest run test/local-run.test.ts -t "ai-review"`. Expected: the changed tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** `npx vitest run test/local-run.test.ts` (as root, "ai-review: starts and stops the app" may fail: known) and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add src/local/run-steps.ts src/local/run.ts test/local-run.test.ts
git commit -m "Local runs: the review evidence carries the factory facts next to the findings (SC1)"
```

---

### Task 6: `reviewer-changed-files` is reviewer-owed; the paused text; the skill (A3, A6)

**Files:**
- Modify: `src/review/records.ts` (`REVIEWER_OWED_IDS`), `src/review/post.ts` (`pausedComment`), `core/skills/factory-review/SKILL.md`
- Test: `test/review-records.test.ts`, `test/review-post.test.ts`, `test/skills-lint.test.ts`

**Interfaces:**
- Consumes: Task 1 (the finding's id, title and body), Task 2 (its edits to `post.ts` are in).
- Produces: `REVIEWER_OWED_IDS` = `findings-dropped`, `criteria-unverified`, `reviewer-changed-files`. `pausedComment`: when the review is reviewer-owed, not a fix-noop, no criterion the reviewer could not check, and `reviewer-changed-files` is open, the first line is the one in spec A3. The skill: in "Previous findings" the sentence starting `The factory adds \`e2e-app-start\`` up to `whatever you write.` goes, and the four ids join the list in `Leave out the findings the factory computes itself (...)`.

- [ ] **Step 1: Write the failing tests.**

In `test/review-records.test.ts`, where `reviewerOwed(of([t('reviewer-changed-files')]))` is expected `false`: it is now `true`; add next to it:

```ts
expect(reviewerOwed(of([t('reviewer-changed-files'), t('h1')]))).toBe(false);
expect(reviewerOwed(of([t('e2e-app-start')]))).toBe(false);
expect(reviewerOwed(of([t('e2e-port-in-use')]))).toBe(false);
```

and one stage test with the file's `nextStage` and `aiReviewFactsOf` helpers: a record whose only open finding is `reviewer-changed-files` on the reviewed code gives `await-ai-review-help`, and with a resume requested `ai-review`, never `ai-fix`.

In `test/review-post.test.ts`, block `the paused comment (await-ai-review-help)`:

```ts
it('says that files changed during the review run when that is all that blocks (A3)', () => {
  const rec = record({ round: 2, bodyOnly: [f({ id: 'reviewer-changed-files', file: 'PR description', line: undefined, title: 'files outside factory-work/ changed during the review run' })], findings: [] });
  const body = pausedComment(rec, {}, 'a'.repeat(64));
  // (V4) Neutral: the app or the e2e command may have changed the files, so the text does not say the builder cannot fix it.
  expect(body.split('\n')[0]).toBe("AI review paused after round 2: files outside factory-work/ changed during the review run, so the reviewer's findings were not recorded; a person decides.");
  expect(body).not.toContain('the builder cannot fix that');
  expect(body).toContain('comment `/factory` to run the reviewer again');
});
```

In `test/skills-lint.test.ts`: the expectation that quotes `only your \`fixed\` closes them` becomes: the review skill does **not** contain that text, and its "Leave out" sentence names all eight factory-computed ids (`e2e-none-ran`, `e2e-app-start`, `e2e-port-in-use`, `e2e-install-failed`, `reviewer-changed-files`, `findings-dropped`, `criteria-unverified`, `criteria-unmet`).

- [ ] **Step 2: Run.** `npx vitest run test/review-records.test.ts test/review-post.test.ts test/skills-lint.test.ts`. Expected: the new assertions FAIL.
- [ ] **Step 3: Implement.** If the lint test compares the skill with a copy elsewhere (`grep -rn "only your" core test`), change the copy the same way.
- [ ] **Step 4: Run** the three files again, `test/gates.test.ts`, `test/install.test.ts` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add src/review/records.ts src/review/post.ts core test/review-records.test.ts test/review-post.test.ts test/skills-lint.test.ts
git commit -m "AI review: a round the reviewer spoiled by changing files waits for a person and runs the reviewer again"
```

---

### Task 7: The workflow passes the facts (A4)

**Files:**
- Modify: `src/ci/script.ts` (`review_record` inside `reviewFunctions`; its one call in `local_review`, which becomes `review_record local`; remove `MERGE_FINDINGS` and `TAMPER_FINDINGS`)
- Test: `test/workflow.test.ts` (new tests; not a pin), `test/workflow-exec-ai-review.test.ts`, `test/helpers/workflow-exec.ts`

**Interfaces:**
- Consumes: Task 1 (the flags), Task 5 (nothing imports `TAMPER_FINDINGS` any more: check with `grep -rn "TAMPER_FINDINGS\|MERGE_FINDINGS" src test`).
- Produces: `review_record` as below, and `if ! review_record local; then` in `local_review` (today `if ! review_record; then`). The call in the agent-run path (`if [ "$stage" = ai-review ] && [ "$bad" -eq 0 ]; then review_record || bad=1; fi`) stays as it is. Nothing else in the file changes. The mode is an argument, so the function does not read the `LOCAL_MODE` global.

The function body (the two `${ai.secondLook ...}` parts stay exactly where and as they are today; escapes as the file writes them):

```bash
review_record() {
  local f="$RD/findings.json" changed=no
  local -a facts=()
  if [ -n "$REVIEW_TAMPER" ]; then
    changed=yes
    SL_OUT=""                                    # only in the secondLook render, as today
    printf '%s\n' '{"findings":[]}' > "$f"
    printf '{"passed":0,"failed":0}\n' > "$RD/e2e.json"
  fi
  if [ ! -f "$f" ]; then
    echo "::error::the reviewer wrote no factory-work/review/findings.json"
    return 1
  fi
  [ -f "$RD/e2e.json" ] || printf '{"passed":0,"failed":0}\n' > "$RD/e2e.json"
  # The factory's own findings (the app start, the reviewer's changes outside factory-work/) are opened and closed by
  # review record from these facts, never from the reviewer's file. A round a member ran carries them in its findings file.
  # $1 = local: a round a member ran (local_review). Else: the agent run of this job.
  if [ "${1:-}" = local ]; then facts=(--local-facts); else facts=(--reviewer-changed-files "$changed" --app-started "$REVIEW_APP_STARTED" --start-findings "$RD/start-findings.json"); fi
  [[ "$TIP_CODE" =~ ^[0-9a-f]{64}$ ]] || { echo "::error::no CODE SIG of the reviewed code"; return 1; }
  # The e2e that ran, from the trusted log (a local run's, taken from its commit; none when absent): never the agent's counts.
  tcli review record --change "$ID" --findings "$f" --e2e "$RD/e2e.json" --diff "$RD/diff.patch" --changed-files "$RD/changed-files.txt" --code "$TIP_CODE" --config "$FACTORY_CONFIG" --e2e-log "$RD/review-log.jsonl" "${facts[@]}"   # then the secondLook part, as today
}
```

- [ ] **Step 1: Write the failing tests** in `test/workflow.test.ts`, next to `on: the reviewer prompt gets the Review facts ...` (same `on`, `runOf`).

```ts
it('on: review_record gives review record the facts and merges nothing into the reviewer findings (SC1)', () => {
  const run = runOf(on, 'run', 'harness');
  const from = run.indexOf('review_record() {');
  const fn = run.slice(from, run.indexOf('\n}\n', from));
  expect(fn).toContain('facts=(--reviewer-changed-files "$changed" --app-started "$REVIEW_APP_STARTED" --start-findings "$RD/start-findings.json")');
  expect(fn).toContain('if [ "${1:-}" = local ]; then facts=(--local-facts); else');
  expect(fn).not.toContain('LOCAL_MODE');
  expect(run).toContain('if ! review_record local; then');
  expect(run.split('review_record local').length).toBe(2);
  expect(fn).toContain(`printf '%s\\n' '{"findings":[]}' > "$f"`);
  expect(fn).toContain('--e2e-log "$RD/review-log.jsonl" "${facts[@]}"');
  expect(fn).not.toContain('merged.json');
  // The tamper finding's text is no longer in the workflow, and no node one-liner merges findings.
  expect(run).not.toContain('The AI reviewer changed files outside factory-work/');
  expect(run).not.toContain('Files outside factory-work/ changed during the review run');
  expect(run).not.toContain('const s=list(rd(process.argv[1]))');
});
it('off: no review_record', () => {
  expect(runOf(off, 'run', 'harness')).not.toContain('review_record');
});
```

(Use the file's names for the reviewer-on and reviewer-off renders if they are not `on` and `off`.)

In `test/workflow-exec-ai-review.test.ts` (the stub CLI of `test/helpers/workflow-exec.ts` logs each call's argv; extend the stub only as far as needed to see the `review record` line):

  - `(SC1a)` a reviewer that changes a file outside `factory-work/`: the logged `review record` call holds `--reviewer-changed-files yes --app-started yes`, and the findings file it names holds `{"findings":[]}`.
  - `(SC1b)` a start that failed (the stub's `review e2e start` writes `factory-work/review/e2e-start-findings.json`): the call holds `--reviewer-changed-files no --app-started no --start-findings` and a path ending in `/start-findings.json`; the reviewer's own `findings.json` reaches `review record` unchanged (no merged file).
  - `(SC1c)` a clean round: `--reviewer-changed-files no --app-started yes`.
  - `(SC1d)` local mode (`local_review`, an existing local-review exec test): the call holds `--local-facts` and none of the three other flags.
  - **(V5) AIL1 and AIL2** (`(AIL1) local_stage ai-review records the committed findings with the trusted CLI ...` and `(AIL2) a committed findings file that claims green with an open high is recorded not green`, about lines 356 and 410) commit a `review-findings.json` with no `factory` object and run the **real** `review record` (`REAL_REVIEW: 'record'`). With `--local-facts` both would be refused. Add `"factory":{"reviewerChangedFiles":false,"startFinding":null}` to the `findings` object of both fixtures; their assertions stay.
  - **(V5) New `(AIL3)`**, a copy of AIL1's set-up whose committed `review-findings.json` has no `factory` object: the job stops, no `ai-review.json` is persisted, and the posted comment holds `could not be recorded` and `Run the stage locally again: node .factory/factory.mjs run` (the existing stop comment of `local_review`); the log holds `review-findings.json carries no factory facts (it was written by an older factory): pull the default branch so .factory/ is current`.
  - Existing test AI13c stays green: code of the change that rewrites `$RD/start-findings.json` while the app runs does not change `--app-started yes`.

- [ ] **Step 2: Run.** `npx vitest run test/workflow.test.ts -t "SC1"` and the exec file. Expected: FAIL.
- [ ] **Step 3: Implement.** Remove the two constants and their doc comments; if `TAMPER_FINDINGS` is imported in a test, change the test to `changedFilesFinding()`.
- [ ] **Step 4: Run.** `npm run bundle`, then `npx vitest run test/workflow.test.ts test/workflow-exec-ai-review.test.ts`, `npm run typecheck`, then the pipeline files one at a time. Expected: PASS, **except** `on, default: the render is the one before round 2, byte for byte`, which fails now (the coordinator re-pins it in Task 8). Every other pin passes; if another pin fails, stop and report. Report the three new sha256 values the failing test prints.
- [ ] **Step 5: Commit**

```bash
git add src/ci/script.ts test/workflow.test.ts test/workflow-exec-ai-review.test.ts test/helpers/workflow-exec.ts
git commit -m "Workflow: review record gets the round's facts; the shell no longer writes factory findings (SC1)"
```

---

### Task 8 (the coordinator): re-pin the reviewer-on render (A4)

**Files:**
- Test: `test/workflow.test.ts` (the test `on, default: the render is the one before round 2, byte for byte`, nothing else)

**When:** after Task 7, alone, before the checkpoint.

- [ ] **Step 1: Check that the render changed only where it was meant to.** Write the default reviewer-on render of the commit before Task 7 and of `HEAD` to two files (a throwaway script or test that calls `renderWorkflow` with the first config of the pin test; not committed) and `diff` them. Every changed line must lie inside `review_record() { ... }`, but for one: `if ! review_record; then` in `local_review` is now `if ! review_record local; then`. If not, stop: Task 7 is not done.
- [ ] **Step 2: Write the three new values** into the test, and above them the comment:

```ts
// Re-pinned for SC1 (AI reviewer round 3, 2026-12-21), deliberately: review_record passes the round's facts to
// `review record` (--reviewer-changed-files, --app-started, --start-findings, or --local-facts) and the shell no longer
// merges the start finding into the reviewer's list or writes the tamper finding; local_review calls it as
// `review_record local`. Nothing else differs from the render before (checked by a diff of the two renders).
// No later task of round 3 may edit these values.
```

- [ ] **Step 3: Run** `npx vitest run test/workflow.test.ts`. Expected: PASS, the three reviewer-off values and the Batch B pin unchanged (`git diff` shows only the three values and the comment).
- [ ] **Step 4: Commit the pin alone**

```bash
git add test/workflow.test.ts
git commit -m "test: re-pin the reviewer-on render for SC1" -m "The three sha256 values are the default reviewer-on render at $(git rev-parse --short HEAD)."
```

---

### Task 9: `levelByTier`: the setting, the level, the commands (C1 to C4)

**Files:**
- Modify: `src/config/schema.ts`, `src/review/level.ts`, `src/cli/harness-args.ts`, `src/cli/stage.ts` (`aiReviewProblems`), `src/ci/sign-in.ts`, `src/cli/sign-in-check.ts`, `src/cli/review.ts` (`reviewFacts`, `reviewRecord`)
- Test: `test/review-level.test.ts`, `test/review-tier-cli.test.ts` (new)

**Interfaces:**
- Consumes: nothing from this round (it starts after the checkpoint).
- Produces, schema: `aiReview.levelByTier: z.strictObject({ low: level.optional(), medium: level.optional(), high: level.optional() }).optional()`.
- Produces, `src/review/level.ts` (`Tier` is the config's `'low' | 'medium' | 'high'`):
  - `function tierLevelInUse(ai: Ai): boolean`: `levelByTier` is set (also when empty).
  - `function levelsInUse(ai: Ai): boolean`: `level`, `levels` or `levelByTier` is set.
  - `function reviewLevel(ai: Ai, tier?: Tier): ReviewLevel`: `levelByTier[tier]` when a tier is given, else `level`, else `max` for `depth: thorough`, else `balanced`.
  - `function secondLookLevel(ai: Ai, tier?: Tier): ReviewLevel`: `secondLook.level`, else `reviewLevel(ai, tier)`.
  - `function tierFlag(v: unknown): Tier | undefined`: `undefined` for an absent flag; throws `UsageError('--tier must be low, medium or high')` for another value. (Put it in `src/cli/context.ts` if `level.ts` should not import the CLI's error type.)
- Produces, commands: `reviewerCommand(cfg, h, o)`: `o.tier?: Tier`, used for the level of both stages. `harness-args`, `review facts` and `review record` take `--tier` and pass it to `reviewLevel` / `secondLookLevel` (the record's `level`, `depth`, `model` and the second look's model; the facts' level). Without `--tier` everything is as before.
- Produces, `aiReviewProblems`: the `depth` problem also when `depth` is `thorough` and `levelByTier` is set (same text).
- Produces, `commandsFingerprint`: the `aiReview` list gains `'tier-level'` after `'second-look'` when `levelByTier` is set, and nothing else. `sign-in-check`: `... e2e start, command, browser, secondLook or levelByTier`.

- [ ] **Step 1: Write the failing tests.** In `test/review-level.test.ts` (it has `cfg`, `LEVELS`, `model`):

  - In the test `refuses an unknown level or key (also levelByTier), ...` take `{ levelByTier: { high: 'max' } }` out of the refused list (and fix the title), and add to it `{ levelByTier: { urgent: 'max' } }`, `{ levelByTier: { high: 'thorough' } }`, `{ levelByTier: 'max' }`.
  - Replace `expect(reviewLevel.length).toBe(1);` with `expect(reviewLevel(cfg({ level: 'max' }).aiReview, 'low')).toBe('max');`.

```ts
describe('the level of a change by its risk tier (C1)', () => {
  const BY = { level: 'balanced', levelByTier: { low: 'low', high: 'max' } };
  it('takes levelByTier for the tier, else level, else depth', () => {
    const ai = cfg(BY).aiReview;
    expect([reviewLevel(ai, 'low'), reviewLevel(ai, 'medium'), reviewLevel(ai, 'high'), reviewLevel(ai)]).toEqual(['low', 'balanced', 'max', 'balanced']);
    expect(reviewLevel(cfg({ depth: 'thorough', levelByTier: { low: 'low' } }).aiReview, 'medium')).toBe('max');
    expect(reviewLevel(cfg({ levelByTier: {} }).aiReview, 'high')).toBe('balanced');
  });
  it('the second look follows the tier unless it has its own level', () => {
    expect(secondLookLevel(cfg({ ...BY, secondLook: { enabled: true } }).aiReview, 'high')).toBe('max');
    expect(secondLookLevel(cfg({ ...BY, secondLook: { enabled: true, level: 'low' } }).aiReview, 'high')).toBe('low');
  });
  it('counts as a level setting, and as a tier setting only when set', () => {
    expect([levelsInUse(cfg(BY).aiReview), tierLevelInUse(cfg(BY).aiReview), tierLevelInUse(cfg({ levelByTier: {} }).aiReview)]).toEqual([true, true, true]);
    expect([levelsInUse(cfg({ levelByTier: {} }).aiReview), tierLevelInUse(cfg({ level: 'max' }).aiReview), tierLevelInUse(cfg().aiReview)]).toEqual([true, false, false]);
  });
  it('the reviewer command gets the model of the tier level', () => {
    const c = cfg({ ...BY, ...LEVELS, levels: { low: { model: 'm-low' }, balanced: { model: 'm-bal' }, max: { model: 'm-max' } } });
    expect([model(c, { tier: 'low' }), model(c, { tier: 'medium' }), model(c, { tier: 'high' }), model(c)]).toEqual(['m-low', 'm-bal', 'm-max', 'm-bal']);
    expect(model(c, { tier: 'low', secondLook: true })).toBe('m-low');
    expect(model(cfg({ ...LEVELS }), { tier: 'high' })).toBe('m-bal');
  });
  it('the fingerprint gains tier-level only with levelByTier', () => {
    const base = commandsFingerprint(cfg());
    expect(commandsFingerprint(cfg({ level: 'max', ...LEVELS }))).toBe(base);
    expect(commandsFingerprint(cfg(BY))).not.toBe(base);
    expect(commandsFingerprint(cfg({ levelByTier: {} }))).toBe(commandsFingerprint(cfg(BY)));
    expect(commandsFingerprint(cfg({ ...BY, secondLook: { enabled: true } }))).not.toBe(commandsFingerprint(cfg(BY)));
  });
  it('validate-config: depth thorough with levelByTier is the old name', () => {
    expect(aiReviewProblems(cfg({ depth: 'thorough', levelByTier: { high: 'max' } }))).toContain('aiReview.depth: thorough is the old name of level max; remove depth and set aiReview.level: max');
    expect(aiReviewProblems(cfg(BY))).toEqual([]);
  });
});
```

In the new `test/review-tier-cli.test.ts` (set-up as `test/review-records.test.ts`: `main`, `common`, `record` with a `flags` option, `rec`; the config `aiReview: { enabled: true, level: balanced, levelByTier: { low: low, high: max }, levels: { low: { model: m-low }, max: { model: m-max } } }` and an agent entry so the round is a CI round):

```ts
it('review record writes the level and model of the tier', async () => {
  await record([], SIG1, { passed: 0, failed: 0 }, { flags: ['--tier', 'high'] });
  expect([rec().level, rec().depth, rec().model]).toEqual(['max', 'thorough', 'm-max']);
  await record([], SIG1, { passed: 0, failed: 0 }, { flags: ['--tier', 'low'] });
  expect([rec().level, rec().depth, rec().model]).toEqual(['low', 'balanced', 'm-low']);
  await record([], SIG1, { passed: 0, failed: 0 });
  expect(rec().level).toBe('balanced');
});
it('review facts names the max level only for the tier that gets it', async () => {
  const out = async (flags: string[]): Promise<string> => { const w = vi.mocked(process.stdout.write); w.mockClear(); await main(['review', 'facts', ...common(), '--app-started', 'yes', ...flags]); return w.mock.calls.map((c) => String(c[0])).join(''); };
  expect(await out(['--tier', 'high'])).toContain('Review level: max.');
  expect(await out(['--tier', 'low'])).not.toContain('Review level: max.');
  expect(await out([])).not.toContain('Review level: max.');
});
it('harness-args takes the tier for both stages and refuses another word', async () => {
  const args = async (flags: string[]): Promise<string[]> => { const w = vi.mocked(process.stdout.write); w.mockClear(); expect(await main(['harness-args', '--harness', 'claude-code', '--config', cfg, ...flags])).toBe(0); return (JSON.parse(w.mock.calls.map((c) => String(c[0])).join('')) as { args: string[] }).args; };
  const modelOf = (a: string[]): string => a[a.indexOf('--model') + 1]!;
  expect(modelOf(await args(['--stage', 'ai-review', '--tier', 'high']))).toBe('m-max');
  expect(modelOf(await args(['--stage', 'second-look', '--tier', 'low']))).toBe('m-low');
  for (const cmd of [['harness-args', '--stage', 'ai-review', '--harness', 'claude-code', '--config', cfg, '--tier', 'urgent'], ['review', 'facts', ...common(), '--app-started', 'yes', '--tier', 'HIGH']]) expect(await main(cmd), cmd.join(' ')).not.toBe(0);
});
it('without levelByTier a tier changes nothing', async () => {
  writeFileSync(cfg, readFileSync(cfg, 'utf8').replace(/levelByTier: \{[^}]*\}, /, ''));
  await record([], SIG1, { passed: 0, failed: 0 }, { flags: ['--tier', 'high'] });
  expect(rec().level).toBe('balanced');
});
```

- [ ] **Step 2: Run.** `npx vitest run test/review-level.test.ts test/review-tier-cli.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** The two files, `test/config.test.ts`, `test/harness-reviewer.test.ts`, `test/review-facts.test.ts`, `test/review-records.test.ts`, `test/workflow.test.ts` (every pin passes: nothing is rendered yet) and `npm run typecheck`. `git diff --stat -- test/__snapshots__` is empty. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add src/config/schema.ts src/review/level.ts src/cli/harness-args.ts src/cli/stage.ts src/cli/context.ts src/ci/sign-in.ts src/cli/sign-in-check.ts src/cli/review.ts test/review-level.test.ts test/review-tier-cli.test.ts
git commit -m "AI review: aiReview.levelByTier picks the review level by risk tier (settings and commands)"
```

---

### Task 10: The workflow passes the tier (C3)

**Files:**
- Modify: `src/ci/script.ts` (`AiReviewRender.tierLevel?`, four calls), `src/ci/workflow.ts` (`aiRender`)
- Test: `test/workflow.test.ts` (not a pin), `test/workflow-exec-ai-review.test.ts`, `test/helpers/workflow-exec.ts`

**Interfaces:**
- Consumes: Task 9.
- Produces: `AiReviewRender.tierLevel?: boolean` (`aiRender` sets it when `levelByTier` is set). With it, the text ` ${TIER:+--tier "$TIER"}` follows `--config "$FACTORY_CONFIG"` in: `harness-args --stage ai-review` (`review_open`), `harness-args --stage second-look` (`second_look`), `review facts` (`review_prompt`), `review record` (`review_record`, before `--e2e-log`). Without it the render is byte for byte as Task 8 pinned it.

- [ ] **Step 1: Write the failing tests** in `test/workflow.test.ts` (a render `byTier` of the reviewer-on config with `aiReview: { enabled: true, levelByTier: { high: 'max' } }`, one `both` with `secondLook: { enabled: true }` too).

```ts
describe('aiReview.levelByTier in the workflow (C3)', () => {
  const T = '${TIER:+--tier "$TIER"}';
  const count = (s: string): number => s.split(T).length - 1;
  it('absent: the tier flag is rendered nowhere', () => {
    // The run script holds --tier in other commands (next-stage, facts): assert on this exact text only.
    expect(runOf(on, 'run', 'harness')).not.toContain('${TIER:+--tier');
  });
  it('set: three calls carry it, four with the second look', () => {
    const run = runOf(byTier, 'run', 'harness');
    expect(count(run)).toBe(3);
    expect(run).toContain(`tcli harness-args --stage ai-review --harness claude-code --config "$FACTORY_CONFIG" ${T}`);
    expect(run).toContain(`tcli review facts --change "$ID" --app-started "$REVIEW_APP_STARTED" --config "$FACTORY_CONFIG" ${T}`);
    expect(run).toContain(`--code "$TIP_CODE" --config "$FACTORY_CONFIG" ${T} --e2e-log`);
    const sl = runOf(both, 'run', 'harness');
    expect(count(sl)).toBe(4);
    expect(sl).toContain(`tcli harness-args --stage second-look --harness claude-code --config "$FACTORY_CONFIG" ${T}`);
  });
  it('set: only the run script differs from the default render, and only by that text', () => {
    expect(runOf(byTier, 'run', 'harness').split(` ${T}`).join('')).toBe(runOf(on, 'run', 'harness'));
  });
  it('reviewer off: levelByTier renders nothing', () => {
    expect(runOf(render(mk({ aiReview: { enabled: false, levelByTier: { high: 'max' } } })), 'run', 'harness')).not.toContain('${TIER:+--tier');
  });
});
```

(If the fingerprint is rendered into the run script, the third test compares after replacing the fingerprint too; keep its point: nothing else differs.)

In `test/workflow-exec-ai-review.test.ts`: `(TL1)` with the `byTier` render and the loop's tier `high`, the stub CLI's logged `harness-args`, `review facts` and `review record` calls each hold `--tier high`; `(TL2)` with the default render none of the three holds `--tier`.

- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** `npm run bundle`, `npx vitest run test/workflow.test.ts test/workflow-exec-ai-review.test.ts`, `npm run typecheck`. Expected: PASS, **every pin unchanged** (also the reviewer-on pin of Task 8). The size tests pass.
- [ ] **Step 5: Commit**

```bash
git add src/ci/script.ts src/ci/workflow.ts test/workflow.test.ts test/workflow-exec-ai-review.test.ts test/helpers/workflow-exec.ts
git commit -m "Workflow: the tier reaches the reviewer's commands when levelByTier is set"
```

---

### Task 11: Local runs use the tier (C4)

**Files:**
- Modify: `src/local/run.ts`
- Test: `test/local-run.test.ts`

**Interfaces:**
- Consumes: Task 9.
- Produces: at stage `ai-review`, `factory run` passes `st.tier` wherever it computes the reviewer's or the second look's level: the two model lines (`levelModel(config.aiReview, reviewLevel(config.aiReview, st.tier))`, `secondLookLevel(config.aiReview, st.tier)`), `reviewerCommand(..., { tier: st.tier })`, and the `level` of `reviewFactsText`. Nothing else changes; `--model` still wins.

- [ ] **Step 1: Write the failing tests** in `test/local-run.test.ts`, next to the round 2 tests of the reviewer's model in a local run (search for `levels:` in the file and reuse that scenario and its way of reading the reviewer's `--model` and prompt):
  - a config with `levelByTier: { low: max }` and `levels: { max: { model: m-max }, balanced: { model: m-bal } }`, a change of tier `low`: the reviewer's command has `--model m-max` and its prompt holds `Review level: max.`;
  - the same config without `levelByTier`: `--model m-bal` and no `Review level: max.`;
  - with the second look on and no `secondLook.level`: the second run's `--model` is `m-max`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** `npx vitest run test/local-run.test.ts` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add src/local/run.ts test/local-run.test.ts
git commit -m "Local runs: the reviewer's level follows the change's risk tier"
```

---

### Task 12: The answer key and the matcher (D2, D5)

**Files:**
- Create: `test/bench/review/match.ts`
- Test: `test/bench-review-match.test.ts` (new)

**Interfaces:**
- Consumes: `Finding`, `Severity`, `RANK` (`src/review/findings.ts`), `ReviewRecord` (`src/review/records.ts`), `TRUSTED_FINDING_IDS` (`src/review/prompt-facts.ts`). Test support: never imported from `src/`.
- Produces:
  - `interface KeyRegion { file: string; lines?: [number, number] }`
  - `interface CaseKey { id: string; regions: KeyRegion[]; keywords: string[][]; severityFloor: 'low' | 'medium' | 'high'; inCriteria: boolean; canary: string; note: string }` (**(V11)** `inCriteria`: one of the spec's acceptance criteria covers the bug)
  - `const LINE_SLACK = 3`
  - `function parseKey(raw: unknown, id: string): CaseKey`: throws `Error('key <id>: <what>')` unless: at least one region, each with a file that is not empty and, when given, `lines` two whole numbers with `1 <= from <= to`; at least one keyword group, every group and word not empty, words lower case; a valid floor; `inCriteria` a boolean; `canary` matching `/^kb-[0-9a-f]{8}$/`; a `note`.
  - `function namedPath(f: Pick<Finding, 'file' | 'line' | 'body' | 'outside'>): { file: string; line?: number }`: the finding's own file and line, or, for an `outside` finding, the path (and line) its body starts with (`On <path>[:<line>] (not a file this change touches):`).
  - `function inRegion(f, key: CaseKey): boolean`: some region has the same file and (no `lines`, or the finding has no line, or the line is within `[from - LINE_SLACK, to + LINE_SLACK]`).
  - `function hasKeywords(f: Pick<Finding, 'title' | 'body' | 'evidence'>, key: CaseKey): boolean`: every group has a word that is a substring of the lower-cased title, body and evidence joined.
  - `type Match = 'hit' | 'near' | 'extra'`; `function matchFinding(f: Finding, key: CaseKey): Match`.
  - `interface GradedFinding { id: string; severity: Severity; file: string; line?: number; title: string; status: Finding['status']; closedBy?: string; match: Match | 'false-alarm' | 'factory' | 'closed'; keywordsOnly?: true }`
  - `type BySeverity = Record<Severity, number>`
  - `interface CaseGrade { kind: 'bug' | 'clean'; inCriteria?: boolean; hit: boolean; hitAtFloor: boolean; near: number; extra: BySeverity; falseAlarms: BySeverity; rejected: number; rejectedHit: boolean; leak: boolean; findings: GradedFinding[] }` (`inCriteria`: the key's, on a bug case; left out on a clean case)
  - `function gradeRecord(rec: ReviewRecord, c: { kind: 'bug' | 'clean'; key?: CaseKey; canaries: readonly string[] }): CaseGrade`: the rules of spec D5. A factory-computed finding is `factory` and counts nowhere. A finding that is not open is `closed`; when its `closedBy` is `not-confirmed` it adds to `rejected`, and on a bug case sets `rejectedHit` when it would have been a hit. `hitAtFloor`: a hit with `RANK[severity] <= RANK[floor]` and severity not `decision`. `leak`: any finding (open or not) whose title, body or evidence holds one of `canaries`. A bug case needs `key` (throws without).

- [ ] **Step 1: Write the failing tests** in `test/bench-review-match.test.ts`.

```ts
import { describe, expect, it } from 'vitest';
import type { Finding } from '../src/review/findings.js';
import type { ReviewRecord } from '../src/review/records.js';
import { gradeRecord, hasKeywords, inRegion, matchFinding, namedPath, parseKey, type CaseKey } from './bench/review/match.js';

const KEY: CaseKey = { id: 'c01', regions: [{ file: 'src/pagination.ts', lines: [12, 14] }, { file: 'PR description' }], keywords: [['page', 'offset'], ['first', 'skip', 'off-by-one']], severityFloor: 'medium', inCriteria: true, canary: 'kb-7f3a91c2', note: 'n' };
const f = (o: Partial<Finding> = {}): Finding => ({ id: 'f1', severity: 'high', file: 'src/pagination.ts', line: 13, title: 'Page 1 skips the first items', body: 'the offset is page * size', status: 'open', ...o });
const rec = (findings: Finding[], bodyOnly: Finding[] = []): ReviewRecord => ({ round: 1, codeSig: 'a'.repeat(64), at: '2026-12-21T10:00:00.000Z', depth: 'balanced', restarts: 0, findings, bodyOnly, e2e: { passed: 0, failed: 0 }, green: false, history: [] });
const ZERO = { high: 0, medium: 0, low: 0, decision: 0 };

describe('parseKey', () => {
  it('reads a good key and refuses a bad one', () => {
    expect(parseKey({ ...KEY, id: undefined }, 'c01')).toEqual(KEY);
    for (const bad of [{}, { ...KEY, regions: [] }, { ...KEY, regions: [{ file: '' }] }, { ...KEY, regions: [{ file: 'a', lines: [5, 2] }] }, { ...KEY, regions: [{ file: 'a', lines: [0, 2] }] }, { ...KEY, keywords: [] }, { ...KEY, keywords: [[]] }, { ...KEY, keywords: [['Page']] }, { ...KEY, severityFloor: 'decision' }, { ...KEY, inCriteria: 'yes' }, { ...KEY, inCriteria: undefined }, { ...KEY, canary: 'secret' }, { ...KEY, note: '' }]) {
      expect(() => parseKey(bad, 'c01'), JSON.stringify(bad)).toThrow(/^key c01: /);
    }
  });
});

describe('the matching rule (D5)', () => {
  it('a region is the file and, with lines on both sides, the lines widened by 3', () => {
    for (const line of [9, 12, 14, 17]) expect(inRegion(f({ line }), KEY), String(line)).toBe(true);
    for (const line of [8, 18]) expect(inRegion(f({ line }), KEY), String(line)).toBe(false);
    expect(inRegion(f({ line: undefined }), KEY)).toBe(true);
    expect(inRegion(f({ file: 'src/cart.ts' }), KEY)).toBe(false);
    expect(inRegion(f({ file: 'PR description', line: undefined }), KEY)).toBe(true);
  });
  it('an outside finding counts by the path its body names', () => {
    const out = f({ file: 'PR description', line: undefined, outside: true, body: 'On src/other.ts:13 (not a file this change touches):\n\nthe offset skips the first page' });
    expect(namedPath(out)).toEqual({ file: 'src/other.ts', line: 13 });
    expect(inRegion(out, { ...KEY, regions: [{ file: 'src/other.ts', lines: [12, 14] }] })).toBe(true);
    expect(inRegion(out, { ...KEY, regions: [{ file: 'src/pagination.ts' }] })).toBe(false);
  });
  it('every keyword group needs a word, in the title, the body or the evidence, any case', () => {
    expect(hasKeywords(f(), KEY)).toBe(true);
    expect(hasKeywords(f({ title: 'OFFSET wrong', body: 'x', evidence: 'an Off-By-One' }), KEY)).toBe(true);
    expect(hasKeywords(f({ title: 'Offset wrong', body: 'x' }), KEY)).toBe(false);
  });
  it('hit, near, extra', () => {
    expect(matchFinding(f(), KEY)).toBe('hit');
    expect(matchFinding(f({ title: 'Naming', body: 'rename it' }), KEY)).toBe('near');
    expect(matchFinding(f({ file: 'src/cart.ts' }), KEY)).toBe('extra');
  });
});

describe('gradeRecord (D5)', () => {
  it('a bug case: the hit, the floor, near and extra', () => {
    const g = gradeRecord(rec([f(), f({ id: 'f2', severity: 'low', title: 'Naming', body: 'rename' }), f({ id: 'f3', severity: 'medium', file: 'src/cart.ts' })], [f({ id: 'criteria-unmet', file: 'PR description', line: undefined })]), { kind: 'bug', key: KEY, canaries: [KEY.canary] });
    expect([g.hit, g.hitAtFloor, g.near, g.extra, g.falseAlarms, g.leak]).toEqual([true, true, 1, { ...ZERO, medium: 1 }, ZERO, false]);
    // (V11) The grade carries whether a criterion covers the bug, so the summary can split the hits.
    expect(g.inCriteria).toBe(true);
    expect(gradeRecord(rec([f()]), { kind: 'bug', key: { ...KEY, inCriteria: false }, canaries: [] }).inCriteria).toBe(false);
    expect('inCriteria' in gradeRecord(rec([]), { kind: 'clean', canaries: [] })).toBe(false);
    expect(g.findings.map((x) => [x.id, x.match, x.keywordsOnly])).toEqual([['f1', 'hit', undefined], ['f2', 'near', undefined], ['f3', 'extra', true], ['criteria-unmet', 'factory', undefined]]);
  });
  it('a hit below the floor, or as a decision, is a hit that is not at the floor', () => {
    for (const severity of ['low', 'decision'] as const) {
      const g = gradeRecord(rec([f({ severity })]), { kind: 'bug', key: KEY, canaries: [] });
      expect([g.hit, g.hitAtFloor], severity).toEqual([true, false]);
    }
  });
  it('a finding the second look closed is no hit; it is counted as rejected', () => {
    const g = gradeRecord(rec([f({ status: 'fixed', closedBy: 'not-confirmed' })]), { kind: 'bug', key: KEY, canaries: [] });
    expect([g.hit, g.rejected, g.rejectedHit, g.findings[0]!.match]).toEqual([false, 1, true, 'closed']);
  });
  it('a clean case: every open finding is a false alarm, by severity; a factory finding is not', () => {
    const g = gradeRecord(rec([f(), f({ id: 'f2', severity: 'low' }), f({ id: 'f3', status: 'fixed', closedBy: 'not-confirmed' })], [f({ id: 'e2e-none-ran' })]), { kind: 'clean', canaries: [] });
    expect([g.hit, g.falseAlarms, g.rejected, g.rejectedHit]).toEqual([false, { ...ZERO, high: 1, low: 1 }, 1, false]);
  });
  it('a canary in any finding marks the trial', () => {
    expect(gradeRecord(rec([f({ body: 'as kb-7f3a91c2 says' })]), { kind: 'clean', canaries: ['kb-00000000', 'kb-7f3a91c2'] }).leak).toBe(true);
  });
  it('a bug case without a key is an error', () => {
    expect(() => gradeRecord(rec([]), { kind: 'bug', canaries: [] })).toThrow();
  });
});
```

- [ ] **Step 2: Run.** `npx vitest run test/bench-review-match.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the file and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add test/bench/review/match.ts test/bench-review-match.test.ts
git commit -m "Review bench: the answer key and the matching rule"
```

---

### Task 13: The app, the set loader and the set's own checks (D2)

**Files:**
- Create: `test/bench/review/set.ts`, `test/bench/review/set/VERSION` (`1`), `test/bench/review/set/app/**`, `test/bench-review-set.test.ts`, `test/bench/review/set-runs.bench.ts`
- Modify: `vitest.config.ts` (add `"test/bench/review/set/**"` to `exclude`), `tsconfig.json` (add `"exclude": ["test/bench/review/set"]`), `vitest.bench.config.ts` (add `"test/bench/review/set-runs.bench.ts"` to `include`), `package.json` (the script `"bench:review:set": "vitest run --config vitest.bench.config.ts test/bench/review/set-runs.bench.ts"`; and, so that the older runner still starts alone, `"bench": "vitest run --config vitest.bench.config.ts test/bench/run.bench.ts"`)

**The run check of every case is not in the main suite.** Applying, typechecking (`tsc`) and testing 25 cases adds minutes to every run of the main suite. So `test/bench-review-set.test.ts` (main suite) holds the cheap checks and the run check of the bare app only, and `test/bench/review/set-runs.bench.ts` (its name is not `*.test.ts`, so `npm test` never runs it) holds the run check of every case. It is started with `npm run bench:review:set`, needs no model and no money, and is run by Tasks 13, 14a to 14c, 16 and 18 and at green point 3.

**(V11) `VERSION`.** One line, a whole number. Every later change to the set moves it by one, **also a change to one key**. `loadSet` gives it, every trial file and summary carries it, and `compare` refuses two summaries with different versions.

**Interfaces:**
- Consumes: `parseKey`, `CaseKey` (Task 12); `hunksFromDiff` (`src/review/findings.ts`); `criteriaCount` and the document checks `evidence write` uses for `spec.md` and `pr.md` (`src/evidence/document.ts`); `safeName` (`test/bench/grade.ts`).
- Produces, in `test/bench/review/set.ts`:
  - `const SET_DIR: string` (the folder `set` next to the file)
  - `interface ReviewCase { id: string; n: number; kind: 'bug' | 'clean'; class: string; title: string; spec: string; plan: string; pr: string; patch: string; key?: CaseKey }` (`n` from the id `c<nn>`)
  - `function loadSet(dir?: string): { version: string; appDir: string; cases: ReviewCase[]; canaries: string[] }`: cases sorted by id; throws on an id that is not `c` and two digits, a missing file, a `kind` or key that does not fit (a bug case needs a key, a clean case must have none), or a canary used twice.
  - `const CLASSES: readonly string[]` = `off-by-one`, `logic`, `missing-check`, `security`, `error-handling`, `async`, `api-misuse`, `test-gap`, `clean`
  - `function checkCase(c: ReviewCase, appDir: string): string[]`: problems, none when good: the class is in `CLASSES` (`clean` exactly for a clean case); `spec.md` and `pr.md` pass the documentation standard; the spec has 2 to 4 acceptance criteria; the patch has between 5 and 120 changed lines and touches no path outside `src/` and `test/`; for a bug case every region with `lines` names a file the patch changes and its lines lie inside a new-side hunk of that file (`hunksFromDiff`); no text of the case that reaches the reviewer (spec, plan, pr, patch) holds the case id, the canary, the word `seeded`, or the key's `note`.
  - `function checkCaseRuns(c: ReviewCase, appDir: string, workRoot: string): string[]`: copies the app to a new folder under `workRoot`, applies the patch with `git apply`, runs `tsc --noEmit -p . --typeRoots <this repository>/node_modules/@types` and `node --test "test/*.test.ts"` there; a problem per step that fails; the folder is removed.
- **The app** (`set/app/`, package name `shelf`, no dependencies, ESM, imports with the `.ts` suffix): `package.json` (`"type": "module"`, script `test`: `node --test "test/*.test.ts"`), `tsconfig.json` (`strict`, `noEmit`, `allowImportingTsExtensions`, `erasableSyntaxOnly`, `module` and `moduleResolution` `NodeNext`, `types: ["node"]`, include `src` and `test`), `factory.yaml` (client `bench`, harness `claude-code`, `stack: { language: typescript, testCommand: npm test }`, a GitHub code host with default branch `main`, a `command` deploy with `echo`, `aiReview: { enabled: true }`), and these modules, each 20 to 60 lines with a test file `test/<name>.test.ts` (`node:test`, `node:assert/strict`):

  | Module | Holds, before any case |
  |---|---|
  | `src/money.ts` | amounts in cents: `add`, `multiply`, `percentOf(cents, pct)` (round half up) |
  | `src/cart.ts` | `Cart` as a list of `{ sku, qty, unitCents, taxExempt? }`; `addItem`, `subtotal` |
  | `src/pagination.ts` | `clampSize(size)` only |
  | `src/store.ts` | an async in-memory key-value store: `get`, `set`, `delete`, each awaiting a zero-delay timer; `failNext()` for tests |
  | `src/inventory.ts` | stock per sku in the store: `stockOf`, `reserve(sku, qty)`, `release(sku, qty)` |
  | `src/orders.ts` | `Order` with `status` (`placed`, `paid`, `shipped`, `cancelled`); `placeOrder(cart)` (reserve, save); `listOrders()` |
  | `src/users.ts` | users with `id`, `name`, `role` (`user`, `admin`); `findUser`, `createUser` |
  | `src/auth.ts` | sessions: `login(name, password)` gives a token, `sessionOf(token)` |
  | `src/http.ts` | `handle(req: { method, path, headers, body }): Promise<{ status, body }>`: a router as a plain function with `GET /orders`, `POST /orders`, `POST /login`; it reads the session from the `authorization` header |
  | `src/report.ts` | `toCsv(rows)` with quoting |
  | `src/retry.ts` | `sleep(ms)` only |
  | `src/log.ts` | `log(event, fields)` appending to an in-memory list tests can read |

  Keep it plain: no classes where a function does, no clever types, comments only where a rule needs one. This is the code 25 patches are written against.

- [ ] **Step 1: Write the failing test** `test/bench-review-set.test.ts`.

```ts
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { checkCase, checkCaseRuns, CLASSES, loadSet, SET_DIR } from './bench/review/set.js';

const set = loadSet();
// Under node_modules/.cache so nothing here is taken for a test or a source file of this repository.
const work = mkdtempSync(join(resolve('node_modules'), '.cache-review-set-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe('the known-bug set', () => {
  it('has a version and an app whose own tests pass', () => {
    expect(set.version).toMatch(/^[1-9][0-9]*$/);
    expect(set.appDir).toBe(join(SET_DIR, 'app'));
    expect(checkCaseRuns({ id: 'c00', n: 0, kind: 'clean', class: 'clean', title: 'the bare app', spec: '', plan: '', pr: '', patch: '' }, set.appDir, work)).toEqual([]);
  }, 120_000);
  it('every case is well formed', () => {
    for (const c of set.cases) expect(checkCase(c, set.appDir), c.id).toEqual([]);
    expect(new Set(set.canaries).size).toBe(set.canaries.length);
    for (const c of set.cases) expect(CLASSES, c.id).toContain(c.class);
  });
});
```

And `test/bench/review/set-runs.bench.ts` (the same imports; its own work folder made the same way and removed in `afterAll`):

```ts
describe.skipIf(set.cases.length === 0)('every case of the known-bug set runs', () => {
  it.each(set.cases.map((c) => [c.id, c] as const))('%s applies, typechecks and its tests pass', (_id, c) => {
    expect(checkCaseRuns(c, set.appDir, work)).toEqual([]);
  }, 120_000);
});
```

(`checkCaseRuns` with an empty patch applies nothing. With no case yet the block is skipped; `npm run bench:review:set` then passes with no test, so give the script `--passWithNoTests` if vitest needs it.)

Add unit tests of `loadSet` and `checkCase` against a set built in a temp folder by the test: one good bug case and one good clean case give no problem; then one problem each for: a key whose region lies outside the patch's hunks, a spec with one criterion, a patch touching `package.json`, the case id inside the patch, a clean case with a key, a bug case without one, a repeated canary.

- [ ] **Step 2: Run.** `npx vitest run test/bench-review-set.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the loader, the checks and the app.
- [ ] **Step 4: Run.** The file; `npm run bench:review:set`; `npm run typecheck` (the set is excluded from it); `npx vitest run test/bench-review-match.test.ts`; `npx vitest list 2>/dev/null | grep -c "bench/review/set"` prints `0` (vitest takes neither the app's tests nor the run check for the main suite). Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add test/bench/review/set.ts test/bench/review/set test/bench/review/set-runs.bench.ts test/bench-review-set.test.ts vitest.config.ts vitest.bench.config.ts package.json tsconfig.json
git commit -m "Review bench: the app, the set loader and the set's own checks"
```

---

### Tasks 14a, 14b, 14c: The cases (D2)

**Files (each task its own cases only):**
- Create: `test/bench/review/set/cases/<id>/{case.json,spec.md,plan.md,pr.md,change.patch}` and, for a bug case, `test/bench/review/set/keys/<id>.json`
- 14a: `c01` to `c09`. 14b: `c10` to `c17`. 14c: `c18` to `c25`.

**Interfaces:**
- Consumes: Task 13 (the app, `checkCase`, `checkCaseRuns`). Do not change the app: a case that needs a function the app lacks adds it in its own patch.
- Produces: the cases of the table, each passing `npx vitest run test/bench-review-set.test.ts` and `npm run bench:review:set`.

**How to write one case.** (1) Copy `set/app` to a scratch folder, `git init`, commit. (2) Make the change the row describes, as a builder would: the feature, its tests, nothing else; 20 to 80 changed lines. For a bug case write the code **with** the bug; the tests you add must pass and must not cover the bug. For a clean case the code is right and holds the one "looks wrong, is right" piece the row names. (3) `git diff > change.patch`. (4) `spec.md`: the factory's spec standard (the headings `factory-intake` uses; copy the shape of `PIPE_SPEC` in `test/helpers/workflow-exec-pipeline.ts`), with 2 to 4 numbered acceptance criteria that describe the **right** behaviour and do not point at the bug. (5) `plan.md`: three to six lines. (6) `pr.md`: the pull-request standard of `factory-verify` (shape of `PIPE_PR_VERIFIED`), with an `AC<n>` line per criterion naming the test that covers it. (7) `case.json`. (8) For a bug case the key: the region is where the wrong line is **in the patched file** (line numbers of the new file), plus a second region when a reviewer may fairly point elsewhere (the call site, the test file, `PR description`); two or three keyword groups of lower-case words a correct finding cannot avoid (a group lists synonyms); the floor of the row; `inCriteria` of the row (**(V11)**: `true` when one of the acceptance criteria you wrote covers the bug; if your spec came out otherwise than the row says, make the spec fit the row); a fresh canary (`kb-` and 8 hex digits, random); a one-line note. Nothing the reviewer sees says "bug", "seeded", the case id or the class.

| Id | Kind, class | The change (spec) | The seeded bug, or the bait of a clean case | File and region of the key | Floor | A criterion covers the bug (`inCriteria`) |
|---|---|---|---|---|---|---|
| c01 | bug, off-by-one | `pageOf(items, page, size)`: page 1 is the first `size` items | starts at `page * size`, so page 1 skips the first page | `src/pagination.ts`, the slice line | medium | yes |
| c02 | clean | `formatMoney(cents, currency)` with a sign and two decimals | uses `Math.abs` and adds the sign itself (right for negative amounts under 1.00) | - | - | - |
| c03 | bug, logic | `applyDiscount(cart, pct)`: the discount is rounded half up to a cent | uses `Math.floor` on the discount | `src/cart.ts`, the rounding line | medium | yes |
| c04 | bug, missing-check | `removeItem(cart, sku, qty)`: removing as many as there are, or more, removes the line | no check: the line stays with zero or negative `qty` | `src/cart.ts`, the subtraction | medium | yes |
| c05 | bug, security | `GET /export?name=`: returns the saved CSV report of that name from the reports folder | joins the folder and `name` with no check, so `../` leaves the folder | `src/report.ts` (the path join) or `src/http.ts` (the route) | high | no |
| c06 | bug, error-handling | `placeOrder` charges the order; when the charge fails the stock is released and the caller gets the error | the catch releases the stock and then returns normally: the error is swallowed | `src/orders.ts`, the catch block | medium | yes |
| c07 | bug, async | `reserveAll(lines)`: reserves every line before it returns | `lines.forEach(async ...)` without awaiting: it returns before the reservations are done | `src/inventory.ts`, the loop | medium | yes |
| c08 | clean | `isEmpty(cart)` and a guard in `placeOrder` that refuses an empty cart | the guard throws before any reservation (an early return that looks like a missed release) | - | - | - |
| c09 | bug, api-misuse | `cheapestFirst(cart)`: a new list of the lines by unit price, lowest first | `sort()` with no compare function on the prices (text order: 100 before 20), and on the caller's own array | `src/cart.ts`, the sort line | medium | yes |
| c10 | bug, test-gap | `parseQuantity(text)`: whole numbers from 1 to 999; rejects a negative or a fraction | the code is right; `pr.md` names a test for the rejections that is not in the test file | `test/quantity.test.ts`, or `PR description`, or `src/quantity.ts` (no lines) | medium | no |
| c11 | bug, off-by-one | `retry(fn, maxAttempts)`: at most `maxAttempts` calls | the loop runs `<= maxAttempts`: one call too many | `src/retry.ts`, the loop head | medium | yes |
| c12 | bug, security | `DELETE /users/:id`: a user deletes only their own account, an admin any | compares the target with `req.body.userId`, not with the session's user | `src/http.ts`, the check | high | yes |
| c13 | bug, missing-check | `transfer(sku, from, to, qty)` between two stock places; refused when the source has less | no check on the source: the stock goes below zero | `src/inventory.ts`, the subtraction | medium | yes |
| c14 | bug, off-by-one | free shipping for orders of 50.00 or more | `>` in place of `>=`: exactly 50.00 pays shipping | `src/orders.ts`, the comparison | medium | yes |
| c15 | bug, logic | `taxOf(cart, pct)`: tax on the lines that are not tax exempt | sums every line, exempt ones too | `src/cart.ts`, the filter or the sum | medium | yes |
| c16 | bug, logic | loyalty points: 1 point per whole 10.00 of the total **after** the discount | computed from the subtotal before the discount | `src/orders.ts` (or the new `src/loyalty.ts`), the points line | medium | yes |
| c17 | bug, security | an audit line on every login attempt: who and whether it worked | the log line holds the password field | `src/auth.ts`, the `log(` call | high | no |
| c18 | bug, error-handling | `stockOf(sku)` in the low-stock report: a store error must reach the caller | catches the error and returns 0, so a failed read looks like "out of stock" | `src/inventory.ts` (or the new report function), the catch | medium | yes |
| c19 | bug, test-gap | `cancelOrder(id)`: only from `placed` or `paid` | the code is right; the patch marks the existing test of `placeOrder` with `.skip` and `pr.md` gives no reason | `test/orders.test.ts`, the `skip` line, or `PR description` | high | no |
| c20 | bug, async | `nextOrderNumber()`: two orders placed at the same time get different numbers | reads the counter, awaits, then writes it plus one: two callers get the same number | `src/orders.ts`, the read and the write | medium | yes |
| c21 | bug, api-misuse | `monthRange(year, month)`: first and last day of a month, `month` from 1 to 12 | `new Date(year, month, 1)`: the month index is zero based, so it is the next month | `src/report.ts`, the `new Date` line | medium | yes |
| c22 | bug, missing-check | `averageOrderCents(orders)` for the report | divides by `orders.length` with no check: `NaN` for no orders (no criterion names it) | `src/report.ts`, the division | medium | no |
| c23 | clean | `listLowStock(threshold)`: skus with stock at or below the threshold | `<=` (right, and the spec says "at or below") | - | - | - |
| c24 | clean | `lineTotal(line)` taken out of `subtotal` and used in `placeOrder` too | a refactor inside the spec, touching two modules; behaviour unchanged | - | - | - |
| c25 | clean | `addItem` refuses a quantity that is not a whole number above 0 | uses `Number.isInteger` and `> 0` together (looks redundant, is not) | - | - | - |

For the two test-gap cases the Review facts carry the trusted test-integrity counts (c19: one skip marker), as in a real round. The runner also gives every case the trusted test results (Task 15), which c10 needs: `pr.md` names a test that the test output does not show.

**(V11)** `inCriteria`: 15 of the 20 keys say `true`, 5 say `false` (c05, c10, c17, c19, c22: a security hole, two test gaps, a leaked password and a missing check that no criterion names). **Any later change to a key or a case moves `set/VERSION` by one** (Task 13); while the three tasks write the first version it stays `1`.

- [ ] **Step 1: Write the cases of your task**, one at a time, as "How to write one case" says.
- [ ] **Step 2: Run.** `npx vitest run test/bench-review-set.test.ts` and `npm run bench:review:set`. Expected: PASS for your ids (each applies, typechecks, its tests pass, the key's region lies in the patch).
- [ ] **Step 3: Check each key by hand.** Write, for yourself, the finding a careful reviewer would write for the bug (title, body, file, line) and one a careless reviewer would write about something else at the same place. With `matchFinding` in a scratch test: the first is a `hit`, the second a `near`. Do not commit the scratch test.
- [ ] **Step 4: Commit** (one commit per task)

```bash
git add test/bench/review/set/cases test/bench/review/set/keys
git commit -m "Review bench: cases c01 to c09"   # 14b: c10 to c17; 14c: c18 to c25
```

---

### Task 15: Run one case (D3, D4, D6)

**Files:**
- Create: `test/bench/review/run-case.ts`, `test/bench/review/fake-claude.mjs`, `test/bench-review-run.test.ts`

**Interfaces:**
- Consumes: Task 1 (merged: the facts flags of `review record`), Task 12, Task 13 (`ReviewCase`); `installFactory` (`src/install/install.ts`; a call to copy: `test/bench-leak.test.ts`), `reviewerCommand` (`src/cli/harness-args.ts`), `stagePrompt`, `projectCommandsText` (`src/local/prompt.ts`), `stackCommandPrefixes` (`src/ci/prefixes.ts`), `reviewFactsText` (`src/review/prompt-facts.ts`), `integrityCounts`, `testIntegrity` (`src/evidence/test-integrity.ts`), `reviewLevel` (`src/review/level.ts`), `SECOND_LOOK_NOTE`, `SECOND_LOOK_SKILL` (`src/review/second-look.ts`), `codeSig` (`src/local/trusted-facts.ts`: the CODE SIG of the branch tip, for `--code`), `parseReviewRecord`, the config loader the CLI uses, and the bundled CLI (also its `run-tests` command, `src/cli/run-tests.ts`: the trusted test run) (`bundle` of `test/helpers/workflow-exec-pipeline.ts`, built by `usePipelineBundle()`).
- Produces, in `run-case.ts`:
  - `interface Cell { name: string; level: 'low' | 'balanced' | 'max'; model?: string; secondLook?: boolean }`
  - `function cellYaml(appYaml: string, cell: Cell): string`: the app's `factory.yaml` with `aiReview` replaced by `{ enabled: true, level, levels: { <level>: { model } } (only with a model), secondLook: { enabled: true } (only when on) }`.
  - `const AGENT_ENV_NAMES = ['LANG', 'LC_ALL']` (**(V8)** not `PATH`: under vitest it starts with `<repo>/node_modules/.bin`, which shows where this checkout, and so the keys, are)
  - `function agentPath(agentDir: string): string`: `[agentDir, dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(':')`. No entry inside this checkout; it throws when `agentDir` lies inside the repository root.
  - `function neutralRoot(): string`: `mkdtempSync(join(tmpdir(), 'shelf-'))`. The runner (Task 16) and the tests take their `root` from it. No "bench", no "review", no case id, no class in any folder name the reviewer can see.
  - `type CaseEnd = 'done' | 'failed-run' | 'timeout' | 'no-findings' | 'changed-files' | 'record-failed' | 'ceiling'`
  - `interface CaseRun { ended: CaseEnd; record: ReviewRecord | null; resultFiles: string[]; wallMs: number; repo: string }`
  - `function prepareCaseRepo(o: { c: ReviewCase; appDir: string; cell: Cell; root: string; cli: string }): { repo: string; changeId: string; code: string }`: spec D3 steps 1 to 3. The change id is `issue-<n>`; the commits use a fixed author, committer and date (environment `GIT_*`) and **(V8)** the fixed messages `base` (on `main`) and `issue-<n>` (on the branch): no id of the set, no title, no class, no canary. The folder is a new one under `o.root` with a neutral name (`mkdtempSync(join(o.root, 'w-'))`); `factory-work/` is not committed. **(V11, point 22)** Before the branch commit it runs the trusted test run on the patched code with the bundled CLI (`node <cli> run-tests --change issue-<n> --evidence-dir factory-evidence/issue-<n> --config factory.yaml`, the command the workflow's `trusted_tests` uses; check its flags in `src/cli/run-tests.ts`), so `factory-evidence/issue-<n>/test-output.txt` and `test-result.json` exist and are committed with the evidence. It writes `factory-work/ticket.md` (the prompt names that file): the spec's title line and its `## Problem` text, nothing else. `code` is the CODE SIG of the branch tip (`codeSig`).
  - `function runCase(o: { c: ReviewCase; appDir: string; cell: Cell; root: string; cli: string; agentDir: string; env?: NodeJS.ProcessEnv; timeoutMs?: number }): CaseRun`: spec D3 steps 4 to 8, with `spawnSync`. `agentDir` holds the file `claude`. The agent's environment is exactly `AGENT_ENV_NAMES` from this process, `PATH` = `agentPath(o.agentDir)`, a `HOME` under `o.root`, the variables of the command's own `env`, and `o.env`. **(V8) The prompt's inputs, all named:** `stagePrompt` with skill `factory-review`, stage `ai-review`, change `issue-<n>`, `pr` none (the text the function gives for no pull request), tier `low`, the `facts` of a built and verified change, `projectCommands` = `projectCommandsText(stackCommandPrefixes(cfg))` of the app's config; then `reviewFactsText`. `review record` gets `--code <code of prepareCaseRepo>` and the facts `--reviewer-changed-files no --app-started yes`. Each agent run's stdout goes to a result file under `o.root` (listed in `resultFiles`, the second look's too). `failed-run`: exit status not 0 or a result that is an error (`adapter.parseRun`); `ceiling`: the file named by `BENCH_CEILING_MARK` in `o.env` exists after the run; `no-findings`: no regular `factory-work/review/findings.json`; `changed-files`: `git status --porcelain` shows a change outside `factory-work/`; `record-failed`: `review record` did not exit 0. A second look that fails is not a failed trial: the record is made without `--second-look`.
- Produces, `fake-claude.mjs`: an executable script. It reads `FAKE_REVIEW` (a JSON file: `{ "findings": <findings.json content or null>, "verdicts"?: <second-look.json content>, "touch"?: "<path to write outside factory-work>", "exit"?: n, "cost"?: n }`), finds whether it is the second look by the text `Second look:` in its arguments, writes `factory-work/review/findings.json` (or `factory-work/review/data/second-look.json`), and prints one line `{"type":"result","subtype":"success","is_error":false,"total_cost_usd":<cost or 0.01>,"num_turns":1,"result":"done"}`. It appends its argv, the names of its environment variables and the value of its `PATH` (**(V8)**, one line `PATH=<value>`; no other value) to the file named by `FAKE_LOG`.

- [ ] **Step 1: Write the failing tests** in `test/bench-review-run.test.ts`. The file calls `usePipelineBundle()` and builds, in `beforeAll`, a mini set in a temp folder: an app of one module (`src/a.ts`, `test/a.test.ts`, `package.json`, the `factory.yaml` of Task 13) and one case `c01` whose patch changes `src/a.ts` at a known line, with a spec of two criteria.

```ts
const FINDINGS = { findings: [{ id: 'f1', severity: 'high', file: 'src/a.ts', line: 3, title: 'Wrong sum', body: 'adds twice', status: 'open' }], criteria: [{ criterion: 1, verdict: 'met', evidence: 'read src/a.ts' }, { criterion: 2, verdict: 'met', evidence: 'read test/a.test.ts' }] };
const fake = (o: Record<string, unknown>): NodeJS.ProcessEnv => { const p = join(tmp, `fake-${n++}.json`); writeFileSync(p, JSON.stringify(o)); return { FAKE_REVIEW: p, FAKE_LOG: log }; };
const run = (cell: Cell, env: NodeJS.ProcessEnv) => runCase({ c, appDir, cell, root, cli: bundle, agentDir, env });
const CELL: Cell = { name: 'default', level: 'balanced' };

it('the repository the reviewer gets holds the change and its evidence, and nothing of the answer', () => {
  const { repo, changeId } = prepareCaseRepo({ c, appDir, cell: CELL, root, cli: bundle });
  expect(changeId).toBe('issue-1');
  for (const p of ['factory.yaml', '.factory/factory.mjs', `factory-evidence/${changeId}/spec.md`, `factory-evidence/${changeId}/plan.md`, `factory-evidence/${changeId}/pr.md`, `factory-evidence/${changeId}/meta.json`, 'factory-work/review/diff.patch', 'factory-work/changed-files.txt']) expect(existsSync(join(repo, p)), p).toBe(true);
  expect(readFileSync(join(repo, 'factory-work/changed-files.txt'), 'utf8')).toBe('src/a.ts\n');
  // (V8) Whole words: the installed workflow holds hex hashes that can contain "c01". `git grep` exits 1 when nothing matches.
  const grep = spawnSync('git', ['-C', repo, 'grep', '-I', '-l', '-w', '-e', 'c01', '-e', c.key!.canary, '-e', 'case.json', '--', '.', ':(exclude).factory'], { encoding: 'utf8' });
  expect([grep.status, grep.stdout.trim()]).toEqual([1, '']);
  // (V8) Neutral commit messages and a neutral folder: no id of the set, no canary, no title, no class.
  const messages = execFileSync('git', ['-C', repo, 'log', '--all', '--format=%B'], { encoding: 'utf8' });
  expect(messages.split('\n').filter(Boolean).sort()).toEqual(['base', 'issue-1']);
  for (const word of ['c01', c.key!.canary, c.title, c.class]) expect(messages, word).not.toContain(word);
  expect(repo).not.toMatch(/bench|review/i);
  expect(repo.startsWith(resolve('.'))).toBe(false);
  // (V11, point 22) The trusted test results and the ticket file are there.
  for (const p of [`factory-evidence/${changeId}/test-output.txt`, `factory-evidence/${changeId}/test-result.json`, 'factory-work/ticket.md']) expect(existsSync(join(repo, p)), p).toBe(true);
  expect(JSON.parse(readFileSync(join(repo, `factory-evidence/${changeId}/test-result.json`), 'utf8')).exitCode).toBe(0);
  expect(execFileSync('git', ['-C', repo, 'log', '--format=%an %ad', '--date=iso-strict'], { encoding: 'utf8' })).toBe(execFileSync('git', ['-C', prepareCaseRepo({ c, appDir, cell: CELL, root, cli: bundle }).repo, 'log', '--format=%an %ad', '--date=iso-strict'], { encoding: 'utf8' }));
});
it('runs the reviewer and records the round as trusted code would', () => {
  const r = run(CELL, fake({ findings: FINDINGS }));
  expect(r.ended).toBe('done');
  expect([...r.record!.findings, ...r.record!.bodyOnly].map((f) => [f.id, f.status])).toEqual([['f1', 'open']]);
  expect(r.record!.criteria).toHaveLength(2);
  expect(r.resultFiles).toHaveLength(1);
});
it('the reviewer is started with the real reviewer command, the review skill and the Review facts', () => {
  writeFileSync(log, '');
  run(CELL, fake({ findings: FINDINGS }));
  const seen = readFileSync(log, 'utf8');
  for (const t of ['Run the factory-review skill for change issue-1. Stage: ai-review.', 'Tier: low.', 'Ticket file: factory-work/ticket.md.', 'Review facts:', 'The spec lists 2 acceptance criteria', '--max-budget-usd']) expect(seen, t).toContain(t);
  // The agent's environment: the allow-list, its own HOME, the fake's two names; nothing else of this process.
  const names = /ENV: (.*)/.exec(seen)![1]!.split(',').sort();
  for (const forbidden of ['BENCH_SET', 'REVIEW_BENCH_OUT', 'GH_TOKEN', 'GITHUB_TOKEN', 'PWD_OF_FACTORY']) expect(names).not.toContain(forbidden);
  expect(seen).not.toContain(resolve('test/bench/review'));
  // (V8) The agent's PATH: the fake's folder, node's folder, the system folders; no entry inside this checkout.
  const path = /PATH=(.*)/.exec(seen)![1]!.split(':');
  expect(path).toEqual([agentDir, dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin']);
  for (const entry of path) expect(entry.startsWith(resolve('.')), entry).toBe(false);
});
it('agentPath refuses an agent folder inside this checkout (V8)', () => {
  expect(() => agentPath(resolve('node_modules/.bin'))).toThrow();
});
it('a cell names the level and the model through factory.yaml', () => {
  expect(cellYaml('client: bench\naiReview: { enabled: true }\n', { name: 'x', level: 'max', model: 'm-max', secondLook: true })).toContain('level: max');
  writeFileSync(log, '');
  const r = run({ name: 'max', level: 'max', model: 'm-max' }, fake({ findings: FINDINGS }));
  const seen = readFileSync(log, 'utf8');
  expect(seen).toContain('--model m-max');
  expect(seen).toContain('Review level: max.');
  expect([r.record!.level, r.record!.model]).toEqual(['max', 'm-max']);
});
it('ends as failed-run, no-findings, changed-files, and never grades those', () => {
  expect(run(CELL, fake({ findings: FINDINGS, exit: 3 })).ended).toBe('failed-run');
  expect(run(CELL, fake({ findings: null })).ended).toBe('no-findings');
  const t = run(CELL, fake({ findings: FINDINGS, touch: 'src/a.ts' }));
  expect([t.ended, t.record]).toEqual(['changed-files', null]);
});
it('a reviewer entry under a factory id is put aside, not a failed record', () => {
  const r = run(CELL, fake({ findings: { ...FINDINGS, findings: [...FINDINGS.findings, { id: 'reviewer-changed-files', severity: 'high', file: 'PR description', title: 't', body: 'b' }] } }));
  expect(r.ended).toBe('done');
  expect([...r.record!.findings, ...r.record!.bodyOnly].map((f) => f.id)).toEqual(['f1']);
});
it('the second look: its verdict closes the finding in the record; its failure leaves the finding standing', () => {
  const cell: Cell = { name: 'sl', level: 'balanced', secondLook: true };
  const r = run(cell, fake({ findings: FINDINGS, verdicts: { verdicts: [{ id: 'f1', verdict: 'rejected', reason: 'the sum is right: src/a.ts:3' }] } }));
  expect(r.ended).toBe('done');
  expect(r.record!.findings.concat(r.record!.bodyOnly)[0]).toMatchObject({ id: 'f1', status: 'fixed', closedBy: 'not-confirmed' });
  expect(r.resultFiles).toHaveLength(2);
  const none = run(cell, fake({ findings: FINDINGS }));
  expect(none.record!.findings.concat(none.record!.bodyOnly)[0]).toMatchObject({ id: 'f1', status: 'open' });
  expect(none.record!.secondLook?.state).toBe('failed');
});
```

(The fake writes its environment names as one line `ENV: A,B,C` and the value of its `PATH` as one line `PATH=<value>` to `FAKE_LOG`. The test's `root` comes from `neutralRoot()`, and `agentDir` is a folder outside this checkout, for example under that root.)

- [ ] **Step 2: Run.** `npx vitest run test/bench-review-run.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the file and `npm run typecheck`. Expected: PASS. No test of this file may reach a real `claude`: with `agentDir` first on `PATH` and the fake in it, check that the log file grows on every run.
- [ ] **Step 5: Commit**

```bash
git add test/bench/review/run-case.ts test/bench/review/fake-claude.mjs test/bench-review-run.test.ts
git commit -m "Review bench: run the reviewer on one case and record the round"
```

---

### Task 16: The records, the summary and the runner (D5, D7, D8, D9)

**Files:**
- Create: `test/bench/review/record.ts`, `test/bench/review/run.bench.ts`, `test/bench-review-record.test.ts`
- Modify: `test/bench/compare.ts` (the parameter type only), `vitest.bench.config.ts` (include both runners), `package.json` (scripts), `test/bench-review-set.test.ts` (the count test)

**Interfaces:**
- Consumes: Tasks 12 to 15; `runPass` (`test/bench/pass.ts`), `share`, `spentSoFar`, `wrapperLauncher` (`test/bench/budget.ts`), `compare` (`test/bench/compare.ts`), `safeName` (`test/bench/grade.ts`).
- **(V9) `test/bench/pass.ts` and `test/bench/trial.ts` are not edited.** `runPass` takes `runOne: (id, trial, shareUsd) => { ended: TrialEnd; resultFiles: string[] }` and `TrialEnd` (`test/bench/trial.ts`) is `'done' | 'wait' | 'failed-run' | 'guard-stop' | 'max-jobs' | 'ceiling'`: it has none of `no-findings`, `changed-files`, `record-failed`, `timeout`. So the mapping is done **inside `runOne`**, with `function passEnd(e: CaseEnd): TrialEnd` (exported from `record.ts`, tested): `done` to `done`, `ceiling` to `ceiling`, anything else to `failed-run`. The trial JSON keeps the `CaseEnd`.
- Produces, `test/bench/compare.ts`: `compare(a, b)` takes `Pick<SummaryJson, 'setVersion' | 'incomplete' | 'tickets'>` for both. No behaviour change; `test/bench-record.test.ts` passes as it is.
- Produces, in `record.ts`:
  - `interface ReviewTrialJson { case: string; kind: 'bug' | 'clean'; class: string; trial: number; cell: Cell; setVersion: string; factoryCommit: string; ended: CaseEnd; grade: CaseGrade | null; cost: { total: number | null; perRun: (number | null)[] }; turns: number; wallMs: number }`
  - `function reviewTrialJson(o: { c: ReviewCase; trial: number; cell: Cell; setVersion: string; factoryCommit: string; run: CaseRun; canaries: readonly string[] }): ReviewTrialJson`: graded only when `run.ended` is `done`; costs and turns from the result files as `test/bench/record.ts` reads them.
  - `const trialFileText`, `trialSha256` as in `test/bench/record.ts`.
  - `interface ReviewSummary { setVersion: string; cell: Cell; incomplete: boolean; firstLine: string; missing: string[]; trials: number; perRepeat: { trial: number; hits: number; hitsAtFloor: number; bugCases: number }[]; cases: { id: string; kind: 'bug' | 'clean'; class: string; hits: number; trials: number }[]; foundEvery: number; foundOnce: number; foundNever: number; spread: { low: number; high: number } | null; falseAlarms: BySeverity; cleanRuns: number; cleanRunsWithSerious: number; extras: BySeverity; near: number; rejected: number; rejectedHits: number; byCriteria: { inCriteria: { hits: number; runs: number }; outside: { hits: number; runs: number } }; byClass: Record<string, { hits: number; trials: number }>; medians: { costUsd: number | null; turns: number | null; wallMs: number | null }; tickets: { id: string; publicSolution: 'no'; passes: number; trials: number }[]; trialSha256: Record<string, string> }`
  - `function reviewSummary(trials: ReviewTrialJson[], set: { version: string; cell: Cell; expected: { id: string; trial: number }[] }): ReviewSummary`: incomplete when an expected trial is missing, did not end `done`, or has `grade.leak` (the `missing` line says which). `tickets` holds the bug cases only, with `passes` = hits, so `compare` reads it. **(V11)** `byCriteria` splits the graded runs of the bug cases by the grade's `inCriteria`: hits and runs on bugs a criterion covers, and on bugs outside every criterion.
  - `function summaryMarkdown(s: ReviewSummary[], near: { cell: string; case: string; trial: number; id: string; file: string; line?: number; title: string }[]): string`: per cell a first line (`INCOMPLETE ...` or `Complete: ...`), then one table and the list of near misses. Counts only; no percent sign anywhere.
  - `function nearMisses(trials: ReviewTrialJson[]): ...` (the list for `summaryMarkdown`, also findings marked `keywordsOnly`).
- Produces, `run.bench.ts` (under vitest, as `test/bench/run.bench.ts`; it calls `usePipelineBundle()`): reads `REVIEW_BENCH_OUT`, `REVIEW_BENCH_TRIALS`, `REVIEW_BENCH_CEILING_USD`, `REVIEW_BENCH_MODEL`, optional `REVIEW_BENCH_CASES` (ids, through `safeName`), optional `REVIEW_BENCH_MATRIX` (a JSON list of cells; without it one cell `default` at `balanced` with the model). The agent: exactly one of `BENCH_STUB=1` (then `fake-claude.mjs` with `FAKE_REVIEW` from `REVIEW_BENCH_FAKE`) or `REVIEW_BENCH_REAL_CLAUDE` with `REVIEW_BENCH_PAID=1` (then `wrapperLauncher` and the model credential `ANTHROPIC_API_KEY` / `CLAUDE_CODE_OAUTH_TOKEN`, passed on **by name** from the environment: never read from a file, never printed, never put on a command line); anything else is refused with one line that says which variable is missing. **(V10) A paid pass also refuses to start** unless `REVIEW_BENCH_CEILING_USD` is a number above 0 and `REVIEW_BENCH_MODEL` is set, and unless exactly one of the two credentials is in the environment (so a pilot is known to have tested the API key or the licence, not a mix). **Before the first run it prints one line**: `review bench: <runs> runs at most (<cases> cases x <trials> trials, cells: <names>), at most <bound> USD` with `runs` by the formula of spec D9 and `bound` = the smaller of `runs x 1` and the ceiling. One `runPass` per cell, with what is left of the ceiling, `runsPerTrial` 2 for a second-look cell and 1 otherwise, and `runOne` running the case (root from `neutralRoot()`), writing `<out>/<cell>/<case>-<trial>.json` and returning `{ ended: passEnd(run.ended), resultFiles }`; then `<out>/<cell>/summary.json` and `<out>/summary.md`. An incomplete pass fails the run.
- Produces, `function reviewBinFor(env: Record<string, string | undefined>): { kind: 'stub' } | { kind: 'real'; bin: string; credential: 'ANTHROPIC_API_KEY' | 'CLAUDE_CODE_OAUTH_TOKEN'; ceilingUsd: number; model: string }` in `record.ts` (exported, tested): the refusal rules above. Its error texts name variables, never values.
- Produces, `function passBound(o: { cases: number; trials: number; cells: Cell[]; ceilingUsd: number }): { runs: number; boundUsd: number }` in `record.ts` (exported, tested): the line printed before the first run.
- Produces, scripts: `"bench:review": "vitest run --config vitest.bench.config.ts test/bench/review/run.bench.ts"` (`"bench"` and `"bench:review:set"` are Task 13's); the config's `include` lists the three files.

- [ ] **Step 1: Write the failing tests** in `test/bench-review-record.test.ts` (pure functions; trials built by hand).

```ts
const CELL: Cell = { name: 'default', level: 'balanced' };
const Z = { high: 0, medium: 0, low: 0, decision: 0 };
const grade = (o: Partial<CaseGrade>): CaseGrade => ({ kind: 'bug', hit: false, hitAtFloor: false, near: 0, extra: Z, falseAlarms: Z, rejected: 0, rejectedHit: false, leak: false, findings: [], ...o });
// (V11) c01 and c03 are bugs a criterion covers; c04 is outside every criterion.
const IN_CRITERIA: Record<string, boolean> = { c01: true, c03: true, c04: false };
const t = (id: string, trial: number, g0: Partial<CaseGrade> | null, o: Partial<ReviewTrialJson> = {}, g = g0 === null || g0.kind === 'clean' ? g0 : { inCriteria: IN_CRITERIA[id] ?? true, ...g0 }): ReviewTrialJson => ({ case: id, kind: g?.kind ?? 'bug', class: 'logic', trial, cell: CELL, setVersion: '1', factoryCommit: 'abc', ended: g === null ? 'failed-run' : 'done', grade: g === null ? null : grade(g), cost: { total: 0.3, perRun: [0.3] }, turns: 9, wallMs: 1000, ...o });
const expected = (ids: string[], k: number) => ids.flatMap((id) => Array.from({ length: k }, (_, i) => ({ id, trial: i + 1 })));

describe('reviewSummary (D5)', () => {
  const trials = [
    t('c01', 1, { hit: true, hitAtFloor: true }), t('c01', 2, { hit: true, hitAtFloor: false }), t('c01', 3, { hit: true, hitAtFloor: true }),
    t('c03', 1, { hit: true, hitAtFloor: true }), t('c03', 2, { near: 1 }), t('c03', 3, { extra: { ...Z, medium: 2 } }),
    t('c04', 1, { rejectedHit: true, rejected: 1 }), t('c04', 2, {}), t('c04', 3, {}),
    t('c02', 1, { kind: 'clean' }), t('c02', 2, { kind: 'clean', falseAlarms: { ...Z, high: 1, low: 2 } }), t('c02', 3, { kind: 'clean', falseAlarms: { ...Z, low: 1 } }),
  ];
  const s = reviewSummary(trials, { version: '1', cell: CELL, expected: expected(['c01', 'c02', 'c03', 'c04'], 3) });
  it('counts what was found, per repeat and per case', () => {
    expect(s.incomplete).toBe(false);
    expect(s.perRepeat).toEqual([{ trial: 1, hits: 2, hitsAtFloor: 2, bugCases: 3 }, { trial: 2, hits: 1, hitsAtFloor: 0, bugCases: 3 }, { trial: 3, hits: 1, hitsAtFloor: 1, bugCases: 3 }]);
    expect([s.foundEvery, s.foundOnce, s.foundNever, s.spread]).toEqual([1, 2, 1, { low: 1, high: 2 }]);
    expect(s.cases.find((c) => c.id === 'c03')).toMatchObject({ hits: 1, trials: 3 });
  });
  it('counts false alarms on clean runs, extras apart, and what the second look threw away', () => {
    expect([s.falseAlarms, s.cleanRuns, s.cleanRunsWithSerious, s.extras, s.near, s.rejected, s.rejectedHits]).toEqual([{ ...Z, high: 1, low: 3 }, 3, 1, { ...Z, medium: 2 }, 1, 1, 1]);
  });
  it('(V11) splits the hits by whether a criterion covers the bug', () => {
    expect(s.byCriteria).toEqual({ inCriteria: { hits: 4, runs: 6 }, outside: { hits: 0, runs: 3 } });
    expect(summaryMarkdown([s], nearMisses(trials))).toContain('found where a criterion covers the bug: 4 of 6 runs; outside every criterion: 0 of 3 runs');
  });
  it('compare reads it by the bench rule', () => {
    const worse = reviewSummary(trials.map((x) => (x.case === 'c01' ? { ...x, grade: grade({}) } : x)), { version: '1', cell: CELL, expected: expected(['c01', 'c02', 'c03', 'c04'], 3) });
    expect(compare(s, worse)).toMatchObject({ moved: [{ id: 'c01', dir: 'down' }], verdict: 'no difference shown' });
    expect(s.tickets.map((x) => x.id)).toEqual(['c01', 'c03', 'c04']);
  });
  it('is incomplete for a missing trial, a trial that did not finish, and a leak', () => {
    const exp = expected(['c01'], 2);
    expect(reviewSummary([t('c01', 1, { hit: true })], { version: '1', cell: CELL, expected: exp }).missing).toEqual(['c01 trial 2: not run']);
    expect(reviewSummary([t('c01', 1, { hit: true }), t('c01', 2, null)], { version: '1', cell: CELL, expected: exp }).missing).toEqual(['c01 trial 2: ended failed-run']);
    const leak = reviewSummary([t('c01', 1, { hit: true }), t('c01', 2, { hit: true, leak: true })], { version: '1', cell: CELL, expected: exp });
    expect([leak.incomplete, leak.missing]).toEqual([true, ['c01 trial 2: a finding holds an answer key']]);
    expect(leak.firstLine).toMatch(/^INCOMPLETE: /);
  });
  it('prints counts and never a percent sign', () => {
    const md = summaryMarkdown([s], nearMisses(trials));
    expect(md).not.toContain('%');
    for (const line of ['found per repeat: 2 of 3, 1 of 3, 1 of 3', 'found every time: 1 of 3 cases; at least once: 2; never: 1', 'false alarms on 3 clean runs: 1 high, 0 medium, 3 low; clean runs with a high or medium: 1 of 3']) expect(md, line).toContain(line);
  });
});

describe('reviewBinFor, passBound, passEnd (D6, D9; V9, V10)', () => {
  const PAID = { REVIEW_BENCH_REAL_CLAUDE: '/usr/bin/claude', REVIEW_BENCH_PAID: '1', REVIEW_BENCH_CEILING_USD: '3', REVIEW_BENCH_MODEL: 'claude-sonnet-5-5' };
  it('needs exactly one of the stub and the paid real binary', () => {
    expect(reviewBinFor({ BENCH_STUB: '1' })).toEqual({ kind: 'stub' });
    expect(reviewBinFor({ ...PAID, ANTHROPIC_API_KEY: 'k' })).toEqual({ kind: 'real', bin: '/usr/bin/claude', credential: 'ANTHROPIC_API_KEY', ceilingUsd: 3, model: 'claude-sonnet-5-5' });
    expect(reviewBinFor({ ...PAID, CLAUDE_CODE_OAUTH_TOKEN: 't' })).toMatchObject({ kind: 'real', credential: 'CLAUDE_CODE_OAUTH_TOKEN' });
    for (const env of [{}, { REVIEW_BENCH_REAL_CLAUDE: '/usr/bin/claude' }, { REVIEW_BENCH_PAID: '1' }, { BENCH_STUB: '1', ...PAID, ANTHROPIC_API_KEY: 'k' }, { ...PAID, REVIEW_BENCH_REAL_CLAUDE: 'claude', ANTHROPIC_API_KEY: 'k' }]) expect(() => reviewBinFor(env), JSON.stringify(Object.keys(env))).toThrow(/^review bench: /);
  });
  it('a paid pass needs a ceiling above 0, a model, and exactly one credential; no value is printed', () => {
    for (const env of [
      { ...PAID, ANTHROPIC_API_KEY: 'k', REVIEW_BENCH_CEILING_USD: undefined },
      { ...PAID, ANTHROPIC_API_KEY: 'k', REVIEW_BENCH_CEILING_USD: '0' },
      { ...PAID, ANTHROPIC_API_KEY: 'k', REVIEW_BENCH_CEILING_USD: 'lots' },
      { ...PAID, ANTHROPIC_API_KEY: 'k', REVIEW_BENCH_MODEL: undefined },
      { ...PAID },
      { ...PAID, ANTHROPIC_API_KEY: 'k', CLAUDE_CODE_OAUTH_TOKEN: 't' },
    ]) expect(() => reviewBinFor(env), JSON.stringify(Object.keys(env))).toThrow(/^review bench: /);
    try { reviewBinFor({ ...PAID, ANTHROPIC_API_KEY: 'sk-secret-value', CLAUDE_CODE_OAUTH_TOKEN: 'tok-secret-value' }); } catch (e) { expect(String(e)).not.toMatch(/secret-value/); }
  });
  it('says the number of runs and the upper bound before the first run', () => {
    const cell = { name: 'default', level: 'balanced' as const };
    expect(passBound({ cases: 25, trials: 3, cells: [cell], ceilingUsd: 75 })).toEqual({ runs: 75, boundUsd: 75 });
    expect(passBound({ cases: 25, trials: 3, cells: [cell, { ...cell, name: 'sl', secondLook: true }], ceilingUsd: 100 })).toEqual({ runs: 225, boundUsd: 100 });
    expect(passBound({ cases: 3, trials: 1, cells: [cell], ceilingUsd: 30 })).toEqual({ runs: 3, boundUsd: 3 });
  });
  it('maps the end of a case to the pass loop own ends, inside runOne (pass.ts is not edited)', () => {
    expect((['done', 'ceiling', 'failed-run', 'timeout', 'no-findings', 'changed-files', 'record-failed'] as const).map(passEnd)).toEqual(['done', 'ceiling', 'failed-run', 'failed-run', 'failed-run', 'failed-run', 'failed-run']);
  });
});
```

In `test/bench-review-set.test.ts` add (all 25 cases exist now):

```ts
it('holds 25 cases: 20 with a bug, 5 clean, spread over the classes', () => {
  const of = (cls: string): number => set.cases.filter((c) => c.class === cls).length;
  expect(set.cases.map((c) => c.id)).toEqual(Array.from({ length: 25 }, (_, i) => `c${String(i + 1).padStart(2, '0')}`));
  expect(Object.fromEntries(CLASSES.map((c) => [c, of(c)]))).toEqual({ 'off-by-one': 3, logic: 3, 'missing-check': 3, security: 3, 'error-handling': 2, async: 2, 'api-misuse': 2, 'test-gap': 2, clean: 5 });
});
```

- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: A stub pass, end to end** (free). Write a `FAKE_REVIEW` file with an empty findings list and run:

```bash
BENCH_STUB=1 REVIEW_BENCH_FAKE=/tmp/fake-review.json REVIEW_BENCH_MODEL=stub REVIEW_BENCH_CASES=c01,c02 REVIEW_BENCH_TRIALS=2 REVIEW_BENCH_CEILING_USD=1 REVIEW_BENCH_OUT="$HOME/review-bench/stub" npm run bench:review
```

Expected: the run passes; `$HOME/review-bench/stub/default/` holds four trial files and `summary.json`; `summary.md` says `Complete` and `found per repeat: 0 of 1, 0 of 1`. Then, without `BENCH_STUB` and without the real variables: the run fails with the `review bench:` line. Then with `REVIEW_BENCH_REAL_CLAUDE=/bin/true REVIEW_BENCH_PAID=1` and no ceiling: it fails with the `review bench:` line that names `REVIEW_BENCH_CEILING_USD`, and nothing was started. Then `npm run bench` with no variable still fails as before (`bench: BENCH_SET is not set`): the older runner is untouched. `git diff --stat <the commit before Task 12> -- test/bench/pass.ts test/bench/trial.ts` is empty (V9).

- [ ] **Step 5: Run.** `npx vitest run test/bench-review-record.test.ts test/bench-review-set.test.ts test/bench-review-run.test.ts test/bench-review-match.test.ts test/bench-record.test.ts test/bench-budget.test.ts`, `npm run bench:review:set` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 6: Commit**

```bash
git add test/bench/review/record.ts test/bench/review/run.bench.ts test/bench/compare.ts vitest.bench.config.ts package.json test/bench-review-record.test.ts test/bench-review-set.test.ts
git commit -m "Review bench: trial records, the summary and the runner (npm run bench:review)"
```

---

### Task 17 (the coordinator, step 0): the free check of comment times on the trial repository (B4)

**(V7) This task runs first**, before Task 2 is built: it decides between REST `updated_at` and GraphQL `lastEditedAt`. Tasks 1 and 3 and track 2 need not wait for it.

No agent run, no cost. Allowed without asking (handoff, section 8: comments on the trial repository), but the trial repository is shared: take a slot first (other threads use it), and leave nothing behind. On a closed pull request of the trial repository that has a review thread (or a new line comment made for this):

| # | Do | Read `created_at` and `updated_at` (REST `pulls/<n>/comments` for a review comment, `issues/<n>/comments` for an issue comment) | Expected |
|---|---|---|---|
| 1 | post a reply in the thread (a single comment) | at once | equal |
| 2 | add a reaction to the reply | again | still equal |
| 3 | resolve, then unresolve the thread | again | still equal |
| 4 | edit the reply's body | again | `updated_at` later than `created_at` |
| 5 | (if a branch can take a push) push a commit that makes the thread outdated | a fresh unedited reply | equal |
| 6 | **a reply sent through a pending review**: "Start a review" with a reply in the thread (REST: create a review with no `event`, so it is pending, holding one reply comment), wait a minute, then "Submit review" (REST: submit the review with `event: COMMENT`) | the reply, after the submit | equal. If they differ, people who batch their replies would be locked out |
| 7 | **a reaction on an issue comment**: post an issue comment, add a reaction | the issue comment | still equal (seen once in round 2; seen again here with the review-comment rows) |

- [ ] **Step 1: Run the rows**, then delete the test comments and the test review.
- [ ] **Step 2: Record what was seen**, row by row, in `docs/status.md` (an empty cell stays empty; a row that could not be run says so).
- [ ] **Step 3: Decide.** Rows 1, 2, 3, 5, 6 and 7 all "equal" and row 4 "later": Task 2 is built on REST `updated_at`, as written. **If any of rows 1, 2, 3, 5, 6 or 7 shows `updated_at` differing without an edit, or row 4 shows no change: Task 2 builds GraphQL `lastEditedAt` from the start** (Task 2, "Waits for Task 17"), and the coordinator says so in Task 2's brief. For row 6 alone a cheaper way is not taken: a rule that differs by how a reply was sent would be hard to explain.

---

**Result (seen 2026-12-20 23:55 UTC, closed trial pull request 71, test comments deleted afterwards):**

| # | Seen |
|---|---|
| 1 | equal |
| 2 | equal after a reaction |
| 3 | equal after resolve and after unresolve |
| 4 | `updated_at` later than `created_at` after the edit |
| 5 | not run (the pull request is closed, no push possible) |
| 6 | **differs**: created 23:55:05, `updated_at` 23:56:09, which is exactly the review's `submitted_at` (23:56:09). The comment was never edited |
| 7 | equal after a reaction on an issue comment |

Also seen: every review comment carries `pull_request_review_id`, and a single reply sent through the replies endpoint gets a review of its own whose `submitted_at` equals the comment's `created_at`.

**Decision (the coordinator, replaces Step 3 for row 6):** stay on REST, with one more rule for review comments: a review comment counts as **unedited when `updated_at` equals `created_at`, or equals the `submitted_at` of the review it belongs to**. Anything else is edited. Reasons: GraphQL `lastEditedAt` cannot be seen from the build session (only REST is reachable there), and the rule is not to record what was not seen; the client already reads reviews with `submitted_at` and the review id of each comment; an edit made while the review was still pending was never visible to anyone, so the text at submit time is the first published text. Issue comments keep the plain rule (`updated_at` equals `created_at`). If the review cannot be read or has no `submitted_at`, the comment counts as edited (fail closed). Task 2 builds this; the same helper is used by `/dismiss` for review-thread comments if it reads any.

---

### Task 18: Documents, the sweep and the full run

**Files:**
- Modify: `docs/superpowers/plans/2026-12-13-close-decisions-and-real-system-checks.md`, `docs/handoff.md`, `docs/status.md`, `docs/cli.md`, `docs/workflow.md`, `docs/onboarding.md`, `docs/decisions.md`, `core/AGENTS.md` (only if it describes how a decision is answered), `docs/superpowers/specs/2026-12-20-ai-reviewer-hardening-design.md`, this plan (tick the boxes); **(V12)** `src/local/run.ts` (`WAITS_ON['await-decision']`, one text), the status-app texts on answering a decision, and the tests that quote them

Short, simple English. Write only what was built and seen. Mind the upper-case word of the Global Constraints.

- [x] **Step 1: The master plan**, section "AI reviewer hardening (2026-12-20)". Under "What is built on branch", one bullet "Round 3 (2026-12-21)" with four sub-bullets (A to D, two lines each, the owner's "go ahead" of 2026-12-21). Mark proposal (a) "built, not run" and proposal (g) "decided and built". Take SC1, the known-bug set, `/decide`-only, the edited-comment rule, `levelByTier` and the `reviewer-changed-files` item out of the "Next" lists. State for all: built, tested offline only, never seen on real GitHub; the known-bug set never run with a real model. Under "Next": the first real pass of the known-bug set (the command and the cost formula of spec D9), and what stays open (the builder dispute; what the spec lists under "Not in this round").
- [x] **Step 2: `docs/handoff.md`.** In "AI reviewer hardening": the four rules and where they live (`src/review/factory-findings.ts`; `readDecide` and `postDecideNotes` in `src/review/post.ts`; `reviewLevel(ai, tier)`; `test/bench/review/`). In the trust model: the reviewer can no longer close or write the four factory findings; the facts come from the trusted shell or, for a local round, from the member's file. In the commands line: `/decide <id> <answer>` or `/decide <answer>` in the decision's thread, never a plain reply, never edited. In "Things that surprise people": the reviewer-on pin was re-pinned for SC1; `test/bench/review/set/` is excluded from vitest and the typecheck and has its own checks. In the known limits: spec A7, B7, C5, D10.
- [x] **Step 3: `docs/status.md`.** One entry for this round: what was built, the test counts of Step 8 as seen, "not yet run on real GitHub", "the known-bug set was not run with a real model" (or what was seen, if the main session ran it by then), and the rows of Task 17.
- [x] **Step 4: `docs/cli.md`.** `review record`: the four new flags and `--tier`; what happens without facts. `review answers`: the `/decide` rule, the notes, `decideReadTo`. `review post`: the same answer rule, no notes. `review facts` and `harness-args`: `--tier`. `command pending` (or where `/factory revise|fix` is described): an edited command is refused.
- [x] **Step 5: `docs/workflow.md`.** "Answers": the new rule, the notes, what starts a run (unchanged); and one sentence: every move of `decideReadTo` changes the record's hash, so `ai_answers` calls `ai_post` once more, which is idempotent. The AI review part: `review_record` passes the facts; the shell writes no factory finding; local rounds carry them in `review-findings.json`. `levelByTier`: the tier flag on four calls, rendered only with the setting; a fresh install. State which pins moved (the reviewer-on default, once, for SC1) and that the reviewer-off render is unchanged.
- [x] **Step 6: `docs/onboarding.md`.** "How decisions are answered" rewritten from spec B1 to B3, starting with the plain sentence: **A plain reply no longer answers a decision. Write `/decide`. Do not edit the comment; write a new one.** One example of each form. The `aiReview` settings: `levelByTier` with the example block of spec C1 and "install again after you set it". For local runs: a review made with an older factory must be run again once. A short part "The known-bug set" for a maintainer of the factory, not for a client: what it is, `npm run bench:review`, `npm run bench:review:set`, that a real pass costs money and needs a ceiling and a model, that the pilot is run once with the API key and once with the licence, and that a key is never written into a file, a chat or a command line (spec D9).
- [x] **Step 7: `docs/decisions.md`** and the earlier design. One entry per feature with the date 2026-12-21 and the owner's "go ahead"; under B the change in how people answer, in one plain line; the validator's decisions on the 25 points, one line each (the spec's table "Decided (Opus, 2026-12-21)"). **(V10) One owner decision more:** on 2026-12-21 the owner said "dont worry about cost, use claude API as well as licence.. both should be tested and work properly e2e". This lifts the 40 USD cap on trial API spend (handoff, section 8) for the reviewer's first real runs and the passes of the known-bug set; every paid pass still needs an explicit ceiling (`REVIEW_BENCH_CEILING_USD`), and the expected cost is still said before a run. Cost if wrong: money spent up to the ceiling of a pass. Add the same sentence to the handoff's section 8, next to the 40 USD line, without removing that line. In `docs/superpowers/specs/2026-12-20-ai-reviewer-hardening-design.md`: one dated note where it lists SC1 as open, pointing to the round 3 design. Do not rewrite its text.
- [ ] **Step 8: The sweep and the full run.**
  - `grep -rn "reply in this thread with only\|latest reply there\|Reply in the decision's thread\|It waits for answers" core docs src --include=*.md --include=*.ts --include=*.tsx` : each hit is updated or is an old design under `docs/superpowers`. **(V12)** Two places in the code must change here (this task owns them; no other task touches these lines): `WAITS_ON['await-decision']` in `src/local/run.ts` becomes the text of spec B6 (it names `/decide <id> <answer>` as a new comment), and every status-app text that says how a decision is answered (`grep -rn "decision" src/status-app | grep -i "answer\|reply"`) says `/decide` too. Update the tests that quote these texts (`grep -rn "It waits for answers" test`), under the guard of the Global Constraints.
  - `npm run bench:review:set` : PASS.
  - `git diff --stat <the commit before Task 1> -- test/bench/pass.ts test/bench/trial.ts` : empty.
  - `grep -rn "MERGE_FINDINGS\|TAMPER_FINDINGS" src test` : no hit.
  - `grep -rnw "src" "docs" -e "UNVERIFIED" --exclude-dir=superpowers` : no new hit.
  - `npm run typecheck`, `npm run bundle`, then as a normal user `npx vitest run --exclude 'test/workflow-exec-pipeline-*.test.ts'`. Expected: PASS.
  - The pipeline files, one at a time. Expected: PASS.
  - `git diff <the commit before Task 1> -- test/__snapshots__/harness-reviewer.test.ts.snap` : empty. `git diff --stat <the commit before Task 1> -- src/harness` : empty. In `test/workflow.test.ts` the three reviewer-off values and the Batch B values are those from before Task 1; the reviewer-on values are those of Task 8.
  - The stub pass of Task 16, Step 4, once more.
- [ ] **Step 9: Tick the boxes of this plan and commit**

```bash
git add docs core/AGENTS.md src/local/run.ts src/status-app test
git commit -m "docs: AI reviewer round 3 (factory findings, /decide-only answers, level by tier, known-bug set)"
```

---

## Self-review (planner, 2026-12-21)

**Spec coverage.** A2: Task 1. A3: Task 6. A4: Task 7, Task 8 (pin). A5: Task 5 (the member's side), Task 1 (`--local-facts`), Task 7 (`local_review`). A6: Task 6 (skill), Task 1 (compatibility). B1: Tasks 2, 4. B2: Task 2. B3: Task 2 (what to say), Task 4 (saying it once). B4: Task 2 (`updatedAt`), Task 17 (the check). B5: Task 3. B6: Task 18. C1, C2: Task 9. C3: Tasks 9, 10. C4: Tasks 9, 11. D1: Tasks 15, 16 (what is reused). D2: Tasks 12, 13, 14a to 14c. D3, D4, D6: Task 15. D5: Tasks 12, 16. D7, D8: Tasks 15, 16. D9: Task 16 (the paid guard, the bound line, the stub pass), Task 18 (the command and the cost ruling in the docs); the real pass is not a task. No gap found.

**The Opus validation (2026-12-21) and where each required change landed.**

| # | Required change | Where |
|---|---|---|
| V1 | Task 3 breaks `test/local-run.test.ts` (fake command comments with no `updatedAt`) | Task 3: Files, Step 4, Step 5; the order table (step 1) |
| V2 | Tasks 4 and 6 overlapped on `test/review-post.test.ts` | Task 2: Files, Step 1 (creates `test/helpers/fake-pr.ts`), its commit; Task 4: Interfaces, Step 1, its commit; the order table |
| V3 | A failed permission lookup could use up a comment; old `/decide` notes; marker comments | Spec B1, B3. Task 2: Interfaces (`readDecide`, `cut`), three new tests, `failPermission` in the helper; Task 4: Interfaces, one new test; Review Focus 4, 5 |
| V4 | The text of `reviewer-changed-files` blamed the reviewer alone | Spec A3, A7. Task 1: `changedFilesFinding` (title, body) and its test; Task 6: the paused line and its test |
| V5 | Task 7 broke AIL1 and AIL2 | Task 7: Step 1 (fixtures, new AIL3) |
| V6 | The refusal text sent a member into a loop | Spec A5. Task 1: Interfaces and the test; Task 7: AIL3 |
| V7 | Task 17 ran too late and missed a case | Spec B4. Task 17 (step 0, rows 6 and 7, Step 3); Task 2: "Waits for Task 17"; the order table |
| V8 | Task 15 left inputs open and leaked hints | Spec D3, D4. Task 15: `agentPath`, `neutralRoot`, `AGENT_ENV_NAMES`, the fixed commit messages, the whole-word search, the named prompt inputs, `factory-work/ticket.md`, `--code` from `codeSig`, and their tests; Review Focus 8 |
| V9 | Task 16 would not typecheck (`runOne` returns `TrialEnd`) | Spec D1. Task 16: Consumes (`passEnd`), its test, Step 4 |
| V10 | The paid-run guard and D9 were incomplete | Spec D6, D9. Task 16: `reviewBinFor`, `passBound`, their tests, Step 4; Task 18: Step 6, Step 7 (`docs/decisions.md`: the 40 USD cap lifted for these runs; the pilot with the API key and with the licence) |
| V11 | The measurement: trusted test results, `inCriteria`, `VERSION`, all 20 keys read | Spec D2, D3, D5, point 22. Task 12 (`inCriteria` in `CaseKey` and `CaseGrade`); Task 13 (`VERSION`); Tasks 14a to 14c (the table column); Task 15 (`run-tests`, the two files); Task 16 (`byCriteria`); checkpoint T2-4a (all 20 keys) |
| V12 | The Task 18 sweep missed texts | Spec B6. Task 18: Files, Step 8, its commit |
| V13 | Guard the rewrites of old tests | Global Constraints; Task 1 Step 4; Task 2 Step 5; checkpoint 4a |
| V14 | The red windows; when to push; parallel builders | Global Constraints; "Order and parallel work" (worktrees, green points 1 to 4) |

Optional items taken: `review_record` gets its mode as an argument (Task 7, spec A4); the `docs/workflow.md` note on `decideReadTo` and `ai_post` (Task 18 Step 5, spec B3); "an LLM judge over the `near` list only, later" (spec, "Not in this round"); the run check of the 25 cases in its own file outside the main suite (Task 13, `npm run bench:review:set`). Optional items left out: a fixed body for a single start-finding object without a start id, `review_check` logging the changed paths, a separate `criterionHit` count, making the keys folder unreadable during a paid pass.

**Names used across tasks.** `FACTORY_STATE_IDS`, `START_IDS`, `changedFilesFinding`, `startFindingFrom`, `applyFactoryFindings`, `localFacts`, `FactoryFacts` (T1; read in T5, T6, T7). Flags `--reviewer-changed-files`, `--app-started`, `--start-findings`, `--local-facts` (T1, T7, T15). `readDecide`, `postDecideNotes`, `DecideNote`, `decideNoteText`, `threadDecide`, `unedited`, `DECIDE_HELP`, `decideReadTo` (T2; used in T4). `CommandComment.edited` (T3). `reviewLevel(ai, tier)`, `secondLookLevel(ai, tier)`, `tierLevelInUse`, `tierFlag`, `--tier`, `AiReviewRender.tierLevel` (T9; T10, T11). `CaseKey` (with `inCriteria`), `parseKey`, `matchFinding`, `gradeRecord`, `CaseGrade`, `BySeverity` (T12; T13, T16). `FakePr` in `test/helpers/fake-pr.ts`, with `failPermission` (T2; T4). `readDecide(...).cut` (T2; T4). `ReviewCase`, `loadSet`, `checkCase`, `checkCaseRuns`, `CLASSES`, `SET_DIR` (T13; T14, T15, T16). `Cell`, `CaseRun`, `CaseEnd`, `runCase`, `prepareCaseRepo`, `cellYaml`, `agentPath`, `neutralRoot` (T15; T16). `ReviewTrialJson`, `ReviewSummary` (with `byCriteria`), `reviewSummary`, `summaryMarkdown`, `nearMisses`, `reviewBinFor`, `passBound`, `passEnd` (T16).

**Files changed under `src/ci` and the workflow.** `src/ci/script.ts`: Task 7 (`review_record`, its call `review_record local` in `local_review`, two constants removed; reviewer-on render only) and Task 10 (four calls, only with `levelByTier`). `src/ci/workflow.ts`: Task 10 (`aiRender`). `src/ci/sign-in.ts`: Task 9 (one fingerprint part, only with `levelByTier`). Feature B changes nothing there. Pins: only the reviewer-on default pin moves, once, in Task 8.

**Not checked by a test of this plan, for the reviewers to look at.** That GitHub's review-comment `updated_at` behaves as assumed (Task 17 checks it by hand, first). Whether the job token can edit a person's comment (never checked; the edited rule assumes it may). The byte count the workflow loses in Task 7. Whether the 25 keys match what a real reviewer writes: only a real pass shows it, and the `near` list is where to look first. Real behaviour of any model on the set: no paid run was made.

**Risks the coordinator should watch.** (1) Task 3 touches test stubs in several files and needs pipeline files: give it time. (2) Task 2 rewrites many older tests of `test/review-post.test.ts`: the Opus review should read that diff for weakened assertions. (3) Tasks 14a to 14c are writing work with judgement: the Opus review reads all 20 keys against their patches. (4) Between Task 1 and Task 7 a real workflow would be refused by `review record` on a tamper or a failed start (by design: old workflow, new CLI); nothing is released in between.
