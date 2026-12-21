# Jira tickets Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Jira Cloud ticket (any plan) starts a factory change by its key, feeds the agent the same sections as the GitHub form, and gets factory comments as the change moves. Approvals stay on GitHub. Nothing changes for clients without `jira.tickets`.

**Architecture:** A person dispatches the workflow with `change=ABC-123` (Actions button, `gh workflow run`) or runs `factory run ABC-123` locally. The trusted `ticket` step reads the ticket through a Jira client behind the same ticket-source interface as GitHub issues, turns its ADF description into plain text, and writes the usual ticket file, snapshot and stops. A new `jira-report` job, built like the restart job, posts factory-written notices to Jira. The Jira token reaches only those two places.

**Tech Stack:** TypeScript (NodeNext, strict), zod, vitest, bash (rendered workflow), `gh`, Node `fetch`. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-19-jira-tickets-design.md` (approved by the owner 2026-12-19, with the rulings in its "Owner rulings" section).

**Progress (2026-12-19):** the workflow shrink is merged (PR 2). Batches 1 and 2 (tasks 1 to 11) are merged into `main` (factory PR 4), each reviewed by Fable 5.2 and fixed. Batch 3 tasks 12 and 13 are built and tested offline, reviewed by Fable 5.2 (factory PR 7). Task 14 (the real-site run): trial PR 71 merged; the no-agent rows passed on 2026-12-20 (unmarked, missing headings, blocked then unblocked, parent with open child, `parent =` search, another project's key); see `acceptance/jira.md`. Agent rows passed on 2026-12-20 (CI agent, API key); batch 3 is merged (factory PR 7). Open: a licence (local) run of a Jira ticket on the owner's machine, and the status app row. See the notes per batch at the end.

## Global Constraints

- Jira Cloud only. Hosts: `<site>.atlassian.net` (classic token, Basic sign-in) or `api.atlassian.com/ex/jira/<cloudId>` (scoped token). Any other host is refused before a request is made.
- Any Jira Cloud plan. Only standard fields and endpoints (summary, description, labels, parent, issuelinks, assignee, reporter, comments, remote links). No custom fields, no automation, no status moves. Each plan difference is a setting, never a code path.
- Only a GitHub person's dispatch starts a Jira change in this plan. The Jira automation rule (machine token in Jira, `jira.dispatcher`) is out of scope; do not add its config fields yet.
- GitHub issues with the `factory` label still start changes when `jira.tickets` is on.
- Change id = the Jira key (`ABC-123`), matching `^<jira.projectKey>-[1-9][0-9]{0,9}$` and the existing id rule. `validate-config` refuses the project key `ISSUE` in any case.
- `JIRA_API_TOKEN` (repository secret) appears only in the two `ticket` steps, the two `jira-report` steps and the health job's token check. A render test asserts this exact set.
- With `jira.tickets` off or absent: no trigger, input, job, step or secret is added; the pinned off-renders stay byte-identical; `jira.projectKey` alone keeps its current meaning.
- Ticket text keeps today's rules: `TICKET_HEADER`, caps, description last, inert mentions and links, signature = sha256 of title and converted text (parent included).
- Everything written to Jira is factory text, never agent text, and is a notice only: no Jira comment, status or field ever moves a gate.
- Rendered workflow with everything on stays at or under 460,000 bytes (`test/workflow.test.ts:1626`). Do not raise the limit.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. `export PATH=$HOME/.local/node/bin:$PATH`. Never run the full suite inside a task; run the task's own test files.

## Before Task 1: free space in the workflow

The workflow was at about 459,929 bytes with everything on, so the new trigger, input, `ticket` step lines and the `jira-report` job did not fit. Factory PR 2 moved the shared bash prelude to `.factory/prelude.sh`, loaded by sha256, and brought the workflow to about 199,000 bytes. It was merged on 2026-12-19.

## Review Focus

1. A forged dispatch with a key from another project, or of a ticket without the `factory` label: stops before the agent with a log line; nothing is read beyond the check. Test in Task 6.
2. A Jira description with a mention, a link, a macro and 100 KB of text: converted text is inert, capped, unknown nodes shown as `[unsupported: <type>]`. Test in Task 3.
3. `JIRA_API_TOKEN` anywhere but the `ticket` step and `jira-report` (harness, deps, test, deploy, restart): render test fails. Test in Task 7.
4. A ticket edited in Jira after the spec: changed-ticket notice on the pull request and in Jira, stale approval as today. Test in Task 5 and Task 9.
5. Off-renders byte-identical and size under 460,000 bytes with Jira and everything else on. Test in Task 6.
6. A Free-plan site (no project permissions): the factory still reads only `jira.projectKey`. Test in Task 4 (client refuses other keys) and the acceptance rows.

---

## Batch 1: start a change from Jira

### Task 1: Config and validate-config

**Files:**
- Modify: `src/config/schema.ts` (extend `jira`), `validateConfigProblems` in the same file
- Test: `test/config.test.ts`

**Interfaces:**
- Produces: `FactoryConfig.jira?: { projectKey: string; tickets: boolean (default false); site?: string; cloudId?: string; email?: string; people: Record<string, string> (accountId to GitHub login, default {}); blocksLinkType: string (default 'Blocks') }`.

- [ ] **Step 1: Write the failing tests**: `tickets: true` needs `email` and exactly one of `site`/`cloudId`; `site` must end in `.atlassian.net`; key `ISSUE`/`issue` refused with `tickets` on; people values must match `LOGIN_RE`; `projectKey` alone still parses as before.
- [ ] **Step 2: Run** `npx vitest run test/config.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the schema and the problems in `validate-config`.
- [ ] **Step 4: Run** the same. Expected: PASS; `npx tsc --noEmit` clean.
- [ ] **Step 5: Commit** `feat(config): Jira ticket settings`

