# Missed questions (T8) and second deploy request (T9) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A change that waits for a decision says so in one comment, and an extra run does not ask for a second deploy approval of the same code.

**Architecture:** T8 copies the pattern of `review paused`: a new trusted CLI call posts one comment for each set of open questions. T9 adds a small job without an agent between `run` and `deploy`. It asks GitHub whether an earlier run already has a deploy of the same change and code open, and then skips the second request.

**Tech Stack:** TypeScript, vitest, bash in the rendered workflow, `gh api` (REST).

**Spec:** `acceptance/team-trial.md`, rows T8 and T9.

## Approaches considered

- T8: (a) turn the run red: rejected, a wait is no failure. (b) add a line to the review: rejected, that is what people missed. (c) one comment of its own with the questions and a mention: chosen.
- T9: (a) give the run job `actions: read` and check there: rejected, that job runs an agent, and more rights for it need the owner's yes. (b) a marker comment for each request: rejected, it goes stale when a run is cancelled. (c) a job of its own, with no agent, that reads the live state: chosen.

## Global Constraints

- The `run` job's permissions do not change. Only the new job gets `actions: read`.
- The new job runs no agent, checks out only the default branch, and gets no secret except `github.token`.
- A failed or refused check in the new job never blocks a deploy request: the deploy is then asked for as today.
- The comment holds no text of the agent outside what `clean` and `oneLine` allow, and only zforge's own unedited comments count as already posted.
- `src/ci/script.ts` and `src/ci/workflow.ts` are also being changed in other branches: touch as few lines as possible, and move or reformat nothing.
- Texts are short, simple English.

## Review Focus

- The questions change after a new review round: a new comment is posted, because its set of questions is new.
- One of three questions is answered: no second comment for the two that stay open in the same round, unless a run is started again and the set differs. Then the new comment lists only the open ones.
- An agent writes `@name`, a marker or a link in a question's title: it is shown as plain text and mentions nobody.
- The earlier deploy request was rejected, cancelled or has finished: the next run asks again.
- Two different changes, or the same change with newer code, wait at once: neither hides the other.

---

### Task 1: One comment that says the change waits for a decision (T8)

