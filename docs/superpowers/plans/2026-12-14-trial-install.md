# Trial install on a realistic repository Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to carry this out task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Install the factory the way a client would, on a repository it was not written around, and take one ticket to a merged pull request. Record everything that needed a workaround.

**Spec:** `docs/onboarding.md`. The trial follows it as written; where it cannot, that is a finding.

**Why:** every run so far used `sample-app`, without required checks, without its own CI and without files the installer has to merge with.

## Global Constraints

- The test repository is throwaway. It must be public for branch protection on this account (private refused with HTTP 403), so it holds no private code.
- `claude-haiku-5-5`, `anthropic-key`. Estimated spend for the whole trial: under 1 USD. The owner stores the secret; it is deleted when the trial ends.
- New repository, ticket, merge and approval labels: confirmed with the owner when reached.
- Follow `docs/onboarding.md` literally. A step it does not mention is a finding.
- A result is recorded only if observed, in `acceptance/trial-install-results.md`.

## What the owner decides first

| Decision | Recommendation |
|---|---|
| Which repository | a public copy of a small open-source TypeScript web app with its own tests and CI: real enough to surprise, nothing private |
| How the client's CI runs on factory pull requests (`docs/onboarding.md`, prerequisite 5) | start with (a), a person re-triggers it; try (b), a GitHub App, only if (a) is too clumsy |

## Review Focus

1. Required checks never report on a `factory/*` pull request, so it cannot be merged.
2. The client's own `CODEOWNERS`, `AGENTS.md`, `CLAUDE.md` or `.gitignore` loses content on install.
3. The client's tests need an install step or tools the trusted test run does not provide.
4. The client's existing workflows react to factory labels, comments or branches.
5. A client formatter or linter check fails on `factory-evidence/`.

---

### Task 1: Choose and prepare the repository

- [x] **Step 1:** Propose two or three candidate apps with their licence, test command, install command and CI; the owner picks one. _SharzyL/pastebin-worker (MIT, pnpm)._
- [x] **Step 2:** Create the public copy. Run its tests and CI once, unchanged. Expected: green, or choose another. _iAveshh/factory-trial-pastebin, default branch `goshujin`; `PR Tests` green on PR 1 (run 49313744060, jobs `test`, `coverage-goshujin`, `report-coverage`). The production `deploy.yml` was removed. The first pull request, opened seconds after the first push, started no run; an empty commit did._
- [x] **Step 3:** Add what a client would already have if missing: `CODEOWNERS` with a `*` rule, `AGENTS.md`, `CLAUDE.md`, branch protection (code-owner review, the CI check required, no direct pushes, admins included).

### Task 2: Install

- [x] **Step 1:** `npm ci && npm run bundle && npm run check:third-party` in the factory, then `factory install` with `--pins`.
- [x] **Step 2:** Compare every pre-existing file before and after. Expected: nothing of the client's lost, managed `CODEOWNERS` block last.
- [x] **Step 3:** Set `stack.testCommand`, `buildCommand` and `installCommand` in `factory.yaml`; labels, Actions permission, secret.
- [x] **Step 4:** Open the install pull request and merge it through branch protection. Expected: the client's CI passes on it.

### Task 3: One ticket to merge

- [x] **Step 1:** A small real feature as an issue, labelled `factory`; approve spec and plan.
- [x] **Step 2:** Build, verify, deploy (a sandbox deploy command, `label` mode).
- [x] **Step 3:** Get the required check to run (prerequisite 5) and merge. Expected: merged without an admin override and without weakening protection.
- [x] **Step 4:** A second small ticket touching a different area. Check the D12 fix here: the `pre-deploy` reviewer must not hold over files already on `main`.

### Task 4: Record and close

- [x] **Step 1:** Write `acceptance/trial-install-results.md`: each onboarding step, what happened, each workaround, time and cost.
- [ ] **Step 2:** Each mismatch: a failing test and a fix, or a documented limit in `docs/onboarding.md`. A fix that widens what the agent may do is the owner's decision. _Partly: T11, T13, T14 and T16 are open._
- [ ] **Step 3:** Delete the secret; the owner chooses whether to keep the repository. _Secret deleted 2026-12-14; keeping the repository is undecided._