### Task 2: Generalise the change id

**Files:**
- Create: `src/change-id.ts`
- Modify: `src/cli/ticket.ts:58,77,166`, `src/local/run.ts:589,628`, `src/cli/pr-body.ts:168,240`, `src/github/relations.ts:84`, `src/local/trusted-facts.ts:190`, `src/cli/command.ts:61`
- Test: `test/change-id.test.ts`, plus the existing tests of each modified file

**Interfaces:**
- Produces: `type ChangeSource = { kind: 'issue'; number: number } | { kind: 'jira'; key: string } | { kind: 'other' }`; `changeSource(id: string, jiraKey?: string): ChangeSource`.

- [ ] **Step 1: Failing tests**: `issue-7` is an issue; `ABC-12` is Jira only with key `ABC`; `ABC-0`, `ABC-01`, `abc-12`, `XYZ-12` are not; ids that were `other` stay `other`.
- [ ] **Step 2: Run**. Expected: FAIL.
- [ ] **Step 3: Implement** and replace each `issue-<n>` regex at the listed sites with `changeSource`. `Closes #n` stays for issues only; a Jira change gets the `Jira:` facts line from the id.
- [ ] **Step 4: Run** the new test and the modified files' tests. Expected: PASS, no behaviour change for `issue-<n>`.
- [ ] **Step 5: Commit** `refactor: one change-id parser for issues and Jira keys`

### Task 3: adfToText

**Files:**
- Create: `src/jira/adf.ts`
- Test: `test/jira-adf.test.ts`, fixtures in `test/fixtures/jira/`

**Interfaces:**
- Produces: `adfToText(doc: unknown): string` (pure; never throws; non-ADF input gives `[unsupported: document]`).

