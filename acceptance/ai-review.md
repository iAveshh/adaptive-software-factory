# AI reviewer acceptance runbook (owner action)

**NOT EXECUTED.** Built offline on branch ai-review-design. Nothing here has been seen on a real repository. Spec: `docs/superpowers/specs/2026-12-16-ai-reviewer-design.md`. Setup: `docs/onboarding.md`, "AI review".

How to record: write only what you observed, with the date, the repository, the change and the pull request. If a row was not run, leave it empty. If it failed, write what happened. Do not write what you expect.

Prerequisites: a trial repository with `aiReview.enabled: true` and `e2e` set (see the onboarding examples), the factory installed again after that change, one ticket labelled `factory`, and for browser checks a Playwright outside the repository (`FACTORY_PLAYWRIGHT_DIR`).

## One ticket through at least two rounds

| Check | Result |
|---|---|
| Two review rounds ran on the trial repository | |
| The review was posted as one `COMMENT` review per round (not approve or request changes) | |
| Line comments appeared on the changed lines | |
| Findings off the diff appeared in the review body | |
| Threads of fixed findings were resolved | |
| A reopened finding got a fresh comment | |
| A decision was posted, and an answer in its thread was recorded | |
| `/decide <id> <answer>` answered a decision about the description | |
| The approved comment "AI review: approved after <n> rounds" appeared only when green for the current code | |
| The status cards showed the review stage, the decisions, the counts and the comments panel | |
| The human gate (deploy approval, or the reviewer's approval at the high tier) came only after green | |
| An approval given before the green record did not count | |

## The app and the browser

| Check | Result |
|---|---|
| The app started and `ready` answered | |
| `factory review http` reached the app and was refused for another origin | |
| A screenshot was saved (Playwright outside the repository) | |
| Without `FACTORY_PLAYWRIGHT_DIR`, browser checks were skipped with a note | |
| An app that does not start became one high finding | |
| A change outside `factory-work/` by the reviewer was discarded and recorded as a high finding | |

## Pause, override and restart

| Check | Result |
|---|---|
| The same open findings on unchanged code paused at `await-ai-review-help`, with one comment | |
| `/factory` ran the reviewer again | |
| The label `factory:ai-review-override` counted as green for that code only | |
| A job that ran out of iterations or time restarted itself with `workflow_dispatch` | |
| No restart happened at a human wait or after a failure | |

## Unverified assumptions to settle

| Assumption | Result |
|---|---|
| Playwright 1.57.0 installs and runs on the runner | |
| Claude Code's matcher honours the reviewer's deny rules for shell operators | |
| A local run: the reviewer ran on the member's machine, CI posted, and replies reached CI as `review-replies-input.json` | |
