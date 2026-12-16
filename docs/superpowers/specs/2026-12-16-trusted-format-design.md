# Trusted format step (T14)

Status: draft, waiting for the owner's approval.

## Why

The trial client's CI rejects code that isn't formatted (`pnpm fmt`). The agent may run only the test and build
commands, so it cannot format its own code. Its plan and review say "formatting unchecked", and a person has to fix
any formatting failure by hand. Letting the agent run the format script would let it run anything: it can edit
`package.json`, so it can change what "fmt" does and then run it.

## Approaches

1. Leave it. The client's CI catches formatting and a person fixes it. No risk, avoidable CI failures.
2. Let the agent run the format command. Simplest, but it opens the "edit the script, then run it" hole.
3. **Chosen by the owner:** a trusted factory step formats the code after the agent finishes. The agent gets no
   new permission.

## Design

- New optional config field `stack.formatCommand` (e.g. `pnpm fmt`). It is read from the default branch's config,
  like `testCommand`. Without it, nothing changes.
- When it runs: in the build and verify stages, right after the work tree is brought to the code the agent pushed
  and before the trusted test run. That holds for CI runs and for the CI part of local runs. It does not run in
  the deploy stage, which only deploys the verified tree.
- How it runs: the same way as the trusted test run. A new trusted CLI command, `factory run-format`, runs on the
  default branch's CLI with a minimal environment, no GitHub token, no deploy secrets, the evidence folder hidden,
  and a timeout. Like the tests, the command itself may run the branch's own scripts. That is no worse than
  today's trusted test run, and the step has nothing to steal.
- What gets kept: only changes to files the change already touches (compared with its base). Everything else the
  formatter changed is thrown away, including other files, factory-evidence/, `.github/`, the factory's own
  files and new files. The kept changes go on the branch as one factory-bot commit ("format: <command>"), so the
  tests, the code signature and the reviews all see the formatted code. If nothing changed, there is no commit.
- On failure (non-zero exit, timeout, or a write the factory refuses): a warning, no format commit, and the run
  goes on with the unformatted code. The client's CI still catches it, as today. Formatting is a convenience,
  never a gate.
- The agent's skill text stops saying "formatting unchecked" when `formatCommand` is set. It says the factory
  formats the code after the build.
- Install: `factory install` writes a commented `# formatCommand:` line next to `testCommand`. Docs: onboarding
  and workflow.md.

- Ruling (owner-delegated, 2026-12-16, review F Important 2): a verify run (CI, or the CI part of a local run) that
  made a format commit records no verification (no `Factory-Verified-Code`, no tested-code record); the next run
  verifies the formatted code. The run says so in fixed factory text.
- Timeout: 10 minutes, the implementer's default (the brief gave no value).

## Constraints

- Workflow size is no longer a constraint: OpenCode support was removed (2026-12-16), and the claude-code and copilot
  workflows are at about 376 KB of the 500,000-byte limit. The logic still lives in the trusted CLI (TypeScript), with
  only a few shell lines in the workflow. The new size is reported.
- Fail closed on what gets committed: anything ambiguous (symlinks, mode changes, paths outside the changed set)
  is dropped, never kept.
- Agent text never reaches a comment. The formatter's output goes to the Actions log only, cleaned like the
  test output.

## Left to the builder

The exact place in `src/ci/script.ts` and the shape of the CLI command. Whether the format commit reuses the
existing factory-bot commit helpers.

## Not in scope

Running a linter with `--fix`, or any other client command. Each one would be its own decision.