- [ ] **Step 1: Failing tests**: headings become `## Problem` style lines so the section check works; paragraphs, lists, code blocks, tables (rows as `| a | b |`), panels as quoted text; mentions as `@​name` inert text; links as `text (url)` with the url inert; unknown nodes as `[unsupported: <type>]`; deep nesting (1,000 levels) does not overflow.
- [ ] **Step 2: Run**. Expected: FAIL.
- [ ] **Step 3: Implement** with an explicit stack, not recursion.
- [ ] **Step 4: Run**. Expected: PASS.
- [ ] **Step 5: Commit** `feat(jira): ADF to plain text`

### Task 4: Jira client and fake server

**Files:**
- Create: `src/jira/client.ts`, `test/helpers/fake-jira.ts`
- Test: `test/jira-client.test.ts`

**Interfaces:**
- Produces: `jiraClient(o: { site?: string; cloudId?: string; email: string; token: string; projectKey: string; fetch?: typeof fetch }): JiraClient` with `issue(key)`, `comments(key)`, `children(key)`, `addComment(key, text)`, `commentsBy(key, accountId)`, `addRemoteLink(key, url, title)`, `myself()`. Errors: `JiraError` with `kind: 'refused' | 'not-found' | 'unreachable'`.

- [ ] **Step 1: Failing tests against the fake server**: Basic header on the site form; scoped URL on the cloudId form; a key outside `projectKey` refused before any request; three tries on 5xx and timeouts; 429 waits `Retry-After` (capped); 401/403 give "Jira token refused or expired"; a moved key (301 to another project) refused; the token never appears in an error message.
- [ ] **Step 2: Run**. Expected: FAIL.
- [ ] **Step 3: Implement** with the fixed field list `summary,description,labels,parent,issuelinks,assignee,reporter,updated,project,status`.
- [ ] **Step 4: Run**. Expected: PASS.
- [ ] **Step 5: Commit** `feat(jira): client with retries and a fake server`

### Task 5: One ticket source for GitHub issues and Jira

**Files:**
- Create: `src/tickets/source.ts`, `src/jira/ticket.ts`
- Modify: `src/github/ticket.ts` (`TicketSnapshot` gains optional `key`; `parseSnapshot` accepts it; signature unchanged), `src/cli/ticket.ts` (`ticketBuild`, `ticketSnapshot`, `ticketChanged`, `ticketGuard` pick the source from `changeSource`)
- Test: `test/jira-ticket.test.ts`, `test/ticket.test.ts`

**Interfaces:**
- Consumes: Tasks 1 to 4.
- Produces: `interface TicketSource { read(): Promise<{ parts: TicketParts; snapshot: TicketSnapshot; parentUnread: boolean }>; requesters(): Promise<string[]> }`; `jiraSource(client, config, permission)`.

- [ ] **Step 1: Failing tests**: the ticket file has the header, caps and description last; a ticket missing `Problem` or `Desired outcome` gives a stop with its Jira comment text; without the `factory` label it stops ("not marked for the factory"); comments kept only from `jira.people` accounts whose login has write access, none without a map; requesters are the mapped assignee and reporter, permission-checked; an old snapshot without `key` still parses; changed-ticket detection works with a Jira snapshot.
- [ ] **Step 2: Run**. Expected: FAIL.
- [ ] **Step 3: Implement**; the GitHub path moves behind `TicketSource` unchanged.
- [ ] **Step 4: Run** both test files. Expected: PASS.
- [ ] **Step 5: Commit** `feat(tickets): Jira as a ticket source`

### Task 6: Dispatch start in gate and resolve (needs the free space)

**Files:**
- Modify: `src/ci/workflow.ts` (with `jira.tickets`: add `workflow_dispatch` with the `change` input when the AI reviewer has not already added it), `src/ci/script.ts` (`resolveScript`: a dispatched change id that is a Jira key and has no branch starts at `draft-spec`; an existing branch behaves as today), `src/github/gate.ts`
- Test: `test/workflow.test.ts`, `test/workflow-exec.test.ts`, `test/workflow-exec-pipeline.test.ts` (one dispatched Jira start)

