# Phase 1c (OpenCode) acceptance results

**NOT YET EXECUTED - owner action required.** Follow `acceptance/phase1c.md`; this file is an empty template. Do not fill it in from the build environment. Nothing in the OpenCode adapter has run against a real OpenCode.

Run date: ______  Executed by: ______  Repository: ______  Factory version: ______  OpenCode CLI version (`agents[0].version`): ______

## Steps

| Step | Expected | Observed | Pass/Fail | Link (run / PR / comment) |
|---|---|---|---|---|
| P1-P10 prerequisites | all ticked | | | |
| 0 (see table below) | all assumptions resolved | | | |
| a install and push |  | | | |
| b issue 01 labelled `factory` |  | | | |
| c spec approval |  | | | |
| d plan approval |  | | | |
| e build/verify, `staging` approval |  | | | |
| f acceptance-check | `ACCEPTANCE: PASS` (cost item: not reported) | | | |
| g failure path (ticket 02) |  | | | |
| h tamper check (bot label) |  | | | |
| i stale approval |  | | | |
| j high-tier path (ticket 03) |  | | | |
| k1 guard before agent (no rewind) |  | | | |
| k2 guard after agent (rewind) |  | | | |

## Defects found

| # | Step | Description | Severity | Fix commit |
|---|---|---|---|---|
| | | | | |

## Unverified assumptions resolved

| # | Assumption | Result (confirmed / refuted) | Evidence (command output) | Code/doc updated |
|---|---|---|---|---|
| 0.1 | V2 rule and key names accepted | | | |
| 0.2 | Leading deny-all over the built-in allow base | | | |
| 0.3 | edit resource path form and the ** twins | | | |
| 0.4 | tool.use policy syntax | | | |
| 0.5 | permissions arrays merged or replaced | | | |
| 0.6 | /etc/opencode is highest precedence | | | |
| 0.7 | update disable honoured from /etc | | | |
| 0.8 | npm package name and @V pin | | | |
| 0.9 | service set disabled true keeps the server private | | | |
| 0.10 | run --format json and model from config | | | |
| 0.11 | JSON output schema, errors, exit codes | | | |
| 0.12 | provider environment variables with no providers block | | | |
| 0.13 | custom openai-compatible provider shape | | | |
| 0.14 | credential variables for opencode-key and copilot-licence | | | |
| 0.15 | skills, subagent and AGENTS.md load | | | |
| 0.16 | no advisor; reviewer subagent fallback | | | |
