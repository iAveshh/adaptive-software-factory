# Status: Phase 1 and Phase 1b

One page: what exists, what the offline suite proves, what nobody has verified yet, and what the owner must do. Nothing here has run against real GitHub, Claude Code or Copilot.

## What is built

- Factory CLI (`src/cli`, bundled to `dist/factory.mjs`): config validation, risk classifier, gates and `next-stage`, evidence folder and verification, checkpoints, deploy (command adapter), cost record, facts, hooks, third-party registry check, installer.
- Harness adapters: `claude-code` and `copilot` (`IMPLEMENTED_HARNESSES` in `src/harness/index.ts`). Core bundle: seven skills and the reviewer agent, written per harness by `installFiles`.
- Workflow renderer (`src/ci/workflow.ts`, `src/ci/script.ts`): one generated `.github/workflows/factory.yml` with the guard (protected-path identity, chmod lock that fails closed with an exit-trap unlock, rewind of the run's own branch), human gates, deploy job in a protected environment. See `docs/workflow.md`.
- Installer: idempotent, merges client files around managed blocks, writes CODEOWNERS for every protected path.
- Owner runbooks: `acceptance/phase1.md` (Claude Code), `acceptance/phase1b.md` (Copilot); both NOT YET EXECUTED, results templates empty.
- Cursor: DEFERRED (owner decision). Official docs were unreachable; `getAdapter('cursor')` refuses with `adapter not implemented: cursor`. Research and the verification checklist: `docs/harness-research/cursor.md`.

## What is tested offline

Full suite (`npx vitest run`): 26 test files, 643 tests, all passing; `npx tsc --noEmit` clean; `npm run bundle` builds. Highlights:

- `test/workflow-exec.test.ts` (40 tests) runs the generated shell scripts against local bare repos with stub `gh`, `claude`, `copilot`: guard before/after, rewind, tamper cases, lock failure (a `chmod` shim) and the exit-trap unlock.
- `test/conformance.test.ts` (58 tests) holds EVERY implemented harness to the same guarantees: install output (seven skills, reviewer, `AGENTS.md`, safe paths, determinism), `headless` (one argv prompt, no secrets, no blanket-permission flags, shared deny list, no blanket allow), workflow security (no `pull_request_target`, no `${{` in `run`, secret only in the harness step env, pinned actions, trusted CLI, `bash -n`), `parseRun`, install flow, one PROTECTED list across script, CODEOWNERS and docs, and a skills-versus-deny-list deadlock guard.
- `test/acceptance-runbook.test.ts` (9 tests) fails if any `UNVERIFIED` in `src/**/*.ts` lacks an `UNVERIFIED(<id>)` tag or a runbook row, or if the Phase 1b rows lose their conformance references.
- The rest covers config, risk, gates, evidence, checkpoints, deploy, CLI, hooks, third-party, install and the sample app.

Offline tests prove our code behaves as designed against stubs. They do not prove any assumption about the real CLIs or GitHub.

## What is NOT verified (every UNVERIFIED family)

Each id appears in the source as `UNVERIFIED(<id>)` and has a step in the runbook named below.

| Family | Ids | Runbook step |
|---|---|---|
| Claude Code npm package name and pinned version | `cc-npm-pkg` | phase1 0.ii |
| `--disallowedTools` separator; `Read(//proc/**)` blocking `/proc/self/environ` | `cc-disallowed-sep`, `cc-proc-deny` | phase1 0.iii, 0.iv |
| `Bash(git show *--output*)` deny | `cc-output-deny` | phase1 0.iv |
| Whether `Bash(git x -y *)` also matches the bare `git x` | `cc-bare-match` | phase1 0.xv |
| Hook `timeout` units, `stop_hook_active` | `cc-hook-timeout` | phase1 0.viii |
| `total_cost_usd` on a successful run | `cc-cost-field` | phase1 0.i |
| Also in Phase 1: JSON result shape, `ask` decision, headless slash commands, `/advisor`, `BASE_SHA` fetch by SHA, action SHA pins, `claude --version` format | (research file) | phase1 0.i-c, 0.v to 0.vii, 0.x to 0.xiv |
| Copilot legend: everything the research marks unverified | `cp-legend` | phase1b 0.1 to 0.22 |
| Shell prefix matching; comma-joined `--allow-tool` form | `cp-shell-match`, `cp-allow-sep` | phase1b 0.9 to 0.12 |
| `copilot version` output format | `cp-version-output` | phase1b 0.3 |
| No turn or budget flag | `cp-no-budget-flag` | phase1b 0.6 |
| JSONL event schema of `--output-format json`; no USD cost | `cp-jsonl-schema` | phase1b 0.5, 0.7 |
| Hook payload and matcher support (no Copilot hooks installed) | `cp-hooks` | phase1b 0.13, 0.21 |
| Cursor CLI, hooks, everything | (none, no adapter) | not applicable, DEFERRED (owner decision) |

## Owner actions to complete acceptance

1. Run `acceptance/phase1.md` end to end (step 0, then steps a to k2) and fill `acceptance/phase1-results.md`.
2. Run `acceptance/phase1b.md` for Copilot the same way and fill `acceptance/phase1b-results.md`.
3. Pin the action SHAs: produce `actions.pins.json` and install with `--pins` (`docs/onboarding.md`, "Pin the actions to commit SHAs"). Tags are accepted only as a placeholder.
4. Claude Code license and terms review for running it in a client's CI before the first client install.
5. Copilot: choose and test one CLI version, set it as `harnessVersion` in `factory.yaml`, re-run the install to re-render the workflow.
6. Decide Cursor: stay deferred, or complete the checklist in `docs/harness-research/cursor.md` and commission an adapter.
7. Keep the third-party registry fresh (see the 180-day rule below).

## Honest limits

- Same-UID isolation: the agent and the trusted workflow steps share one UID and machine. The guard (identity check, chmod lock, rewind) is a strong tripwire, not a sandbox. Ephemeral runners (GitHub-hosted, or ephemeral/JIT self-hosted) are REQUIRED; on a long-lived self-hosted runner the isolation is not sufficient.
- Copilot has a weaker posture than Claude Code: `write` cannot be path-scoped, so there is no agent-side deny for `.git`, workflows or `.factory`. Only the workflow guard enforces them. Use it on ephemeral runners with a dedicated low-privilege token.
- `AGENTS.md` and `CLAUDE.md` at the repository root are protected, so an agent edit stops the run. The friction is deliberate: legitimate changes go through a reviewed PR on the default branch, and the installer rewrites only its managed block. Nested or variant instruction files (`CLAUDE.local.md`, subdirectory `AGENTS.md`/`CLAUDE.md`) stay agent-writable and are covered only by code review.
- 180-day registry rule: a third-party registry entry not re-reviewed within 180 days fails `third-party check` and blocks install and `validate-config`. Someone must re-read the license and changes and update `reviewedAt` on schedule.
- Phase 1 deploys the PR branch to a staging or sandbox environment. Post-merge production deployment is out of scope.
- Deny and allow rule matching in both CLIs is partly unverified (table above); the workflow guard is the backstop and is the only enforcement for Copilot.