- [ ] **Step 1: Failing tests**: off-renders byte-identical (existing pinned hashes); on-render has one `workflow_dispatch` even with `aiReview` on; a key of another project or a non-key id is skipped with a notice; size with everything on at or under 460,000 bytes; the actor of a dispatch is the requester and is permission-checked.
- [ ] **Step 2: Run**. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the three files (pipeline file in its parts). Expected: PASS.
- [ ] **Step 5: Commit** `feat(ci): start a change by dispatching a Jira key`

### Task 7: The token in the ticket step only

**Files:**
- Modify: `src/ci/workflow.ts` (`JIRA_API_TOKEN` env on the `ticket` step only), `src/ci/script.ts` (`TICKET_SCRIPT` passes nothing new on the command line)
- Test: `test/workflow.test.ts`

- [ ] **Step 1: Failing test**: in the on-render, `secrets.JIRA_API_TOKEN` appears in the `ticket` step (and, after Task 9, the `jira-report` job) and nowhere else; it never appears in the off-render.
- [ ] **Step 2 to 4:** implement, run, PASS.
- [ ] **Step 5: Commit** `feat(ci): Jira token for the ticket step only`

### Task 8: Local runs

**Files:**
- Modify: `src/local/run.ts`, `src/local/run-steps.ts`
- Test: `test/local-run.test.ts`

- [ ] **Step 1: Failing tests**: `factory run ABC-123` reads Jira with `JIRA_EMAIL` and `JIRA_API_TOKEN` before the agent starts; both are removed from the agent's environment; without them the run stops with "set JIRA_EMAIL and JIRA_API_TOKEN"; a local run never writes to Jira.
- [ ] **Step 2 to 4:** implement, run, PASS.
- [ ] **Step 5: Commit** `feat(local): factory run by Jira key`

## Batch 2: tell Jira what happens

### Task 9: The jira-report job (needs the free space)

**Files:**
- Create: `src/jira/report.ts`, CLI subcommand `factory jira report`
- Modify: `src/ci/workflow.ts` (job after the run job, like `restartJob`: default-branch checkout, config, one CLI call; `if:` only for Jira changes)
- Test: `test/jira-report.test.ts`, `test/workflow.test.ts`

- [ ] **Step 1: Failing tests**: one comment each for started, stopped before the pull request (blocked, parts, delivered, missing sections), spec ready, plan ready, review ready, deploy approval waiting, deployed, ticket changed, run failed; first line is fixed text, and a comment by the factory's account with the same first line is not posted again; one remote link to the pull request; a failed write is a warning; no agent text reaches Jira.
- [ ] **Step 2 to 4:** implement, run, PASS; size test still under the limit.
- [ ] **Step 5: Commit** `feat(jira): report progress to the ticket`

### Task 10: Health check

**Files:**
- Modify: the weekly `health` job (`src/ci/workflow.ts:464`) and its CLI call
- Test: `test/workflow.test.ts`, `test/jira-client.test.ts`

- [ ] **Step 1: Failing tests**: with Jira on, `health` calls `myself()` once and fails with "Jira token refused or expired" on 401/403; off-render unchanged.
- [ ] **Step 2 to 5:** implement, run, PASS, commit `feat(health): check the Jira token weekly`

### Task 11: Installer text, template and docs

