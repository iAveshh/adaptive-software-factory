# Status app: live board: design

Status: approved; built and merged (b1e267c, 2026-12-16). Seen on the trial repository; the owner watched the board and chips cards in the Claude Code tab.

Builds on the approved status app design (`2026-12-14-status-app-design.md`). Everything there still holds unless this document changes it.

## Intent

The owner can have several factory pull requests open and moving at once, and today's cards don't give a sense of all the work going on in the background:
- one card per change;
- a health card whose list shows only changes that are waiting or have failed.

Changes an agent is working on don't appear anywhere, so a busy repository looks quiet.

The owner wants the cards to feel **alive**, like the first generative-UI card on philpitus.com: a small `#128 Checks 2/5` pill that opens into one row per check, with bars growing and timers ticking. The life comes from real progress moving in front of you, not from decoration.

The owner also asked to **refactor the TPM side**: the separate health card is folded into the same live board, so developer and TPM look at one view.

## Who it is for

- **Developers:** "what's going on, and what needs me?"
- **Technical program managers:** "how is this repository doing, and where is everything?"

Both see the same board (owner accepted). Still one repository at a time.

## Goals

1. **Chips view, in chat.** One compact row per open factory change, shown in the conversation. Each row has:
   - a status icon (spinner while an agent works);
   - `#pr`;
   - a five-segment mini stage bar;
   - the title;
   - a status text with a live timer.

   Changes that need you come first. Clicking a chip opens its stage timeline in place, and a link opens the full board (owner chose "B in chat, A as the full view"). Mockup: `assets/status-app/live-board.html`, option B.
2. **Full board.** It replaces the health card. Mockup: `assets/status-app/tpm-board.html`, right side, accepted by the owner. From top to bottom:
   - **Header:** repository name, and live counts of how many changes are working, waiting on people, and failed.
   - **Five figures with 14-day trend lines:**
     - merged;
     - median ticket to merge;
     - share of time waiting on people;
     - merged without a failed run;
     - spend.

     Each figure shows its change over the 14 days.
   - **Stage lane:** one column per stage (spec, plan, build, verify, deploy), with every open change shown as a chip where it sits. Chips are blue while an agent works, amber while waiting on a person, and red when failed.
   - **In-flight rows:** each with its owner, stage bar, status and live timer. Rows are sorted so waiting and failed changes come first, then longest-running. Any row opens its stage timeline.
   - **Recently merged:** the last 7 days, each with its ticket-to-merge time. A change that merges during viewing moves here.
3. **Stage timeline per change.** One line per stage, with:
   - a bar;
   - the time the stage took (or a live timer for the current stage);
   - who approved it, for gates;
   - a ✓, ◌, ● or ✕ mark.

   Under the lines, the agent's latest line, when known (see Goal 4).
4. **Agent's latest line** (local runs only, live). While `factory run` is working, the timeline shows the agent's most recent short message, with a blinking cursor. CI runs show a live timer only, and no line (owner chose approach A).
5. **Motion that comes from progress.** Bars grow while an agent works, and timers tick every second on the client, between polls. State changes flip with the existing motion rules. Rows re-sort by sliding. A short toast appears when a change moves stage, for example "#20 build done · tests 283/283".
6. **Fix the local-run label.** A change waiting for someone to run `factory run` shows "waiting for a local run" (amber), not "agent working".

## Non-goals

- Live agent lines for CI runs. That was approach C, not chosen: it would change the protected workflow, use more API calls, and push the workflow toward its 500 KB limit.
- Pinning anything above the host's chat input. That isn't possible in MCP Apps.
- Actions from the board. Buttons still only open GitHub, as in the 2026-12-14 design.
- Several repositories.
- A separate dashboard page outside the chat (approach B, not chosen).

## Anti-goals

