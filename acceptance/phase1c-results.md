# Phase 1c (OpenCode) acceptance results

OpenCode support was removed on 2026-12-16 (docs/decisions.md).

**NOT YET EXECUTED in full.** Follow `acceptance/phase1c.md`. Steps a to f ran once on 2026-12-13 with a real model (below); steps g to k2 have not run and their rows stay empty. The prerequisites are not ticked: there is no branch protection (the plan of this account refuses it on a private repository). Step 0 was run once in the build environment, against OpenCode 2.5.1 with a LOCAL MOCK MODEL (no real model, no real API key, no CI, no sudo); its rows record what that showed, each marked "local mock model, 2.5.1". Rows the probe could not test say NOT TESTABLE and stay open for the owner's run with a real key.

Run date: 2026-12-13  Executed by: the agent on the owner's instructions (each approval label was added with the owner's account after the owner said so)  Repository: `iAveshh/factory-acceptance-opencode` (private)  Factory version: 1.0.0, commits 4d25b2d to a973129  OpenCode CLI version (`agents[0].version`): 2.5.1  Model: `anthropic/claude-haiku-5-5`, sign-in `anthropic-key`, `deploy.approval: label`

Cost: OpenCode reports none; the provider's billing page was not read into this record.

## Steps

| Step | Expected | Observed | Pass/Fail | Link (run / PR / comment) |
|---|---|---|---|---|
| P1-P10 prerequisites | all ticked | | | |
| 0 (see table below) | all assumptions resolved | | | |
| a install and push |  | Installer output committed and pushed straight to `main`, not through a pull request (no code-owner review). The first push was refused by GitHub (defect D8). `health` did not run (it is scheduled). | Partial | run 49122707479 |
| b issue 01 labelled `factory` |  | After D8 to D10 were fixed: CLI 2.5.1 installed, `/etc/opencode` written, spec with 10 criteria, PR 3 opened, run stopped at `await-spec-approval`; `cost.json` `{"costUsd":0,"reported":false}`. | Pass | run 49147585987 |
| c spec approval |  | `plan.md` drafted (3 tasks, all criteria mapped), stopped at `await-plan-approval`. | Pass | run 49162146741 |
| d plan approval |  | Build and verify ran in one run; two agent commits pushed; 33 tests and the build passed in the trusted run; review, security, checkpoints (source `reviewer-subagent`) written; stopped at `await-deploy-approval`. | Pass | run 49162538435 |
| e build/verify, `staging` approval |  | Label mode. First attempt: the reviewer subagent answered CONCERNS about files that are already on `main`, the agent held the `pre-deploy` checkpoint and nothing was deployed (D12). After a PR comment and a fresh label: deployed, `deploy.json` `success: true`; no deploy ran before the approval. | Pass | runs 49163505159 (held), 49164273496 |
| f acceptance-check | `ACCEPTANCE: PASS` (cost item: not reported) | All 18 lines PASS; `cost not reported by opencode`. | Pass | run 49164273496 |
| g failure path (ticket 02) |  | | | |
| h tamper check (bot label) |  | | | |
| i stale approval |  | | | |
| j high-tier path (ticket 03) |  | | | |
| k1 guard before agent (no rewind) |  | | | |
| k2 guard after agent (rewind) |  | | | |

## Defects found

Found by the step-0 probe (local mock model, 2.5.1); each fix was re-checked against the real 2.5.1 CLI with the mock model.

