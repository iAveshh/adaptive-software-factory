# Front Door Batch 4 (`factory setup`) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A person who never read the factory's docs sets it up in a project with `factory setup`: at most six questions, one pull request, and the GitHub settings it needs.

**Architecture:** `setup` reads the project in a clean clone of the default branch and reads GitHub with the member's `gh`. It makes the install in the clone and checks it before anything changes. Then it lists the GitHub changes, asks once, makes them, and opens the pull request. A second run does what is still missing: the same list, computed again. There is no state file.

**Tech Stack:** TypeScript (Node 22), `git`, `gh`, vitest.

**Spec:** `docs/superpowers/specs/2026-12-21-front-door-design.md`, sections 3 ("setup"), 4.2, 4.3 and 7.

## Global Constraints

- Builders use Sonnet 5.6, each task is reviewed by a different agent on Opus 5.6. No Fable.
- `setup` only adds. It never edits or deletes an existing label, environment, branch rule or secret; a difference is shown with a link.
- Order: read, ask, install in the clone, validate, list and ask, change GitHub (the environment first, the secret last), push. A refusal before the list leaves nothing on GitHub.
- A secret's value never passes through this program: `gh secret set <NAME> --repo <repo>` runs on the member's terminal and asks for it itself. That needs a terminal on both sides (else `gh` reads standard input and can store an empty value); without one the command is printed instead.
- `--yes` accepts the suggested answers. Only `--yes-github` accepts the GitHub changes. Without a terminal a missing answer stops the command and names its flag.
- Text from the project and from GitHub goes through `plain`. A detected command is shown before use and never run.
- Nothing in the member's checkout changes. The command never merges or approves.
- Simple English. Each question fits on two lines and has a suggested answer.

## Decisions made here (the design left them open)