- **Agent text reaching the model.** The latest line is untrusted agent output. It must not reach the model as instructions: it is only for the view (see Design).
- **Timers or bars that look precise but aren't.** A bar for a running stage shows elapsed time against a typical duration and must never reach "done" before the stage ends. An unknown start time shows "running" with no timer.
- **Motion becoming noise.** Nothing moves except real progress and state changes. `prefers-reduced-motion` still makes every change instant. Nothing animates on first paint.
- Everything in the 2026-12-14 anti-goals (no approvals from the card, the token never reaches the view or the model).

## Approaches (owner chose A)

| Approach | Trade-off |
|---|---|
| **A · Extend the status app** | New chips tool, and the overview becomes the full board, in the same card. Live CI timers come from workflow runs. Local runs get bars and the latest line from a progress file written by `factory run`. The CI agent's line appears only after each stage finishes. One product, no new setup |
| B · A separate dashboard page | A local web page with the full board; chips link to it. More room, but a second thing to run, and it lives outside the chat |
| C · A as well as live CI lines | The workflow posts the agent's latest line during the run. Live for CI too, but it changes the protected workflow, uses more API calls, and adds to the workflow size |

## Design

### Tools

| Tool | Seen by | Change |
|---|---|---|
| `factory_overview` | model and app | Now returns the **full board**. Its text answer: the five figures, then one line per open change |
| `factory_in_flight` (new) | model and app | The **chips view**: every open change. Order: yours and needing you first, then other waiting and failed changes, then working ones, longest-running first. Text: one line per change |
| `factory_waiting` | model and app | Kept. Renders as chips, filtered to changes waiting on a person, with yours first, as today |
| `factory_change` | model and app | Unchanged card, plus the stage timeline |
| `factory_poll` | app only | Also returns timelines, the latest line for local runs, and toasts' source events |

"Yours" keeps the 2026-12-14 meaning: you opened the ticket, or you're a reviewer on a high-tier change. A change's **owner**, shown on board rows, is the ticket opener, or the pull request author when there's no ticket.

### New facts per open change

`ChangeView` gains these fields:
- **`timeline`:** one entry per stage, with `{ stage, state: 'done'|'current'|'todo', startedAt, endedAt, approvedBy }`.
- **`current`:** `{ kind: 'agent-ci'|'agent-local'|'waiting'|'waiting-local'|'failed', since }`.
- **`latestLine`:** a string or null.
- **`owner`.**

Where each comes from:

| Fact | Source |
|---|---|
| Agent stage start and end (CI) | Workflow runs for the branch, which are already read (`RUNS_PAGE` 20), using `run_started_at` and `updated_at`. A finished run belongs to the stage whose evidence file (`spec.md`, `plan.md`, `test-result.json`, `checkpoints.json` verify entry, `deploy.json`) was first committed during it; the commit times are already read. A run that left no evidence commit is not shown as a stage span. The running run is the current stage's agent span |
| Waits on people | As in 2026-12-14: from the evidence commit or marker comment to the approval label event, review or environment approval. `approvedBy` is the label event's actor or the reviewer |
| Waiting for a local run | The pull request has the `factory:local` label, the stage is an agent stage, and no factory workflow run is in progress for it. `since` is the end of the previous stage. When a local progress file for the change shows it running, the kind becomes `agent-local` |
| Latest line (local) | The local progress file (below) |
| Owner | The ticket opener (already read), or the pull request's `user.login` |

### Timeline rules (settled after the builder check)

- **Shape.** There are five rows, one per stage. Each row covers the agent's work on that stage, then the wait on the gate that follows it:
  - spec, then spec approval;
  - plan, then plan approval;
  - build;
  - verify, then review, for high-tier changes;
  - deploy, then deploy approval or a pending deployment.

  The row's bar has two parts: blue for agent time, amber for waiting on people. `approvedBy` goes at the row's end. This matches the approved mockup ("spec ✓ approved by you").
