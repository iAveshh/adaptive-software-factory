# Status app live board: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The status app shows every factory change in flight. It has two views:
- **chips:** compact rows shown in chat;
- **full board:** live counts, five figures with 14-day trends, a stage lane, rows and recently merged.

Each change has a stage timeline, and local runs show the agent's latest line live.

**Architecture:**
- **Progress file:** `factory run` writes a small progress file under the XDG state folder.
- **Status server:** reads those files on each view poll and overlays them on what it reads from GitHub.
- **Timeline builder:** a pure function that turns the commits, runs, label events and reviews already read into a five-row timeline per change.
- **Health:** gains daily trend series, a "merged without a failed run" share, recently merged, and median stage durations.
- **View (Preact):** gains a Chips screen, a Board screen and a Timeline component. Timers tick on the client.

**Tech Stack:**
- TypeScript (ESM, NodeNext), zod, vitest with jsdom for the view;
- Preact view, `@modelcontextprotocol/server` and ext-apps (versions as today);
- esbuild bundles `dist/factory-status.mjs` and `dist/factory.mjs`;
- Node 22: run `export PATH=$HOME/.local/node/bin:$PATH` first.

**Spec:** `docs/superpowers/specs/2026-12-15-live-board-design.md`. It builds on `docs/superpowers/specs/2026-12-14-status-app-design.md`. Mockups: `docs/superpowers/specs/assets/status-app/live-board.html` (option B is chips) and `tpm-board.html` (the right side is the board).

## Global Constraints

- **Agent text is for the view only.** `latestLine` must never appear in any tool's text content, and never in the `structuredContent` of `factory_overview`, `factory_in_flight`, `factory_waiting` or `factory_change`. It travels only in `factory_poll` (app-only) `structuredContent`. `factory_poll` text holds only counts. The view renders it as text, never HTML.
- **Line cleaning:** newest assistant text message, control characters stripped, first line only, capped at 160 characters.
- **Progress file:** path `<state>/factory/runs/<owner>__<repo>/<change-id>.json`, where `<state>` is `$XDG_STATE_HOME`, or `~/.local/state` when unset.
  - Contents: `{ v: 1, change, pr?, stage, startedAt, updatedAt, pid, state: 'running'|'done'|'failed', latestLine }`.
  - Written atomically (temp file and rename), at most once a second.
  - Stale when `updatedAt` is over 2 minutes old or `pid` is not alive, while `state` is `running`.
  - Kept for 24 hours after it ends, then removed.
  - Matched to pull requests by change id.
- **Stage mapping:** a finished CI run belongs to stage X if the earliest commit whose `Factory-Evidence-Changed` lists X's evidence file was committed between the run's `run_started_at` and `updated_at` plus 2 minutes.
  - A run that writes several stages' files goes to the latest of them.
  - Re-runs add spans to the same row, and the row shows the sum.
  - Evidence files: spec `spec.md`, plan `plan.md`, build `test-output.txt`, verify `review.md`, deploy `deploy.json`.
- **Timeline rows:** spec, plan, build, verify, deploy. Each row holds the agent time plus the following gate's wait:
  - spec, then spec approval;
  - plan, then plan approval;
  - verify, then review (high tier);
  - deploy, then deploy approval or a pending deployment.

  A stage the config does not need shows `not-needed`.
- **Running bars:** fill = elapsed ÷ the stage's median duration, capped at 0.9 until the stage ends. The default median is 3 minutes when there are fewer than 3 samples.
- **Toasts:** at most one at a time, lasting 2.5 s. Text: "tests passed" or "tests failed", without counts.
- **History:** fewer than 3 merged changes in the window shows "not enough history yet", with no trend line. A trend point whose window holds fewer than 3 changes is a gap (`null`).
- **Motion:** only `transform` and `opacity` are animated. Nothing animates on first paint. `prefers-reduced-motion` makes every change instant and stops the waiting stripe. The stripe cycles once every 2 s.
- **Colours:** green done, amber waiting on people (and waiting for a local run), blue agent working, red failed, grey not needed.
- **Dependencies:** no new runtime dependency. Trend lines are plain SVG.
- **Unchanged rules:**
  - the server makes only `GET` requests to GitHub;
  - the token never reaches a tool result, the view or a log;
  - buttons only open GitHub.

## Review Focus

