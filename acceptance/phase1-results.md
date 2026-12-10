# Phase 1 acceptance results

**NOT YET EXECUTED - owner action required.** Follow `acceptance/phase1.md`. Only the setup rows below are filled in; no pipeline run has happened.

Not testable on this account: step e's approval through a protected environment and any claim that relies on branch protection of `main`. Record them as not tested, never as passed. Step e itself can be run with `deploy.approval: label` (record which mode and which sign-in).

Run date: 2026-12-10 (setup only)  Executed by: iAveshh, with Claude Code  Repository: iAveshh/factory-acceptance (private)  Factory version: ______

## Steps

| Step | Expected | Observed | Pass/Fail | Link (run / PR / comment) |
|---|---|---|---|---|
| P1-P10 prerequisites | all ticked | P1, P3, P4, P5, P8 done; P9 GitHub-hosted. P6 and P7 REFUSED by the account plan (HTTP 403 branch protection, HTTP 422 required reviewers). P2 (API key secret) and P10 (claude login) pending | Fail (P6, P7 not met) | https://github.com/iAveshh/factory-acceptance/pull/1 |
| 0 (see table below) | all assumptions resolved | | | |
| a install and push | | | | |
| b issue 01 labelled `factory` | | | | |
| c spec approval | | | | |
| d plan approval | | | | |
| e build/verify, deploy approval (`staging` or label) | | | | |
| f acceptance-check | `ACCEPTANCE: PASS` | | | |
| g failure path (ticket 02) | | | | |
| h tamper check (bot label) | | | | |
| i stale approval | | | | |
| j high-tier path (ticket 03) | | | | |
| k1 guard before agent (no rewind) | | | | |
| k2 guard after agent (rewind; local tests / optional real run) | | | | |

## Defects found

| # | Step | Description | Severity | Fix commit |
|---|---|---|---|---|
| | | | | |

## Unverified assumptions resolved

| # | Assumption | Result (confirmed / refuted) | Evidence (command output) | Code/doc updated |
|---|---|---|---|---|
| 0.i | `total_cost_usd` > 0 on a successful run | | | |
| 0.ii | `@anthropic-ai/claude-code@2.1.319` exists | confirmed | `npm view @anthropic-ai/claude-code@2.1.319 version` printed `2.1.319` | no change needed |
| 0.iii | `--disallowedTools` comma-joined form | | | |
| 0.iv | `Read(//proc/**)` and `Bash(git show *--output*)` denies | | | |
| 0.v | `/advisor` in `claude -p`, or fallback | | | |
| 0.vi | fetch of `BASE_SHA` by SHA | | | |
| 0.vii | action SHA pins | | | |
| 0.viii | hook `timeout` units; `stop_hook_active` | | | |
| 0.ix | `Bash(git push origin HEAD)` exact match | | | |
| 0.x | `claude --version` output string | | | |
| 0.xi | `permissionDecision` `ask` | | | |
| 0.xii | `extraKnownMarketplaces` shape | | | |
| 0.xiii | headless `/security-review`, `/simplify`, `/ship`, `/steward` | | | |
| 0.xiv | direct headless `/code-review` | | | |
| 0.xv | `Bash(git x -y *)` deny also matches the bare command | | | |
| 0.xvii | Claude Code on an OpenRouter key | | | |
| 0.xviii | `claude setup-token` token in CI | | | |
| 0.xix | environment `protection_rules` readable by the job token | | | |
| 0.xx | which plans offer required reviewers on a private repository | | | |
