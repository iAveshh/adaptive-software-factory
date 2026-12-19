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

## Rows with no agent (no API cost)

| Check | Needs | Plan it ran on | Result |
|---|---|---|---|
| Health job: `factory jira check` passes with the token | set-up | | |
| Sign-in on the cloudId form with a scoped token | a second token, config change | | |
| A ticket without the `factory` label: log line only, nothing on the ticket | | | |
| Missing headings: one Jira comment; a second dispatch adds none | | | |
| Real-editor ADF (table, panel, media, mention, link) reads as text | a local run reading ticket.md | | |
| A blocked ticket (Blocks link, blocker not done) stops with one comment; runs once the blocker is done | two tickets | | |
| A parent with open child tickets: the parts stop at its start | parent + child | | |
| `parent =` search works on a team-managed project | | | |
| `parent =` search on a company-managed project | a company-managed project | | |
| A ticket moved to another project: the "moved" stop | | | |
| A dispatched key of another project is refused by resolve | | | |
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
