# Usage limit stops: plan

Design: `docs/superpowers/specs/2026-12-24-usage-limit-stops-design.md`. Tests first in every task; run only the affected test files while working.

## Task 1: recognise the limit

- `src/harness/types.ts`: `export interface UsageLimit { name: string | null; resets: string | null }` and `usageLimit?(stdout: string): UsageLimit | null` on `HarnessAdapter`.
- `src/harness/claude-code.ts`: the method. One JSON object or the last `result` line of a stream (as `runFailure`). Null unless `is_error === true` and (`api_error === 'usage_limit_reached'` or the text starts with `You've hit your … limit`; both apostrophes).
- `name`: `/^You['’]ve hit your ([A-Za-z0-9][A-Za-z0-9 -]{0,30}) limit\b/`; `usage` counts as null (it says nothing). `resets`: after `· resets `, an optional `Mon D, ` (optional year) and a time `h[:mm]am|pm (Zone)`; anything else is null.
- Fixtures: `test/fixtures/claude-run-usage-limit.json` (the real shape). Tests in `test/harness-stream.test.ts`: 5-hour, weekly with a date, Opus, usage, no reset, hostile text (newline, markup, `@name`, a very long name), `is_error: false`, ordinary 429, low credit, a stream, not JSON.

## Task 2: the comment

- `src/harness/usage-limit.ts`: `limitComment({ limit, licence, stage, pr, runId, runUrl })` and `limitLine(...)` for the log and the terminal. Texts as in the design. "at" before a time, "on" before a date.
- `src/cli/usage-limit.ts`: `zforge usage-limit --from <file> --stage <stage> [--pr <n>] --run-id <n> --run-url <url> --config <path>`. Reads the file as `cost record` does. Prints the comment, or nothing with exit 0. Register it in `src/cli/main.ts` and `src/cli/subcommands.ts`; follow the tests that list the subcommands. Tests in a new `test/usage-limit.test.ts`.

## Task 3: the workflow (`src/ci/script.ts`)

- `run_harness`: `LIMIT_TEXT=""`, `LIMIT_FREED=""` at the start. When `bad` is 1, `viol` is 0 and the trusted copy is there: `LIMIT_TEXT="$(tcli usage-limit …)" || LIMIT_TEXT=""`; when it is set, an `::error::` line that names the limit.
- `TESTED_SIG=""` for a verify run with `bad` 1 (any failure), and its reason in "was not recorded" is that the verify agent run did not finish. The reasons that exist (tests failed, …) keep their place.
- With `LIMIT_TEXT`: the "discarded" and "not recorded" texts go to the log, not to a comment; the last block calls `limit_free` and then comments `LIMIT_TEXT` in place of "Zforge run failed at stage".
- `limit_free`: for `CI_FIX_RUN` (claim commit kept by `ci_claim` in `CI_CLAIM`) or `CMD` (`revise-*` or `fix`), a commit made as `cmd_claim` does on the present remote tip, subject `zforge: usage limit for <id>`, one line `Zforge-Usage-Limit: ci-fix <40 hex>` or `Zforge-Usage-Limit: command <id>`, pushed with a lease. Success sets `LIMIT_FREED=1`. A failure is a warning.
- The loop: `cmd_failed` only without `LIMIT_FREED`.
- `ci_rounds`: claims named by a `Zforge-Usage-Limit: ci-fix` line do not count, in the number and in the "left it unchanged" rule.
- `persist_evidence`'s refused lines, `rewind_unpersisted`'s text and `src/local/run-steps.ts`: add `Usage-Limit`.
- `src/github/command.ts` `handledFromLog`: a command is open again when the number of `Zforge-Usage-Limit: command <id>` lines is at least the number of its `Command-Handled` lines (it can stop at the limit more than once). `ci_rounds` names each claim by its commit, so it needs no such count.
- Check that the rendered workflow stays under the size limit of `test/workflow.test.ts`. The deploy job's `run_harness` has no `CMD`: use `${CMD:-}` forms (`set -u`).

Pipeline tests (`test/workflow-exec-pipeline-limit.test.ts`; the stub agent gets `AGENT_LIMIT_AT` with the new fixture, printed after the stage's work when `AGENT_LIMIT_LATE` is set):

1. build stops: one comment with the marker, the reset time and `/zforge`; no "run failed"; the run is red; the next run builds and goes on.
2. draft-spec stops before the pull request: the comment is on the ticket and names the label.
3. verify stops after its evidence is written and the tests pass: no `Zforge-Verified-Code` signature, one comment; the next run is at `verify` again. The same with `AGENT_EXIT_FAIL_AT: 'verify'` (no limit).
4. ci-fix stops, no code changed: the round is not counted; the next run claims and fixes; two real rounds are still possible.
5. `/zforge revise` stops twice, then a plain `/zforge` redrafts with the first text; one "started" comment; the cap of three is not touched.
6. An agent commit with a `Zforge-Usage-Limit` line is refused.

## Task 4: Jira and local runs

- `src/jira/report.ts`: with a marker `usage-limit <this run id>` by the workflow bot, the run notice says that the usage limit was reached and that a person comments `/zforge` after the reset. No marker: as today. Deploy job too. Tests beside the existing ones.
- `src/local/run.ts`: at the failed agent run, `adapter.usageLimit` gives the message (limit, reset, nothing wrong with the change, nothing pushed, run the same command again after the reset). A claimed command is taken back by a commit on the claimed tip pushed as a fast-forward (`commit-tree`, never the agent's commits); then no "failed" comment. Tests in `test/local-run.test.ts`.

## Task 5: docs

- `docs/troubleshooting.md` (a row), `docs/workflow.md` (the rules above, in the numbered run steps, the command part and the CI fix round), `docs/cli.md`, `docs/guides/local-runs.md` if it speaks of failed runs, `docs/guides/jira.md` if it lists the notices, `CHANGELOG.md` under Unreleased (with "Run `zforge update`").

## Then

Independent review by another agent, the whole main suite, type check, all pipeline tests, one check with the real Claude Code against the stand-in API, pull request. Merging needs the owner's yes.
