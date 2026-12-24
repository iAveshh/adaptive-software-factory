# Status card with spend Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The status card shows spend per pull request and per agent, and can be filtered, searched and sorted.

**Architecture:** The server adds merged changes with their spend to `zforge_poll`. Pure functions (`src/evidence/spend.ts`, `src/status-app/view/controls.ts`) add up, filter and sort. The board becomes counts, three tabs and rows that open; tab and filter state is local to `Board`.

**Tech Stack:** TypeScript, Preact 11, vitest with jsdom, esbuild.

**Spec:** `docs/superpowers/specs/2026-12-24-status-card-spend-design.md`, and its draft `docs/superpowers/specs/assets/status-app/spend-console.html` for layout, spacing and colours.

## Global Constraints

- The app is read-only; no new GitHub request beyond what `readOne` already reads. No new dependency.
- View code imports no runtime code from `../timeline.ts`, `../health.ts` or `../change.ts` (types only).
- Unknown is never 0; `+` marks a sum with a missing part; use `cell`, `dollars`, `shortCount`, `costText` from `src/evidence/spend.ts`.
- `lines`, `reviewText` and `merged` never reach a model-visible tool result.
- Untrusted text is rendered as text. No `dangerouslySetInnerHTML`.
- Animations only change `transform` and `opacity`; none with reduced motion, none on first paint.
- Text contrast at least 4.5:1 in both themes. Usable from 320 px wide with no sideways page scroll.
- Plain, simple English in the card and the docs.
- Existing tests change only where the spec changes what they describe; never delete the behaviour they guard without a new test.

## Review Focus

1. A change with no `cost.json`, or with only runs without a figure: listed as "not reported" or `unknown`, never `$0.00`, and the totals get `+`.
2. Old evidence (dollars, no tokens), as all of zforge-trial-leave: per agent dollars show, tokens say "not recorded".
3. A poll arriving while a filter, search text, open row or picked agent is set: all of them stay.
4. The picked agent or person no longer exists after a poll or a period change: the list is not silently empty; the pick clears.
5. `localStorage` that throws (sandboxed frame): the theme switch still works for this view.

---

### Task 1: Adding up spend

**Files:** Modify `src/evidence/spend.ts`; test: the existing spend test file under `test/`.

