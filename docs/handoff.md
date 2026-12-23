# Handoff: adaptive software factory

Written 2026-12-19 for a new session that knows nothing about this work. It describes the code on `main` as of commit d8b77d7.

This page is the overview. Where it and a detailed document disagree, trust the code first, then `docs/status.md` and the master plan (`docs/superpowers/plans/2026-12-13-close-decisions-and-real-system-checks.md`, called "the plan" below).

**Contents:** [Short version](#1-the-short-version) · [What we are building](#2-what-we-are-building-and-why) · [How it works](#3-how-a-change-moves-through-the-factory) · [What is completed](#4-what-is-completed) · [What is proven](#5-what-is-proven-and-how) · [What is pending](#6-what-is-pending) · [Decisions](#7-decisions-already-made) · [Rules for working here](#8-rules-for-working-here) · [Repositories and branches](#9-repositories-and-branches) · [Only on the owner's computer](#10-what-exists-only-on-the-owners-computer) · [Working on the code](#11-working-on-the-code) · [Where to read more](#12-where-to-read-more)

## 1. The short version

- **What:** a delivery pipeline that is installed into a client's GitHub repository. A person writes a ticket. An AI agent writes the spec, the plan, the code and the checks. People approve the steps that matter. The workflow tests and deploys.
- **Where it stands:** Phase 1 is built and works on real GitHub with Claude Code. In the last trial (2026-12-18 to 19), four tickets went from ticket to merge with the agent running in GitHub Actions. No client uses it yet.
- **What is next:** Jira tickets are partly built on `main`: the owner approved the design on 2026-12-19 and batches 1 and 2 of 3 are merged into `main` (factory PR 4, 2026-12-19); batch 3 is next (section 6).
- **Biggest limits:** Copilot has never run against the real service (no licence). The generated workflow is close to GitHub's size limit. Phases 2 and 3 are not started.

## 2. What we are building, and why

The owner is an independent consultant who builds and deploys software in clients' workspaces. They want one reusable factory, not a new setup for every client.

"Adaptive" means two things:

1. **Per client:** one file, `factory.yaml`, fits the factory to the client's commands, agent, sign-in, reviewers, risky paths and deploy target. No forks.
2. **Over time:** the factory should improve from one client to the next, with every improvement tested before it ships. This is Phase 2 and is not built.

The main constraint: **nothing passes through the consultant's systems.** The factory runs in the client's repository and CI, with the client's credentials. A hosted central service was considered and rejected.

| Phase | Content | State |
|---|---|---|
| 1 | The pipeline on GitHub with Claude Code, one deploy adapter, evidence, installer | built, proven on trial repositories |
| 1b | Other agents: Copilot and Cursor | Copilot built but tested only against stand-ins; Cursor deferred. OpenCode was added later, then removed |
| 2 | The "lab": a fixed set of test tasks, an evaluation runner, an improvement agent, a release gate | not started |
| 3 | More code hosts and deploy adapters, opt-in metrics, reporting across clients | not started |

Much was added to Phase 1 beyond the first design: local runs, the status app, the documentation standard, the AI reviewer, the trusted format step and the ten "workflow gaps" (section 4).

## 3. How a change moves through the factory

One ticket is one branch (`factory/<change-id>`, for example `factory/issue-12`), one pull request and one evidence folder (`factory-evidence/<change-id>/`).

| Step | Who | What happens |
|---|---|---|
| 1. Ticket | person | opens an issue and adds the label `factory` |
| 2. Spec | agent | writes `spec.md`; the workflow opens the pull request |
| 3. Approve spec | person | adds `factory:spec-approved` to the **pull request** |
| 4. Plan | agent | writes `plan.md` |
| 5. Approve plan | person | adds `factory:plan-approved` |
| 6. Build | agent | writes code and tests; the workflow runs the tests itself |
| 7. Verify | agent | checks its work; the workflow tests again and records which code was verified |
| 8. AI review (on by default with Claude Code; `aiReview.enabled`) | reviewer agent | comments on the pull request; the builder fixes; repeats until nothing serious is open and people have answered every decision |
| 9. Review (high risk only) | named person | approves the pull request on GitHub |
| 10. Approve deploy | person | approves the GitHub environment, or adds `factory:deploy-approved` |
| 11. Deploy | workflow | deploys the verified code to staging or a sandbox, **before** merge |
| 12. Merge | person | merges; `Closes #n` closes the ticket |

**Risk tiers** (from paths and labels; the agent can raise a tier, never lower it):

| Tier | Approvals needed |
|---|---|
| low | spec; it does not deploy |
| medium (default) | spec, plan, deploy |
| high | spec, plan, a named reviewer, deploy |

**Commands** in a pull-request comment: `/factory` (run the stage again), `/factory revise` (redraft the spec or plan), `/factory fix` (fix after verification), `/factory update` (merge the default branch in), `/decide <id> <answer>` (answer an AI reviewer's decision; in the decision's thread, `/decide <answer>`; never a plain reply, never edited), `/dismiss <id> <reason>` (close one AI reviewer finding; a person with write access, one finding per comment). With a CI agent a `/dismiss` run only records the dismissal and ends; `/factory` lets the change go on.

**Two ways to run the agent:**

- **CI agent:** in GitHub Actions, with a secret stored in the repository.
- **Local run:** `node .factory/factory.mjs run <id>` (or `run --issue 12`) on a member's computer with their own login. CI still runs the tests, records and deploys, without an AI credential. `agents: []` means there is no CI agent at all.

**The trust model, which every change must respect:** the agent is untrusted. It writes files on its own branch and nothing else. Trusted shell code (`src/ci/script.ts`) and the factory CLI, both taken from the **default branch**, do everything on GitHub: comments, records, tests, gates, deploy. If the agent touches a protected file, the branch is rewound and the run fails. Ticket text is passed as data, never as instructions. Full text: `docs/workflow.md`.

**The second look and the trust model (round 2, 2026-12-20).** With `aiReview.secondLook.enabled` the second look runs with the reviewer's allowance, unchanged, inside the reviewer's bracket: no new tool, file or command. It writes only `factory-work/review/data/second-look.json`. Trusted code picks the candidates (new high and medium findings of that round, no factory-computed finding, none with a `criterion`, at most 20) and applies the verdicts (`src/review/second-look.ts`, `review record --second-look`). A verdict file that is missing, unreadable or in the wrong shape changes nothing: every finding stands. The second look's cost is recorded after the tamper check, because `cost record` writes into the work tree and the tamper check compares that tree. A closed-by-reply low and a level setting are rules of trusted code too; the agents cannot set either.

## 4. What is completed

Everything here is merged into `main`.

| Piece | What it gives | Design or guide |
|---|---|---|
| Core pipeline | stages, gates, risk tiers, evidence, checkpoints, deploy, installer | `docs/workflow.md`, spec 2026-12-09 |
| Sign-in choices and deploy approval | API key, licence, OpenRouter or a compatible endpoint; approval by environment or label | `docs/onboarding.md`, spec 2026-12-10 |
| Local runs | the agent on a member's own login, no AI secret in GitHub | `docs/onboarding.md`, "Local runs" |
| Status app and live board | read-only cards, seen in the Claude Code tab of the desktop app: what is in flight, what waits for whom, waits at each approval, extra agent runs | `docs/status-app.md` |
| Documentation standard | fixed headings for tickets, specs and pull requests; the factory adds measured facts; optional required Jira id | `docs/onboarding.md`, spec 2026-12-15 |
| AI reviewer | a read-only reviewer that can also run the app and take screenshots; on by default when the harness is Claude Code, off with Copilot (owner, 2026-12-19); Claude Code only. Hardening (2026-12-20, merged, factory PR 9): unreadable findings and unchecked acceptance criteria keep a round from green | specs 2026-12-16 and 2026-12-20 |
| AI reviewer, round 2 (2026-12-20, same branch, not merged) | a low the builder replied to is closed by the reply; the reviewer's model for each review level; an optional second look, off by default. Tested offline only | `docs/superpowers/specs/2026-12-20-ai-reviewer-round2-design.md` |
| Trusted format step | `stack.formatCommand` runs the client's formatter without giving the agent new rights | spec 2026-12-16 |
| Workflow gaps 1 to 10 | features split over several pull requests, the `/factory` commands, changed tickets, automatic updates from the default branch, flaky-test and baseline records | spec 2026-12-17 |
| CI agent trial fixes | one queue per change; `pre-deploy` recorded before the approval; retries after a lost connection; newer Playwright; clearer failure comments | top of the plan |

### What the last trial showed

Four tickets on the trial repository, agent in GitHub Actions on Sonnet 5.5, all deployed to the sandbox and merged. Recorded cost 6.35 USD in total, plus about 0.35 USD estimated for failed runs. The main problems it found, all fixed:

- Two runs on one pull request undid each other's commits. Now each change has one queue.
- With "dismiss stale approvals" on, the deploy job's own commit cancelled the reviewer's approval. The check is now recorded at verify.
- Browser checks failed on GitHub's new Ubuntu version.
- A lost connection could cost a whole build.

Details: `acceptance/ci-agent-trial.md`.

## 5. What is proven, and how

Keep these three levels apart. Never describe the second as the first.

| Level | What |
|---|---|
| **Seen on real GitHub** | Claude Code with an API key, ticket to sandbox deploy and merge, in all the main paths; local runs; the AI review loop with decisions, a screenshot and the override label; the format step; multi-part features; high-risk approval; one queue per change; the GitHub environment approval (once, on `factory-acceptance-env`); the weekly health job (started by GitHub once) |
| **Tested offline only** (against stand-ins for GitHub and the agent) | retries after a lost connection; the second deploy job that ends quietly; the early-failure comment; the "browser checks did not run" line; the corrected fix reply; the note that the AI review was overridden; `pre-deploy` at verify **with "dismiss stale approvals" on**; the Jira id requirement; a few smaller fixes listed under "Open defects" in `docs/status.md` |
| **Tested offline only** (AI reviewer hardening, 2026-12-20, merged) | dropped findings failing closed (`findings-dropped`); carried findings held to their record and `fixed` needing changed code; a verdict per acceptance criterion (`criteria-unverified`, `criteria-unmet`); evidence and outcome fields on findings; the criteria table in the posted review; the wait for a person when only the reviewer's own output holds a round back; the new skill text, never run with a real reviewer |
| **Tested offline only** (`/dismiss`, 2026-12-20, not merged) | a person's `/dismiss <id> <reason>` closing one finding: the permission check, the unedited and newer-than-the-finding rules, one answer per comment, the record, the later rounds, the posted notes, a `/dismiss` run with a CI agent and in local mode, the status app |
| **Tested offline; partly seen on GitHub** (AI reviewer round 3, 2026-12-21, merged) | the four factory findings opened and closed by trusted code from the round's facts; only `/decide` answering a decision, the notes and `decideReadTo`; an edited `/decide`, `/factory revise` or `/factory fix` refused; `levelByTier`; the known-bug set and its runner with a fake reviewer. Partly seen on GitHub 2026-12-21 (trial PRs 93, 96): `/decide` as an issue comment, unknown id, edited `/decide`, no repeated notes, edited `/factory fix`, the app-does-not-start finding; `levelByTier` partly; the rest not run (`acceptance/ai-review.md`). The known-bug set: its API-key pilot and full pass ran on 2026-12-21 (confirmed 20 of 20 found, no high or medium false alarm; `acceptance/review-bench-results.md`) |
| **Tested offline only** (AI reviewer round 2, 2026-12-20, merged) | a reply closing a low; the reviewer unable to keep it open; the level and the model for each level; the second look (candidates, verdicts that fail closed, the cost after the tamper check, the second look in a local run). No real reviewer, second look or `/dismiss` has run on GitHub or with a paid agent; stubs only |
| **Never run for real** | Copilot with any sign-in; Claude Code with a licence in CI past the spec stage; Claude Code through OpenRouter past the early stages; any client's repository |

Last test results for this code (2026-12-19, after factory PRs 3, 4 and 5 merged): main suite 2081 passed and 1 skipped, types clean, run as a non-root user on the Jira branch with PR 3 merged in (the commit PR 4 merged); factory CI green on that commit, main suite and all four pipeline shards. PR 5 changed docs only.

## 6. What is pending

### Waiting for the owner

1. **Jira: the status app row is the only Jira row left that a Free site can show.** Batches 1 to 3 are merged (factory PRs 4 and 7). The real-site run on `aveshmishra123.atlassian.net` passed every no-agent row it could run and every agent row except the status app row, with the CI agent on the API key (2026-12-20). The licence (local) run passed on 2026-12-21 on the owner's Windows machine (KAN-12, trial PR 88), with gaps (`acceptance/jira.md`). Still open: the status app row, and the rows a Free site cannot show (project permissions, issue security, service account, paid rate limits). The trial repository's goshujin rule needs an approving review and the owner is the only writer, so each trial merge needs the owner to lift "Do not allow bypassing" or a second code owner. Rulings: Jira Cloud only; only a GitHub person's dispatch starts a run for now; comments and a link, no status moves; GitHub issues still start changes; any Jira Cloud plan, tested on a Free site (design, "Owner rulings").
2. **The trial repository's CI agent** was on again from trial PR 72 (2026-12-20: claude-code with `ANTHROPIC_API_KEY`, Sonnet 5.5) for the Jira agent rows and the threads that follow. It is off again since 2026-12-21 (trial PR 100, `agents: []`).
3. **The trial repository:** keep it or not. It is public.
4. **A Copilot licence,** needed for every Copilot test (`acceptance/phase1b.md`).
5. **Batch B, still to do (2026-12-20):** your private repository `factory-bench` and a low-limit key (Tasks 9 and 10); merge of PR 8 and PR 9 before Phases 3 and 4. Copilot parts of batch B wait until Claude works. `clientCi` was removed (factory PR 44); `ci.enabled` stays, and rows R1 to R7 of `acceptance/cloud-local.md` replace C1 to C14.

6. **The front door design (2026-12-21):** the design `docs/superpowers/specs/2026-12-21-front-door-design.md` is approved (2026-12-21). This repository may publish releases (owner, 2026-12-21); a client still needs the owner's written permission. Nothing is open for the owner here. See "Front door" below.

### Any project by configuration alone (2026-12-22)

The owner wants to place the factory in another project, change only settings, and have it run. `factory install` now looks at the project, writes the matching commands and says what to check; `stack.tools` sets language versions; `factory settings` and `docs/settings.md` list every setting in one place. Python, Go, Rust, Java and .NET were seen on GitHub's runner (`acceptance/portability.md`). Design and plan: `docs/superpowers/plans/2026-12-22-any-project-by-config.md`. Merged as factory PR 27. One `model` line for every agent, with a stop when a model needs a newer Claude Code, is built (plan `docs/superpowers/plans/2026-12-22-one-model-setting.md`; merged, factory PR 29, 2026-12-22). A real ticket ran on the Python project `factory-trial-python` from label to merge on 2026-12-22.

### Front door: hide the factory's complexity (2026-12-21, batches 1 to 5 merged)

The owner wants the factory easy to adopt, with its complexity hidden, and chose "commands plus an AI assistant": `factory setup`, `check`, `settings`, `update`, and an assistant on top that can prepare pull requests but never approves, merges or changes GitHub settings. Design: `docs/superpowers/specs/2026-12-21-front-door-design.md`, reviewed twice by Opus. The owner approved it on 2026-12-21. Batch 1 (plan `docs/superpowers/plans/2026-12-21-front-door-foundation.md`) is merged as factory PR 28 (2026-12-22). It makes the CI model a run-time setting for Claude Code, lists each run's stage and model in `cost.json`, applies a changed `advisor.model`, makes `factory install --target <dir>` enough for a re-install, ships reviewed action SHAs, and gives one package file that can install. Not seen on real GitHub: rows FD1 to FD5 in `acceptance/front-door.md`. Batch 2 (releases and `factory check`), plan `docs/superpowers/plans/2026-12-22-front-door-check-and-releases.md`, is merged as factory PR 34. The first release is 1.3.0 (2026-12-23). The tag was pushed from the owner's computer: a cloud session's GitHub access refuses tags. It builds on `factory settings --remote` from factory PR 27. A rule for `v*` tags (only repository admins) and immutable releases are on since 2026-12-23: anyone who can push a tag could otherwise publish a package. Batch 3 (`factory update` with `--open-changes`, `factory settings set` and `unset`, version 1.2.0), plan `docs/superpowers/plans/2026-12-22-front-door-update-and-set.md`, is merged as factory PR 40. It was tested offline only, with stand-ins for GitHub and with projects installed by the real 1.0.0 and 1.1.0 code; the rows FU1 to FU6 in `acceptance/front-door.md` are not run. Batch 4 (`factory setup`, version 1.3.0), plan `docs/superpowers/plans/2026-12-22-front-door-setup.md`, is merged as factory PR 43 (2026-12-23). It was tested offline only, with a stand-in `gh` and a local repository; it has never run against real GitHub, and the rows FS1 to FS5 in `acceptance/front-door.md` are not run. The whole branch was reviewed, and a fresh agent set up a sample project from the README's first page alone (offline, with the stand-in `gh`); their findings are fixed. Still to do from its Task 5: the whole suite and the Windows job on GitHub. Batch 5 (the assistant, version 1.4.0), plan `docs/superpowers/plans/2026-12-23-front-door-assistant.md`, is merged (factory PR 45, 2026-12-23). Its limits were checked with the real Claude Code 2.1.356 on Linux against a stand-in for the model (`node scripts/assistant-limits.mjs`, `acceptance/assistant.md`). With a real model on real GitHub (2026-12-23, Sonnet 5.6, licence sign-in, Linux) rows FA2 to FA5 passed; FA6 (Windows) passed on 2026-12-23 with published 1.4.0 and a licence sign-in (trial pull request 159, closed unmerged). FA1 (API key: no credit) is not run; macOS, the oldest allowed version 2.1.248 and the terminal part of the check script on Windows were not seen (`acceptance/assistant.md`). 1.4.0 is released. The design asked for FA1, FA3, FA4 and FA5 to pass first, or for the owner to accept the gap in words. The owner accepted on 2026-12-23 (decision card "Merge, then release 1.4.0") that 1.4.0 is released with row FA1 (API key: no credit) open and named as open; FA6 (Windows) was open then too; it passed after the release, on 2026-12-23.

Two older weaknesses seen while building (trusted commands after the reviewer in the second look, and after the baseline tests, ran from a copy that untrusted code could have changed) are fixed (factory PR 37, 2026-12-22, `docs/decisions.md`; real runs: `acceptance/trusted-copy.md`). Left open: a process that outlives its run could still swap a file between the check and its use; only another user account for untrusted code closes that. Note for the next change of `src/ci/script.ts`: one test config rendered with the prelude inline is only a few hundred bytes under the 500,000-byte limit; comment lines are left out of it already, so only commands, output texts and indentation free space (the shipped form is about 220 KB).

### When everything works: update the docs

Once every open real-GitHub row is run (or written down as not testable), the licence and API-key paths are both proven, billing and secrets are settled, and the open factory pull requests are merged or closed, bring all the factory docs up to date with what was actually built and seen: `README.md`, onboarding (with the Windows set-up notes), status, this handoff, the CLI and workflow pages, the config reference, and the cloud and AI reviewer docs. Asked by the owner on 2026-12-21. Steps and the full list: the master plan, "Reminder: bring the factory docs up to date once everything works".

### Later: a new repository and the name zenith-forge

Asked by the owner on 2026-12-22: once the other work is closed, create a new factory repository, rename the factory to zenith-forge, and rename every bot and tag to match (every part is called `zforge`, such as `zforge-bot` and `zforge:spec-approved`). Nothing is created or renamed yet. It comes before the docs update above and before a first client, and release 1.1.0 does not wait for it. What carries the old name, what breaks in a project that has the factory, the steps and the questions for the owner: the master plan, "To do later: a new repository and the name zenith-forge". Design and plan written and approved on 2026-12-23 (the present repository is renamed, no new one); the work has started: `docs/superpowers/specs/2026-12-23-zenith-forge-rename-design.md`.

### Found in the licence run (2026-12-21, not fixed yet)

- **Windows local runs.** The factory needs these set-up steps from the member today (`docs/onboarding.md`, "On Windows"). Fix ideas: find Git's `sh.exe` on win32 or stop at preflight with "sh not found"; set `MSYS_NO_PATHCONV=1` for the harness and for the minimal environment of `sh` commands; name CRLF in the "factory changed" refusal, or ship `.gitattributes` with `eol=lf` for `.factory/**` and `factory.yaml`; refuse early, with a plain message, when the checkout is on `factory/<id>`. Fixed in code (factory PR 35); `acceptance/windows-check.mjs` passed on the owner's Windows PC on 2026-12-22 with a dummy app, for stopping the app and removing the run folder only. Timeouts and Ctrl-C have unit tests on Linux with fakes and were not run on a real PC; a real AI review with this version was not seen either. What is fixed: stopping the app after an AI review (the started process and its descendants, and processes made since the start that name the run folder or listen on the ready port, and their descendants, all found in the process list by creation time and killed one pid at a time; `taskkill /T` only when the list cannot be read, because on the owner's PC the app was in a second tree whose parent was already gone); timeouts and Ctrl-C (`taskkill /T /F` in place of the process-group kill; accepted risk: `/T` ignores creation times, so it can also kill an unrelated process whose dead parent's pid was reused by the tree); removing the run folder (a removal that does not follow links, then `git worktree remove` for that one record, never `git worktree prune`; git itself removes no files on Windows). Not fixed: a process left behind by `aiReview.e2e.command`, the install or the agent after it ends normally, when it neither names the run folder nor holds the ready port; an app process that names neither is not found.
- **No "spec ready" Jira notice after a local draft-spec.** The local run posts no `factory:spec-ready` marker on the pull request, so the Jira report finds nothing due. CI mode posts it.
- **Set-up findings stayed open: already fixed on main (SC1, factory PR 9 at 20d6b30).** The trial ran an older install (goshujin 6310d8f, from factory PR 11 at db92e39) that held `e2e-install-failed` and `e2e-port-in-use` open like any carried finding. Re-tested 2026-12-22 with main installed (trial PR 122): `e2e-port-in-use` was closed by trusted code in round 2. The app the review started was still running after the command ended on Windows (a fix is in the code, "Windows local runs" above; not yet re-tested there).

### Found while fitting the install into real repositories (2026-12-21)

The install now works with a project's own `.github` files (`docs/decisions.md`, 2026-12-21; plan `docs/superpowers/plans/2026-12-21-github-files.md`; merged, factory PR 24, 2026-12-22). Open:

- **Linked agent files (built 2026-12-22, `docs/decisions.md`):** 13 of 54 sampled public repositories keep `CLAUDE.md`, `AGENTS.md` or `.claude/skills` as a link, and the install stopped there. It now follows links between protected agent files: 12 of the 13 install; cal.com (skills in the unprotected `agents/skills`) stops with a message that says what to do. Not seen yet: a whole factory change in a repository with links.
- **Seen on the trial repository (2026-12-22):** a Conventional Commits title and the `## Project template` section (trial PR 126); Dependabot leaving `factory.yml` out with `exclude-paths` (PR 89 closed by Dependabot itself, PR 125 without the file).
- **Not seen on real GitHub:** a project whose own title check judges the factory's title.
- **Clients install again** to get this (the shared setup script changed).

### Before a first client

- Claude Code licence and terms: reviewed 2026-12-19. Follow "Claude Code terms" in `docs/onboarding.md` (the repository owner's own credential pays; no reselling). Re-read Anthropic's page before each install.
- A second code owner: one person cannot merge their own factory update or approve a change they ran themselves.
- The GitHub Actions are pinned to the reviewed SHAs of `core/action-pins.json` by default. Own pins are optional (`docs/onboarding.md`, "Action pins").
- Follow the prerequisites in `docs/onboarding.md`, among them: only ephemeral runners, and the setting "Allow GitHub Actions to create and approve pull requests".
- Confirm the `@modelcontextprotocol/ext-apps` licence before giving a client the status app (`docs/third-party.md`).

### Parked on purpose

- **Lessons** (the agent writes one lesson per change, later agents read it). Built on the separate branch `lessons`, not merged. The owner parked it on 2026-12-19: ticket text could influence later agents, and the trial showed no need. Look again when a client project shows the same mistake twice. Reasons and steps before merging: item 6 of the plan.
- **Cursor** support, a fallback to a second agent, and a required second approver.

### Known small issues

- **Workflow size.** With everything on, the generated workflow is about 199 KB (it was about 460 KB until the trusted steps' shared shell code moved to `.factory/prelude.sh`, which each step loads only when its sha256 matches). Our limit is 460,000 bytes, checked by a test; GitHub's is 500 KB. Do not raise our limit.
- With "dismiss stale approvals" on, a merge needs one more approval after the deploy.
- The client's own CI does not start on the factory's pushes. Close and reopen the pull request to start it (a GitHub limit).
- **`README.md` is behind.** It still says the AI reviewer has not been seen on a real repository, that running on your own machine is not built, and that the weekly health job never started. All three are out of date. Use `docs/status.md` instead until it is corrected.
- The rest are listed under "Parked, all small" at the top of the plan.

### Not yet seen on real GitHub

A real reviewer run, a second look and a `/dismiss` with a paid agent or on GitHub, and everything of round 3 (the factory findings, `/decide`-only answers and their notes, `levelByTier`; only the free comment-time check was seen, and the known-bug set ran with a real model on the API key only), (round 2 and dismiss were tested with stubs only), a reply closing a low, and a `/dismiss` (accepted, refused, an edited comment, a person without write access), and the assumption that an unedited issue comment has `updated_at` equal to `created_at` (seen on the trial repository on 2026-12-20: unedited comment, edited comment and reaction; not checked: whether the job token can edit a person's comment), a reopened AI finding, a decision answered in a review thread, a review that restarts itself, an approval given before the AI review is green, the AI reviewer refused for another origin, `/factory` at a review pause, the AI review cards in the status app, and the rare cases listed at the end of `acceptance/ci-agent-trial.md`.

The status app has not been tried in Claude Desktop chat or VS Code. The full list is in the plan, "Pending: not yet tested on a real system", and in `docs/status.md`, "Still untested, and why".

Cloud integrations at the local level and the client's CI (`ci.enabled`) ran on the trial repository on 2026-12-21 (`acceptance/cloud-local.md`). A licence (local) run with services passed end to end the same day (E1-2 local, PR 99). C1-4 and C1-7 ran that night; the gaps they found are fixed (factory PR 25) and both rows passed on real GitHub on 2026-12-22: a local `/factory fix` round read the failed check and fixed the code, and the deploy job refused after a check turned red. Still not seen: an empty commit going green while the run waits (C1-1), required checks from a ruleset or on a private repository (C1-6). Everything that needs a real cloud account (steps E2, E3, E4, D1, P1 to P3 of the master plan) is to do later: the owner skipped it for now on 2026-12-22. It needs the first cloud and a monthly spending limit from the owner.

### Later, not designed

A production alert that opens a ticket; deploys after merge behind feature flags; Phases 2 and 3.

### AI reviewer hardening

An audit and an industry study of the AI reviewer (2026-12-19) led to batch 1 of hardening, merged as factory PR 9, first tested offline only, reviewed by Fable 5.2. The owner's decisions list (seven proposals, none approved) and the next steps that need no decision are in the master plan, "AI reviewer hardening (2026-12-20)". The owner decided on 2026-12-19 that the AI reviewer is on by default; the add-ons branch (factory PR 8) makes that change (on for Claude Code, off with Copilot), not this one. Pull request 9 is stacked on PR 8. Last results: main suite 2233 passed and 1 skipped as a non-root user, factory CI green with all four pipeline shards (commit a3069c4, 2026-12-20). No real reviewer has run with the new rules. A second Fable 5.2 audit (`docs/superpowers/specs/2026-12-20-ai-reviewer-audit-part2.md`) covered posting, the app wrappers, the status app and local runs; fixed on this branch: a decision's text is held once posted (PO1), a decision thread says how to answer (PO2 (a)), bidi and zero-width characters are removed from posted agent text and suggestions (PO6). Its ranked open list is in the design, section "Second audit (2026-12-20)"; its PO2 (b) is the owner's proposal (g) in the master plan.

The next step is `/dismiss`: a person with write access closes one finding with `/dismiss <id> <reason>`. Built on the same branch, tested offline only. Design `docs/superpowers/specs/2026-12-20-ai-reviewer-dismiss-design.md`, plan `docs/superpowers/plans/2026-12-20-ai-reviewer-dismiss.md`. The trial-repository check was run on 2026-12-20 (not checked: whether the job token can edit a person's comment). Test run 2026-12-20 on 24c9ca8 (with the newer base branch merged in), as a normal user: build and typecheck clean, main suite 2529 passed, 1 skipped. The long pipeline tests run on CI for the pull request (label `full-tests`); their result on this commit is not recorded here.

Round 2 (2026-12-20) adds three rules, on the same branch, built after `/dismiss`. Design `docs/superpowers/specs/2026-12-20-ai-reviewer-round2-design.md`, plan `docs/superpowers/plans/2026-12-20-ai-reviewer-round2.md`. Owner decisions of 2026-12-20: lows take the middle option; the reviewer model is a setting for each review level; the second look is a factory setting that is off by default. Where the owner left no comment an Opus agent decided; its decisions are in the two designs. Owner rule from 2026-12-20 for all threads: plan with Fable 5.2, build with Sonnet, review and validate with Opus.

- **A low closed by a reply.** A low that is open and has a builder reply, written after the record, is closed by the reply (`accepted`, `closedBy: 'reply'`, `closedAt` set by trusted code). It never closes a high, a medium, a decision or a factory-computed finding. The reviewer cannot reopen it or keep it open; its id is put aside, as a dismissed id is. A real defect behind a low is a new medium or high with a new id. Lives in `src/review/records.ts` (`closeRepliedLows`), called by `review answers` and `review record`. The green time counts `closedAt`.
- **The reviewer model for each level.** `aiReview.level` (`low`, `balanced`, `max`) and `aiReview.levels.<level>.model`. `max` runs the two passes; `low` and `balanced` differ only in the model. The level comes from the config alone, in `src/review/level.ts`. No workflow change, so no new install. `depth: thorough` is the old name of `level: max`.
- **The second look.** `aiReview.secondLook: { enabled, level? }`, off by default. One more short run checks each new high and medium finding; a finding it does not confirm is closed (`closedBy: 'not-confirmed'`) and shown with the reason; the reviewer may reopen it once. Lives in `src/review/second-look.ts` and the `second_look` function in `src/ci/script.ts`, rendered only when it is on (turning it on needs a fresh install). The local run does the same in `src/local/run.ts`.
- **State:** built, tested offline only, never seen on real GitHub. The second look's limits (20 candidates, 600 seconds, 60 turns, 5 USD) are guesses until a first real run. `levelByTier`, SC1, the known-bug set, `/decide`-only answers and the edited-comment rule were done in round 3 (below). The builder disputing a high or medium is not built now (decided 2026-12-21, `docs/decisions.md`: the first pass showed no false alarm to dispute). Still open: `repliesNewer`, an effort value for each level (needs `src/harness/*`). An independent Opus review of the second look found nothing critical; its fixes are in the commit "AI review: second-look fixes after review" (the local second look gets no e2e log variable, the skill's comment clash is resolved, not-confirmed counts are shown in the approved comment and the summary, and the counts are honest when verdicts are missing). Test run 2026-12-20 on 24c9ca8 (with the newer base branch merged in), as a normal user: build and typecheck clean, main suite 2529 passed, 1 skipped. The long pipeline tests run on CI for the pull request (label `full-tests`); their result on this commit is not recorded here.
- **Known limits** (design, "Known limits"): a builder can answer every low with a thin reason (it is shown on the pull request); a low raised again under a new id is a new low (the five-round backstop limits a loop); a reply-only fix with something else open on unchanged code still costs one reviewer round; the second look can reject a real finding (shown with its reason, reopened once by the reviewer, `/factory fix` for a person); a failed second look is not retried; the recorded model of a local round is the member's own claim, and the second look's model of a local round is not recorded. **Text in the pull request can steer the second look:** a comment or string planted in the code can try to talk it into rejecting a real finding. What limits the harm: it is off by default; a rejected finding is never dropped, it is shown with its reason; the reviewer can reopen it once; and on the high tier a person reviews before deploy.

Round 3 (2026-12-21) on the same branch, after the owner's "go ahead" to four items. Design `docs/superpowers/specs/2026-12-21-ai-reviewer-round3-design.md`, plan `docs/superpowers/plans/2026-12-21-ai-reviewer-round3.md`. Built and tested offline; since then partly seen on real GitHub (below).

The rows for round 3 are written in `acceptance/ai-review.md`, "Round 3 (2026-12-21): rows on real GitHub" (13 rows). Round 3 rows seen on real GitHub on 2026-12-21 (trial PRs 93 and 96, install of factory main e58f2dd, API key, `claude-sonnet-5-5`): `/decide` as an issue comment naming the id (answer recorded, approved after 3 rounds), `/decide` on an unknown id (note), an edited `/decide` (note), a second run with no repeated notes, an edited `/factory fix` (comment), and the app-does-not-start finding (opened by trusted code, no longer open after the config was restored; approved after 2 rounds). Partly: `levelByTier` (only `balanced` was seen). Not run: the pending-review reply, `/decide` by a person without write access, an empty `/decide`, `reviewer-changed-files`. Seen 2026-12-22: the local round (licence, the owner's Windows PC, trial PR 122): round 1 raised `e2e-port-in-use`, round 2 closed it by trusted code; 10 of 12 rows seen (`acceptance/ai-review.md`). Seen 2026-12-21 on trial PR 103 (issue 102, KAN-16): an edited `/factory revise` is refused once (comment 7916014650) and a fresh unedited one is accepted (7916102731); 9 of 12 rows seen: also the `/decide` thread reply and the plain-reply hint (trial PR 118, issue 117, KAN-16: a plain reply started a run and got the factory hint, comment 5007018272; the `/decide` reply 5007036831 gave round 2 with `d-raw-ip` recorded and approval after 2 rounds). Follow-ups of trial PR 118: (1) round 2 still showed "DECISION NEEDED" for `d-raw-ip` (open in `bodyOnly`) while the approval comment counted it answered: a display gap, fixed offline in 8922a9c and its follow-up commit (an answered decision reads ANSWERED, open or closed; not yet seen on GitHub); (2) `decideReadTo.review` stayed at the plain reply's id: by design, `decideReadTo` is the watermark of comments that got a note, and a valid `/decide` gets no note and is re-read harmlessly (same-or-older answers for the same fingerprint are ignored; pinned by `test/review-decide-cli.test.ts`). Details: `acceptance/ai-review.md`. Two follow-ups, both answered by the code: (1) a closed factory finding is kept in `bodyOnly` of `ai-review.json` as fixed by trusted code, not in `findings` (read in the code, not seen on GitHub); (2) the low tier is reached only with `tiers.default: low` or a label rule for low; `levelByTier` with two levels in use is still unseen; follow-up: a docs note or a validate-config warning (`acceptance/ai-review.md`). The trial repository's CI agent is off again since 2026-12-21 (trial PR 100, `agents: []`). Rows and texts: `acceptance/ai-review.md`.

- **The four factory findings (SC1).** `e2e-app-start`, `e2e-port-in-use`, `e2e-install-failed` and `reviewer-changed-files` are opened and closed by trusted code alone, from the facts of the round. Lives in `src/review/factory-findings.ts`. The ids are reserved: an entry of the reviewer under one of them is put aside. The facts come from the trusted shell (flags of `review record`) or, for a local round, from the member's `review-findings.json` (a `factory` object). Whether the app started comes from the trusted `review e2e start` output, not from a file the change's code can reach. `reviewer-changed-files` is reviewer-owed: a person's `/factory` runs the reviewer again. A call without facts opens and closes nothing, and stops when the reviewer's file holds one of the four ids.
- **Only `/decide` answers.** A plain reply in a decision's thread is not an answer. Two forms: `/decide <answer>` as a reply in the thread, or `/decide <id> <answer>` as a new comment. Never edited; by a person with write access. Lives in `readDecide` and `postDecideNotes` in `src/review/post.ts`; `review answers` posts one note for each comment that was not recorded and moves `decideReadTo` in the record. An edited `/factory revise` or `/factory fix` is refused once (`src/github/command.ts`). The rule for an edited comment: an issue comment is unedited when `updated_at` equals `created_at`; a review comment also when `updated_at` equals the `submitted_at` of its review (seen 2026-12-20: a reply sent with "Submit review" gets `updated_at` equal to the submit time). REST only.
- **Level by tier.** `aiReview.levelByTier` (`low`, `medium`, `high` to `low`, `balanced`, `max`, each optional). Lives in `reviewLevel(ai, tier)` in `src/review/level.ts`; `harness-args`, `review facts` and `review record` take `--tier`; the workflow passes it only when the setting is on, and setting or removing it (even `{}`) needs a fresh install (fingerprint part `tier-level`). The tier comes only from trusted code. The record holds the level and model, not the tier.
- **The known-bug set.** 51 small changes for a toy app (25 base, 26 hard) and a runner that scores only the reviewer, in `test/bench/review/` (`npm run bench:review:set` checks the set, `npm run bench:review` runs a pass). A paid pass needs the paid switches, one credential, a model and a ceiling (`docs/onboarding.md`, "The known-bug set"). **First real results (2026-12-21, GitHub Actions, factory PR 13, API key, `claude-sonnet-5-5`, `balanced`):** pilot (c01, c02, c05, 1 repeat) Complete, 0.24 USD, 2 of 2 bugs found, no high or medium on the clean case. Full pass (second look off, set version 3, 75 runs) Complete, 5.74 USD, median 0.075 USD, 11 turns, 17 s per run. By words 14, 13, 14 of 20 found; confirmed (Claude Opus agent as judge, 109 findings: 61 bug, 48 other-real, 0 not) 20 of 20 in every repeat (19 of 20 at or above the severity floor; c22 is found as a low) and 0 high and 0 medium false alarms on 15 clean runs. Read it plainly: the reviewer on Sonnet at the balanced level finds every seeded bug of this set and raises no false alarm on its clean cases, so the set is too easy to tell levels or models apart (a ceiling), and keyword grading runs well below the judged figure (the reviewer often gives no `line`, or quotes diff line numbers), so only confirmed figures count. The judge was one model run, not a person; the 48 other-real are mostly test-gap findings. Licence pilot (job `pilot-licence`, `CLAUDE_CODE_OAUTH_TOKEN` only, same model, level and cases): Complete, 10 turns per run, about 0.10 USD per run by the CLI's own estimate (a licence run is not billed per token), no stray files; judged 2 of 2 found, no high or medium on the clean case. Not yet run: a full pass with the licence, other levels and models, second look on. Details, tables and the faults the real runner showed: `acceptance/review-bench-results.md`.
- **Outside-the-diff cases (2026-12-21, merged, factory PR 21):** 10 more hard cases (c42 to c51: 8 with a bug, 2 clean traps) make set version 5 (51 cases, 26 hard); c51 shares its change with c47 byte for byte, c50 is the twin of c26 on its own base (its change cannot be byte-identical, the base differs). The bench keeps which model answered and its tokens per trial (`models that answered` in `summary.md`). Ceilings: `review-bench-hard` 78 USD (78 runs), `review-bench-full` 155 USD (153 runs). The free stub pass of the hard tier ended Complete (26 of 26, no result; local stub run, same-user mode, seen by the builder agent). Opus proof 2026-12-21: all 8 bugs shown real (right on app + base alone, broken by the change, fixed by fix.patch, own tests pass with the bug in), both traps clean; keyword lists of 7 keys and one spec line fixed after it. Sonnet 5.5 at `balanced` ran the version 5 pass on 2026-12-21 (run 50887856842, API key, 130 trials, 11.16 USD): confirmed 100 of 100 bug runs, no high or medium on the 30 clean runs, so it is still at the ceiling, also on the new cases; Haiku 5.5 at `low` (run 50887886022, 1.12 USD): confirmed 96 of 100 bug runs, only 2 of 20 cases differ from Sonnet, so no real difference is shown. Figures in `acceptance/review-bench-results.md`.
- **Hard tier (2026-12-21, merged, factory PR 17):** 16 hard cases (12 bugs, 4 clean traps; c26 to c41) join the same set as set version 4, with figures per tier; the old 25 cases, the app and their keys are unchanged. Built, tested offline, and the free stub pass of the hard tier ended Complete (16 of 16, no result; a local stub run without the separate account, same-user mode, seen by the builder agent on 2026-12-21). Opus proof 2026-12-21: all 12 hard bugs shown real (proof fails with the bug, passes after fix.patch, own tests pass with the bug in), all 4 clean traps found clean; old 25 cases byte-identical. First paid pass 2026-12-21 (label `review-bench-hard`, factory PR 17, run 50835517138, API key, `claude-sonnet-5-5`, `balanced`, 48 runs, 3.90 USD of 48): confirmed 12 of 12 in every repeat (by words 7, 6, 5 of 12; the keyword pre-filter ran low because findings often have no line or are filed on the PR description), no finding on the 12 clean runs, so the hard tier is also at the ceiling for this setting; it may still separate level `low` or a smaller model (not run). Judged by one Opus agent; files `/mnt/project-files/ai-reviewer-bench/hard-2026-12-21-api-key-sonnet/`, figures in `acceptance/review-bench-results.md`. Label `review-bench-full` (153 runs, ceiling 155 USD) is built, not used. Part A is built too: `validate-config` warns when `aiReview.levelByTier.low` is set but a change normally cannot get the low tier. Known and left as is: case repos show `issue-<n>` from the case number (so old repos do not change).
- **Hard tier at level `low` with `claude-haiku-5-5` (2026-12-21, run 50844432106 by hand, API key, 48 runs, 0.40 USD of 48):** confirmed 12, 12, 10 of 12 per repeat (34 of 36 runs; by words 9, 10, 8), no finding on the 12 clean runs. Both misses (c26 and c27, trial 3) are outside-the-diff cases. Sonnet got 36 of 36, so the tier separates the settings only a little (weak evidence with 3 repeats). Judged by one Opus agent; files `/mnt/project-files/ai-reviewer-bench/hard-2026-12-21-api-key-haiku-low/`, figures in `acceptance/review-bench-results.md`. Follow-up: store the run's `modelUsage` (trial files keep no model name from the run or token counts).
- **Next for the known-bug set (2026-12-21):** the Sonnet 5.6 pass is done. Sonnet 5.6 at `balanced` (run 50913773400, 16.76 USD): confirmed 100 of 100 bug runs; 7 of 30 clean runs have a high or medium finding (true, but rated too high), and it rates more side findings high (50 against 2 for Sonnet 5.5). Most of those follow the review skill's own rule (a pull-request line that names the wrong test is high), which Sonnet 5.5 mostly rated medium. Next: decide if that rule stays high, and fix four small case faults (`acceptance/review-bench-results.md`, "Next"). Later: more outside-the-diff cases and more repeats; make the matcher read the evidence's file and line (so the keyword pre-filter is useful again); cases with no single obvious defect for a third tier; a pass for each level and with second look on; a full pass with the licence. (Harder cases: built, see the line above.) Revisit the builder dispute when a harder set or real trial runs show false alarms.
- **State and limits.** Spec A7 (a file the app or e2e command writes into the repository counts as `reviewer-changed-files`; a local round's facts are the member's claim), B7 (a typo in an answer means writing it again; a note that failed to post is not posted later), C5 (the level follows the tier; a local tier can differ from CI's), D10 (seeded bugs in a toy app are easier than real ones; 20 bugs: one case is 5 points; the keyword rule can miss; the same-user limit; a run over the 1 USD share fails the pass).

### Proof of quality

A benchmark against comparable systems (2026-12-19) found the factory strong on control and weak on proof of quality. Its items are in the plan under "Next: proof of quality" (Q1 to Q5); the full write-up is linked there. On 2026-12-19 the owner asked for the must-haves to be planned and built: `docs/superpowers/plans/2026-12-20-quality-must-haves.md`. Batch A is on branch `claude/project-thread-lqex47`, not merged, built and tested offline only, not yet seen on real GitHub: a write-access check on the label that starts a run (Q4), test-integrity facts and a line per acceptance criterion checked by `evidence verify` (Q2), and a scope check in the AI reviewer. Batch B (test tickets with hidden checks (Q1), network limits, the client's CI inside the loop (Q3)): the owner approved the designs as recommended on 2026-12-20; Copilot work is later ("first build Claude, then other harnesses"). Plan: `docs/superpowers/plans/2026-12-20-quality-batch-b.md`.

- Seen on the trial repository 2026-12-20: network rows N1 to N11 of `acceptance/network-limits.md` (Opus checked each against its log). N3 (IPv6) was not tested: the runner has no IPv6 route. N8 fails as written; the working rule set is loopback open except 127.0.0.53 and 127.0.0.54. The account needs execute on `/home/runner` only. Node `fetch` ignores `HTTPS_PROXY`. N12 (real proxy) and N13 (paid) were not run. Client CI rows C1 to C14 were not run then. `clientCi` was removed (factory PR 44); `ci.enabled` stays, and rows R1 to R7 of `acceptance/cloud-local.md` replace C1 to C14.
- Built and tested offline, not merged, not seen on real GitHub: Phase 1 (Tasks 2 to 4: a `network` section of `factory.yaml`, `factory net proxy|selfcheck|report`, `network.json` as a CI-owned record; nothing in the workflow uses it yet) and Phase 2 (Tasks 5 to 8: an offline bench runner under `test/bench` with a budget wrapper, hidden-check grading, records and compare; real-model trials run only in the CI split, stub-only locally). Each part had an Opus review and fixes.
- Network limits, Tasks 13 and 14 (2026-12-21, built offline): the agent runs as `factory-agent` through its own proxy port (list: model provider, `github.com`, `api.github.com`; telemetry refused), and every limited run is reported in `network.json`, in the pull request body and in the builder's prompt; a new Claude Code install gets `network: { mode: report }`. Rows N14 to N19 of `acceptance/network-limits.md` are filled (N15 first failed in part: the port refusals were not logged); they are the real-runner check. Decisions made by the builder are in `docs/decisions.md` (2026-12-21, network limits). Task 15 (limiting the app under AI review) was built, reverted after review, and built again as a separate copy of the tree (`docs/superpowers/plans/2026-12-22-app-under-review-sandbox.md`); built offline. Rows N15 (re-run), N20 and N22 to N26 of `acceptance/network-limits.md` passed on a real runner (2026-12-22; N25 written down, no new finding); N21 failed in part first (the app could list and read the run's folder under `RUNNER_TEMP`), and passed on its re-run after the fix (422f457).
- Network limits in the workflow (Tasks 11 and 12) are built offline and security-reviewed. `enforce` limits the trusted install, test, build and format runs and (Task 13) the agent; it does NOT limit the AI-review reviewer or the deploy command. The app under review and `aiReview.e2e.command` are limited. Rows N15 (re-run), N20 and N22 to N26 of `acceptance/network-limits.md` passed on a real runner (2026-12-22; N25 written down, no new finding); N21 failed in part first (the app could list and read the run's folder under `RUNNER_TEMP`), and passed on its re-run after the fix (422f457). Real-runner rows (2026-12-21): AN3 and AN4 failed first; after fix 4f03f48 AN3 passed and AN4 is still open for the step scripts. The other rows are in `acceptance/network-limits.md`, with the exact commands. The hand-over is one `sudo find -P . -xdev ... -execdir chown -h` (no path is looked up twice); the `deps` step holds the job token (the install never gets it).
- Not built: Tasks 9 and 10 (they need the owner's private repository `factory-bench` and a low-limit key), Phases 3 and 4 (they touch `src/ci` and overlap PR 9; to be done after PR 8 and PR 9 merge), and the remainder of Task 23.
- Paid runs planned: at most 19.05 USD (all Haiku). None spent for batch B so far.

Q5 is unchanged.

Outside services (2026-12-20): a draft design answers how the agents can build and test client apps that depend on Postgres, Databricks (Lakebase, bundles) or cloud resources: `docs/superpowers/specs/2026-12-20-outside-services-design.md`. It recommends recipes now, declared local services next, and later a guarded sandbox stage with one database branch and bundle deployment per change; the agent never holds a client credential. Reviewed by Opus. Not approved, not planned, not built; it lists eleven owner decisions. The owner then asked for a general answer for any cloud service, managed database, data platform or VM: `docs/superpowers/specs/2026-12-20-cloud-environments-design.md` (2026-12-20, written and reviewed by Opus) proposes a catalog of packs with a fixed contract, an OpenTofu pack for anything else, split identities per GitHub environment, a clean-up ledger and a bootstrap module per cloud. It supersedes the first draft's scope. Widened the same day to deploy targets (App Service, Lambda, Cloud Run and others), needs by type with owner profiles per cloud, and working beside the client's own CI and CD. Then dev → QA → prod promotion (factory up to dev after merge, build once and promote by digest, client CD for QA and production). Not approved, not built; twenty-five owner decisions.

### Suggested order

1. Correct `README.md` (small).
2. Build Jira batch 3 (batches 1 and 2 merged, PR 4).
3. Decide which proposed quality items (Q1 to Q5) to design.
4. The "before a first client" list, when a client is in sight.
5. Design Phase 2 as its own project.
6. The front door, approved 2026-12-21 (see "Front door").
7. When the other open work is closed (items 4 and 5 do not hold it up): the new repository and the name zenith-forge (see "Later: a new repository and the name zenith-forge").
8. Then update the factory docs (see "When everything works: update the docs").

## 7. Decisions already made

Do not reopen these without a new reason. Each is recorded with its cost in `docs/decisions.md` or in the named document.

| Decision | Why |
|---|---|
| Install per client; no hosted service | client code stays with the client |
| OpenCode removed (2026-12-16) | its workflow had reached 495 KB of GitHub's 500 KB |
| People approve with labels and reviews on the pull request; bots never count | approvals must be human and checkable |
| Config and CLI always come from the default branch | the change under review cannot change its own judge |
| The factory deploys the branch before merge, to staging or a sandbox only | Phase 1 has no production release flow |
| The factory never rebases; it merges the default branch in | it never rewrites people's commits |
| No stacked pull requests; a feature is a parent issue with sub-issues | one ticket is one pull request |
| One queue per change (2026-12-19) | two runs undid each other |
| Evidence scrubber may hide too much (T11, won't fix) | narrowing it let real credentials through |
| Lessons parked (2026-12-19) | security risk, no proven need |
| AI reviewer on by default where the harness can run it (owner, 2026-12-19) | the owner wants every change reviewed; Copilot cannot run it, so it stays off there |

## 8. Rules for working here

From the owner. They still apply.

**Ask first**
- Merging into or pushing the factory's `main`, every time.
- Any fix that gives the agent more rights.
- Adding an approval label or review in the owner's name.

**Allowed without asking**
- Pushes, merges, labels, issues and pull requests on the **trial** repository. Restore its protection afterwards if you change it.

**Secrets and money**
- The owner stores secrets with `gh secret set`. No key goes into a chat, a file or a command line.
- Prefer a small model (Haiku) for test runs. Sonnet 5.6 is allowed on the licence and for API trials (owner, 2026-12-21: the factory's models are Sonnet 5.6 and Haiku 5.5; it was Sonnet 5.5 before). Total API spend for trials stays under 40 USD. Say the expected cost before a run. **Owner decision of 2026-12-21** ("dont worry about cost, use claude API as well as licence.. both should be tested and work properly e2e"): this lifts the 40 USD cap for the AI reviewer's first real runs and the passes of the known-bug set. Every paid pass still needs an explicit ceiling (`REVIEW_BENCH_CEILING_USD`), and the expected cost is still said before a run. Both ways of paying (the API key in CI, the licence in a local run) are to be tested end to end.

**Honesty of results**
- Record a result only if you saw it. An empty cell stays empty. "Not testable" needs a reason and is never a pass.

**Way of working**
- Design, then plan, then build, with a review of each. The owner asks for Fable 5.2 as reviewer or adviser on important work.
- Update the plan and `docs/status.md` whenever work lands.
- Write to the owner in short, simple English.

## 9. Repositories and branches

| Repository | Visibility | What it is for |
|---|---|---|
| `iAveshh/adaptive-software-factory` | private | the factory; default branch `main` |
| `iAveshh/factory-trial-pastebin` | public | the trial: a copy of a real app with branch protection and its own CI; default branch `goshujin` |
| `iAveshh/factory-acceptance-env` | public | tests of the GitHub environment approval |
| `iAveshh/factory-acceptance` | private | early acceptance runs |
| `iAveshh/factory-acceptance-opencode` | private | history only |

**State of the trial repository (2026-12-19):** CI agent off (`agents: []`), local runs on with Sonnet 5.5, AI review on, deploy approval by label, deploy is a sandbox build that publishes nothing. No factory pull request is open. The open pull requests are Dependabot's and one CI baseline. Six old trial issues are still open: 9, 15 and 19 were delivered (pull requests 11, 16 and 20 merged) and were never closed, so they can be closed; 35, 38 and 42 were not, because their pull requests (36, 39, 43) were closed without merging.

**Models (2026-12-21):** the trial repository sets `localModel: claude-sonnet-5-6` (trial PR 120, merged), so local runs there use Sonnet 5.6. The member's Claude Code must be 2.1.354 or later (`claude update`).

To try the CI agent again: put an entry back in `agents`, run the install again, and merge the result into the default branch through a reviewed pull request.

## 10. What exists only on the owner's computer

A cloud session starts from GitHub and will **not** have these. On GitHub the factory repository has `main` and the parked branch `lessons` (not merged, tip 23ba68e).

| What | Why it matters |
|---|---|
| Branches `ci-agent-trial`, `workflow-gaps`, `deployed-older`, `ai-review-design` | history behind merged work; not needed |
| Work logs in `.superpowers/sdd/` (ignored by git) | task-by-task history; some documents refer to them |
| Helper scripts for the split test run, the render hashes and the trial merges | section 11 says how to do it without them |
| The status app's entry in Claude Desktop | points at the trial repository |
| Node and `gh` in `~/.local` | the PATH line at the top of the plan is for that computer only; so is the "superpowers" skill line if the new workspace lacks the plugin |
| The owner's logins for GitHub and Claude | a cloud session needs its own access, and may not reach the trial repository |

Local runs (`factory run`) and the status app need a person's own computer.

## 11. Working on the code

TypeScript (ESM), Node 22 or later, zod, vitest, esbuild. Read `src/ci/script.ts` for the reasons behind the shell code: its comments are left out of the generated workflow.

```bash
npm ci
npm run bundle
npm run typecheck
npm test
```

`npm test` runs everything. The two slowest files were split on 2026-12-19 so vitest runs the parts in parallel; shared set-up is in `test/helpers/workflow-exec.ts` and `test/helpers/workflow-exec-pipeline.ts`. To split the run:

- **Main suite:** `npx vitest run --exclude 'test/workflow-exec-pipeline-*.test.ts'`
- **Pipeline tests** (the whole pipeline against local repositories; 10 files, about 10 CPU-minutes each): `npx vitest run test/workflow-exec-pipeline-`

Run as a normal user, not root: as root, 4 file-lock tests fail because root ignores the locks.

**CI** (`.github/workflows/ci.yml`): typecheck, bundle and the third-party check, then the main suite in two shards on every pull request push. The pipeline tests run in four shards only when the pull request touches code the generated workflow runs (all of `src/` except `src/status-app/`, `core/`, the bundle script, the package files, the vitest config or the test support files), has the `full-tests` label, is started by hand, or on the Monday run. Add the `full-tests` label to any other pull request that should run them. Tests start with GitHub's runner variables removed (`test/setup-env.ts`).

`dist/` is not in git, so run `npm run bundle` once in a fresh clone. The pipeline tests build their own copy.

**Things that surprise people**
- `test/workflow.test.ts` holds sha256 hashes of the rendered workflow: three of the reviewer-off render, and three of the reviewer-on default render without `secondLook`, committed before AI reviewer round 2 (the test marked "Taken after the /dismiss change and before AI reviewer round 2"). A round-2 change must not move any of them.
- `test/workflow.test.ts` holds sha256 hashes of the rendered workflow. A change to `src/ci/script.ts`, `src/ci/workflow.ts` or an agent adapter changes them. Check that the difference is only what you meant, then update them.
- Round 3 moved the three reviewer-on pins once (the shell no longer merges or writes the factory findings); the reviewer-off pins and the harness snapshot did not move. `test/bench/review/set/` is left out of vitest and the type check and has its own checks (`npm run bench:review:set`).
- Changing the agent's allow or deny rules also changes pinned command lines in `test/__snapshots__/`.
- A config without `aiReview.enabled` gets the AI reviewer on when its harnesses are Claude Code. A test about behaviour without the reviewer sets `aiReview: { enabled: false }` itself.
- A client repository holds its own copy of the factory. After a change, install again there to see it.
- Wide test runs at the same time on one machine can make time-based tests fail.

| Folder | What |
|---|---|
| `src/ci/` | the generated workflow: structure (`workflow.ts`) and trusted shell (`script.ts`) |
| `src/cli/` | the factory's commands |
| `src/gates/`, `src/risk/` | which stage comes next; the risk tier |
| `src/harness/` | one adapter per agent: Claude Code and Copilot |
| `src/local/` | local runs |
| `src/review/` | the AI reviewer |
| `src/status-app/` | the status cards |
| `core/skills/` | the instructions the agent follows at each stage |
| `acceptance/` | checks on real GitHub and their results |

## 12. Where to read more

Read in this order:

1. This page.
2. The plan, from its top through the table under "Next: ideas adopted" (the numbered items are there): `docs/superpowers/plans/2026-12-13-close-decisions-and-real-system-checks.md`
3. `docs/status.md`: what is built, tested and unverified.
4. `docs/workflow.md`: the workflow and trust model. Read it before touching `src/ci/`.
5. `docs/decisions.md`: decisions and their costs.

AI reviewer round 3: design `docs/superpowers/specs/2026-12-21-ai-reviewer-round3-design.md`, plan `docs/superpowers/plans/2026-12-21-ai-reviewer-round3.md`. AI reviewer hardening: design `docs/superpowers/specs/2026-12-20-ai-reviewer-hardening-design.md`, plan `docs/superpowers/plans/2026-12-20-ai-reviewer-hardening.md`, audit `docs/superpowers/specs/2026-12-20-ai-reviewer-audit.md`, second audit `docs/superpowers/specs/2026-12-20-ai-reviewer-audit-part2.md`, industry study `docs/superpowers/specs/2026-12-20-ai-reviewer-industry-research.md`. `/dismiss`: design `docs/superpowers/specs/2026-12-20-ai-reviewer-dismiss-design.md`, plan `docs/superpowers/plans/2026-12-20-ai-reviewer-dismiss.md`. Round 2: design `docs/superpowers/specs/2026-12-20-ai-reviewer-round2-design.md`, plan `docs/superpowers/plans/2026-12-20-ai-reviewer-round2.md`.

When needed: `docs/onboarding.md` (installing for a client), `docs/cli.md` (every command), `docs/superpowers/specs/` (designs), `acceptance/` (real results).

### A first message for the new session

> Read `docs/handoff.md`, then the top of the plan it names and `docs/status.md`. Tell me in short what is done and what waits for me. Do not change, merge or push anything yet. Then tell me where the Jira plan stands.
- Local services (`environments`, step E1) are built and tested against stand-ins; the real tries are rows E1-1 to E1-5 of `acceptance/cloud-local.md`. A change to `environments` needs a re-install and a committed workflow. The pipeline tests are now 10 files (`test/workflow-exec-pipeline-env.test.ts` and `test/workflow-exec-pipeline-ci.test.ts` are new). The client's CI in the loop (C1, `ci.enabled`) is built the same way: `src/checks/`, `src/ci/script.ts` (`ci`, `ci-fix`, `await-ci`), `gate --kind ci`, `docs/workflow.md` "Client CI"; the real tries are rows C1-1 to C1-7 of the runbook. Needs and profiles (E1b) are built the same way: `core/profiles/`, `factory profile add`, row E1b-1 of the runbook.