1. **Clock skew.** A `since` or `startedAt` later than the viewer's clock shows `0s`, never a negative timer. Test in Task 7.
2. **A change with no runs and no evidence yet** (just opened). The timeline is all `todo`, current is `waiting` or `agent-ci` from the stage, and nothing throws. Test in Task 3.
3. **A progress file for a change that isn't open** (merged, or a typo'd id). It is ignored, with no row and no error. Test in Task 5.
4. **Many open changes (25).** Chips and board rows render all of them, sorted, without the board height jumping when a toast shows (the toast is absolutely positioned). Test in Task 7.
5. **A malformed or half-written progress file**, such as truncated JSON or the wrong `v`. It is skipped, and the other files are still read. Test in Task 1.

---

### Task 1: Progress file and line cleaning

**Files:**
- Create: `src/local/progress.ts`
- Test: `test/local-progress.test.ts`

**Interfaces:**
- Produces:
  - `export interface ProgressRecord { v: 1; change: string; pr?: number; stage: string; startedAt: string; updatedAt: string; pid: number; state: 'running'|'done'|'failed'; latestLine: string|null }`
  - `export function progressDir(repo: string, env?: NodeJS.ProcessEnv, home?: string): string`: `<state>/factory/runs/<owner>__<repo>`.
  - `export function cleanLine(text: string): string|null`: null when nothing printable is left.
  - `export function createProgressWriter(o: { repo: string; change: string; stage: string; pr?: number; pid?: number; now?: () => number; env?; home? }): { line(text: string): void; end(state: 'done'|'failed'): void }`: writes on create; `line` throttles to at most one write a second, always keeping the newest line; `end` writes immediately.
  - `export function readProgress(repo: string, o?: { now?: () => number; alive?: (pid: number) => boolean; env?; home? }): ProgressRecord[]`: drops stale and malformed records, and deletes files that ended over 24 hours ago.

- [ ] **Step 1: Write the failing tests.** Use a temp `XDG_STATE_HOME`:
  - `progressDir('acme/webapp', { XDG_STATE_HOME: '/s' })` is `/s/factory/runs/acme__webapp`. With no XDG variable and home `/h`, it is `/h/.local/state/factory/runs/acme__webapp`.
  - `cleanLine('\u001b[31mHello\u0007 world\nsecond line')` is `'Hello world'`.
  - `cleanLine('x'.repeat(200))` has length 160.
  - `cleanLine('\n\t ')` is `null`.
  - A writer creates `issue-19.json` with `state: 'running'` and `v: 1`.
  - Two `line()` calls within 1 s cause one write. After the clock passes 1 s, the next `line()` writes the newest text.
  - `end('done')` writes `state: 'done'`.
  - No `*.tmp` file is left after any write.
  - `readProgress`:
    - drops a `running` record with `updatedAt` 121 s old;
    - drops a record whose `alive(pid)` is false;
    - keeps a `done` record 23 h old;
    - deletes the file of a `done` record 25 h old;
    - skips a file with `{"v":2}` and a file holding `{"v":1,"change":` (truncated) while still returning a valid sibling (Review Focus 5);
    - returns `[]` when the folder doesn't exist.
- [ ] **Step 2: Run** `npx vitest run test/local-progress.test.ts`. Expected: FAIL, because the module isn't found.
- [ ] **Step 3: Implement** in `src/local/progress.ts`.
  - Validate with a zod schema (strict on `v: 1`).
  - Atomic write: `writeFileSync` to `<file>.<pid>.tmp`, then `renameSync`.
  - `alive` defaults to `process.kill(pid, 0)` in a try block.
  - Repo slug `owner/name` becomes `owner__name`; refuse slugs containing `..` or a path separator other than the one `/`.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** with `git add src/local/progress.ts test/local-progress.test.ts && git commit -m "feat: local run progress file"`.

### Task 2: Streaming agent output in local runs

**Files:**
- Modify: `src/harness/types.ts` (add an optional adapter method), `src/harness/claude-code.ts`, `src/harness/copilot.ts`
- Modify: `src/local/run.ts` (`SpawnHarness`, `spawnStreaming`, the call around line 383)
- Test: `test/harness-stream.test.ts`; update the existing claude-code headless and local-run tests that assert `--output-format json` for local runs.

