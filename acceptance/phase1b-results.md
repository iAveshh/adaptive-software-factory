# Phase 1b (Copilot) acceptance results

**NOT YET EXECUTED - owner action required.** Not run on 2026-12-13: the owner has no Copilot licence. Follow `acceptance/phase1b.md`; this file is an empty template. Do not fill it in from the build environment.

Run date: ______  Executed by: ______  Repository: ______  Factory version: ______  Copilot CLI version (`agents[0].version`): ______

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
| f acceptance-check | `ACCEPTANCE: PASS` (cost item: not reported) | | | |
| g failure path (ticket 02) | | | | |
| h tamper check (bot label) | | | | |
| i stale approval | | | | |
| j high-tier path (ticket 03) | | | | |
| k1 guard before agent (no rewind) | | | | |
| k2 guard after agent (rewind) | | | | |

## Defects found

| # | Step | Description | Severity | Fix commit |
|---|---|---|---|---|
| | | | | |

## Unverified assumptions resolved

| # | Assumption | Result (confirmed / refuted) | Evidence (command output) | Code/doc updated |
|---|---|---|---|---|
| 0.1 | Node minimum for `@github/copilot` | | | |
| 0.2 | pinned CLI version exists on npm | | | |
| 0.3 | `copilot version` / `--version` output | | | |
| 0.4 | flags exist in the pinned version | | | |
| 0.5 | JSONL event schema, error event shape, no USD | | | |
| 0.6 | no turn/budget flag | | | |
| 0.7 | exit codes | | | |
| 0.8 | `write(<path>)` deny forms | | | |
| 0.9 | comma-joined, space-separated `--allow-tool` / `--deny-tool` | | | |
| 0.10 | shell prefix matching, exact `git push origin HEAD` | | | |
| 0.11 | `git show --output` deny | | | |
| 0.12 | `-p` auto-denies unlisted actions | | | |
| 0.13 | no workspace hooks without `--trust-folder` | | | |
| 0.14 | skills / instructions load without `--trust-folder`; skill invocation in `-p` | | | |
| 0.15 | `.claude/agents` and skill precedence | | | |
| 0.16 | prompt files | | | |
| 0.17 | sandbox settings keys | | | |
| 0.18 | PAT in `COPILOT_GITHUB_TOKEN`; classic PAT refused | | | |
| 0.19 | no `/advisor`; reviewer subagent fallback works | | | |
| 0.20 | `COPILOT_AUTO_UPDATE=false` honoured | | | |
| 0.21 | hook entry layout (not installed) | | | |
| 0.22 | BASE_SHA fetch by SHA; action SHA pins | | | |
| 0.23 | bring-your-own-key provider variables | | | |
| 0.24 | job token with `copilot-requests: write` | | | |
| 0.25 | bring-your-own-key with `GH_TOKEN` set | | | |
