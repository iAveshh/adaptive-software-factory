# AI reviewer round 3: factory findings, `/decide`-only answers, level by tier, a known-bug set. Design (2026-12-21)

Status: the owner said "go ahead" on 2026-12-21 to the four items below, which earlier rounds left open. This document makes them exact. The planner checked each point against the code on branch `claude/project-thread-hadtn7` at `50f1aaf`; where the code forced a choice it is marked **Planner**. An Opus validator checked the design and the plan against the code on 2026-12-21 (verdict: concerns, 14 required changes, no green path found). Its changes are taken in, marked **Validator**, and its ruling on every choice the owner's words do not settle is in the table "Decided (Opus, 2026-12-21)" at the end. Plan: `docs/superpowers/plans/2026-12-21-ai-reviewer-round3.md`.

Not in this round: the builder disputing a high or medium (the owner: waits).

Sources: the master plan's section "AI reviewer hardening (2026-12-20)" (proposals a and g, "Next", "Follow-ups"); audit item SC1 (`2026-12-20-ai-reviewer-audit-part2.md`); the dismiss design's known hole on edited comments (`2026-12-20-ai-reviewer-dismiss-design.md`); the round 2 design before commit `cd94737` for `levelByTier` (`git show 7e0afd9:docs/superpowers/specs/2026-12-20-ai-reviewer-round2-design.md`); practice 1 of `2026-12-20-ai-reviewer-industry-research.md` (a labelled set with clean changes, three runs); the offline bench under `test/bench/` (`2026-12-20-test-ticket-set-design.md`).

## Words

- **Trusted code**: the factory CLI run from the default branch, and the trusted shell in `src/ci/script.ts`.
- **The record**: `factory-evidence/<change-id>/ai-review.json`, written only by trusted code.
- **The four factory findings**: `e2e-app-start`, `e2e-port-in-use`, `e2e-install-failed` (the three **start findings**) and `reviewer-changed-files`.
- **The facts** (feature A): what trusted code knows at record time about this round: whether the reviewer changed files outside `factory-work/`, and whether the app started.
- **Unedited**: a comment whose `updated_at` is present and equal to its `created_at`. A comment with no `updated_at` counts as edited. (For a reply in a review thread this is checked on real GitHub first: B4.)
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

