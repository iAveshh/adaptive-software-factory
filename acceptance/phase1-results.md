# Phase 1 acceptance results

**NOT YET EXECUTED - owner action required.** Follow `acceptance/phase1.md`; this file is an empty template. Do not fill it in from the build environment.

Run date: ______  Executed by: ______  Repository: ______  Factory version: ______

## Steps

| Step | Expected | Observed | Pass/Fail | Link (run / PR / comment) |
|---|---|---|---|---|
| P1-P10 prerequisites | all ticked | | | |
| 0 (see table below) | all assumptions resolved | | | |
| a install and push | | | | |
| b issue 01 labelled `factory` | | | | |
| c spec approval | | | | |
| d plan approval | | | | |
| e build/verify, `staging` approval | | | | |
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
| 0.ii | `@anthropic-ai/claude-code@2.1.319` exists | | | |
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
