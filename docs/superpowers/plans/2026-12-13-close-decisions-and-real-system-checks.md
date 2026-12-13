# Open decisions and real-system checks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Nothing waits on an open decision, the factory is backed up, and every harness, sign-in and path the owner can reach has been run for real and recorded, or is written down as not testable.

**Architecture:** Housekeeping first, then real runs from cheapest to dearest: checks that need no model, Claude Code with the key already set up, Claude licence, environment approval, OpenCode, Copilot. The three runbooks (`acceptance/phase1.md`, `phase1b.md`, `phase1c.md`) hold the exact commands; this plan fixes the order, the gates and what happens on a mismatch.

**Tech Stack:** TypeScript, vitest, `gh` (`~/.local/bin/gh`), GitHub Actions. `export PATH=$HOME/.local/node/bin:$PATH` before npm.

**Spec:** `docs/superpowers/specs/2026-12-10-any-provider-any-harness-design.md` (also binding: `2026-12-09-adaptive-software-factory-design.md`).

## Global Constraints

- Test repositories are private and throwaway unless a task says otherwise. Test runs use `claude-haiku-5-5` (or the Haiku id of the provider); say the expected spend before starting a run.
- The owner stores secrets (`gh secret set`, typed by the owner); no key is pasted into chat, a file or a command line. A temporary secret is deleted when its task ends.
- Outward-facing actions (push, merge, close, new repository, new ticket) are confirmed with the owner when reached. Approval labels are added by the owner, or by the agent only when the owner says so for that label.
- A result is recorded only if observed. An empty cell stays empty; "not testable" is written with its reason, never as a pass.
- **On a mismatch** (the real behaviour differs from the runbook's expectation): file it under "Defects found", write a failing test, fix, run the covering tests, repeat the row. A fix that widens what the agent may do is a decision for the owner.
- `UNVERIFIED(<id>)` is removed only when its row passed, together with its runbook row and `docs/status.md` entry (`test/acceptance-runbook.test.ts` enforces the match).

## What the owner must provide

| Task | Needed | Without it |
|---|---|---|
| 1, 2, 3 | yes/no on each action | task waits |
| 4, 5 | Anthropic key (already a secret on the test repo); one full Haiku ticket cost about $0.09 | nothing to do |
| 6 | Claude subscription and `claude setup-token` | row 0.xviii stays open |
| 7 | a public throwaway repository, or a paid GitHub plan | `environment` mode stays untested |
| 8 | Anthropic key; OpenRouter credit for `openai-compatible` | OpenCode stays unverified |
| 9 | a Copilot licence (personal or organisation) | Copilot stays unverified |

## Review Focus

1. A real key or token sits in git history: the first push must not happen (Task 2, Step 1).
2. The uncommitted docs claim less or more than is true by now, or conflict with the OpenCode sections (Task 1).
3. A scenario leaves the test repo dirty (the bot-label workflow, a tampered branch, a changed cron) and spoils the next one (Tasks 4, 5: each ends by restoring `main`).
4. A tool run locally for step 0 with a real key has weaker limits than assumed: run it only in an empty scratch repository with no other secret in the environment (Task 8).
5. A real CLI rejects a flag or config key: the run must fail, not pass silently (Task 8, Step 2 includes a deliberately wrong key).

---

### Task 1: Commit the uncommitted documents

**Files:** `README.md`, `docs/onboarding.md`, `docs/status.md`, `docs/workflow.md`, `docs/architecture.html`, this plan.

- [ ] **Step 1:** Read all of the diff and `docs/architecture.html`; ask the owner whether each is theirs and wanted.
- [ ] **Step 2:** Commit what is wanted on `build/phase1`, then `git merge main`. Expected: one conflict, in `docs/status.md`; keep the OpenCode rows from `main` and the owner's wording about the real runs.
- [ ] **Step 3:** Correct statements in `README.md` that are out of date: two real tickets (not one), OpenCode exists and has not run for real.
- [ ] **Step 4:** `npx vitest run test/acceptance-runbook.test.ts test/final-fixes.test.ts`. Expected: all pass.
- [ ] **Step 5:** Commit, then `git switch main && git merge --ff-only build/phase1`.

### Task 2: Back up the factory

- [ ] **Step 1:** Search the whole history for credentials: `git log --all -p | grep -nE 'sk-ant-[A-Za-z0-9_-]{20,}|sk-or-v1-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}'`. Expected: only invented test fixtures. Judge every hit; a real one stops the task and is rotated.
- [ ] **Step 2:** With the owner's yes: `gh repo create iAveshh/adaptive-software-factory --private --source . --remote origin`, then `git push -u origin main`.
- [ ] **Step 3:** `git ls-remote origin refs/heads/main` equals `git rev-parse main`.

### Task 3: Clean up

**Files:** `src/ci/workflow.ts` (`PINNED_ACTIONS` comment), `acceptance/phase1.md`, `docs/status.md`.

- [ ] **Step 1:** `git worktree remove ../adaptive-software-factory-opencode`, then `git branch -d build/opencode build/phase1`. Expected: both delete without `-D`.
- [ ] **Step 2:** Test repo PRs 6 and 13: close both unmerged (recommended, the sample app stays at its starting point for the runbook's tickets), after saying so to the owner.
- [ ] **Step 3:** Ask the owner to confirm the action review (only licences and release notes were read). On yes, remove `UNVERIFIED(cc-actions-v7)`, its mapping row and its status row; run `npx vitest run test/acceptance-runbook.test.ts`; commit.

### Task 4: Claude Code checks that call no model

Record in `acceptance/phase1-results.md`.

- [ ] **Step 1:** Scenario f on issue 12's finished evidence. Expected: `ACCEPTANCE: PASS`, exit 0, or a named failing line (a defect).
- [ ] **Step 2:** Scenario k1 (tampered `factory/guard-test` branch). Expected: stops before any agent, same remote SHA afterwards, no `cost.json`. Delete the branch.
- [ ] **Step 3:** Scenario h part 2 (CLI `next-stage` with a bot approval). Expected: the approval is not counted.

### Task 5: Claude Code checks that call the model

- [ ] **Step 1:** Scenario i (stale approval) on a fresh small ticket at `await-plan-approval`.
- [ ] **Step 2:** Scenario h part 1 on the same ticket (bot-label workflow via reviewed PR). Remove the workflow from `main` afterwards.
- [ ] **Step 3:** Scenario g (ticket 02, failure path). Expected: no deploy on a failure and no silently weakened test.
- [ ] **Step 4:** Scenario j (ticket 03, high tier). The owner gives the GitHub review; a PR opened by the owner's own account cannot be approved by that account, so record what GitHub does and, if it blocks, add a second account as reviewer or mark j not testable.
- [ ] **Step 5:** Scheduled `health` (cron `17 5 * * 1`, no manual trigger): wait for the next Monday run, or change the cron on the test repo's `main` for one run and restore it. Record the run.
- [ ] **Step 6:** Commit the results and push.

### Task 6: `claude-licence`

- [ ] **Step 1:** Owner: `claude setup-token`, then `gh secret set CLAUDE_CODE_OAUTH_TOKEN --repo <test repo>`.
- [ ] **Step 2:** Set `auth: claude-licence` in the test repo's `factory.yaml`, re-run the install, merge. Expected: validate warns that one person's licence pays for every run.
- [ ] **Step 3:** One small ticket to `await-spec-approval`. Expected: the run succeeds with no `ANTHROPIC_API_KEY` in the harness step. Record row 0.xviii.
- [ ] **Step 4:** Restore `auth: anthropic-key`; `gh secret delete CLAUDE_CODE_OAUTH_TOKEN`.

### Task 7: `environment` deploy approval

- [ ] **Step 1:** Ask the owner: a public throwaway repository (this publishes the installed factory bundle and workflow) or a paid plan. On neither, write "not testable on this account" and end the task.
- [ ] **Step 2:** Install with `deploy.approval: environment`, protect `staging` with a required reviewer and `main` with branch protection. Run one ticket through. Expected: the deploy job waits for the environment review; nothing deploys before it. This also covers P6, P7 and rows 0.xix and 0.xx.
- [ ] **Step 3:** Record, then make the repository private or delete it (owner's choice).

### Task 8: OpenCode

**Files:** `src/harness/opencode.ts`, `test/harness-opencode.test.ts`, `acceptance/phase1c-results.md`.

- [ ] **Step 1:** In an empty scratch directory, `npm view @opencode/cli version`, install that exact version locally (rows `oc-npm-pkg`), record `opencode run --help`. If the package or `run --format json` does not exist, stop and report before changing the adapter.
- [ ] **Step 2:** Run `acceptance/phase1c.md` all of step 0 (rows 0.1 to 0.16) with the owner's key exported in that shell only. Add one control: a config with a misspelled key must be rejected or warned about, not silently ignored.
- [ ] **Step 3:** Apply the mismatch rule to every failed row. A failed deny row (0.2, 0.3, 0.5) blocks Step 4 until fixed.
- [ ] **Step 4:** New private repo `factory-acceptance-opencode`, `anthropic-key`, model `anthropic/claude-haiku-5-5`: scenarios a to e. Record; commit.
- [ ] **Step 5:** Same repo, `openai-compatible` with `baseUrl: https://openrouter.ai/api/v1` and secret `LLM_API_KEY`: one ticket to `await-spec-approval`. Delete the secret afterwards.

### Task 9: Copilot

**Files:** `src/harness/copilot.ts`, `test/harness-copilot.test.ts`, `acceptance/phase1b-results.md`.

- [ ] **Step 1:** Ask the owner which Copilot licence there is. None: record not run and end the task.
- [ ] **Step 2:** `acceptance/phase1b.md` step 0 in a scratch repo, then apply the mismatch rule.
- [ ] **Step 3:** New private repo `factory-acceptance-copilot` with `copilot-licence` or `copilot-org`: scenarios a to e. Record; delete any token secret; commit.

### Task 10: Close out

**Files:** `docs/status.md`, `README.md`, the three results files.

- [ ] **Step 1:** Update status and README to what was observed; list what is still untested and why.
- [ ] **Step 2:** Full suite once (`npm test`), `npx tsc --noEmit`, `npm run build`, `npm run bundle`. Expected: all pass.
- [ ] **Step 3:** Merge to `main` and push, with the owner's yes.

## Not in this plan

Plans 3 (local runs) and 4 (fallback, second-person approval); `opencode-key` and `copilot-licence` on OpenCode (until row `oc-credential-vars` finds the variables, which would be its own change); the parked trim-before-scrub redaction gap, which should be fixed before any client use.
