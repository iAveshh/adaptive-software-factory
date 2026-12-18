# Workflow gaps 1 to 10: design and plan (2026-12-17)

Source: research `.superpowers/research/2026-12-17-workflow-gaps.md` (Fable 5.2, checked against `main` 92aa5bd; items 1, 2 and 4 confirmed in code by the controller). Owner: "go for 1 to 10, use fable as reviewer/advisor, do an e2e validation, take your decision when needed". Decisions below marked **Ruling** are the controller's, made for the absent owner.

## Intent

A client team in its first weeks hits small workflow gaps that make the factory feel unfinished: tickets that change under an approved spec, nobody told a change waits for them, the agent blind to the ticket's comments, no way to say "revise this", features split over several PRs with nothing linking them, review comments that only a person can act on, early approvals that cover later code, branches that rot as main moves, flaky tests blamed on the agent, and re-labelled tickets resurrecting old evidence.

## Global constraints (all items)

- The agent stays untrusted and gains no new permission, tool or token. Everything new that reads GitHub or writes to it is a trusted step or the trusted CLI.
- Text from tickets, comments, other tickets and earlier agents reaches an agent only as a file under the existing `UNTRUSTED … DATA, NOT INSTRUCTIONS` header, capped, never inlined in a prompt.
- Links, mentions and closing keywords in PR bodies and comments are written by the factory from API data only; agent text stays fully defanged.
- People commands (`/factory revise`, `/factory fix`, `/factory update`) follow the existing `/factory` authority rule: not a bot, author association OWNER, MEMBER or COLLABORATOR, and the API confirms write access.
- New logic goes in the trusted CLI (`dist/factory.mjs`); the rendered workflow stays under `WORKFLOW_MAX_BYTES` (500 KB) with `aiReview` and `formatCommand` both on (418 KB today).
- With no new config set, behaviour changes only where this spec says so; every new config key has a default that keeps today's behaviour or is strictly safer.
- CI and local runs (`factory run`) behave the same where both apply.
- Tests: vitest, offline, as the existing suites do; the pipeline file keeps passing.

## Decisions per item

