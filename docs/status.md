# Status: Phase 1, Phase 1b, sign-in options and deploy approval

**2026-12-19:** the CI agent trial is finished; what it found and fixed, and what waits for the owner, is at the top of `docs/superpowers/plans/2026-12-13-close-decisions-and-real-system-checks.md`. That work is merged into `main`.

**2026-12-19, later:** three more pull requests merged into `main`: factory PR 3 (client-install prep: the Claude Code terms in `docs/onboarding.md`, faster split tests, factory CI in `.github/workflows/ci.yml`), factory PR 4 (Jira tickets batches 1 and 2: start a change from a Jira key by dispatch and report back on the ticket; tested offline only, never on a real Jira site) and factory PR 5 (proposed quality items Q1 to Q5 in the master plan, not approved). Main suite 2081 passed and 1 skipped; CI green, pipeline shards included.

**2026-12-20, AI reviewer hardening (built on branch `claude/project-thread-hadtn7`, pull request open, not merged):** after a Fable 5.2 audit and an industry study of AI pull-request review (`docs/superpowers/specs/2026-12-20-ai-reviewer-audit.md`, `docs/superpowers/specs/2026-12-20-ai-reviewer-industry-research.md`), the trusted code around the reviewer believes it less: findings the factory cannot read fail closed (`findings-dropped`); a carried finding keeps its file, title and severity, and `fixed` on a high or medium needs changed code; the reviewer gives a verdict with evidence for each numbered acceptance criterion and trusted code checks it (`criteria-unverified`, `criteria-unmet`); findings carry evidence and outcome fields (`raisedRound`, `closedRound`, `closedBy`); the skill has precision rules; a round that only the reviewer's own output holds back waits for a person, whose `/factory` runs the reviewer again. Design `docs/superpowers/specs/2026-12-20-ai-reviewer-hardening-design.md`, plan `docs/superpowers/plans/2026-12-20-ai-reviewer-hardening.md`. Reviewed by Fable 5.2; tested offline only; never run with a real reviewer, so what the new skill text does to a real reviewer's output is not seen. Test results: main suite 2233 passed and 1 skipped, types clean, run as a non-root user on commit a3069c4 (this branch with PR 8 merged in up to 238596a); factory CI green on that commit, main suite and all four pipeline shards (2026-12-20). No real reviewer run. After the second audit and its fixes (2026-12-20, commit 7bbcb17): main suite 2268 passed and 1 skipped, types clean, as a non-root user; the pipeline shards for that commit run in factory CI on pull request 9. Open proposals for the owner are in the master plan, "AI reviewer hardening (2026-12-20)".

**New to this project?** Start with `docs/handoff.md`: what we are building, what is done and what is pending.

One page: what exists, what the offline suite proves, what nobody has verified yet, and what the owner must do.

**OpenCode support was removed on 2026-12-16** (owner decision, `docs/decisions.md`). The harnesses are Claude Code and Copilot; Cursor stays deferred. A `factory.yaml` that names OpenCode fails with "OpenCode support was removed (2026-12-16); use claude-code or copilot". `.opencode/`, `opencode.json` and `opencode.jsonc` stay protected. The OpenCode runbook (`acceptance/phase1c.md`) and its results are kept as history; its rows are marked "removed with OpenCode support".

Seen on real GitHub (private test repositories unless said otherwise):

