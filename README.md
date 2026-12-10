# Adaptive Software Factory

A reusable, end-to-end delivery pipeline for a consultant working in client repositories: a client's ticket goes through spec, plan, build, verify and deploy, done by an AI coding agent (Claude Code or GitHub Copilot, signed in with an API key or a licence) inside GitHub Actions, with humans approving every gate that matters. "Adaptive" means it fits each client's stack, risk rules and approvals through one `factory.yaml`, without forking.

## Two planes

- **Client plane** (this repository's output, installed per client): the factory CLI (`.factory/factory.mjs`), the stage skills and reviewer agent per harness, and a generated workflow (`.github/workflows/factory.yml`). Client code never leaves the client's repository and CI.
- **Lab plane** (the consultant's own, out of scope for Phase 1): improves the factory from opt-in metrics and golden tasks and ships new versions. See the design spec.

## How a change flows

Label an issue `factory` -> the agent drafts the spec -> a human approves (`factory:spec-approved`) -> the agent drafts the plan -> a human approves (`factory:plan-approved`) -> the agent builds, the workflow runs the tests itself, the agent verifies and reviews -> high tier: a configured reviewer approves the PR -> the deploy is approved (the protected environment's reviewers, or on plans without them the weaker `factory:deploy-approved` label) -> a human merges. The workflow re-derives the risk tier, persists evidence and runs the deploy with trusted code; the agent can only write evidence and record checkpoints. The trusted test run is a QUALITY CONTROL, not a security gate: the tests (and the deploy command) are code the agent wrote, they run with the runner's UID and can read tokens through `/proc` or leave a daemon behind, and the deploy.secrets of the protected environment reach agent-authored code in the deploy step. The security gates are the human approvals, the deploy approval and the deploy-time check that the deployed commit is the verified one. Details: `docs/workflow.md`.

## Sign-in and deploy approval

`factory.yaml` picks the harness and how it signs in (API key, OpenRouter or another OpenAI-compatible key, Claude licence, Copilot licence or organisation Copilot), and `deploy.approval` (`environment` or `label`). Table and trade-offs: `docs/onboarding.md`. None of the sign-ins has run against a real provider yet.

## Layout

| Path | What |
|---|---|
| `src/` | the factory CLI (`src/cli`), config schema, risk tiers, gates, evidence, checkpoints, deploy adapter, GitHub client, harness adapters, workflow renderer (`src/ci`), installer |
| `core/` | the portable core: six stage skills, the `reviewer` agent and `AGENTS.md`, identical bytes for every harness |
| `test/` | the offline suite: unit tests, executed workflow scripts against local bare repos with stub `gh`/`claude`/`copilot`, a multi-job pipeline test, cross-harness conformance |
| `scripts/` | `bundle.mjs` (single-file CLI bundle), `acceptance-check.ts` |
| `acceptance/` | owner runbooks (`phase1.md` Claude Code, `phase1b.md` Copilot) and their result templates |
| `sample-app/` | a small TypeScript todo app with a sandbox deploy, the proof client |
| `docs/` | onboarding, workflow, CLI reference, status, decisions, third-party registry, harness research, the design spec and plan |

## Commands

Requires Node 22 or later.

```
npm ci
npm test                 # the offline suite (vitest)
npm run typecheck        # tsc --noEmit
npm run bundle           # writes dist/factory.mjs
npm run check:third-party
node dist/factory.mjs install --harness claude-code --target <client-repo> --client "<name>" --owner @<org>/<team> [--auth <sign-in>] [--model <id>]
```

## Read next

- `docs/onboarding.md`: installing the factory into a client repository, prerequisites and first run.
- `docs/workflow.md`: the generated workflow, gates, trust model and defence layers.
- `docs/cli.md`: every CLI subcommand.
- `docs/status.md`: what is built, what is tested, what is NOT verified, deviations from the spec, owner actions.
- `docs/decisions.md`: every decision and its cost if wrong.
- `acceptance/`: the owner acceptance runbooks.
