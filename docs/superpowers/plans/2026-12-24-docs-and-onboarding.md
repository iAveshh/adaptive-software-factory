# Docs and onboarding: plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax.

**Goal:** a newcomer reaches their first merged ticket from one page, sees how zenith-forge works in one picture, and finds every extra on its own short page.

**Approved by the owner on 2026-12-23:** the picture (third version) and this page structure ("yes, arch if fine, update alongside all the docs and read me"). Merging still needs their own yes. This carries out "Reminder: bring the factory docs up to date once everything works" in `2026-12-13-close-decisions-and-real-system-checks.md`.

**How it is built:** one branch, one pull request, one commit per task. Sonnet agents write, a different Opus agent checks each page against the code, then a fresh agent follows the new pages as a newcomer.

## Global constraints

- The code on `main` is the truth. Check every command, flag, label, file name, default and message against `src/`, `core/` or a run of the CLI. Where an old page and the code differ, the code wins.
- Names: zenith-forge is the product, repository and package; `zforge` is every part. `test/old-name.test.ts` must pass.
- Short, simple English. Sentences under about 20 words. Say "you". One page answers one question and starts with the answer. No long dashes, no slogans, no "simply" or "just". Explain a word the first time it is used.
- The `zforge` command comes first. The way by hand is one guide.
- No history on user pages: no dates, pull request numbers, "owner decision", row ids or "batch". What is proven and what is not lives in `docs/status.md`; a user page may say in one sentence that something is early, with a link.
- The repository is public: no e-mail address, no Jira site name, no personal detail.
- Nothing a user needs may get lost: every fact in an old section is moved, or is left out on purpose because it is wrong, repeated or history. Safety limits are never softened.
- Links are relative and must resolve, anchors too.

## Page map

| Old place | New place |
| --- | --- |
| README: set up, how it works, daily use | `README.md` (one to two screens), `docs/get-started.md`, `docs/daily-use.md`, `docs/how-it-works.md` |
| README: security model; troubleshooting; cases it handles; what it does not do | `docs/security.md`; `docs/troubleshooting.md`; `docs/how-it-works.md` (cases, limits) |
| README: development, repository layout | `docs/maintainers.md` |
| onboarding: With one command | `docs/get-started.md` |
| onboarding: Ask the assistant | `docs/guides/assistant.md` |
| onboarding: Prerequisites, Install, Fill in zforge.yaml, Action pins | `docs/guides/set-up-by-hand.md` |
| onboarding: Sign-in options, Claude Code terms | `docs/guides/sign-in.md` |
| onboarding: Using Copilot, Moving off OpenCode | `docs/guides/copilot.md` |
| onboarding: Deploy approval | `docs/guides/deploy.md` |
| onboarding: Updating | `docs/guides/updating.md` |
| onboarding: Outside services, Local services | `docs/guides/services.md` |
| onboarding: Your CI in the loop | `docs/guides/your-ci.md` |
| onboarding: AI review | `docs/guides/ai-review.md` |
| onboarding: Network limits | `docs/guides/network.md` |
| onboarding: Local runs, On Windows | `docs/guides/local-runs.md` |
| Jira parts of workflow, cli and settings | `docs/guides/jira.md` |
| onboarding: First run, commands, features in several pull requests, documentation standard | `docs/daily-use.md` |
| onboarding: When the guard fails | `docs/troubleshooting.md` |
| onboarding: known-bug set, Proving the install, Make a release | `docs/maintainers.md` |
| `docs/architecture.html` | removed; `docs/how-it-works.md` replaces it |
| `docs/onboarding.md` | stays as a short index: release 2.0.0 prints links to it (`#prerequisites`), so each heading a message names stays and points to its new page |

## Tasks

- [ ] **1. Picture.** `docs/images/architecture-light.svg`, `architecture-dark.svg`, drawn by `scripts/draw-architecture.mjs`; icon and font licences noted in `docs/third-party.md`.
- [ ] **2. First pages.** `README.md`, `docs/get-started.md`, `docs/daily-use.md`, `docs/how-it-works.md`, `docs/security.md`, `docs/troubleshooting.md`.
- [ ] **3. Guides A.** `docs/guides/`: `set-up-by-hand.md`, `sign-in.md`, `copilot.md`, `deploy.md`, `updating.md`, `assistant.md`.
- [ ] **4. Guides B.** `docs/guides/`: `ai-review.md`, `your-ci.md`, `services.md`, `network.md`, `jira.md`, `local-runs.md`.
- [ ] **5. Maintainer and reference pages.** `docs/maintainers.md` (new), `docs/status.md`, `docs/handoff.md`, `docs/cli.md`, `docs/workflow.md`, `docs/status-app.md`, the master plan's reminder section.
- [ ] **6. The seam.** `docs/onboarding.md` as an index; messages and comments in `src/` and `core/` that name a moved section; the tests that read the old places; a test that every link in `README.md`, `docs/*.md` and `docs/guides/*.md` resolves. A test keeps what it proves and only changes where it looks.
- [ ] **7. Check.** An Opus agent that wrote none of it checks every page against the code; findings are fixed and checked again.
- [ ] **8. Newcomer test.** A fresh agent sets up an empty project from the README and `docs/get-started.md` alone, as far as it can without a real GitHub repository, and lists every place it got stuck.
- [ ] **9. Full tests**, long pipeline tests included; then the pull request.

## Review focus

- A reader with an old link (`docs/onboarding.md#prerequisites`) must land on something useful.
- A reader without admin rights on the repository, or on a private repository with a free plan, must learn early what will not work.
- A project without a deploy command must not be told to approve a deploy.
- Windows readers need the steps that differ.
- A security limit that was on the README must be reachable in one click from it.
