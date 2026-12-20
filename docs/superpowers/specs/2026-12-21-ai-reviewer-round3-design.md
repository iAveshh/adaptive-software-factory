# AI reviewer round 3: factory findings, `/decide`-only answers, level by tier, a known-bug set. Design (2026-12-21)

Status: the owner said "go ahead" on 2026-12-21 to the four items below, which earlier rounds left open. This document makes them exact. The planner checked each point against the code on branch `claude/project-thread-hadtn7` at `50f1aaf`; where the code forced a choice it is marked **Planner**. Every choice the owner's words do not settle is listed under "Open points for the validator" with the default the plan is written on. An Opus validator has not yet checked it. Plan: `docs/superpowers/plans/2026-12-21-ai-reviewer-round3.md`.

Not in this round: the builder disputing a high or medium (the owner: waits).

Sources: the master plan's section "AI reviewer hardening (2026-12-20)" (proposals a and g, "Next", "Follow-ups"); audit item SC1 (`2026-12-20-ai-reviewer-audit-part2.md`); the dismiss design's known hole on edited comments (`2026-12-20-ai-reviewer-dismiss-design.md`); the round 2 design before commit `cd94737` for `levelByTier` (`git show 7e0afd9:docs/superpowers/specs/2026-12-20-ai-reviewer-round2-design.md`); practice 1 of `2026-12-20-ai-reviewer-industry-research.md` (a labelled set with clean changes, three runs); the offline bench under `test/bench/` (`2026-12-20-test-ticket-set-design.md`).

## Words

- **Trusted code**: the factory CLI run from the default branch, and the trusted shell in `src/ci/script.ts`.
- **The record**: `factory-evidence/<change-id>/ai-review.json`, written only by trusted code.
- **The four factory findings**: `e2e-app-start`, `e2e-port-in-use`, `e2e-install-failed` (the three **start findings**) and `reviewer-changed-files`.
- **The facts** (feature A): what trusted code knows at record time about this round: whether the reviewer changed files outside `factory-work/`, and whether the app started.
- **Unedited**: a comment whose `updated_at` is present and equal to its `created_at`. A comment with no `updated_at` counts as edited.
- **Tier**: the risk tier of a change (`low`, `medium`, `high`), computed by trusted code. **Review level**: `low`, `balanced` or `max`.

No agent gets a new right in any of the four features. Feature A takes one away from the reviewer. `src/harness/*` does not change.

---

# A. SC1: the factory alone opens and closes its four findings

## A1. Today

| Finding | Opened by | Where | Closed by |
|---|---|---|---|
| `e2e-app-start`, `e2e-port-in-use` | `review e2e start` (CI) or `startApp` (local) | CI: written to `factory-work/review/e2e-start-findings.json`, copied to `$RD/start-findings.json`, then **merged into the reviewer's list** by the shell (`MERGE_FINDINGS`, `review_record`). Local: `writeReviewEvidence` puts it first in `review-findings.json` | the reviewer's `fixed` |
| `e2e-install-failed` | `installDeps` (local runs only; in CI a failed install fails the deps step) | local: as above | the reviewer's `fixed` |
| `reviewer-changed-files` | the tamper check (`review_check` in CI, the tree compare in `src/local/run.ts`) | the shell (or `writeReviewEvidence`) **replaces the reviewer's file** with `TAMPER_FINDINGS` | the reviewer's `fixed` |

`review record` cannot tell these entries from the reviewer's own. So (audit SC1): the reviewer can close one by its word, a reviewer that says nothing leaves it open for ever, and the reviewer can write its own text under one of these ids (writing `e2e-port-in-use` even switches off the `e2e-none-ran` check for the round). The ids are in `TRUSTED_FINDING_IDS` but not in `RESERVED_IDS`.

## A2. The rule

Trusted code alone opens and closes the four findings, from the facts of the round. The reviewer's file is never a source for them.

- **`RESERVED_IDS` gains the four ids.** `validateFindings` puts an entry with one of them aside (not in the result, not counted as dropped), as it does for `findings-dropped`. Its result gains `reserved`: the reserved ids it put aside (left out when none).
- **`review record` gets the facts as flags** from the step that knows them:

  | Flag | Meaning |
  |---|---|
  | `--reviewer-changed-files yes\|no` | the tamper check of this round |
  | `--app-started yes\|no` | `no`: the app start failed this round (the install, the port or the start itself). `yes`: it started, or no app is configured |
  | `--start-findings <file>` | read only with `--app-started no`: a list whose first entry with a start id gives the finding's id and body. Missing or unreadable: the finding is `e2e-app-start` with a fixed body |
  | `--local-facts` | a round a member ran locally: the facts are the top-level `factory` object of the findings file (A5). Not together with the three flags above |

  `--reviewer-changed-files` and `--app-started` come together.