**Interfaces:**
- Consumes: `cleanLine`, `createProgressWriter` (Task 1).
- Produces:
  - `HarnessAdapter.streamLine?(line: string): string | null`: given one stdout line of a local run, the assistant text it carries, or null.
  - `SpawnHarness` options gain `onLine?: (line: string) => void`.

- [ ] **Step 1: Check the real stream format once.** Run with the user's own Claude login and Haiku (expected spend under $0.01):

  ```bash
  claude -p "Reply with the word ok" --output-format stream-json --verbose --model claude-haiku-5-5 --max-turns 1 > "$SCRATCH/stream.jsonl"
  ```

  Confirm two things:
  - there is a line with `"type":"assistant"` whose `message.content[]` has `{type:"text", text}`;
  - the last line has `"type":"result"`, with `total_cost_usd` and `is_error`.

  Save a trimmed copy as the fixture `test/fixtures/claude-stream.jsonl` (no account details; keep only the type, message text and result fields).

  **If no `result` line exists, stop here.** Keep local runs on `json`, make `streamLine` absent for Claude Code, and record that in the ledger. This is the spec's fallback.
- [ ] **Step 2: Write the failing tests** in `test/harness-stream.test.ts`:
  - `claudeCode.headless('p', { cwd: '.', advisorEnabled: false, local: true }).args` contains `'stream-json'` and `'--verbose'`.
  - The same call without `local` still contains `'json'` and not `'stream-json'`. CI is unchanged.
  - `claudeCode.parseRun(fixture)` gives the fixture's `total_cost_usd` and `isError: false`.
  - `claudeCode.parseRun` of a stream with no result line gives `isError: true`.
  - `claudeCode.streamLine(<assistant line>)` is `'ok'`. `streamLine` of a tool-use line, a `system` line or a non-JSON line is `null`.
  - `copilot.streamLine` returns the text of an assistant message event per the JSONL shapes `parseJsonLines` already accepts, and `null` for anything else.
  - `opencode` has no `streamLine`.
