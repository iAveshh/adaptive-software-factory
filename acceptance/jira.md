# Jira tickets acceptance runbook (task 14)

**PARTLY EXECUTED** (2026-12-20): the no-agent rows and the agent rows ran on the trial repository (factory PR 7 build; CI agent with the API key, trial PR 72). The licence (local) run of a Jira ticket passed on 2026-12-21 on the owner's Windows machine (KAN-12, trial PR 88). Still open: the status app row and the rows a Free site cannot show. Site facts were read on 2026-12-19 through the owner's signed-in browser.

How to record: write only what you observed, with the date and the plan it ran on. If a row was not run, leave it empty. If it failed, write what happened. Do not write what you expect.

## The site

- Site: the owner's Jira Cloud site (`<name>.atlassian.net`), team-managed projects only so far.
- Plan: `GET /rest/api/3/instance/license` answered `jira-software: PAID` on 2026-12-19 (a new site's trial counts as paid; the design is tested as for Free: only standard fields and endpoints).
- Link types: `Blocks` (inward "is blocked by") is there, so `blocksLinkType` stays the default.

## Set-up (owner steps marked)

1. A project for the trial, for example key `FT` (team-managed). An existing project works too.
2. **Owner:** an API token for the factory's Jira account (id.atlassian.com, Security, API tokens; at most 365 days), stored without pasting it anywhere: `gh secret set JIRA_API_TOKEN -R iAveshh/factory-trial-pastebin`.
3. `factory.yaml` on the trial repository's default branch: `jira: { projectKey: FT, tickets: true, site: <name>.atlassian.net, people: { <owner accountId>: iAveshh } }`, with no `email` (the repository is public). **Owner:** `gh secret set JIRA_EMAIL -R iAveshh/factory-trial-pastebin` with the account's e-mail.
4. `factory install` from this build, a pull request, and the owner merges it (one person cannot approve their own factory update there).
5. Each test ticket uses `.factory/jira-ticket-template.md` and the label `factory`.

## Set-up as done (2026-12-19)

- Project: the existing team-managed project `KAN` (it held only Jira's three sample tickets, KAN-1 to KAN-3, with no `factory` label).
- Secrets `JIRA_API_TOKEN` and `JIRA_EMAIL` set by the owner on the trial repository (not readable from here; the KAN-1 run on 2026-12-20 shows the sign-in works).
- Test tickets, all labelled `factory`, made through the owner's browser session: KAN-4 (no required headings), KAN-5 (blocker, To Do), KAN-6 (is blocked by KAN-5), KAN-7 (Epic) with child KAN-8. KAN-1 serves as the unmarked ticket; a `SAM1-1` dispatch serves as another project's key.
- Seen: creating a Blocks link through `POST /rest/api/3/issueLink` with `inwardIssue: A, outwardIssue: B` made A **block** B (A's own links then list B as `outwardIssue`). The factory reads blockers from the ticket's own `inwardIssue` entries, which is what Jira's UI shows as "is blocked by". The link was remade the other way round; `GET` on KAN-6 then shows `is blocked by KAN-5`.
- Trial PR 71 (Jira block plus the install from factory PR 7, reviewed by Fable 5.2) was merged on 2026-12-19.

## Rows with no agent (no API cost)

| Check | Needs | Plan it ran on | Result |
|---|---|---|---|
| Health job: `factory jira check` passes with the token | set-up | | |
| Sign-in on the cloudId form with a scoped token | a second token, config change | | |
| A ticket without the `factory` label: log line only, nothing on the ticket | | new-site trial (PAID) | Pass, 2026-12-20, run 50596437738 (KAN-1): notice "ticket KAN-1 does not have the label factory", no comment on the ticket, agent not run. Before it, two runs stopped at sign-in: the `JIRA_EMAIL` value was not an e-mail address (run 50548644267), then an e-mail of another Atlassian account (run 50594877712), which Jira answered with **404, not 401** (likely Jira treating the sign-in as anonymous). The 404 message now says so (factory PR 7) |
| Missing headings: one Jira comment; a second dispatch adds none | | new-site trial (PAID) | Pass, 2026-12-20, runs 50596533449 and 50596621410 (KAN-4): one comment "has no Problem and Desired outcome heading"; the second run added none |
| Real-editor ADF (table, panel, media, mention, link) reads as text | a local run reading ticket.md | | |
| A blocked ticket (Blocks link, blocker not done) stops with one comment; runs once the blocker is done | two tickets | new-site trial (PAID) | Pass, 2026-12-20: run 50596791186 (KAN-6, blocked by KAN-5 in To Do) stopped with one comment naming KAN-5 and the restart command. KAN-5 moved to Done; run 50597128654 started KAN-6: start notice on the ticket, branch `factory/KAN-6`, stage draft-spec ready for a local run (no CI agent on the trial) |
| A parent with open child tickets: the parts stop at its start | parent + child | new-site trial (PAID) | Pass, 2026-12-20, run 50596925338 (Epic KAN-7, child KAN-8 open): one comment "has 1 open child ticket ... start the parts one at a time" |
| `parent =` search works on a team-managed project | | new-site trial (PAID) | Pass, 2026-12-20: the KAN-7 run's comment counted 1 open child (KAN-8); the client's query is `project = "KAN" AND parent = KAN-7` |
| `parent =` search on a company-managed project | a company-managed project | | |
| A ticket moved to another project: the "moved" stop | | | |
| A dispatched key of another project is refused by resolve | | new-site trial (license API: PAID) | Pass, 2026-12-19, run 50548948077: `SAM1-1` is not treated as a Jira change; resolve found no branch `factory/SAM1-1` (notice), set FACTORY_SKIP, no Jira call, nothing posted |
| A parent in another project is not read | two projects | | |
| Rate limit (record only if a 429 is seen) | | | |

## Rows with agent runs (API cost; owner approves the spend first)

| Check | Needs | Plan it ran on | Result |
|---|---|---|---|
| One small ticket from dispatch to merge: started, spec, plan, review, deploy notices; the PR link; no duplicates across runs; PR title `<KEY> <title>`; `Jira:` facts line | CI agent on (trial PR 72, Sonnet 5.5) | new-site trial (PAID) | Pass up to deploy, 2026-12-20, KAN-6, PR 73: Jira got start, spec ready, plan ready, two run-failed notices, verified, deploy waiting, deploy started and deployed, each once, plus one remote link "Pull request #73". PR title "KAN-6 Show the paste size in KB above 1024 bytes"; facts line "Jira: KAN-6". AI review: 3 rounds, one decision (`/decide d-1`), one round timed out (exit 124) and ran again after `/factory`. The first plan run was rewound because another thread of this project (quality batch B, confirmed by that thread) pushed protected paths to `scratch/driver` during the run (containment check working as designed). Merged 2026-12-20 (owner lifted the branch rule for the merge) |
| A feature: parent and two parts; part 1 merged, then part 2's `feature.md`, `Part of` and `Siblings` lines | | new-site trial (PAID) | Pass, 2026-12-20: Epic KAN-7 with KAN-8 (part 1, PR 74) and KAN-9 (part 2, PR 76). After PR 74 merged, PR 76's facts read "Part of KAN-7: [factory test] Paste expiry hints (part 2 of 2)" and "Siblings: KAN-8 merged (#74) · KAN-9 this change". After PR 73 merged, goshujin was merged into factory/KAN-8 by hand to resolve a conflict (same lines); the factory re-verified it and, as designed, did not deploy again ("a change deploys once"). KAN-9: AI review approved in 1 round; its first draft-spec run failed once on `gh pr diff` right after the PR was created and passed on `/factory`. An earlier KAN-9 dispatch (run 50690947094) waited about 40 minutes before its jobs started, then did KAN-9's deploy. No ticket status changed |
| Ticket changed after the spec: the notice on the ticket | | new-site trial (PAID) | Pass, 2026-12-20, KAN-8, PR 74: after the spec was drafted, a line was added to the Jira description; the next run (50659892866) recorded the ticket and posted the ticket-changed notice on the PR and on KAN-8; the spec was then approved (one approval, after the notice) |
| A licence (local) run of a Jira ticket: `factory run <KEY>` with the member's own Claude login and their own `JIRA_EMAIL` and `JIRA_API_TOKEN`; no API key | the owner's machine (Windows 11, Claude Code 2.1.317, subscription login) | new-site trial (PAID) | Pass with gaps, 2026-12-21, KAN-12, PR 88 (merged as ab586e1). Spec, plan, build, verify, AI review and AI fix all ran locally on the subscription login, then CI ran the tests, recorded the review and deployed (run 50765180259). Jira got the remote link "Pull request #88" and the notices plan ready, verified, deploy waiting, deploy started and deployed, each once. No status move. Gaps: (1) no "spec ready" notice, because a local draft-spec posts no `factory:spec-ready` marker on the pull request, so CI's jira report found nothing due; (2) the Windows set-up steps in `docs/onboarding.md` ("On Windows") were needed (CRLF, worktree branch, `sh`, path conversion, leftover app); (3) trusted findings `e2e-install-failed` (round 1) and `e2e-port-in-use` (round 3) stayed open after round 4 installed, started the app and passed 3 of 3 browser and API checks with a screenshot. ai-fix cannot clear them and `/factory` re-runs ai-fix, not the reviewer. The owner added `factory:ai-review-override`. The trial's install (6310d8f) predates AI reviewer round 3, which fixes this (SC1, factory PR 9); re-test on a newer install. Two one-line test-comment commits were pushed to start fresh review rounds |
| Status app card shows the key and opens the Jira page | the status app | | |

## Rows a Free site cannot show (stay open)

| Check | Why |
|---|---|
| The factory account limited to one project by project permissions | Free has no project permissions |
| A parent hidden by issue security | no issue security on Free |
| A service account | not on Free |
| Paid-plan rate limits | |
| The Jira automation rule start | out of scope (owner ruling 2) |