**Files:**
- Modify: `src/install/install.ts` (prints the setup steps and a description template with the form's sections, `src/install/install.ts:413-417`), `docs/workflow.md` (Triggers, Ticket snapshot, Credentials), `docs/onboarding.md` (Jira setup on any plan: service account or user account, classic or scoped token, limit to the project where the plan allows)
- Test: `test/install.test.ts`

- [ ] **Step 1 to 5:** test that the template has the same headings as the GitHub form; write the docs; commit `docs: Jira tickets setup`

## Batch 3: parts, blockers and proof

### Task 12: Parent, parts and blockers

**Files:**
- Modify: `src/jira/ticket.ts`, `src/jira/client.ts` (`children`), `src/github/ticket.ts` (stop and facts lines take keys)
- Test: `test/jira-ticket.test.ts`

- [ ] **Step 1: Failing tests**: parent in the same project joins the signature; another project's parent is ignored with a warning; open blockers of type `jira.blocksLinkType` stop the run with today's lines and keys; "closed" means status category done.
- [ ] **Step 2 to 5:** implement, run, PASS, commit `feat(jira): parents, parts and blockers`

### Task 13: feature.md by key and the status app

**Files:**
- Modify: feature-context writer in `src/cli/ticket.ts`, `src/status-app/github.ts`, `src/status-app/timeline.ts`
- Test: `test/ticket.test.ts`, `test/status-app/`

- [ ] **Step 1 to 5:** a Jira feature's merged parts are read by key; the status app shows the key and links to the Jira ticket; commit `feat: Jira keys in feature context and the status app`

### Task 14: Acceptance rows and the real-site run

**Files:**
- Create: `acceptance/jira.md` (rows from the design's "Needs a real site" list, each with the Jira plan it ran on)
- Test: `test/acceptance-runbook.test.ts` (if it lints runbooks)

- [ ] **Step 1:** write the rows.
- [ ] **Step 2:** on the owner's Jira Cloud Free site, run them against the trial repository: token sign-in on both URL forms, ADF from the real editor, link types, children, a moved ticket, rate limits, comment de-duplication, a full ticket to merge. Rows only a paid plan can show stay open.
- [ ] **Step 3:** record results in `acceptance/jira.md` and the master plan item 10. Commit `docs: Jira acceptance results`

## After the plan

Update item 10 in `docs/superpowers/plans/2026-12-13-close-decisions-and-real-system-checks.md`, `docs/status.md` and `docs/handoff.md` at the end of each batch. Fable 5.2 reviews each batch before it is merged; the owner merges.

## Batch 1 notes (as built, 2026-12-19)

- The dispatch input is the existing `change` input; with `jira.tickets` the workflow gets `workflow_dispatch` even without the AI reviewer. Only a dispatched key of the configured project may create `factory/<key>`; resolve then sets `FACTORY_JIRA_START=1`, so the AI reviewer's "no open pull request" stop and restart count leave it alone.
- A Jira stop (no `factory` label, `Problem` or `Desired outcome` missing, ticket unreadable, token missing) is `FACTORY_TICKET_STOP=ticket`; the ticket step then sets `FACTORY_SKIP=1`, so no later step runs. The CLI posts the stop comment on the Jira ticket once (same first line, same account), from the ticket step.
- A dispatch's actor is the first requester (permission-checked), then the mapped assignee and reporter.
- The spec title of a Jira change must carry exactly its own key (`docOpts` in `src/evidence/document.ts`).
- A Jira change's pull-request title is `<KEY> <title>`, without a repeated `(<KEY>)` at the end.
- New `jira` fields have no defaults, so a config with only `projectKey` parses and renders exactly as before.
- Not yet: the `ticket build` command is not run end to end against Jira in a test (its HTTP goes to `*.atlassian.net` only); its parts are unit-tested with the fake client. A Jira change whose ticket becomes unreadable after the pull request exists stops with a log notice only, not yet a pull-request comment (batch 2, with `jira-report`).

## Batch 2 plan, as corrected by Fable 5.2 (2026-12-19)

This replaces tasks 9 to 11 above where they differ.

- **Two report jobs, not one.** `jira-report` runs after `run` and again after `deploy` (the deploy job waits behind an environment approval, so one job after it would post "deploy approval waiting" too late).
- **A reconciler.** Each call works out every notice that should exist from GitHub state it reads itself, and posts the missing ones. It never trusts agent-written files, PR titles or bodies, or free-text job outputs. Inputs: the gate's change id (checked against the trusted key), `needs.run.result`, `needs.run.outputs.stage` (deploy hint only), the resolve step's `jira_stop=delivered`, and the factory bot's marker comments and `deploy.json` read through the API.
- **Proof rule.** Nothing is written to a ticket unless a PR or branch `factory/<KEY>` exists, or resolve said `delivered`.
- **"Started"** is posted by the ticket step on a Jira start (it already holds the token), not by the report.
- **De-duplication** by first line, over all the factory account's comments (paged, up to 500); repeatable notices carry a discriminator in the first line (PR number, signature prefix, run id).
- **Remote link** title is fixed text (`Pull request #N (<owner>/<repo>)`), never the PR title (agent text).
- **The token's places:** the two ticket steps, the two report steps and the health step; the render test names exactly that set.
- **Health:** a second step, Jira on only: `factory jira check` calls `/myself` once; 401/403 fails with "Jira token refused or expired", an empty token fails, an outage only warns.
- **Installer and docs:** one shared list of section names for the GitHub form and the Jira template; Jira text only with `jira.tickets`; off installs byte-identical; docs name the token's places and that a forged marker comment can only cause an early fixed-text notice.

## Batch 2 notes (as built, 2026-12-19)

- `src/jira/report.ts` + `factory jira report`: the reconciler. Inputs: the gate's key (checked against the trusted config), the job result, the run's stage, resolve's `jira_stop=delivered`; GitHub state read through the API (PR from `factory/<key>`, workflow-bot marker comments, `deploy.json` on the branch). Marker values are checked per kind (ISO time, CODE SIG, ticket signature), so the agent cannot put its own text into a notice. At most 10 notices per report, this run's facts first.
- Two jobs, `jira-report` (after `run`) and `jira-report-deploy` (after `deploy`, skipped when deploy is): read-only rights, default-branch checkout, `continue-on-error`, concurrency `factory-jira/<key>` with `queue: max`.
- "Factory started work on <key> (run N)" is posted by the ticket step on a Jira start (`--started-run`).
- Health: `factory jira check` (one `/myself`; empty or refused token fails, outage warns).
- Installer: `src/ticket-sections.ts` is the one list of sections for the GitHub form and the Jira template `.factory/jira-ticket-template.md` (written only with `jira.tickets`); next steps name `JIRA_API_TOKEN` and the dispatch command.
- De-duplication reads the ticket's newest 500 comments (`orderBy=-created`). A cancelled job posts nothing. A failed deploy job has its own notice.
- `gh api` writes REST error bodies to stdout (checked live); `isNotFound` reads `"status":"404"` from them, since the runner drops stderr.

## Batch 3 notes (as built, 2026-12-19)

- Planned and reviewed by Fable 5.2. `src/github/relations.ts` takes an optional `project`: without it every GitHub line is byte-identical; with it numbers read as keys and the words are Jira's. `src/jira/relations.ts` adapts Jira (children, inward links of `jira.blocksLinkType`) to the same RelationsClient.
- The loop's own blocked/parts handling needs `$ISSUE` and lives in the pinned off-renders, so a Jira stop is `FACTORY_TICKET_STOP=ticket` with `FACTORY_JIRA_REASON=blocked|parts` in the ticket step (`FACTORY_SKIP`): the whole run ends until the ticket is unblocked, gate labels included.
- Parts stop only at a start (no pull request). Open blockers first under the cap of 50; children one page of 100, this project only. A children read that fails keeps the blockers.
- Parent: same project read and signed (record line "Parent ticket ABC-10"); another project or 404 not read and stable; any other failure leaves the ticket unread.
- The facts lines go to the pull-request body as base64 `FACTORY_JIRA_RELATIONS`; `decodeFacts` keeps only `Part of`, `Depends on`, `Siblings` and `Relations: not read` lines without control characters.
- Status app: the key, and an "Open ABC-12" button to `https://<site>/browse/<KEY>` (link guard allows only that form); cloudId-only configs show the key as text.
