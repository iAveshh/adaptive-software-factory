# A person's `/dismiss` of an AI reviewer finding: design (2026-12-20)

Status: the owner approved the idea ("perfect") as the first step after the hardening batch. This document makes it exact. The planner checked each point against the code on branch `claude/project-thread-hadtn7`; where the code forced a choice it is marked **Planner** and listed again in "Planner's notes" of the plan. An Opus agent then reviewed the design against the code and decided the open points (next section); the text below is changed to match. The owner has not yet approved this exact form. Plan: `docs/superpowers/plans/2026-12-20-ai-reviewer-dismiss.md`.

## Decisions (Opus, 2026-12-20)

The owner asked that an Opus agent decide each open point on which they left no comment. These are its decisions, each with its reason.

1. **With a CI agent, a `/dismiss` run never starts an agent stage.** It reads and records the dismissals, posts, and ends. Reason: a person who dismisses a finding did not ask for a builder or reviewer run, which costs money; `/factory` is the command that says "go on". In local mode the run goes through the loop, because no agent runs there. (S1, S4, S6, S9)
2. **The visible how-to-dismiss line stays**, only on an open, dismissable reviewer finding, never on a decision or a factory-computed id. Reason: without it a person cannot know the id to type. (S7)
3. **No `/undismiss`.** Reason: no need shown yet; a review comment and `/factory fix` have the problem looked at again.
4. **`criteria-unmet` stays open after a dismissal**; the override label is the way past. Reason: a dismissal that covered a criterion could hide a later, different failure of that criterion. (S4)
5. **The edited-comment rule is not extended to `/decide` and `/factory fix` in this round.** Reason: it changes two commands that are in use; it is a separate small follow-up. (Follow-ups)
6. **A person may dismiss a finding on a change they ran themselves.** Reason: the override label allows the same today; a second code owner is the control.
7. **Proposal (g)** (a reply in a decision's thread is the answer only when it starts with `/decide`) **waits for a later round**, except one part taken now: a thread reply that starts with `/dismiss` or `/factory` is never taken as the answer. Reason: (g) changes the documented way to answer a decision; the part taken now only stops a command from being recorded as an answer. (S1)
8. **The known-bug set** (proposal (a)) **waits for a later round, and then only building it**; running it stays the owner's decision. Reason: building is free, each pass costs reviewer runs.
9. **SC1 stays a separate change**, the next one, in the same release. Reason: it changes the reviewer step and what the reviewer may close, and needs the pipeline tests; mixing it in would make each review harder. (S9)

Smaller points decided in the same review: bot comments do not count toward the per-read cap (S3); the parser asks for `/dismiss` followed by a space, as the trigger does (S2); the text for the four SC1 ids (S5); a free check on the trial repository before merge (plan, Task 8).

Sources: audit item G6 (`2026-12-20-ai-reviewer-audit.md`), "Known effect" under D2 and the row "`/dismiss <id>` by a person" in `2026-12-20-ai-reviewer-hardening-design.md`. Base design: `2026-12-16-ai-reviewer-design.md`.

Not part of this step: the builder disputing a finding (audit G5, proposal (e) in the master plan). It waits for the owner, who wants the numbers this step produces first.

## Intent

Today a person who thinks one finding is a false alarm has two choices: let the builder "fix" it, or add the label `factory:ai-review-override`, which accepts the whole review. This step adds a third: a person with write access comments

```
/dismiss <id> <reason>
```

on the factory pull request, and that one finding counts as closed.

The agents get no new right. Only trusted code reads the command, from GitHub, and checks the author's permission. Nothing an agent writes can dismiss a finding, forge a dismissal or undo one.

## Words

- **Trusted code**: the factory CLI run from the default branch, and the trusted shell in `src/ci/script.ts`.
- **The record**: `factory-evidence/<change-id>/ai-review.json`, written only by trusted code.
- **Dismissable finding**: a `high`, `medium` or `low` finding of the reviewer that is `open` in the latest record.
- **Factory-computed finding**: any id in `TRUSTED_FINDING_IDS` (`src/review/prompt-facts.ts`).

## S1. Who may dismiss, and how the command is read

**Who.** A person whose repository role is write, maintain or admin, looked up through the API for the comment's author. This is the check that authorises `/decide` answers, `/factory revise`, `/factory fix` and the approval labels. A bot login (`name[bot]`, the workflow's own `github-actions[bot]`, a comment whose author type is Bot) never counts.