- [ ] **Step 3: Run** `npx vitest run test/harness-stream.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement the adapter changes.**
  - In claude-code `headless`, when `opts.local`, use `'--output-format', 'stream-json', '--verbose'`.
  - `parseRun`: if stdout parses as one JSON object, behave as today. Otherwise split it into lines and use the last line whose `type` is `result` as today's object.
  - `streamLine`: join the `text` parts of an `assistant` message.
  - Copilot `streamLine`: defensive, following the UNVERIFIED JSONL note already in the file.
- [ ] **Step 5: Wire up `run.ts`.**
  - `spawnStreaming` splits stdout into lines as they arrive and calls `o.onLine` for each complete line. It still keeps the full stdout for `parseRun`.
  - When the adapter has `streamLine`, the terminal shows `cleanLine(streamLine(l))` for lines that give text, prefixed by `  › `, instead of the raw bytes. Without `streamLine`, raw output is shown as today.
  - Around the harness call, create `createProgressWriter({ repo: o.repo, change: id, stage: st.stage, pr })`:
    - feed each extracted text to `writer.line`;
    - call `writer.end('done')` when the run succeeds and is pushed, and `writer.end('failed')` on every `Stop` thrown after the harness started, including a timeout.
  - A failure to write the progress file never fails the run: catch the error and print one warning line.
- [ ] **Step 6: Run** `npx vitest run test/harness-stream.test.ts test/local-run.test.ts test/harness-claude.test.ts test/harness-copilot.test.ts` (update the local-run tests' expected args where they assert `json`). Expected: PASS.
- [ ] **Step 7: Commit** with `git commit -m "feat: local runs stream the agent's lines and write progress"`.

### Task 3: Stage timeline per change

**Files:**
- Create: `src/status-app/timeline.ts`
- Modify: `src/status-app/trailers.ts` (export `commitsListing`), `src/status-app/change.ts` (`RawRun`, `PullSummary`, `ChangeView`, `readChange`)
- Test: `test/status-app/timeline.test.ts`; update `test/status-app/change.test.ts` for the new fields.

**Interfaces:**
- Produces:
  - `export type Row = 'spec'|'plan'|'build'|'verify'|'deploy'`.
  - `export interface Span { from: string; to: string }`
  - `export interface TimelineEntry { row: Row; state: 'done'|'current'|'todo'|'not-needed'; agent: Span[]; wait: Span[]; approvedBy: string|null; local: boolean }`
  - `export interface Current { kind: 'agent-ci'|'agent-local'|'waiting'|'waiting-local'|'failed'|'done'; since: string|null }`
  - `export function commitsListing(cs: EvidenceCommit[], name: string): EvidenceCommit[]`: oldest first.
  - `export function rowOfRun(run: { from: string; to: string }, cs: EvidenceCommit[]): Row | null`: the 2-minute grace, and the latest stage wins.
  - `export function buildTimeline(i: { commits: EvidenceCommit[]; runs: RawRun[]; labelEvents: LabelEvent[]; reviews: RestReview[]; comments: RawComment[]; stage: ChangeView['stage']; status: Status; needed: Set<Row>; local: boolean; now: number }): { timeline: TimelineEntry[]; current: Current }`
  - `ChangeView` gains `timeline: TimelineEntry[]`, `current: Current` and `owner: string|null`.
  - `PullSummary` gains `labels?: { name?: string }[]` and `user?: { login?: string } | null`.
  - `RawRun` gains `run_started_at?: string`.

- [ ] **Step 1: Write the failing tests** with hand-built commits and runs:
  - A run from 10:00 to 10:05 with a commit listing `spec.md` at 10:06 maps to `spec` (inside the grace). The same commit at 10:08 maps to `null`.
  - A run whose window holds commits listing `plan.md` and then `test-output.txt` maps to `build`.
  - Two spec runs (before and after a revoke) give the `spec` row two agent spans.
  - Spec approved by `sam` (label event) gives `approvedBy: 'sam'`. The wait span runs from the `spec.md` commit time to the label time.
  - The stage is `await-plan-approval`: rows spec `done` and plan `current`, with current `{ kind: 'waiting', since: <plan.md commit time> }`.
  - A run `in_progress` gives current `agent-ci`, with `since` its `run_started_at`.
  - The `factory:local` label, an agent stage (`build`), no human run in progress and `local: true` give `waiting-local`, with `since` the previous row's last span end, or the pull request's `updated_at` when there is none.
  - `needed` without `deploy` makes the deploy row `not-needed`.
  - **Review Focus 2:** no commits, no runs, stage `intake`. Every row is `todo`, there is no throw, and current is `agent-ci` with `since: null`.
  - Owner: `issueAuthor` when known, otherwise the pull request's `user.login`.
- [ ] **Step 2: Run** `npx vitest run test/status-app/timeline.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `timeline.ts`, reusing `pair` from health (move it into `timeline.ts` and import it back in `health.ts`), plus the evidence-file map from Global Constraints.
  - Build each row's waits as health does today, adding `approvedBy`.
  - Fill `needed` in `readChange` from `requiredGates(cfg, tier)` and `cfg.deploy`.
  - `readChange` sets `timeline`, `current` and `owner`. Its existing `status` logic stays the source of `status`, and `current.kind` is derived from it plus `local`.
- [ ] **Step 4: Run** `npx vitest run test/status-app`. Expected: PASS.
- [ ] **Step 5: Commit** with `git commit -m "feat: stage timeline for each factory change"`.

### Task 4: Health trends, first pass, recently merged, stage medians

**Files:**
- Modify: `src/status-app/health.ts`
- Test: `test/status-app/health.test.ts`

**Interfaces:**
- Consumes: `rowOfRun`, `Row` (Task 3).
- Produces:
  - `ClosedChange` gains `title: string`, `failedRun: boolean` and `stageMs: Partial<Record<Row, number[]>>` (agent durations per row).
  - `Health` gains:
    - `cleanShare: number|null` (merged without a failed run);
    - `trends: { merged: (number|null)[]; leadMs: (number|null)[]; waitingShare: (number|null)[]; cleanShare: (number|null)[]; spend: (number|null)[] }`, each with 14 points, oldest first, with the last point equal to today's value;
    - `prior: { leadMs: number|null; waitingShare: number|null; cleanShare: number|null }`, the values 14 days ago, for the change badges;
    - `recent: { pr: number; title: string; leadMs: number }[]`: merged in the last 7 days, newest first, at most 8;
    - `medianStageMs: Record<Row, number>`: default `180_000` when fewer than 3 samples.
  - `attention` stays for the text answers.