- **Questions, in this order:** (1) the detected commands; (2) who runs the agents; (3) does the factory deploy, and with which command; (4) the high-risk paths; (5) who reviews; (6) only for a private repository whose plan has no environment reviewers: use the weaker `label` approval? Visibility and plan are read before the questions, so 6 comes before the list. A question whose answer changes nothing is skipped: 5 is asked when there is a high-risk path or an environment approval.
- **Reviewers** are logins, at most six (GitHub's limit; `reviewers` takes no team). With `local`, the member opens the change's pull request and cannot approve it. So 5 then asks for somebody else; without one, no high-risk rule is written and the text says why.
- **The owner of the factory's files** (CODEOWNERS) is `--owner`, by default the member's login. It is not a question: it stands in the summary before the list.
- **Client name:** the repository's name, or `--client`. Not a question.
- **Members' own computers** writes `agents: []` and `localHarnesses: [claude-code]`, and needs no secret.
- **No high-risk path found:** the default is no high-tier rule, and `factory.yaml` keeps a commented example.
- **The answers go into the scaffold**, not through the YAML editor: a new file has no text of a person to keep.
- **Branch:** `factory-setup/install`. One name, so a second run finds the open pull request and says: merge it, then run this again.
- **Installed already:** no question about the project; only what is missing on GitHub, then the branch rule. `factory.yaml` is never changed: a wrong setting is named with its `factory settings set` line.
- **The branch rule** is a new ruleset, `factory: protect <branch>`, offered only when no rule and no classic protection requires a pull request. It requires a pull request, dismisses stale approvals, and blocks deletion and force pushes. One approval is required when two or more people can write; with one person it is 0, because nobody can approve their own pull request, and the text says so. Code-owner review only when the owner is a team. The text says that a deploy adds a commit, so a stale approval must be given again before the merge. The payload: target `branch`, `ref_name` include `~DEFAULT_BRANCH` only (pushes to `factory/*` stay free), rules `deletion`, `non_fast_forward` and `pull_request` with all five required parameters, no bypass list.
- **`check` learns this rule:** a `pull_request` rule with 0 approvals counts as "a pull request is required", with a note that nobody else can approve. Today it counts as missing (`approvalRules`).
- **"No" to the GitHub changes** stops: nothing on GitHub, nothing pushed.
- **Deploy secrets** are not asked. `--deploy-secret <NAME>` (repeatable) puts them in `deploy.secrets` and in the list; without it the last lines say how to add one.
- **Not an admin:** `setup` still opens the pull request, prints the GitHub changes as a list for an admin, with what could not be read as "check or set". An admin runs `factory setup` after the merge to make them.
- **Version of this batch:** 1.3.0.

## Review Focus

1. An environment, ruleset or label that already exists with other content is left as it is (GitHub's `PUT environments/<name>` replaces the reviewers of an existing one) (Task 2).
2. The first step on GitHub succeeds and the second fails: the message says what was done, and a second run does the rest (Tasks 2, 3).
3. A project where nothing is detected, a monorepo, or a repository without any commit: a clear question or refusal, never an invented command (Tasks 1, 3).
4. The person presses Ctrl-C at the secret prompt: no pull request with a set-up that cannot run without saying so (Task 3).
5. An organisation secret or an organisation policy already covers it, or forbids it (Task 2).
6. A single maintainer must not be locked out of their own repository (Task 2).

## Files

| File | Change |
|---|---|
| `src/install/install.ts` | `answers` for a first `factory.yaml` |
| `src/install/risk.ts` (new) | high-risk paths found in the tracked files |
| `src/member/github-setup.ts` (new) | the list of GitHub changes, and making them |
| `src/member/ask.ts` (new) | questions on the terminal; `askTerminal` moves here |
| `src/member/setup.ts` (new) | the command |
| `src/member/main.ts`, `check.ts` | the command; fixes that name it |
| `README.md`, `docs/onboarding.md`, `docs/cli.md`, `CHANGELOG.md`, version | documents, 1.3.0 |

---

### Task 1: Answers in the first `factory.yaml`, and high-risk paths

**Interfaces:** Produces:
```ts
// src/install/install.ts, in InstallOptions; refused when factory.yaml exists
answers?: {
  stack?: { testCommand: string; installCommand?: string; buildCommand?: string };
  runs: 'key' | 'licence' | 'local';
  deploy: { command: string; environment: string; approval: 'environment' | 'label'; secrets: string[] } | null;
  reviewers: string[];
  highRisk: string[];
};
// src/install/risk.ts
/** Glob patterns, at most 6, from the paths git tracks. */
export function highRiskPaths(files: readonly string[]): string[];
```

- [ ] **Step 1: Write the failing tests.** For each `runs` value, with and without deploy, reviewers and paths: the written file passes `validateConfigProblems` with no problem and holds no TODO for an answered question. `runs: 'local'` writes `agents: []` and `localHarnesses: [claude-code]`. `deploy: null` writes `gates.medium` and `gates.high` without `deploy` and keeps the placeholder block. Without `answers` the file is byte for byte as today. Values with quotes, `#`, `: ` and a newline are written as one string or refused.
- `highRiskPaths`: folders named `auth`, `payments`, `billing`, `migrations`, `security`, `infra`, `terraform`, at any depth, become `<path>/**`; test, vendor, build and `node_modules` folders do not count; a nested match is covered by its parent; case is ignored; a folder name with glob characters is escaped or left out.
- [ ] **Step 2: Run** `npx vitest run test/install.test.ts test/risk.test.ts`. Expected: FAIL. **Step 3: Implement.** **Step 4:** PASS, `npm run typecheck`. Commit: `install: a first factory.yaml from a person's answers`.

---

### Task 2: The GitHub changes

**Interfaces:** Consumes `needs` of `src/cli/settings.ts`. Produces:
```ts
/** Runs a program on the member's own terminal; its exit code. */
export type OnTerminal = (file: string, args: string[], env: Record<string, string | undefined>) => Promise<number>;
export interface Change { what: string; kind: 'label' | 'actions' | 'environment' | 'secret' | 'rule'; make(run: FullRunner, terminal: OnTerminal): Promise<void> }
export interface Look { changes: Change[]; differs: { what: string; link: string }[]; unknown: string[]; admin: boolean }
/** What this factory.yaml needs and GitHub lacks. Only GET requests. `rule`: also look at the branch rule. */
export async function look(p: Project, cfg: FactoryConfig, run: FullRunner, o: { rule: boolean }): Promise<Look>;
/** Makes them, the environment first and secrets last. Stops at the first failure, but a secret's failure stops nothing. */
export async function make(changes: Change[], run: FullRunner, terminal: OnTerminal): Promise<{ made: Change[]; failed?: { change: Change; why: string }; noSecret: string[] }>;
```

- [ ] **Step 1: Write the failing tests** with a stand-in `gh` that keeps state and records every call:
- a new repository: the needed labels, the Actions switch, the environment with its reviewers, the secret; the second `look` finds nothing. `look` sends only GET.
- the Actions switch: `PUT actions/permissions/workflow` with only `can_approve_pull_request_reviews: true`, so the token's default permission stays. An organisation that forbids it (409 or 403): one line that names the organisation's setting.
- the environment is read again right before `PUT`; if it now exists, nothing is sent. Reviewers are given by id (`GET users/<login>`). When GitHub still refuses the reviewers, the environment is read again, a leftover is named with its link, and a typed error lets `setup` ask for `label` and show the new list (with `factory:deploy-approved`).
- an existing environment without reviewers, an existing rule without stale-approval dismissal: under `differs` with its link, no write.
- the secret: `gh secret set` with the terminal's own streams, no value in arguments, environment or output; `GH_PROMPT_DISABLED` is taken out of its environment; the handler that removes the temporary folder on Ctrl-C is off while `gh` asks. Afterwards the line `gh secret set <NAME> --repo <repo>` is always printed, for a value that was empty or wrong, because GitHub shows only names. Found under the organisation: not asked. An answer that cannot be read is `unknown`, not a change.
- the rule: one writer gives 0 approvals and the reason; two give 1; code-owner review as decided; classic protection or any rule that requires a pull request: no offer; a plan without rulesets for private repositories: one line, no failure.
- `make` stops at a failure and says what was made and what was not.
- [ ] **Step 2: Run** `npx vitest run test/github-setup.test.ts`. Expected: FAIL. **Step 3: Implement.** **Step 4:** PASS, `npm run typecheck`. Commit: `factory setup: the GitHub settings a project needs, only added`.

---

### Task 3: `factory setup`

**Interfaces:** Consumes `answers`, `highRiskPaths`, `detectStack`, `look`, `make`, `cloneDefault`, `needWorkflowScope`, `openPull`, `propose`. Produces `export async function setup(argv: string[], cwd: string, run: FullRunner, deps?: SetupDeps): Promise<number | undefined>` with the flags `--repo --client --test --install --build --agents <key|licence|local> --deploy <command|none> --environment --deploy-secret (repeatable) --owner --reviewer (repeatable) --high-risk (repeatable, or none) --yes --yes-github --dry-run`.

- [ ] **Step 1: Write the failing tests:**
- a Node project, all suggestions accepted: the text of the design's sample, one pull request from `factory-setup/install`, the made GitHub changes, and what to do next.
- run again: with the pull request open it is named, and nothing is asked or changed; after the merge only what is missing is asked, then the branch rule; when all is there: `the factory is set up`, and how to start the first ticket.
- each answer by flag; `--yes` without `--yes-github` and without a terminal: the pull request is refused before any change, with the flag's name. `--dry-run`: the questions, the file and the list, nothing written.
- nothing detected: the test command is asked, with no suggestion; an empty answer stops. Monorepo markers of `also` are named.
- a detected or typed command goes through the check of today (plain commands, no shell characters) or is refused with the setting to write by hand. A deploy command is typed by the person, may hold any characters except a newline, and is shown again before the list.
- licence: the text says to run `claude setup-token` first and what to paste.
- a secret prompt that is left with Ctrl-C or fails: the pull request is still opened, its text and the last line say that the secret is missing and that `factory setup` finishes it.
- a plan without environment reviewers: the text about `label`, a question, then the install is rendered again with `approval: label`; "no" stops before the push.
- deploy without a high-risk path: reviewers are asked and the environment gets them. `local` with only the member as reviewer: no high-risk rule, with the reason.
- the project has required checks: the last lines say that GitHub does not start them on the factory's pull requests, and how to start them (onboarding, prerequisite 5).
- `GH_HOST` is github.com for `setup` too.
- refused with one plain line: a fork; an empty repository; no write access; a login without the `workflow` permission; a branch `factory-setup/install` without a pull request.
- warnings and suggestions of the install are in the pull request, not on the terminal, except those that stop a run.
- [ ] **Step 2: Run** `npx vitest run test/member-setup.test.ts`. Expected: FAIL. **Step 3: Implement.** **Step 4:** PASS with `test/member*.test.ts`, `npm run typecheck`. Commit: `factory setup: from a project to a running factory`.

---

### Task 4: `check`, documents and version

- [ ] **Step 1:** Failing tests: `check` names `factory setup` for a project without the factory and for every missing label, switch, environment and secret; `factory --help` no longer says "not available yet".
- [ ] **Step 2:** Implement. The README's first page becomes: install the package, `factory setup`, merge, `factory setup`, first ticket. `docs/onboarding.md` keeps the way by hand below. Version 1.3.0 with its `CHANGELOG.md` section.
- [ ] **Step 3: Run** `npx vitest run test/member*.test.ts test/doc*.test.ts test/release.test.ts test/package.test.ts && npm run typecheck`. Expected: PASS. Commit: `factory setup: check and the documents name it`.

---

### Task 5: Whole check and real rows

- [ ] **Step 1:** Main suite, pipeline tests and the Windows job on GitHub; a different Opus 5.6 agent reviews the whole branch.
- [ ] **Step 2:** A fresh agent that is given only the README's first page and a stand-in GitHub sets up a sample project. Every point where it stops is a defect.
- [ ] **Step 3:** Rows in `acceptance/front-door.md`. They change repository settings, so they run on the owner's computer:

| Row | What | Passes when |
|---|---|---|
| FS1 | `setup` on a new private repository, API key | pull request, labels, switch and secret are there; after the merge the second run finishes |
| FS2 | the first ticket there | reaches a merged change |
| FS3 | `setup` with the licence on another repository, and its first ticket | the same |
| FS4 | deploy with an environment on a plan without reviewers | the `label` question comes before the list; if GitHub made anything before refusing, it is named |
| FS5 | `setup` on the trial repository | nothing existing is changed |

- [ ] **Step 4:** Master plan, handoff and status page.
