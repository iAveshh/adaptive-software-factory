# Merge Line Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** After a person comments `/zforge merge` on finished changes, zforge lands them one after another, each tested together with everything before it, and the builder solves text conflicts.

**Architecture:** All rules live in new TypeScript under `src/line/` (pure functions plus one step function with injected GitHub and Git). A trusted workflow job `line` calls `zforge line step`; it alone writes the schedule in `refs/zforge/line`, merges, and dispatches the next turn. The run job's loop gets a small addition: with a turn it merges the default branch in, also after verification, and runs a stage `resolve` on text conflicts.

**Tech Stack:** TypeScript (ESM, Node 22), zod, vitest, bash inside `src/ci/script.ts`, Git 2.38+ plumbing, `gh api` (REST).

**Spec:** `docs/superpowers/specs/2026-12-24-merge-line-design.md`. Read it first; it wins over this plan.

## Global Constraints

- The agent is untrusted. Bot comments, commit trailers and `refs/zforge/line` never give permission.
- zforge never rebases and never pushes to the default branch by Git. The merge goes through GitHub's API with `sha`.
- Every read that fails means "no merge", never "go on".
- Comments zforge posts carry zforge text only: numbers, matched logins (`LOGIN_RE`), commit ids, and file names only in a fence (`fenced`/`fileList` of `src/git/branch-update.ts`). Each once, by a marker.
- The rendered workflow stays under 460,000 bytes in every render the tests make. Do not raise the limit. Put logic in the CLI, not in the shell.
- With `mergeLine.enabled: false` the render has no `line` job, no `closed` trigger and no `turn` input.
- No new dependency. Match the style of the file you edit: comments state the reason, not the history.
- Pinned hashes in `test/workflow.test.ts` are re-rendered only after reading the diff of the render.
- Test commands: single files only, `npx vitest run <file>`. Run as the user `tester` when a test needs a non-root user.
- Simple, short English in every text a person reads.

## Review Focus

- A person writes `/zforge merge` twice, or `off` and again `merge`: the newest decides, each gets one answer.
- A pull request is closed, or merged by hand, while it has the turn: the next change starts.
- The default branch moves between the end of the turn and the merge: the change goes round again and is not merged on old results.
- More than 100 comments or activity entries: every page is read, and a page that fails means "does not count".
- A conflicting file that itself contains lines like `=======` or `<<<<<<<` (docs, fixtures): not taken for an unsolved conflict.

---

### Task 1: The rules (no workflow yet)

**Files:**
- Create: `src/line/request.ts`, `src/line/state.ts`, `src/line/scope.ts`
- Modify: `src/github/command.ts` (parser, help), `src/github/client.ts`, `src/config/schema.ts`, `src/settings/catalog.ts`, `src/git/branch-update.ts`
- Test: `test/line-rules.test.ts`, `test/command.test.ts`, `test/branch-update.test.ts`, `test/github.test.ts`, `test/config.test.ts`

**Interfaces (produces):**

```ts
// command.ts: CommandKind gains 'merge' | 'merge-off'. classifyComment returns them (denied without write access).
// client.ts (REST, all pages):
interface BranchPush { actor: string | null; at: string; before: string; after: string }
branchActivity(branch: string): Promise<BranchPush[]>;        // GET repos/{r}/activity?ref=refs/heads/<branch>&per_page=100, Link/cursor pages, newest first
mergeMethods(): Promise<{ merge: boolean; squash: boolean; rebase: boolean }>;
mergePull(pr: number, o: { sha: string; method: 'merge' | 'squash' | 'rebase' }): Promise<{ merged: true; sha: string } | { merged: false; reason: string }>; // reason: GitHub's message, one line, max 300 characters, scrubbed
// schema.ts
mergeLine: { enabled: boolean }                                // default true

// line/request.ts
type RequestState = { counts: true; id: number; login: string; at: string; codeAt: string }   // codeAt: the branch tip when the comment was written
  | { counts: false; why: 'none' | 'off' | 'edited' | 'fix-after' | 'pushed-after' | 'unreadable'; id?: number };
requestOf(o: { comments: IssueComment[]; pushes: BranchPush[]; isPerson: (l: string) => Promise<boolean>; sameTree: (a: string, b: string) => Promise<boolean>; tip: string }): Promise<RequestState>;

// line/state.ts
interface LineState { turn: { change: string; request: number; since: string; token: string } | null; entries: Record<string, { request: number; state: 'queued' | 'held' }> }
parseLine(text: string | null): { state: LineState; bad: boolean };
nextInLine(s: LineState): string | null;                       // no turn: queued with the lowest request id (comment ids grow with time)
turnLost(s: LineState, now: Date): boolean;                    // older than 6 h, or an unreadable time

// line/scope.ts
turnScope(git: RunGit, o: { codeAt: string; base: string; tip: string; changeId: string; protectedPaths: readonly string[] }): Promise<{ ok: true; solved: string[] } | { ok: false; extra: string[] }>;

// branch-update.ts: BaseFacts gains `kinds: Record<string, string[]>` (path to the conflict types merge-tree names) and
solvable(git: RunGit, f: BaseFacts, protectedPaths: readonly string[]): Promise<boolean>;
```

