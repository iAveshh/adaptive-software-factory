# AI reviewer round 2: lows, a reviewer model per review level, the second look. Design (2026-12-20)

Status: the owner decided the three features on 2026-12-20 (the quotes below are the owner's words). This document makes them exact. The planner checked each point against the code on branch `claude/project-thread-hadtn7`; where the code forced a choice it is marked **Planner**, and every choice the owner's words do not settle is listed again in "Open points for the validator" with the default the plan is written on. Not yet approved in this exact form. Plan: `docs/superpowers/plans/2026-12-20-ai-reviewer-round2.md`.

It is built **after** a person's `/dismiss` (`2026-12-20-ai-reviewer-dismiss-design.md`, called "the dismiss design" below) on the same branch, and is written against the code as it will be then. It reverses none of its decisions.

Sources: the master plan's proposals b (verification run), c (reviewer model) and f (lows) under "AI reviewer hardening (2026-12-20)"; audit items G5/G6 (`2026-12-20-ai-reviewer-audit.md`) and PO4 (`2026-12-20-ai-reviewer-audit-part2.md`); practices 2 and 5 of `2026-12-20-ai-reviewer-industry-research.md`. Base design: `2026-12-16-ai-reviewer-design.md`.

## Words

- **Trusted code**: the factory CLI run from the default branch, and the trusted shell in `src/ci/script.ts`.
- **The record**: `factory-evidence/<change-id>/ai-review.json`, written only by trusted code.
- **The replies record**: `ai-review-replies.json`, finding id to `{ text, at }`. Written only by the trusted command `review replies`, from the file the builder wrote in its ai-fix run (`factory-work/review/replies.json`; in a local run `review-replies-input.json`). It keeps a reply only for a `low` of the latest record, with a text that is not blank, cleaned and cut at 2000 characters.
- **Factory-computed finding**: any id in `TRUSTED_FINDING_IDS` (`src/review/prompt-facts.ts`).
- **Review level**: `low`, `balanced` or `max`.
- **Tier**: the risk tier of a change (`low`, `medium`, `high`), computed by trusted code. Not the same thing as a review level.

No agent gets a new right in any of the three features: no new allowed tool, file or command. `src/harness/*` does not change.

---

# A. Lows: a reply closes the low

Owner: "sure middle it is." The option, in the words the owner agreed to: "a low the builder replied to is closed by the reply. The reviewer cannot keep it open." Every low still gets a fix or a written reason, but a nit can no longer loop.

Today the builder may fix a low or reply with a reason; the next reviewer round accepts the reply (`accepted`) or keeps the low open; an open low keeps the review from green.

## A1. What counts as a reply

An entry for the finding's id in the replies record whose text is not blank. Nothing else: not a comment on the pull request, not a line in `findings.json`. `review replies` already refuses a blank text and an id that is not a `low` of the latest record, so the builder cannot reply to a high, a medium or a decision.

An id keeps its file and title for ever (D2 of the hardening), so a reply always belongs to the finding the builder read.

## A2. When and where the low is closed

**Planner: at the next `review answers`, not at the next reviewer round.** `review answers` is the trusted command the run loop calls at the start of every iteration (CI and the CI part of local runs). It now first closes every low of the latest record that is `open` and has a reply:

```
status: 'accepted', closedRound: <the record's round>, closedBy: 'reply'
```

and computes `green` again as `isGreen(all findings, no decision counted as answered)`, the rule the dismiss design uses: a record with a decision never turns green this way. Then it reads decision answers and `/dismiss` comments as before. One function, `closeRepliedLows(rec, replies)`, does it; `review record` applies the same function to the previous record before it validates the new findings, so the rule holds even if `review answers` did not run in between.

Why here: when the builder only replied and changed no code, the change goes on with **no new reviewer round**. A round on unchanged code costs a run and can only raise new nits. When the builder also changed code, the record is for older code, so a reviewer round follows as today.

No workflow change is needed: after the dismiss change, `ai_answers` in the trusted shell already persists and posts whenever `review answers` changed the record.

**`closedBy` stays `'reply'`.** It already means "closed by a builder reply". From this change on, the reviewer's agreement is no longer part of it; the rule change is dated by this release. A count of lows by `closedBy` (`fix` against `reply`) is the number the owner wants.

## A3. The reviewer cannot keep it open

- `validateFindings` puts aside an entry whose id is closed by a reply in the previous record (`closedBy === 'reply'`), as it does for a dismissed id: not in the result, not counted as dropped. So the reviewer can neither reopen it nor raise its severity.
- `roundFindings` carries it closed.
- The reviewer's `accepted` status has no use any more (a replied low is closed before the reviewer sees it). The code path stays for old records.

**A real problem behind a low.** If the reviewer finds that a replied low is in fact a defect that must be fixed before merge, it raises a **new finding with a new id, as medium or high**, and says why the reply does not hold. That one the builder must fix. The serious-fingerprint pause (three rounds) limits abuse.

**The same low under a new id.** A **new** `low` whose file and title are those of a low already closed by a reply is recorded closed at once: `status: 'accepted'`, `closedBy: 'reply'`, `repeatOf: '<the earlier id>'`. It is not dropped: it is in the record and named in the review (A5). A low with other words in its title is a new low: the builder fixes it or replies again. Known limit, accepted.

## A4. A held high or medium stays protected

- Only a finding whose **recorded** severity is `low` can be closed by a reply. Severity is held by trusted code and never lowered (D2), so the builder cannot reply away something recorded as high or medium, and a reviewer entry that sends a lower severity changes nothing.
- A reply entry for a high, a medium, a decision or a factory-computed id is never recorded (`review replies`), and `closeRepliedLows` checks the severity again.
- A low the reviewer raised to medium **before** the builder replied is a medium.

## A5. What is posted

- **In the finding's thread**: the reply, once, as today, now under one trusted line: `Builder's reply, which closes this low finding:` then a blank line and the recorded text. The thread is then resolved, as today.
- **A low without a thread** (no line, or its inline comment went into the review body): its reply was never shown (PO4). Now one issue comment lists them, once per reply:

  ```
  AI review: the builder answered these low findings with a reason, which closes them.

  - `L3` · src/a.ts · <title>
    Reply: "<the reply, one line, at most 500 characters>"
  ```

  The reply is cleaned again, made one line, and a double quote inside it becomes a single quote. Each entry carries the hidden reply marker of its finding, so an entry is posted once.
- **In the review body of the round**: a line under the reviewed commit, `Closed as a repeat of a low the builder already answered: \`L7\` (same as \`L2\`).` (at most 20, then `and N more`), for repeats recorded in that round.
- **The approved comment** keeps its count `N low answered`.

## A6. The pause and the green time

- **No-progress pause.** The dismiss change leaves the fingerprints of dismissed findings out of the history the pause looks at. The same now holds for a low closed by a reply. So a low that stayed open for rounds and was then answered does not hold the other findings at a pause. A low that is neither fixed nor answered for five rounds still pauses the review (the backstop).
- **`greenAt`** (the time a deploy or high-tier approval must be later than) is the latest of the record's `at`, the dismissal times (dismiss design) and the `at` of the reply of every finding closed by a reply. An approval given while the low was still open does not count.
- **`repliesNewer`** is unchanged: a reply newer than the record, with something else still open on unchanged code, leads to a reviewer round as today.

## A7. The skills

`factory-review`, "Previous findings": a low the builder answered in `ai-review-replies.json` is closed by the answer; do not list it; do not report it again as a low; when it is a real defect, raise a new medium or high with a new id and say why the answer does not hold. The status `accepted` is no longer used. `factory-build`, fix mode step 3: "the factory records the replies; a reply with a reason closes the low finding, and the reply is shown on the pull request."

The Review facts gain: `The builder answered these low findings with a reason, which closes them: L1, L2. Do not list them and do not report the same problem again as a low. If one is a real defect that must be fixed before merge, raise a new finding of severity medium or high with a new id and say why the reason does not hold.` Ids only, at most 20.

## A8. Backward compatibility

A change in flight: a low the reviewer kept open after a reply is closed by the next `review answers`. A record written before this change parses as before (`repeatOf` is optional).

---

# B. A reviewer model per review level

Owner: "this depends on if we are using claude API/licence of some other harness/API provider.. there should be an option to choose the reviewer model for each review type - low effort review, medium/balanced effort review and max effort review".

## B1. What exists today

- `aiReview.depth`: `balanced` (default) or `thorough`. It is only an instruction: the reviewer skill reads it from `factory.yaml` and, for `thorough`, runs two passes in one run. Trusted code copies it into the record.
- `aiReview.model`: the reviewer's model; absent, the agent entry's model; absent, the harness's default. `reviewerCommand` (`src/cli/harness-args.ts`) passes it to the adapter's `headless(prompt, { model })`, which adds `--model <id>`. This is the road for every harness with a reviewer allowance (today only `claude-code`).
- Nothing maps the risk tier to the reviewer.

## B2. The setting

```yaml
aiReview:
  level: balanced            # low | balanced | max. Default: max when depth is thorough, else balanced
  levels:                    # optional; each level optional
    low:      { model: claude-haiku-5-5 }
    balanced: { model: claude-sonnet-5-5 }
    max:      { model: claude-opus-5-5 }
  levelByTier:               # optional; a tier without an entry uses `level`
    low: low
    high: max
```

| Key | Type | Meaning |
|---|---|---|
| `aiReview.level` | `low` \| `balanced` \| `max`, optional | the level of a review when `levelByTier` names none |
| `aiReview.levels.<level>.model` | model id, required inside an entry | the reviewer's model at that level |
| `aiReview.levelByTier.<tier>` | a level, optional per tier | the level for a change of that risk tier |

**The level of a change** = `levelByTier[tier]`, else `level`, else `max` when `depth` is `thorough`, else `balanced`.

**The model of a review** = `levels[level].model`, else `aiReview.model`, else the agent entry's model (in a local run: `factory run --model`, then the level's model, then `aiReview.model`, then `localModel`, then the agent entry's), else the harness's default.

**Nothing set means today's behaviour**: level `balanced` (or `max` for `depth: thorough`), the model as today.

**What a level does.** `low` and `balanced` are one pass; they differ only in the model the client names. `max` runs the two passes of the skill's "Thorough" section (today's `depth: thorough`) with its model. The level reaches the reviewer in the trusted Review facts (`Review level: max. Run the two passes of the Thorough section and merge them.`); the skill no longer reads `aiReview.depth` from `factory.yaml`.

