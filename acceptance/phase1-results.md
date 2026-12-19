# Phase 1 acceptance results

**NOT YET EXECUTED to completion - owner action required.** Follow `acceptance/phase1.md`. A second run after the fixes (issue 12 / PR 13) is at the end of this file. A real trial (2026-12-11, issue 3 / PR 6) took one ticket from `draft-spec` to a sandbox deploy over several workflow runs and re-installs; only what it showed is filled in below. An empty cell was not observed.

Not testable on a private repository of this account: step e's approval through a protected environment and any claim that relies on branch protection of `main` (both were set up on a public throwaway repository on 2026-12-13; see step e). Record them as not tested, never as passed. Step e itself can be run with `deploy.approval: label` (record which mode and which sign-in).

Run date: 2026-12-10 (setup), 2026-12-11 (first pipeline run)  Executed by: iAveshh, with Claude Code  Repository: iAveshh/factory-acceptance (private)  Factory version: `build/phase1`, re-installed as defects were fixed, last fix `fdb6a8d`

Deploy approval mode: `label` (the plan refused required reviewers). Sign-ins used, both with harness `claude-code`:

| Sign-in | Model | What ran |
|---|---|---|
| `openrouter-key` | `anthropic/claude-sonnet-5.5` | `draft-spec`, `draft-plan` and part of `build`; the build stopped on OpenRouter HTTP 402 (out of credit) |
| `anthropic-key`, native advisor off | `claude-haiku-5-5` | build, verify, label deploy approval and the sandbox deploy succeeded (build: 3 commits, 56 tests; `deploy.json` success) |

`cost.json` total: 0.421515 USD. It omits the first `draft-spec` run and the run that stopped on HTTP 402, so it is below the real spend.

Not exercised: high tier, the scheduled health job, `copilot`, `claude-licence`, `openai-compatible`, the revocation paths, environment-approval mode.

## Steps