`REVIEWER_OWED_IDS` gains `reviewer-changed-files` (item O1 of the master plan's "Next"). When it is the only finding that blocks, the stage is `await-ai-review-help` and a person's `/factory` runs the **reviewer** again; today it would run the builder. With other findings open the builder goes on as before, and the next reviewer round closes it.

**Validator: the wording is neutral.** The tamper baseline is taken before the app and the e2e command start (CI: `REVIEW_TREE` is set in `review_open`, and `review_e2e` runs later; local: `treeBefore` in `src/local/run.ts` comes before `startApp`). So a file the app or the e2e command writes into the repository also counts as a change "by the reviewer". The id stays, and it stays reviewer-owed, but no text blames the reviewer alone:

- Title: `files outside factory-work/ changed during the review run`.
- Body: `Files outside factory-work/ changed during the review run (by the reviewer, or by the app or e2e command started for it). The factory discarded the changes and did not record the reviewer's findings, so this round is not green. Comment /factory to run the reviewer again; if it happens again, check whether the app writes files into the repository.`
- The paused comment's first line, when the review is reviewer-owed and `reviewer-changed-files` is open: `AI review paused after round N: files outside factory-work/ changed during the review run, so the reviewer's findings were not recorded; a person decides.`
- The start findings are **not** reviewer-owed: a failed start is usually the change's own fault, which the builder can fix.

## A4. The workflow

Only `review_record` in `src/ci/script.ts` changes, its call in `local_review` (one word), plus two constants:

- `MERGE_FINDINGS` and the merge block go. `TAMPER_FINDINGS` goes (the finding's text lives in `src/review/factory-findings.ts`).
- On tamper the shell writes `{"findings":[]}` as the findings file (so the "no findings.json" check still passes) and the zero e2e counts, as today.
- The call gains the facts. `review_record` takes its mode as an argument and does not read the `LOCAL_MODE` global: `local_review` calls `review_record local`, which passes `--local-facts`; the agent-run path calls `review_record` with no argument, which passes `--reviewer-changed-files "$changed" --app-started "$REVIEW_APP_STARTED" --start-findings "$RD/start-findings.json"`.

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

`startFinding` is the finding object `startApp` or `installDeps` returned, or `null`. After tampering the list is empty. CI's `local_review` passes `--local-facts`, and `review record` reads the `factory` object of that file and treats it exactly as the flags (the same fixed title and severity). A `factory` key in a file the reviewer wrote in CI is never read. A local findings file **without** a valid `factory` object (written by an older factory) is refused: `review-findings.json carries no factory facts (it was written by an older factory): pull the default branch so .factory/ is current, then run the stage locally again: node .factory/factory.mjs run <id>`. (**Validator:** without the "pull" part a member with an old `.factory/` would run the stage again and write the same old format again.) No new evidence file, so `RECORD_NAMES` stays.

## A6. Skills, facts, compatibility

- `factory-review`, "Previous findings": the sentence that asks the reviewer to close the four goes; the four join the list of findings the factory computes itself.
- The Review facts already hide the four ids. `/dismiss` already refuses them.
- A record written before this change parses as before. A start or tamper finding left open by an old round is closed by the first round with facts in which its condition is gone. No new record field.
- Metrics: `closedBy: 'trusted'` on the four is now true.

## A7. Known limits (accepted)

- `REVIEW_APP_STARTED` turns `no` only when the start-findings file exists right after `review e2e start`. A process of the change that survived a failed start could delete that file in between. Unchanged by this round; the round is then judged with an app that is not there, and `e2e-none-ran` catches a review that reached nothing.
- For a round run locally the facts are the member's own claim, as LO1 says of all local records.
- A file the app or the e2e command writes into the repository during the review run counts as `reviewer-changed-files` (A3): the round is not green and a person runs the reviewer again. A client whose app always writes into the repository must stop that (or keep the review without the app); the finding's body says so.

---

# B. Only `/decide` answers a decision; edited comments are refused

Proposal (g) and the follow-up on edited comments. Today any reply in a decision's thread by a person with write access is the answer, and answers and command text are read from a comment's current body. The CI builder holds the job token and may be able to edit a person's comment; the author shown would still be the person.

## B1. What an answer is

An answer to decision `<id>` of the latest record is one of:

1. **An issue comment** on the pull request that starts with `/decide <id>` followed by white space and the answer. From now on this form works for every decision, also one posted in a thread.
2. **A reply in the decision's thread** (a thread the factory posted) that starts with `/decide` followed by white space. The id may be left out: `/decide keep the old name`. When the first word after `/decide` is the thread's own id it is dropped from the answer. When it is the id of **another** decision of the record, the reply is not an answer (B3).

In both forms: at the very start of the comment, by a person with write, maintain or admin access who is not a bot, **unedited**, written after the decision was posted, with an answer that is not blank. The latest such comment wins. A plain reply in the thread is **not** an answer.

**Validator: two more rules.**

- **A comment that holds a factory marker (`<!-- factory:`) is never an answer and never gets a note.** Local runs post some factory text under the person's own account.
- **The access lookup fails closed.** The role of an author is read with `permissionStrict` (it throws when the lookup fails; the plain `permission` turns a failure into "no access"). When it throws, the read **stops at that comment for that kind of comment** (issue comments, thread replies): no later comment of that kind is read in this run, so no note is posted past it and the watermark (B3) never passes it; and **this read records no answer at all** (answers already recorded stay), so an older answer can never be recorded in place of a newer `/decide` whose author could not be checked. One line on stderr says so. The next run reads again. (The same rule as `/dismiss`, `src/review/dismiss.ts`.)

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
| issue comment `/decide <x> ...` where `<x>` is no decision of the latest review, **written after the latest record was made** (its `created_at` later than the record's `at`) | `... was not recorded: the latest review has no decision \`x\`.` | a comment |
| thread reply that names another decision's id | `... was not recorded: this thread is for decision \`d-1\`; answer \`d-2\` in its own thread or with a comment \`/decide d-2 <answer>\`.` | a reply |

Every refusal ends with the help line: `To answer a decision of the AI reviewer, a person with write access writes \`/decide <id> <answer>\` as a new comment on the pull request, or \`/decide <answer>\` as a reply in the decision's thread. An edited comment is not accepted.` Each note carries a hidden marker.

**No spam.** The record gains `decideReadTo: { issue?: number; review?: number }`: the highest issue-comment id and review-comment id the factory already answered with a note. A comment at or below it gets no note again. The hint is also held to once per thread by its marker in a reply the factory posted. At most 20 notes per read; the rest wait for the next read. A reply that starts with `/dismiss` or `/factory` is a command and gets no note here. A comment with a factory marker gets none. An old `/decide <x>` written before the latest record (an answer to an earlier round's decision, on a long-lived pull request) gets none: only the `unknown` note has this time rule. Because the record changes when a note is posted, the existing `ai_answers` shell function persists it (and the posted ids) with **no workflow change**. Every move of `decideReadTo` changes the record's hash, so `ai_answers` calls `ai_post` once more; that call is idempotent (`docs/workflow.md` says so).

`review post` reads answers by the same rule and posts no note.

## B4. Edited review-thread replies

For issue comments the rule was seen on the trial repository (dismiss plan Task 8, Step 9). For review comments REST also gives `created_at` and `updated_at`, but it was never checked that an unedited reply has them equal and that resolving the thread, a reaction or a later push leave `updated_at` alone. `ReviewComment` gains `updatedAt` from REST `updated_at`.

**Validator: the check comes first.** The plan's **free trial-repository check** (no agent run; plan Task 17) runs as step 0, before Task 2 is built, because its result decides how Task 2 is built. It has two rows more than the first draft: a reply sent through a **pending review** ("Start a review", then "Submit review": its `created_at` and `updated_at` may differ with no edit, which would lock out people who batch their replies) and a **reaction on an issue comment**. If any row shows `updated_at` differing without an edit, Task 2 builds the edited check on GraphQL `lastEditedAt` from the start (a comment is unedited when `lastEditedAt` is null), not on REST.

## B5. `/factory revise` and `/factory fix`

Their text after the command is passed to an agent run. `pendingCommand` (`src/github/command.ts`) picks the newest command of a person with write access; a command is claimed by a trusted commit line `Factory-Command-Handled`. **Planner, minimal:** when the picked `revise` or `fix` comment is edited, it is refused once through the existing refusal road (one comment, then `refused <id>` claimed by the trusted commit): `Factory: the \`/factory fix\` of @alice was not run: the comment was edited after it was written. Write the command again as a new comment.` The check and the text come from the same read of the comments.

Left as it is: `/factory update` and a bare `/factory` carry no text; the other comments and review threads a redraft or a fix run is given are data under the UNTRUSTED header, by anyone with write access, and are not checked for edits.

## B6. Docs

`docs/onboarding.md` and `docs/decisions.md` say it plainly: **a plain reply no longer answers a decision; write `/decide`; do not edit the comment.** Also `docs/workflow.md` ("Answers"), `docs/cli.md` (`review answers`, `review post`), `docs/handoff.md` (commands).

**Texts in the code that tell people how to answer** name `/decide` too: `WAITS_ON['await-decision']` in `src/local/run.ts` (today: "It waits for answers to the AI reviewer's decision questions on the pull request; then comment /factory.") becomes `It waits for answers to the AI reviewer's decision questions on the pull request: a person with write access writes /decide <id> <answer> as a new comment; then comment /factory.`, and every status-app text that says how a decision is answered (`src/status-app/`) says the same.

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

- The record's `level` and `model` are written when `level`, `levels` or `levelByTier` is set (`levelsInUse`), and hold the level this change got. The review's line `Review level: max · model ...` is unchanged. The tier itself is not recorded (decided, point 14).
- `factory run` at `ai-review` uses the tier it computed for the change (`st.tier`) for the reviewer's and the second look's level and model. CI's record of a local round uses CI's tier.

## C5. Known limits (accepted)

- The level follows the tier, and the tier follows the risk rules (paths and labels). A change that puts risky logic in a path the rules call low gets the low level, as it gets the low tier's gates.
- A member's local tier and CI's can differ (labels read at different times); the record says CI's level.

---

# D. A known-bug set for the reviewer (build only)

Proposal (a). A fixed set of small changes, each with one seeded bug, plus clean ones, and a runner that runs **only the reviewer** on each and counts what it found. Building it costs nothing and is fully tested with a fake reviewer. Running it with a real model is a separate step of the main session (D9).

## D1. Where it lives, and what is reused

In this repository, next to the existing bench: code in `test/bench/review/`, the set in `test/bench/review/set/`. No real third-party code: one small synthetic TypeScript app, written for this.

Reused from `test/bench/` (batch B): `runPass` (`pass.ts`: the loop over ids and trials with the spend ceiling), `share`, `spentSoFar`, `wrapperLauncher` and `claude-wrapper.mjs` (`budget.ts`: every agent run gets at most 1 USD), `compare` (`compare.ts`: "a move is 0 of k to k of k"; its parameter type is narrowed to the three fields it reads), `safeName`, the record pattern of `record.ts` (one JSON per trial, a summary with the expected trials and "INCOMPLETE" when one is missing, sha256 of each trial file, counts and no percent sign), and the bundle hook `usePipelineBundle`. **Not** reused: `trial.ts` and `grade.ts` (they run the whole pipeline and execute agent-written code; here one agent run is graded by reading its findings), and `realBinFor` (its CI-only rule; D6). `pass.ts` is **not edited**: `runPass` wants a `runOne` that returns the bench's `TrialEnd`, so the runner maps its own end inside `runOne` (`done` to `done`, `ceiling` to `ceiling`, anything else to `failed-run`) and keeps its own, finer end in the trial JSON.

## D2. The set

```
test/bench/review/set/
  VERSION                 one line, e.g. 1
  app/                    the base app: src/*.ts, test/*.test.ts (node:test), package.json, tsconfig.json, factory.yaml
  cases/c01/ ... c25/     case.json, spec.md, plan.md, pr.md, change.patch
  keys/c01.json ...       the answer key of each bug case (none for a clean case)
```

- **The app** ("shelf"): a tiny order and stock library with no dependencies and no server: money, cart, pagination, inventory, orders, users and sessions, a request handler as a plain function, a CSV report, a retry helper, an in-memory async store. About 12 source files of 20 to 60 lines, each with a test file. Imports use the `.ts` suffix so Node's type stripping runs the tests without a build.
- **A case** is one small change (a patch of 10 to 65 changed lines (the check allows 5 to 70) against `app/`), with a spec in the factory's documentation standard (2 to 4 numbered acceptance criteria, because the reviewer checks criteria), a short plan and a pull-request description. `case.json`: `{ "kind": "bug" | "clean", "class": "...", "title": "..." }`.
- **20 bug cases and 5 clean ones.** Classes: off-by-one (3), logic (3), missing check (3), security (3), error handling (2), concurrency or async (2), API misuse (2), test gaps (2). The plan lists every case. A bug's own tests pass (they do not cover it). Some bugs break an acceptance criterion, some sit outside every criterion; the key says which (`inCriteria`), and the summary splits the hits by it. Each clean case holds one piece of code that looks wrong and is right, so false alarms can show.
- **`VERSION` moves with every change to the set**, also a change to one key (a word added after a pilot). Two passes with different versions are never compared (`compare` refuses), so key tuning cannot be compared silently.
- **Nothing in a case tells the reviewer what it is.** Ids are neutral (`c01` to `c25`, bug and clean mixed); the change id in the temp repository is `issue-<n>`; `case.json` and the key are never copied; a patch carries no comment about the bug.

**A key** (`keys/<id>.json`):

```json
{ "regions": [{ "file": "src/pagination.ts", "lines": [12, 14] }],
  "keywords": [["page", "offset", "slice"], ["first", "skip", "1-based", "off by one", "off-by-one"]],
  "severityFloor": "medium", "inCriteria": true, "canary": "kb-7f3a91c2", "note": "pageOf starts at page * size, so page 1 skips the first page" }
```

`regions`: where a finding of this bug may point (any one; `lines` in the patched file, optional; `PR description` is allowed, for a missing test). `keywords`: every group needs one of its words in the finding's title, body or evidence (lower case, plain substring). `inCriteria`: `true` when one of the spec's acceptance criteria covers the bug (a reviewer who checks the criteria should meet it), `false` when the bug sits outside every criterion. `canary`: a random token unique to the key.

## D3. How a case is run

**Planner: the reviewer step itself, not `factory run`.** `factory run` needs GitHub reads, a pull request and a change at stage `ai-review` (spec approved, built, verified). The runner builds the same reviewer run with the same trusted functions and no GitHub:

1. **The repository.** A temp folder outside this checkout with a **neutral name** (`mkdtemp` of `shelf-` under the system temp folder: no "bench", no case id, no class): copy `app/`, install the factory into it (`installFactory`, harness `claude-code`, the bundled CLI), write the cell's `aiReview` settings into its `factory.yaml` (D7), commit as `main` with a fixed author and date and the fixed message `base`. On branch `factory/issue-<n>`: apply `change.patch`, add `factory-evidence/issue-<n>/` (`spec.md`, `plan.md`, `pr.md`, `meta.json` by `evidence init`), commit with the fixed message `issue-<n>`. No commit message holds a case id, a title, a class or a canary.
2. **The trusted test results** (**Validator**, point 22): the runner runs the app's tests itself on the patched code, with the trusted command the workflow uses (the bundled CLI's `run-tests`), and so writes `factory-evidence/issue-<n>/test-output.txt` and `test-result.json`. A real round always has them after verify and the review skill reads them; without them the reviewer would have a reason for false alarms the real reviewer does not have, and case c10 (a test named in `pr.md` that does not exist) needs them. They are committed with the evidence.
3. **The inputs** the trusted step writes: `factory-work/review/diff.patch` and `factory-work/changed-files.txt` (the diff against `main` without `factory-evidence/`), and `factory-work/ticket.md` (the prompt names it): a short neutral ticket made from the spec's title and problem text.
4. **The command**: `reviewerCommand(cfg, 'claude-code', { prompt, cwd, local: true, browser: false })`, the function CI's `harness-args` and local runs use, so the allowance, the model of the level and the budget flag are the real ones. **The prompt**, with every input named: `stagePrompt` for skill `factory-review`, stage `ai-review`, change `issue-<n>`, pull request `none`, tier `low`, the facts of a built and verified change, `projectCommands` from `stackCommandPrefixes` of the app's config; plus `reviewFactsText` (the spec's criteria count, the test-integrity counts of the patch, the level). No app, no e2e.
5. **The run**: the command's `claude` is the budget wrapper (or the fake reviewer in tests), started with an allow-list environment (`LANG`, `LC_ALL`, a `HOME` of its own, the model credential by name) and a **`PATH` built by the runner**: the folder that holds the wrapper or the fake, the folder of the running `node`, then `/usr/local/bin:/usr/bin:/bin`. No entry of it lies inside this checkout (under vitest the process `PATH` starts with `<repo>/node_modules/.bin`, which would show where the keys are). A 20 minute timeout.
6. **Tamper check**: `git status` outside `factory-work/` must be clean; else the trial ends as `changed-files` and is not graded.
7. **The record**: the bundled CLI's `review record` with the facts `--reviewer-changed-files no --app-started yes` and `--code` the CODE SIG of the branch tip (`codeSig` of `src/local/trusted-facts.ts`), so the trial is graded on what trusted code would record (cleaning, the 50 cap, the criteria check), not on the raw file.
8. **With the second look on** (a cell of D7): `review second-look`, the second run built with `reviewerCommand(..., { secondLook: true })` and the second-look prompt, then `review record --second-look`, as a local run does it.

Closest to the real reviewer: the real skill, the real Review facts, the real allowance, the trusted test results and the real record step. Not covered: the app running (e2e), earlier rounds, GitHub posting.

## D4. The hidden answer

Keys and `case.json` stay in this checkout; the reviewer gets a temp repository that never held them, with a neutral folder name and neutral commit messages, an environment and a `PATH` with no path to this checkout, and a neutral id. **This is not a hard wall**: the reviewer runs as the same user and could read the keys if it went looking (batch B found the same for its hold-out). It is accepted for a set we run on our own reviewer, with one check: when any finding's text holds a key's `canary`, the trial is marked `leak` and the pass is incomplete.

## D5. Grading

Graded: the record's findings (`findings` and `bodyOnly`) whose id is not factory-computed (`TRUSTED_FINDING_IDS`; those are listed apart). For each open one, against the case's key:

- **in a region**: the same file and, when both the region and the finding have a line, the line within the region widened by 3 lines. A finding the factory moved to the PR description (`outside`) counts by the path its body names.
- **has the keywords**: every group matched.
- **hit**: in a region and has the keywords. **near**: in a region without the keywords (listed for a person: the bug in other words, or another remark at the same place). Anything else on a bug case is **extra** (marked `keywordsOnly` when only the words matched).

Per trial of a **bug case**: `hit` (at least one hit), `hitAtFloor` (a hit whose severity is at least the key's floor; a `decision` counts as below the floor), `near`, `extra` per severity, and `rejectedHit` (the second look closed the finding that was the hit: `closedBy: 'not-confirmed'`). Per trial of a **clean case**: `falseAlarms` per severity (every open finding). A finding the second look closed is not open and is counted as `rejected`.

**Numbers per cell** (D7), over N repeats:

- found: hits per repeat (`14 of 20`), and per case `k of N`; cases found every time, at least once, never; hits at or above the floor;
- found, split by the key's `inCriteria`: hits on bugs a criterion covers and hits on bugs outside every criterion, each as `k of n` runs;
- false alarms: per severity on the clean runs, and clean runs with any high or medium (`2 of 15`);
- extras on bug cases, per severity, apart;
- the spread: the lowest and highest hit count of the repeats (industry: about 5 F1 points between runs, so 3 repeats);
- cost, turns and wall time (medians), as the bench does.

Counts only, no percent sign, as the bench. Recall and the false-alarm rate are these counts over their totals; the JSON holds both numbers.

No LLM judge (decided, point 19): a judge costs money and needs its own check. Later, if the `near` list proves long: a judge over the `near` list only. The `near` and `keywordsOnly` lists are what a person reads to find keyword misses, and a key is fixed by adding words.

## D6. The fake reviewer, and real runs

Tests use a fake `claude`: a script that writes `factory-work/review/findings.json` from a file named in its environment and prints one result JSON with a cost. No test starts a real agent.

A pass refuses to start without exactly one of `BENCH_STUB=1` (the fake; its numbers are no result) or `REVIEW_BENCH_REAL_CLAUDE=<path>` with `REVIEW_BENCH_PAID=1`. **A paid pass also refuses to start** without `REVIEW_BENCH_CEILING_USD` above 0 and without `REVIEW_BENCH_MODEL`, and **before the first run it prints** the number of runs and the upper bound in money (runs times the share, never above the ceiling). **Planner:** unlike the pipeline bench a paid pass may run on the main session's machine: nothing agent-written is executed here (the reviewer only writes findings, and grading reads JSON), and D4 accepts the same-user limit.

## D7. The config matrix

A cell is `{ "name", "level", "model"?, "secondLook"? }`. The runner writes it into the temp repository's `factory.yaml` as `aiReview.level`, `aiReview.levels.<level>.model` and `aiReview.secondLook.enabled`, so the real config code picks the model. `REVIEW_BENCH_MATRIX` holds a JSON list of cells; without it one cell `default` at level `balanced` with `REVIEW_BENCH_MODEL`. Each cell gets its own folder of trial files and its own summary; `compare` tells two cells (or two factory commits) apart by the bench's rule.

## D8. Output, determinism, outcomes

- `<out>/<cell>/<case>-<trial>.json`: the case, the cell, the factory commit, the set version, how it ended, the grade, every graded finding (`id`, severity, file, line, title, status, `closedBy`, match), cost, turns, wall time. `<out>/<cell>/summary.json` and `<out>/summary.md` (one short table per cell, and the list of near misses).
- **Everything but the model is fixed**: sorted cases, the same files, fixed commit author and date, the same prompt per case and cell. A trial file holds no time but its duration.
- **Outcome fields later.** Grading is one pure function from a review record to graded findings, and it already copies `closedBy`. Records of real changes (`closedBy` `fix`, `reply`, `dismissed`, `not-confirmed`) can later go through the same function and the same summary without a new format.

## D9. A real pass (not part of the build)

Runs: `cases × repeats × Σ over cells (1 + s)`, with `s` = 1 for a cell with the second look (an upper bound: it runs only for a round with a new high or medium), else 0.

Cost: at most `runs × 1 USD` (the wrapper's largest share per run), and never above `REVIEW_BENCH_CEILING_USD`, which a paid pass must set; expected `runs × c`, where `c` is the cost of one reviewer run. The master plan's estimate for Sonnet 5.5 is 0.2 to 0.6 USD, so one cell with 25 cases and 3 repeats (75 runs) is about 15 to 45 USD, never above 75.

**The 40 USD cap.** The handoff (section 8) keeps trial API spend under 40 USD. On 2026-12-21 the owner said: "dont worry about cost, use claude API as well as licence.. both should be tested and work properly e2e". That lifts the 40 USD cap **for these runs** (the reviewer's first real runs and the passes of this set); `docs/decisions.md` records it (plan Task 18). The explicit ceiling per pass stays required, and the expected cost is still said before a run.

**Both ways of paying are tested.** Measure `c` first with a pilot of 3 cases and 1 repeat (at most 3 USD each), run **twice**: once with `ANTHROPIC_API_KEY` set (the API account), once with `CLAUDE_CODE_OAUTH_TOKEN` set (the licence), each into its own output folder. Both must end `Complete`. The full pass then runs on one of them.

```bash
# pilot, once with only ANTHROPIC_API_KEY in the environment, once with only CLAUDE_CODE_OAUTH_TOKEN (another REVIEW_BENCH_OUT)
REVIEW_BENCH_REAL_CLAUDE="$(command -v claude)" REVIEW_BENCH_PAID=1 REVIEW_BENCH_MODEL=claude-sonnet-5-5 \
REVIEW_BENCH_CASES=c01,c02,c05 REVIEW_BENCH_TRIALS=1 REVIEW_BENCH_CEILING_USD=3 REVIEW_BENCH_OUT="$HOME/review-bench/pilot-api" npm run bench:review
# the pass
REVIEW_BENCH_REAL_CLAUDE="$(command -v claude)" REVIEW_BENCH_PAID=1 REVIEW_BENCH_MODEL=claude-sonnet-5-5 \
REVIEW_BENCH_TRIALS=3 REVIEW_BENCH_CEILING_USD=75 REVIEW_BENCH_OUT="$HOME/review-bench/pass-1" npm run bench:review
```

Run as a normal user, in a cloud container rather than on the owner's laptop, with `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` already in the environment (the reviewer gets a `HOME` of its own, so a login kept in the user's home folder is not seen). **The credential is never written into a file, a chat or a command line**: the runner passes it on by name only. Say the expected cost before the run (handoff, section 8).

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
| An LLM judge for matching | cost and its own check (point 19). Later: an LLM judge over the `near` list only |
| The app running in the known-bug set (e2e cases) | needs a server app and ports; the set is about reading code |
| Recording the tier in the record | not needed now (point 14) |
| An edited check on the other comments a redraft or fix run is given | data, not a command (B5) |
| One automatic retry after `reviewer-changed-files` | its own item in the master plan ("one automatic retry after a failed reviewer run") |
| `e2e-port-in-use` as reviewer-owed | a port in use on a fresh runner usually comes from the change or the job; the no-progress pause brings in a person (point 2) |
| A higher money share for a `max` or Opus cell | the wrapper refuses any share above 1 USD; look again after the pilot (point 23) |
| Optional items of the validator left out: a fixed body for a single start-finding object without a start id; `review_check` logging the changed paths; a separate `criterionHit` count; making the keys folder unreadable during a paid pass | small; none changes a result of this round |

## Decided (Opus, 2026-12-21)

The validator's ruling on every choice the owner's words do not settle. "Keep" means the default the first draft was written on.

| # | Point | Decided | Reason |
|---|---|---|---|
| 1 | A: `review record` called without the facts (old workflow, many tests) | Keep: nothing opened or closed; a file with one of the four ids stops the command | fails closed in both mixes: a new workflow with an old CLI is refused by the CLI's strict flags; an old workflow with a new CLI meets the stop. The local refusal text names the pull (A5) |
| 2 | A: which of the four are reviewer-owed | Keep: `reviewer-changed-files` only | a port in use on a fresh runner usually comes from the change or the job; the no-progress pause brings in a person |
| 3 | A: the start finding's text | Keep: id (one of three) and body from the trusted step's file, body cleaned and cut; title, severity, file fixed in code | the log tail helps a person |
| 4 | A: facts of a local round | Keep: a `factory` object in `review-findings.json`; a file without it is refused | no new evidence file, so the reviewer-off pins stay; trusted code writes the object locally |
| 5 | A: fingerprint | Keep: no new part | the install writes the CLI and the workflow together |
| 6 | B: the id in a thread reply | Keep: may be left out; the thread's own id is dropped; another decision's id is refused with a pointer | simpler for people |
| 7 | B: `/decide <id>` as an issue comment for a decision posted in a thread | Keep: accepted | one form works everywhere |
| 8 | B: notes | Keep, **with changes**: access read with `permissionStrict` and the read stops at a failed lookup; the `unknown` note only for comments written after the latest record; a comment with a factory marker is never an answer and gets no note (B1, B3) | the first draft could use up a comment on a failed lookup, and could record an older answer in place of a newer one |
| 9 | B: replacing a recorded answer | Keep: only by a later answer | needed once edited comments are refused |
| 10 | B: `/factory revise` and `fix` | Keep: an edited command comment is refused once; nothing else checked | minimal; a refusal is claimed once and a new comment works |
| 11 | B: edited review replies | Keep REST `updated_at`, **but the trial-repository check runs first** (step 0), with a pending-review row and a reaction row; if a row fails, GraphQL `lastEditedAt` from the start (B4) | the check is free and decides the build |
| 12 | B: a comment with no `updated_at` | Keep: counts as edited | fail closed, as `/dismiss` |
| 13 | C: an empty `levelByTier: {}` | Keep: counts as set | simplest code; rare |
| 14 | C: the tier in the record and the review text | Keep: not recorded, not shown | not needed now |
| 15 | C: the second look's level | Keep: `secondLook.level`, else the level of the change (by tier) | the natural default; `secondLook.level` overrides it |
| 16 | C: a local run's tier | Keep: the tier `factory run` computes; CI records with its own | accepted in C5 |
| 17 | D: where the set lives | Keep: this repository, `test/bench/review/set/`, synthetic | versioned, no third-party code |
| 18 | D: how a case runs | Keep: the reviewer step built from the trusted functions, no GitHub | the same skill, facts, allowance and record step |
| 19 | D: matching | Keep: file, line region and keywords as a pre-filter; near misses listed. **Changed: a confirm step with a judge** (see the last section) | cost, and a judge needs its own check |
| 20 | D: hiding the key | Keep, **with the leak fixes**: a `PATH` with no entry inside the checkout, a neutral temp folder and commit messages, a whole-word search in the test (D3, D4) | the same-user limit is accepted |
| 21 | D: where a paid pass may run | Keep: any machine, with `REVIEW_BENCH_PAID=1`; a cloud container is preferred to the owner's laptop | nothing agent-written is executed |
| 22 | D: trusted test results in a case | **Changed: the runner gives them** (`test-output.txt`, `test-result.json` from its own test run, D3 step 2) | a real round always has them; it removes a source of false alarms, and c10 needs them |
| 23 | D: money per run | Keep: the shared wrapper's 1 USD | the wrapper refuses any share above 1 USD; look again after the pilot, only for a `max` or Opus cell |
| 24 | D: what is printed | Keep: counts, no percent sign; both numbers in the JSON | the bench's rule |
| 25 | D: tier and e2e of the cases | Keep: tier `low`, no app | the set is about reading code; an e2e subset can come later |

## Changes after the Opus review of the known-bug set (2026-12-21)

An Opus review proved all 20 seeded bugs and found the scoring too easy to hit by accident. Changed in set version 2:

- Keywords are matched in a finding's title and body only, never in its evidence (the skill has the reviewer quote the code there).
- Every key names the mechanism or the wrong outcome; code words of the bug's own lines are not keywords. Each key has fixtures: findings that must hit and findings that must not. A test runs them all.
- Each bug case has one real defect (second defects in c01, c03 and c16 were removed).
- The reviewer's own line is graded: outside the key's lines (3 lines of slack) is no hit; no line on a key with lines is a near miss. Paths are normalised.
- For bugs a spec criterion covers, a correct finding on the PR description or on the case's test file also counts.
- A run that did not end `done` is in no rate; every rate prints its own count; a pass with such a run is INCOMPLETE.
- `set/SET_SHA256` holds a hash of the app, cases, keys and fixtures; a main-suite test fails when it does not match; passes with different hashes are not compared. All 25 cases are applied, compiled and tested in the main suite.
- Results are kept in memory until the pass ends, the order is repeat by repeat, and `REVIEW_BENCH_OUT` may not be under the temp folder. The agent's folder holds no path into the checkout; the real claude sees no `BENCH_*` name; a timeout kills the whole process group.

## Changes after the third review of the known-bug runner (2026-12-21)

- A confirm step with a judge replaces "no LLM judge": the keywords are a pre-filter, `judge/to-confirm.json` (alone in its folder, cells mixed, refs salted) goes to a person or a model that is not the model under test, and `npm run bench:review:confirm ... --judge "<who>"` writes the confirmed figures with the judge, the hashes of both files and the verdict counts.
- The 6-word note rule is report-only ("suspected leak"): honest findings can share words with a note, so the trial is graded and counted and listed for a person; only a canary leaves a trial out.
- Every open finding of a graded bug-case trial is judged, whatever its severity, file or keyword grade (a correct finding graded `extra` was never judged before).
- The agent runs as its own account; the probe covers the checkout root, `.git`, `docs`, `test`, the set and the output folder; a paid pass needs a dedicated account (all its processes are killed after each run) or the explicit same-user choice; a ceiling mark made by that account is a failed trial, and a findings file over 2 MB is `no-findings`.
- Each trial file is written when its run ends (account mode), `REVIEW_BENCH_WALL_MINUTES` stops new runs, and an output folder that is not empty is refused (no resume).
- CI: `.github/workflows/review-bench.yml` with concurrency per job (one pass at a time, never cancelling a running one), a pass limit of 300 minutes (pilot 40) inside the job timeout.