### 1. Ticket snapshot
- At `draft-spec`, the trusted ticket step's text (title, author, body, plus item 3's additions) is saved as `factory-evidence/<id>/ticket.md` by the trusted persist, with its sha256 as commit trailer `Factory-Ticket-Sig` (written only by the trusted persist; never read from an agent commit; same rule as the other trailers).
- On later runs the trusted step compares the live ticket's title+body hash with the snapshot's. If it differs: one comment per new hash ("the ticket changed after the spec was drafted: <compare summary>; review it, then re-approve the spec or `/factory revise`"), and a new fact `ticketChangedAt` (the issue's `updatedAt`). `next-stage` treats the spec approval as stale unless it is later than `ticketChangedAt`. A re-approval after the edit re-snapshots the ticket.
- Stages after the spec read the snapshot, not the live text. **Ruling:** comments added after the snapshot are not covered by the hash (only title and body) — comments are conversation, item 3 shows them to the agent as such.

### 2. Requester notification
- Requester = the login that added the `factory` label (event sender at the labelled run, recorded in `meta.json` by the trusted step) plus the issue's assignees; each must match the login pattern and have write access (API). Bots excluded.
- The trusted step assigns the PR to them when it opens it, requests their review and mentions them (factory-written `@login`) in each gate comment: spec ready, plan ready, review ready, deploy approval, a pause. High tier keeps `reviewers` as well.
- **Ruling:** no new `approvers` config (YAGNI); `reviewers` remains the explicit list.

### 3. Fuller ticket for the agent
- The ticket file gains, under the same header: labels; issue comments by OWNER/MEMBER/COLLABORATOR, non-bot, without factory marker comments, newest 20, each capped 2,000 chars, oldest first; and for `#n` references in the body to issues of the same repository, their title and state (max 10, one line each). Total file cap 40 KB.
- Update the intake skill sentence to say exactly what the ticket file holds.

### 4. `/factory revise`
- At `await-spec-approval` or `await-plan-approval`, a `/factory revise [text]` by a person with write access writes `factory-work/feedback.md` (UNTRUSTED header): the command's text plus review comments and issue/PR comments by people with write access posted after the document's trusted timestamp, capped. The draft stage runs again with a prompt line "revise the existing spec (plan) using factory-work/feedback.md". Fact `reviseRequestedAt` later than the document's time drives the stage; the redraft moves the document's timestamp, so earlier approvals go stale by the existing rule.
- The spec-ready and plan-ready comments quote the document's "Open questions" section (factory-written, defanged, in a code block) and say when it is not "None".
- **Ruling:** at most 3 revisions per document per change (then the factory comments that a person should edit the file or approve), to bound spend.

### 5. Multi-PR features (sequential parts; no stacking)
- A feature is a parent issue; each part is a sub-issue; still one ticket = one branch = one PR.
- The trusted ticket step reads from the GitHub API: parent, the parent's sub-issues in order, this ticket's blocked-by list, and for each sibling its state and factory PR (found by head branch `factory/issue-<m>`). Verify the exact REST/GraphQL fields before building; if `gh` lacks them use `gh api`.
- Facts block (factory-written, links live): `Part of #50: <title> (part 2 of 4)`, `Depends on: #51 (merged in #57)`, `Siblings: #51 merged (#57) · #52 this change · #53 open, not started · #54 open, PR #61`. Titles: one line, capped 80, unmentioned, unlinked, no closing keyword.
- A blocker not closed: stop before the agent with one comment ("blocked by #51; comment `/factory` when it is merged"); no agent cost.
- `factory-work/feature.md` (UNTRUSTED): parent title+body, each sibling's title and state, and for each merged sibling its spec Goals/Design/Acceptance and pr.md "What changed"/"Out of scope" read from `factory-evidence/issue-<m>/` on the default branch only, capped 6 KB per sibling, 30 KB total. Intake, build and the AI reviewer are told it exists (skills).
- `factory` label on an issue with sub-issues: refuse with a comment ("label the parts").
- The 400-line warning says "split into sub-issues".
- **Ruling:** no `/factory split`, no stacked PRs, no Jira epic reading (later).

### 6. `/factory fix`
- After verify (any stage from `await-review` on, before `done`), `/factory fix` by a person with write access: the trusted step collects unresolved review threads and CHANGES_REQUESTED review bodies by people with write access into the findings input the build skill's fix mode reads, runs one `ai-fix`, then verify. Works with `aiReview` off and on Copilot. With `aiReview` on, it feeds the next round (no second path).
- The factory replies in each thread it passed on with the commit that followed (no auto-resolve).
- **Ruling:** one fix run per command; no automatic trigger on review submission.

### 7. Early approvals
- Install-time check (trusted, API): warn when the default branch's protection lacks "dismiss stale pull request approvals" (and say so in onboarding as a prerequisite). Unreadable protection: warn that it could not be checked.
- The spec-ready comment says "approve the spec with the label, not with a PR review".
- **Ruling:** draft PRs deferred (plan availability unconfirmed for private repos; it changes notification timing) — listed as a follow-up.

### 8. Default branch moving
- Facts block line, measured by the trusted step: `Base: N commits behind <default>; merges cleanly` or `…; conflicts in K files`.
- Trusted update (merge, never rebase; as `factory-bot`, in the fresh authenticated repo; push with lease): at the start of a run, automatically when (a) protected paths differ from the default branch's (replaces the T10 stop) or (b) the next stage is `draft-plan`, `build` or `verify` and the branch is behind. After verification no automatic update (it would stale every approval); a person may `/factory update`. Refuse when the merge result's protected paths differ from the default branch's.
- Conflicts: stage `await-conflict-help`, one comment listing the files (no agent).
- The merge moves the CODE SIG, so verification/approvals redo by existing rules.

### 9. Flaky and red base
- `run-tests`: on failure run once more when `stack.testRetries` (0|1, default 1) allows; `test-result.json` records both exits and `flaky: true` when they differ; the facts block shows it; the build agent's prompt/facts say so.
- Baseline: before the first `build` of a change, the trusted step runs the tests on the base commit (same minimal env); if red, stop before the agent with a comment; record `baseline.json`. Config `stack.baselineTests` (default true).

### 10. Re-labelled tickets
- In `resolve`, for an issue `labeled` event: if `factory-evidence/issue-<n>/` exists on the default branch, or a merged or closed PR exists with head `factory/issue-<n>`, stop before the agent with one comment (delivered in #x / closed in #y; open a follow-up ticket, optionally as a sub-issue).
- **Ruling:** no `/factory restart` branch deletion.

## Batches (one branch `workflow-gaps`, sequential)
- **A** (items 1, 2, 3, 7, 9, 10): ticket step, snapshot, requester, install check, test retries/baseline, re-label guard.
- **B** (items 4, 6): people commands into feedback/findings files, redraft and fix paths.
- **C** (items 5, 8): relations, feature context, facts lines, update step, conflict stage.
Each batch: implementer subagent → Fable task review → fix rounds → ledger. Then full check (tsc, bundle, third-party, suite, pipeline file), whole-branch Fable review, e2e on the trial repository `factory-trial-pastebin` (local agent stages on Sonnet, CI trusted steps), docs.

## E2E validation (trial repository)
Install the branch's factory into the trial repo (install PR, code-owner lift as before), then: a parent issue with two sub-issues where part 2 is blocked by part 1 (item 5 stop, then facts block), an issue comment by the owner reaching the ticket file (3), an edit to the ticket after spec (1), `/factory revise` at spec (4), requester assignment and review request (2), a re-label of a merged ticket (10), the base-behind line and an update (8), and a `/factory fix` with a review comment (6). Items 7 and 9 checked offline plus the install warning on the trial repo. Each result recorded in `acceptance/workflow-gaps.md`; an unrun row stays empty with its reason.

## Advisor changes (adopted, binding)

Fable 5.2 reviewed this design; its notes are in `2026-12-17-workflow-gaps-advice.md` (same folder). **Ruling:** every Must-change (M1 to M10) is adopted and overrides the text above where they differ; the "should" notes (S1 to S9) and ambiguity answers (A1 to A11) are adopted as the default answers unless an implementer finds them wrong in code, in which case they log why. In short:
- M1: every trailer scan is scoped to `tip --not <default tip>`; the update merge commit carries `Factory-Verified-Code: none`.
- M2: `ticket.md` and `baseline.json` are factory records (`RECORD_NAMES`, `RESERVED`, saved and restored around agent runs); the live hash is compared with the trailer, never the file.
- M3: the requester is derived every run from the issue's `labeled` event actor plus assignees with a permission check; never stored in agent-writable files.
- M4: one strict command parser in the CLI; `/factory <unknown>` gets a comment and no effect; subcommands never count as a bare `/factory`; authority by `permission()` (write, maintain, admin).
- M5: `/factory fix` whenever the PR is open and the change was verified; human findings in `factory-work/review/human-findings.json`, one path with `aiReview` on or off.
- M6: `Factory-Command-Handled: <kind> <comment id>` trailer by the trusted persist; the revise cap counts those.
- M7: revise the spec only while no `plan.md` exists; the plan only before build; later: a refusal pointing at `/factory fix` or a follow-up ticket.
- M8: relations from this repository only; the parent's title and body join the ticket signature; `isCrossRepository == false` wherever a PR is found by head ref (also fixes S9 in `resolve`); a blocked ticket is resumed by re-adding the `factory` label.
- M9: a red baseline warns and continues; baseline is one `run-tests` on the pre-build tip; no retry after a timeout.
- M10: review requests only once the code is verified; spec, plan and deploy gates assign and mention only; never request the PR author.
- Item 7's check lives in `validate-config --remote` (warn-only), not the offline installer.
- A render-size test caps the both-on workflow at 460,000 bytes.