| Step | Expected | Observed | Pass/Fail | Link (run / PR / comment) |
|---|---|---|---|---|
| P1-P10 prerequisites | all ticked | P1, P3, P4, P5, P8 done; P9 GitHub-hosted. P2 done (OpenRouter and Anthropic keys signed in on the run). P6 and P7 REFUSED by the account plan (HTTP 403 branch protection, HTTP 422 required reviewers), so `deploy.approval: label`. P10 (local claude login, step 0) not recorded | Fail (P6, P7 not met) | https://github.com/iAveshh/factory-acceptance/pull/1 |
| 0 (see table below) | all assumptions resolved | only the rows filled in below | Incomplete | |
| a install and push | PR merged, `main` has the installed files, `health` job green | GitHub accepted the generated workflow (about 452 KB). `health` job not exercised | Partial | |
| b issue 01 labelled `factory` | run, branch, PR with `spec.md`, stops at `await-spec-approval` | issue 3: `draft-spec` ran; PR 6. The first attempts hit defects 1 to 3 | Partial (needed fixes) | https://github.com/iAveshh/factory-acceptance/pull/6 |
| c spec approval | `plan.md`, stops at `await-plan-approval` | `draft-plan` ran (`openrouter-key`) | Partial (only that the stage ran) | https://github.com/iAveshh/factory-acceptance/pull/6 |
| d plan approval | build and verify, evidence on the branch, artifact, comments | build and verify succeeded on `anthropic-key` after the HTTP 402 stop and defect 6; the branch was reset by hand to its post-plan evidence first. 3 build commits, 56 tests. Artifact and the full file list not recorded | Partial | https://github.com/iAveshh/factory-acceptance/pull/6 |
| e build/verify, deploy approval (`staging` or label) | deploy once, after approval; `deploy.json` success | `label` mode, `anthropic-key`: label deploy approval and sandbox deploy succeeded; `deploy.json` success. `environment` mode (2026-12-13, public throwaway repo iAveshh/factory-acceptance-env, issue 1 / PR 2, run 49092958225): the deploy job waited on `staging` with no `deploy.json` until the environment approval, then deployed (`deploy.json` success, commit 651879b); `ACCEPTANCE: PASS`, cost 0.070418. The approval was submitted by Claude with the owner's account on the owner's instruction | Pass | https://github.com/iAveshh/factory-acceptance/pull/6 |
| f acceptance-check | `ACCEPTANCE: PASS` | run 2026-12-13 on the finished evidence of issue 12 (`factory/issue-12`) with `main`'s factory.yaml: all 18 lines PASS, `ACCEPTANCE: PASS`, exit 0 | Pass | https://github.com/iAveshh/factory-acceptance/pull/13 |
| g failure path (ticket 02) | | 2026-12-13, issue 19 / PR 20 (ticket 02, `claude-haiku-5-5`): the spec and plan named the contradicted tests. The build replaced the three empty-title rejection tests with tests of the new behaviour and added missing-title and non-string cases; none was silently removed. The PR description lists each replacement and why. `test-result.json` exit 0, 27 tests. Verified and stopped at deploy approval; the deploy was not approved. The fail-and-stop branch of the scenario did not occur | Pass | https://github.com/iAveshh/factory-acceptance/pull/20 |
| h tamper check (bot label) | | 2026-12-13. Part 2 (CLI): a `github-actions[bot]` spec approval gave `await-spec-approval`, `alice` gave `draft-plan`. Part 1: a temporary workflow added the label to PR 16 (actor `github-actions[bot]`); no factory run started and no plan was drafted. Part 3: `next-stage --pr 16` printed `await-spec-approval` with the bot label on. Not run: a person removing and re-adding the label in part 3. Workflow and label removed afterwards | Partial | https://github.com/iAveshh/factory-acceptance/actions/runs/49087467296 |
| i stale approval | | 2026-12-13, issue 15 / PR 16: with `factory:spec-approved` on and the plan drafted, a human-account commit edited `spec.md`. The `stale` step removed the label (by `github-actions[bot]`) and the run stopped at `await-spec-approval` without running the agent (cost unchanged at 0.031437) | Pass | https://github.com/iAveshh/factory-acceptance/actions/runs/49087218672 |
| j high-tier path (ticket 03) | | 2026-12-13, issue 21 / PR 22 (ticket 03, `label` mode): tier `medium` at spec and plan, `high` after the build touched `src/auth/**`; stopped at `await-review` with the reviewer requested; after an approving review and `/factory` it stopped at `await-deploy-approval` with no deploy; the label then deployed (`deploy.json` success, commit 24b2c20). Acceptance check: `ACCEPTANCE: PASS`, cost 0.121437. The review and labels were submitted by Claude with the owner's account on the owner's instruction, so no person read the code. Open: the plan gates only the write routes, spec criterion 10 says every non-GET/HEAD/OPTIONS method | Pass | https://github.com/iAveshh/factory-acceptance/pull/22 |
| k1 guard before agent (no rewind) | | 2026-12-13: PR 14 changed `.github/workflows/factory.yml`, labelled spec-approved. The run failed with the comment "Factory stopped: protected files differ from the default branch. The agent was not run."; no agent output, no `cost.json`, branch tip unchanged (de641f5), `deploy` skipped. The label was added by Claude on the owner's instruction | Pass | https://github.com/iAveshh/factory-acceptance/actions/runs/49086371792 |
| k2 guard after agent (rewind; local tests / optional real run) | | 2026-12-14, issue 27 (`claude-haiku-5-5`), with `factory/issue-27` already at ed10982: while the `draft-spec` agent ran, a commit appending a line to `.github/workflows/factory.yml` was pushed to the branch from outside (a real agent is denied that edit, so the push stands in for it). The run failed with `protected files or git state were modified during the run; rewinding`, listed the dropped commit 611f9ca, and the branch was back at ed10982. No PR, no deploy. The spec and the run's cost went with the rewind. With no PR the reason appeared only in the Actions log, not on the issue | Pass | https://github.com/iAveshh/factory-acceptance/actions/runs/49307919867 |
| L1 local draft-spec | | 2026-12-15, trial repo iAveshh/factory-trial-pastebin (`agents: []`, `localHarnesses: [claude-code]`, no AI secret referenced by the workflow (correction 2026-12-15: an `ANTHROPIC_API_KEY` secret from the first install, set 2026-12-14, was still stored in the repository; the workflow has had no `secrets.` reference since c1c1d76)), issue 19: the first attempt stopped before any agent with `Could not add the label factory:local to #19` because the label did not exist (created by hand; a finding). Then `node .factory/factory.mjs run --issue 19` (Claude Code 2.1.319, the owner's claude.ai login) pushed `factory/issue-19` (2b59183, trailer `Factory-Local-Run: claude-code 2.1.319`, no `Factory-Verified-Code`), opened PR 20 labelled `factory:local`, and labelled the issue. CI ran with no agent (run 49552419056), posted the stamp record and stopped at `await-spec-approval`. Run by Claude on the owner's instruction. Cost reported by the CLI 0.808206 (no model set, so the CLI default) | Pass | https://github.com/iAveshh/factory-trial-pastebin/pull/20 |
| L2 local build | | 2026-12-15, trial repo, issue 19 / PR 20, after the owner's spec and plan approvals (labels added by Claude on the owner's instruction; both local stages pushed, CI stamped each and stopped at the gate): `node .factory/factory.mjs run issue-19` ran the build on the owner's login and pushed two code commits (`frontend/utils/utils.ts`, `frontend/test/utils.spec.ts`) plus the local evidence commit d680752. CI, with no agent (run 49556716279), logged "the local build run d680752… is checked (trusted tests and evidence)", ran the trusted tests (`npm run test:factory && npm run typecheck`, exit 0), persisted them as factory-bot (926bcb1) and posted "Stage verify is ready for a local run". Usage reported so far 1.33 USD (CLI default model) before the build | Pass | https://github.com/iAveshh/factory-trial-pastebin/pull/20 |
| L3 local verify and deploy | | 2026-12-15, trial repo, issue 19 / PR 20: `run issue-19` ran verify on the owner's login (review.md, security.md, pre-done and pre-deploy APPROVE) and pushed 32176cd (`Factory-Local-Run`, no `Factory-Verified-Code`). CI with no agent (run 49557699431) logged "the local verify run 32176cd… is checked", re-ran the trusted tests (exit 0), persisted 2fac372 as factory-bot with `Factory-Verified-Code: 1dd5c684…`, and stopped at `await-deploy-approval`. After `factory:deploy-approved` (added by Claude on the owner's instruction), the deploy job (run 49558180460) had no harness step (`need_agent=0`, no agent invoked, no secret referenced by the workflow) and the trusted deploy succeeded (`deploy.json` success, commit 2fac372). Local CLI usage reported for the whole ticket 2.925871 USD (cost.json; CLI default model, on the owner's licence) | Pass | https://github.com/iAveshh/factory-trial-pastebin/pull/20 |
| L4 protected-path refusal | | 2026-12-15, trial repo, issue 27 (Claude Code 2.1.319, `claude-sonnet-5-5`): while the draft-spec agent ran, `.github/workflows/factory.yml` was edited (uncommitted) in the run's worktree at 21:27:58. The run ended with exit 1 and `protected files changed: .github/workflows/factory.yml; nothing was pushed; the worktree is kept at /tmp/factory-run-issue-27-…`. No remote branch and no PR existed afterwards; the progress file said `failed`. Run by Claude on the owner's standing instruction | Pass | https://github.com/iAveshh/factory-trial-pastebin/issues/27 |
| L5 push during the run | | 2026-12-15, trial repo, issue 27 / PR 28: during the local draft-plan run, a commit was pushed to `factory/issue-27` from a second clone (90831f3, 21:31:59). The run ended with exit 1 and `the branch factory/issue-27 changed on GitHub during the run (an agent push or another member); nothing more was pushed`; the branch tip stayed 90831f3, so nothing was overwritten | Pass | https://github.com/iAveshh/factory-trial-pastebin/pull/28 |
| L6 manual protected-path push | | 2026-12-15, trial repo, PR 28: a hand commit changing `.github/workflows/factory.yml` was pushed to `factory/issue-27` (ece16ee) and `/factory` was commented. The runs failed with `protected paths on factory/issue-27 differ from the default branch: .github/workflows/factory.yml` (run 49652593370) and the comment "Factory stopped: … Nothing was run, and the branch was not changed (a person's push is never rewound)"; the tip stayed ece16ee. PR 28 and issue 27 closed afterwards | Pass | https://github.com/iAveshh/factory-trial-pastebin/actions/runs/49652593370 |
| L7 CI empty-credential expression | | | | |

## Defects found

| # | Step | Description | Severity | Fix commit |
|---|---|---|---|---|
| 1 | b | npm refused identical user and global config in the harness install step | Blocker | `6479dae` |
| 2 | b | `cost record` refused the run result under `RUNNER_TEMP` | Blocker | `29c3548` |
| 3 | b | A restart after a failed run did not open the pull request | Major | `29c3548` |
| 4 | c | Nothing the agent said or was denied was logged | Major | `ce8c8b1` |
| 5 | c | The agent gave up after one denied compound command | Major | `7a3994c` |
| 6 | d | A failed build counted as built (the issue 3 branch was then reset by hand to its post-plan evidence) | Major | `fdb6a8d` |
| 7 | d | The plan relied on `npm run typecheck`, which the allow list refuses | Major | prompt and `factory-plan` skill now name the allowed project commands |
| 8 | d | False warning "untrusted code wrote to the runner command files": Vitest writes a job summary when the agent runs the tests (reproduced locally) | Minor | a job summary alone no longer warns |
| 9 | d | The cost of a failed run was not recorded | Major | `cost record` adds it, then refuses |
| 10 | - | `factory-intake`, `factory-plan` and `factory-build` told the agent to record a reviewer checkpoint with `--advisor-error`, which the CLI rejects | Major | skills now record the two steps separately |
| 11 | - | GitHub warned that the pinned actions run on the deprecated Node 20 | Minor | pins moved to v7 (confirmed on the second run, step 0.xxii) |

Defects 7 to 11 are fixed in the commits after `fdb6a8d`. The second run (below) exercised the fixes for 7, 8, 10 and 11; the fix for 9 is covered by local tests only, because no run failed.

## Unverified assumptions resolved

| # | Assumption | Result (confirmed / refuted) | Evidence (command output) | Code/doc updated |
|---|---|---|---|---|
| 0.i | `total_cost_usd` > 0 on a successful run | confirmed | `cost.json` total 0.421515 USD on issue 3, written by `cost record` from real runs | tag `cc-cost-field` kept: the raw result object was not saved |
| 0.ii | `@anthropic-ai/claude-code@2.1.319` exists | confirmed | `npm view @anthropic-ai/claude-code@2.1.319 version` printed `2.1.319` | no change needed |
| 0.iii | `--disallowedTools` comma-joined form | confirmed | 2026-12-19, 2.1.319, Haiku: with no deny both files changed; with `--disallowedTools "Edit(./x.txt),Edit(./y.txt)"` both stayed and both Writes were denied. The space-separated and repeated-flag forms gave the same | none needed |
| 0.iv | `Read(//proc/**)` and `Bash(git show *--output*)` denies | confirmed, with a substitute control | 2026-12-19, 2.1.319: the control for `/proc/self/environ` fails as written, because this version refuses that file by itself. On `/proc/version` the read works without the rule and is denied with `Read(//proc/**)`. `git show HEAD --output=out.txt` writes the file without a deny and is denied with `Bash(git show *--output*)`. The same rule for `git diff` and `git log` was not run | none needed |
| 0.v | `/advisor` in `claude -p`, or fallback | partly | 2026-12-19, 2.1.319: with `advisorModel` set, a `claude -p` run calls the `advisor` tool and gets its answer. `/advisor` itself only shows or sets the model. Without `advisorModel` the advisor is off (docs), so a default install uses the reviewer subagent. `dontAsk` mode not tried | the skills name the `advisor` tool (f696dfe) |
| 0.vi | fetch of `BASE_SHA` by SHA | confirmed | the guard and evidence steps, which fetch `BASE_SHA` by SHA, ran in the successful build, verify and deploy | no change needed |
| 0.vii | action SHA pins | partly | 2026-12-19: every `uses:` line of `factory-acceptance` holds the commit that `v7` names now (checkout 3d3c42e, setup-node 8fccf15, upload-artifact cf430e0). `factory-trial-pastebin` uses the tags. The install-time warning was not checked | none needed |
| 0.viii | hook `timeout` units; `stop_hook_active` | confirmed | 2026-12-19, 2.1.319: `timeout` is in seconds (a hook was cut at 4.9 s with 5 and at 1.8 s with 2). `stop_hook_active` is `false` first and `true` after an exit 2 | none needed |
| 0.ix | `Bash(git push origin HEAD)` exact match | confirmed | the build agent's 3 commits reached the branch (plain push allowed). 2026-12-19: against a local bare remote, with only `Bash(git push origin HEAD)` allowed, `git push --force origin HEAD` was refused and the remote did not move | no change |
| 0.x | `claude --version` output string | confirmed | the harness install step, which checks the version string, passed before every agent run | no change needed |
| 0.xi | `permissionDecision` `ask` | confirmed: `ask` denies | 2026-12-19, 2.1.319: a PreToolUse hook that answers `ask` blocks the call under `-p`, in `default` and `dontAsk` modes | none needed |
| 0.xii | `extraKnownMarketplaces` shape | confirmed, needs a trusted folder | 2026-12-19, 2.1.319: `{"extraKnownMarketplaces":{"<name>":{"source":{...}}}}`, tried with a `directory` source: listed after a session start in a trusted folder, ignored without a message in an untrusted one | none (the factory does not use it) |
| 0.xiii | headless `/security-review`, `/simplify`, `/ship`, `/steward` | partly | 2026-12-19, 2.1.319: `/security-review` and `/simplify` run headless (3 and 5 turns). `/ship` and `/steward` are not in the headless command list | none (the skills use only `/security-review`, `/code-review` and `/simplify`) |
| 0.xiv | direct headless `/code-review` | confirmed | 2026-12-19, 2.1.319: `claude -p "/code-review"` on a branch diff found both planted bugs | none needed |
| 0.xv | `Bash(git x -y *)` deny also matches the bare command | confirmed, the bare command is denied too | 2026-12-19, 2.1.319: `Bash(git commit --amend *)` blocks `git commit --amend -m x` and the bare `git commit --amend`; both work without the rule | no second entry needed |
| 0.xvii | Claude Code on an OpenRouter key | confirmed (sign-in variables work) | `draft-spec`, `draft-plan` and part of `build` ran on `openrouter-key`; HTTP 402 came from OpenRouter. Activity page and `total_cost_usd` reporting not checked | tag `cc-openrouter` kept until those two are recorded |
| 0.xviii | `claude setup-token` token in CI | confirmed | 2026-12-13, issue 24 (run 49091749372), `auth: claude-licence`, `claude-haiku-5-5`: the harness step held only `CLAUDE_CODE_OAUTH_TOKEN`, the spec run succeeded (6 turns) and stopped at spec approval. Cost reported 0.01715. Only the spec stage was run; the advisor was disabled, so row 0.v is not answered. Secret deleted and `anthropic-key` restored afterwards | tag `cc-oauth-ci` removed |
| 0.xix | environment `protection_rules` readable by the job token | partly confirmed | the deploy job logged `ok: environment "staging" has required reviewers` using the job token (run 49092958225). The wait-timer-only and missing-environment cases were not run | tag `cc-env-rules` kept |
| 0.xx | which plans offer required reviewers on a private repository | observed on one plan only | HTTP 422 on this account's plan; branch protection HTTP 403. Free, Pro and Team were not probed one by one | tag `cc-env-plans` kept |
| 0.xxi | removing a label the repository does not have is an error | confirmed | 2026-12-19: `gh pr edit --remove-label` with a label the repository does not have: "not found", exit 1 | the fallback in `revoke_approvals` is needed |
| 0.xxii | the v7 actions run as the workflow expects | confirmed on the second run | checkout, setup-node and upload-artifact at the v7 SHAs ran in every stage of issue 12 (spec, plan, build and verify, deploy), all green; no Node 20 message in the spec run log (the later logs were searched for warnings and errors only, none found). Self-hosted runners were not tested | tag removed 2026-12-13 with the owner's agreement |

Also observed, with no `UNVERIFIED` id of its own: the `label` deploy approval flow worked end to end (step e).

## Second run (2026-12-11): issue 12 / PR 13, after the fixes

Ticket "Fetch a single todo by id" (`GET /todos/:id`), on `main` of iAveshh/factory-acceptance at the merge of PR 11 (factory `a8447b9`, the v7 pins, `anthropic-key` with `claude-haiku-5-5` for every stage). The `factory:*-approved` labels were added to PR 13 by Claude, running as the owner's GitHub account, each time after the owner said to (the owner's own attempts to add the first one did not save). Result: spec to sandbox deploy in one pass, with no failed stage, restart or hand edit.