- [ ] **Step 1: Write the failing tests:**
  - With 5 merged changes, one of which had a failed run, `cleanShare` is `0.8`.
  - `trends.merged.length` is `14`, and its last value equals `merged`.
  - A day whose trailing window holds 2 merged changes gives `leadMs[i] === null`.
  - `spend` is cumulative within the window and ends at `costTotal`.
  - `recent` holds only merges in the last 7 days, newest first, capped at 8.
  - `medianStageMs.build` is the median of the samples when there are 3 or more, otherwise `180000`.
  - Fewer than 3 merged in the window: `enoughHistory` is false and every trend is all `null`.
- [ ] **Step 2: Run** `npx vitest run test/status-app/health.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `readOne` already has the runs and commits. Set `failedRun` (any completed run with conclusion `failure` started by a person), `stageMs` via `rowOfRun`, and `title`.
  - `computeHealth` computes each trend point `i` (day `now - (13-i)·DAY`) by running today's figure logic over the window ending that day.
- [ ] **Step 4: Run** `npx vitest run test/status-app`. Expected: PASS.
- [ ] **Step 5: Commit** with `git commit -m "feat: health trends, merged-without-failure share, recently merged"`.

### Task 5: Store overlay, `factory_in_flight` tool, and keeping agent text out of model output

**Files:**
- Modify: `src/status-app/store.ts`, `src/status-app/server.ts`, `src/status-app/text.ts`, `src/status-app/waiting.ts`
- Test: `test/status-app/store.test.ts`, `test/status-app/server.test.ts`, `test/status-app/text.test.ts`

**Interfaces:**
- Consumes: `readProgress`, `ProgressRecord` (Task 1); `ChangeView.current` and `timeline` (Task 3); `Health` additions (Task 4).
- Produces:
  - `StoreDeps` gains `readProgress: (repo: string) => ProgressRecord[]`.
  - `export function withLocal(v: ChangeView, r: ProgressRecord | undefined): ChangeView`. A `running` record turns `current` into `{ kind: 'agent-local', since: r.startedAt }` and marks the current row `local: true`. A `done` record gives that row an agent span `startedAt → updatedAt`. Otherwise `v` is unchanged.
  - `PollResult` gains `lines: Record<number, string>`: PR number to latest line, only for running local records with a line.
  - `export function inFlightOrder(open: ChangeView[], login: string, reviewers: string[], now: number): { v: ChangeView; mine: boolean }[]`: yours and needing you first, then other waiting or failed changes (longest first), then working changes (longest-running first).
  - New tool `factory_in_flight` (model and app), returning `{ screen: 'in-flight', list, snapshot: {repo, login, updatedAt, paused, error}, cursor }`.
  - `factory_overview` returns `{ screen: 'board', snapshot, cursor }`.
  - `factory_waiting` returns `screen: 'waiting'` as today. The view renders it as chips.

- [ ] **Step 1: Write the failing tests:**
  - `withLocal` with a running record changes `current.kind` to `'agent-local'`.
  - A stale record never reaches `withLocal`, because `readProgress` already dropped it (stub the dependency).
  - **Review Focus 3:** a record for `issue-99` when no open change has that id: no row, no error, and `lines` is `{}`.
  - Poll: a progress record's `latestLine` changing between two polls bumps the cursor and returns the change in `changed` and its text in `lines`.
  - `inFlightOrder` sorts `[working 10m, waiting 2h (not mine), failed, waiting 5m (mine)]` as `mine-waiting, waiting 2h, failed, working`.
  - **Leak test.** Seed a progress record with `latestLine: 'SECRET-LINE-7f3a'`, then call each of `factory_overview`, `factory_in_flight`, `factory_waiting`, `factory_change` and `factory_poll`. Assert that `JSON.stringify(result.content)` never contains `SECRET-LINE-7f3a`. For all but `factory_poll`, also assert that `JSON.stringify(result.structuredContent)` doesn't contain it. For `factory_poll`, assert that `structuredContent.lines` does contain it.
  - `overviewText` lists the five figures, then one line per open change. `inFlightText` gives one line per change in `inFlightOrder`.
- [ ] **Step 2: Run** `npx vitest run test/status-app/store.test.ts test/status-app/server.test.ts test/status-app/text.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The store calls `deps.readProgress(repo)` on each `poll` (not only on the 15 s tick).
  - It applies `withLocal` to each open view by `id`.
  - It compares the overlaid view with the last one sent (JSON equality) to decide whether to bump the version.
  - It keeps the lines in a map that is never placed on `ChangeView` or `Snapshot`.
