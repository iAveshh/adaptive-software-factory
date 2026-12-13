# Status: Phase 1, Phase 1b, sign-in options and deploy approval

One page: what exists, what the offline suite proves, what nobody has verified yet, and what the owner must do. Two real runs on a private repository each took one ticket from spec to a sandbox deploy with Claude Code and the `label` deploy approval (`anthropic-key`; `openrouter-key` for the early stages of the first run); the first needed fixes, the second, after them, went through in one pass; see `acceptance/phase1-results.md`. No other sign-in, and nothing on Copilot or OpenCode, has run against a real provider.

## What is built

- Factory CLI (`src/cli`, bundled to `dist/factory.mjs`): config validation, risk classifier, gates and `next-stage`, evidence folder and verification, `evidence raise-tier`, trusted `run-tests`, checkpoints, deploy (command adapter, trusted step only), cost record, facts, hooks, third-party registry check, installer.
- Harness adapters: `claude-code`, `copilot` and `opencode` (`IMPLEMENTED_HARNESSES` in `src/harness/index.ts`); the `opencode` adapter has never run against a real OpenCode. Core bundle: six skills (`factory-ship` was deleted; its reviewer request and human-steps comment are trusted workflow code) and the reviewer agent, written per harness by `installFiles`. The agent may call only `evidence write/verify` and `checkpoint record/check`.
- Workflow renderer (`src/ci/workflow.ts`, `src/ci/script.ts`): one generated `.github/workflows/factory.yml` with the guard (protected-path identity, chmod lock that fails closed with an exit-trap unlock, rewind of the run's own branch), the effective risk tier re-derived every iteration, trusted evidence persistence across jobs (plus an evidence artifact), the trusted test run, human gates incl. the high-tier reviewer, and a deploy job whose deploy runs in a trusted step in the protected environment. See `docs/workflow.md`.
- Installer: idempotent, merges client files around managed blocks, writes CODEOWNERS for every protected path.
- Sign-in options (`agents[0].auth`, `install --auth/--model`): `anthropic-key`, `claude-licence`, `openrouter-key` (Claude Code); `copilot-licence`, `copilot-org`, `openrouter-key`, `openai-compatible` (Copilot); `anthropic-key`, `openrouter-key`, `openai-compatible` (OpenCode). Table: `docs/onboarding.md`, "Sign-in options".
- Sign-in drift check: both jobs that run an agent stop before it when `agents` / `harness` changed since the install (`sign-in-check`).
- Deploy approval: `deploy.approval: environment` (default; `deploy-gate` refuses an environment without required reviewers) or `label` (`factory:deploy-approved`, stage `await-deploy-approval`; weaker).
- NOT built from the 2026-12-10 design: local runs, fallback between `agents` entries, `approvals.secondPerson`.
- Owner runbooks: `acceptance/phase1.md` (Claude Code), `acceptance/phase1b.md` (Copilot), `acceptance/phase1c.md` (OpenCode); none executed to completion (`phase1-results.md` is partly filled, the Copilot and OpenCode ones are empty). OpenCode: V2 only, no advisor, no hooks, no cost figure; the `opencode-key` and `copilot-licence` sign-ins are not supported yet.
- Cursor: DEFERRED (owner decision). Official docs were unreachable; `getAdapter('cursor')` refuses with `adapter not implemented: cursor`. Research and the verification checklist: `docs/harness-research/cursor.md`.

## What is tested offline

How to run: `npm test` (or `npx vitest run`), `npx tsc --noEmit` (or `npm run typecheck`), `npm run bundle`. Run `npm test` for the current file and test counts; this page deliberately records none. Highlights:

- `test/workflow-exec-pipeline.test.ts` runs the WHOLE pipeline as separate jobs, each from a fresh clone of a local bare origin, with the real bundled CLI, a stateful stub `gh` and a stub `claude` that follows the skills literally with the allowed commands only: intake, spec approval, plan, plan approval, build, trusted tests, verify, deploy job (trusted checks, pre-deploy checkpoint, trusted deploy with an environment secret), then the acceptance check passes on a fresh clone. Variants: a high-tier path rule stops at `await-review` until a configured reviewer approves; an issue label raises the tier; an agent lowering `meta.json` has no effect; a forged `test-result.json` is overwritten; bot and triage-role approvals are ignored; a plan edited after approval makes the approval stale; the deploy CLI refuses outside the trusted step.
- `test/workflow-exec.test.ts` runs the generated shell scripts against local bare repos with stub `gh`, `claude`, `copilot`: guard before/after, rewind, tamper cases, lock failure (a `chmod` shim) and the exit-trap unlock.
- `test/conformance.test.ts` holds EVERY implemented harness to the same guarantees: install output (six skills, reviewer, `AGENTS.md`, safe paths, determinism), `headless` (one argv prompt, no secrets, no blanket-permission flags, shared deny list, no blanket allow), workflow security (no `pull_request_target`, no `${{` in `run`, secret only in the harness step env, pinned actions, trusted CLI, `bash -n`), `parseRun`, install flow, one PROTECTED list across script, CODEOWNERS and docs, and a skills-versus-deny-list deadlock guard.
- `test/acceptance-runbook.test.ts` fails if any `UNVERIFIED` in `src/**/*.ts` lacks an `UNVERIFIED(<id>)` tag or a runbook row, or if the Phase 1b rows lose their conformance references.
- `test/final-fixes.test.ts` covers the final-review fixes at CLI level (raise-tier, trusted classify, run-tests env, render-time command validation, reviewers, deploy refusal, approver authority).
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
| Claude Code on an OpenRouter key | `cc-openrouter` | phase1 0.xvii |
| v7 of `actions/checkout`, `actions/setup-node` and `actions/upload-artifact` on GitHub | `cc-actions-v7` | phase1 0.xxii (seen working on the second real run, GitHub-hosted only; the tag stays until the owner agrees) |
| Claude licence token (`claude setup-token`) in CI | `cc-oauth-ci` | phase1 0.xviii |
| Environment protection rules: response shape, readable with the job token (`deploy-gate`) | `cc-env-rules` | phase1 0.xix |
| Also in Phase 1: JSON result shape, `ask` decision, headless slash commands, `/advisor`, `BASE_SHA` fetch by SHA, action SHA pins, `claude --version` format | (research file) | phase1 0.i-c, 0.v to 0.vii, 0.x to 0.xiv |
| REST review `commit_id` and fetching a review commit by SHA (high-tier approval binding) | (`docs/workflow.md`, "Verified code") | phase1 0.xvi |
| Which plans offer required reviewers on a private repository (observed once: HTTP 422 on a non-Enterprise account). UNVERIFIED(cc-env-plans): none on GitHub Free, Pro or Team | `cc-env-plans` | phase1 0.xx |
| Copilot legend: everything the research marks unverified | `cp-legend` | phase1b 0.1 to 0.24 |
| Shell prefix matching; comma-joined `--allow-tool` form | `cp-shell-match`, `cp-allow-sep` | phase1b 0.9 to 0.12 |
| `copilot version` output format | `cp-version-output` | phase1b 0.3 |
| No turn or budget flag | `cp-no-budget-flag` | phase1b 0.6 |
| JSONL event schema of `--output-format json`; no USD cost | `cp-jsonl-schema` | phase1b 0.5, 0.7 |
| Hook payload and matcher support (no Copilot hooks installed) | `cp-hooks` | phase1b 0.13, 0.21 |
| Copilot on another provider's key (bring your own key) | `cp-byok` | phase1b 0.23 |
| Copilot billed to the organisation through the job token | `cp-org-token` | phase1b 0.24 |
| OpenCode V2 rule and key names | `oc-v2-schema` | phase1c 0.1 |
| Built-in allow base against last-match-wins and `ask` | `oc-base-rule` | phase1c 0.2 |
| `edit` resource path form (relative or absolute) | `oc-edit-path-form` | phase1c 0.3 |
| `tool.use` policy syntax | `oc-policy-syntax` | phase1c 0.4 |
| `permissions` arrays merged or replaced across config files | `oc-merge` | phase1c 0.5 |
| `/etc/opencode` documented as the highest-precedence config (the protected-path guard stays the enforcement) | `oc-managed-dir` | phase1c 0.6 |
| `update: "disable"` read from the global config only; may be ignored in `/etc/opencode` | `oc-update-scope` | phase1c 0.7 |
| npm package `@opencode/cli` and the `@<version>` pin | `oc-npm-pkg` | phase1c 0.8 |
| `opencode service set disabled true` and private servers | `oc-service` | phase1c 0.9 |
| `opencode run --format json`; model chosen by the config | `oc-run-flags` | phase1c 0.10 |
| JSON output schema, errors, exit codes of `opencode run` | `oc-output-schema` | phase1c 0.11 |
| `ANTHROPIC_API_KEY` and `OPENROUTER_API_KEY` read without a `providers` block | `oc-provider-env` | phase1c 0.12 |
| Custom OpenAI-compatible provider shape | `oc-compat-provider` | phase1c 0.13 |
| Credential variables for `opencode-key` and `copilot-licence` (both refused until known) | `oc-credential-vars` | phase1c 0.14 |
| `gh pr edit --remove-label` errors on an unknown label | `cc-unknown-label` | phase1 0.xxi |
| Cursor CLI, hooks, everything | (none, no adapter) | not applicable, DEFERRED (owner decision) |

## Owner actions to complete acceptance

0. Repository setting "Allow GitHub Actions to create and approve pull requests", `reviewers` in `factory.yaml` when a high tier is configured, and `deploy.secrets` for the deploy command's credentials (`docs/onboarding.md`).
0b. Update an existing install: re-run the install; where GitHub refuses required reviewers (observed on one private repository; which plans is `cc-env-plans`, below) set `deploy.approval: label` and create `factory:deploy-approved`; remove the agent secret from `deploy.secrets` if listed (`docs/onboarding.md`, "Updating").
1. Run `acceptance/phase1.md` end to end (step 0, then steps a to k2) and fill `acceptance/phase1-results.md`.
2. Run `acceptance/phase1b.md` for Copilot the same way and fill `acceptance/phase1b-results.md`.
2b. Run `acceptance/phase1c.md` for OpenCode the same way and fill `acceptance/phase1c-results.md`.
3. Pin the action SHAs: produce `actions.pins.json` and install with `--pins` (`docs/onboarding.md`, "Pin the actions to commit SHAs"). Tags are accepted only as a placeholder.
4. Claude Code license and terms review for running it in a client's CI before the first client install.
5. Copilot: choose and test one CLI version, set it as `agents[0].version` (or the older `harnessVersion`) in `factory.yaml`, re-run the install to re-render the workflow.
5b. OpenCode: choose and test one OpenCode CLI version (V2), set it as `agents[0].version` in `factory.yaml`, re-run the install to re-render the workflow. Until `acceptance/phase1c.md` step 0 is recorded, OpenCode is not fit for a real client.
6. Decide Cursor: stay deferred, or complete the checklist in `docs/harness-research/cursor.md` and commission an adapter.
7. Keep the third-party registry fresh (see the 180-day rule below).

## Deviations from the spec

Against the 2026-12-10 design only steps 1 and 2 are built (list above); `meta.json` records harness, sign-in kind and model, not the CLI version.

The design spec (`docs/superpowers/specs/2026-12-09-adaptive-software-factory-design.md`) was implemented with these deliberate deviations (reasons in `docs/decisions.md`):

- OpenCode: `opencode-key` and `copilot-licence` are refused on OpenCode until the credential variables are documented (`oc-credential-vars`); only one `agents` entry is used.
- Distribution: project files written by `factory install`, not a Claude Code plugin.
- Claude Code minimum version 2.1.300 (`MIN_VERSION`), not the spec's 2.1.260.
- Evidence folder `factory-evidence/<id>/`, not `evidence/<id>/`.
- Evidence artifact: now implemented (A3): the persisted evidence files are uploaded with `actions/upload-artifact` in both jobs, in addition to the trusted persist commits on the PR branch.
- superpowers is REFERENCED, not installed: skills name superpowers skills "where available" and fall back to their inline steps; superpowers is not shipped by the installer (kept in `third-party.json` as a reviewed reference).
- No `--bare` flag for headless runs (it would skip hooks and settings; forbidden by the conformance suite).
- Cursor adapter deferred (owner decision).
- Copilot has a weaker posture than Claude Code (no path-scoped write deny); the workflow guard is its enforcement.
- Phase 1 deploys staging from the PR branch BEFORE merge; a post-merge production flow is out of scope.
- The low tier has no deploy gate by default (`gates.low: [spec]`), so a low-tier change never deploys.

## Honest limits

- Evidence files are RECORDS, not security gates: `meta.json`, `checkpoints.json`, `deploy.json`, `cost.json`, `test-output.txt` and `test-result.json` have reserved names for `evidence write`, but the agent can write any of them with its file tools. The security gates are the human approval labels (non-bot approver with write permission), the deploy approval (protected environment, or the weaker `factory:deploy-approved` label), the trusted tier re-derivation every iteration, the deploy-time verified-code check (CODE SIG output by the run job; protected paths equal to the default branch) and the high-tier human review of that same code (review `commit_id`). The trusted test run is a QUALITY CONTROL, not a security gate (it runs agent-written code). Checkpoints are quality controls. See `docs/workflow.md`, "Evidence records versus security gates".
- The trusted test run uses a minimal environment so credentials are not passed to the tests; it is not a sandbox for the agent-written code under test, which can read tokens of its parent processes through `/proc/<pid>/environ` and can leave a daemon running; `deploy.secrets` reach agent-authored code in the deploy step.
- Pushes made with `GITHUB_TOKEN` (agent, evidence persistence, the PR the workflow opens) do not trigger the client's own CI; see `docs/onboarding.md`, prerequisite 5.

- Same-UID isolation: the agent and the trusted workflow steps share one UID and machine. The guard (identity check, chmod lock, rewind) is a strong tripwire, not a sandbox. Ephemeral runners (GitHub-hosted, or ephemeral/JIT self-hosted) are REQUIRED; on a long-lived self-hosted runner the isolation is not sufficient.
- Copilot has a weaker posture than Claude Code: `write` cannot be path-scoped, so there is no agent-side deny for `.git`, workflows or `.factory`. Only the workflow guard enforces them. Use it on ephemeral runners with a dedicated low-privilege token.
- `AGENTS.md` and `CLAUDE.md` at the repository root are protected, so an agent edit stops the run. The friction is deliberate: legitimate changes go through a reviewed PR on the default branch, and the installer rewrites only its managed block. Nested or variant instruction files (`CLAUDE.local.md`, subdirectory `AGENTS.md`/`CLAUDE.md`) stay agent-writable and are covered only by code review.
- `deploy.approval: label` is weaker than a protected environment: it is only as safe as the default branch holding the workflow, and a forged, backdated verification record on `factory/<id>` can make an earlier label count for new code.
- `deploy-gate` only confirms that a required-reviewers rule exists, not self-review prevention or admin bypass.
- An agent (or agent-written code) in another change's job may be able to push to `factory/<id>` between runs; same class as the push-access limit.
- With bring-your-own-key sign-ins (`openrouter-key` on either harness, `openai-compatible`) `GH_TOKEN` can reach the third-party model provider: the Copilot CLI does not redact it, and for `claude-code` the factory sets up no redaction.
- `claude-licence` and `copilot-licence` make one person's licence pay for every run on the repository.
- 180-day registry rule: a third-party registry entry not re-reviewed within 180 days fails `third-party check` and blocks install and `validate-config`. Someone must re-read the license and changes and update `reviewedAt` on schedule.
- Phase 1 deploys the PR branch to a staging or sandbox environment. Post-merge production deployment is out of scope.
- OpenCode has not run at all: its rule syntax, merge behaviour and output format are read from documentation only (table above). It has no hooks, no advisor and no cost figure; the deny rules, the policies and the workflow guard are its enforcement.
- Deny and allow rule matching in both CLIs is partly unverified (table above); the workflow guard is the backstop and is the only enforcement for Copilot.
- superpowers is referenced, not installed: skills say "where available" and fall back to inline steps; `third-party.json` keeps the reviewed entry, but it is not in the shipped bill of materials (`SHIPPED_ENTRIES`, the scaffold, `MANIFEST.json`).
