# Jira tickets acceptance runbook (task 14)

**NOT YET EXECUTED** against the factory. Site facts below were read on 2026-12-19 through the owner's signed-in browser; no row has run yet.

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
- Secrets `JIRA_API_TOKEN` and `JIRA_EMAIL` set by the owner on the trial repository (not readable from here; the health row confirms them).
- Test tickets, all labelled `factory`, made through the owner's browser session: KAN-4 (no required headings), KAN-5 (blocker, To Do), KAN-6 (is blocked by KAN-5), KAN-7 (Epic) with child KAN-8. KAN-1 serves as the unmarked ticket; a `SAM1-1` dispatch serves as another project's key.
- Seen: creating a Blocks link through `POST /rest/api/3/issueLink` with `inwardIssue: A, outwardIssue: B` made A **block** B (A's own links then list B as `outwardIssue`). The factory reads blockers from the ticket's own `inwardIssue` entries, which is what Jira's UI shows as "is blocked by". The link was remade the other way round; `GET` on KAN-6 then shows `is blocked by KAN-5`.
- Trial PR 71 (Jira block plus the install from factory PR 7, reviewed by Fable 5.2) waits for the owner's merge.

## Rows with no agent (no API cost)

| Check | Needs | Plan it ran on | Result |
|---|---|---|---|
| Health job: `factory jira check` passes with the token | set-up | | |
| Sign-in on the cloudId form with a scoped token | a second token, config change | | |
| A ticket without the `factory` label: log line only, nothing on the ticket | | | Not reached yet. 2026-12-19, run 50548644267 (KAN-1): the ticket step stopped before reading Jira with "JIRA_API_TOKEN or the Jira e-mail ... is not set or is not an e-mail address", although both secrets exist (settings page lists them). So the `JIRA_EMAIL` value fails the e-mail shape check (spaces, no @ or no dot). Nothing was posted; the agent was not run. The message now names the part that is wrong (factory PR 7) |
| Missing headings: one Jira comment; a second dispatch adds none | | | |
| Real-editor ADF (table, panel, media, mention, link) reads as text | a local run reading ticket.md | | |
| A blocked ticket (Blocks link, blocker not done) stops with one comment; runs once the blocker is done | two tickets | | |
| A parent with open child tickets: the parts stop at its start | parent + child | | |
| `parent =` search works on a team-managed project | | | |
| `parent =` search on a company-managed project | a company-managed project | | |
| A ticket moved to another project: the "moved" stop | | | |
| A dispatched key of another project is refused by resolve | | new-site trial (license API: PAID) | Pass, 2026-12-19, run 50548948077: `SAM1-1` is not treated as a Jira change; resolve found no branch `factory/SAM1-1` (notice), set FACTORY_SKIP, no Jira call, nothing posted |
| A parent in another project is not read | two projects | | |
| Rate limit (record only if a 429 is seen) | | | |

## Rows with agent runs (API cost; owner approves the spend first)

| Check | Needs | Plan it ran on | Result |
|---|---|---|---|
| One small ticket from dispatch to merge: started, spec, plan, review, deploy notices; the PR link; no duplicates across runs; PR title `<KEY> <title>`; `Jira:` facts line | CI agent on, or local runs | | |
| A feature: parent and two parts; part 1 merged, then part 2's `feature.md`, `Part of` and `Siblings` lines | | | |
| Ticket changed after the spec: the notice on the ticket | | | |
| Status app card shows the key and opens the Jira page | the status app | | |

## Rows a Free site cannot show (stay open)

| Check | Why |
|---|---|
| The factory account limited to one project by project permissions | Free has no project permissions |
| A parent hidden by issue security | no issue security on Free |
| A service account | not on Free |
| Paid-plan rate limits | |
| The Jira automation rule start | out of scope (owner ruling 2) |