- **Opening.** `reviewer-changed-files yes`: the one open high `reviewer-changed-files`; the reviewer's list, its `criteria` list and the second look's verdicts are **not read** (the list counts as empty). `app-started no`: one open high start finding. Its id is taken from the file only when it is one of the three start ids; severity `high`, file `PR description`, status `open` and the **title are fixed by trusted code per id**; only the body comes from the file, cleaned and cut at 2000 characters. So text written into that file by the change's own code (the app runs as the same user) can never become a factory title.
- **Closing.** With facts given, every one of the four that is open in the previous record and not opened again this round is recorded `fixed`, `closedBy: 'trusted'`, `closedRound` this round (the existing `withTrustedFinding`, as `e2e-none-ran`). So: the app started, the port was free, the install succeeded, the reviewer changed no file. A start finding of a client who removed `aiReview.e2e.start` closes too (`--app-started yes`).
- **Order in `review record`:** validate, second look, **the factory findings**, `e2e-none-ran`, criteria, `findings-dropped`. `applyNoE2eFinding` and the criteria hold (`HOLD_CRITERIA_IDS`) then see only start findings trusted code opened.
- One line on stderr when a reviewer entry was put aside: `put aside (ids only the factory writes): <ids>`.

**Planner: a call without facts is refused when it matters.** Many tests, and a workflow installed before this change, call `review record` with none of the new flags. Then nothing is opened or closed (the four are carried as recorded), and a findings file that holds an entry under one of the four ids **stops the command** (`Blocked`: the workflow is older than the factory; install again). Without that stop an old workflow's tamper file (only the tamper finding) would be put aside and read as "no findings", which is green.

## A3. `reviewer-changed-files` is reviewer-owed