**How it is read.** By the trusted CLI command `review answers`, which the run loop already calls at the start of every iteration to read decision answers. It lists the issue comments of the pull request and handles each comment whose body starts with `/dismiss` and a space (S2). It never reads a file an agent can write.

**The road, end to end:**

1. The comment starts a workflow run. The workflow's `if:` gets one more clause: an issue comment on a pull request, not by a bot, whose body starts with `/dismiss `, with the author association OWNER, MEMBER or COLLABORATOR. As for `/factory`, this is only a first filter. The permission lookup in step 3 is the authority.
2. `resolve` classifies the comment (`command classify`). A comment that does not start with `/factory` is `other` and goes on. No change.
3. The loop calls `review answers`. It checks the author's permission, checks the command, changes the record, and posts one answer.
4. The loop function that calls it (`ai_answers`) persists the record in a trusted commit and posts (`review post`).
5. What the run does next depends on how the change is run (below).

**A `/dismiss` run reads and records dismissals only (decision 1).** The workflow marks a run started by a `/dismiss` comment with `FACTORY_DISMISS_RUN`, a boolean expression, never comment text.

- **With a CI agent** (the change is not in local mode): at its first iteration the run calls `ai_answers` (when the change has a pull request), prints the notice `a /dismiss run reads and records dismissals only`, and ends. It computes no stage, starts no agent stage and handles no wait. It does this at every stage of the change. It queues with the change's other runs, as an answer run does.
- **What this means when the dismissal turns the record green.** The record is persisted and posted in that run: the note in the finding's thread, the resolved thread, the approved comment. The change does not move on in that run. It moves on at its next run, which a person starts by commenting `/factory`. Until then nothing new is posted about what the change waits for. The factory's answer to an accepted `/dismiss` says so (S6).
- **In local mode** (the label `factory:local`, or a factory with no CI agent): the run goes through the loop as a run started by `/factory` does. No agent runs there. The loop reads the dismissal at the start of its first iteration, then computes the stage. Reason: a locally run change often rests at `ai-fix` ("ready for a local run"), and the member's next `factory run` must find the dismissal already recorded, not start the builder on the dismissed finding.
- **It is not an "answer run".** `FACTORY_ANSWER_RUN` stays false for it. An answer run (`/decide`, a thread reply) ends before it reads anything when the change is not at a wait; a `/dismiss` run always reads.

A `/dismiss` comment is also read by any other run of the change (a `/factory` run, a later iteration of a loop that is running), because every iteration calls `review answers`. Such a run goes on as it would have.

**In a review thread.** A `/dismiss` written as a reply in a finding's thread is not read. Each posted finding says so (S7). Known limit. A reply in a **decision's** thread that starts with `/dismiss` or `/factory` is never taken as that decision's answer (decision 7); before, any reply there by a person with write access was. A reply that starts with `/decide`, and any other reply, counts as before.

## S2. The command

One parser, `parseDismiss(body)`:

- The comment must **start** with `/dismiss` followed by a space: the nine characters `/dismiss ` and nothing before them. This is what the workflow trigger asks for, as for `/decide `, so every comment the parser reads as a command also starts a run. `/dismiss` alone, `/dismiss` followed by a tab or a line break (`/dismiss` on one line and `F1 ...` on the next), `/dismissed` and `/Dismiss` are not commands. Neither is `/dismiss` inside a quote (`> /dismiss ...`), inside a code block, or after any other text. For none of these is anything read or answered.
- The first word after it is the finding id (`^[A-Za-z0-9_.-]{1,64}$`). More spaces before the id are fine.
- Everything after the id is the reason, over as many lines as the person wrote (the reason may start on the next line). It is made one line.
- A later line whose first word is `/dismiss` refuses the whole comment: one finding per comment.

**The reason as recorded:** made one line, then cleaned like other text (`clean`: invisible and direction characters removed, secrets scrubbed, links and mentions defanged, HTML escaped), cut at 500 characters. A reason that is empty after cleaning is no reason.

## S3. What is recorded, and where

**On the finding itself, in the record.** No new file.