**Files:**
- Modify: `src/review/post.ts`, `src/cli/review.ts` (and the CLI's command table and help), `src/ci/script.ts` (`ai_wait`)
- Test: `test/review-post.test.ts`, `test/cli-support.test.ts`, `test/workflow-exec-ai-review.test.ts`

**Interfaces:**
- Produces: `WAITING_MARKER = '<!-- zforge:ai-review-waiting -->'`; `waitingComment(rec: ReviewRecord, decisions: Decisions): string`; `postWaiting(gh: ReviewClient, pr: number, rec: ReviewRecord, decisions: Decisions, log?: PostedLog, mention?: string[]): Promise<boolean>`; CLI `zforge review waiting --change <id> --pr <n> --repo <r> [--mention "<logins>"] --config <file>`.
- The key marker is `<!-- zforge:ai-review-waiting-for <sha256 of the sorted "id:fingerprint" lines of the unanswered decisions> -->`.

Exact text for two open questions (one question: "waits for 1 answer"):

```
**zforge waits for 2 answers.** Nothing more happens on this change until a person with write access answers.

- `d1` · src/a.ts:12 · <title>
- `d2` · <title>

Answer each one with a new comment: `/decide d1 <your answer>`. zforge then goes on by itself, so no `/zforge` is needed.
```

- [ ] **Step 1: Failing tests** in `test/review-post.test.ts`:
  - `waitingComment lists only unanswered open decisions, with id, place and title`
  - `postWaiting posts once for the same set of questions, again for another set`
  - `postWaiting ignores a comment with the marker that zforge did not post`
  - `postWaiting posts nothing when no decision is open`
  - `a title with @someone, a marker or a newline mentions nobody and stays on its line`
  - `mentions at most 5 valid logins`
- [ ] **Step 2:** Run `npx vitest run test/review-post.test.ts`. Expected: the new tests fail, because `postWaiting` does not exist.
- [ ] **Step 3:** Implement the functions next to `postPaused`, reusing its mention rule through one shared helper. Use `answeredDecisions` to know what is answered. Keep the comment below `BODY_CAP` with `capped`.
- [ ] **Step 4:** Add the CLI call beside `reviewPaused`, with the same argument checks. Test: it prints `waiting comment posted`, or `waiting comment not needed` when nothing was posted.
- [ ] **Step 5:** In `ai_wait`, for stage `await-decision` and only when no new answer was read (`before` equals `after`), call it, then `ai_persist_posts`. Failing test first in `test/workflow-exec-ai-review.test.ts`: a run that ends at `await-decision` leaves exactly one waiting comment, a second run without an answer adds none, and a run that finds an answer adds none.
- [ ] **Step 6:** Run the three test files. Expected: pass. Commit.

### Task 2: No second deploy request for the same code (T9)

**Files:**
- Create: `src/deploy/waiting.ts`, `test/deploy-waiting.test.ts`
- Modify: `src/ci/workflow.ts`, `src/ci/script.ts` (one short script), the CLI's command table
- Test: `test/workflow.test.ts`

**Interfaces:**
- Produces: `openDeploy(run: CommandRunner-like, o: { repo: string; ownRun: string; change: string; code: string }): Promise<{ url: string } | null>`; CLI `zforge deploy-waiting --repo <r> --run <id> --change <id> --code <sig>`, which prints `ask=no` and a notice with the link, or `ask=yes`.
- Job `deploy-check`, `name: deploy-check (${{ needs.gate.outputs.change }} ${{ needs.run.outputs.code }})`, `needs: [gate, run]`, `if: needs.run.outputs.stage == 'deploy'`, `permissions: { contents: read, actions: read }`, 5 minutes, output `ask`.
- The `deploy` job gets `needs: [gate, run, deploy-check]` and `if: "!cancelled() && needs.run.result == 'success' && needs.run.outputs.stage == 'deploy' && needs.deploy-check.outputs.ask != 'no'"`.
- The job is rendered only with `deploy.approval: environment`. With `label` the rendered workflow does not change.

Rule: list the runs of this workflow with status `waiting`, `pending`, `queued` and `in_progress` (each `per_page=100`). Leave out the own run. In each run read the jobs. A run counts when it has a job with exactly the name above, `conclusion: success`, and a job `deploy` whose `status` is not `completed`.

- [ ] **Step 1: Failing tests** in `test/deploy-waiting.test.ts`: `finds a waiting deploy of the same change and code`, `ignores another change`, `ignores other code`, `ignores its own run`, `ignores a finished or skipped deploy`, `an API error gives ask=yes and a warning`, `an id that is only the start of another id does not match`.
- [ ] **Step 2:** Run them. Expected: fail, because the module does not exist.
- [ ] **Step 3:** Implement `openDeploy` and the CLI call.
- [ ] **Step 4: Failing tests** in `test/workflow.test.ts`: the new job's permissions are exactly `contents: read, actions: read`; the `run` job's permissions are unchanged; no agent step and no secret in the job; `label` renders no such job; the deploy still runs when `deploy-check` fails.
- [ ] **Step 5:** Render the job. Check every place that lists job names or needs (jira-report, health, the client CI reader that leaves out zforge's own jobs, status app) and handle the new job there. Update the workflow hashes on purpose, and say so in the commit.
- [ ] **Step 6:** Run the tests. Expected: pass. Commit.

### Task 3: Docs and the whole suite

**Files:** `docs/guides/deploy.md`, `docs/workflow.md`, `CHANGELOG.md` (Unreleased), `acceptance/team-trial.md` (T8 and T9: "Repaired on this branch, not yet seen on real GitHub"), `docs/handoff.md`, the master plan `docs/superpowers/plans/2026-12-13-close-decisions-and-real-system-checks.md`.

- [ ] **Step 1:** Write one or two sentences in each place.
- [ ] **Step 2:** As a normal user, not root, run once and save the output: `npx tsc --noEmit`, `npm run bundle`, `npx vitest run --exclude 'test/workflow-exec-pipeline-*.test.ts'`, `npx vitest run test/workflow-exec-pipeline-`. Expected: all pass. After a failure run only the failed files again.
- [ ] **Step 3:** Commit.
