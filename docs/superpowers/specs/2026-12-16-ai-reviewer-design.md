# AI pull-request reviewer: design

Status: approved; built on branch ai-review-design. First real runs on 2026-12-17 (trial repository, PRs 36 and 39): the review loop went to green and the deploy gate; decisions, the override, restarts and browser checks not yet seen (`acceptance/ai-review.md`).

> Note (2026-12-20): round 2 changes what this design says about lows, `depth` and the reviewer's single run: a low the builder replied to is closed by the reply (the reviewer no longer decides), `depth: thorough` is the old name of `aiReview.level: max` (with a reviewer model for each level), and an optional second look can follow the reviewer's run. See `2026-12-20-ai-reviewer-round2-design.md`. The text below is as it was written.

Builds on the factory's existing stages (`src/gates/gates.ts`), the documentation standard (`2026-12-15-documentation-standard-design.md`) and the live board (`2026-12-15-live-board-design.md`).

## Intent

The owner wants a reviewer like GitHub Copilot code review, which leaves comments on the code. It should go further than Copilot in two ways:
- it checks the change **end to end against what was asked for**;
- it **loops with the builder until everything is green**.

Only then does a person look at the change, once, and approve it.

Today the factory's checks have two gaps:
- the agent reviews its own diff at `verify`, and a read-only second agent gives one verdict;
- nothing is posted on the pull request, and nothing exercises the running app.

## Who it is for

- **The person who approves:** they should see a change that has already been checked against the spec, with every finding answered, so their one review is quick.
- **The team:** they see review progress on the status cards (mockup `assets/status-app/ai-review-cards.html`, approved by the owner).

## Goals

1. **A fresh reviewer agent** checks each factory pull request after `verify`. It never saw the build: it gets the spec, the plan, the diff, the pull request description (`pr.md`) and the running app.
2. **What it checks:**
   - every acceptance criterion is met, proven end to end where the repository allows;
   - correctness, edge cases and security;
   - tests cover the change;
   - the pull request description is complete and matches the diff (documentation standard).
3. **Findings are graded High, Medium or Low, plus a fourth kind, Decision needed** (owner). A decision is a question that needs a person's judgement rather than a code fix, for example a spec/config conflict or an intended API change. Findings are and posted on the pull request as one GitHub review with comments on the code lines, each with a concrete suggested fix where possible (owner).
4. **Multi-pass until green, with no cap on rounds** (owner):
   - each round, the builder fixes the findings or answers a Low with a reason;
   - the change is verified again, and the reviewer checks again.
5. **Green** means no open High or Medium, every Low either fixed or answered with a reason the reviewer accepts, and every decision answered by a person. Then the factory posts an **"AI review: approved"** comment (owner). It is a comment only: GitHub approval stays a human act.
6. **Then a person reviews once**, through the existing human gates, and approves deploy and merge (owner).
7. **An on/off flag in `factory.yaml`** (owner). Off means the factory behaves exactly as today.
8. **One configuration shape for frontend, backend, data and everything in between** (owner). It follows how teams configure Copilot path instructions, CodeRabbit path rules and Qodo severity thresholds.
9. **The cards show review progress, findings and the pull request's comments**, decisions first. A person sees what needs their judgement and replies on GitHub. Mockups: `assets/status-app/ai-review-cards.html` and `assets/status-app/ai-review-decisions.html` (both approved by the owner).

## Non-goals

- The AI approving on GitHub, or counting as a required reviewer or code owner. It never submits APPROVE or REQUEST_CHANGES.
- Replacing the human gates: spec approval, plan approval, the high-tier human review, and deploy approval.
- Changing the deploy-then-merge order (Phase 1 deploys the pull request branch before merge).
- Using an outside review product (Copilot review, CodeRabbit, the Claude GitHub action). Approaches B and C were not chosen.
- Load or performance testing; real production traffic.

## Anti-goals