- [ ] **Step 4: Run** `npx vitest run test/status-app`. Expected: PASS.
- [ ] **Step 5: Commit** with `git commit -m "feat: in-flight tool, local progress overlay, agent lines only in the view poll"`.

### Task 6: Board and chips screens

**Files:**
- Create: `src/status-app/view/board.tsx` (Board, Kpi, Spark, Lane, Rows, Recent), `src/status-app/view/chips.tsx` (Chips, Chip), `src/status-app/view/timeline.tsx` (Timeline)
- Modify: `src/status-app/view/main.tsx` (`Model.screen` gains `'board'|'in-flight'`; `Model` gains `lines: ReadonlyMap<number,string>`, `open: number|null`, `toasts`), `src/status-app/view/theme.css`, `src/status-app/view/screens.tsx` (remove `Overview`, `Figures`, `SplitRow`, `AttentionItem` once Board replaces them)
- Test: `test/status-app/view.test.tsx`, `test/status-app/view-fixtures.ts`

**Interfaces:**
- Consumes:
  - `TimelineEntry` and `Current` (Task 3);
  - `Health.trends`, `prior`, `recent`, `medianStageMs`, `cleanShare` (Task 4);
  - `PollResult.lines` and the `in-flight` and `board` screens (Task 5).
- Produces:
  - `export function rowStatus(v: ChangeView): { text: string; tone: 'b'|'y'|'r'|'g'|'m' }`. Texts:
    - `'<stage> · agent'` for agent-ci and agent-local;
    - `'waiting on <gate> approval'`, `'waiting on review'` or `'waiting on deploy approval'`;
    - `'waiting for a local run'`;
    - `'<stage> failed'`.

    The timer is rendered separately.
  - `export function barFill(elapsedMs: number, medianMs: number): number`: capped at 0.9.

- [ ] **Step 1: Write the failing tests** (jsdom; extend the fixtures with timelines):
  - Board order:
    - the header shows `3 working`, `2 waiting on people` and `1 failed` for the fixture;
    - five `.kpi` tiles appear, in the order merged, ticket → merge, waiting on people, merged without a failed run, spend;
    - each tile has an SVG path when `enoughHistory`, and the text "not enough history yet" when not;
    - the lane has five columns, with each open PR's chip in the column of its current row;
    - rows are sorted waiting, then failed, then working, and each row shows `@<owner>`;
    - recently merged lists `recent`.
  - Chips: one `.chip` per change in list order. Clicking one shows a `.timeline` with five rows. Clicking again hides it.
  - Timeline:
    - a done row shows its summed agent time and `approvedBy`;
    - the current row of a running stage shows the `lines` text for that PR, as text: a line `<b>x</b>` renders literally, with no `<b>` element;
    - a `not-needed` row shows "not needed".
  - `rowStatus` for a `waiting-local` change is `{ text: 'waiting for a local run', tone: 'y' }`.
  - `barFill(60_000, 180_000)` is about 0.333, and `barFill(1e9, 180_000)` is `0.9`.
  - The waiting screen renders chips filtered to waiting changes.
