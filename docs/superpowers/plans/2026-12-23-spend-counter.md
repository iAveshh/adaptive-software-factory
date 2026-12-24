# Spend counter: plan

Design: `docs/superpowers/specs/2026-12-23-spend-counter-design.md`. Tests first in every task; one commit per task.

### Task 1: record (`src/evidence/cost.ts`, `src/harness/*`, `src/cli/facts.ts`)

- [x] `cost.ts` types: `Tokens { input, cacheWrite, cacheRead, output }` (non-negative safe integers), `Billing = 'api' | 'licence'`,
  `RunCost` gains optional `tokens`, `billing`, `failed`. `parseCost` checks them when present ('cost.json is corrupt' otherwise).
- [x] `extractTokens(result)`: sum of `modelUsage`; null when absent, empty or malformed. `extractCost`: null for the zeroed crash result (decision 5).
- [x] `parseRun` also returns `tokens` and `billing` (from the stream's `init` event: `api`, `licence`, or null; Copilot: both null).
- [x] `cost record`: writes tokens, billing (config `auth`) and `failed`. With `--stage`, a run that states no cost (also: empty or unreadable
  output) is added with `costUsd: null`, then refused as today. Without `--stage` nothing changes.

### Task 2: show on the pull request (`src/evidence/spend.ts` new, `src/cli/pr-body.ts`, `src/cli/facts.ts`, `src/ci/script.ts`)

- [x] `spend.ts`, pure: `summarize(record): Spend` (per agent in stage order, total, cost by billing, runs without a figure, and the part of
  `costUsd` that no run explains, shown as the row "Earlier runs"), `spendLine(s)`, `spendTable(s)`, `shortCount(n)` (`950`, `41.2k`, `1.2M`).
  Agents: draft-spec Spec, draft-plan Plan, build Build, verify Verify, ai-review AI review, second-look Second look, ai-fix AI review fixes,
  human-fix Requested fixes, ci-fix CI fixes, deploy Deploy check, anything else Other.
- [x] `PR_SOURCES` gains `cost.json`; `buildPrText` adds the line to the facts block and the table right after the block, also in the not-ready text.
  A corrupt file: `Spend: unknown (cost.json could not be read)`.
- [x] `cost show --change <id>` prints the line (nothing when there is no record). The deploy job's "deployed" and "deploy failed" comments carry it and the table;
  a failure of the command never changes the deploy's outcome.

### Task 3: local runs (`src/local/run.ts`, `src/local/run-steps.ts`, `src/local/spend.ts` new)

- [x] Every agent run that started ends in exactly one place: `cost.json` of the pushed commit, or the pending file (failed, timed out, interrupted, refused
  or not pushed; the second look too). Pending runs join the next `recordRun`; they leave the file only after the push succeeded.
- [x] Billing as in decision 4. A pending file that cannot be read or written is a warning, never a stop.

### Task 4: status app (`src/status-app/*`)

- [x] `ChangeView.spend` (null when not reported). The card's cost row and `changeText` say the billing; the one-change screen has the table.
- [x] `Health` gains totals per agent for the merged changes of the last 14 days, in the text and on the board. Labels say "at API prices".

### Task 5: docs and checks

- [x] `docs/cli.md`, `docs/workflow.md`, `docs/status-app.md`, `docs/onboarding.md` (where to see spend; licence figures), `README.md` (one line), `CHANGELOG.md` (an "Unreleased"
  section), `docs/decisions.md`, `docs/status.md`, `docs/handoff.md`, master plan (the "per-stage cost split" item).
- [ ] Independent review; full suite with the pipeline tests; typecheck; bundle; render the real `cost.json` files of the trial repositories.
