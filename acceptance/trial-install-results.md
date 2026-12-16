# Trial install results

Repository: https://github.com/iAveshh/factory-trial-pastebin (public copy of SharzyL/pastebin-worker, MIT, default branch `goshujin`). Factory: 9aa59bc plus the changes of 2026-12-14, committed afterwards as 8936ee8. Plan: `docs/superpowers/plans/2026-12-14-trial-install.md`.

## Install (2026-12-14)

| Step | What happened |
|---|---|
| App's own CI before the install | green (PR 1) |
| Branch protection | `test` required, admins included. Code-owner review was turned on only AFTER the install was merged: one account cannot approve its own pull request |
| `factory install` with `--pins` | wrote its files; existing `CODEOWNERS`, `AGENTS.md`, `CLAUDE.md` kept their content, managed `CODEOWNERS` block last |
| Config | `factory.yaml` validates |
| Install pull request | PR 8, merged as ae9a962 |

## Findings

| # | Finding | Workaround used | Fix in the factory |
|---|---|---|---|
| T1 | The client's formatter (`prettier -c .`) failed on `.factory/factory.mjs`, `AGENTS.md` and a skill file, so the required check blocked the install | ignore entries in `.prettierignore` (`.factory/`, `.claude/`, `factory-evidence/`, `AGENTS.md`) and `.factory/**` in the ESLint ignores | installer ignores its files for Prettier and warns about ESLint; fixed, tested offline |
| T2 | The config says `defaultBranch: "main"` on a repository whose default is `goshujin`; `--default-branch` exists but the steps do not mention it and the line has no TODO | edited by hand | installer reads the default branch from `origin` and warns when it cannot; fixed, tested offline |
| T3 | Tests need the front end built first; a command with `&&` is refused | a `test:factory` script added to the client's `package.json` | documented in onboarding |
| T4 | `pnpm` project | `npx --yes pnpm@10 install --frozen-lockfile` as `installCommand` | worked in both tickets; no change needed |
| T5 | A second push to the install pull request started the factory's `run` job, which failed with `factory.yaml is missing on the default branch` (not a required check) | ignored; merged | documented in onboarding |
| T6 | The stack commands are written into the workflow at install. Editing `factory.yaml` afterwards, as the steps say to, leaves the old ones: the first ticket ran `npm ci` and failed before the agent (run 49318405037). Nothing warns; the sign-in check covers only `agents` | re-run the install (PR 10) | the config step refuses a workflow installed for other commands; fixed, tested offline |
| T7 | With code-owner review required and admins included, one person cannot merge their own factory update pull request | waiting for the owner | documented in onboarding (needs a second code owner) |
| T8 | As prerequisite 5 says, the client's CI did not run on the factory's pull request (PR 11 has no checks), so the required check cannot pass by itself | close and reopen the pull request | documented limit |
| T9 | The `draft-plan` agent did not exit after its work: it scheduled a re-check of the PR and waited, so the 30-minute timeout killed it (exit 124) and the run is reported failed. Cost was small (no model calls while idle) but a runner minute bill and a false failure result | Claude Code: scheduling and watch tools denied, `CLAUDE_CODE_DISABLE_CRON` and `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS` set, the prompt says not to wait, per-run limit 20 minutes | fixed; seen on GitHub in run 49339433953; OpenCode and Copilot not checked |
| T10 | A change opened before a factory update still carries the old `.factory/` and workflow, which are protected files, so its next run would stop (seen by comparing `factory/issue-9` with `goshujin`; not run) | merge the default branch into the change's branch first | documented in onboarding, "Updating" |
| T11 | The evidence scrubber replaced an ordinary sentence in `security.md` with `[REDACTED]`: a line naming "Authorization" reads as a header. The agent reworded it to get it through | agent reworded | won't fix (2026-12-15): two attempts to narrow the rule let real credential shapes through (`AKID:signature`, `user:password`, hyphenated schemes, `<token>`); redacting too much only costs a reworded sentence, so the rule stays |
| T12 | The deploy command inherits the trusted CLI's hardening variables, including `XDG_CONFIG_HOME=/nonexistent` and `GIT_DIR`. `wrangler deploy --dry-run` failed with `EACCES: mkdir '/nonexistent'`; any tool that keeps config there would | the deploy command gets a fresh, empty config folder and not the factory's `git` locations | fixed; deploy succeeded on GitHub in run 49353391529 |
| T13 | Merging the factory's pull request leaves the ticket (issue 9) open: nothing in the pull request closes it | none | fixed by the documentation standard (the factory facts block says `Closes #n`); seen 2026-12-15: merging PRs 25 and 26 closed issues 23 and 24 |
| T14 | The client's CI requires formatted code (`pnpm fmt`), but the agent may run only the test and build commands. Ticket 2's plan and review say the formatting is unchecked | a trusted factory step formats the agent's changes with `stack.formatCommand` (owner's decision: the agent gets no new permission) | fixed offline (trusted format step), not yet seen on GitHub |
| T15 | An approval label added to the ticket, not the pull request, does nothing: the run is skipped with no message (run 49397396578, Claude's mistake). Onboarding did not say where to add it | label moved to the pull request | onboarding now says "to the pull request" |
| T16 | Each commit the factory pushed to the pull request left a `factory` run and a `PR Tests` run marked failed, with actor `github-actions[bot]` and no jobs; GitHub says the run "required approval but was not approved before it expired" (run 49398479901). Nothing ran, but the Actions list reads as broken. `docs/workflow.md` says such pushes start no workflow | none | docs corrected on branch live-board: such pushes run no job, but GitHub lists an expired run with no jobs (seen again on 2026-12-15, run 49652115747) |
| T17 | Local runs: `factory install` does not create the `factory:local` label, so the first `run` stopped before any agent with `Could not add the label factory:local to #19` | label created by hand | open: the installer or onboarding should create it, like the other factory labels |
| T18 | Local runs: with `agents: []` there is no model setting, so the member's Claude Code default model ran every stage (issue 19 reported 2.93 USD of licence usage, about 20 times the Haiku tickets) | none | open: add a local model setting (for example `localModel` or `run --model`) |
| T19 | Local runs open the pull request as the member, so the member cannot approve it as code owner ("Can not approve your own pull request"); a locally run change needs a second code owner | code-owner review lifted for the merge (exception below) | open: document in onboarding next to T7 |
| T20 | Documentation standard on a real change (issue 23): the spec's title line was `# <title>` without `(<id>, #<issue>)`, because the intake skill asked only for `# <title>` | none | fixed on branch live-board (46b816e): the skill asks for `# <title> (<id>, #<issue>)` |
| T21 | Live board on a local-only repository: the stage rows and the typical stage times come from CI runs, and here every CI run is only the ~30 s check of a local commit, so a row's time and the median say little about the agent's real work. The local time shows only while the progress file is kept (24 h) | none | fixed on branch live-board (d3b8420, a1d59cd, 3cc09fd): a CI run that only checked a local commit is not agent time and not in the medians; the row reads "done locally" (the local time shows while the progress file is kept) |
| T22 | Live board: for about 20 s after a local run pushes, before CI starts, the change shows "waiting for a local run" although the local run is done | none | fixed on branch live-board (dad79f9, 716d688): a `done` record under 5 minutes old and newer than the last run shows CI about to check |
| T23 | T8 again: after the factory bot's last push, PRs 25 and 26 had no `test` check, so they could not merge until closed and reopened | closed and reopened by hand | open (T8) |

Exceptions (owner's choice): code-owner review was off on 2026-12-14 from 15:14:23 to 15:14:29 UTC to merge PR 10, from 16:45:17 to 16:45:24 UTC to merge PR 12 (the T9 fix), from 17:50:04 to 17:50:10 UTC to merge PR 13 (the T12 fix), from 21:26:09 to 21:26:17 UTC to merge PR 14 (the setup fixes), on 2026-12-15 from 13:21:00 to 13:21:08 UTC to merge PR 18 (local runs, no AI credential in GitHub), from 14:08:49 to 14:08:58 UTC to merge PR 20 (issue 19, the first local-run change; T19), from 15:09:29 to 15:09:37 UTC to merge PR 21 (localModel and the T17/T18 fixes), from 21:01:26 to 21:01:33 UTC to merge PR 22 (factory update: documentation standard and live board), from 21:24:21 to 21:24:35 UTC to merge PRs 25 and 26 (issues 23 and 24; T19), and on 2026-12-16 from 16:28:11 to 16:28:20 UTC to merge PR 31 (issue 30; T19) and from 16:55:33 to 16:55:41 UTC to merge PR 33 (issue 32; T19). All done by Claude on the owner's standing instruction for the trial repositories.

## Ticket 1: issue 9, health check endpoint

| Stage | What happened |
|---|---|
| First run | failed before the agent (T6), run 49318405037 |
| Spec | run 49319127776, PR 11, 8 criteria, stopped at spec approval, cost 0.022981 USD |
| Plan | run 49320429242: plan written and its comment posted at 15:22 (2 tasks, all 8 criteria mapped, cost 0.053942 USD total), then the agent kept the run alive waiting to re-check the PR ("Next check is in about 30 minutes") until the 30-minute timeout killed it (T9). The plan evidence was still persisted; the run is marked failed |
| Build and verify | run 49339433953, 16:47:53 to 16:53:18 UTC: one commit (`worker/index.ts`, `worker/test/health.spec.ts`), trusted tests and typecheck passed (279 tests), review and security notes written, stopped at deploy approval. Total cost 0.104156 USD. Both agent runs exited on their own (T9 fix) |
| Deploy | run 49340917031: label approval accepted, `pre-deploy` recorded (reviewer APPROVE, using the changed-files list, so D12 is seen fixed), tests rerun, then the deploy command failed (T12). Total cost 0.110212 USD |
| Re-verify after the factory update | run 49352717615, trusted tests passed, back to deploy approval |
| Deploy | run 49353391529: sandbox deploy (`wrangler deploy --dry-run`) succeeded, `deploy.json` success, commit b6b292d. Total cost 0.143095 USD |
| Merge | closing and reopening PR 11 by hand started the app's checks (T8 workaround (a)); `test`, coverage jobs green, including the formatter check on the agent's code. Code-owner approval was submitted by Claude from the owner's account on the owner's instruction, so no person read the code. Merged as ba9a0ea with protection unchanged |

## Ticket 2: issue 15, file sizes for empty and one-byte pastes

Run after the factory update with the setup fixes (PR 14, merged as 8fc66dc; the app's checks passed on it). The installer added its own block to `.prettierignore`; the hand-made entries were already there, so this run does not show the block alone is enough (T1).

| Stage | What happened |
|---|---|
| Spec | run 49396890381 passed the new installed-commands check (T6), PR 16, 6 criteria, cost 0.014441 USD |
| Plan | run 49397619413, 2 tasks, format check marked unverified (T14), exited on its own, total 0.026183 USD |
| Build and verify | run 49398154271: `formatSize` changed by two lines plus a new spec file, 283 tests and typecheck passed, review and security notes without blocking findings, total 0.054783 USD |
| Deploy | run 49399023789: `pre-deploy` APPROVE with no hold over files already on the default branch (D12), trusted tests rerun, sandbox deploy succeeded on the first try, total 0.061828 USD. Notices say the agent stage's `test-output.txt` and `test-result.json` were not persisted, which is intended |
| Merge | closing and reopening PR 16 started the app's checks; `test` and the coverage jobs passed, including the formatter check on the agent's code (T14). Approved by Claude from the owner's account on the owner's instruction, so no person reviewed it there. Merged as f339def with protection unchanged; issue 15 stayed open (T13) |

## Tickets 3 and 4: issues 23 and 24 at the same time, local runs on Sonnet (2026-12-15)

Factory updated from branch `live-board` (PR 22, merged as f934053; `localModel: claude-sonnet-5-5`). Both tickets written with the new ticket form's sections. Every agent stage ran with `node .factory/factory.mjs run` on the owner's Claude Code login (2.1.319); labels added and PRs merged by Claude on the owner's standing instruction.

| Stage | What happened |
|---|---|
| Spec | both runs started 20 s apart; the terminal showed the agent's lines (`  › …`); PRs 25 and 26 opened with titles `<title> (issue-23)` and `<title> (issue-24)` and bodies led by the factory facts block, then Why / What changed / How verified / Risk and rollback / Out of scope; spec headings complete; spec title without the id (T20) |
| Plan | both runs at once; the status server showed both as `agent-local` with live lines; CI stamped each and stopped at plan approval |
| Build | both at once; CI's trusted tests (`npm run test:factory && npm run typecheck`) exit 0 for both |
| Verify | both at once; `evidence verify` complete; the PR descriptions were rewritten from the verify `pr.md` (facts: issue 23 `+22 −14 in 2 files`, tests exit 0) |
| Deploy | label approval; trusted sandbox deploy (`npm run build`) succeeded for both (`deploy.json` exit 0) |
| Merge | no `test` check after the bot push (T23); closed and reopened; checks passed; merged as f51bd25 and a63c854; issues 23 and 24 closed by `Closes #n` |
| Cost | `cost.json`: issue 23 0.96297 USD, issue 24 0.75314 USD (licence usage reported by the CLI, Sonnet 5.5) |

## Ticket 5: issue 30, watched on the live board (2026-12-16)

Run at the owner's request to watch the live board card in the Claude Code tab. Every agent stage ran locally (`claude-sonnet-5-5`); labels added and the PR merged by Claude on the owner's instruction. Spec → plan (2 tasks) → build (test first, then the PB unit; CI's trusted tests exit 0 in 17.6 s) → verify (`evidence verify` complete) → label deploy approval → sandbox deploy (`deploy.json` exit 0). No `test` check after the bot's push (T23): closed and reopened, checks passed, merged as 72118d4; issue 30 closed. `cost.json` 1.109137 USD (licence). What the card showed is for the owner to record in `acceptance/status-app.md`.

## Ticket 6: issue 32, watched on the chips card (2026-12-16)

Run at the owner's request to watch the developer chips card (`factory_in_flight`). Local stages on `claude-sonnet-5-5`; labels and merge by Claude on the owner's instruction. The first spec approval was added 21 s before CI stamped the spec, so it was stale by design and the plan did not start; removing and re-adding the label started it. Plan → build (CI trusted tests exit 0) → verify → label deploy approval → sandbox deploy (exit 0). Closed and reopened for the `test` check (T23), merged as 640e4a7; issue 32 closed. `cost.json` 0.929307 USD (licence).