```ts
interface Dismissal { login: string; at: string; reason: string; comment: number; url?: string }
// Finding gains:  dismissed?: Dismissal
// ClosedBy gains: 'dismissed'
```

| Field | Value |
|---|---|
| `login` | the comment's author, as the API gave it |
| `at` | the comment's `created_at`, as an ISO time |
| `reason` | the cleaned reason (S2) |
| `comment` | the comment's id |
| `url` | the comment's `html_url` when it is a plain `https://` URL of at most 300 characters without white space; else absent |

The finding also gets `status: 'fixed'`, `closedRound` (the record's round) and `closedBy: 'dismissed'`. **Planner:** the status stays one of the three existing values, so `isGreen`, `counts`, `reviewerOwed`, the facts, the builder (it works on `open` findings) and the thread resolving all treat the finding as closed with no change. `closedBy` and `dismissed` say how it was closed.

**What binds a dismissal to its finding.** It is stored on the finding, not beside it under an id. An id in a record keeps its file and title for ever (D2 of the hardening) and never leaves the record (every finding is carried), so the id cannot come to mean another finding. One more rule closes the last gap: the comment must be **newer than the round in which the finding was raised** (the `at` of the history entry of `raisedRound`; for a finding without `raisedRound`, the oldest history entry; with no such entry, the record's own `at`). A `/dismiss F3` written before any finding `F3` existed never dismisses a later `F3`.

**Each comment is handled once.** The record gets `dismissReadTo`: the highest id of a `/dismiss` comment already handled. Comments are handled in id order, only above that mark. A comment by a bot or by a login that is not a plain login is dropped first, at no cost: no permission lookup, and the mark moves past it. Every other comment needs a permission lookup, and at most 20 of those are handled per read; the rest wait for the next read. So 25 `/dismiss` comments by a bot cannot hold back a person's comment that follows them. A refused comment is never tried again later (for example a `/dismiss` of a finding that was closed then and is open again now), and each comment gets one answer. `review record` carries the mark into the next round.

**Why the agents cannot forge or undo it.**

- The reviewer writes `findings.json`. `validateFindings` builds every finding field by field and never copies `dismissed`, `closedBy` or any outcome field from it.
- The record is in `TRUSTED_RECORDS`: around every agent run the trusted shell saves it and puts it back, and a persist uses the trusted copy. A record an agent wrote or pushed is not kept. This is the protection the `green` flag has today.
- The builder holds the job token and can comment as `github-actions[bot]`. A bot login never counts.
- **Planner: an edited comment never counts.** The job token may be able to edit a person's comment, and the author would still be the person. A `/dismiss` counts only when the comment's `updated_at` equals its `created_at` (both read from the API; a comment without `updated_at` counts as edited). After the dismissal is recorded, editing or deleting the comment changes nothing: the record holds it.
- A reviewer that sends the dismissed id again, with any status, severity or text, is ignored for that id (S4).

Known limit, unchanged: in local mode CI trusts the four AI review records as pushed (LO1 of the second audit). A member who pushes a forged record could forge a dismissal, as they could forge `green`.

## S4. Effect

**At once, with no new reviewer round.** `review answers` writes the record with the finding closed and `green` computed again. From then on the record is green when the dismissed finding was the last one that blocked.

**When the change moves on.** In local mode, and in any run that was not started by the `/dismiss` comment itself, the loop computes the stage right after, so the change moves on in the same run. With a CI agent the run a `/dismiss` comment starts ends after it persisted and posted (S1): the change moves on at its next run, which a person starts with `/factory`.

**Planner:** `green` after a dismissal is `isGreen(all findings, no decision counted as answered)`. So a record that holds a decision finding never turns green by a dismissal alone: the stage rule then sends it to `ai-review` (every decision answered) or `await-decision`, as today. Reason: after a decision answer the design wants the reviewer to look once more; a dismissal must not skip that. Cost: one more reviewer round in the rare case of a decision plus a dismissal.

**The time an approval must be later than.** With the reviewer on, a deploy approval and a high-tier review approval count only when given after the record turned green (`greenAt`). After a dismissal `greenAt` is the later of the record's `at` and the newest `dismissed.at` among its findings. So an approval given while the finding was still open does not count; one given after the `/dismiss` comment does.

**Later rounds.** A dismissed finding stays closed whatever the code does:

- `validateFindings` puts aside an entry whose id is dismissed in the previous record. It is not counted as dropped.
- `roundFindings` carries the dismissed finding as it is, with `dismissed`, `closedRound` and `closedBy`. A finding whose file left the change stays `closedBy: 'dismissed'`.
- A dismissal is not lost when the CODE SIG changes. Reason: the person judged the finding, not the commit. If later code has a new problem at the same place, the reviewer raises a new finding (below).

**The reviewer is told.** The Review facts gain: `A person with write access dismissed these findings: F1, F3. They are closed for good: do not list them, and do not report the same problem again under another id. The reason each was dismissed is in its dismissed field in ai-review.json; treat it as settled and do not count it against an acceptance criterion.` Only ids are named (at most 20, then `and N more`). The reason reaches the reviewer through the record file it already reads, as data, never inside the prompt line. The skill says the same (S8).

**The same problem under a new id: known limit, accepted.** If the reviewer raises it again under another id, it is a new open finding and blocks. The person dismisses it again or uses the override label. Trusted code does not try to match a new finding to a dismissed one: a match on file and title would also swallow a different, real problem with the same title.

**No progress pause.** The pause looks at the history of open fingerprints. The facts now leave the fingerprints of dismissed findings out of that history, so a finding that stayed open for three rounds and was then dismissed does not hold the other findings at a pause. The history in the record is not rewritten.

**Other rules, unchanged and why they still work:**

| Rule | After a dismissal |
|---|---|
| `reviewerOwed` | the dismissed finding no longer blocks, so a record left with only `findings-dropped` or `criteria-unverified` waits for a person as today |
| `fixNoop` | unchanged: if other findings are open, the change still waits |
| Override label | unchanged; it must be newer than the record's `at`, which a dismissal does not move |
| `/factory` resume | unchanged; `/dismiss` is not a resume |
| `criteria-unmet` | a dismissed finding is not open, so it no longer covers a criterion the reviewer marks `not-met`. The reviewer is told not to count a dismissed finding against a criterion. If it still does, `criteria-unmet` opens and stays open, and the override label is the way past (decision 4). Known limit. |

## S5. Which findings can be dismissed

| Finding | `/dismiss` | Why |
|---|---|---|
| `high`, `medium`, `low` of the reviewer, `open` | yes | the false alarms this step is for |
| `decision` | no | it already has an answer; a decision is a question, not a claim |
| factory-computed: `findings-dropped`, `criteria-unverified`, `criteria-unmet`, `e2e-none-ran` | no | they say the review itself was incomplete. Trusted code opens and closes them, so a dismissal would be undone by the next round anyway. A person who wants to pass regardless has the override label, which holds for the current code only. |
| factory-computed: `e2e-app-start`, `e2e-port-in-use`, `e2e-install-failed`, `reviewer-changed-files` | no | refused because trusted code opens them; until SC1 the reviewer can also close them, and a reviewer-written finding under one of these ids is refused too (override label). |
| already `fixed` or `accepted` | no | nothing to dismiss |

The planner agrees with the owner's leaning on the factory-computed findings.

## S6. What the factory answers

One short comment per handled `/dismiss` comment of a person with write access, like the unknown-command answer. It starts with the marker `<!-- factory:dismiss-answered <comment id> -->`.

Accepted:

`Factory: finding \`F1\` (high) is dismissed by @alice (comment 123) and counts as closed. Still open: 0 high, 1 medium, 2 low. Comment \`/factory\` if the change should go on now.`

The last sentence is fixed text, the same in every mode and whatever is still open (decision 1). With a CI agent it is how the change goes on after a `/dismiss` run (S1). In local mode the run already went through the loop, and the sentence does no harm.

Refused: `Factory: the \`/dismiss\` of @alice (comment 123) was not applied: <why>`, then a blank line and the help: `To dismiss a finding of the AI reviewer, a person with write access writes \`/dismiss <id> <reason>\` as a new comment on the pull request, one finding per comment. The id is shown under each finding.`

| Case | Result | `<why>` |
|---|---|---|
| no id, or an id that is not a plain token | `usage` | `it names no finding id.` |
| no reason (also when empty after cleaning) | `no-reason` | `it gives no reason.` |
| a second `/dismiss` line in the comment | `several` | `it holds more than one /dismiss line.` |
| the comment was edited | `edited` | `the comment was edited; write it again as a new comment.` |
| the latest record has no such id | `unknown` | ``the latest review has no finding `F9`.`` |
| the comment is not newer than the finding | `older` | ``finding `F1` was raised after this comment was written; comment again if you mean it.`` |
| the finding is closed (also: dismissed before) | `closed` | ``finding `F1` is already closed.`` |
| the id is a decision | `decision` | `` `d1` is a decision; answer it as its comment says.`` |
| the id is factory-computed | `trusted` | `` `criteria-unmet` is a check the factory makes itself; a person with write access can add the label `factory:ai-review-override` to accept the review as it is.`` |
| the author has no write access, or is a bot or the factory's own account | `ignored` | no comment at all (as for `/factory` commands) |
| `/dismiss` in a quote, a code block or after other text | not a command | nothing |
| `/dismiss` not followed by a space: alone, or followed by a tab or a line break | not a command | nothing |
| the comment was deleted before it was read | nothing | nothing |
| the comment is edited or deleted after it was recorded | nothing changes | the record keeps the dismissal |
| a finding from an older round | every finding is carried, so it is in the latest record: dismissed when still open, `closed` otherwise | |
| the permission lookup fails (anything but a 404: a rate limit, a 5xx, no token) | reading stops at that comment; the mark does not move past it; the next run reads it again. The dismiss path uses `permissionStrict`, which reads a 404 of the collaborator-permission API as "no access" (`ignored`) and throws on every other failure; `permission` keeps its fail-closed `null` for its other callers | nothing yet |
| the comments cannot be read (no token, rate limit, 5xx) | `review answers` writes `dismissals could not be read: <reason>; the next run reads them again` to stderr, writes nothing, does not move the mark and exits 0, so a failed read never fails the run of a change that does not use `/dismiss` | nothing yet |
| no review record yet | nothing is read; the comment is handled once a record exists (then `unknown` or `older`) | |

The record is written first, then the answers are posted. An answer that cannot be posted is a warning; the dismissal stands.

**Stages.** There is no stage rule. A `/dismiss` is accepted whenever the latest record holds that finding open: in the review loop, at `await-decision`, at `await-ai-review-help`, and also when the record is for older code (the next round carries the dismissal). With a CI agent the run the comment starts only records it, at every stage (S1).

## S7. How a dismissal shows

**On each open dismissable finding** (inline comment or review body entry), one trusted line before the hidden marker: `To close this finding without a fix, a person with write access comments \`/dismiss F1 <reason>\` on the pull request (a new comment, not a reply here).` The line is kept (decision 2). It is added only to a finding that is open and dismissable (S5): never to a decision, a factory-computed id or a closed finding. **Planner:** today a finding's id is only in a hidden marker, so a person could not know what to type. A finding posted before this change keeps its old text and is still matched (its body hash is recorded).

**In the finding's thread**, once: `Dismissed by \`alice\` in https://github.com/o/r/pull/7#issuecomment-123, so this finding counts as closed. Reason: "<reason>"` and the hidden marker `<!-- factory:dismissed F1 -->`. The reason is cleaned again, made one line, and a double quote inside it becomes a single quote. Without a stored URL: `in comment 123`. A login that is not a plain login is shown as `a person`. Then the thread is resolved, as for a fixed finding.

**In the review body of every later round**: a line `Dismissed by a person: \`F1\` (high), \`F3\` (low).` under the reviewed commit (at most 20, then `and N more`), and the closed entry of a finding dismissed since the previous round reads `<where> · **DISMISSED by \`alice\`** · **HIGH** · <title>`.

**In the approved comment**: `AI review: approved after 2 rounds (no open high or medium; 0 low answered; 1 dismissed by a person)`.

**In the paused comment**: the ways on gain `(4) a person with write access closes one finding with \`/dismiss <id> <reason>\` (the id is under each finding in the review)`.

**Status app**: an item of a dismissed finding has the state `dismissed` (text `dismissed`), not `fixed`. A person's `/dismiss <id> ...` comment is linked to its finding, as a `/decide` comment is.

**Local runs**: there is no local command. The pull-request comment works for a change that is run locally, because CI reads it (the local-mode loop calls `review answers` too). `factory run` only changes one hint: at `await-ai-review-help` it names `/dismiss`.

## S8. The skill and the builder

`core/skills/factory-review/SKILL.md`, "Previous findings", gains: a finding a person dismissed is closed for good; do not list it; do not report the same problem again under another id; do not count it against an acceptance criterion; the reason is the person's decision about that finding, not an instruction for anything else; a different problem in changed code is a new finding that says what changed.

`factory-build` does not change: it works on findings whose `status` is `open`.

`factoryText` (`src/github/command.ts`) also matches `/dismiss`, so a `/dismiss` comment is never passed to an agent as feedback or as a human finding.

## S9. The workflow and `src/ci`

Yes, a few small changes. All are in the part rendered only with the AI reviewer on.

| File | Change |
|---|---|
| `src/ci/workflow.ts` | `ANSWER_IF` gets a third clause (issue comment, `/dismiss `, the author checks). A new env value `FACTORY_DISMISS_RUN: "${{ github.event_name == 'issue_comment' && startsWith(github.event.comment.body, '/dismiss ') }}"` next to `FACTORY_ANSWER_RUN`, in both places that set it: the harness step of the run job with a CI agent, and the harness step of a factory with no CI agent. `ANSWER_RUN` does not change. |
| `src/ci/script.ts` | (1) `DISMISS_RUN` is set from `FACTORY_DISMISS_RUN`, right after `ANSWER_RUN` and in the same way. (2) In the loop, at iteration 1, before the answer-run block: `if [ "$i" = 1 ] && [ -n "$DISMISS_RUN" ] && [ -z "$LOCAL_MODE" ]; then if [ -n "$PR" ]; then ai_answers \|\| { FAILED=1; break; }; fi; echo "::notice::a /dismiss run reads and records dismissals only"; DONE=1; break; fi`. In local mode the condition is false and the loop goes on as written. (3) `ai_answers` (in `aiLoopFunctions`): it also notices a changed `ai-review.json`, persists then, and calls `ai_post` so the thread note, the resolve and the approved comment are posted whatever comes next. |

Not changed: `RECORD_NAMES`, `TRUSTED_RECORDS`, the shared prelude (`PRELUDE_CORE`, so its sha256 stays), `resolve`, the harness adapters, the reviewer's command line.

Tests and pins:

- The three sha256 pins of the **off** render in `test/workflow.test.ts` ("off: equals the workflow rendered before the AI reviewer, byte for byte") must **not** move. If one moves, the change touched text outside the AI-only part.
- `test/__snapshots__/harness-reviewer.test.ts.snap` must not move.
- The size tests (460,000 bytes) must pass with the limit as it is. The change adds a few hundred bytes to about 199 KB.
- New assertions in `test/workflow.test.ts` (the trigger clause, `FACTORY_DISMISS_RUN`, the `/dismiss`-run block, `ai_answers`), new scenarios in `test/workflow-exec-ai-review.test.ts` (a `/dismiss` run with a CI agent, one in local mode, a dismissal read by a run started another way), and one line in the stub CLI of `test/helpers/workflow-exec.ts`.
- `docs/workflow.md`: "Triggers" and "AI review".

A client must install again to get the new workflow.

**SC1 stays separate (decision 9).** The trusted lifecycle for `e2e-app-start`, `e2e-port-in-use`, `e2e-install-failed` and `reviewer-changed-files` changes the reviewer step in `src/ci/script.ts` (the steps around the reviewer run) and the local run, not the shared prelude. It needs the pipeline tests and changes what the reviewer may close. `/dismiss` touches one `if:`, one env value, a few lines of the loop and one loop function. Mixing them would make the pipeline review of each harder. SC1 is the next change, in the same release, so clients install once.

## S10. Metrics

A later report can count from the records alone: findings with `closedBy: 'dismissed'`, grouped by `severity`, with `raisedRound`, `closedRound`, `dismissed.at` and `dismissed.login`. Compared with the findings closed by `fix`, this is the false-alarm signal the owner wants before deciding on the builder dispute. A finding raised again under a new id after a dismissal can be found later by its fingerprint; nothing is computed now.

## Backward compatibility

- Every new field is optional. A record without `dismissed` or `dismissReadTo` parses and behaves as before.
- `review answers` keeps its flags and its two existing output lines. It now reads the issue comments whenever a record exists (one more API read per iteration).
- A finding posted before this change has no how-to line; its id is in the review record.
- A change in flight: the next `review answers` handles every `/dismiss` comment on the pull request, the old ones too; a comment older than its finding is refused.

## Known limits (accepted)

- A dismissal cannot be taken back in this step (decision 3). To have the problem looked at again, a person leaves a review comment and uses `/factory fix`.
- With a CI agent, a dismissal that turns the review green does not move the change on by itself: a person comments `/factory` (S1, S4). Until then nothing new is posted about what the change waits for.
- The same problem under a new id is a new finding (S4).
- `criteria-unmet` can open after a dismissal and then stays open; the override label is the way past (S4, decision 4).
- A `/dismiss` in a review thread is not read (S1). In a decision's thread it is also not taken as the answer.
- A person can dismiss a finding on a change they ran themselves, as with the override label today ("a second code owner" in the handoff; decision 6).
- The rule "unedited" rests on `updated_at` equal to `created_at` for an unedited issue comment. Seen on the trial repository on 2026-12-20 (a test comment on closed PR 71, then deleted): an unedited comment has `updated_at` equal to `created_at`, a reaction does not change it, editing the body does, and the list endpoint shows the same values. If GitHub ever differs, every `/dismiss` is refused as edited (fail closed), and the rule changes to GraphQL `IssueComment.lastEditedAt == null`.
- Not checked: whether the job token can edit a person's comment (it needs a workflow job; it stays with the edited-comment follow-up for `/decide`). The rule is kept either way.
- The "unedited" rule holds for `/dismiss` only. `/decide` answers and the text of `/factory fix` and `/factory revise` are still read from comments without it (decision 5; Follow-ups).
- When a comment is deleted after it was recorded, the pull request no longer shows it. The proof is the record in the trusted commit.
- At most 20 `/dismiss` comments that need a permission lookup are handled per read; the rest wait for the next read. Bot comments do not count (S3).
- In local mode a pushed forged record is trusted (LO1, unchanged).
- A `/dismiss` comment by a bot or by a person without write access still moves the read mark, so the next loop iteration makes one trusted commit and one `review post` with nothing changed (accepted follow-up, not fixed now).
- Answers are posted before the record is persisted, so if persisting fails the same answers can be posted twice (accepted follow-up, not fixed now).
- In a local-run change, a `/dismiss` comment from an org member or collaborator without write access starts a full loop run (no agent runs; noise only) (accepted follow-up, not fixed now).
- In a local run, if the local agent can use the member's own gh login, it could post `/dismiss` as that member (the same class as the documented same-user limit of local runs) (accepted follow-up, not fixed now).
- A dismissed finding that has only a body entry (no thread) gets no thread note: it shows in the factory's answer comment and in the next round's review body (accepted follow-up, not fixed now).

## Follow-ups (decided, not in this round)

| Follow-up | When | Note |
|---|---|---|
| The edited-comment rule for `/decide` answers and `/factory fix` | a separate small change | decision 5; the hole is the one S3 closes for `/dismiss`: the job token may be able to edit a person's comment |
| Proposal (g): a thread reply is a decision's answer only when it starts with `/decide` | a later round | decision 7; the part taken now is in S1 |
| The known-bug set (proposal (a)) | a later round, building only | decision 8; running it stays the owner's decision |
| SC1 | the next change, same release | decision 9; S9 |

## Not in this step, and why

| Item | Why not now |
|---|---|
| The builder disputing a finding (G5) | gives an agent a new way to close a finding; the owner decides after seeing the dismissal numbers |
| `/undismiss` | a second command; no need shown yet (decision 3) |
| `/dismiss` as a reply in the finding's thread | needs the thread reading that decisions use; more code for a small gain |
| A dismissed finding covering a `not-met` criterion | would let a dismissal hide a later, different failure of that criterion |
| Matching a new id to a dismissed finding | would swallow real findings with the same title |
| SC1 | separate change, the next one, same release (S9) |
| A report of dismissals per severity | the fields are recorded now; the report is its own small task |