- **The reviewer or the builder posting to GitHub directly, or the reviewer editing code.** Prompt injection through pull request text made a popular review action leak its API key in 2026. The reviewer only reads, and the trusted factory posts.
- **The builder silencing the reviewer**, for example by editing the findings or the reviewer's rules so the review turns green.
- **Agent-written finding text reaching the model through the status app** (same rule as the live board's agent lines).
- **Noise:** findings outside the change, duplicate findings, or style nits graded High. The research target is that most comments get acted on.
- **A loop that burns money without progress.**

## Constraints

- **The rendered workflow stays under `WORKFLOW_MAX_BYTES`** (500 KB; with the AI reviewer and the format step both on, the workflow is about 418 KB after the OpenCode removal). New logic goes in the trusted CLI (`dist/factory.mjs`), with at most a few workflow lines.
- **The GitHub Reviews API** accepts line comments only on lines in the diff. Others go in the review body.
- **Works for CI agent runs and local runs** (`factory run`):
  - in CI, the trusted steps post with the job token;
  - in a local run, `factory run` posts as the member through `gh`, and the agent still has no `gh`.
- **The existing records model:** reserved evidence names are written only by trusted commands; a CODE SIG binds verification to code.
- **Status app rule:** agent text only through the app-only `factory_poll`.

## Approaches (owner chose A)

| Approach | Trade-off |
|---|---|
| **A · A new review stage in the factory** | A fresh, read-only reviewer runs after verify. The factory starts the app, checks the findings and posts one GitHub review, then loops the builder until green. Works on every harness, in CI and locally. The most to build |
| B · An outside reviewer (Copilot review, CodeRabbit, Claude GitHub action) | Least to build. But each needs its own licence or setup, none checks the spec's acceptance criteria end to end, none can drive the fix-until-green loop, and the Claude action had a key leak in 2026 |
| C · Fold the review into `verify` | Cheapest, but the agent that wrote the code reviews it, losing the fresh eyes |

## Design

### Configuration (`factory.yaml`, protected, read from the default branch)

```yaml
aiReview:
  enabled: true                  # false or absent: today's flow
  depth: balanced                # balanced | thorough
  model: claude-sonnet-5-5       # optional; default: the agent's model
  e2e:                           # optional; absent: review without a running app
    start: npm run dev           # started by the trusted factory, not the agent
    ready: http://localhost:8787/health
    readyTimeoutSeconds: 120
    use: [api, browser]          # any of: api, browser
    command: ""                  # optional trusted check, e.g. dbt build --select state:modified+
  rules:                         # optional per-path review rules (like Copilot path instructions)
    - paths: ["frontend/**"]
      check: "accessible markup, no layout breaks at 375px and 1280px"
    - paths: ["worker/**"]
      check: "every endpoint validates its input and returns a typed error"
```

- **One shape for every kind of repository**:
  - a frontend repo uses `start` and `use: [browser]`;
  - a backend repo uses `start` and `use: [api]`;
  - a data pipeline uses `command` (for example dbt slim CI on the changed models), with no `start`;
  - a full-stack repo uses both `use` values.
- **Depth:**
  - `balanced` runs one reviewer pass per round;
  - `thorough` runs two independent passes per round and merges them, deduplicating by file, line and title. One pass covers acceptance criteria and e2e; the other covers correctness, security, tests and the pull request description.
- **Rules are protected config**, so the builder cannot rewrite its reviewer's instructions. The reviewer also reads the repository's existing `AGENTS.md`.
- **`validate-config`** checks:
  - `ready` is a `http://localhost` or `http://127.0.0.1` URL;
  - `use: [browser]` or `[api]` needs `start`;
  - the rules' globs parse.

### Stages

`STAGES` gains two stages after `verify`: `ai-review` (reviewer agent) and `ai-fix` (builder agent).

`nextStage`, when `aiReview.enabled`, after `verified`:
- no review record for the current CODE SIG → `ai-review`;
- the latest review for the current CODE SIG is not green → `ai-fix`;
- green for the current CODE SIG → continue to `await-review` (high tier), then `await-deploy-approval` / `deploy`, as today.

**Round lifecycle:**
1. **`ai-fix`:** the builder agent runs with the open findings. It edits the code, or writes a reply to a Low.
2. **Code changed:** the CODE SIG changes, so `verify` runs again, as for any code push.
3. **Only Low replies written:** the code is unchanged. `nextStage` sees a newer reply record than the last review, so it goes back to `ai-review`.
4. **`ai-review`:** reviews the new state.

Any code push after green, by an agent or a person, makes the green stale: green is bound to the CODE SIG, exactly like `Factory-Verified-Code`.

**Off:** with `aiReview.enabled` false, these stages never appear and nothing else changes.

### The reviewer run

**Skill:** a new `factory-review` skill in `core/skills/`, plus agent instructions. It reads the spec, the plan, `factory-work/changed-files.txt`, the diff against the default branch, `pr.md`, the config rules for the changed paths, the previous round's findings and the builder's replies.

**Tools:**
- read-only file access;
- `git diff` / `git show`;
- against the app the factory started:
  - for `api`, HTTP requests to the `ready` host only;
  - for `browser`, a headless browser command that saves a screenshot and the page text to `factory-work/e2e/`;
- the output of `e2e.command`, which the factory ran before the reviewer.

**No edits, no push, no `gh`, no other network.** This is a new, narrow allowance for the reviewer agent only. The builder's allowances do not change.

**Acceptance criteria** are referenced by their position in the spec's numbered list (the documentation standard asks for a numbered list). If a spec's list is not numbered, the order of the items is used.

**Output:** `factory-work/review/findings.json`, an array of:

```json
{ "id": "f-…", "severity": "high|medium|low|decision", "file": "worker/index.ts", "line": 42,
  "criterion": 2, "title": "…", "body": "…", "suggestion": "…", "status": "open|fixed|accepted" }
```
- `file` may be the literal `PR description`.
- `line` is optional.
- `criterion` is the spec's acceptance-criterion number, if any.
- `suggestion` is optional replacement text for the lines.

It also writes `factory-work/review/e2e.md`: what was exercised, criterion by criterion, with pass or fail and the evidence file names.

**Each finding from the previous round** is carried with its id and marked `fixed`, `accepted` (a Low reply it accepts) or still `open`.

### Trusted handling (CLI: `factory review record` and `factory review post`)

1. **Record.** Right after the reviewer run, the trusted step checks `findings.json`:
   - the schema;
   - severity values;
   - `file` is in the change's changed-files list or is `PR description`; a finding on any other file is kept on `PR description` (review body), the named path first in its body, so it is never silenced (main-session review I7);
   - the title is one line (control characters and line breaks become spaces);
   - `line` is inside a diff hunk of that file, otherwise the line is dropped and the finding goes to the review body;
   - lengths are capped;
   - text is scrubbed, defanged (as in `pr-body.ts`: no closing keywords, no mentions, `<` escaped) and deduplicated; a suggestion is only scrubbed and capped (it is code inside its fence).

   It then writes the reserved record `factory-evidence/<id>/ai-review.json`: `{ round, codeSig, at, depth, findings[], e2e: { passed, failed }, green }`. `green` is computed by the CLI from the findings, not taken from the agent. `ai-review.json` is a reserved name (`RESERVED` in `src/cli/evidence.ts`), so `evidence write` refuses it and agents cannot change the record through the CLI. As with the other records, the trusted step that persists it overwrites anything an agent wrote there directly (see "Honest limits"). `e2e.md` and the screenshots go to evidence as ordinary files.
2. **Post.** One GitHub review per round, `event: COMMENT`:
   - **body:** round, counts, e2e summary, and findings without a postable line;
   - **inline comments:** `**HIGH|MEDIUM|LOW** · <title>`, the body, and a GitHub `suggestion` block when given;
   - **previous round:** threads whose finding is now `fixed` or `accepted` are resolved, through GraphQL `resolveReviewThread`, by the trusted step with the job token;
   - **on green:** a final comment `AI review: approved after <n> rounds (no open high or medium; <k> low answered)`.

   The CI job needs `pull-requests: write` in that step only. It already has it for pull request comments.
3. **Builder replies.** `ai-fix` writes `factory-work/review/replies.json` (finding id → reply text, Lows only). The trusted step records it as `factory-evidence/<id>/ai-review-replies.json`, also reserved, and posts each reply under its thread.

### End-to-end

- **Before the reviewer runs**, the trusted step:
  - installs dependencies (existing `deps` step);
  - starts `e2e.start` in the same minimal environment as the trusted tests (`run-tests`: no tokens, no agent credential, no deploy secrets);
  - waits for `ready` up to `readyTimeoutSeconds`.

  If the app never gets ready, that is a **High finding** ("the app did not start: <last log lines>"), not a crash.
- **For data repositories**, it runs `e2e.command` the same way and saves the output for the reviewer.
- **After the reviewer**, the app process group is killed.
- The app runs agent-written code, exactly like the trusted tests do today, under the same honest limits ("Credentials and residual risk" in `docs/workflow.md`).

### Decisions

- **The reviewer raises a decision when the right answer depends on judgement**, not code quality. Examples: the spec and config disagree; a public API, data format or user-visible behaviour changes in a way the spec does not settle; or a security or privacy trade-off.
- **The builder never acts on an open decision.** It fixes everything else in the same round.
- **Waiting on a person.** When only decisions are open, the change stops at a new stage, `await-decision`. The factory posts nothing extra beyond the decision comments themselves, and the cards show "waiting on your decision" in orange.
- **Answering.** A person answers by replying to the decision's comment thread on GitHub. Only replies from logins with write permission count, checked the same way as approval labels; bot replies never count.
  - The trusted step records each answer in `factory-evidence/<id>/ai-review-decisions.json`, a reserved record holding the finding id, the login, the time and the text, scrubbed.
  - In the next `ai-fix` run the answer reaches the builder as guidance, clearly marked as a person's decision. The reviewer then checks that the result follows it.
- **The no-progress pause ignores decisions.** Waiting on a person is not a stall.

### Restarting between jobs

A CI job runs at most 60 minutes and 6 loop iterations, about two review rounds. When a job ends while the change is still in `ai-review` or `ai-fix`, the trusted final step starts the next run itself through `workflow_dispatch` on the same branch (owner). That step, and only that step, gets `actions: write`. The concurrency key stays per change, so two runs never overlap.

It does not restart:
- at a human gate (`await-decision`, `await-ai-review-help`, spec, plan, review or deploy approval);
- after a failed job (a person re-runs with `/factory`);
- when `aiReview` is off.

Each restart is counted in `ai-review.json`, so the cards show the round count across jobs.

### No-progress pause (not a cap)

The rounds continue with no cap (owner). One exception covers two cases. The first: the set of open findings, by `file + title` fingerprint, is the same as the previous round's and the CODE SIG did not change. The second: the same High or Medium fingerprint is still open after 3 rounds in a row, whatever the code did, which catches a builder that keeps editing without fixing. Either way the factory stops at a new stage, `await-ai-review-help`. It posts one comment listing the open findings and the builder's replies. A person resolves it by:
- pushing a fix;
- commenting `/factory` to run another round;
- or adding a label `factory:ai-review-override`, which counts as green for the current CODE SIG and is recorded with who added it.

### Local runs

The review stages run like any other agent stage in a local run. `factory run` starts the app, runs the reviewer on the member's login, and pushes the reviewer's `findings.json` and `e2e.md` in a local evidence commit. It runs `ai-fix` the same way. CI then checks that commit, as it checks every local stage today. It validates the findings, computes green, writes `ai-review.json`, and posts the GitHub review with the job token. Only CI posts, so there are no duplicate comments, and threads are always resolvable by the same token. The member never posts review comments.

### Gate timing

AI green raises the verification time the human gates compare against. A deploy approval (label mode) or a high-tier review approval counts only if it is later than the green record for the current CODE SIG. So the person really reviews after the AI approves. This uses the existing `deployUpdatedAt` rule and the review-approval rule.

### Agent commands and workflow size

The reviewer's command line is built at run time by the trusted CLI (`factory harness-args --stage ai-review`), not rendered into the workflow. So the workflow grows by only a few lines, within `WORKFLOW_MAX_BYTES`. For `use: [api]`, the harness must be able to allow HTTP to the `ready` host only. Examples: Claude Code `Bash(curl http://localhost:*)`, or the equivalent prefix allowlists of Copilot and OpenCode. If a harness cannot restrict it, `validate-config` refuses `use: [api]` for that harness instead of running unrestricted.

### Status cards (mockup approved)

- **Stage bars and the lane** have six columns: spec, plan, build, verify, **review**, deploy. Review is purple while the reviewer runs.
- **Chips and board rows** show `review · round <n>` and `H<h> M<m> L<l>` badges. When green: `AI approved · waiting on you`.
- **Timeline review row:**
  - the round history (`r1 H1 M2 L3 → r2 H0 M1 L1 → r3 green`);
  - the e2e line (`api 4/4 ✓ · browser 2/2 ✓ · PR description ✓`);
  - the findings list (severity, file:line, title, open/fixed/answered), each linking to its GitHub comment.
- **Toasts:** `#33 review r1: 1 high, 2 medium, 3 low`; `#33 waiting on your decision`; `iAveshh decided on #33`; `#33 AI approved · waiting on you`.
- **Decisions:** chips and rows show `◆<n>` next to H/M/L. The board shows a "Decision needed" strip at the top naming the change and who it is asked of, and the lane marks that change orange.
- **Comments panel:** clicking any chip or row opens that change's comments, as in the second mockup. Shown:
  - the AI findings, decisions first;
  - people's replies, with "→ guidance sent to the builder" under an answered decision;
  - the factory's own status comments.

  Each item shows its kind, file:line and state (waiting on you, open, fixed rN, answered rN, decided), plus a "Reply on GitHub" button that opens that exact comment. The card never posts or approves: the status app stays read-only.
- **Comment text is untrusted:** people outside the team can comment too. Like finding text, comment text reaches the card only through app-only `factory_poll`, never model-visible output. The status app reads comments with the GET-only client it already has.
- **Board figures** gain `AI review · avg rounds` (14-day trend).
- **What the model may see:** counts, round, green, e2e pass and fail counts, `file:line` (validated against the diff) and severity, in model-visible structuredContent. Finding titles, bodies, replies and e2e text are agent-written. They reach the card only through app-only `factory_poll` (like `latestLine`) and never reach any tool's text or model-visible structuredContent. A leak test covers it.
- **Data source:** `ai-review.json` at the pull request head; the status app reads it like `checkpoints.json`.

### Cost

Each reviewer run's cost is added to `cost.json` like any agent run. The board's spend figure includes it.

## Honest limits

- **Direct file writes.** `ai-review.json` is written only by the trusted step that runs right after the reviewer run. But the builder agent can write files directly in its own run, as with every record. The trusted step overwrites the record from the reviewer run's own output before persisting, and green is computed by the CLI, so a builder edit to the record never survives a persist. A person with push access can still forge it, as with `Factory-Verified-Code`. The human gates stay the security boundary.
- **Fallible reviewer.** The reviewer can be wrong. Findings are claims; the builder may answer a Low; a person can pause or override.
- **Browser checks are only as good as the spec's criteria**, and they stay inside localhost.
- **Bot protection** (CAPTCHAs) on the app blocks the browser. Teams then use `api` only.

## Testing

- **Offline (vitest):**
  - `nextStage` with and without `aiReview` (review, fix, green, stale green after a code push, the replies-only round, the pause, the override label, decisions waiting and answered, a reply from a login without write permission ignored);
  - the self-restart decision (restarts in `ai-review`/`ai-fix`, never at a human gate or after a failure);
  - findings validation (schema, out-of-diff lines moved to the body, capping, defang, dedupe);
  - green computed from findings;
  - review posting payloads (inline vs body, suggestion blocks, resolve calls) against a stubbed client;
  - e2e start and ready-timeout as a High finding;
  - config validation;
  - the status app (cards, decisions strip, comments panel switching between changes, counts, the leak test for finding and comment text).
- **On the trial repo:** one ticket with `aiReview` on through at least two rounds. Check:
  - the GitHub review and its line comments;
  - resolved threads;
  - the approved comment;
  - the cards;
  - the human gate afterwards.

  Record the results as observed, in a new acceptance section.

## Calls made while writing this (owner may change)

- **Order:** green comes before the existing high-tier human review and deploy approval. The person's "approve deploy and merge" is the existing deploy approval plus the client's merge rule. The order stays deploy, then merge.
- **The reviewer gets a narrow new tool allowance** (localhost HTTP, a headless browser screenshot command). The builder's allowances are unchanged.
- **`thorough` = two independent passes per round**, merged.
- **Green is bound to the CODE SIG.** A Low-only reply round re-reviews without re-verifying.
- **The no-progress pause** (same open findings and same code two rounds running), with `/factory` or an override label to continue.
- **Records:** `ai-review.json`, `ai-review-replies.json` and `ai-review-decisions.json` are reserved records.
- **Decisions:** answered by a reply from someone with write permission, recorded, and passed to the builder as guidance. The no-progress pause ignores decisions.
- **Self-restart:** `workflow_dispatch` from the trusted final step with `actions: write` (owner chose self-restart over a person nudging).
- **New stages:** `ai-review`, `ai-fix`, `await-decision`, `await-ai-review-help`; the review is all tiers when enabled.
- **After the builder check:**
  - the pause also fires when the same High or Medium stays open for 3 rounds;
  - local runs run the reviewer locally, and only CI posts;
  - AI green raises the time the human approvals must post-date;
  - the reviewer command is built at run time by the CLI;
  - harnesses that cannot limit HTTP to localhost refuse `use: [api]`;
  - the existing `verify` self-review and `pre-done` checkpoint stay, at small extra cost;
  - criteria are referenced by list position.

## Left to the builder

- The exact skill wording, and how `thorough` merges passes.
- The headless browser tool, chosen per harness (for example the Playwright CLI), within the allowance above.
- The GraphQL thread-resolution details, and how existing comments are matched to findings.
- File layout under `src/review/` (suggested) and the CLI subcommand names.

## Amendments 2026-12-20

The hardening batch changed these points. Exact rules: `2026-12-20-ai-reviewer-hardening-design.md`; the reasons: the audit (`2026-12-20-ai-reviewer-audit.md`) and the industry study (`2026-12-20-ai-reviewer-industry-research.md`).

- D1. A finding the factory cannot read is no longer thrown away in silence. `review record` reads findings leniently (a `null` or odd `line` is read as absent), takes at most 50 by severity, and counts what it still drops; any dropped entry opens the high finding `findings-dropped`, so the round is not green.
- D2. A carried finding is held to its record: file, title and severity cannot be changed by the reviewer (severity can be raised). On a high or medium about a file, `fixed` counts only when the CODE SIG changed.
- D3. The reviewer writes a verdict for every numbered acceptance criterion (`criteria` in `findings.json`) and trusted code checks that each has one: `criteria-unverified` and `criteria-unmet` are factory-computed high findings.
- D4. A finding may carry `evidence`; an open high or medium of the reviewer without it is posted with "No evidence given."
- D5. Each finding in the record has `raisedRound`, `closedRound` and `closedBy`, set by trusted code.
- D6. The skill `factory-review` gains rules to check before reporting, to read the code around the diff, and to compare each criterion before giving a verdict.
- A person's `/dismiss <id> <reason>` closes one finding of the reviewer: trusted code reads the comment, checks the author's write access and records the dismissal on the finding. Design `2026-12-20-ai-reviewer-dismiss-design.md`, plan `../plans/2026-12-20-ai-reviewer-dismiss.md`.
- The way out (plan Task 8). A round whose only blocking findings are `findings-dropped` or `criteria-unverified` goes to `await-ai-review-help`, not to `ai-fix`, and a person's `/factory` there runs the reviewer again on the same code.
