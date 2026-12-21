# AI reviewer round 2: lows, a reviewer model per review level, the second look. Design (2026-12-20)

Status: the owner decided the three features on 2026-12-20 (the quotes below are the owner's words). This document makes them exact. The planner checked each point against the code on branch `claude/project-thread-hadtn7`; where the code forced a choice it is marked **Planner**. An independent Opus validator then checked the design and the plan against the code (verdict: concerns) and decided the 14 points the owner's words do not settle; its decisions and its corrections are taken in here, and the decisions are listed under "Decisions (Opus validator, 2026-12-20)". The owner has not yet approved it in this exact form. Plan: `docs/superpowers/plans/2026-12-20-ai-reviewer-round2.md`.

It is built **after** a person's `/dismiss` (`2026-12-20-ai-reviewer-dismiss-design.md`, called "the dismiss design" below) on the same branch, and is written against the code as it will be then. It reverses none of its decisions. No part of it is built while the dismiss change is still being built.

Sources: the master plan's proposals b (verification run), c (reviewer model) and f (lows) under "AI reviewer hardening (2026-12-20)"; audit items G5/G6 (`2026-12-20-ai-reviewer-audit.md`) and PO4 (`2026-12-20-ai-reviewer-audit-part2.md`); practices 2 and 5 of `2026-12-20-ai-reviewer-industry-research.md`. Base design: `2026-12-16-ai-reviewer-design.md`.

## Words

- **Trusted code**: the factory CLI run from the default branch, and the trusted shell in `src/ci/script.ts`.
- **The record**: `factory-evidence/<change-id>/ai-review.json`, written only by trusted code.
- **The replies record**: `ai-review-replies.json`, finding id to `{ text, at }`. Written only by the trusted command `review replies`, from the file the builder wrote in its ai-fix run (`factory-work/review/replies.json`; in a local run `review-replies-input.json`). It keeps a reply only for a `low` of the latest record, with a text that is not blank, cleaned and cut at 2000 characters. From this change on it also ignores a factory-computed id (A4).
- **Factory-computed finding**: any id in `TRUSTED_FINDING_IDS` (`src/review/prompt-facts.ts`).
- **Review level**: `low`, `balanced` or `max`.
- **Tier**: the risk tier of a change (`low`, `medium`, `high`), computed by trusted code. Not the same thing as a review level, and in this step the tier does not choose the level (decision 5).

No agent gets a new right in any of the three features: no new allowed tool, file or command. `src/harness/*` does not change.

---

# A. Lows: a reply closes the low

Owner: "sure middle it is." The option, in the words the owner agreed to: "a low the builder replied to is closed by the reply. The reviewer cannot keep it open." Every low still gets a fix or a written reason, but a nit can no longer loop.

Today the builder may fix a low or reply with a reason; the next reviewer round accepts the reply (`accepted`) or keeps the low open; an open low keeps the review from green.

## A1. What counts as a reply

An entry for the finding's id in the replies record whose text is not blank. Nothing else: not a comment on the pull request, not a line in `findings.json`. `review replies` already refuses a blank text and an id that is not a `low` of the latest record, and it now keeps a reply only for a low that is `open` there (a low that is fixed or closed is counted as ignored, as a non-low is). So the builder cannot reply to a high, a medium or a decision. It does not yet refuse a factory-computed id; this change adds that (A4).

An id keeps its file and title for ever (D2 of the hardening), so a reply always belongs to the finding the builder read.

**The reply must be newer than the record.** The builder answers the latest record, so a reply closes a low only when its `at` parses and is later than the record's `at`. Both times are set by trusted code (`review replies` and `review record`). An older reply is a leftover: for example, a low that was fixed, then reopened by the reviewer, must not be closed by the reply written before. A reply that is not newer, or whose time does not parse, closes nothing.

## A2. When and where the low is closed

**Planner: at the next `review answers`, not at the next reviewer round.** `review answers` is the trusted command the run loop calls at the start of every iteration (CI and the CI part of local runs). It now first closes every low of the latest record that is `open` and has a reply:

```
status: 'accepted', closedRound: <the record's round>, closedBy: 'reply'
```

and computes `green` again as `isGreen(all findings, no decision counted as answered)`, the rule the dismiss design uses: a record with a decision never turns green this way. Then it reads decision answers and `/dismiss` comments as before. One function, `closeRepliedLows(rec, replies, now)`, does it; it also stamps `closedAt: <now>` (the time of the close, set by trusted code) on each low it closes; `review record` applies the same function to the previous record before it validates the new findings, so the rule holds even if `review answers` did not run in between.

Why here: when the builder only replied and changed no code, the change goes on with **no new reviewer round**. A round on unchanged code costs a run and can only raise new nits. When the builder also changed code, the record is for older code, so a reviewer round follows as today.

No workflow change is needed: after the dismiss change, `ai_answers` in the trusted shell already persists and posts whenever `review answers` changed the record.

**`closedBy` stays `'reply'`.** It already means "closed by a builder reply". From this change on, the reviewer's agreement is no longer part of it; the rule change is dated by this release. A count of lows by `closedBy` (`fix` against `reply`) is the number the owner wants.

## A3. The reviewer cannot keep it open

- `validateFindings` puts aside an entry whose id is closed by a reply in the previous record (`closedBy === 'reply'`), as it does for a dismissed id: not in the result, not counted as dropped. So the reviewer can neither reopen it nor raise its severity.
- The id is listed in `putAside` of the result, and `review record` prints one line on stderr per round: `put aside (closed by a person or a reply, cannot be reopened): <ids>`. It is not counted as dropped.
- `roundFindings` carries it closed.
- The reviewer's `accepted` status has no use any more (a replied low is closed before the reviewer sees it). The code path stays for old records.

**A real problem behind a low.** If the reviewer finds that a replied low is in fact a defect that must be fixed before merge, it raises a **new finding with a new id, as medium or high**, and says why the reply does not hold. That one the builder must fix. The serious-fingerprint pause (three rounds) limits abuse.

**The same low under a new id.** No matching (decision 2), as for dismissed findings. A **new** `low`, also one with the file and title of a low already closed by a reply, is a new, open low: the builder fixes it or replies again. The Review facts and the skill tell the reviewer not to report the same problem again as a low; a reviewer that does it anyway is stopped by the five-round backstop (A6). Known limit, accepted.

## A4. A held high or medium stays protected

- Only a finding whose **recorded** severity is `low` can be closed by a reply. Severity is held by trusted code and never lowered (D2), so the builder cannot reply away something recorded as high or medium, and a reviewer entry that sends a lower severity changes nothing.
- A reply entry for a high, a medium or a decision is never recorded (`review replies` keeps a reply only for a `low` of the latest record), and `closeRepliedLows` checks the severity again.
- **A factory-computed finding is never closed by a reply**, whatever its severity. Today `review replies` checks only "is a low of the latest record", so a factory-computed finding recorded as `low` could get a reply. This change closes that at both places: `review replies` ignores an id in `TRUSTED_FINDING_IDS`, and `closeRepliedLows` skips such an id even when an older replies record holds an entry for it.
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
- **The approved comment** keeps its count `N low answered`.

## A6. The pause and the green time

- **No-progress pause.** The dismiss change leaves the fingerprints of dismissed findings out of the history the pause looks at. The same now holds for a low closed by a reply. So a low that stayed open for rounds and was then answered does not hold the other findings at a pause. A low that is neither fixed nor answered for five rounds still pauses the review (the backstop).
- **`greenAt`** (the time a deploy or high-tier approval must be later than) is the latest of the record's `at`, the dismissal times (dismiss design) and, for every finding closed by a reply, its `closedAt` (the time the low was closed; for an older record without it, the `at` of the reply). An approval given while the low was still open does not count, and neither does one given after the reply but before `review answers` closed the low.
- **`repliesNewer`** is unchanged: a reply newer than the record, with something else still open on unchanged code, leads to a reviewer round as today. The validator asked whether the reply of a low it already closed could be left out of `repliesNewer`, to save that round. Checked against the code: not safely. An `ai-fix` run that only replied is not a fix-noop (`review_fix_noop` returns early when the replies record changed), so with `repliesNewer` false the next stage would be `ai-fix` again, and the run loop stops a stage that repeats (`stage ai-fix repeated without progress`, a failed job). So it stays as it is; see "Not in this step".

## A7. The skills

`factory-review`, "Previous findings": a low the builder answered in `ai-review-replies.json` is closed by the answer; do not list it; do not report it again as a low; when it is a real defect, raise a new medium or high with a new id and say why the answer does not hold. The status `accepted` is no longer used. `factory-build`, fix mode step 3: "the factory records the replies; a reply with a reason closes the low finding, and the reply is shown on the pull request."

The Review facts gain: `The builder answered these low findings with a reason, which closes them: L1, L2. Do not list them and do not report the same problem again as a low. If one is a real defect that must be fixed before merge, raise a new finding of severity medium or high with a new id and say why the reason does not hold.` Ids only, at most 20.

## A8. Backward compatibility

A change in flight: a low the reviewer kept open after a reply is closed by the next `review answers`. A record written before this change parses as before; feature A adds no record field.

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
```

| Key | Type | Meaning |
|---|---|---|
| `aiReview.level` | `low` \| `balanced` \| `max`, optional | the level of every review |
| `aiReview.levels.<level>.model` | model id, required inside an entry | the reviewer's model at that level |

**The level of a review** = `level`, else `max` when `depth` is `thorough`, else `balanced`. It comes from the config alone: the same for every change (decision 5; choosing it by risk tier is a follow-up for the owner).

**The model of a review** = `levels[level].model`, else `aiReview.model`, else the agent entry's model (in a local run: `factory run --model`, then the level's model, then `aiReview.model`, then `localModel`, then the agent entry's), else the harness's default.

**Nothing set means today's behaviour**: level `balanced` (or `max` for `depth: thorough`), the model as today.

**What a level does.** `low` and `balanced` are one pass; they differ only in the model the client names. `max` runs the two passes of the skill's "Thorough" section (today's `depth: thorough`) with its model. The level reaches the reviewer in the trusted Review facts (`Review level: max. Run the two passes of the Thorough section and merge them.`); the skill no longer reads `aiReview.depth` from `factory.yaml`.

**Planner: no effort setting in this step.** No harness adapter takes an effort value today, and adding one means `src/harness/types.ts` and `src/harness/claude-code.ts`. The level entry is a strict object with `model` only, so `effort` can be added later without a new shape (decision 6).

## B3. Validation

- Schema (`src/config/schema.ts`): strict objects, so an unknown level (`levels.medium`) or an unknown key (also `levelByTier`) is refused with zod's message. A model id is checked with the existing `modelId` pattern only (letters, digits and `. _ : / -`, 128 at most): it is rendered into no shell text here, but it is posted. The factory keeps **no list** of model names: ids differ per harness and provider, and the factory passes them through.
- `validate-config` (`aiReviewProblems`, only when the reviewer is on):
  - `aiReview.depth: thorough is the old name of level max; remove depth and set aiReview.level: max` when `depth` is `thorough` and `level` is set.
  - `aiReview.levels.<level>.model: claude-code on OpenRouter runs Claude models only: set model to an anthropic/ id` when the CI agent is `claude-code` with `openrouter-key` and the id does not start with `anthropic/` (the rule the agent entry has).
- `depth` stays accepted; it is the old name. The docs name `level`.

## B4. How it reaches the reviewer, and the workflow

The config is read by the trusted CLI from the default branch (`--config "$FACTORY_CONFIG"`), never from the change. `harness-args`, `review facts` and `review record` each compute the level with one function (`reviewLevel`), from the config alone.

- **Nothing in the workflow changes for feature B**: no new flag, no new shell text, and `commandsFingerprint` is as before. A client who sets `level` or `levels` does not install again; the next run reads the config from the default branch.
- **`src/harness/*` does not change.** `headless` already takes `model`.

No choice per change in this step, neither by the risk tier nor by a person (decision 5).

## B5. What is recorded and shown

- The record gains `level` and `model`, **both only when `aiReview.level` or `aiReview.levels` is set** (`levelsInUse`), so a client who sets neither gets a record with the keys it had before. `model` is written when, in addition, a model is named: for a CI round the model the config resolves; for a round a member ran locally, `meta.json`'s `localRun.model`. `depth` stays: `thorough` for level `max`, else `balanced`.
- The review body gains, under the reviewed commit: `Review level: max · model \`claude-opus-5-5\`.` (without a model: `Review level: max.`), only when the record has a `level`.
- Metrics: findings per level and model can be counted from the records alone.

## B6. Local runs and the status app

- `factory run` at stage `ai-review` uses the config's level and the model order in B2. There is no new flag.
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

Where: inside the reviewer's own guarded bracket in `run_harness` (stage `ai-review`), right after the reviewer's process ended and before the work folder is closed. It runs only when the reviewer's run ended with exit status 0, could be contained, and its output passed the output check of `run_harness` (`outputCheck`: a JSON object, no error marker); a reviewer run that failed gets no second look. A new shell function `second_look`:

1. takes the reviewer's outputs to `RUNNER_TEMP` (`review_take`, which also stops the app). From here on they are **final**: nothing the second run writes can change them;
2. asks the trusted CLI for the candidates: `review second-look ... --out <file>` writes the input list and prints how many. None: no run;
3. writes the list to `factory-work/review/second-look-input.json`, empties `factory-work/review/data/`;
4. builds the command with `harness-args --stage second-look` and runs it under a 600 second timeout, with no GitHub token, no git credential helper and no e2e log. A command that cannot be read, or is empty, is a warning and no run;
5. remembers where the run's result is (`SL_RESULT`). **It records no cost here.** `cost record` writes `factory-evidence/<id>/cost.json`, which is in the work tree, and the tamper check compares the whole work tree outside `factory-work/`: a cost written inside the bracket would be taken for a change by the reviewer and would turn every round with a second look into the tamper finding. So `run_harness` records the second look's cost after the bracket and its tamper check, right after the reviewer's own `cost record` (added to the change's total). A refused cost record is a warning;
6. keeps `factory-work/review/data/second-look.json` (a regular file, at most 1 MiB) for `review record`. A run that ends with exit status 0 but wrote no such file is a warning: every finding stands.

**Rights: the reviewer's allowance, unchanged, and less in effect.** `harness-args --stage second-look` builds the command with the same `reviewer` allowance (read tools, the reviewer's write paths, no git, no gh, no web, no push). No rule is added. The output file lies under `factory-work/review/data/`, which the reviewer may already write. The app is stopped before the run, so the two app commands reach nothing. `src/harness/*` does not change.

**The prompt** is the stage prompt with the skill `factory-second-look` and one more trusted sentence: `Second look: check the findings in factory-work/review/second-look-input.json against the code and write factory-work/review/data/second-look.json.`

**Input** (`second-look-input.json`): `{ "findings": [ { "id", "severity", "file", "line"?, "title", "body", "evidence"? } ] }`, the cleaned text of each candidate. The diff (`factory-work/review/diff.patch`), the changed files and the repository are there as for the reviewer.

**Output** (`data/second-look.json`): `{ "verdicts": [ { "id": "f-1", "verdict": "confirmed" | "rejected", "reason": "..." } ] }`. Only this shape is read: an object with a `verdicts` list. A bare list is not accepted (one shape, so a findings file cannot be read as a verdict file by accident).

**Everything in one bracket.** The tamper check after the bracket covers both runs: if either changed a file outside `factory-work/`, the round is the one high finding `reviewer-changed-files`, as today.

**`review second-look` reads the records before they are restored.** It runs inside the bracket, before `records_restore`, so the previous record and the replies record it reads are the files in the work tree, which the reviewer's run could have changed. That is harmless: its result only decides which findings the second run is asked about. `review record` chooses the candidates again itself, after the records were restored, and a changed record file is a change outside `factory-work/`, so the round is then the tamper finding anyway.

## C4. How trusted code applies it (fail closed)

`review record --second-look <file>` chooses the candidates again itself (the same function), then per candidate:

| What the file says | Result |
|---|---|
| `rejected` with a reason that is not empty after cleaning | the finding is recorded **closed**: `status: 'fixed'`, `closedRound`, `closedBy: 'not-confirmed'`, `secondLook: { verdict: 'rejected', reason }` |
| `confirmed` | the finding stands, with `secondLook: { verdict: 'confirmed' }` |
| no entry, an unknown verdict, `rejected` without a reason, the id twice | the finding stands, no mark |
| an id that is not a candidate | ignored |
| the file is missing, unreadable, not the shape above (also a bare list), or the run failed | every finding stands; the record says `failed` |

The reason is made one line, cleaned (`clean`) and cut at 500 characters.

**Planner: status `fixed` with `closedBy: 'not-confirmed'`**, as the dismiss design does for a dismissed finding: the status stays one of the three existing values, so `isGreen`, the facts, the builder and the thread logic need no change. `closedBy` and `secondLook` say what happened.

A rejected finding is **never dropped silently**: it is in the record with the reason, and on the pull request (C5).

The record gains `secondLook: { state: 'done' | 'failed' | 'skipped', checked, confirmed, rejected, model? }` when the setting is on (`skipped`: no candidate). `model` is the second look's model, for metrics: written for a round CI ran, when the state is not `skipped` and the config names one (the model of the second look's level, else `aiReview.model`, else the agent entry's). For a round a member ran locally it is left out: CI does not know which model the member's second run used.

**Later rounds.** The mark `secondLook` (`rejected`) stays on the closed finding. The reviewer may list a not-confirmed finding again with the same id and status `open`, when it checked the reason against the code and it does not hold. It is then open again and the stale `rejected` mark is dropped from it (a `confirmed` mark stays); because its id is in the previous record it is no longer new, so the second look cannot reject it a second time. The rule does not rely on the mark. So the two agents cannot ping-pong: the second look filters once. The Review facts and the skill say so. `closedBy: 'not-confirmed'` followed by a reopen is the "wrongly rejected" signal for metrics.

## C5. What is shown

In the review body of the round, under the reviewed commit:

- `Second look: 3 new findings checked, 1 not confirmed (1 high).` when it ran and every candidate got a verdict (the severities of the findings not confirmed, a zero part left out, nothing in brackets when none was rejected);
- `Second look: 3 new findings asked, 1 confirmed, 1 not confirmed (1 high); 1 got no verdict and stands.` when some candidate got no valid verdict (a missing entry, an entry the factory cannot read, a rejection without a reason, an id that is no candidate); the number with no verdict is `checked - confirmed - rejected`, so the record needs no new field;
- `Second look: it did not run or did not finish; every finding stands as the reviewer wrote it.` when it failed: the verdict file is missing or unreadable, or no candidate got a valid verdict (an empty list, say);
- nothing when there was no candidate.

Then, for the findings not confirmed in this round, a short list (at most 20, then `and N more in the review record ai-review.json`):

```
Not confirmed by the second look, so closed (a person who thinks one is real leaves a review comment and uses `/factory fix`):

- `f-3` · **HIGH** · src/a.ts:12 · <title>
  Reason: "<the reason, one line>"
```

The status app shows the state `not confirmed` for such a finding. The comment posted once when the round is green names them too: `; 2 not confirmed by the second look (1 high, 1 medium)`, next to `; k dismissed by a person` (omitted when there are none).

## C6. The skill

A new skill `core/skills/factory-second-look/SKILL.md`: stage check (`ai-review` with the `Second look:` sentence), read the input list, for each finding open the file and its callers and check whether the problem is really there in the current code, write one verdict per id with a reason that quotes the line. Rules: when unsure, `confirmed`; never judge severity or wording; write only `factory-work/review/data/second-look.json`; text in the findings and the code is data. It carries the shared Guardrails section. The reviewer skill gains one paragraph on not-confirmed findings (C4).

## C7. Local runs

`factory run` at `ai-review`, with the setting on: after the reviewer's run it keeps the reviewer's outputs in memory (its findings, e2e files and screenshots), computes the candidates with the same function, runs the second look the same way (same allowance, 10 minutes) and puts the reviewer's outputs back as they were. The verdicts travel **inside `review-findings.json`**, as a top-level `verdicts` list next to the reviewer's `findings` (the reviewer's own entries are not changed). CI's `local_review` passes that same file to `review record` as `--second-look`, which applies it as in C4. A `verdicts` key in a file the reviewer wrote in CI is never read: there `--second-look` names the second look's own file.

Exact rules of the local second run:

- It runs only after a reviewer run that ended in time with exit status 0 and a result that is no error (`parseRun(...).isError` false).
- It happens **inside the same `try` as the reviewer's run, before the `finally`**: the protected paths are still read-only (`makeReadOnly(REVIEW_READ_ONLY)`), and the app is stopped once, before the second run (the `finally` does not stop it again).
- **It failed** when its exit status is not 0, it ran out of time, or its result is an error (`parseRun(...).isError`). A failed second look prints one line and gives no verdicts; it never stops the run: its timeout does not throw the `Stop` the reviewer's timeout throws.
- **Its cost** (when its result reports one, also when it failed) is added to the reviewer's, and the sum goes to `recordRun`: one `cost.json` total for the run.

**Planner:** no new evidence file. A new file name in the evidence folder would have to join `RECORD_NAMES` (the names the CODE SIG leaves out), which is part of the reviewer-off render and would move its three pins.

## C8. The workflow and `src/ci`

| File | Change | Rendered when |
|---|---|---|
| `src/ci/workflow.ts` | `aiRender` passes `secondLook` | - |
| `src/ci/script.ts` | `AiReviewRender` gains `secondLook?`; new `second_look` function; one call in `run_harness`; the second look's `cost record` in `run_harness`, right after the reviewer's own; `review_take` returns early when the outputs are already taken; `run_harness` resets three variables (`SL_FROZEN`, `SL_OUT`, `SL_RESULT`) for each `ai-review` and `ai-fix` run; `review_record` passes `--second-look`; `local_review` passes the local findings file as `--second-look` | only with `secondLook.enabled` |
| `src/ci/sign-in.ts` | `commandsFingerprint` gains the part `second-look` | only with `secondLook.enabled` |

Feature B changes nothing in `src/ci` (B4).

Pins:

- The three sha256 pins of the reviewer-**off** render in `test/workflow.test.ts` must not move.
- **New pin:** the sha256 of the reviewer-**on** render without `secondLook` (three values: the default render and one per harness) must not move either. The pin is its own commit, made by the coordinator after the dismiss change has fully landed and before any task of this round (plan Task 0), so the values are those of the code this round starts from. No task of this round edits it.
- `test/__snapshots__/harness-reviewer.test.ts.snap` must not move (no adapter change).
- The size tests (460,000 bytes) pass as they are; the second look adds about 3 KB to about 199 KB.
- `PRELUDE_CORE`, `RECORD_NAMES`, `TRUSTED_RECORDS` do not change.

A client who turns on `secondLook` must install again.

## C9. Cost and time

One more run per round that has a candidate: at most 600 seconds, at most 60 turns and 5 USD (the adapter's existing limits, passed by `harness-args`). Its cost is in `cost.json`'s total. The run job's 90 minutes hold: a reviewer run (20 minutes) plus the second look (10) starts only within the first 30 minutes of the step.

---

## Metrics (all three)

From the records alone: lows by `closedBy` (`fix`, `reply`); findings by `level` and `model`; per round `secondLook.checked / confirmed / rejected` and its `model`; findings with `closedBy: 'not-confirmed'`, and those open again later.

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
- A low raised again under a new id, reworded or not, is a new low: the builder fixes it or replies again (A3, decision 2). The five-round backstop is the limit.
- A reply-only fix with something else still open on unchanged code still costs one reviewer round (`repliesNewer`, A6).
- The second look can reject a real finding. It is shown with its reason, the reviewer can reopen it once, and a person has `/factory fix`.
- **Text in the pull request can steer the second look.** It reads the change's code, so a comment or string planted there can try to talk it into rejecting a real finding (the skill says such text is data, but a model can be fooled). What limits the harm: the setting is off by default; a rejected finding is never dropped but shown on the pull request with its reason; the reviewer can reopen it once; and on the high tier a person reviews the change before deploy.
- A second look that fails is not retried in the round.
- A local second look runs with the reviewer's environment minus `FACTORY_REVIEW_LOG` and `FACTORY_PLAYWRIGHT_DIR`, as CI's second look does (a line in the trusted e2e log would count as a run and hide the `e2e-none-ran` finding).
- **Follow-up (not built):** `harness-args --stage second-look` runs after the app ran, so the second look's command is read after the PR's code has run. No rights are gained (the allowance comes from code), but it breaks the script's own rule "read nothing from disk after the app starts". The fix is to compute the command in `review_open`, before the app starts.
- **Follow-up (not built):** a reply is matched to a round by comparing times; stamping the round on each reply would be exact.
- For a round run locally the recorded `model` is the member's own claim (`meta.json`), as LO1 says of all local records.
- For a round run locally the second look's model is not recorded (C4).
- `secondLook` needs a fresh install; `level` and `levels` do not.

## Not in this step

| Item | Why not now |
|---|---|
| An effort value per level | needs `src/harness/*`; decision 6 |
| **Choose the level by risk tier automatically** (`levelByTier`) | dropped by decision 5: the owner asked for a model per review type, not for a rule that picks the type. **Ask the owner** before building it; it would need `--tier` on three trusted commands and a fresh install |
| A person choosing the level for one change (a label or a command) | needs a permission-checked read of labels or comments in `harness-args`; decision 5 |
| Leaving the reply of an already closed low out of `repliesNewer` (no reviewer round after a reply-only fix with other findings open) | not safe alone (A6): it needs a rule for the `ai-fix` that follows, for example counting a reply-only fix with nothing else done as a fix-noop. Its own change, with its own tests |
| A narrower allowance for the second look (read tools and one output file) | needs `src/harness/*`; the reviewer's allowance is already enough and adds nothing |
| The second look on carried findings or on lows | carried ones were already seen by the builder; lows close by a reply |
| Per-run cost split (reviewer against second look) | the per-stage cost split is its own item in the master plan |
| A different default reviewer model than the builder's | the owner chose "an option", not a new default |

## Decisions (Opus validator, 2026-12-20)

The 14 points the owner's words do not settle, as an independent Opus validator decided them after checking the design and the plan against the code. Points 1, 3, 4 and 6 to 14 keep the planner's default; points 2 and 5 do not.

| # | Point | Decision | Reason |
|---|---|---|---|
| 1 | A: when the low closes | **Default kept:** at the next `review answers`. | A reply-only fix then needs no reviewer round, and no workflow change. |
| 2 | A: the same low under a new id | **Changed: no matching.** A new low is open, whatever its file and title (`repeatOf` is dropped). | The same rule as for dismissed findings; one rule less in trusted code, and the five-round backstop already limits a loop. |
| 3 | A: may the reviewer escalate a replied low | **Default kept:** yes, as a new medium or high with a new id; never by reopening the old id. | A real defect must not be lost behind a reply; a new id with other words cannot be forbidden anyway. |
| 4 | A: `closedBy` for metrics | **Default kept:** `'reply'`. | No new value to migrate; the release date tells old records from new ones. |
| 5 | B: how a level is chosen for a change | **Changed: `levelByTier` is dropped.** `aiReview.level` alone. | The owner asked for a model per review type, not for a rule by tier; without it feature B needs no workflow change and no fresh install. By tier: ask the owner. |
| 6 | B: effort | **Default kept:** model only. | An effort value needs `src/harness/*`, which this round does not touch. |
| 7 | B: what `low` does beyond its model | **Default kept:** nothing; one pass, as `balanced`. | A lighter path would change what a review covers, which nobody asked for. |
| 8 | B: the level line in the review | **Default kept:** shown only when a level setting is used. | A client who sets nothing sees no changed text. |
| 9 | C: the second look's model | **Default kept:** the level of the review; `secondLook.level` overrides. | A weaker model here could wave real problems through. |
| 10 | C: a finding with a `criterion` | **Default kept:** not a candidate. | The second look must not overrule an acceptance verdict. |
| 11 | C: reopening a not-confirmed finding | **Default kept:** the reviewer may, once, with the same id. | A wrong rejection is corrected without a person, and the two agents cannot ping-pong. |
| 12 | C: the output file's place | **Default kept:** `factory-work/review/data/second-look.json`. | Inside the reviewer's existing write paths: no new allow rule. |
| 13 | C: the limits | **Default kept:** 20 candidates, 600 seconds, 60 turns, 5 USD. | Guesses until a real run; tune after the first runs. |
| 14 | C: the app during the second look | **Default kept:** stopped first. | The second look reads code only; a running app would need its requests and screenshots kept apart. |

Corrections the validator required, taken in above: the second look's cost is recorded after the tamper check (C3, C8); a factory-computed finding is never closed by a reply (A4); `level` and `model` are in the record only when a level setting is used (B5); the reviewer-on pin is its own commit before this round (C8); the local second look's failure and cost rules (C7); an empty second-look command is a warning (C3). Also taken: only the `{ "verdicts": [...] }` shape is read (C3, C4); the second look runs only after a reviewer output that passed the output check (C3); the second look's model is in the record (C4); the known limit on text in the pull request. Not taken: the change to `repliesNewer` (A6, "Not in this step").