Decisions: `codeAt` is the `after` of the newest push at or before the comment's time; none found or same second: does not count (`unreadable`). The tip must equal the newest push's `after`, else `unreadable`. The workflow's bot is `github-actions[bot]` (`WORKFLOW_BOT`). `turnScope` computes `git merge-tree --write-tree` of `codeAt` and `base` and compares trees with `diff --name-only -z --no-renames`, leaving out `zforge-evidence/<change>/`; protected paths must equal `base`'s. `solvable`: every conflict is only `CONFLICT (contents)` or `CONFLICT (add/add)`, at most 20 files, no protected path, none under `.github/workflows/` or `zforge-evidence/`, both sides text (no NUL in the first 8,000 bytes) and regular files.

- [x] Write the failing tests. Names and expectations:
  - `parseCommand('/zforge merge')` is `{kind:'merge',text:''}`; `'/zforge merge off'` is `{kind:'merge-off',text:''}`; `'/zforge merge now'` and `'/zforge Merge'` are `unknown`; `COMMANDS_HELP` names both.
  - `requestOf`: counts for a person's unedited comment with only bot pushes after it; `off` after `merge` gives `off`; `merge` after `off` counts; edited gives `edited`; a bot's or a no-write person's comment gives `none`; `/zforge fix` after gives `fix-after`; a person's push after gives `pushed-after`; the same push with an equal tree counts; `actor: null` gives `pushed-after`; a tip that is not the newest push gives `unreadable`; a push in the same second as the comment gives `unreadable`.
  - `parseLine`: null gives an empty state and `bad: false`; `'{'`, a wrong type or a change id outside the id pattern gives empty and `bad: true`. `nextInLine` skips `held`, and gives null while there is a turn. `turnLost` at 6 h and 1 s true, at 5 h 59 min false.
  - `turnScope` on real temporary repositories: clean merge with only evidence commits on top is ok with `solved: []`; a solved conflict file is ok with `solved: ['page.txt']`; one more changed file gives `extra: ['other.txt']`; a branch that solved a conflict against an older default branch tip and then merged a newer one is ok; a change to a protected path is not ok.
  - `solvable`: contents and add/add true; modify/delete, binary, a protected path, 21 files false. `branchActivity` reads two pages; a failing second page rejects.
- [x] Run them, see them fail for the missing names.
- [x] Implement. Run `npx vitest run test/line-rules.test.ts test/command.test.ts test/branch-update.test.ts test/github.test.ts test/config.test.ts test/settings.test.ts` and `npm run typecheck`: all pass.
- [x] Commit `Merge line: the rules`.

### Task 2: `zforge line step` and `zforge line wanted`

**Files:** Create `src/line/step.ts`, `src/line/store.ts`, `src/line/comments.ts`, `src/cli/line.ts`; modify `src/cli/subcommands.ts`, `src/cli/main.ts`; test `test/line-step.test.ts`.

**Interfaces:**
- Consumes: everything Task 1 produces.
- Produces:

```ts
// step.ts
interface RunEnd { change: string; token: string; outcome: 'success' | 'failure' | 'cancelled'; stage: string; tip: string; base: string; restarted: boolean; command: boolean }
interface LineDeps { gh: LineClient; git: RunGit; store: LineStore; dispatch(change: string, token: string): Promise<boolean>; token(): string; now(): Date }
lineStep(d: LineDeps, o: { run: RunEnd | null; defaultBranch: string; protectedPaths: readonly string[] }): Promise<string[]>;  // what it did, for the log
// store.ts: refs/zforge/line in a fresh repository; save pushes with a lease on the commit it read
interface LineStore { load(): Promise<{ state: LineState; at: string | null }>; save(s: LineState, at: string | null): Promise<boolean> }
```

