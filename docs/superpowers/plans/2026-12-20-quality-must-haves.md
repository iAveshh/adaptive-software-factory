# Quality must-haves Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the small must-haves from the benchmark (who may start a run, test-integrity facts, a line per acceptance criterion, a scope check in the AI reviewer) and fix the order and open decisions for the three large ones.

**Architecture:** Batch A adds trusted checks only: new CLI code called from the trusted shell, new measured facts in the pull-request body, one more rule in `evidence verify`, and skill text. The agent gets no new right and no new command. Batch B (test-ticket set, network limits, the client's CI in the loop) changes what the factory runs or may do, so each gets its own design and plan first.

**Tech Stack:** TypeScript (ESM), Node 22, zod, vitest, esbuild, bash in `src/ci/script.ts`.

**Spec:** the master plan, section "Next: proof of quality" (`docs/superpowers/plans/2026-12-13-close-decisions-and-real-system-checks.md`, items Q1 to Q5), and the write-up it links (https://claude.ai/artifact/E6J2zfCjSDYkytLqeZbt6L). The owner asked in the project thread for the six must-haves to be planned and built (2026-12-19 UTC, "plan these and start implementing"); until then Q1 to Q5 were proposals. A separate Fable 5.2 reviewer checked this plan against the code; its 15 corrections are applied.

## Global Constraints

- The agent stays untrusted: no new allowed command, no new permission, nothing it writes decides a gate.
- Trusted shell lives in `src/ci/script.ts`; expressions (`${{ }}`) only in `if:` and `env:`, never in `run:`.
- Config and CLI come from the default branch. A new CLI flag must be optional, so a workflow rendered before this change still works.
- The rendered workflow stays under 460,000 bytes (test in `test/workflow.test.ts`); do not raise the limit.
- `test/workflow.test.ts` pins sha256 hashes of the rendered workflow, and `test/__snapshots__/` pins command lines. After a change to `src/ci/`, check that the difference is only what the task meant, then update them.
- Changes opened before this work must keep working: every new document rule applies only to `docStandard: 2`.
- Text that reaches a comment or a pull-request body from a file name or a login is untrusted: no mentions, no HTML, no control characters (use the helpers in `src/cli/pr-body.ts`).
- Docs and comments in short, simple English. Record a result only if it was seen.
- `aiReview.enabled` is on by default where the harness can run it (Claude Code), off otherwise (owner, 2026-12-19; `docs/decisions.md`). Tests about behaviour without the reviewer set `enabled: false` themselves.

## Review Focus

1. The permission lookup fails (network, API error): the run must stop with a comment, never start the agent.
2. A workflow rendered before this change calls the new CLI without the new flags: the pull-request body must still be built, without the new line.
3. A file name in the diff holds `@`, a backtick, a newline or HTML: the facts line must not mention anyone or break the block.
4. A change opened under `docStandard: 1` is at verify when the factory is updated: `evidence verify` must not ask it for `AC` lines.
5. A spec whose acceptance criteria are prose, not a list: no `AC` line is asked for, and nothing fails.

---

## Batch A: build now

### Task 1: Only a person with write access can start a run with the label (Q4)

**Files:**
- Modify: `src/github/ticket.ts`, `src/cli/ticket.ts`, `src/cli/subcommands.ts` and `src/cli/main.ts` (`HANDLERS`), `src/ci/script.ts` (`resolveScript`), `src/ci/workflow.ts` (the resolve step's `env`)
- Test: `test/ticket.test.ts`, `test/workflow-exec-scripts-2.test.ts` (the WG7 tests of the re-labelled ticket guard), `test/cli-support.test.ts` (pins the `SUBCOMMANDS` list), `test/helpers/workflow-exec.ts` and `test/helpers/workflow-exec-pipeline.ts`, `test/workflow.test.ts` (hashes)
- Docs: `docs/workflow.md` (trigger table and trust section), `docs/onboarding.md`, `docs/cli.md`, `docs/decisions.md` (a new entry: who may start a run)

**Interfaces:**
- Produces: `starterCheck(permission: (login: string) => Promise<string | null>, login: string): Promise<{ ok: boolean; comment: string }>` in `src/github/ticket.ts`. It uses `approverCheck` from `src/github/client.ts` (write, maintain or admin; a failed lookup is "no", not tried again).
- Produces: CLI `factory ticket starter --repo <R> --login <L> --out <file>`: prints `go` or `stop` and exits 0; on `stop` the comment is in `--out`.
- Consumes: env `SENDER_LOGIN` in the resolve step, set from `${{ github.event.sender.login }}`.

The comment, exactly (the login only when it matches `LOGIN_RE` in `src/github/ticket.ts`, else the word `someone`; written without `@`):

```
<!-- factory:stopped -->
Factory stopped: the `factory` label was added by <login>, who does not have write access to this repository, or the check could not be made. The agent was not run. A person with write access removes the label and adds it again.
```

- [ ] **Step 1: Failing unit tests** in `test/ticket.test.ts`: `starterCheck` returns `ok: true` for roles `write`, `maintain`, `admin`; `ok: false` for `triage`, `read`, `null` and a lookup that throws (asked once); the comment starts with `<!-- factory:stopped -->`, holds the login for `octo-cat`, and holds `someone` (and no `@`) for the login `@evil <b>`.
- [ ] **Step 2: Run** `npx vitest run test/ticket.test.ts`; the new tests fail because `starterCheck` does not exist.
- [ ] **Step 3: Implement** `starterCheck` and the `ticket starter` subcommand, following `ticketGuard`.
- [ ] **Step 4: Failing script tests.** First keep the existing tests alive: the fake CLI in `test/helpers/workflow-exec.ts` answers `ticket starter` with `go` by default (env `STARTER=stop` or `STARTER=fail` for the new cases), and every issues-event environment in both helpers sets `SENDER_LOGIN` to a login that the pipeline's stub `gh` (`S.perms`) gives write access. Then the new cases: with the stub `gh` answering `triage` for the labeller, the resolve step posts the comment on the issue, writes `FACTORY_SKIP=1`, creates no branch and runs no agent; with `write` it goes on as today; with the permission call failing, and with the CLI itself failing, it stops the same way (Review Focus 1). In the last case the shell posts the same text itself with `someone`.
- [ ] **Step 5: Implement** in `resolveScript`, inside the existing `if [ "$EVENT_NAME" = issues ]` block of the re-labelled ticket guard, as its first statement (so after the `GATE_CHANGE` check and before `EVD=`); create the temp directory `G` first and use `--out "$G/s"`: `ST="$(${CLI} ticket starter ...)" || ST=failed`; anything but `go` posts the comment and calls `skip`. Add `SENDER_LOGIN` to the resolve step's `env` in `src/ci/workflow.ts`.
- [ ] **Step 6: Run** the two test files, then `npx vitest run test/workflow.test.ts test/conformance.test.ts`; update the pinned hashes after checking the rendered difference is only this step.
- [ ] **Step 7: Docs**: the trigger table in `docs/workflow.md` says the labeller needs write access and that a failed check stops the run; `docs/onboarding.md` says a member with the triage role can file the ticket but a person with write access adds the label; `docs/cli.md` lists `ticket starter`. Also say the limits: the `gate` job queues the event before this check, so such a label still takes a place in the change's queue; a custom organisation role based on write is refused, as it already is for approvals (`permission()` prefers `role_name`). Add the `docs/decisions.md` entry.
- [ ] **Step 8: Commit** `Only a person with write access can start a run with the factory label`.

### Task 2: Test-integrity facts from trusted code (Q2, first half)

**Files:**
- Create: `src/evidence/test-integrity.ts`, `test/test-integrity.test.ts`
- Modify: `src/cli/pr-body.ts`, `src/ci/script.ts` (the block that writes `"$PRT/n"` and calls `pr-body`), `src/local/run.ts` (the same call for local runs), `src/review/prompt-facts.ts`, `src/cli/review.ts` (new `review integrity --patch-file`, and `review facts` with a new optional `--integrity <d,r,s,b|unknown>`), `review_open` in `src/ci/script.ts` (count the trusted `"$RD/diff.patch"` right after it is written, before the app starts, and keep the answer in `REVIEW_INTEGRITY`; never the copy in `factory-work/review/`) and the `review_prompt` call (pass `--integrity "$REVIEW_INTEGRITY"`; it reads nothing under `$RD/`), and the local callers in `src/local/run.ts` and `src/local/run-steps.ts`
- Test: `test/pr-body.test.ts`, `test/review-facts.test.ts`, the pipeline test that checks the pull-request body, `test/workflow.test.ts` (hashes)
- Docs: `docs/workflow.md` ("Evidence records versus security gates"), `docs/cli.md`

**Interfaces:**
- Produces, in `src/evidence/test-integrity.ts`:
  - `interface TestIntegrity { deleted: string[]; renamed: { from: string; to: string }[]; skips: { file: string; line: number; marker: string }[]; binary: string[] }`; `binary` holds the test paths (not deleted) of a `Binary files ... differ` line
  - `integrityCounts`, `countsText` and `parseCounts`: the counts as `d,r,s,b` or `unknown`, for `review integrity` and `review facts --integrity`
  - `isTestPath(path: string): boolean`
  - `testIntegrity(patch: string | null): TestIntegrity | null`. Input is a unified diff: for the pull-request body, `git diff -M -U0 --text --no-color --no-ext-diff --no-textconv <base>...<tip> -- . ':(exclude)factory-evidence'`; for the review facts, the review's existing `diff.patch` (made with `--no-renames` and default context, so a rename shows there as a deletion). The parser therefore counts context lines for line numbers. `null` in gives `null` (unknown). The callers read the file with `readText`, which cuts at `READ_MAX`: a file of `READ_MAX` bytes or more is passed as `null`, never as a cut patch.
  - `integrityLines(t: TestIntegrity | null): string[]`
- Consumes: `buildPrText` gets an optional `integrity?: TestIntegrity | null`; `prBodyCmd` gets an optional `--patch-file <f>`. When the flag is absent the body has no integrity line (Review Focus 2). `reviewFactsText` gets an optional `integrity` of counts only (`IntegrityCounts | null`), from `review facts --integrity` in CI and from the review diff in memory in a local run.

Rules the tests pin:

- `isTestPath`: true when a folder in the path is `test`, `tests`, `__tests__` or `e2e`; or a folder is `spec` or `cypress` and the file has a code extension (not `.md`, `.txt`, `.json`, `.yml`, `.yaml`); or the file name matches `.test.<ext>`, `.spec.<ext>` or `.cy.<ext>`, `_test.go|py|rb|ex|exs`, `test_*.py`, or ends `Test|Tests|IT|Spec` before `.java|.kt|.cs|.scala|.groovy|.swift`. False for `src/latest.ts`, `docs/testing.md`, `contest/a.ts`, `docs/superpowers/specs/x.md`, `src/integration/x.ts`.
- `deleted`: test paths under `deleted file mode`. `renamed`: `rename from` / `rename to` pairs where the old path is a test path.
- `skips`: added lines (`+`, not `+++`) in test paths that match one of the markers below. Every marker needs a word boundary (or line start) before it and a literal dot where one is written, so `process.exit(`, `benefit(`, `submit.only`, `test.Skip(`, `@IgnoreProperties` and `[IgnoreDataMember]` do NOT match (tests pin each of these). Skip markers: `it|test|describe|suite` followed by `.concurrent.skip` or `.concurrent.only`; `it|test|describe|context|suite` followed by `.skip`, `.skipIf`, `.todo`, `.fixme`, `.fails` or `.failing`; `xit(`, `xdescribe(`, `xtest(`, `xcontext(`; `@pytest.mark.skip`, `@pytest.mark.skipif`, `@pytest.mark.xfail`, `pytestmark = pytest.mark.skip`, `pytest.skip(`, `this.skip()`, `@Test(enabled = false)`, `@unittest.skip`, `self.skipTest(`, `raise SkipTest`; `@Ignore` and `@Disabled` not followed by a letter; `t.Skip(`, `t.Skipf(`, `t.SkipNow(` (and the same with `b.`) with `t` or `b` a whole word; `#[ignore` followed by `]` or ` =`; `[Ignore]`, `[Ignore(`, `[Fact(Skip`, `[Theory(Skip`, `Assert.Ignore(`. Focus markers (they silence the other tests), reported in the same list: `it|test|describe|context|suite` followed by `.only`; `fit(`, `fdescribe(`. `line` is the line number in the new file, from the hunk header. `marker` is the matched text.
- `integrityLines`: `null` gives `["Warning: test integrity: unknown (the diff could not be read or is too large). Check the test files yourself."]`; no hit gives `["Test integrity: no test file deleted or renamed, no skip marker added"]`; hits give one line starting `Warning: test integrity:` with the parts that apply, joined by `; `, for example `Warning: test integrity: 1 test file deleted (a/b.test.ts); 2 skip or focus markers added (c.test.ts:10, d_test.go:4). Check each before approving.`; test files in `binary` give the part `N test files changed as binary (…)` Each list shows at most 10 entries, then `and N more`; the whole line is at most 2,000 characters. The no-hit wording is deliberate: it does not say the tests are intact. Not detected, and said so in `docs/workflow.md`: bracket access such as `it["skip"]`, test cases or assertions removed from a file that stays, and edits to a test script or test config (`package.json` `scripts.test`, a vitest or jest exclude).
- Paths are the builder's text. In the pull-request body each path goes through `oneLine(path, 120)`, then every character outside `[A-Za-z0-9._/ -]` becomes `?`; a path with `@`, a backtick, `<`, a newline, `Closes #12`, a markdown link, bold, an image, a bidi control or a parenthesis in it cannot mention, open code, close an issue, render or break the line (Review Focus 3). The 2,000-character cap is applied again after the body's cleaning, so the line in the body is at most 2,000 characters. Git quotes unusual paths in double quotes: strip the quotes, keep the escapes. A test with 30 paths of 4,000 characters each must end (the body's cut loop must not hang) and keep the line under 2,000 characters.
- The reviewer's facts are trusted text with no quote, dollar sign, backtick or backslash (`src/review/prompt-facts.ts`), so they carry counts only, never paths.

- [ ] **Step 1: Failing tests** in `test/test-integrity.test.ts` for every rule above, built from small literal patches.
- [ ] **Step 2: Run** `npx vitest run test/test-integrity.test.ts`; fails because the module does not exist.
- [ ] **Step 3: Implement** the module.
- [ ] **Step 4: Failing tests** in `test/pr-body.test.ts`: with `integrity` given, the block has the line right after `Tests:`; with it `undefined`, the block is byte-for-byte as before; a hostile path is cleaned. In `test/review-facts.test.ts`: with hits, the reviewer's facts hold the sentence `Trusted check: this change deletes <N> test files, renames <N>, adds <N> skip or focus markers and changes <N> test files as binary; find them in changed-files.txt and diff.patch and judge each: a test removed or skipped without a reason given in pr.md is a finding.`; with no hit, no sentence; with an unknown result, the fixed sentence `Trusted check: the test-integrity check could not be made for this change; check the test files yourself for removed or skipped tests.`
- [ ] **Step 5: Implement** in `pr-body.ts`, `prompt-facts.ts` and `review.ts`; in `script.ts` write the patch to `"$PRT/p"` in its own statement after the numstat line (a failed patch removes only `"$PRT/p"`, never `"$PRT/n"`) and pass `--patch-file "$PRT/p"`; do the same in `src/local/run.ts`, with the same `--no-ext-diff --no-textconv` flags because a local run uses the member's git config.
- [ ] **Step 6: Run** the changed test files and `test/workflow.test.ts`; update hashes and snapshots after checking the difference. Extend one pipeline test (the one that asserts on the pull-request body) to expect the "no test file deleted" line.
- [ ] **Step 7: Docs** and **commit** `Test-integrity facts in the pull request and the AI review, measured by trusted code`.

### Task 3: A line per acceptance criterion in `pr.md` (Q2, second half)

**Files:**
- Modify: `src/evidence/folder.ts`, `src/evidence/document.ts`, `src/evidence/verify.ts`, `src/cli/evidence.ts`, `src/local/run-steps.ts`, and every other place that compares `docStandard` with `1` (`grep -rn docStandard src`)
- Modify: `core/skills/factory-intake/SKILL.md`, `core/skills/factory-verify/SKILL.md`, `core/skills/factory-review/SKILL.md`
- Test: `test/document.test.ts`, `test/verify.test.ts`, `test/evidence.test.ts`, `test/skills-lint.test.ts`, the stub agent in `test/helpers/` that writes `pr.md` for the pipeline tests

**Interfaces:**
- Produces: `docStandardOf(meta): 0 | 1 | 2`. The sites: `src/evidence/folder.ts` (the return and parameter types), `src/evidence/verify.ts` (the variable and the `=== 1` check become "1 or more"), `src/cli/evidence.ts` (`init` writes 2; the `=== 1` check on write becomes "1 or more"; `raise-tier` writes back the value the folder had, never a fixed 1), `src/local/run-steps.ts` (writes 2). The "is 0" check in `src/gates/facts.ts` stays. A test pins that `raise-tier` on a standard-2 folder keeps 2.
- Produces, in `src/evidence/document.ts`:
  - `criteriaCount(spec: string): number`: the top-level list items in the spec's "Acceptance criteria" section, counted with the same list counter that `openQuestionCount` uses (so code fences are respected); `- [ ]` items count; a thematic break (`* * *`, `- - -`, `***`) does not; 0 when the section is prose.
  - `missingCriteria(spec: string, pr: string): number[]`: the numbers from 1 to `criteriaCount(spec)` for which the "How verified" section of `pr.md` has no line matching `^\s*(?:[-*+]\s+)?(?:\*\*AC<n>\*\*|AC<n>\b)` (a bold `**AC1**` counts).
- `verifyEvidence` (in `src/evidence/verify.ts`), only when the folder's standard is 2 and both documents are present and well-formed: for each missing number it adds `pr.md (How verified: no line for AC<n>)`.

The rule is checked in `verifyEvidence` only, not in `evidence write` (at intake `pr.md` says "not built yet"). The reviewer of this plan confirmed that no stage before `verify` uses it (`verified` in `src/gates/facts.ts` already needs `codeVerified`), and that the deploy callers and the acceptance check see the same `pr.md`.

This is a record for the reviewer and the approver, not a control, and `docs/workflow.md` must say so: the agent can write `meta.json` (and so set the standard back to 1), a spec with prose criteria asks for nothing, and each line is the agent's own claim.

Skill text (exact wording to add):
- intake, in "The documentation standard": `Write the acceptance criteria as a list, one testable statement per item. They are numbered in order, from 1 (the reviewer numbers them the same way), and the pull request description refers to them as AC1, AC2, ...; keep the order when you revise.`
- verify, step 7: `Under "How verified", write one line per acceptance criterion of the spec, in order: "- AC<n>: <the test file and test name, or the manual check> - <passed | failed | not verified>". "evidence verify" refuses a pr.md with a line missing. The line is your claim: the reviewer and the approver check it.`
- review, in "Look for": `an "AC<n>" line in the pull request description that names a test which does not exist, does not exercise the criterion, or did not pass (high);`

- [ ] **Step 1: Failing tests**: `criteriaCount` (list of three, nested sub-items not counted, prose gives 0, missing section gives 0); `missingCriteria` (all present; `AC2` missing; `AC10` does not satisfy `AC1`; lines outside "How verified" do not count); `verifyEvidence` with standard 2 reports `pr.md (How verified: no line for AC2)`; with standard 1 the same folder is complete (Review Focus 4); prose criteria ask for nothing (Review Focus 5); `docStandardOf` for 0, 1, 2 and junk.
- [ ] **Step 2: Run** them; they fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Update** the three skills. In `test/helpers/workflow-exec-pipeline.ts` give `PIPE_SPEC` a two-item criteria list and `PIPE_PR_VERIFIED` the lines `- AC1: ...` and `- AC2: ...`; leave `PIPE_PR` (intake) and `GOOD_SPEC` / `GOOD_PR` in `test/helpers/docs.ts` unchanged. Add one pipeline assertion that the change stays at `verify` when the `AC2` line is missing. Then run `npx vitest run test/skills-lint.test.ts test/conformance.test.ts test/install.test.ts` and update pinned skill output if any.
- [ ] **Step 5: Run** `test/document.test.ts test/verify.test.ts test/evidence.test.ts test/gates.test.ts test/local-run.test.ts` and one pipeline file (`test/workflow-exec-pipeline-d1-1.test.ts`).
- [ ] **Step 6: Docs** (`docs/onboarding.md`, documentation standard) and **commit** `A line per acceptance criterion in pr.md, checked by evidence verify (docStandard 2)`.

### Task 4: Scope check in the AI reviewer, and the records

**Files:**
- Modify: `core/skills/factory-review/SKILL.md`
- Modify: `docs/status.md`, `docs/handoff.md`, the master plan (rows Q2 and Q4, and a pointer to this plan)
- Test: `test/skills-lint.test.ts`, `test/harness-reviewer.test.ts` (if it pins skill text)

Add to the review skill's "Look for" list, after the `AC<n>` item added in Task 3:

`- work outside what the ticket and the spec ask for: unrelated refactoring, changed behaviour the spec does not name, a test deleted, skipped or weakened. Out-of-scope work is medium; a test removed or skipped with no reason given in the pull request description is high;`

- [ ] **Step 1:** Add the item; run the skill tests; update pinned text if any.
- [ ] **Step 2:** Update the records: `docs/status.md` ("What is built": the starter check, the integrity facts, the criterion lines, the scope check; all tested offline only, not yet seen on GitHub), `docs/handoff.md`, and the master plan rows Q2 and Q4 ("built, tested offline; not yet seen on GitHub"). Correct row Q2 there: the criterion lines are checked by `evidence verify`, not by `evidence write`.
- [ ] **Step 3: Commit** `AI reviewer checks scope; records updated`.

### After Batch A

- [ ] The whole main suite: `npx vitest run --exclude 'test/workflow-exec-pipeline-*'`, and `npm run typecheck`, `npm run bundle`.
- [ ] The pipeline tests run in the factory's CI on the pull request (workflow code changed). All must pass before the pull request is offered for merge.
- [ ] A whole-branch review by a separate Fable 5.2 reviewer.
- [ ] Not done by this plan and said so in the pull request: a run on real GitHub. The trial repository needs a re-install to pick the change up; that is the owner's call.

---

## Batch B: design first

Each item below gets its own design in `docs/superpowers/specs/` and its own plan, reviewed by Fable 5.2, before any code. The order is the build order.

| Item | What the design must settle | Needs from the owner |
|---|---|---|
| B1. The client's CI inside the loop (Q3) | Which route: (a) a `workflow_dispatch` trigger in the client's CI, started by the job that already holds `actions: write`; or (b) approving the waiting run GitHub creates for a job-token push. How the result is read (check runs of the verified commit), how failures reach the builder (a third input of `ai-fix`), the cap (two rounds), and what happens when the client has no CI | A decision on the extra permission. A trial on the trial repository first, which needs the re-install |
| B2. Network limits for the agent and for the tests (must-have 4) | Where the limit sits on a GitHub-hosted runner (firewall rules set by a trusted root step, or a container with no network for the test run); the allow list (GitHub, the package registry, the model provider, the deploy target); how `deps` still installs; how a blocked call is reported | Whether a third-party action may be used (it falls under the 180-day registry rule) |
| B3. A fixed set of test tickets with hidden checks (Q1) | Where the tickets and their hidden checks live (outside the repository the agent sees); the runner (the gates need a person's label, so either a stand-in for GitHub like the pipeline tests use, with the real agent, or a scripted approver on a private test repository); what is recorded (pass rate, cost, turns, review rounds); how many trials | A budget. One pass of 10 tickets is about 10 to 22 USD on Sonnet 5.5; about 32 USD of the 40 USD trial total is left |

The AI reviewer is on by default where the harness can run it (owner, 2026-12-19; `docs/decisions.md`). `aiReview.enabled: false` in `factory.yaml` turns it off.