- [ ] **Step 2: Run** `npx vitest run test/status-app/view.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement the screens** following the mockups' layout.
  - Use the existing Dense theme variables and status colours. Add amber for `waiting-local` and grey for `not-needed`.
  - Spark is plain SVG, as in `tpm-board.html`: line, area at 12% opacity, and an end dot. Gaps (`null`) break the line.
  - Change badges compare today's value with `prior`, coloured green when better (more merged, a lower lead, less waiting, a higher clean share). Spend gets no colour.
  - The board's "open full board" link from chips switches `Model.screen` to `'board'` in place.
- [ ] **Step 4: Run** `npx vitest run test/status-app`. Expected: PASS.
- [ ] **Step 5: Commit** with `git commit -m "feat: board and chips screens with stage timelines"`.

### Task 7: Live motion: ticking timers, growing bars, toasts

**Files:**
- Create: `src/status-app/view/live.ts` (`useNow`, `toastsFrom`)
- Modify: `src/status-app/view/main.tsx`, `src/status-app/view/motion.ts`, `src/status-app/view/board.tsx`, `chips.tsx`, `timeline.tsx`, `theme.css`
- Test: `test/status-app/motion.test.tsx`, `test/status-app/view.test.tsx`

**Interfaces:**
- Consumes: `barFill`, `rowStatus` (Task 6).
- Produces:
  - `export function elapsed(since: string|null, now: number): number|null`: `null` for a null or unparsable time, never negative (Review Focus 1).
  - `export function toastsFrom(prev: ReadonlyMap<number, ChangeView>, changed: ChangeView[], removed: number[]): string[]` (a removed PR gives the merged toast). Texts:
    - `'#<pr> <row> done · tests passed'` or `'… tests failed'`, when tests are known and the row is build, otherwise `'#<pr> <row> done'`;
    - `'#<pr> waiting on you'` when a change moves to waiting and is yours;
    - `'#<pr> failed'`;
    - `'#<pr> merged'`.

- [ ] **Step 1: Write the failing tests** (fake timers):
  - A running row's timer text goes from `0m00s` to `0m03s` after `vi.advanceTimersByTime(3000)`, with no poll.
  - **Review Focus 1:** `since` 30 s in the future renders `0m00s`.
  - `toastsFrom` gives `'#20 build done · tests passed'` when #20 moves from build current to verify current with `tests: 'passed'`.
  - Only one `.toast` is in the DOM at a time. It is gone after 2500 ms, and a second toast queued behind it then shows.
  - With `matchMedia('(prefers-reduced-motion: reduce)')` returning true, no element has an animation or transition style applied by motion.ts, and the waiting stripe has the `no-motion` class.
  - First render: no toast, and no animation class on any row.
  - **Review Focus 4:** with 25 open changes, every chip renders, and the card's height is unchanged before and during a toast (the toast is `position: absolute`).
- [ ] **Step 2: Run** `npx vitest run test/status-app/motion.test.tsx test/status-app/view.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `useNow(1000)` gives one interval per mounted card, not one per row.
  - Running bars use `transform: scaleX(barFill(…))`.
  - Rows re-sort with the existing FLIP helper in `motion.ts`.
  - Toasts come from each poll's `changed` list via `toastsFrom`.
  - The waiting stripe is a CSS animation with a 2 s cycle, disabled by the `no-motion` class and by the `prefers-reduced-motion` media query.
- [ ] **Step 4: Run** `npx vitest run test/status-app`. Expected: PASS.
- [ ] **Step 5: Commit** with `git commit -m "feat: live timers, growing bars and toasts on the board"`.

### Task 8: Bundle, docs, acceptance rows, progress

**Files:**
- Modify:
  - `docs/status-app.md`;
  - `docs/cli.md` (the `factory run` progress file and terminal lines);
  - `acceptance/status-app.md` (new empty rows);
  - `docs/status.md` and `docs/superpowers/plans/2026-12-13-close-decisions-and-real-system-checks.md` (progress);
  - `docs/superpowers/specs/2026-12-15-live-board-design.md` (status line).
- Test: `test/status-app/bundle.test.ts`

- [ ] **Step 1: Bundle test.** Extend `bundle.test.ts` to assert two things:
  - the built `dist/factory-status.mjs` registers `factory_in_flight`;
  - the view HTML contains the class names `board` and `chip`.

  Run `npm run bundle && npx vitest run test/status-app/bundle.test.ts`. Expected: PASS.
- [ ] **Step 2: Docs.**
  - Describe the three model tools (`factory_overview` is the board, `factory_in_flight` is the chips, `factory_waiting` is the waiting chips).
  - Explain that agent lines are live for local runs only, and never reach the model.
  - Give the progress file location, and how to clear it (delete the folder).
- [ ] **Step 3: Acceptance rows** in `acceptance/status-app.md`, left empty:
  - chips render in the Claude Code tab;
  - the full board renders;
  - a CI change's timer runs live;
  - a local run shows its latest line within about 5 s;
  - a merge moves to recently merged.
- [ ] **Step 4: Full check.** Run `npx tsc --noEmit && npx vitest run && npm run bundle && npm run check:third-party`. Expected: all pass.
- [ ] **Step 5: Progress docs.**
  - `docs/status.md` "What is built" gains: live board (offline only).
  - Plan Status gets a row: live board built, not yet seen on a real host.
  - The spec status becomes "approved; built on a branch, not yet seen on a real host".
- [ ] **Step 6: Commit** with `git commit -m "docs: live board, acceptance rows, progress"`.