**Planner: no effort setting in this step.** No harness adapter takes an effort value today, and adding one means `src/harness/types.ts` and `src/harness/claude-code.ts`. The level entry is a strict object with `model` only, so `effort` can be added later without a new shape (open point 6).

## B3. Validation

- Schema (`src/config/schema.ts`): strict objects, so an unknown level (`levels.medium`), an unknown tier or an unknown key is refused with zod's message. A model id is checked with the existing `modelId` pattern only (letters, digits and `. _ : / -`, 128 at most): it is rendered into no shell text here, but it is posted. The factory keeps **no list** of model names: ids differ per harness and provider, and the factory passes them through.
- `validate-config` (`aiReviewProblems`, only when the reviewer is on):
  - `aiReview.depth: thorough is the old name of level max; remove depth and set aiReview.level: max` when `depth` is `thorough` and `level` or `levelByTier` is set.
  - `aiReview.levels.<level>.model: claude-code on OpenRouter runs Claude models only: set model to an anthropic/ id` when the CI agent is `claude-code` with `openrouter-key` and the id does not start with `anthropic/` (the rule the agent entry has).
- `depth` stays accepted; it is the old name. The docs name `level`.

## B4. How it reaches the reviewer, and the workflow

The config is read by the trusted CLI from the default branch (`--config "$FACTORY_CONFIG"`), never from the change. `harness-args`, `review facts` and `review record` each compute the level with one function (`reviewLevel`).