**Interfaces — Produces:**
- `sumSpends(spends: readonly (Spend | null)[]): Spend | null`: null when no entry has a figure or tokens. Rows by agent in stage order, then Other, then Earlier runs. Figures add their sums; `unknown` when any part is unknown or `none` beside a known part; `none` only when all are. `runs` add up; null only when all are null. A null entry (no readable cost) makes `total.costUsd.unknown` true and counts one in `noFigure`. `reported` is false only when every non-null entry's is.
- `tokensOf(r: SpendRow): Figure` (today's private `allTokens`, exported under this name).

- [ ] Tests first: two changes add up per agent and in total; order of agents is by stage whatever the input order; `[a, null]` gives a total with `+` and `costText` starting with "at least" or "worth at least"; `[null]` and `[]` give null; api + licence keep their `by` parts; for records without earlier runs, `sumSpends(records.map(summarize))` equals `summarize` of their joined runs.
- [ ] See them fail, implement, see them pass, commit.

### Task 2: Merged changes from the server

**Files:** Modify `src/status-app/health.ts`, `store.ts`, `server.ts`, `text.ts`, `view/bridge.ts`; tests `test/status-app/{health,store,server,text}.test.ts`.

**Interfaces — Produces:**
- `ClosedChange` gains `url: string; owner: string | null` (the ticket's author, else the pull request's; from what `readOne` already reads).
- `export interface MergedChange { pr: number; title: string; url: string; owner: string | null; mergedAt: string; costUsd: number | null; spend: Spend | null }` in `health.ts`.
- `mergedChanges(closed: ClosedChange[], now: number): MergedChange[]`: merged in the last 28 days, newest first.
- `Health.topSpend: { pr: number; title: string; costUsd: number }[]`: the window's merged changes with a cost above 0, highest first, at most 5.
- `PollResult.merged?: MergedChange[]`; `store.poll(cursor: number | null, o?: { merged?: boolean })`. `merged` is sent when the cursor is null, when it changed since the cursor, or when asked for with `o.merged`; never before the closed changes were read.
- `zforge_poll` input gains optional boolean `merged`. `Bridge.poll(cursor: number | null, o?: { merged?: boolean })`.
- `overviewText` adds, after the agents: `Highest spend (merged, last 14 days):` and `- #12 Title: $1.40` lines.

- [ ] Tests first: `mergedChanges` leaves out closed-unmerged and older than 28 days; owner falls back; `topSpend` order and limit; the store sends `merged` on a null cursor, not on the next poll, again after a changed closed read, and on request; a changed open pull request alone does not resend it; `zforge_overview`, `zforge_in_flight` and `zforge_waiting` results do not contain `mergedAt`; the text lines.
- [ ] See them fail, implement, see them pass, commit.

### Task 3: Controls as pure functions

**Files:** Create `src/status-app/view/controls.ts`; test `test/status-app/controls.test.ts`.

**Interfaces — Produces:**
- `type StateFilter = 'waiting' | 'working' | 'failed'`; `type Sort = 'people' | 'spend' | 'longest' | 'newest'`
- `interface Filters { state: StateFilter | null; text: string; owner: string | null; stage: Row | null; sort: Sort }`, `NO_FILTERS`
- `stateOf(v: ChangeView): StateFilter | null`
- `filterChanges(list: readonly ChangeView[], f: Filters): ChangeView[]` (filtered and sorted; `people` is today's `boardOrder`, which moves here)
- `interface SpendItem { pr: number; title: string; url: string; owner: string | null; open: ChangeView | null; mergedAt: string | null; spend: Spend | null; costUsd: number | null }`
- `spendItems(open: readonly ChangeView[], merged: readonly MergedChange[], o: { scope: 'all' | 'open' | 'merged'; days: 7 | 14 | 28; now: number }): SpendItem[]` (a pull request in both lists counts once, as merged)
- `agentRow(i: SpendItem, agent: string | null): SpendRow | null` (the total row for null)
- `rankBySpend(items: readonly SpendItem[], agent: string | null): SpendItem[]` (highest first, unknown last; with an agent only the items that have it)

- [ ] Tests first: each filter alone and two together; search is case-blind, matches `#17`, `17` and part of a title; each sort, with unknown spend last; scope and days; the pull request in both lists; `agentRow` and `rankBySpend` with an unknown figure.
- [ ] See them fail, implement, see them pass, commit.

### Task 4: The board, the Spend tab and the rows

**Files:** Create `src/status-app/view/spend.tsx` (the Spend tab, `AgentBars`, `Money`); modify `board.tsx`, `chips.tsx`, `screens.tsx`, `main.tsx`, `timeline.tsx`; tests `view.test.tsx`, `motion.test.tsx`, `view-fixtures.ts`, `bundle.test.ts`.

**Interfaces — Consumes** Tasks 1 to 3. **Produces** these hooks for tests: `[data-count="waiting|working|failed|spend"]` (buttons, `aria-pressed`), `[role=tab][data-tab="changes|spend|trends"]` (`aria-selected`; arrow keys move between tabs), `[data-control="search|owner|stage|sort"]`, `[data-scope]`, `[data-days]`, `[data-agent]` (buttons in the Spend tab, `aria-pressed`), `[data-money]` on every row and chip, `[data-spend-list] > li[data-pr]`, `[data-spend-total]`, `[data-action="clear"]`, `[data-action="theme"]`.

- `Model` gains `merged: readonly MergedChange[] | null`; the view polls with `{ merged: true }` while it is on the board without them, and opening the Spend tab without them polls at once.
- `ChangeDetail` in `screens.tsx`: timeline, facts, agents, buttons, review panel; used by board rows and chips.
- Selects and the search box are plain labelled controls (`aria-label`). A disappeared owner or agent pick clears.
- Theme: `localStorage` key `zforge-status-theme`, every access in try/catch.

- [ ] Tests first, one per line of the spec's board section and one per Review Focus line. Move the figure, wait and recent tests to the Trends tab; replace the lane tests by stage filter tests; keep every security test (HTML in titles, links refused).
- [ ] See them fail, implement, see them pass, commit.

### Task 5: The look

**Files:** Modify `src/status-app/view/theme.css`; create `test/status-app/theme.test.ts`.

- [ ] Test first: for both palettes, contrast of `--fg`, `--muted` and each `--*-fg` on `--bg`, `--surface` and the selected ground is at least 4.5; no `var(--color-` is left in the file.
- [ ] Rewrite the palettes and the layout after the draft; remove rules nothing uses. Commit.

### Task 6: Docs

**Files:** Modify `docs/status-app.md` ("What it shows", "Tools and the live board", limits), `CHANGELOG.md` (Unreleased), `acceptance/status-app.md` (new rows, results empty), `docs/handoff.md` and the master plan where they list the status app.

- [ ] Write only what the code does. Say that the app is rebuilt from a clone (`npm run bundle`) to get it. Commit.

### Task 7: The overview combines the original board with spend

Replaces what Tasks 4 and 5 built for the Changes and Trends tabs. The spec's section "The board" was rewritten after the owner's feedback and decides.

**Files:** Modify `src/status-app/view/{board,screens,spend,controls,main}.tsx|ts`, `theme.css`, `docs/status-app.md`, `CHANGELOG.md`, `acceptance/status-app.md`; tests `view.test.tsx`, `motion.test.tsx`, `controls.test.ts`, `theme.test.ts`.

**Interfaces:**
- `[data-tab="overview|spend"]`; `StateFilter = 'waiting' | 'decision' | 'working' | 'review' | 'failed'`, one per tone `y o b p r`; `[data-count]` uses these names and no longer has `spend`.
- `[data-tile="spend"]` is a button that opens the Spend tab. The other tiles are not buttons.
- The lane: `[data-lane] [data-col]` with a head button `[data-stage]` (`aria-pressed`), and chips `[data-tok]` as buttons. `[data-control="stage"]` goes.
- `[data-decision]` holds the wait (`Age` or `clock` of `current.since`); `[data-action="all-decisions"]` with more than three.
- `[data-flight-total]`: the open changes' spend by `sumSpends`, `cell` and `dollars`.
- `[data-agents-14]`: `AgentBars` of `health.spend`, with `[data-action="spend"]`.
- `[data-recent] [data-pr]` has title and time, and dollars from `merged` when known.

- [ ] Bring back the lane tests of `git show 1f9bc54:test/status-app/view.test.tsx` with the new hooks. New tests: every section of the overview is on the first screen in the spec's order; each count and stage filter; a chip click opens a row that a filter hid; several decisions, each with its question and wait; four decisions show three and a button; the spend tile opens the tab; a poll keeps filters and the open row; without the AI reviewer no decision and review counts, five lane columns; a missing health shows the lane and rows with one loading line.
- [ ] See them fail, implement, see them pass, check with screenshots, commit.

### Task 8: The original look, with more control and depth

The spec's sections "The board" to "Colours" were rewritten after the owner's second feedback and decide; they replace the look of Task 5 and the board layout of Task 7.

**Files:** `src/status-app/health.ts` (data), `src/status-app/view/*` (split new parts into files of their own: `figures.tsx`, `view-menu.tsx`, `merged.tsx`), `theme.css`, docs, changelog, acceptance rows, tests.

**Interfaces:**
- `MergedChange` gains `leadMs: number; waits: Partial<Record<ApprovalKind, number>>` (sum per approval)`; failedRun: boolean; extraRuns: number | null; reviewRounds: number | null`, from what `ClosedChange` holds.
- `controls.ts`: `drillDown(tile: 'merged' | 'lead' | 'waiting' | 'clean' | 'spend' | 'rounds', merged, now): MergedChange[]`; `stageSpend(v: ChangeView): { byRow: Map<Row, SpendRow[]>; rest: SpendRow[] }`; `shortStatus(v): string`.
- `view/prefs.ts`: `loadPrefs(): Prefs`, `savePrefs(p)`, `DEFAULT_PREFS`; `Prefs { hidden: Section[]; compact: boolean; sort: Sort }`; unknown values dropped, storage that throws ignored.
- Hooks: `[data-pill]` buttons with `aria-pressed` (they replace `[data-count]`), `[data-tab="overview|spend"]`, `[data-tile]` buttons with `aria-expanded`, `[data-drill]`, `[data-action="view"]`, `[data-view-panel]`, `[data-section]` checkboxes, `[data-theme-pick="app|light|dark"]`, `[data-stage-line]` with `aria-expanded`, `[data-stage-detail]`, `[data-action="decision-details"]`, `[data-merged-detail]`, `[data-pick-agent]`.

- [ ] Start from `git show 14a7acc:src/status-app/view/theme.css` and restyle what is new with its parts. The theme test checks our own palettes' contrast and that host colours are used only when no theme is picked.
- [ ] Tests first for each new behaviour in the spec, and for: a stage with no agent figure (no `$0.00`), old evidence without tokens, a poll that keeps every open drill-down and removes one whose change is gone, a stored preference that is damaged, Escape closing the View panel and returning focus.
- [ ] Compare with the original at 760 px side by side, both themes, before calling it done. Commit.
