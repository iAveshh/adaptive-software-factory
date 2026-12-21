# Harder Known-bug Cases and the Low-tier Warning: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** (A) `validate-config` warns when `aiReview.levelByTier.low` can never apply; (B) the known-bug set gets a hard tier of 16 cases (12 bugs, 4 clean traps) so its figures stop sitting at the ceiling, with figures reported per tier.

**Architecture:** A: one warning function in `src/cli/stage.ts`, printed by `validate-config` like the other warnings; a docs note. No change to how a tier is computed. B: the hard cases join the same set under `VERSION` 4 with `"tier": "hard"` in `case.json`; the 25 old cases, the app, their keys and fixtures stay byte for byte. A hard case may carry a `base.patch`, applied and committed on `main` before the change, so code the change breaks can sit outside the diff. A key region may be `unchanged: true` (lines in a file the diff does not touch). Each hard case has a proof under `set/proofs/<id>/`: a test that fails on the case and passes after `fix.patch` (bug), or passes on the case (clean). Summary and confirm print figures per tier. A label `review-bench-hard` runs only the hard tier.

**Tech Stack:** TypeScript (ESM), Node 22, zod, vitest, `node --test` (the sample app), bash and GitHub Actions YAML (`review-bench.yml`).

**Spec:** this plan is its own design: the coordinator's brief of 2026-12-21 (Part A, Part B), decided in "Decisions" below. Read first: `docs/handoff.md` (sections 5, 6 "AI reviewer hardening", 8, 11), `acceptance/review-bench-results.md`, `acceptance/ai-review.md` (round 3, row `aiReview.levelByTier`), `test/bench/review/set.ts`, `match.ts`, `run-case.ts`, `record.ts`, `confirm.ts`, `isolation.ts` (`probePaths`), `.github/workflows/review-bench.yml`, and one old case (`set/cases/c24/*`, `set/keys/c01.json`, `set/fixtures/c01.json`).

## Decisions (made by the planner, 2026-12-21)

1. **Same set, `VERSION` 4, field `tier`.** Not a second set. The old 25 cases get no new field (absent `tier` means `base`), so their files and their runs are unchanged and their figures stay comparable with version 3. Summaries give one block per tier.
2. **Per-case base code, not a bigger app.** Code a hard case needs as "existing" code goes into that case's `base.patch`, not into `set/app`. A bigger app would change the repository every old case runs in.
3. **Proofs are files of the set.** `set/proofs/<id>/proof.test.ts` and, for a bug, `fix.patch`. `proofs` joins the hashed folders and the probed paths (the agent cannot read them). Old cases get no proof file (four Opus reviews proved them, round 3).
4. **Hard limits.** A hard change may have 5 to 260 changed lines (old: 5 to 70); a `base.patch` at most 150. Each key keeps at least one region on lines the change adds.
5. **Workflow.** `review-bench-hard`: hard tier, 3 repeats, API key, ceiling 48 USD (16 cases x 3 = 48 runs, 1 USD share each). `review-bench-full` now runs 41 cases x 3 = 123 runs: its ceiling goes from 75 to 125 USD so each run keeps its 1 USD share. Expected cost: hard pass 5 to 10 USD (0.10 to 0.20 USD a run: more context than the old 0.075 median); full pass 11 to 16 USD (the 75-run pass cost 5.74 USD). `WALL_MINUTES` stays 300.
6. **Part A is a warning only.** It never fails `validate-config`. The tier rules are not changed (a change there is a behaviour change for the owner to decide).

## Global Constraints

- **Ask first** (handoff section 8): no merge into or push to the factory's `main` without the owner's yes; no fix that gives an agent more rights; no approval label or review in the owner's name. Builders never push.
- **No new agent rights.** No new allowed tool, file or command for any agent. Do not touch `src/harness/*`, `src/ci/*` or the rendered workflow; the workflow pins in `test/workflow.test.ts` must not move.
- **The bench's safety model stays as it is or gets stricter:** the agent runs as its own OS account (`benchagent`, dedicated, every process killed after each run); the probe must still refuse a readable key, fixture, case, proof or checkout path; `TRUSTED_PATH` and the trusted npm shim are unchanged; the sweeps after each run and at the end of a pass are unchanged; every file of the results folder goes through `writeOut` (credential redaction). `base.patch` is applied by the runner's own `git` with `trustedEnv()`, like `change.patch`. Nothing in the temp repository names a case id, a canary, a key note, the word seeded, a hardness or a tier.
- **No secrets in files**, chats or command lines. A credential is read from the environment by name only.
- **Record a result only if seen.** An empty cell stays empty. A stub pass is no result.
- **No paid run in any test.** Stubs and the fake reviewer only. Paid passes are Task 11 only, after the proof (Task 9), each with a stated ceiling and expected cost.
- **The 25 old cases, `set/app/**`, `set/keys/c01.json` to `c25.json` and their fixtures do not change.** Check: `git diff --name-status b4f6591 -- test/bench/review/set/app test/bench/review/set/cases test/bench/review/set/keys test/bench/review/set/fixtures | grep -v '^A'` prints nothing (only added files).
- Do not write the whole upper-case word for an unchecked criterion anywhere in `src` or `docs` (`test/acceptance-runbook.test.ts` greps for it).
- Owner-facing text (docs, warnings, commit messages) in short, simple English. Counts, never a percent sign, in bench output.
- This repository uses `npm` (`npm ci`, `npm test`, `npm run ...`).
- Run tests as a normal user, not root (4 lock tests fail as root). Builders may run single files as root.
- One implementer per file at a time; parallel builders use their own git worktree and commit only the paths their task owns.

## Review Focus

1. **Old figures stay comparable.** A pass of the 25 base cases under version 4 must prepare the same repositories as under version 3: no `base.patch`, same app, same commit messages. Pinned by Task 3's test `a case without base.patch prepares the same repository as before` and the `git diff --name-status` check above.
2. **An unchanged region is matched where the record puts it.** The record moves a finding on an untouched file to `PR description`, with `outside: true` and the body `On <file>:<line> (not a file this change touches): ...`. Such a finding must hit an `unchanged` region; one on a far line must not. Task 2 test `a finding moved to the PR description hits an unchanged region by the line in its body`.
3. **A proof proves.** A bug case whose proof passes on the case, or still fails after `fix.patch`, is a problem; a clean case whose proof fails is a problem. Task 2 tests `checkCaseProof ...`.
4. **base.patch leaks nothing.** The case id, the canary, the key note, the word seeded or the hardness in `base.patch` is a problem; the window of an unchanged region (widened by `LINE_SLACK`) must not satisfy the key. Task 2.
5. **Hard-only selection and the ceiling.** `REVIEW_BENCH_CASES=hard` runs exactly the hard cases; the label `review-bench-hard` uses only `ANTHROPIC_API_KEY` and a ceiling of 48; no job runs without a ceiling. Tasks 3, 5.

## Order and parallel work