CLI: `line step --repo R --default-branch B --git-dir D --protected-file F --config C [--change id --token t --outcome o --stage s --tip sha --base sha --restarted yes|no --command yes|no]`; `line wanted --repo R --pr n --change id --token t --git-dir D --config C` prints `turn <request id>`, `queue <request id>` or `no <why>`. `turn` only when the state's turn has this change and token and the request counts.

The order is the five numbered points of design part 4. A lost lease on save: read again and redo the step, at most 3 times, then fail (a merge already done is found by reading the pull request's state). A merge is tried only after the state that holds it is saved.

- [x] Write the failing tests against fakes (in-memory GitHub and store, real Git for tips). One test per line:
  - two finished changes, nobody has the turn, the first is current: it is merged with `sha` equal to the tip, the second gets the turn and one dispatch.
  - a run of the turn's change with another token does not end the turn; a restarted run keeps it.
  - outcome `failure`, `cancelled`, or stage `await-decision`: `held`, the turn is free, one comment, the next change is dispatched. The held one is not picked again; after its next `done` it is `queued` and comes before a younger request.
  - the base moved: not merged, `queued`, gets the next turn. The head is not the tip: not merged.
  - `turnScope` not ok: not merged, `held`, the comment fences the files and asks for `/zforge merge` again.
  - GitHub refuses (405 with a message): `held`, the comment holds the message with `@` made inert.
  - the pull request of the turn is closed: the turn is free and the next starts. `off` while it has the turn: not merged, entry gone.
  - a merge command on a change not at `done`: one comment with the stage, no entry. Its place is told once per command.
  - a dispatch that fails: the turn is free and the entry still `queued`. A turn older than 6 h is freed.
  - merge method: merge commit when allowed, else squash, else rebase.
  - somebody merged in the same second (the merge's first parent, or the parent of the squash commit, is not the tested base): one comment says so.
- [x] Run, see them fail. Implement. Run `npx vitest run test/line-step.test.ts test/cli.test.ts` and the type check: pass.
- [x] Commit `Merge line: the step`.

### Task 3: The workflow, without conflicts

**Files:** Modify `src/ci/workflow.ts`, `src/ci/script.ts`, `src/cli/update.ts`, `src/git/branch-update.ts` (`updateReason` gains the reason `turn`), `src/cli/review.ts` (restart passes `turn` on, prints `restarted`), `src/review/restart.ts`; `test/helpers/workflow-exec-pipeline.ts` (fake `gh`: activity, merge, dispatch, repository settings; a second change); test `test/workflow-exec-pipeline-line-*.test.ts`, `test/workflow.test.ts`.

**Interfaces:** Consumes `line step`, `line wanted`. Produces run job outputs `line` (`done` | `turn` | `command`), `line_stage`, `line_tip`, `line_base`, `turn`; restart job output `restarted`; job `line`; workflow input `turn` (matched against `^[0-9a-f]{32}$`).

Decisions:
- `hasDispatch` is also true with the line on. `pull_request` types gain `closed`; `gate` and `run` never act on it.
- `line` job: `needs: [gate, run, deploy, restart]` (those that exist), `always()`, and one of: closed pull request of this repository; `github.event.inputs.turn != ''`; `needs.run.outputs.line != ''`. It checks out the default branch only, then the config step, then one trusted step. `health` gains the same step for the weekly sweep (own job `line-sweep` if permissions need it; `health` keeps `contents: read`).
- `/zforge merge` and `/zforge merge off` runs act only at `done`, else they end before any agent, update or push.
- Without a merge request on the change, a run gives no `line` output, so no extra job runs.
- `ZFORGE_JOB_NAMES` gains the new job names. A dispatched turn is not counted as an AI review restart.

- [x] Write the failing pipeline tests: (a) two changes to different files both finished, `/zforge merge` on both: both land, and the trusted test run of the second saw the first one's file; (b) the second makes the tests fail only together with the first: it does not land, one comment, a third change lands; (c) a person's push during the turn: not merged, told once; (d) `/zforge merge` at `await-plan-approval` runs no agent and answers once; (e) the turn's run dies (stub agent kills the job): the next change gets its turn; (f) high tier: after the turn the old approval does not count and the change waits at `await-review`; (g) nothing is deployed twice.
- [x] Write the failing render tests: line off leaves none of the parts; line on: only the `line` jobs have `actions: write` besides `restart` and `deploy`'s read; no agent secret in it.
- [x] Run, see them fail. Implement. Run the two files plus `test/workflow-exec-ai-review.test.ts`, `test/review-restart.test.ts`, `test/conformance.test.ts` and the type check: pass.
- [x] Commit `Merge line: turns in the workflow`.

### Task 4: The builder solves text conflicts

**Files:** Modify `src/git/branch-update.ts` (`markerMerge`, `unsolved`), `src/cli/update.ts` (`update resolve-check`), `src/gates/gates.ts` (`STAGES` gains `resolve`, never returned by `nextStage`), `src/ci/script.ts`, `src/config/schema.ts` if stages have settings, `core/skills/zforge-build/SKILL.md`, the verify and review skills; tests `test/branch-update.test.ts`, `test/workflow-exec-pipeline-line-*.test.ts`.

**Interfaces (produces):**

```ts
markerMerge(git: RunGit, o: { f: BaseFacts; tip: string; base: string; changeId: string; defaultBranch: string }): Promise<string>;  // commit whose tree is merge-tree's, markers included; parents tip, base
unsolved(git: RunGit, o: { marker: string; result: string; files: string[] }): Promise<string[]>;                                  // files where the exact marker lines the merge wrote are still there
resolveProblem(git: RunGit, o: { marker: string; tip: string; base: string; result: string; files: string[]; changeId: string }): Promise<string | null>;
```

Decisions: marker labels are unique per merge (`<<<<<<< zforge/<id> <tip>` and `>>>>>>> <default> <base>`), so `unsolved` looks for exactly those lines. The marker commit is fetched into the workspace and never pushed by zforge. `update plan --turn` prints `resolve <commit>`; the loop runs `run_harness resolve zforge-build` once per job with `zforge-work/conflicts.md`. On a problem: `rewind` to the tip before the run when something was pushed, then the conflict comment, then end the turn. The run is recorded in `cost.json` as `resolve`.

- [x] Write the failing tests. Unit: `unsolved` finds a left block and ignores a document that has `=======` and `<<<<<<< HEAD` lines of its own; `resolveProblem` names a result without the base as parent, another changed file, and is null for a good one. Pipeline: (h) two changes on the same line both land and the final file has both; (i) an agent that pushes the markers: the remote branch is at its old tip, a comment names the file, the next change goes on; (j) an agent that changes another file too: same; (k) an agent that fails without a push: the branch is untouched and the spend is recorded; (l) a binary conflict: no agent run.
- [x] Run, see them fail. Implement. Run both files and `test/skills-lint.test.ts`, `test/gates.test.ts`, `test/spend.test.ts`, the type check: pass.
- [x] Commit `Merge line: the builder solves text conflicts`.

### Task 5: Texts, warnings and records

**Files:** `src/github/gate.ts` (review-ready at `done` names `/zforge merge` when the line is on), `src/member/check.ts` (warns about workflows that start on a push to the default branch; its advice "merge it, do not update it" fits the line), `docs/daily-use.md`, `docs/how-it-works.md`, `docs/settings.md`, `docs/workflow.md`, `docs/troubleshooting.md`, `docs/security.md`, `docs/decisions.md`, `docs/handoff.md`, `docs/status.md`, `docs/cli.md`, `CHANGELOG.md` (`## Unreleased`), `acceptance/merge-line.md`, the master plan; tests that pin those texts.

- [x] Failing tests: the ready comment with the line on names the command and with it off does not; the check warns for `on: push` without branches, with the default branch, and with a pattern that matches it, and is silent for `on: push: tags`.
- [x] Implement, write the docs. "It never merges" and "zforge never merges" change everywhere (`grep -rn "never merges" docs README.md src core`). `docs/decisions.md` records the owner's choice of 2026-12-24 with its cost. `acceptance/merge-line.md` has one row for each pipeline test and the three things to confirm on real GitHub, results empty.
- [x] Run the touched test files and the type check. Commit `Merge line: docs, warning and acceptance page`.

### Final check

- [x] `npm run typecheck`, the whole suite and the pipeline tests, as `tester`, output saved to a file.
- [x] A reviewer who built nothing reads the whole branch against the design.