- **Rows that don't apply.** A stage the config doesn't need (no deploy, or gates off) shows "not needed" in grey, and is left out of the stage lane counts.
- **Mapping a CI run to a stage.** A finished run belongs to stage X if the earliest commit whose `Factory-Evidence-Changed` lists X's evidence file was committed between the run's `run_started_at` and its `updated_at` plus 2 minutes, because the bot's push can land just after the run ends.
  - A run that writes several stages' files goes to the latest of those stages.
  - A re-run after a revoked approval counts as a new span for the same row, and the row shows the sum.
  - `RawRun` gains `run_started_at`.
  - This needs every commit that lists a file, not just the newest, so the trailer helper gains an "all commits listing file" query.
- **Typical durations for the running bars.** These use the same mapping over the closed changes (`readOne` already reads their commits and runs, so there are no new requests). When a stage has fewer than 3 samples, the default of 3 minutes applies.
- **Local stages after they finish.** The stage's end is the evidence commit time. Its start comes from the progress file, which is kept with `state: "done"` until 24 hours after it ends. That changes the earlier rule of deleting it on success. If the file is gone, the row shows "done locally" with no duration, and its time is left out of the medians.
- **Waiting for a local run.** The change has the `factory:local` label, its next stage is an agent stage, no running factory workflow run started by a person is among the latest 20 runs, and no live progress file exists.
  - `since` is the previous row's end, or the pull request's last update when that's unknown.
  - A local stage that has been pushed and is being checked by CI shows that CI run as `agent-ci`, which is correct.
- **Tests in toasts.** "tests passed" or "tests failed", from `exitCode`. Counts are not read, so there's no "283/283"; the mockup was only illustrative.

### Local progress file

`factory run` writes `<state>/factory/runs/<owner>__<repo>/<change-id>.json`, where `<state>` is `$XDG_STATE_HOME`, or `~/.local/state` when that isn't set. The status server reads the folder for its `--repo`. Both run as the same user on the same machine. On Windows Desktop that's through `wsl.exe` into the same WSL home, which was verified in this session's setup.

The contents:

```json
{ "v": 1, "change": "issue-19", "pr": 20, "stage": "build", "startedAt": "…", "updatedAt": "…", "pid": 1234, "state": "running|done|failed", "latestLine": "…" }
```

- **Writes:** `factory run` writes the file atomically (temp file and rename), at most once a second, and sets `state` when it ends. It is kept for 24 hours after it ends, then removed by the next `factory run` or status server read.
- **Matching:** the server matches files to pull requests by change id; the `pr` field is optional and only informative. `factory run` gets the repository slug the way it already does (from `--repo` or the `origin` remote). Two checkouts running the same change write the same file, and the last writer wins. That's acceptable, because the factory already refuses two runs at once on one branch.
- **Dead runs:** the server treats a file as stale if `updatedAt` is over 2 minutes old or `pid` is no longer alive, and ignores it.
- **Latest line:** taken from the harness's streaming output. Claude Code moves from `--output-format json` to `--output-format stream-json --verbose`, and the final result event still feeds `parseRun` for cost and errors. Copilot already writes JSONL. Before relying on it, the build checks that `stream-json --verbose` still ends with the result event that carries cost and errors. If it doesn't, Claude Code stays on `json` and gives `latestLine: null`. OpenCode gives `latestLine: null` in this version. In the terminal, `factory run` shows the cleaned assistant lines instead of raw JSON events. A harness that can't stream gives `latestLine: null`. The line is the newest assistant text message:
  - control characters stripped;
  - first line only;
  - capped at 160 characters;
  - otherwise unchanged.

### Keeping agent text away from the model

`latestLine` appears only in the view.
- It is never in a tool's text content.
- It is never in `structuredContent` of `factory_overview`, `factory_in_flight`, `factory_waiting` or `factory_change`, because hosts may show that to the model.
- It is delivered only through `factory_poll`, which is app-only, and `factory_poll`'s text content holds only counts (as today), never the line. The view renders it as text, never as HTML. Timelines (times, stages, logins) may appear in model-visible `structuredContent`: they are facts the factory measured, not agent text.

A test asserts that no model-visible output contains it.

### Figures and trends

They are computed from the closed changes the store already reads (`CLOSED_DAYS` 28), so a 14-day trailing value exists for each of the last 14 days.