- **Without `levelByTier`** nothing in the workflow changes: the level and model are fixed by the config alone.
- **With `levelByTier`** the three commands need the change's tier. The trusted shell passes `--tier "$TIER"` (the effective tier it already computes each iteration). With no tier known it passes no flag, and the level is then `aiReview.level`. **Planner:** these flags are rendered only when `levelByTier` is set, so a workflow of a client that does not use it stays byte for byte as it was, and `commandsFingerprint` gains a part only then (a client who turns it on must install again, and `sign-in-check` says so).
- **`src/harness/*` does not change.** `headless` already takes `model`.

No per-change choice by a person in this step (open point 5).

## B5. What is recorded and shown

- The record gains `level` (only when one of `level`, `levels`, `levelByTier` is set, so a client who sets nothing sees no change) and `model` (when a model is named: for a CI round the model the config resolves; for a round a member ran locally, `meta.json`'s `localRun.model`). `depth` stays: `thorough` for level `max`, else `balanced`.
- The review body gains, under the reviewed commit: `Review level: max · model \`claude-opus-5-5\`.` (without a model: `Review level: max.`), only when the record has a `level`.
- Metrics: findings per level and model can be counted from the records alone.

## B6. Local runs and the status app

- `factory run` at stage `ai-review` uses the level of the change's tier and the model order in B2. There is no new flag.
- The status app shows `level max` next to the round count when the record has a `level`.

---

# C. The second look, a factory setting, default off

Owner: "add an option in the factory settings, defaults to off". What it is: after the reviewer wrote its findings, one more short agent run in a fresh context checks each new high and medium finding against the code and confirms or rejects it. It raises precision and adds roughly one short agent run per round.

## C1. The setting

```yaml
aiReview:
  secondLook:
    enabled: false     # default
    level: max         # optional: the level whose model the second look uses; default: the level of this review
```

Absent or `enabled: false`: nothing changes anywhere. The rendered workflow is byte for byte the same as without the key.

**Planner: the default model is the reviewer's own level.** A rejected finding no longer blocks, so a weaker model here could wave real problems through.

## C2. Which findings it may judge

The **candidates** of a round, chosen by trusted code from the validated findings, never by an agent:

- raised **in this round** (its id is not in the previous record),
- severity `high` or `medium`, status `open`,
- not factory-computed,
- **without a `criterion` number** (**Planner:** a high that carries a failed acceptance criterion stays; rejecting it would open `criteria-unmet`, which the builder cannot fix),
- at most 20, the most severe first, then in the order written. The rest stand.

So the second look can never touch a carried finding, a low, a decision, a factory-computed finding or a dismissed one. It cannot add a finding and cannot change a severity, a title or a body: trusted code reads only a verdict and a reason per candidate id.

## C3. The run

Where: inside the reviewer's own guarded bracket in `run_harness` (stage `ai-review`), right after the reviewer's process ended and before the work folder is closed. A new shell function `second_look`:

1. takes the reviewer's outputs to `RUNNER_TEMP` (`review_take`, which also stops the app). From here on they are **final**: nothing the second run writes can change them;
2. asks the trusted CLI for the candidates: `review second-look ... --out <file>` writes the input list and prints how many. None: no run;
3. writes the list to `factory-work/review/second-look-input.json`, empties `factory-work/review/data/`;
4. builds the command with `harness-args --stage second-look` and runs it under a 600 second timeout, with no GitHub token, no git credential helper and no e2e log;
5. records its cost (`cost record`, added to the change's total);
6. keeps `factory-work/review/data/second-look.json` (a regular file, at most 1 MiB) for `review record`.

**Rights: the reviewer's allowance, unchanged, and less in effect.** `harness-args --stage second-look` builds the command with the same `reviewer` allowance (read tools, the reviewer's write paths, no git, no gh, no web, no push). No rule is added. The output file lies under `factory-work/review/data/`, which the reviewer may already write. The app is stopped before the run, so the two app commands reach nothing. `src/harness/*` does not change.

**The prompt** is the stage prompt with the skill `factory-second-look` and one more trusted sentence: `Second look: check the findings in factory-work/review/second-look-input.json against the code and write factory-work/review/data/second-look.json.`

**Input** (`second-look-input.json`): `{ "findings": [ { "id", "severity", "file", "line"?, "title", "body", "evidence"? } ] }`, the cleaned text of each candidate. The diff (`factory-work/review/diff.patch`), the changed files and the repository are there as for the reviewer.

**Output** (`data/second-look.json`): `{ "verdicts": [ { "id": "f-1", "verdict": "confirmed" | "rejected", "reason": "..." } ] }`.

**Everything in one bracket.** The tamper check after the bracket covers both runs: if either changed a file outside `factory-work/`, the round is the one high finding `reviewer-changed-files`, as today.

## C4. How trusted code applies it (fail closed)

`review record --second-look <file>` chooses the candidates again itself (the same function), then per candidate:

| What the file says | Result |
|---|---|
| `rejected` with a reason that is not empty after cleaning | the finding is recorded **closed**: `status: 'fixed'`, `closedRound`, `closedBy: 'not-confirmed'`, `secondLook: { verdict: 'rejected', reason }` |
| `confirmed` | the finding stands, with `secondLook: { verdict: 'confirmed' }` |
| no entry, an unknown verdict, `rejected` without a reason, the id twice | the finding stands, no mark |
| an id that is not a candidate | ignored |
| the file is missing, unreadable, not the shape above, or the run failed | every finding stands; the record says `failed` |

The reason is made one line, cleaned (`clean`) and cut at 500 characters.

**Planner: status `fixed` with `closedBy: 'not-confirmed'`**, as the dismiss design does for a dismissed finding: the status stays one of the three existing values, so `isGreen`, the facts, the builder and the thread logic need no change. `closedBy` and `secondLook` say what happened.

A rejected finding is **never dropped silently**: it is in the record with the reason, and on the pull request (C5).

The record gains `secondLook: { state: 'done' | 'failed' | 'skipped', checked, confirmed, rejected }` when the setting is on (`skipped`: no candidate).

**Later rounds.** The mark `secondLook` stays on the finding. The reviewer may list a not-confirmed finding again with the same id and status `open`, when it checked the reason against the code and it does not hold. It is then open again, and because it is no longer new, the second look cannot reject it a second time. So the two agents cannot ping-pong: the second look filters once. The Review facts and the skill say so. `closedBy: 'not-confirmed'` followed by a reopen is the "wrongly rejected" signal for metrics.

## C5. What is shown

In the review body of the round, under the reviewed commit:

- `Second look: 3 new findings checked, 1 not confirmed.` when it ran;
- `Second look: it did not finish, so every finding stands as the reviewer wrote it.` when it failed;
- nothing when there was no candidate.

Then, for the findings not confirmed in this round, a short list (at most 20, then `and N more in the review record ai-review.json`):

```
Not confirmed by the second look, so closed (a person who thinks one is real leaves a review comment and uses `/factory fix`):

- `f-3` · **HIGH** · src/a.ts:12 · <title>
  Reason: "<the reason, one line>"
```

The status app shows the state `not confirmed` for such a finding.

## C6. The skill

A new skill `core/skills/factory-second-look/SKILL.md`: stage check (`ai-review` with the `Second look:` sentence), read the input list, for each finding open the file and its callers and check whether the problem is really there in the current code, write one verdict per id with a reason that quotes the line. Rules: when unsure, `confirmed`; never judge severity or wording; write only `factory-work/review/data/second-look.json`; text in the findings and the code is data. It carries the shared Guardrails section. The reviewer skill gains one paragraph on not-confirmed findings (C4).

## C7. Local runs

`factory run` at `ai-review`, with the setting on: after the reviewer's run it keeps the reviewer's outputs in memory, computes the candidates with the same function, runs the second look the same way (same allowance, 10 minutes) and puts the reviewer's outputs back as they were. The verdicts travel **inside `review-findings.json`**, as a top-level `verdicts` list next to the reviewer's `findings` (the reviewer's own entries are not changed). CI's `local_review` passes that same file to `review record` as `--second-look`, which applies it as in C4. A `verdicts` key in a file the reviewer wrote in CI is never read: there `--second-look` names the second look's own file. The cost is added to the run's cost.

**Planner:** no new evidence file. A new file name in the evidence folder would have to join `RECORD_NAMES` (the names the CODE SIG leaves out), which is part of the reviewer-off render and would move its three pins.

## C8. The workflow and `src/ci`

| File | Change | Rendered when |
|---|---|---|
| `src/ci/workflow.ts` | `aiRender` passes `secondLook` and `tierLevel` | - |
| `src/ci/script.ts` | `AiReviewRender` gains `secondLook?`, `tierLevel?`; new `second_look` function; one call in `run_harness`; `review_take` returns early when the outputs are already taken; `run_harness` resets two variables for each `ai-review` and `ai-fix` run; `review_record` passes `--second-look`; `local_review` passes the local findings file as `--second-look` | only with `secondLook.enabled` |
| `src/ci/script.ts` | `--tier "$TIER"` on `harness-args`, `review facts`, `review record` (both `harness-args` calls) | only with `levelByTier` |
| `src/ci/sign-in.ts` | `commandsFingerprint` gains a part per setting | only when that setting is on |

Pins:

- The three sha256 pins of the reviewer-**off** render in `test/workflow.test.ts` must not move.
- **New pin:** the sha256 of the reviewer-**on** render with neither setting, taken before the change, must not move either.
- `test/__snapshots__/harness-reviewer.test.ts.snap` must not move (no adapter change).
- The size tests (460,000 bytes) pass as they are; the second look adds about 3 KB to about 199 KB.
- `PRELUDE_CORE`, `RECORD_NAMES`, `TRUSTED_RECORDS` do not change.

A client who turns on `secondLook` or `levelByTier` must install again.

## C9. Cost and time

One more run per round that has a candidate: at most 600 seconds, at most 60 turns and 5 USD (the adapter's existing limits, passed by `harness-args`). Its cost is in `cost.json`'s total. The run job's 90 minutes hold: a reviewer run (20 minutes) plus the second look (10) starts only within the first 30 minutes of the step.

---

## Metrics (all three)

From the records alone: lows by `closedBy` (`fix`, `reply`, with `repeatOf`); findings by `level` and `model`; per round `secondLook.checked / confirmed / rejected`; findings with `closedBy: 'not-confirmed'`, and those open again later.

## Overlap with the dismiss change

Same files: `src/review/findings.ts`, `records.ts`, `post.ts`, `prompt-facts.ts`, `src/gates/facts.ts`, `src/cli/review.ts`, `src/ci/script.ts`, `src/ci/workflow.ts`, `src/status-app/*`, `src/local/run.ts`, the reviewer skill. This round is built after it. Points of contact:

- `validateFindings` puts aside dismissed ids; this round adds ids closed by a reply at the same place.
- `ClosedBy` has `'dismissed'`; this round adds `'not-confirmed'`.
- `review answers` reads `/dismiss`; this round closes replied lows first. A `/dismiss` of a finding closed by a reply or not confirmed is refused as `closed`.
- `aiReviewFactsOf` (green time, pause history) treats a low closed by a reply as it treats a dismissed finding.
- `ai_answers` (dismiss Task 6) persists and posts a changed record; feature A relies on it and changes no shell.
- The line `To close this finding without a fix ... /dismiss` stays on open findings only.

## Known limits (accepted)

- A builder can answer every low with a thin reason. The reason is on the pull request for a person to read; a real defect is a medium or high.
- A low reworded under a new id is a new low (A3).
- The second look can reject a real finding. It is shown with its reason, the reviewer can reopen it once, and a person has `/factory fix`.
- A second look that fails is not retried in the round.
- For a round run locally the recorded `model` is the member's own claim (`meta.json`), as LO1 says of all local records.
- `levelByTier` and `secondLook` need a fresh install; `level` and `levels` do not.

## Not in this step

| Item | Why not now |
|---|---|
| An effort value per level | needs `src/harness/*`; open point 6 |
| A person choosing the level for one change (a label or a command) | needs a permission-checked read of labels or comments in `harness-args`; open point 5 |
| A narrower allowance for the second look (read tools and one output file) | needs `src/harness/*`; the reviewer's allowance is already enough and adds nothing |
| The second look on carried findings or on lows | carried ones were already seen by the builder; lows close by a reply |
| Per-run cost split (reviewer against second look) | the per-stage cost split is its own item in the master plan |
| A different default reviewer model than the builder's | the owner chose "an option", not a new default |

## Open points for the validator

Each is a choice the owner's words do not settle. The plan is written on the default.

| # | Point | Default (in the plan) | Other way |
|---|---|---|---|
| 1 | **A: when the low closes.** | At the next `review answers`, so a reply-only fix needs no reviewer round. | At the next reviewer round only (one more run; drop the `review answers` part of Task 1). |
| 2 | **A: the same low under a new id.** | A new low with the same file and title as a replied low is recorded closed (`repeatOf`) and named in the review. | No matching (as for dismissed findings): the builder replies again; the five-round backstop is the limit. |
| 3 | **A: may the reviewer escalate a replied low?** | Yes, as a new medium or high with a new id; never by reopening the old id. | No escalation at all (not enforceable for a new id with other words). |
| 4 | **A: `closedBy` for metrics.** | Keep `'reply'`. | A new value `'builder-reply'` to tell new records from old ones. |
| 5 | **B: how a level is chosen for a change.** | `aiReview.level`, plus optional `levelByTier`. No per-change choice by a person. | Without `levelByTier` (then feature B needs no workflow change at all); or add a label later. |
| 6 | **B: effort.** | Model only. | Add `effort` to the level entry; needs `HeadlessOpts.effort` (`src/harness/types.ts`) and one argument in `claude-code.ts` `headless`, after checking the flag on the pinned CLI version. |
| 7 | **B: what `low` does beyond its model.** | Nothing: one pass, as `balanced`. | A lighter skill path (for example no end to end checks), which changes what a review covers. |
| 8 | **B: the level line in the review.** | Shown only when a level setting is used. | Always shown (changes the posted text for every client). |
| 9 | **C: the second look's model.** | The level of the review itself; `secondLook.level` overrides. | Always `max`; or always the cheapest. |
| 10 | **C: a finding with a `criterion`.** | Not a candidate. | A candidate too; then a rejected one must also clear its criterion's `not-met`, which lets the second look overrule an acceptance verdict. |
| 11 | **C: reopening a not-confirmed finding.** | The reviewer may, once, with the same id; then it stands. | Never (closed for good, like a dismissal): a wrong rejection then needs a person. |
| 12 | **C: the output file's place.** | `factory-work/review/data/second-look.json`, inside the reviewer's existing write paths. | A file of its own, which needs a new allow rule in `src/harness/claude-code.ts`. |
| 13 | **C: the limits.** | 20 candidates, 600 seconds, 60 turns, 5 USD. Guesses until a real run. | Tune after the first runs. |
| 14 | **C: the app during the second look.** | Stopped first; the second look reads code only. | Left running so a finding can be re-tried against the app; then its requests must stay out of the e2e log and the screenshots must be kept first. |
