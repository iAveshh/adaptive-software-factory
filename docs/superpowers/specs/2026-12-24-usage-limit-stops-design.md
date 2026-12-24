# Usage limit stops: design

Status: the owner asked for it on 2026-12-24 ("Yes, fix both", the two biggest gaps of the team trial). This is the licence limit half (T1 of `acceptance/team-trial.md`).

## Why

In the team trial 15 runs on 13 tickets stopped at the Claude licence's 5-hour limit. The pull request only said `Zforge run failed at stage build`. A developer could not see that their change was fine, when to go on, or how.

## Goal

The person looking at the pull request sees that the limit was reached, that the change is not at fault, when the limit resets (when Claude Code says so) and what to do. The stop costs the change nothing.

Not in scope: starting again by itself after the reset (offered to the owner as a later step), an API account without credit, and the status card (its own thread).

## What was seen

- All 15 run logs hold the same result, with exit status 1: `subtype: "success"`, `is_error: true`, `result: "You've hit your 5-hour limit · resets 3:20am (UTC)"`.
- Claude Code 2.1.354 (the pinned version), run against a local stand-in API that answers 429 as the service does, gives the same text and the field `api_error: "usage_limit_reached"`. Other limits read `weekly limit · resets Dec 27, 6:11am (UTC)`, `Opus limit · …`, `usage limit · …`. An ordinary 429 of an API key has no `api_error` and reads `API Error: Request rejected (429) · …`; too little credit reads `Credit balance is too low`. Neither is a usage limit.
- **A stopped verify run counted as verified.** Run 51489368424 (PR 79 of zforge-trial-leave) stopped at the limit in `verify`. The trusted tests passed, so the evidence commit still carries `Zforge-Verified-Code: 68bcf6de…`, and the review files of the earlier verify stood for code that no verify run had read.
- A `ci-fix` run that stops uses up its round. When it changed no code, `ci_rounds` also counts it as "a round that fixed nothing", so no automatic round follows.
- A stopped `/zforge revise` or `/zforge fix` is used up and has to be written again, and counts against the three redrafts.

## Approaches

1. **Recognise the limit in the trusted CLI, tell it in one comment, and undo what the stop would cost (chosen).** The adapter knows its harness's output; the shell only asks.
2. Match the text in the workflow's shell. Less code, but the wording of one harness would sit in the generic workflow, and local runs would need it a second time.
3. Only reword "run failed" to "see the log for a limit". It does not say when to go on, and still uses up rounds.

## Design

**Recognising it.** `HarnessAdapter.usageLimit?(stdout)` returns `{ name, resets }` or null. Claude Code: the final result object has `is_error: true` and either `api_error: "usage_limit_reached"` or a `result` that starts with "You've hit your … limit". `name` (`5-hour`, `weekly`, …) and `resets` (`3:20am (UTC)`, `Dec 27, 6:11am (UTC)`) are taken only when they match a strict pattern, else null: the text goes into a comment. A harness without the method never reports a limit.

**The comment.** `zforge usage-limit` (trusted, workflow only) prints it, or nothing when the run did not stop at a limit:

> Zforge paused at stage build: the Claude licence reached its 5-hour limit. The limit is what stopped it, not this change.
>
> The limit resets at 3:20am (UTC). After that, comment `/zforge` and zforge goes on from this stage. A run started earlier stops again.
>
> This stop is not counted: it uses up no fix round and no redraft. [Open the run](…)

It starts with the marker `<!-- zforge:usage-limit <run id> -->`. Without a reset time it says that Claude Code gave none. Before the pull request exists it goes on the ticket and says to remove the label `zforge` and add it again. With another sign-in than `claude-licence` it says "the Claude account". It takes the place of `Zforge run failed at stage …`. The comment about discarded files, and the reason "the verify agent run did not finish" of a verification that was not recorded, go to the log only. Every other reason (failed trusted tests, a forged `Zforge-Verified-Code` line, a bad symlink, a failed install, the work tree that could not be brought to the pushed code) is still a comment on the pull request.

**The run stays red.** Nothing was built or verified, and a green run could satisfy a required check.

**Nothing is used up.** After the evidence is saved, a trusted commit with the pull request branch's own tree and the line `Zforge-Usage-Limit: ci-fix <claim commit>` or `Zforge-Usage-Limit: command <comment id>` takes the claim back. `ci_rounds` leaves such a claim out (also from the "fixed nothing" rule), and `handledFromLog` leaves such a command out, so `/zforge` runs the same command again. An agent's commit that carries this line is refused like the other trusted lines. When the commit cannot be pushed, today's behaviour stays: the command's own comment asks to write it again. AI review rounds are counted only by a finished review, so a stop never used one up.

**A verify run that failed records no verification**, whatever stopped it. The next run verifies again.

