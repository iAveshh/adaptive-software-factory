# Client CI in the loop: trial rows

Design: `docs/superpowers/specs/2026-12-20-client-ci-in-the-loop-design.md`. Every approval of a waiting run is the owner's click.


A cell is filled only with what was seen. An empty "seen" cell stays empty and says why in the cell or below the table.

## Rows

| Row | What was done | Expected | Seen | Run link | Date |
|---|---|---|---|---|---|
| C1 | `bot-push.yml` opens a pull request; read runs on its branch; the owner presses the button; the REST approve call is NOT tried (O2) | run `action_required`; button shown; expiry time written down | | | |
| C2 | After the owner's approval: check-runs of the head commit; merge box | `test` on the head commit and turns the required check green | | | |
| C3 | Session's pull request, bot adds a commit with the job token; owner approves; read checks | as C2 | | | |
| C4 | Session pushes to a pull-request branch; read check-runs of that commit | CI starts by itself; results readable | | | |
| C5 | `reader.yml` with `checks: read`: check-runs and annotations, public trial repo and private `factory-acceptance` if reachable | both answer | | | |
| C6 | `reader.yml`: `rules/branches/goshujin` and `branches/goshujin/protection` | written down; the second is refused | | | |
| C7 | Not run (route A cut from version 1) | cell stays empty | | | |
| C8 | `wfrun.yml` merged into `goshujin`: `workflow_run` on `PR Tests`, branches `factory/**`; approved run on `factory/scratch-c8`, one on `scratch/ci-8`, later the expired run of C1 | fires for the first, not for the second; fields written down | | | |
| C9 | Two bot pull requests (eslint error, failing test); approve; read `output.title`, `summary`, annotations | annotations name file and line | | | |
| C10 | Pull request adding a `pull_request` workflow with a job `if: false`; read job and check-run | conclusion `skipped` | | | |
| C11 | While a run waits, bot pushes again; list runs; approve | written down: withdrawn, replaced or both; which commit is tested | | | |
| C12 | Approved run calls `POST check-runs` name `test`, with default rights and with `checks: write`; then read the jobs | refused with default rights; with `checks: write` a check appears but is no job of any run | | | |
| C13 | In an approved run: `GITHUB_SHA`, `git log -1 --format=%P` against the check run's `head_sha` | check on the head commit; tree is the merge of head and base | | | |
| C14 | `reader.yml` with only `contents`, `checks`, `actions` read: runs, jobs, annotations; 40 KB and 900 KB outputs read by a second job | all answer; both outputs arrive whole | | | |

## Phase acceptance

| Row | What was done | Expected | Seen | Run link | Date |
|---|---|---|---|---|---|
| AC1 | Phase 4, paid (at most 1 USD): one small ticket; waiting comment; owner clicks; `clientCi: passed` in the facts; deploy approval asked only then | as written | | | |
| AC2 | Same change: push a commit with an eslint error | verify passes, client CI red, one `ai-fix` run with the findings, green again | | | |
| AC3 | Override label on a check that never reports (misspelled job name, closed change) | as written | | | |

## Merged into the trial's default branch

| What | Pull request | Removed by |
|---|---|---|