- Claude Code with `anthropic-key`: tickets from spec to sandbox deploy with the `label` deploy approval, including a high-tier change, a stale approval, the guard that stops before the agent and the rewind of a protected-file change pushed during a run (2026-12-14) (`acceptance/phase1-results.md`).
- Claude Code with `claude-licence`: the spec stage. With `openrouter-key`: the early stages of the first run.
- `deploy.approval: environment` with a required reviewer, once, on a public repository.
- A trial install on a public copy of a real app, with branch protection and its own CI: two tickets from issue to merge (`acceptance/trial-install-results.md`, T11 won't fix, T13 fixed, T16 docs corrected, T14 fixed and seen on GitHub).
- OpenCode 2.5.1 with `anthropic-key` (before its removal): one ticket from issue to sandbox deploy (`acceptance/phase1c-results.md`), after fixing four defects the offline suite had not found.
- Local runs (2026-12-15): issue 19 on the trial repository from ticket to merge with every agent stage on the owner's Claude login and no AI secret referenced by the workflow (correction 2026-12-15: an `ANTHROPIC_API_KEY` secret from the first install, set 2026-12-14, was still stored in the repository; the workflow has had no `secrets.` reference since c1c1d76); CI ran the trusted tests, recorded verified code and deployed with no agent (rows L1 to L3 in `acceptance/phase1-results.md`).
- Status app: in the Claude Code tab of the desktop app, the health card and a change card render and Open PR opens GitHub (`acceptance/status-app.md`).
- Documentation standard and live board (2026-12-15, trial repository, factory from branch live-board): two tickets at the same time (issues 23 and 24) from ticket to merge with every agent stage run locally on Sonnet 5.5; checked specs, generated pull-request titles and descriptions with the measured facts block; the status server (driven by a script like a host, not looked at in a card) showed both changes live with their agent lines, never in model-visible output (`acceptance/trial-install-results.md`, `acceptance/status-app.md`). Jira was not configured, so the Jira path is still untested.

## Still untested, and why

| What | Why |
|---|---|
| Copilot, every sign-in (`copilot-licence`, `copilot-org`, its `openrouter-key` and `openai-compatible`) | no Copilot licence |
| Claude Code: the human re-add in step h | not run |
| AI reviewer on GitHub: a decision answered in a thread, a reopened finding, a self-restart, an approval before green, the status cards | seen 2026-12-17 on the trial repository (`acceptance/ai-review.md`): rounds posted as comment reviews, a line comment and body findings, the empty-fix pause, a fixed finding's thread resolved, two decisions answered with `/decide` and checked by the next round, "approved after 3 rounds", then the deploy approval and the sandbox deploy (PRs 36, 39, 43); seen 2026-12-19: a browser screenshot and the override label (PR 68); the paths named on the left are not yet run |
| The weekly `health` job | GitHub started it once, on `factory-acceptance-env` on Monday 2026-12-14 at 22:39 UTC (run 49411046066), 17 hours after its cron time; it passed. No schedule run on the other test repositories: GitHub may be late or skip one |

Open defects: D7 (a mistyped OpenCode rule is ignored silently) no longer applies: OpenCode support was removed (2026-12-16), with its `opencode-selftest`. Fixed offline and merged, not yet seen on GitHub: a stop before a pull request exists now reaches the ticket issue; the status app counts an approval only on the newest code and leaves out an unreadable closed pull request; a stamp record counts only when a factory commit holds its files; `config.worktree` includes are compared; `factory run` checks Claude Code lists the flags it needs. T14 is fixed (trusted format step) and seen on GitHub (2026-12-19, trial PR 63): with `stack.formatCommand` set, a trusted step formats the files the change touches after build and verify and commits them as `factory-bot`; the agent gets no new permission. Still open: T8 (documented GitHub limit). The reviewer at `pre-deploy` once held a deploy over files already on `main` (D12): fixed, the workflow now lists the files the change touches in `factory-work/changed-files.txt` for the reviewer; seen working on GitHub in the trial install (2026-12-14). Redaction has smaller gaps left: a command killed while it is writing a secret records the part already written; `describeRun` in `src/cli/facts.ts` and the GitHub client's error text are trimmed after a partial scrub.

## What is built

- Factory CLI (`src/cli`, bundled to `dist/factory.mjs`): config validation, risk classifier, gates and `next-stage`, evidence folder and verification, `evidence raise-tier`, trusted `run-tests`, checkpoints, deploy (command adapter, trusted step only), cost record, facts, hooks, third-party registry check, installer.
- Status app (`src/status-app`, bundled to `dist/factory-status.mjs`): built and tested offline; seen rendering in the Claude Code tab; live updates, themes, Claude Desktop chat and VS Code not yet checked (`acceptance/status-app.md`, `docs/status-app.md`).
- Live board (`src/status-app`, `src/local/progress.ts`; spec `docs/superpowers/specs/2026-12-15-live-board-design.md`): chips, full board, stage timeline, live timers; local runs write a progress file and show agent lines. Merged (b1e267c). Seen on real GitHub: two local runs at once (2026-12-15), and the owner watched the board and chips cards in the Claude Code tab while trial issues 30 and 32 went from ticket to merge (2026-12-16); element-by-element card checks still open (`acceptance/status-app.md`).
- Documentation standard (`src/evidence/document.ts`, `src/cli/pr-body.ts`): fixed spec and pull-request sections checked for changes started after the update (`docStandard` in `meta.json`); the factory sets each pull request's title and description from `pr.md` plus measured facts; a ticket form at `.github/ISSUE_TEMPLATE/factory-change.yml`; optional `jira.projectKey`. Used on real changes since 2026-12-15 (trial issues 23 and 24); the Jira part is tested offline only.
- Harness adapters: `claude-code` and `copilot` (`IMPLEMENTED_HARNESSES` in `src/harness/index.ts`). The `opencode` adapter was removed on 2026-12-16 (it had taken one ticket to a sandbox deploy, steps a to f of `acceptance/phase1c.md`). Core bundle: six skills (`factory-ship` was deleted; its reviewer request and human-steps comment are trusted workflow code) and the reviewer agent, written per harness by `installFiles`. The agent may call only `evidence write/verify` and `checkpoint record/check`.
- Workflow renderer (`src/ci/workflow.ts`, `src/ci/script.ts`): one generated `.github/workflows/factory.yml` with the guard (protected-path identity, chmod lock that fails closed with an exit-trap unlock, rewind of the run's own branch), the effective risk tier re-derived every iteration, trusted evidence persistence across jobs (plus an evidence artifact), the trusted test run, human gates incl. the high-tier reviewer, and a deploy job whose deploy runs in a trusted step in the protected environment. See `docs/workflow.md`.
- Installer: idempotent, merges client files around managed blocks, writes CODEOWNERS for every protected path.
- Sign-in options (`agents[0].auth`, `install --auth/--model`): `anthropic-key`, `claude-licence`, `openrouter-key` (Claude Code); `copilot-licence`, `copilot-org`, `openrouter-key`, `openai-compatible` (Copilot). Table: `docs/onboarding.md`, "Sign-in options".
- Sign-in drift check: both jobs that run an agent stop before it when `agents` / `harness` changed since the install (`sign-in-check`).
- Deploy approval: `deploy.approval: environment` (default; `deploy-gate` refuses an environment without required reviewers) or `label` (`factory:deploy-approved`, stage `await-deploy-approval`; weaker).
- Local runs (`factory run`, `localHarnesses`, `localModel`/`run --model`, `agents: []`, the label `factory:local`, CI local mode): rows L1 to L3 passed on real GitHub with Claude Code (2026-12-15); L4 to L6 (refusals) passed 2026-12-15 and L7 (the empty credential) on 2026-12-19; Copilot not yet run. See `docs/onboarding.md`, "Local runs".
- Workflow gaps 1 to 10 (spec `docs/superpowers/specs/2026-12-17-workflow-gaps-design.md`): merged into main 2026-12-18; tested offline and partly live; rows for a real repository in `acceptance/workflow-gaps.md` (installed on the trial repository 2026-12-18; seen on GitHub so far: parent, sub-issue and blocked-by links with the job token, the parent and blocked stops, the facts lines of a part, `/factory revise`, `/factory fix` and `/factory update` (nothing to merge) by a local run, and both parts of a feature from ticket to sandbox deploy, the second across a factory re-install). The CI agent trial ran most of the remaining rows on 2026-12-19. It confirmed that with "dismiss stale approvals" on, the deploy job's own push dismisses the reviewer's approval (row WGF-1); `pre-deploy` is now recorded at verify, so the approval should hold until the deploy (seen live only with the setting off), and the merge needs one more approval after it.
- AI pull-request reviewer (`src/review`, `src/cli/review.ts`, `src/cli/harness-args.ts`, skill `factory-review`; spec `docs/superpowers/specs/2026-12-16-ai-reviewer-design.md`): merged into `main` 2026-12-17 (owner approved its two extra run triggers: a reply in a review thread and a `/decide` comment, both only from owners, members or collaborators). On by default where the harness can run it (owner, 2026-12-19): Claude Code alone gets it on, a config with Copilot gets it off; `aiReview.enabled` set in `factory.yaml` always wins. Claude Code only. The new default is tested offline only. Updating a Claude Code install without the key: old-workflow runs stop at the commands check, and verified changes not yet deployed get `ai-review` and may need approving again (`docs/onboarding.md`, "Updating"). Stages `ai-review`, `ai-fix`, `await-decision` and `await-ai-review-help`, findings records, one GitHub review per round, a self-restart job, deploy and review approvals that count only after the green record, and the status cards. Seen on the trial repository for the paths in the table above; the rest is listed in `acceptance/ai-review.md`. With the format step also on, each verify after an `ai-fix` may make one format commit (merge ruling). Hardening of 2026-12-20 (not merged, offline only): see the entry at the top of this page.
- Quality must-haves, batch A (`docs/superpowers/plans/2026-12-20-quality-must-haves.md`), on branch `claude/project-thread-lqex47`, not merged: only a person with write access can start a run with the `factory` label; test-integrity facts in the pull request and the AI review, measured by trusted code; a line per acceptance criterion in `pr.md`, checked by `evidence verify` for new changes (`docStandard: 2`); a scope check in the AI reviewer's skill. Built, tested offline only; not yet seen on real GitHub.
- NOT built from the 2026-12-10 design: fallback between `agents` entries, `approvals.secondPerson`.
- Owner runbooks: `acceptance/phase1.md` (Claude Code), `acceptance/phase1b.md` (Copilot); none executed to completion (`phase1-results.md` is partly filled, the Copilot one is empty). `acceptance/phase1c.md` (OpenCode) is history: it recorded step 0 and steps a to f before OpenCode support was removed.
- Cursor: DEFERRED (owner decision). Official docs were unreachable; `getAdapter('cursor')` refuses with `adapter not implemented: cursor`. Research and the verification checklist: `docs/harness-research/cursor.md`.

## What is tested offline

How to run: `npm test` (or `npx vitest run`), `npx tsc --noEmit` (or `npm run typecheck`), `npm run bundle`. Run `npm test` for the current file and test counts; this page deliberately records none. Highlights:

- `test/workflow-exec-pipeline-*.test.ts` run the WHOLE pipeline as separate jobs, each from a fresh clone of a local bare origin, with the real bundled CLI, a stateful stub `gh` and a stub `claude` that follows the skills literally with the allowed commands only: intake, spec approval, plan, plan approval, build, trusted tests, verify, deploy job (trusted checks, pre-deploy checkpoint, trusted deploy with an environment secret), then the acceptance check passes on a fresh clone. Variants: a high-tier path rule stops at `await-review` until a configured reviewer approves; an issue label raises the tier; an agent lowering `meta.json` has no effect; a forged `test-result.json` is overwritten; bot and triage-role approvals are ignored; a plan edited after approval makes the approval stale; the deploy CLI refuses outside the trusted step.
- `test/workflow-exec-scripts-*.test.ts` and `test/workflow-exec-ai-review.test.ts` run the generated shell scripts against local bare repos with stub `gh`, `claude`, `copilot`: guard before/after, rewind, tamper cases, lock failure (a `chmod` shim) and the exit-trap unlock.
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
| `gh api --paginate --slurp` returns GraphQL pages as an array | `cc-graphql-slurp` | phase1 mapping table, `acceptance/ai-review.md` |
| The reviewer's shell-operator deny rules match as intended | `cc-operator-deny` | phase1 mapping table, `acceptance/ai-review.md` |
| WebSockets are not covered by the browser route guard | `cc-pw-websocket` | phase1 mapping table, `acceptance/ai-review.md` |
| `total_cost_usd` on a successful run | `cc-cost-field` | phase1 0.i |
| Claude Code on an OpenRouter key | `cc-openrouter` | phase1 0.xvii |
| Environment protection rules: response shape, readable with the job token (`deploy-gate`) | `cc-env-rules` | phase1 0.xix |
| Also in Phase 1: the `advisor` tool in the `dontAsk` mode the factory uses; the install warning for unpinned actions | (research file) | phase1 0.v, 0.vii |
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
| the agent step's `env:` expression sees `FACTORY_LOCAL` set by an earlier step through `GITHUB_ENV` (no source tag; if not, local changes fail closed) | none | phase1 L7 |
| Cursor CLI, hooks, everything | (none, no adapter) | not applicable, DEFERRED (owner decision) |

## Owner actions to complete acceptance

0. Repository setting "Allow GitHub Actions to create and approve pull requests", `reviewers` in `factory.yaml` when a high tier is configured, and `deploy.secrets` for the deploy command's credentials (`docs/onboarding.md`).
0b. Update an existing install: re-run the install; where GitHub refuses required reviewers (observed on one private repository; which plans is `cc-env-plans`, below) set `deploy.approval: label` and create `factory:deploy-approved`; remove the agent secret from `deploy.secrets` if listed (`docs/onboarding.md`, "Updating").
1. Run `acceptance/phase1.md` end to end (step 0, then steps a to k2) and fill `acceptance/phase1-results.md`.
2. Run `acceptance/phase1b.md` for Copilot the same way and fill `acceptance/phase1b-results.md`.
2b. No longer applies: OpenCode support was removed (2026-12-16), so `acceptance/phase1c.md` is not run.
3. Pin the action SHAs: produce `actions.pins.json` and install with `--pins` (`docs/onboarding.md`, "Pin the actions to commit SHAs"). Tags are accepted only as a placeholder.
4. Done 2026-12-19: Claude Code license and terms reviewed (`docs/third-party.md`); the rules for an install are in `docs/onboarding.md`, "Claude Code terms". Re-read them before each new install.
5. Copilot: choose and test one CLI version, set it as `agents[0].version` (or the older `harnessVersion`) in `factory.yaml`, re-run the install to re-render the workflow.
5b. A repository installed with OpenCode: switch `factory.yaml` to `claude-code` or `copilot`, re-run the install, and delete `opencode.json` and `.opencode/` in a reviewed commit (`docs/onboarding.md`, "Moving off OpenCode").
6. Decide Cursor: stay deferred, or complete the checklist in `docs/harness-research/cursor.md` and commission an adapter.
7. Keep the third-party registry fresh (see the 180-day rule below).

## Deviations from the spec

Against the 2026-12-10 design only steps 1 and 2 are built (list above); `meta.json` records harness, sign-in kind and model, not the CLI version.

The design spec (`docs/superpowers/specs/2026-12-09-adaptive-software-factory-design.md`) was implemented with these deliberate deviations (reasons in `docs/decisions.md`):

- Only one `agents` entry is used. OpenCode, one of the spec's harnesses, was removed (2026-12-16).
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
- OpenCode is not supported (removed 2026-12-16). Its files stay protected, because a member's local OpenCode would read them; an install over an earlier OpenCode install warns about them and leaves them for a reviewed delete.
- Deny and allow rule matching in both CLIs is partly unverified (table above); the workflow guard is the backstop and is the only enforcement for Copilot.
- superpowers is referenced, not installed: skills say "where available" and fall back to inline steps; `third-party.json` keeps the reviewed entry, but it is not in the shipped bill of materials (`SHIPPED_ENTRIES`, the scaffold, `MANIFEST.json`).
- Local runs: records made on a member's machine (spec, plan, review, checkpoints) are only as trustworthy as that machine. There is no OS sandbox; run `factory run` in a container. The agent's `gh` and push denials are harness rules on its own tool calls: code it writes and runs through an allowed command (the test command) runs with the member's `gh` login and git credentials and can add `factory:spec-approved`, `factory:plan-approved` or `factory:deploy-approved` as the member, which CI counts; a container does not contain this, since `factory run` needs those credentials. For low and medium tiers a local change rests on the member alone; teams using local runs should use `deploy.approval: environment` (and a second reviewer for the high tier, as required). Claude Code local runs skip the member's user settings and MCP servers (`--setting-sources project --strict-mcp-config`, confirmed in 2.1.319's help only). See `docs/onboarding.md`, "Local runs", for the full list.