**Jira.** The run's notice says that the usage limit was reached, not that a run failed. It is read from the marker with this run's id. A Jira change stopped before its pull request exists still reads "a run failed", because there is no comment to read the marker from.

**Local runs.** The message in the terminal says the same. A claimed command is taken back the same way. The worktree is removed only when the agent changed nothing: a commit, or a file it left uncommitted outside `zforge-work/` (ignored files do not count), keeps it, and the message says how to clear it.

## Risks

- The wording may change: the field is checked first, the text second, and an unknown text gives today's message.
- An agent could write a false limit result. It gains nothing: the run stays red, and a round that is not counted runs again only when a person starts zforge.

## The status app (added after the board of pull request 66)

An open change stopped at a usage limit is not `failed`. It has `status: 'limited'`, `current.kind: 'limited'` and `limit: { name, resets }` (each null when the comment does not give it).

- **Why the comments decide:** GitHub lists a run started by a comment (`/zforge`) under the default branch, so the app's run list for the change never has it. One pure function (`stopOf`) reads the rest from comments and commits already fetched. It makes no new request.
- **The pause:** a comment by the workflow bot (`WORKFLOW_BOT`, never anyone else) that starts with `<!-- zforge:usage-limit <digits> -->`. Without one, nothing below applies.
- **The last stop:** the newest of these by the bot, from the first pause on: a pause (or a comment starting `Zforge paused at stage`, a second stop that could not be marked: no name or reset) or a failure. A failure starts, after any leading `<!-- zforge:… -->` lines, with `Zforge run failed`, `Zforge stopped`, `Zforge iteration cap reached`, ``Zforge: the run for the `/zforge``, `Zforge: the deploy failed` or `Zforge: the deploy ran`. The `run for the /zforge` comment within 2 minutes after a pause is from the same run and does not replace it.
- **Moved on** (the facts alone say the state) when the facts say `done`, or after the last stop there is: a bot comment with a gate marker (`spec-ready`, `plan-ready`, `await-review`, `await-deploy-approval`, `await-ci`) or `conflict-help`; a commit more than 2 minutes newer (zforge's own commits are pushed around its comments); or a listed run by a person started since. A listed run in progress, queued or waiting also counts. Skipped and cancelled runs are left out: any label, or an outsider's line comment, starts a skipped run.
- **A command** after the last stop (`/zforge`, `/zforge revise`, `fix` or `update`, parsed by `parseCommand`, by a person with `author_association` OWNER, MEMBER or COLLABORATOR) shows the agent at work since the newest one, for 100 minutes: the longest run job (`src/ci/timeouts.ts`, 90 minutes) and 10 more.
- **At a gate a spent command resolves the stop:** a command came after the last stop, its 100 minutes are over and the stage by the facts waits for a person (`WAITING_STAGES`): the facts alone say the state (`waiting`). A run that had nothing to do there leaves neither a commit nor a new comment.
- **Otherwise the last stop stands:** `limited` or `failed` since its comment. At a stage that waits for nobody a run that dies without a word falls back to it, and a resolved stop never comes back.
- **A listed run that failed** and has its own limit comment (same run id, posted at or after `run_started_at`, as a re-run keeps the id) is not `failed`: the rules above say its state. The name and the reset time are taken from the comment's own sentences with a strict pattern; what does not match is null. No other comment text reaches the view.
- **What it says:** row text `paused · usage limit`, the full text with `resets 3:20am (UTC)` when known, and nothing about a reset when it is not. On the opened change the badge is `PAUSED · USAGE LIMIT` only, so that the title keeps its room on a narrow screen; its "waiting" fact reads `resets 3:20am (UTC), then comment /zforge`, or `comment /zforge after the reset` when the time is not known. A person has to comment `/zforge`, so it is amber, counts with "waiting on people" on the pills and is ordered with the waiting and failed changes. It is not in the "failed" count, and no "failed" notice is given for it. The text summary counts it apart, and the text of `zforge_waiting` adds how many are paused.
- **Figures:** they count only listed runs, so a `/zforge` run is not in the 14 day figures. `failedRun` leaves out a listed run that stopped at a limit. Changes from before this release have no such comment and stay as they were.
- **Known limits:**
  - A `/zforge` run that fails with no pause before it is still not seen (as before).
  - A second `/zforge` typed while a run is under way that then fails reads `failed` until the queued run pushes.
  - A run that is queued, or an AI review that restarts itself over several jobs, can take longer than 100 minutes without a commit or one of these comments. The change then reads its last stop again while an agent still works. The same holds for the wait for the environment's approval of a deploy started by `/zforge` (`deploy.approval: environment`).
  - `author_association` is not a permission check, so a command the workflow refuses for lack of write access can show the agent for up to 100 minutes.
- The app stays read-only.