| Figure | Value | Trend (one point a day, last 14 days) |
|---|---|---|
| Merged · 14d | as today | trailing 14-day count |
| Ticket → merge | median, as today | trailing 14-day median |
| Time waiting on people | share, as today | trailing 14-day share |
| Merged without a failed run (new) | share of merged changes in the window with no failed `factory` workflow run, from the runs `readOne` already fetches | trailing 14-day share |
| Spend · 14d | total, plus per change | cumulative within the window |

Each figure shows the change from 14 days ago, coloured green when it's better: more merged, a shorter lead time, less waiting, more passing first time. Spend is not coloured. The existing rule stays: fewer than 3 merged changes in the window shows "not enough history yet", with no trend line. A trend point with fewer than 3 changes in its window is left as a gap.

### Live updates and motion

- Server and view poll as in 2026-12-14 (15 s and 5 s). The local progress folder is read on each view poll (cheap, no GitHub calls), so local runs update within about 5 s. A change in a progress file bumps the poll cursor for that change, just as a GitHub change does.
- Timers and running bars advance every second on the client from `since` and `startedAt`, with no extra polls.
- **Running bars:** fill = elapsed ÷ that stage's median duration over closed changes (default 3 min when unknown), capped at 90% until the stage really ends. Then the bar fills, and the 2026-12-14 completion motion plays.
- **Toasts** come from the differences a poll returns:
  - a stage done (with tests, when known);
  - waiting on you;
  - failed;
  - merged.

  At most one at a time, lasting 2.5 s. With reduced motion they show without sliding.
- The "waiting" stripe animation from the mockup is kept, but slowed to one cycle every 2 s and stopped by reduced motion.

### Look

Same Dense look and host theme variables as today. Status colours are unchanged, plus amber for "waiting for a local run". The mockups set the layout; exact spacing is the builder's call.

## Testing

- **Offline (vitest):**
  - timeline building from recorded runs and commits, including a run with no evidence, a revoked approval, and a run in progress;
  - "waiting for a local run" detection;
  - progress file reading (stale, dead pid, malformed, missing folder);
  - the stream-json parser, and that `parseRun` still gets the cost;
  - the latest-line cleaning;
  - the trend series with gaps;
  - "merged without a failed run";
  - **no model-visible output contains a latest line.**
- **View (jsdom):**
  - chips and board structure;
  - sort order;
  - opening a timeline;
  - client-side timer ticking with fake timers;
  - reduced motion.
- **On real hosts:** add rows to `acceptance/status-app.md`:
  - chips render in the Claude Code tab;
  - the full board renders;
  - a CI change's timer runs live;
  - a local run shows its latest line within about 5 s;
  - a merge moves to "recently merged".

  Record what is observed, as before.

## Calls made while writing this (owner may change)

- `factory_in_flight` is a new tool, and `factory_waiting` stays as a filtered chips view.
- The first-pass figure is defined as "merged without a failed run", because a factory run's pass or fail is measurable and "first-pass verify" isn't directly recorded.
- CI runs are mapped to stages by the evidence file they committed.
- Running bars are scaled by the median stage duration and capped at 90%.
- The progress file lives in the XDG state folder and is deleted on success or after 24 h.
- Claude Code local runs switch to stream-json output to get the latest line.
- Owner means the ticket opener, else the pull request author.
- After the builder check:
  - each timeline row holds the stage's agent time plus its gate wait;
  - the CI run mapping rule and its 2-minute grace;
  - the progress file is kept for 24 hours after it ends, and matched by change id;
  - toasts say "tests passed" without counts;
  - the terminal shows cleaned lines, not raw stream JSON;
  - "merged without a failed run" counts any failed run, even one a later run passed.

## Left to the builder

- Component split in `src/status-app/view/`, and the toast and timer implementation.
- Exact spacing and the trend-line drawing (plain SVG; no new dependency).
- How `factory run` throttles progress writes.
- File layout for the progress reader and writer (a shared module under `src/local/` is suggested).