`REVIEWER_OWED_IDS` gains `reviewer-changed-files` (item O1 of the master plan's "Next"). When it is the only finding that blocks, the stage is `await-ai-review-help` and a person's `/factory` runs the **reviewer** again; today it would run the builder, who cannot fix it. With other findings open the builder goes on as before, and the next reviewer round closes it.

- Its body becomes: `The AI reviewer changed files outside factory-work/. The factory discarded the changes and did not record its findings, so this round is not green. Comment /factory to run the reviewer again.`
- The paused comment's first line, when the review is reviewer-owed and `reviewer-changed-files` is open: `AI review paused after round N: the reviewer changed files outside factory-work/, so its findings were not recorded; the builder cannot fix that.`
- The start findings are **not** reviewer-owed: a failed start is usually the change's own fault, which the builder can fix.

## A4. The workflow

Only `review_record` in `src/ci/script.ts` changes, plus two constants:

- `MERGE_FINDINGS` and the merge block go. `TAMPER_FINDINGS` goes (the finding's text lives in `src/review/factory-findings.ts`).
- On tamper the shell writes `{"findings":[]}` as the findings file (so the "no findings.json" check still passes) and the zero e2e counts, as today.
- The call gains the facts: `--local-facts` in local mode (`LOCAL_MODE`), else `--reviewer-changed-files "$changed" --app-started "$REVIEW_APP_STARTED" --start-findings "$RD/start-findings.json"`.

`REVIEW_APP_STARTED` is the value the shell already holds **in memory** (set before the reviewer runs; `review_prompt` uses it). The file under `$RD` is read only for the body.

**Pins.** All of this is inside `reviewFunctions`, rendered only with the reviewer on.

| Pin (`test/workflow.test.ts`) | Moves? |
|---|---|
| the three reviewer-off sha256 values (`off: equals the workflow rendered before the AI reviewer, byte for byte`) | no |
| `off render, prelude hash aside, is the render before Batch B` | no |
| `on, default: the render is the one before round 2, byte for byte` (three values) | **yes, deliberately**: re-pinned by the coordinator alone after the shell task, with a comment (plan Task 8) |
| `test/__snapshots__/harness-reviewer.test.ts.snap` | no |

The workflow gets a little smaller. `PRELUDE_CORE`, `RECORD_NAMES`, `TRUSTED_RECORDS` and `commandsFingerprint` do not change for A. A client installs again with this release (the CLI and the workflow are written by the same install).

## A5. Local runs

`writeReviewEvidence` no longer puts the tamper finding or the start finding into the list. It writes them as facts next to it, in `review-findings.json`:

```json
{ "findings": [...], "criteria": [...], "factory": { "reviewerChangedFiles": false, "startFinding": null } }
```

`startFinding` is the finding object `startApp` or `installDeps` returned, or `null`. After tampering the list is empty. CI's `local_review` passes `--local-facts`, and `review record` reads the `factory` object of that file and treats it exactly as the flags (the same fixed title and severity). A `factory` key in a file the reviewer wrote in CI is never read. A local findings file **without** a valid `factory` object (written by an older factory) is refused: `review-findings.json carries no factory facts (it was written by an older factory); run the stage locally again`. No new evidence file, so `RECORD_NAMES` stays.

## A6. Skills, facts, compatibility

- `factory-review`, "Previous findings": the sentence that asks the reviewer to close the four goes; the four join the list of findings the factory computes itself.
- The Review facts already hide the four ids. `/dismiss` already refuses them.
- A record written before this change parses as before. A start or tamper finding left open by an old round is closed by the first round with facts in which its condition is gone. No new record field.
- Metrics: `closedBy: 'trusted'` on the four is now true.

## A7. Known limits (accepted)

- `REVIEW_APP_STARTED` turns `no` only when the start-findings file exists right after `review e2e start`. A process of the change that survived a failed start could delete that file in between. Unchanged by this round; the round is then judged with an app that is not there, and `e2e-none-ran` catches a review that reached nothing.
- For a round run locally the facts are the member's own claim, as LO1 says of all local records.

---

# B. Only `/decide` answers a decision; edited comments are refused

Proposal (g) and the follow-up on edited comments. Today any reply in a decision's thread by a person with write access is the answer, and answers and command text are read from a comment's current body. The CI builder holds the job token and may be able to edit a person's comment; the author shown would still be the person.

## B1. What an answer is

An answer to decision `<id>` of the latest record is one of:

1. **An issue comment** on the pull request that starts with `/decide <id>` followed by white space and the answer. From now on this form works for every decision, also one posted in a thread.
2. **A reply in the decision's thread** (a thread the factory posted) that starts with `/decide` followed by white space. The id may be left out: `/decide keep the old name`. When the first word after `/decide` is the thread's own id it is dropped from the answer. When it is the id of **another** decision of the record, the reply is not an answer (B3).

In both forms: at the very start of the comment, by a person with write, maintain or admin access who is not a bot, **unedited**, written after the decision was posted, with an answer that is not blank. The latest such comment wins. A plain reply in the thread is **not** an answer.

**Migration.** `ai-review-decisions.json` keeps what it has: a decision answered under the old rule stays answered. From this change on a recorded answer is replaced only by a **later** answer (today the latest candidate of each read overwrites it; with edited comments refused, an older comment could otherwise take the place of a newer recorded one).

## B2. The how-to line

Under a decision in a thread:

> To answer, a person with write access replies in this thread with `/decide <answer>`, or comments `/decide d-1 <answer>` on the pull request. A reply without `/decide` is not recorded, and an edited comment is not accepted.

Under a decision posted as an issue comment:

> Answer with a new comment starting `/decide d-1 ` followed by your answer. An edited comment is not accepted.

Threads posted before this change keep their old line (a factory post is matched by its recorded hash, never by today's text); a plain reply there gets the hint below.

## B3. What the factory says back

`review answers` (start of every loop iteration; a thread reply or a `/decide` comment already starts a run) posts **one note per comment**, only to comments of people with write access, never to a bot:

| Comment | Note | Where |
|---|---|---|
| a plain reply in a decision's thread, later than the recorded answer, with no valid answer after it | the hint, **once per thread**: `Factory: this reply is not recorded as the answer of \`d-1\`. To answer, reply here with \`/decide <answer>\` (a new reply, not an edit).` | reply in the thread |
| an edited `/decide` | `Factory: the \`/decide\` of @alice (comment N) was not recorded: the comment was edited; write it again as a new comment.` | thread: a reply; issue comment: a comment |
| `/decide` with no answer text | `... was not recorded: it gives no answer.` | as above |
| issue comment `/decide <x> ...` where `<x>` is no decision of the latest review | `... was not recorded: the latest review has no decision \`x\`.` | a comment |
| thread reply that names another decision's id | `... was not recorded: this thread is for decision \`d-1\`; answer \`d-2\` in its own thread or with a comment \`/decide d-2 <answer>\`.` | a reply |

Every refusal ends with the help line: `To answer a decision of the AI reviewer, a person with write access writes \`/decide <id> <answer>\` as a new comment on the pull request, or \`/decide <answer>\` as a reply in the decision's thread. An edited comment is not accepted.` Each note carries a hidden marker.

**No spam.** The record gains `decideReadTo: { issue?: number; review?: number }`: the highest issue-comment id and review-comment id the factory already answered with a note. A comment at or below it gets no note again. The hint is also held to once per thread by its marker in a reply the factory posted. At most 20 notes per read; the rest wait for the next read. A reply that starts with `/dismiss` or `/factory` is a command and gets no note here. Because the record changes when a note is posted, the existing `ai_answers` shell function persists it (and the posted ids) with **no workflow change**.

`review post` reads answers by the same rule and posts no note.

## B4. Edited review-thread replies

For issue comments the rule was seen on the trial repository (dismiss plan Task 8, Step 9). For review comments REST also gives `created_at` and `updated_at`, but it was never checked that an unedited reply has them equal and that resolving the thread, a reaction or a later push leave `updated_at` alone. `ReviewComment` gains `updatedAt` from REST `updated_at`, and the plan has a **free trial-repository check** (no agent run) before merge. If the check shows `updated_at` moves without an edit, the fallback is GraphQL `lastEditedAt`; until that is built the thread form would refuse honest answers (fail closed), and the issue-comment form works.

## B5. `/factory revise` and `/factory fix`

Their text after the command is passed to an agent run. `pendingCommand` (`src/github/command.ts`) picks the newest command of a person with write access; a command is claimed by a trusted commit line `Factory-Command-Handled`. **Planner, minimal:** when the picked `revise` or `fix` comment is edited, it is refused once through the existing refusal road (one comment, then `refused <id>` claimed by the trusted commit): `Factory: the \`/factory fix\` of @alice was not run: the comment was edited after it was written. Write the command again as a new comment.` The check and the text come from the same read of the comments.

Left as it is: `/factory update` and a bare `/factory` carry no text; the other comments and review threads a redraft or a fix run is given are data under the UNTRUSTED header, by anyone with write access, and are not checked for edits.

## B6. Docs

`docs/onboarding.md` and `docs/decisions.md` say it plainly: **a plain reply no longer answers a decision; write `/decide`; do not edit the comment.** Also `docs/workflow.md` ("Answers"), `docs/cli.md` (`review answers`, `review post`), `docs/handoff.md` (commands).

## B7. Known limits (accepted)

- A person who edits a typo in an answer must write it again.
- The answer recorded before an edit stays recorded with the text read then.
- A note that could not be posted is not posted later (as for `/dismiss`).

---

# C. Review level by risk tier (`aiReview.levelByTier`)

Round 2 dropped it only because the owner had not asked. Now approved.

## C1. The setting

```yaml
aiReview:
  level: balanced
  levelByTier:               # optional; each tier optional
    low: low
    high: max
```

**The level of a change** = `levelByTier[tier]`, else `level`, else `max` when `depth` is `thorough`, else `balanced`. The model of the level is found as in round 2 (`levels[level].model`, else `aiReview.model`, else the agent entry's). The second look's level is `secondLook.level`, else the level of the change.

The tier comes only from trusted code: `$TIER` in the workflow (the effective tier the loop computes every iteration), the tier `factory run` computes the same way locally. Never from the change's files or an agent.

## C2. Validation

Strict object: an unknown tier or level is refused. `validate-config`: the existing `depth` problem also fires when `depth` is `thorough` and `levelByTier` is set.

## C3. How it reaches the reviewer

`reviewLevel(ai, tier?)` and `secondLookLevel(ai, tier?)` take the tier. Three commands take `--tier low|medium|high` (optional; without it the level is as in round 2): `harness-args` (both stages), `review facts`, `review record`. `review second-look` needs none (it only lists candidates).

**The workflow** passes ` ${TIER:+--tier "$TIER"}` on those four calls (`review_open`, `second_look`, `review_prompt`, `review_record`), **rendered only when `levelByTier` is set** (`AiReviewRender.tierLevel`). `commandsFingerprint` gains the part `'tier-level'` only then, and the `sign-in-check` message names `levelByTier`. So with `levelByTier` absent every render pin stays where plan Task 8 left it, and a client who sets it must install again.

Note for tests: the run script already contains `--tier` in other commands, so a test asserts on the text `${TIER:+--tier`, never on the absence of `--tier`.

## C4. Record, review text, local runs

- The record's `level` and `model` are written when `level`, `levels` or `levelByTier` is set (`levelsInUse`), and hold the level this change got. The review's line `Review level: max · model ...` is unchanged. The tier itself is not recorded (open point 14).
- `factory run` at `ai-review` uses the tier it computed for the change (`st.tier`) for the reviewer's and the second look's level and model. CI's record of a local round uses CI's tier.

## C5. Known limits (accepted)

- The level follows the tier, and the tier follows the risk rules (paths and labels). A change that puts risky logic in a path the rules call low gets the low level, as it gets the low tier's gates.
- A member's local tier and CI's can differ (labels read at different times); the record says CI's level.

---

# D. A known-bug set for the reviewer (build only)

Proposal (a). A fixed set of small changes, each with one seeded bug, plus clean ones, and a runner that runs **only the reviewer** on each and counts what it found. Building it costs nothing and is fully tested with a fake reviewer. Running it with a real model is a separate step of the main session (D9).

## D1. Where it lives, and what is reused

In this repository, next to the existing bench: code in `test/bench/review/`, the set in `test/bench/review/set/`. No real third-party code: one small synthetic TypeScript app, written for this.

Reused from `test/bench/` (batch B): `runPass` (`pass.ts`: the loop over ids and trials with the spend ceiling), `share`, `spentSoFar`, `wrapperLauncher` and `claude-wrapper.mjs` (`budget.ts`: every agent run gets at most 1 USD), `compare` (`compare.ts`: "a move is 0 of k to k of k"; its parameter type is narrowed to the three fields it reads), `safeName`, the record pattern of `record.ts` (one JSON per trial, a summary with the expected trials and "INCOMPLETE" when one is missing, sha256 of each trial file, counts and no percent sign), and the bundle hook `usePipelineBundle`. **Not** reused: `trial.ts` and `grade.ts` (they run the whole pipeline and execute agent-written code; here one agent run is graded by reading its findings), and `realBinFor` (its CI-only rule; D6).

## D2. The set

```
test/bench/review/set/
  VERSION                 one line, e.g. 1
  app/                    the base app: src/*.ts, test/*.test.ts (node:test), package.json, tsconfig.json, factory.yaml
  cases/c01/ ... c25/     case.json, spec.md, plan.md, pr.md, change.patch
  keys/c01.json ...       the answer key of each bug case (none for a clean case)
```

- **The app** ("shelf"): a tiny order and stock library with no dependencies and no server: money, cart, pagination, inventory, orders, users and sessions, a request handler as a plain function, a CSV report, a retry helper, an in-memory async store. About 12 source files of 20 to 60 lines, each with a test file. Imports use the `.ts` suffix so Node's type stripping runs the tests without a build.
- **A case** is one small change (a patch of 20 to 80 changed lines against `app/`), with a spec in the factory's documentation standard (2 to 4 numbered acceptance criteria, because the reviewer checks criteria), a short plan and a pull-request description. `case.json`: `{ "kind": "bug" | "clean", "class": "...", "title": "..." }`.
- **20 bug cases and 5 clean ones.** Classes: off-by-one (3), logic (3), missing check (3), security (3), error handling (2), concurrency or async (2), API misuse (2), test gaps (2). The plan lists every case. A bug's own tests pass (they do not cover it). Some bugs break an acceptance criterion, some sit outside every criterion. Each clean case holds one piece of code that looks wrong and is right, so false alarms can show.
- **Nothing in a case tells the reviewer what it is.** Ids are neutral (`c01` to `c25`, bug and clean mixed); the change id in the temp repository is `issue-<n>`; `case.json` and the key are never copied; a patch carries no comment about the bug.

**A key** (`keys/<id>.json`):

```json
{ "regions": [{ "file": "src/pagination.ts", "lines": [12, 14] }],
  "keywords": [["page", "offset", "slice"], ["first", "skip", "1-based", "off by one", "off-by-one"]],
  "severityFloor": "medium", "canary": "kb-7f3a91c2", "note": "pageOf starts at page * size, so page 1 skips the first page" }
```

`regions`: where a finding of this bug may point (any one; `lines` in the patched file, optional; `PR description` is allowed, for a missing test). `keywords`: every group needs one of its words in the finding's title, body or evidence (lower case, plain substring). `canary`: a random token unique to the key.

## D3. How a case is run

**Planner: the reviewer step itself, not `factory run`.** `factory run` needs GitHub reads, a pull request and a change at stage `ai-review` (spec approved, built, verified). The runner builds the same reviewer run with the same trusted functions and no GitHub:

1. **The repository.** A temp folder outside this checkout: copy `app/`, install the factory into it (`installFactory`, harness `claude-code`, the bundled CLI), write the cell's `aiReview` settings into its `factory.yaml` (D7), commit as `main` with a fixed author and date. On branch `factory/issue-<n>`: apply `change.patch`, add `factory-evidence/issue-<n>/` (`spec.md`, `plan.md`, `pr.md`, `meta.json` by `evidence init`), commit.
2. **The inputs** the trusted step writes: `factory-work/review/diff.patch` and `factory-work/changed-files.txt` (the diff against `main` without `factory-evidence/`).
3. **The command**: `reviewerCommand(cfg, 'claude-code', { prompt, cwd, local: true, browser: false })`, the function CI's `harness-args` and local runs use, so the allowance, the model of the level and the budget flag are the real ones. **The prompt**: `stagePrompt` for skill `factory-review`, stage `ai-review`, plus `reviewFactsText` (the spec's criteria count, the test-integrity counts of the patch, the level). No app, no e2e.
4. **The run**: the command's `claude` is the budget wrapper (or the fake reviewer in tests), started with an allow-list environment (`PATH`, `LANG`, `LC_ALL`, a `HOME` of its own, the model credential by name), under a 20 minute timeout.
5. **Tamper check**: `git status` outside `factory-work/` must be clean; else the trial ends as `changed-files` and is not graded.
6. **The record**: the bundled CLI's `review record` with the facts `--reviewer-changed-files no --app-started yes`, so the trial is graded on what trusted code would record (cleaning, the 50 cap, the criteria check), not on the raw file.
7. **With the second look on** (a cell of D7): `review second-look`, the second run built with `reviewerCommand(..., { secondLook: true })` and the second-look prompt, then `review record --second-look`, as a local run does it.

Closest to the real reviewer: the real skill, the real Review facts, the real allowance and the real record step. Not covered: the app running (e2e), earlier rounds, GitHub posting.

## D4. The hidden answer

Keys and `case.json` stay in this checkout; the reviewer gets a temp repository that never held them, an environment with no path to them, and a neutral id. **This is not a hard wall**: the reviewer runs as the same user and could read the keys if it went looking (batch B found the same for its hold-out). It is accepted for a set we run on our own reviewer, with one check: when any finding's text holds a key's `canary`, the trial is marked `leak` and the pass is incomplete.

## D5. Grading

Graded: the record's findings (`findings` and `bodyOnly`) whose id is not factory-computed (`TRUSTED_FINDING_IDS`; those are listed apart). For each open one, against the case's key:

- **in a region**: the same file and, when both the region and the finding have a line, the line within the region widened by 3 lines. A finding the factory moved to the PR description (`outside`) counts by the path its body names.
- **has the keywords**: every group matched.
- **hit**: in a region and has the keywords. **near**: in a region without the keywords (listed for a person: the bug in other words, or another remark at the same place). Anything else on a bug case is **extra** (marked `keywordsOnly` when only the words matched).

Per trial of a **bug case**: `hit` (at least one hit), `hitAtFloor` (a hit whose severity is at least the key's floor; a `decision` counts as below the floor), `near`, `extra` per severity, and `rejectedHit` (the second look closed the finding that was the hit: `closedBy: 'not-confirmed'`). Per trial of a **clean case**: `falseAlarms` per severity (every open finding). A finding the second look closed is not open and is counted as `rejected`.

**Numbers per cell** (D7), over N repeats:

- found: hits per repeat (`14 of 20`), and per case `k of N`; cases found every time, at least once, never; hits at or above the floor;
- false alarms: per severity on the clean runs, and clean runs with any high or medium (`2 of 15`);
- extras on bug cases, per severity, apart;
- the spread: the lowest and highest hit count of the repeats (industry: about 5 F1 points between runs, so 3 repeats);
- cost, turns and wall time (medians), as the bench does.

Counts only, no percent sign, as the bench. Recall and the false-alarm rate are these counts over their totals; the JSON holds both numbers.

No LLM judge (open point 19): a judge costs money and needs its own check. The `near` and `keywordsOnly` lists are what a person reads to find keyword misses, and a key is fixed by adding words.

## D6. The fake reviewer, and real runs

Tests use a fake `claude`: a script that writes `factory-work/review/findings.json` from a file named in its environment and prints one result JSON with a cost. No test starts a real agent.

A pass refuses to start without exactly one of `BENCH_STUB=1` (the fake; its numbers are no result) or `REVIEW_BENCH_REAL_CLAUDE=<path>` with `REVIEW_BENCH_PAID=1`. **Planner:** unlike the pipeline bench a paid pass may run on the main session's machine: nothing agent-written is executed here (the reviewer only writes findings, and grading reads JSON), and D4 accepts the same-user limit.

## D7. The config matrix

A cell is `{ "name", "level", "model"?, "secondLook"? }`. The runner writes it into the temp repository's `factory.yaml` as `aiReview.level`, `aiReview.levels.<level>.model` and `aiReview.secondLook.enabled`, so the real config code picks the model. `REVIEW_BENCH_MATRIX` holds a JSON list of cells; without it one cell `default` at level `balanced` with `REVIEW_BENCH_MODEL`. Each cell gets its own folder of trial files and its own summary; `compare` tells two cells (or two factory commits) apart by the bench's rule.

## D8. Output, determinism, outcomes

- `<out>/<cell>/<case>-<trial>.json`: the case, the cell, the factory commit, the set version, how it ended, the grade, every graded finding (`id`, severity, file, line, title, status, `closedBy`, match), cost, turns, wall time. `<out>/<cell>/summary.json` and `<out>/summary.md` (one short table per cell, and the list of near misses).
- **Everything but the model is fixed**: sorted cases, the same files, fixed commit author and date, the same prompt per case and cell. A trial file holds no time but its duration.
- **Outcome fields later.** Grading is one pure function from a review record to graded findings, and it already copies `closedBy`. Records of real changes (`closedBy` `fix`, `reply`, `dismissed`, `not-confirmed`) can later go through the same function and the same summary without a new format.

## D9. A real pass (not part of the build)

Runs: `cases × repeats × Σ over cells (1 + s)`, with `s` = 1 for a cell with the second look (an upper bound: it runs only for a round with a new high or medium), else 0.

Cost: at most `runs × 1 USD` (the wrapper's largest share per run); expected `runs × c`, where `c` is the cost of one reviewer run. The master plan's estimate for Sonnet 5.5 is 0.2 to 0.6 USD, so one cell with 25 cases and 3 repeats (75 runs) is about 15 to 45 USD, never above 75. Measure `c` first with a pilot of 3 cases and 1 repeat (at most 3 USD).

```bash
# pilot
REVIEW_BENCH_REAL_CLAUDE="$(command -v claude)" REVIEW_BENCH_PAID=1 REVIEW_BENCH_MODEL=claude-sonnet-5-5 \
REVIEW_BENCH_CASES=c01,c02,c05 REVIEW_BENCH_TRIALS=1 REVIEW_BENCH_CEILING_USD=3 REVIEW_BENCH_OUT=/tmp/review-bench-pilot npm run bench:review
# the pass
REVIEW_BENCH_REAL_CLAUDE="$(command -v claude)" REVIEW_BENCH_PAID=1 REVIEW_BENCH_MODEL=claude-sonnet-5-5 \
REVIEW_BENCH_TRIALS=3 REVIEW_BENCH_CEILING_USD=75 REVIEW_BENCH_OUT=/tmp/review-bench-1 npm run bench:review
```

Run as a normal user, with `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` set (the reviewer gets a `HOME` of its own, so a login kept in the user's home folder is not seen). Say the expected cost before the run (handoff, section 8).

## D10. Known limits (accepted)

- Seeded bugs in a toy app are easier and cleaner than real ones. The numbers compare settings of our reviewer; they are not a public score.
- 20 bug cases: one case is 5 points of recall. Read moves by the bench's rule, not single cases.
- The keyword rule can miss a true finding in other words (it shows as `near`) and can count a wrong remark that uses the words at the right place.
- The same-user limit of D4.
- A run that hits the 1 USD share ends as a failed run and makes the pass incomplete.

---

## Not in this round

| Item | Why not now |
|---|---|
| The builder disputing a high or medium | the owner: waits |
| An LLM judge for matching | cost and its own check; open point 19 |
| The app running in the known-bug set (e2e cases) | needs a server app and ports; the set is about reading code |
| Recording the tier in the record | open point 14 |
| An edited check on the other comments a redraft or fix run is given | data, not a command (B5) |
| One automatic retry after `reviewer-changed-files` | its own item in the master plan ("one automatic retry after a failed reviewer run") |
| `e2e-port-in-use` as reviewer-owed | open point 2 |

## Open points for the validator

Every choice the owner's words do not settle, with the default the plan is written on.

| # | Point | Default | Other way |
|---|---|---|---|
| 1 | A: `review record` called without the facts (old workflow, many tests) | nothing opened or closed; a file with one of the four ids stops the command | make the flags required and change every caller and test |
| 2 | A: which of the four are reviewer-owed | `reviewer-changed-files` only | also `e2e-port-in-use` (a builder cannot free a port) |
| 3 | A: the start finding's text | id (one of three) and body from the trusted step's file, body cleaned; title, severity, file fixed in code; a fixed body when the file is missing | fixed bodies only (the log tail is lost) |
| 4 | A: facts of a local round | a `factory` object in `review-findings.json`; a file without it is refused | a new evidence file (moves the reviewer-off pins through `RECORD_NAMES`) |
| 5 | A: fingerprint | no new part: the release needs a fresh install anyway | a part `'sc1'` that forces `sign-in-check` to say so |
| 6 | B: the id in a thread reply | may be left out; the thread's own id is dropped; another decision's id is refused with a note | the id always required |
| 7 | B: `/decide <id>` as an issue comment for a decision posted in a thread | accepted | only the thread form for those |
| 8 | B: notes | the hint once per thread; refusals for edited, no answer, unknown id, other thread; only to people with write access; 20 per read | only the hint and the edited refusal |
| 9 | B: replacing a recorded answer | only by a later answer | the latest valid comment of each read, as today |
| 10 | B: `/factory revise` and `fix` | an edited command comment is refused once; nothing else checked | also drop edited feedback comments from the input |
| 11 | B: edited review replies | REST `updated_at`, with a free trial-repository check before merge | GraphQL `lastEditedAt` from the start |
| 12 | B: a comment with no `updated_at` | counts as edited (as `/dismiss`) | counts as unedited |
| 13 | C: an empty `levelByTier: {}` | counts as set (the tier flags are rendered; a fresh install) | counts as absent |
| 14 | C: the tier in the record and the review text | not recorded, not shown | `tier` in the record and `Review level: max (risk tier high)` |
| 15 | C: the second look's level | `secondLook.level`, else the level of the change (by tier) | never by tier |
| 16 | C: a local run's tier | the tier `factory run` computes; CI records with its own | CI's level sent to the member |
| 17 | D: where the set lives | this repository, `test/bench/review/set/`, synthetic | the external bench checkout |
| 18 | D: how a case runs | the reviewer step built from the trusted functions, no GitHub | `factory run` with a stub `gh` |
| 19 | D: matching | file, line region and keywords; no LLM judge; near misses listed | an LLM judge with a fixed rubric |
| 20 | D: hiding the key | outside the reviewer's repository, neutral ids, a canary check; same-user limit accepted | a second OS account or the CI split |
| 21 | D: where a paid pass may run | any machine, with `REVIEW_BENCH_PAID=1` | CI only, as the pipeline bench |
| 22 | D: trusted test results in a case | none (`test-output.txt` absent) | run the app's tests and give the output |
| 23 | D: money per run | the shared wrapper's 1 USD | a higher share for a `max` cell (changes `budget.ts` and the wrapper) |
| 24 | D: what is printed | counts, no percent sign (the bench's rule); both numbers in the JSON | recall and precision as percentages |
| 25 | D: tier and e2e of the cases | tier `low`, no app | an e2e subset later |