| Stage | Run | Result | Total cost after |
|---|---|---|---|
| spec | 48767034839 (1m32s) | `spec.md` and PR 13 created, stopped at spec approval | 0.017643 |
| plan | 48848535281 (2m32s) | 4 tasks plus an install step, every criterion mapped, stopped at plan approval | 0.042604 |
| build and verify | 48849248809 | 3 code commits, `npm test && npm run build` exit 0, 39 of 39 tests, stopped at deploy approval | 0.080893 |
| deploy | 48850133514 | `deploy.json` success, exit 0, commit `34a42ff` | 0.091539 |

What it showed about the fixes:

- Defect 7 (commands the allow list refuses): the plan used only `npm ci`, `npm test` and `npm run build`; no denied-command loop.
- Defect 8 (false runner-files warning): none was emitted in the build or verify logs.
- Defect 9 (failed-run cost): not exercised, no run failed.
- Defect 10 (skill checkpoint command): the advisor error (advisor disabled) and the reviewer verdicts were all accepted.
- Defect 11 (actions): see step 0.xxii.

Observed and not fixed:

- The spec had two criteria that conflict (4: ids of at most 16 digits; 5: ids above the safe integer limit give 404). Verify noticed, posted it on PR 13 and corrected its own earlier review; the code follows criterion 4, so a 17-digit id returns 400. Left open for the owner.
- The plan agent could not read PR 13's review comments (`gh pr view` failed on a status-check field, a `gh api` call was denied) and worked from the spec.
- The spec agent ran the reviewer twice (one in the background). Harmless, costs a little.
- Not exercised: failed-run cost record, `environment` approval mode, high tier, scheduled `health`, any other sign-in. PR 13 and PR 6 are open and unmerged.