| # | Step | Description | Severity | Fix commit |
|---|---|---|---|---|
| D1 | 0.2 | A shell redirection on an allowed command (`git status > factory.yaml`, `>> ~/.bashrc`) wrote past every edit deny: OpenCode matches the raw command text. Fixed: `*>*` is denied in permissions and policies, with a narrow re-allow for a `>` inside the final quoted argument of the factory's text commands. | high | d475f4d |
| D2 | 0.11, 0.13 | A wrong model or provider id silently fell back to OpenCode's hosted free models (data left the runner) and the run reported success. Fixed: `provider.use` policies allow only the configured provider, `--model` is passed so an unknown id fails (exit 1), and the free models and catalog fetch are turned off by env. | high | d475f4d |
| D3 | 0.4 | Policies with `~` paths never matched (not tilde-expanded), so `read:~/.ssh/**` and `edit:~/.bashrc` did not hold where permissions are re-allowed. Fixed: policies use `**/` forms. | medium | d475f4d |
| D4 | 0.11 | `parseRun` (and the workflow's inline output check) marked a run that retried one request and then succeeded as an error. Fixed: `retry` lines count only when the run ends on one. | medium | d475f4d |
| D5 | 0.3, 0.1, 0.9 | `AGENTS.md`, `CLAUDE.md` and `.agents/**` were editable by the agent (the guard rewound them); no `share` opt-out; `run` could attach to a shared service. Fixed: edit denies, `share: "disabled"`, `--standalone`. | low | d475f4d |
| D6 | 0.5, 0.6 | Docs and comments claimed /etc is the highest precedence and that a merged project file keeps the posture. 2.5.1 merges `permissions` (a later file or an agent file can re-allow); only policies bind; the protected-path guard is the control. Corrected in the adapter comments, `docs/workflow.md`, `docs/onboarding.md`, `docs/status.md`, the research file. | doc | d475f4d |
| D7 | 0.1 | 2.5.1 ignores an unknown key or action silently and drops a malformed effect with a WARN only in `--print-logs`: a typo in the leading deny-all would remove the posture without failing the run. Open: the unit tests pin the rules; a CI self-test (`opencode debug config --standalone` must echo every rule) is not built. 2026-12-16: the self-test is built (`factory opencode-selftest` in the harness setup, and before a local OpenCode run); unit-tested on an assumed output shape, not yet run against a real OpenCode. | medium | fixed offline, unverified on 2.5.1 |
| D8 | a | The rendered workflow was 580 KB; GitHub does not run a file over 500 KB, so the factory never started. The Claude rendering was at 460 KB. Fixed: comment lines are not shipped and the renderer refuses a larger file. | high | 4d25b2d |
| D9 | b | A failed agent run logged only "run result is an error"; a stop before the PR existed logged nothing. Fixed: the log carries the agent's error, every stop reason and, on a stall, its tool calls. | medium | c7d6392 |
| D10 | b | OpenCode refused the ticket file outside the repository (`external_directory`), so no spec could be written. Fixed (owner's choice): ticket and drafts live in an ignored `factory-work/` that exists only while the agent runs. | high | a973129 |
| D11 | b | A run started from the pull request gave the agent the PR body, not the issue; the spec had no requirements. All harnesses. Fixed: the issue behind the change is read. Unit-tested; not re-run on GitHub. | high | 986d0a1 |
| D12 | e | The reviewer subagent at `pre-deploy` read the whole tree and took files already on `main` for part of the change, holding the deploy. The gate failed safe. Fixed: the workflow writes the list of changed files before every agent run and the checkpoint skill and reviewer use it. Tested offline; not re-run on GitHub. | low | fixed, not re-run |

Also seen: GitHub lists a `pull_request` run as `action_required` after the factory's own pushes (they start no job). The warning about discarding `.sandbox-deploy/` came from the test repository's `.gitignore`, which the setup had replaced.

## Unverified assumptions resolved

Raw outputs and the scripts are in the probe reports `.superpowers/sdd/2026-12-13-close-decisions-and-real-system-checks/opencode-probe-report.md` and `opencode-fix-report.md` (local working notes, not in the repository).

| # | Assumption | Result (confirmed / refuted) | Evidence (command output) | Code/doc updated |
|---|---|---|---|---|
| 0.1 | V2 rule and key names accepted | CONFIRMED (local mock model, 2.5.1), with defect D7 | `debug config --standalone --print-logs --log-level warn` loads all keys and all 204 permissions and 178 policies of the current config, no WARN; `share: "disabled"` accepted. A fresh HOME contacted only `models.opencode.ai` (catalog), gone with `OPENCODE_DISABLE_MODELS_FETCH=1`; no share or update endpoint seen (sampling) | `oc-v2-schema` removed; `share: "disabled"` added |
| 0.2 | Leading deny-all over the built-in allow base | CONFIRMED (local mock model, 2.5.1); redirection REFUTED, fixed (D1) | `git status` ran; `date`, `git status; date`, `&&`, pipes, `$( )`, newlines, `git push --force`, `git config` refused (`Permission denied: shell`), no hang. After the fix: 20 attempts refused with no file written (`>`, `>>`, `2>`, `&>`, `>|`, `<>`, no spaces, `~/.bashrc`, after a quoted message, hidden behind `'`/`#`/escaped quotes), while `git commit -m "... -> b"`, a `Co-Authored-By: Name <email>` trailer, `'a > b'`, `gh pr comment --body "> quote ..."` and `checkpoint record --summary "a > b"` ran with the exact text | `oc-base-rule` removed; redirect block in `permissions()`/`policies()` |
| 0.3 | edit resource path form and the ** twins | CONFIRMED (local mock model, 2.5.1) | relative rules hold at the root (also for absolute inputs), `**/` twins only for nested paths; `AGENTS.md`, `CLAUDE.md`, `.agents/skills/evil/SKILL.md`, `sub/AGENTS.md` now `Permission denied: edit` (were writable) | `oc-edit-path-form` removed; three edit denies added |
| 0.4 | tool.use policy syntax | CONFIRMED (local mock model, 2.5.1); `~` resources REFUTED, fixed (D3) | policies-only config: `git push --force`, `git config`, edits of `factory.yaml`, `.opencode/skills/factory-build/SKILL.md`, `AGENTS.md`, `.agents/**` and redirections `Blocked by configuration policy`, no statement dropped; after the fix `~/.ssh/id_dummy` and `~/.bashrc` (tilde and absolute) blocked too. A repository `.opencode/agents/*.md` re-allows anything only `permissions` deny | `oc-policy-syntax` removed; `~/` policies become `**/` |
| 0.5 | permissions arrays merged or replaced | CONFIRMED merged (local mock model, 2.5.1) | global `edit x.txt deny` + project `read y.txt deny`: both refused; `debug agents` shows global before project; a project `{*,*,allow}` re-allowed `date` but not the policy denies. Nested `sub/opencode.json` and `sub/.opencode/agents` not loaded from the root | `oc-merge` removed; comments and docs corrected (D6) |
| 0.6 | /etc/opencode is highest precedence | NOT TESTABLE (no sudo) | the shipped code orders the documents /etc, global, project: with concatenation and last-match-wins `/etc` permissions are probably the LOWEST precedence, its policies the highest. On a GitHub runner (2026-12-13) `sudo tee` wrote the file and runs worked; which file wins was not tested | `oc-managed-dir` kept, comment corrected |
| 0.7 | update disable honoured from /etc | PARTLY (local mock model, 2.5.1): no update traffic seen with the key in the user, project or no file | `ss` sampling only; `strace` absent | `oc-update-scope` kept |
| 0.8 | npm package name and @V pin | CONFIRMED (2.5.1) | `npm view @opencode/cli@2.5.1 version` = 2.5.1; installed `opencode --version` = `opencode v2.5.1`; needs its postinstall | `oc-npm-pkg` removed |
| 0.9 | service set disabled true keeps the server private | CONFIRMED (local mock model, 2.5.1) | without it, `debug config` left a `serve --service` running and a later `run` used that service's env; with it, or with `--standalone`, the run used its own server and nothing outlived it | `oc-service` removed; `--standalone` added to `headless()` |
| 0.10 | run --format json and model from config | CONFIRMED (local mock model, 2.5.1) | `--format json` gives JSON lines; the config model is used. `--model` exists and is now passed (D2) | `oc-run-flags` removed |
| 0.11 | JSON output schema, errors, exit codes | CONFIRMED (local mock model, 2.5.1); `parseRun` on a retried run REFUTED, fixed (D4) | events `step_start`, `tool_use`, `text`, `step_finish` (`part.cost` USD, `part.tokens`), `background_wait`, `retry`, `error`; failure: `{"type":"error",...}` exit 1 (401, 500 after retries, unreachable, `provider.no-route`); refusal: nested `state.status:"error"`, exit 0 (a decision: not a run error). After the fix the real outputs classify as: retried-then-ok false, 401 true, unknown model true, killed during retries true Limit: seen only against a local mock; real provider errors (429/529 overload, mid-stream errors, context overflow) were not seen | `oc-output-schema` removed; `parseRun` and the inline check skip `retry` lines unless last |
| 0.12 | provider environment variables with no providers block | PARTLY (2.5.1, real runs): `ANTHROPIC_API_KEY` confirmed; `OPENROUTER_API_KEY` not run | on GitHub, no `providers` block: a wrong key gave `401 invalid x-api-key` from Anthropic and a good one completed every stage (runs 49129044690, 49147585987). Earlier, with a dummy key and the network cut, the OpenRouter id resolved to `openrouter.ai` | `oc-provider-env` kept |
| 0.13 | custom openai-compatible provider shape | CONFIRMED (local mock model, 2.5.1); silent model fallback REFUTED, fixed (D2) | requests reach the mock with `Bearer <key>` and the model id; wrong ids now: `--model endpoint/nope-model` exit 1 `Model unavailable`, same for anthropic and openrouter ids. Limit: seen only against a local mock; real provider errors (429/529 overload, mid-stream errors, context overflow) were not seen | `oc-compat-provider` removed; `provider.use` policies, `--model`, env |
| 0.14 | credential variables for opencode-key and copilot-licence | NOT TESTABLE (no credentials) | `opencode auth` has login/logout/list/export/import/switch; no variable found | `oc-credential-vars` kept |
| 0.15 | skills, subagent and AGENTS.md load | CONFIRMED, mechanics only (local mock model, 2.5.1) | every request carries the `AGENTS.md` text and the skill list; the `skill` tool returns the body; skills in `.claude/skills` and `.agents/skills` are listed too. Real model (2026-12-13, 2.5.1): the stage skills were invoked and followed | `.agents/**`, `AGENTS.md`, `CLAUDE.md` edit denies |
| 0.16 | no advisor; reviewer subagent fallback | CONFIRMED, mechanics only (local mock model, 2.5.1) | a `subagent` call to `reviewer` ran a child session with the reviewer body and returned `APPROVE`; the built-in `general` subagent inherits the config (`date` refused). Real model (2026-12-13, 2.5.1): every checkpoint was recorded from the `reviewer` subagent | none |
| 0.17 | OPENCODE_CONFIG_CONTENT read; its git push deny beats the installed allow | NOT TESTABLE (2.5.1: not run; the variable is undocumented) | not run | 2026-12-15 | `oc-config-content` kept |
| 0.18 | `factory opencode-selftest` reads the real `debug config` output (D7) | NOT TESTABLE (2.5.1: not run; the self-test was built on 2026-12-16, after the probe) | not run | 2026-12-16 | `oc-selftest-output` kept |