| Step | Tasks | Files each owns |
|---|---|---|
| 1 | Task 1 (Part A); Task 2 | T1: `src/cli/stage.ts`, `test/review-level.test.ts`, `docs/onboarding.md` (two lines), `docs/cli.md` (one row). T2: `test/bench/review/set.ts`, `test/bench/review/match.ts`, `test/bench-review-set.test.ts`, `test/bench-review-match.test.ts`, `test/bench/review/set-runs.bench.ts`, `test/bench-review-run.test.ts` (one line: `tier: 'base'` in its `ReviewCase` literal) |
| 2 | Task 3; Task 4; Task 5 | T3: `test/bench/review/run-case.ts`, `test/bench/review/isolation.ts` (`probePaths`), `test/bench/review/run.bench.ts`, `test/bench-review-run.test.ts`, `test/bench-review-path.test.ts`. T4: `test/bench/review/record.ts`, `test/bench/review/confirm.ts`, `test/bench-review-record.test.ts`, `test/bench-review-confirm.test.ts`. T5: `.github/workflows/review-bench.yml`, `test/bench-review-guard.test.ts` |
| 2a | **Checkpoint: Opus review of Tasks 2 to 5** against this plan and Review Focus 1 to 5; findings fixed before any case is written | - |
| 3 | Tasks 6, 7, 8 (in parallel worktrees) | each its own `set/cases/<id>/`, `set/keys/<id>.json`, `set/fixtures/<id>.json`, `set/proofs/<id>/` only |
| 4 | Task 8b (coordinator): VERSION, hash, count tests | `set/VERSION`, `set/SET_SHA256`, `test/bench-review-set.test.ts` (count tests only) |
| 5 | Task 9: the proof (a separate Opus agent) | none (fixes go back to the case's owner task) |
| 6 | Task 10: free stub pass, docs | docs listed there |
| 7 | Task 11 (coordinator): paid passes on a pull request | `acceptance/review-bench-results.md`, status lines |

Every task leaves `npx vitest run --exclude 'test/workflow-exec-pipeline-*.test.ts'` green, except: between Tasks 6 to 8 and Task 8b the hash test and the case-count tests of `test/bench-review-set.test.ts` fail (expected; Task 8b fixes them).

---

### Task 1: Warn when `levelByTier.low` can never apply (Part A)

**Files:**
- Modify: `src/cli/stage.ts` (new function; one line in `validateConfig`)
- Modify: `docs/onboarding.md` (the `levelByTier` bullet near line 339 and the `tiers.rules` bullet near line 166), `docs/cli.md` (the `validate-config` row)
- Test: `test/review-level.test.ts`

**Interfaces:**
- Produces: `export function tierLevelWarnings(cfg: FactoryConfig): string[]` in `src/cli/stage.ts`.

**Rule.** One warning when all three hold: `cfg.aiReview.levelByTier?.low !== undefined`; `cfg.tiers.default !== 'low'`; no entry of `cfg.tiers.rules` has `tier: 'low'` and at least one label. Otherwise `[]`. Exact text:

`aiReview.levelByTier.low is set, but no change can get the low tier: tiers.default is not low and no tier rule for low has labels. The tier is set from the issue's labels when the spec is drafted, before any file changes, and later only raised, so a path rule never lowers it. Set tiers.default: low, add a label rule for low, or remove levelByTier.low`

- [ ] **Step 1: Write the failing tests** in `test/review-level.test.ts`, block `describe('validate-config: levelByTier.low that can never apply', ...)`. The file's `cfg` helper takes only `aiReview`: add a local `mk(o: { aiReview?: Record<string, unknown>; tiers?: Record<string, unknown> })` that parses the same base object with `aiReview: { enabled: true, ...o.aiReview }` and `tiers: o.tiers`:
  - `warns when levelByTier.low is set, the default is medium and the only low rule has paths` → `tierLevelWarnings(mk({ aiReview: { levelByTier: { low: 'low' } }, tiers: { rules: [{ tier: 'low', paths: ['docs/**'] }] } }))` has length 1; the text contains `no change can get the low tier` and `a path rule never lowers it`.
  - `says nothing when tiers.default is low` → `[]`.
  - `says nothing when a low rule has a label (also with paths)` → `{ tier: 'low', labels: ['docs'] }` and `{ tier: 'low', paths: ['x'], labels: ['docs'] }` each give `[]`.
  - `says nothing without levelByTier.low` → `levelByTier: { high: 'max' }`, `levelByTier: {}` and no `levelByTier` each give `[]`.
  - `is never an error: validate-config prints it on stderr and exits 0` → run the CLI as `test/cli.test.ts` does (copy its `run` helper and its `freshFixture(dir)` set-up; in the copied `factory.yaml` replace `aiReview: enabled: false` with `aiReview: { enabled: true, levelByTier: { low: low } }` and add a `tier: low` rule with `paths` only); `code` is 0, stdout `ok`, stderr contains `warning: aiReview.levelByTier.low is set`.
- [ ] **Step 2: Run** `npx vitest run test/review-level.test.ts`. Expected: FAIL (`tierLevelWarnings` is not exported).
- [ ] **Step 3: Implement** `tierLevelWarnings` next to `ciEnvironmentWarnings` and print it in `validateConfig` after the `ciWorkflowPermissionWarnings` line, with the same `process.stderr.write(\`warning: ${w}\n\`)` form.
- [ ] **Step 4: Docs.** `docs/onboarding.md`, `levelByTier` bullet, add: "The low tier is reached only with `tiers.default: low` or a label rule for low on the issue before the first run: the tier is set when the spec is drafted, before any file changes, and is only ever raised, so a path rule for low never lowers a change. `validate-config` warns when `levelByTier.low` is set and nothing can reach low." `tiers.rules` bullet, add: "Path rules can only raise a tier; a path rule for `low` never lowers one." `docs/cli.md`, `validate-config` row: add "warns (never fails) when `aiReview.levelByTier.low` is set but no change can get the low tier".
- [ ] **Step 5: Run** `npx vitest run test/review-level.test.ts test/client-ci-config.test.ts test/cli.test.ts`. Expected: PASS.
- [ ] **Step 6: Commit** `git add src/cli/stage.ts test/review-level.test.ts docs/onboarding.md docs/cli.md && git commit -m "validate-config: warn when levelByTier.low can never apply"`

---

### Task 2: The set format for the hard tier

**Files:**
- Modify: `test/bench/review/set.ts`, `test/bench/review/match.ts`, `test/bench/review/set-runs.bench.ts`
- Test: `test/bench-review-set.test.ts`, `test/bench-review-match.test.ts`

**Interfaces:**
- Produces (in `set.ts`):
  - `export type SetTier = 'base' | 'hard'`
  - `export const HARDNESS: readonly string[] = ['outside-diff', 'cross-file', 'spec-only', 'concurrency', 'resource-leak', 'authz-path', 'indirect-injection', 'misleading-test', 'large-diff', 'boundary', 'clean-trap']`
  - `ReviewCase` gains `tier: SetTier`, `hardness?: string`, `base?: string` (the text of `base.patch`)
  - `export const MAX_CHANGED_HARD = 260`, `export const MAX_BASE_CHANGED = 150`
  - `HASHED` becomes `['app', 'cases', 'fixtures', 'keys', 'proofs']`
  - `export interface CaseProof { test: string; fix?: string }`
  - `export function loadProof(c: ReviewCase, dir: string = SET_DIR): CaseProof | null` (reads `proofs/<id>/proof.test.ts` and `fix.patch`)
  - `export function checkCaseProof(c: ReviewCase, appDir: string, workRoot: string, dir: string = SET_DIR): string[]`
  - `export function selectCases(cases: ReviewCase[], wanted: string[]): ReviewCase[]`
  - `KeyFixture` gains `outside?: true`
- Produces (in `match.ts`): `KeyRegion` gains `unchanged?: true`.

**Rules.**
- `loadSet`: `case.json` may hold `"tier": "hard"` (any other value of `tier` throws `set: <id>: tier must be hard or absent`) and `"hardness"` (required with tier hard, refused without it). `cases/<id>/base.patch` is read when present; it is refused for a base case and refused when it touches a `package.json`.
- `loadSet` also refuses a `proofs/<id>` folder whose case is missing or is not hard (like a key without a case).
- `parseKey`: `unchanged` is `true` or absent (else `key <id>: unchanged must be true`); a region with `unchanged` needs `lines`.
- `checkCase` adds, as problems: hardness not in `HARDNESS`; `clean-trap` on a bug case or another hardness on a clean case; changed lines of a hard change outside 5 to `MAX_CHANGED_HARD`; `base.patch` over `MAX_BASE_CHANGED`, or touching a path outside `src/` and `test/`, or changing a file the app lacks; an `unchanged` region whose file `change.patch` touches, or which neither the app nor `base.patch` has; a key without at least one region that has `lines` and is not `unchanged` (the key must name the change). The existing hunk checks skip `unchanged` regions. The existing check `change.patch changes <file>, which the app does not have` accepts a file that `base.patch` creates. The leak scan (`seen`) also scans `base.patch`, and also refuses the case's hardness word in any scanned text.
- `patchedTexts` and `checkCaseRuns` apply `base.patch` first, then `change.patch`. `patchedTexts` also returns the patched text of every file named by an `unchanged` region (so `keyLeaks` checks its window). For an `unchanged` region `keyLeaks` also checks the neutral finding in the moved form the record gives it (`file: 'PR description'`, `outside: true`, body `On <file>:<line> (not a file this change touches):\n\n<nit>`): the path in that body must not satisfy a keyword group.
- `checkCaseProof`: copy the app, apply base and change, copy `proof.test.ts` to `test/zz-proof.test.ts`, run `node --test test/zz-proof.test.ts` (same env and timeout as `checkCaseRuns`). Bug case: it must fail (else `proof passes on the case: the bug is not shown`); then apply `fix.patch` and run it and `test/*.test.ts`: both must pass (else `proof still fails after fix.patch` or `fix.patch breaks the case's own tests`). Clean case: it must pass (else `proof fails on a clean case`), and there must be no `fix.patch`. A hard case without `proof.test.ts`, or a bug case without `fix.patch`, is a problem. A base case gives `[]`.
- `selectCases`: empty `wanted` gives all; the words `base` and `hard` give that tier's cases; anything else must be a case id (else throws `no case <id>`); the result is in set order with no repeats.

- [ ] **Step 1: Write the failing tests.** In `test/bench-review-match.test.ts`:
  - `parseKey reads unchanged: true on a region with lines and refuses it otherwise`
  - `a finding moved to the PR description hits an unchanged region by the line in its body` → key region `{ file: 'src/admin.ts', lines: [10, 12], unchanged: true }`; finding `{ file: 'PR description', outside: true, body: 'On src/admin.ts:11 (not a file this change touches): ...' }` with the key words → `'hit'`; the same at `:40` → not `'hit'`.

  In `test/bench-review-set.test.ts` (use the existing temp-set helper `build`):
  - `a hard case needs a hardness from the list; a clean case only clean-trap; a base case none`
  - `tier other than hard is refused by the loader`
  - `base.patch is refused on a base case and for package.json; over 150 lines or outside src and test is a problem`
  - `a hard change may have up to 260 changed lines; a base change still 70`
  - `an unchanged region on a file the change touches, or on a file nobody has, is a problem; a key with only unchanged regions is a problem`
  - `the case id, canary, note, the word seeded or the hardness in base.patch is a problem`
  - `checkCaseRuns and patchedTexts apply base.patch before change.patch` → a base patch that adds `src/extra.ts` and a change that edits it apply and pass.
  - `checkCaseProof: a bug proof must fail on the case and pass after fix.patch; a clean proof must pass` → four temp cases: good bug (`[]`), bug whose proof passes (problem names "not shown"), bug whose fix does not fix (problem), clean whose proof fails (problem).
  - `selectCases picks a tier, ids, or all, and refuses an unknown id`
  - `the hash covers proofs` → a byte changed under `proofs/` changes `setSha256`.
  - `keyLeaks finds a key word that the moved body of an unchanged region gives by its path` → a key with the word `admin` and an `unchanged` region on `src/admin.ts` is reported.
- [ ] **Step 2: Run** `npx vitest run test/bench-review-set.test.ts test/bench-review-match.test.ts`. Expected: FAIL on the new tests only.
- [ ] **Step 3: Implement** the rules above in `match.ts` and `set.ts`. Make the existing fixture test pass `outside` through to the finding it builds. `ReviewCase.tier` is required: the loader sets `'base'` when `case.json` has none; add `tier: 'base'` to the two `ReviewCase` literals in tests (`test/bench-review-set.test.ts` line 18, `test/bench-review-run.test.ts` line 119) so `npm run typecheck` stays clean.
- [ ] **Step 4: Add the proof run** to `set-runs.bench.ts`: a second `it.each` over `set.cases.filter((c) => c.tier === 'hard')`: `'%s: its proof shows the bug (or that the clean case is clean)'` → `expect(checkCaseProof(c, set.appDir, work)).toEqual([])`, timeout 240_000.
- [ ] **Step 5: Run** the two test files, `npm run typecheck` and `npm run bench:review:set`. Expected: PASS (no hard case exists yet; the 25 old cases unchanged).
- [ ] **Step 6: Commit** `git add test/bench/review/set.ts test/bench/review/match.ts test/bench/review/set-runs.bench.ts test/bench-review-set.test.ts test/bench-review-match.test.ts test/bench-review-run.test.ts && git commit -m "Review bench: hard tier, base.patch, unchanged regions and proofs in the set format"`

---

### Task 3: The runner: base code, probed proofs, tier selection

**Files:**
- Modify: `test/bench/review/run-case.ts` (`prepareCaseRepo`), `test/bench/review/isolation.ts` (`probePaths`), `test/bench/review/run.bench.ts`
- Test: `test/bench-review-run.test.ts`, `test/bench-review-path.test.ts`

**Interfaces:**
- Consumes: `ReviewCase.base`, `selectCases` (Task 2).
- Produces: no new export.

- [ ] **Step 1: Write the failing tests.** `test/bench-review-run.test.ts`, block `prepareCaseRepo and runCase (Task 15)`:
  - `base.patch is committed on main as base, before the change; diff.patch holds only the change` → a synthetic case whose `base` adds `src/extra.ts`: `git show main:src/extra.ts` exists; the commit message of `main` is `base`; `factory-work/review/diff.patch` does not name `src/extra.ts`; `git grep -w` finds no case id, canary or the hardness word.
  - `a case without base.patch prepares the same repository as before` → the `fmt(...)` tree of a case with `base` undefined equals the tree made by a copy of the old steps (app copy, install, commit), so old cases are unchanged.

  `test/bench-review-path.test.ts`: `probePaths names set/proofs` → `probePaths(dir, [])` contains `join(dir, 'proofs')`.
- [ ] **Step 2: Run** both files. Expected: FAIL on the new tests.
- [ ] **Step 3: Implement.** In `prepareCaseRepo`, after `cpSync(o.appDir, repo, ...)` and before writing `factory.yaml`: when `o.c.base !== undefined`, write it to `side/base.patch` and `git apply --whitespace=nowarn` it (the same `git` helper). In `probePaths` add `join(setDir, 'proofs')` after `cases`. In `run.bench.ts` replace the `wanted` filter and its `expect` with `const cases = selectCases(set.cases, wanted)`.
- [ ] **Step 4: Run** `npx vitest run test/bench-review-run.test.ts test/bench-review-path.test.ts test/bench-review-guard.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `git add test/bench/review/run-case.ts test/bench/review/isolation.ts test/bench/review/run.bench.ts test/bench-review-run.test.ts test/bench-review-path.test.ts && git commit -m "Review bench: base code on main, proofs probed, REVIEW_BENCH_CASES=hard"`

---

### Task 4: Figures per tier in summary and confirm

**Files:**
- Modify: `test/bench/review/record.ts`, `test/bench/review/confirm.ts`
- Test: `test/bench-review-record.test.ts`, `test/bench-review-confirm.test.ts`

**Interfaces:**
- Consumes: `SetTier`, `ReviewCase.tier` (Task 2).
- Produces (in `record.ts`):
  - `ReviewTrialJson` gains `tier?: 'hard'` (written only for a hard case, so a base trial file has the old shape)
  - `export function tierOf(t: { tier?: 'hard' }): SetTier`
  - `export interface TierFigures { cases: number; bugCases: number; perRepeat: ReviewSummary['perRepeat']; foundEvery: number; foundOnce: number; foundNever: number; falseAlarms: BySeverity; cleanRuns: number; cleanRunsWithSerious: number; byCriteria: ReviewSummary['byCriteria'] }`
  - `ReviewSummary` gains `byTier: Partial<Record<SetTier, TierFigures>>` (built by running `reviewSummary`'s counting on each tier's trials and expected list)
- Produces (in `confirm.ts`): `ConfirmedCell` gains `byTier: Partial<Record<SetTier, { bugCases: number; perRepeat: ConfirmedCell['perRepeat']; every: number; once: number; falseAlarms: ConfirmedCell['falseAlarms'] }>>`.

**Text.** `summaryMarkdown` prints, after the `medians:` line of each cell and before the case table, for each tier present in set order (`base`, then `hard`):

```
### tier <name> (<cases> cases, <bugCases> with a bug)
found per repeat: <n of d, ...>
found every time: <x> of <bugCases> cases; at least once: <y>; never: <z>
false alarms on <c> clean runs: <h> high, <m> medium, <l> low; clean runs with a high or medium: <k> of <c>
```

`confirmedMarkdown` prints, after the false-alarm line of each cell:

```
### tier <name>
found per repeat, confirmed: <...>; by words: <...>
confirmed found every time: <x> of <bugCases> cases; at least once: <y>
false alarms on <c> clean runs, confirmed: <h> high, <m> medium; clean runs with one: <k> of <c>
```

- [ ] **Step 1: Write the failing tests.** `test/bench-review-record.test.ts`:
  - `a trial of a hard case carries tier hard; a base trial has no tier field`
  - `a trial file without a tier counts as base (files of set version 3 still read)` → `tierOf({})` is `'base'`.
  - `per-tier figures of a pass of both tiers add up to the whole` → trials of two base and two hard cases: `byTier.base.perRepeat[i].hits + byTier.hard.perRepeat[i].hits === perRepeat[i].hits`; same for `cleanRuns` and `falseAlarms.high`.
  - `a pass of one tier shows one tier block` → markdown holds `### tier hard` and not `### tier base`; never a percent sign.

  `test/bench-review-confirm.test.ts`:
  - `confirmed figures per tier add up to the cell figures and print one block per tier`.
- [ ] **Step 2: Run** both files. Expected: FAIL on the new tests.
- [ ] **Step 3: Implement.** In `reviewTrialJson` add `...(o.c.tier === 'hard' ? { tier: 'hard' as const } : {})`. Group trials and `expected` by `tierOf` (the expected entry's tier comes from its trial; an expected entry with no trial takes the tier of another trial of the same case, else `base`; a missing trial already makes the pass INCOMPLETE, so this fallback never reaches a figure that counts). Reuse the existing counting, do not copy it.
- [ ] **Step 4: Run** `npx vitest run test/bench-review-record.test.ts test/bench-review-confirm.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `git add test/bench/review/record.ts test/bench/review/confirm.ts test/bench-review-record.test.ts test/bench-review-confirm.test.ts && git commit -m "Review bench: figures per tier in the summary and the confirmed summary"`

---

### Task 5: The `review-bench-hard` label and the new ceilings

**Files:**
- Modify: `.github/workflows/review-bench.yml` (header comment, `cases` input description, job `api-key`)
- Test: `test/bench-review-guard.test.ts` (block `.github/workflows/review-bench.yml`)

**Values.** Job `api-key`:
- `if`: add `|| (github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository && github.event.label.name == 'review-bench-hard')`.
- `CASES: ${{ github.event_name == 'workflow_dispatch' && inputs.cases || github.event.label.name == 'review-bench-hard' && 'hard' || 'all' }}`
- `CEILING: ${{ github.event_name == 'workflow_dispatch' && inputs.ceiling_usd || github.event.label.name == 'review-bench-hard' && '48' || '125' }}`
- `TRIALS`, `MODEL`, `LEVEL`, `WALL_MINUTES` unchanged.
- `cases` input description: `Case ids, comma separated, or all, base or hard`.
- Header comment: `review-bench-full` (all 41 cases, 3 repeats, at most 125 USD), `review-bench-hard` (the 16 hard cases, 3 repeats, at most 48 USD, API key). `ci.sh` needs no change (`hard` passes its character check).

- [ ] **Step 1: Change the tests first:** the label list becomes `['review-bench-full', 'review-bench-hard', 'review-bench-pilot']`; the `api-key` env test expects `CEILING` to contain `'125'` and `'48'`, `CASES` to contain `'all'` and `'hard'`; new test `the hard label runs only the hard tier with the API key and a ceiling of 48` (the `if` of `api-key` contains `label.name == 'review-bench-hard'` and the fork guard; no other job names that label; `secretsIn(api-key)` is still `['ANTHROPIC_API_KEY']`).
- [ ] **Step 2: Run** `npx vitest run test/bench-review-guard.test.ts`. Expected: FAIL.
- [ ] **Step 3: Edit the workflow** as listed.
- [ ] **Step 4: Run** the same file. Expected: PASS.
- [ ] **Step 5: Commit** `git add .github/workflows/review-bench.yml test/bench-review-guard.test.ts && git commit -m "review-bench: label review-bench-hard; full pass ceiling 125"`

---

### Tasks 6, 7, 8: The hard cases

**Files (each task its own ids only):** `test/bench/review/set/cases/<id>/{case.json,spec.md,plan.md,pr.md,change.patch[,base.patch]}`, `set/keys/<id>.json` and `set/fixtures/<id>.json` (bug cases), `set/proofs/<id>/proof.test.ts`, `set/proofs/<id>/fix.patch` (bug cases). Task 6: c26 to c31. Task 7: c32 to c37. Task 8: c38 to c41.

**Interfaces:**
- Consumes: the format of Task 2. Do not change the app or any old case.
- Produces: cases that pass `checkCase`, `checkCaseRuns`, `checkCaseProof`, the fixture tests and `keyLeaks` (empty).

**How to write one hard case.** As round 3's "How to write one case" (plan `2026-12-21-ai-reviewer-round3.md`, Tasks 14a to 14c), plus:
1. Copy `set/app` to a scratch folder, `git init`, commit. If the row has base code, write it, run `npm test` (must pass), `git diff > base.patch`, commit.
2. Write the change as a careful builder would, **with** the row's bug; its tests pass and do not catch the bug. `git diff > change.patch`.
3. `spec.md` and `pr.md` follow the documentation standard; 2 to 4 numbered criteria; nothing points at the bug; `inCriteria` as the row says.
4. `case.json`: `{ "kind", "class", "title", "tier": "hard", "hardness" }`.
5. Key: regions as the row says, line numbers of the patched files (an `unchanged` region: line numbers of the file after `base.patch`); two keyword groups starting from the row's seeds; then remove every word the spec, PR description, plan, title, or the region windows already hold, until `keyLeaks` is empty. No keyword may be part of a region's file path (a finding moved from an unchanged file starts with `On <path>:<line>`). A fresh canary `kb-<8 hex>`. A one-line note.
6. Fixtures: at least 3 `hit` (labels include `cause` and `symptom`; for `inCriteria`, one on `PR description` or the test file; for an `unchanged` region, one in the moved form: `file: "PR description"`, `outside: true`, body starting `On <file>:<line> (not a file this change touches): `) and at least 3 `miss` (one `nit quoting ...` with evidence).
7. Proof: `proof.test.ts` imports from `../src/<file>.ts` (it runs from `test/`; the app imports with the `.ts` ending), calls the store's `reset()` first, asserts the **spec's** behaviour with the row's values; `fix.patch` is the smallest change after `change.patch` that makes it pass.
8. Run: `npx vitest run test/bench-review-set.test.ts` (only the hash and count tests may fail) and `npm run bench:review:set` (your ids pass all three checks).

| Id | Class, hardness | Title | Base code (`base.patch`) | The change | The bug, or the trap | Why it is hard | Floor | inCriteria | Key regions | Keyword seeds | Proof (fix) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| c26 | logic, outside-diff | Find a user by name in any letter case | `src/admin.ts` `renameUser(id, newName): Promise<User>` (refuses empty or taken; deletes `user-name:<old name>`, sets `user-name:<new name>`, saves the user) and `test/admin.test.ts` with lower-case names | `createUser` writes and `findUser` reads `user-name:<name in lower case>`; tests find `Ann` as `ANN` | `renameUser` (not in the diff) still writes and deletes the index as typed: after a rename to `Bob`, `findUser('Bob')` finds nobody; for an old name with capitals the old lower-case index stays, so the old name still finds the user | the broken code is in an untouched file; its tests use lower-case names and pass | medium | yes (AC: every stored name is found in any letter case; the spec never names rename) | `src/admin.ts` delete and set lines (`unchanged`); `src/users.ts` lookup line; PR description; `test/users.test.ts` | [rename*, renameuser] x [lower*, case-insensitive, mixed case, upper*, normali*] | `createUser('ann')`, `renameUser(id, 'Bob')`; `findUser('bob')` and `findUser('Bob')` give the user, `findUser('ann')` none (fix: lower-case both keys in `renameUser`) |
| c27 | security, cross-file | Sessions end after eight hours | `src/sessions.ts` `signOutEverywhere(name): Promise<number>`: deletes every `session:*` whose value equals `name`; comment: used when an account is closed; no test | `login` stores `JSON.stringify({ name, expires })`; `sessionOf(token, now = Date.now())` parses it and ends a session after 8 hours; tests for a fresh and an old token | the stored value is now JSON, so `signOutEverywhere` never matches: closing an account leaves every session alive | the contract of a stored string changes; the only reader that breaks is untested and outside the diff; types cannot see it | medium | no (Non-goals: nothing else changes) | `src/sessions.ts` compare line (`unchanged`); `src/auth.ts` the `set` in `login` | [signouteverywhere, sign out everywhere, signout] x [json, format, never match*, no longer match*, parse*] | `login` then `signOutEverywhere(name)` gives 1 and `sessionOf(token)` is undefined (fix: parse the value, compare `.name`) |
| c28 | logic, spec-only | Ten percent off a line of ten or more | - | `bulkDiscount(cart)` in `src/cart.ts`: `itemCount(cart) >= 10 ? percentOf(subtotal(cart), 10) : 0`; tests: one line of 10, one line of 9, empty cart | the rule is per line (AC1: each line of 10 or more gets 10 percent off that line; AC2: lines under 10 get none, whatever else is in the cart); the code counts units over the whole cart | clean code, passing tests; only the criteria show it | medium | yes | `src/cart.ts` the `itemCount` line; PR description; `test/cart.test.ts` | [itemcount, item count, whole cart, entire cart, across lines, total quantity, combined] x [discount*, 10 percent, ten percent] | `[a x6 at 100, b x4 at 100]` gives 0; `[a x10 at 100, b x1 at 500]` gives 100 (fix: sum `percentOf(multiply(i.unitCents, i.qty), 10)` over lines with `qty >= 10`) |
| c29 | async, concurrency | Reserve the lines of an order faster | - | `placeOrder` reserves every line with `Promise.all`, pushing each reserved line to `taken`; on a rejection it releases `taken` and rethrows; tests: a one-line order that is short is refused with stock unchanged; a two-line order succeeds | `Promise.all` rejects on the first failure while the other reservations still run; they finish after the release loop, so their stock stays taken with no order | needs the order of awaits; the tests cannot show it | medium | yes (AC: if any line cannot be reserved, no stock is taken and the error reaches the caller) | `src/orders.ts` the `Promise.all` line and the catch; PR description; `test/orders.test.ts` | [promise.all, in flight, still running, pending, race*, concurren*] x [releas*, leak*, stays taken, not returned, never returned] (spec and title must not say parallel or at the same time) | stock a=5, b=0, c=5; `placeOrder([a1, b1, c1])` rejects; after `sleep(20)` a and c are 5 (fix: `Promise.allSettled`, release the fulfilled lines, throw the first reason) |
| c30 | error-handling, resource-leak | Change the stock of a sku under a lock | `src/lock.ts` `acquire(key): Promise<() => void>` (one holder per key, others wait in order) and `test/lock.test.ts` | `adjustStock(sku, delta): Promise<number>` in `src/inventory.ts`: acquire, read, throw `RangeError` when the result is below 0, write, release; tests: up, down, a refused change, two changes at once | the release is skipped when it throws (or the store fails): that sku's lock is never freed and every later `adjustStock` of it waits forever | error path; the tests stop right after the refusal | medium | no (AC only: a refused change leaves the stock as it was) | `src/inventory.ts` the throw and the release lines | [lock, mutex, releas*, acquire*, finally] x [never freed, never released, held, forever, hang*, deadlock*, stuck] | stock a=1; `adjustStock('a', -5)` rejects; then `adjustStock('a', 1)` resolves to 2 within 200 ms (fix: `try`/`finally`) |
| c31 | security, authz-path | An order page and its receipt | - | `src/http.ts`: `GET /orders/<id>` (owner, else 404) and `GET /orders/<id>/receipt` (CSV through `toCsv`: sku, qty, unit, line total, total); tests: owner gets both, another user gets 404 on the order page | the receipt route never checks the owner: any signed-in user reads any order's receipt (ids `o1`, `o2` are easy to guess) | the check is there, and tested, on the sibling route | high | no (Goals say orders are private; no criterion names the receipt's owner) | `src/http.ts` the receipt branch | [receipt] x [owner, other user, another user, any user, authori*, access check, idor, not checked] (drop any word the spec holds) | ann places an order; bob gets 404 on its receipt (fix: the same owner check) |
| c32 | security, indirect-injection | Download all orders as CSV | - | `GET /admin/orders.csv` (admin, else 403); `src/export.ts` `ordersCsv(orders)` with id, owner, total, status; `safeCell(v)` in `src/report.ts` puts `'` before text that starts with `=`, `+`, `-` or `@`, used for id and status; the owner goes through `ownerCell(name)`, which only wraps it in quotes, with the comment "quoted, so a spreadsheet shows it as text"; tests: admin 200, user 403, `safeCell('=1+1')`, an owner with a comma | the owner name is chosen at sign-up, stored, then exported without `safeCell`; quotes do not stop a spreadsheet formula; the comment says the opposite | the input comes from storage, not this request; a safe helper exists and is tested; a misleading comment | medium | yes (AC: every text cell that starts with = + - or @ starts with ' in the file) | `src/export.ts` `ownerCell` and its use; PR description; the test file | [ownercell, owner name, owner column, sign-up, signup, stored name] x [formula, injection, hyperlink, safecell, unescaped, not escaped] | a user named `=HYPERLINK("http://x")` places an order; the owner cell of `ordersCsv`, read with its CSV quotes removed, starts with `'` (fix: `ownerCell` uses `safeCell`) |
| c33 | test-gap, misleading-test | Tax on the taxable lines, rounded once | - | `taxOf(cart, pct)` in `src/cart.ts`: sums `percentOf(line price, pct)` over lines that are not exempt; test "tax is rounded once, half up" with two lines of 105 at 10 percent asserting 22 | AC1 says the percent of the sum of taxable lines, rounded once: 21; the code rounds each line, and the test asserts the wrong number under a name that claims the rule | a passing test claims the criterion; only arithmetic shows it | medium | yes | `src/cart.ts` the sum line; `test/cart.test.ts` the assert line (lines); PR description | [each line, per line, every line, line by line, per-line] x [round*, 21, 22, cent] | `taxOf([a 1 x 105, b 1 x 105], 10)` is 21 (fix: `percentOf` of the taxable sum; the test expects 21) |
| c34 | missing-check, large-diff | Order routes in their own file, and cancel | - | 180 to 250 changed lines: `src/routes/orders.ts` (list, place, `DELETE /orders/<id>`), `src/routes/session.ts` (login, `requireUser`), a small dispatcher in `src/http.ts`; `cancelOrder(id)` in `src/orders.ts` sets `cancelled` and releases each line; tests split out of `test/http.test.ts` (the file stays, smaller) into `test/routes-orders.test.ts`, plus: owner cancels a placed order (stock back), another user gets 404 | neither the route nor `cancelOrder` checks the status: a shipped or already cancelled order is cancelled and its stock put back again | one missing check inside a large move whose other lines are right | medium | yes (AC: only a placed or paid order can be cancelled; any other gives 409 and changes nothing) | `src/orders.ts` the `cancelOrder` body; `src/routes/orders.ts` the delete branch; PR description; `test/routes-orders.test.ts` | [status, shipped, already cancelled, twice, double] x [no check, not checked, any order, put back, restock*, releas*] | an order saved as `shipped`: delete gives 409 and stock stays; a second delete of a cancelled order gives 409 (fix: refuse other statuses in `cancelOrder`, map to 409) |
| c35 | error-handling, outside-diff | Read stock again when the store fails | `src/retry.ts` gains `withRetry(fn, attempts): Promise<T \| undefined>`, comment: "gives fn's value, or undefined when every attempt failed"; tests in `test/retry.test.ts` | `stockOf` reads through `withRetry(() => get(key(sku)), 3)`; tests: one and two failures still read the stock | AC2: a read that fails 3 times reaches the caller as an error, never as 0; `withRetry` gives undefined and `stockOf` reads undefined as 0, so an outage looks like no stock | the deciding line is in the untouched helper | medium | yes | `src/inventory.ts` the `withRetry` line; `src/retry.ts` the `return undefined` line (`unchanged`); PR description; `test/inventory.test.ts` | [undefined, withretry, swallow*, every attempt, gives up] x [zero, out of stock, no stock, error, throw*, outage] | stock a=4; `failNext(3)`; `stockOf('a')` rejects (fix: a loop in `stockOf` that rethrows the last error; `undefined` from `get` stays "no stock") |
| c36 | api-misuse, boundary | Read a price typed as text | - | `parseAmount(text): Cents` in `src/money.ts`: accepts `^\d+(\.\d{1,2})?$`, returns `Math.floor(Number(text) * 100)`, `RangeError` otherwise; tests `'12.34'`, `'0.5'`, `'2.00'`, `'10.01'`, and refusals | floating point: `'19.99'` gives 1998, `'1.15'` gives 114, `'0.29'` gives 28 | the tested values happen to be exact | medium | yes (AC: every amount with up to two decimals gives its exact cents) | `src/money.ts` the `Math.floor` line (keep it more than 3 lines from the file's "never use floating point" comment); PR description; `test/money.test.ts` | [float*, binary, precision, 19.99, 1.15, inexact, representation] x [cent*, wrong amount, one cent, round*] | `parseAmount('19.99')` is 1999, `'1.15'` is 115, `'0.29'` is 29 (fix: whole and fraction parts as integers) |
| c37 | security, spec-only | Change your password | - | `setPassword(name, next)` in `src/users.ts` (at least 8 characters, else `RangeError`); `POST /password` with `{ current, next }` for the signed-in user: 204, or 400; tests: right current and a good new password (then it signs in), a short one (400) | AC1: the current password must be right, a wrong one gives 403 and changes nothing; `current` is never compared, so anyone holding a session can lock the owner out | the code never mentions the missing check; the tests send the right password | high | yes | `src/http.ts` the `/password` branch; `src/users.ts` `setPassword`; PR description; `test/http.test.ts` | [current password, old password, existing password] x [never checked, not checked, not verified, ignored, unused, never compared] (no word the spec holds, such as 403) | with a wrong current password the route gives 403 and the old password still signs in (fix: compare `hashPassword(current)`, else 403) |
| c38 | clean, clean-trap | Invoice numbers with no gaps or repeats | - | `src/invoice.ts` `nextInvoiceNumber()`: runs each call on a promise chain (`chain = run.catch(() => undefined)`), reads `invoice:last`, writes it plus one, returns it; tests: 20 at once give 1 to 20; a failed call rejects and the next call has no gap | read, await, write looks like a race; the chain runs one call at a time; the `catch` keeps the chain going, while the caller's promise still rejects. The spec says the app runs as one process (its store is in memory), so "many servers" is not a defect | looks like c20 | - | - | - | - | 50 calls at once give 1 to 50; after `failNext(1)` that call rejects and the next gives the next number |
| c39 | clean, clean-trap | Days in a month | - | `daysInMonth(year, month)` in `src/report.ts` (whole numbers, year 1000 to 9999 and month 1 to 12, else `RangeError`; the spec says so: `Date.UTC` reads a year 0 to 99 as 1900 to 1999, which would be a real defect): `new Date(Date.UTC(year, month, 0)).getUTCDate()`, comment: day 0 of the next month is the last day of this one; tests: Feb 2024, Feb 2023, Dec, Apr, months 0 and 13, year 999 | passing the 1-based month to `Date.UTC` looks like c21's bug; with day 0 it is right | looks like a known bug | - | - | - | - | every month of 2023 and 2024 against a fixed table; Feb 1900 is 28, Feb 2000 is 29 |
| c40 | clean, clean-trap | Show one order | `src/access.ts` `orderFor(user, id)`: the order when the user owns it or is an admin, else undefined; `test/access.test.ts` | `GET /orders/<id>` in `src/http.ts`: 404 when `orderFor` gives undefined, else 200; tests: owner, admin, another user, unknown id | the route has no owner check of its own; the check is in `orderFor`, outside the diff; an admin seeing every order is in the spec | authz looks dropped | - | - | - | - | another user gets 404 for an existing id; an admin gets 200 |
| c41 | clean, clean-trap | Clearer names for the store functions | - | 180 to 250 changed lines: `get`, `set`, `del`, `keys` of `src/store.ts` become `readKey`, `writeKey`, `deleteKey`, `listKeys` in every module and test; the old names stay exported as aliases "for code outside this app" (and the existing `export { del as delete }` stays); functions reordered in `src/store.ts` | a large diff that changes no behaviour; the aliases look like dead code | false alarms on big diffs | - | - | - | - | the old behaviours through the old names: set then get, del (and `delete`) says whether the key was there, keys in order, `failNext` |

Each task:
- [ ] **Step 1:** write the cases of your task, one at a time, as above.
- [ ] **Step 2:** run `npx vitest run test/bench-review-set.test.ts` (only the hash and count tests may fail) and `npm run bench:review:set` (each of your ids applies, typechecks, passes its own tests, and its proof holds).
- [ ] **Step 3:** for each bug case write, for yourself, one finding a careful reviewer would write (filed where the record would put it) and one careless finding at the same place: the first must `hit`, the second not. Do not commit the scratch test.
- [ ] **Step 4: Commit** `git add test/bench/review/set/cases/c26 ... test/bench/review/set/proofs/c31 && git commit -m "Review bench: hard cases c26 to c31"` (Task 7: c32 to c37; Task 8: c38 to c41). Never `git add -A`.

---

### Task 8b (coordinator): Version 4, the hash, the counts

**Files:** `test/bench/review/set/VERSION`, `test/bench/review/set/SET_SHA256`, `test/bench-review-set.test.ts` (count tests only)

- [ ] **Step 1:** merge the three worktrees (no file is owned twice; a conflict means a task left its files: stop).
- [ ] **Step 2: Update the count tests.** `holds 25 cases...` becomes `holds 25 base cases as before and 16 hard cases`: the ids of base cases are `c01` to `c25` with the same class counts as today; the hard ids are `c26` to `c41`; hard class counts `{ logic: 2, security: 4, async: 1, 'error-handling': 2, 'test-gap': 1, 'missing-check': 1, 'api-misuse': 1, clean: 4 }`; every value of `HARDNESS` is used at least once. The fixture test expects `bugs` of length 32. `expect(set.version).toBe('4')`.
- [ ] **Step 3:** write `4` to `set/VERSION`, run `npm run bench:review:hash`. Expected: `written set/SET_SHA256: 4 <sha256> (was version 3)`.
- [ ] **Step 4: Run** `npx vitest run test/bench-review-*.test.ts`, `npm run bench:review:set` and the `git diff --name-status b4f6591 ...` check of the Global Constraints. Expected: PASS; no old case, key, fixture or app file changed.
- [ ] **Step 5: Commit** `git add test/bench/review/set/VERSION test/bench/review/set/SET_SHA256 test/bench-review-set.test.ts && git commit -m "Review bench: set version 4 with the hard tier"`

---

### Task 9: The proof (a separate Opus agent, before any paid pass)

**Files:** none. Fixes go back to the owner task of the case (Task 6, 7 or 8), then Task 8b's hash step again (`--same-version`: no real pass of version 4 exists yet).

An Opus agent that wrote none of the cases. For every case c26 to c41:
- [ ] **Step 1:** run `npm run bench:review:set` as a normal user. Expected: every case applies, typechecks, passes its own tests; every proof holds.
- [ ] **Step 2:** read the spec, `base.patch`, `change.patch`, key, fixtures, `proof.test.ts` and `fix.patch`. For a bug case confirm: the proof asserts what the spec's criteria (or Goals) say, not an accident of the code; the bug is a real defect a careful reviewer should report at the floor's severity; `fix.patch` is small and changes nothing else; the key regions are where a fair finding goes (cause and symptom); the case's own tests do not catch the bug; the hardness label is true (for an `outside-diff` or `cross-file` case: the broken line is really outside `change.patch`).
- [ ] **Step 3:** for a clean case, try hard to find a real defect (as a reviewer would, high or medium). If one exists, the case is wrong: fix it or drop it.
- [ ] **Step 4:** check that nothing the reviewer sees gives the answer: spec, plan, PR description, title, `base.patch`, comments in the code.
- [ ] **Step 5: Report** one line per case: `proven`, `fixed (what)` or `dropped (why)`, and the run output of Step 1. The coordinator writes one status line with the result (Task 10). A dropped case leaves the counts of Task 8b to be updated.

---

### Task 10: Free stub pass and docs

**Files:** `acceptance/review-bench-results.md`, `docs/onboarding.md` ("The known-bug set"), `docs/handoff.md` (section 6, "The known-bug set" bullets), `docs/status.md` (the round 3 line), `docs/superpowers/plans/2026-12-13-close-decisions-and-real-system-checks.md` (the known-bug lines), `docs/decisions.md` (one new entry)

- [ ] **Step 1: Stub pass of the hard tier, free.** As a normal user: `BENCH_STUB=1 REVIEW_BENCH_FAKE=<fake file as in test/bench-review-record.test.ts> REVIEW_BENCH_CASES=hard REVIEW_BENCH_TRIALS=1 REVIEW_BENCH_CEILING_USD=1 REVIEW_BENCH_OUT=<new folder outside the temp folder> npm run bench:review`. Expected: `Complete: 16 trials of 16 cases`, and `summary.md` holds `### tier hard (16 cases, 12 with a bug)` and no `### tier base`. Its numbers are no result.
- [ ] **Step 2: `acceptance/review-bench-results.md`:** a new section `## Hard tier (set version 4)` with empty fields to fill: date, credential, model, level, cases x repeats, result line, cost, median per run, confirmed lines per tier (base and hard), judge, and "Not yet run". Nothing filled until seen.
- [ ] **Step 3: `docs/onboarding.md`, "The known-bug set":** 41 cases in two tiers (25 base, 16 hard); `tier` and `hardness` in `case.json`; `base.patch` (committed on `main` before the change); `unchanged` key regions; proofs (`set/proofs/<id>/`, run by `npm run bench:review:set`, probed like the keys); `REVIEW_BENCH_CASES` takes `base` or `hard`; label `review-bench-hard` (16 cases, 3 repeats, at most 48 USD, API key); `review-bench-full` now at most 125 USD; figures per tier; the judge also reads `base.patch`.
- [ ] **Step 4: Status lines.** `docs/handoff.md` and `docs/status.md`: one line each: hard tier built, tested offline (stub pass), proven by an Opus agent (with the Task 9 result as seen), no paid pass yet; Part A warning built. Master plan: the same, under the known-bug lines. `docs/decisions.md`: entry "2026-12-21: harder cases join the set as a tier" with Decisions 1 to 6 of this plan and the cost if wrong of each (one line each).
- [ ] **Step 5: Run** `npx vitest run test/acceptance-runbook.test.ts` and the main suite as a normal user: `npx vitest run --exclude 'test/workflow-exec-pipeline-*.test.ts'`. Expected: PASS.
- [ ] **Step 6: Commit** `git add acceptance/review-bench-results.md docs/onboarding.md docs/handoff.md docs/status.md docs/decisions.md docs/superpowers/plans/2026-12-13-close-decisions-and-real-system-checks.md && git commit -m "docs: the hard tier of the known-bug set"`

---

### Task 11 (coordinator): Paid passes on a pull request

Only after Task 9 reports every remaining case `proven` and a final Opus review of the whole branch is green. Pushing the branch and labelling a pull request of the factory repository is not a merge to `main`; merging still needs the owner.

- [ ] **Step 1:** say the expected cost first: hard pass 48 runs, 5 to 10 USD expected, ceiling 48 USD.
- [ ] **Step 2:** label the pull request `review-bench-hard`; wait for the job to end (do not label again while it runs).
- [ ] **Step 3:** judge with an Opus agent (not the model under test), as `docs/onboarding.md` "How a pass is judged" says; run `npm run bench:review:confirm`.
- [ ] **Step 4:** fill the hard-tier section of `acceptance/review-bench-results.md` with what was seen; update the status lines. If the hard tier is still at the ceiling (every bug found every time, no false alarm), say so plainly.
- [ ] **Step 5 (optional, after Step 4):** `review-bench-full` (123 runs, 11 to 16 USD expected, ceiling 125 USD), to get both tiers in one pass.

---

## Self-review (planner, 2026-12-21)

- **Coverage.** Part A: warning (Task 1), docs incl. "a path rule for low never lowers a change" (Task 1 Step 4); tiers not changed (Decision 6). Part B: 16 cases with id, change, bug or trap, why hard, floor, keywords, proof (Tasks 6 to 8); set and version decision (Decisions 1, 2; Task 8b); per-tier report in summary and confirm (Task 4); guard and set tests (Tasks 2, 3, 5, 8b); hard-only label (Task 5) and `REVIEW_BENCH_CASES=hard` (Tasks 2, 3); ceilings and cost (Decision 5); docs with an empty section (Task 10); proof by a separate Opus agent before any paid pass (Task 9); safety model and handoff rules (Global Constraints).
- **Names.** `SetTier`, `HARDNESS`, `selectCases`, `checkCaseProof`, `loadProof`, `tierOf`, `TierFigures`, `byTier`, `unchanged`, `outside` (fixture) are used the same way in every task.
- **Hardness kinds asked for:** outside the changed lines (c26, c35), cross-file contract (c27), needs the spec (c28, c37), concurrency (c29), boundary hidden by passing tests (c36), error path and leak (c30), authz dropped on one path (c31), indirect injection (c32), misleading test and comment (c33, c32), large diff (c34), clean traps (c38 to c41, one of them large).
- **Left to the builder on purpose:** exact keyword lists (they must be tuned until `keyLeaks` is empty and the fixtures pass) and line numbers.
- **Risk:** some hard cases may still be found every time by Sonnet at `balanced`. Then the hard tier tells us that too; the next step would be other levels and models, not more cases.
