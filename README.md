# zenith-forge

You write a ticket in your GitHub repository, and an AI coding agent writes the spec (what will be built), the plan (how) and the code, and checks them. You approve the steps that matter, and you merge the result.

## Set it up

You need:

- a project in a GitHub repository that you can write to, with GitHub Actions (for the GitHub settings you must be its admin, or ask one);
- [Node 22](https://nodejs.org) or later, git, and the [GitHub CLI](https://cli.github.com), signed in: `gh auth login`, then `gh auth refresh -s workflow`;
- an Anthropic API key or a Claude subscription, to pay for the agent.

**1. Install zforge** on your computer, once:

```bash
npm install -g https://github.com/iAveshh/zenith-forge/releases/download/v2.0.0/zenith-forge-2.0.0.tgz
```

This gives the `zforge` command. The [releases page](https://github.com/iAveshh/zenith-forge/releases) shows the newest version. How to check the download first: [`docs/onboarding.md`](docs/onboarding.md#from-a-release). This page describes the `main` branch, which can be ahead of the newest release: `CHANGELOG.md` says what each version has.

If you installed the package under the old name (1.x), remove it: `npm uninstall -g adaptive-software-factory`. Its `factory update` does not lead here: it says `could not download release ...: check your network and run this again`. A project set up with 1.x keeps its old files and is not moved. Do not run `zforge setup` or `zforge install` in it while they are there: both workflows would run. First remove `factory.yaml`, `.factory/`, `.github/workflows/factory.yml`, the `factory-*` skills, the ticket form `factory-change.yml`, the hooks that call `.factory/`, and the marked `adaptive-factory` blocks in `AGENTS.md`, `CODEOWNERS` and other files. To keep your settings, rename `factory.yaml` to `zforge.yaml` instead of removing it, and rename `factory-packs/` to `zforge-packs/` if you have it; `factory-evidence/` holds old records and can stay.

If your computer does not allow a global install, clone this repository, run `npm ci` and `npm run bundle` in it, and write `node <zforge folder>/dist/zforge-member.mjs` where this page says `zforge`.

**2. Set up your project.** In a clone of it:

```bash
zforge setup
```

It reads your project, asks a few questions with a suggested answer each, lists the GitHub settings it would add, asks before it adds them, and opens one pull request. It never edits or deletes a setting that is there, and your checkout is not changed.

**3. Merge that pull request**, then run `zforge setup` again. It lists what is still missing, such as the rule that protects your main branch, and asks again before it adds it.

**4. Open your first ticket.** That second run ends with the address of a new issue: give it the label `zforge`. zforge opens a pull request with its spec; read it and add the label it asks for.

**Later:**

```bash
zforge check                          # what is missing or wrong, and the fix
zforge settings                       # the settings; change one: zforge settings set <name> <value>
zforge update                         # move to a newer zforge version, with a pull request
```

**Or just type `zforge` and ask.** In a clone of your project, the assistant answers in plain words, for example:

- "what is missing?"
- "why is change 31 stuck?"
- "use Sonnet 5.6 for reviews"

It needs Claude Code 2.1.248 or later. It can prepare a pull request for a setting or an update; it asks you before it opens one, and a person merges it. What it can do and read: [`docs/onboarding.md`](docs/onboarding.md#ask-the-assistant).

How it fits your project: one file, `zforge.yaml`, says which agent runs, how it signs in, what the test and deploy commands are, which paths are risky and who must approve.

**Contents:** [Set it up](#set-it-up) · [Status](#status) · [How it works](#how-it-works) · [Set up by hand](#set-up-by-hand) · [Configuration](#configuration) · [Daily use](#daily-use) · [Cases it handles](#cases-it-handles) · [What it does not do](#what-it-does-not-do) · [Security](#security-model-and-limits) · [Troubleshooting](#troubleshooting) · [Development](#development)

## Status

Early. Read this before relying on it.

- **Run on real GitHub:** with Claude Code and the `label` deploy approval, tickets went from spec to a sandbox deploy. The protected-environment approval was seen once, on a public repository.
- **Trial on a real app:** on a public copy of an existing project, with branch protection and its own CI, two tickets went from issue to merge. The first needed several fixes to zforge; the second needed none. Open findings: [`acceptance/trial-install-results.md`](acceptance/trial-install-results.md).
- **Sign-ins tried for real:** `anthropic-key` with Claude Code; `claude-licence` (spec stage only) and `openrouter-key` (that run stopped part-way when the credit ran out) with Claude Code. No other sign-in, and nothing on Copilot, has run against a real provider.
- **OpenCode is no longer supported** (removed 2026-12-16; see [`docs/decisions.md`](docs/decisions.md)). Use Claude Code or Copilot.
- **Everything else is tested against stand-ins** for GitHub and the agent tools. That proves zforge behaves as designed, not that real tools behave as assumed.
- **Not yet exercised for real:** `zforge setup` (rows FS1 to FS5 in [`acceptance/front-door.md`](acceptance/front-door.md)), the assistant with an API key or on macOS (row FA1 in [`acceptance/assistant.md`](acceptance/assistant.md); FA2 to FA5 passed with a licence on Linux, FA6 on Windows), Copilot and the weekly `health` job (GitHub started no scheduled run). The rewind of a protected-file change has been seen once, with an outside push standing in for the agent.

Details: [`docs/status.md`](docs/status.md) and [`acceptance/phase1-results.md`](acceptance/phase1-results.md).

## How it works

```mermaid
flowchart TD
  T([Issue labelled zforge]) --> S[Agent writes spec]
  S --> G1{Person approves spec}
  G1 --> P[Agent writes plan]
  P --> G2{Person approves plan}
  G2 --> B[Agent builds code and tests]
  B --> V[Agent verifies; workflow runs the tests itself]
  V --> H{High risk?}
  H -- yes --> R{Named reviewer approves the PR}
  H -- no --> G3
  R --> G3{Person approves deploy}
  G3 --> D[Workflow deploys the verified code]
  D --> M([Person merges])
```

- **Agents write.** They work on a branch named `zforge/<change-id>` and cannot change the workflow, zforge's files or the configuration.
- **The workflow checks.** The tool and configuration that judge a run are always taken from your default branch, never from the branch under work.
- **People approve.** Bot approvals do not count, and an approval goes stale when what was approved changes.
- **Everything is recorded** in `zforge-evidence/<change-id>/` on the branch: `spec.md`, `plan.md`, `test-result.json`, `review.md`, `security.md`, `cost.json`, `deploy.json` and more.

### Risk tiers

Every change gets a tier from the paths it touches and its labels. The agent can raise a tier, never lower it. With the default gates:

| Tier | Spec approval | Plan approval | Named reviewer | Deploy approval |
|---|---|---|---|---|
| low | yes | no | no | does not deploy |
| medium (default) | yes | yes | no | yes |
| high | yes | yes | yes | yes |

### What gets installed in your repository

| Path | What |
|---|---|
| `zforge.yaml` | your settings (written once, never overwritten) |
| `.zforge/zforge.mjs` | the zforge tool, a single file |
| `.zforge/prelude.sh` | shell code all trusted workflow steps share; each step checks its hash before running it |
| `.github/workflows/zforge.yml` | the generated workflow |
| `.claude/`, or `.github/skills` and `.github/agents` | the stage instructions and reviewer, for Claude Code or Copilot |
| `.github/ISSUE_TEMPLATE/zforge-change.yml` | the ticket form (Jira field only when `jira` is set) |
| `AGENTS.md`, `CODEOWNERS` | a managed block is added; your own content is kept (`CODEOWNERS` only with `--owner`, in the file GitHub already reads: `.github/`, the root or `docs/`) |
| `CLAUDE.md` (Claude Code) or `.github/copilot-instructions.md` (Copilot) | one line pointing at `AGENTS.md` is added; your own content is kept |

## Set up by hand

The same result as `zforge setup`, step by step.

### Requirements

- A GitHub repository, with GitHub Actions and GitHub-hosted (or ephemeral) runners.
- Node 22 or later and the [GitHub CLI](https://cli.github.com) on the machine you install from.
- With code-owner review required for admins too, a second code owner: one person cannot merge their own zforge install or update.
- One agent sign-in (see [Agents and sign-ins](#agents-and-sign-ins)).
- For the strongest gates: branch protection on the default branch and a GitHub environment with required reviewers. Some plans do not offer these on private repositories.

### 1. Get zforge

The way in is the release package, which needs no copy of this repository. The first release under this name is 2.0.0:

```bash
npm install -g https://github.com/iAveshh/zenith-forge/releases/download/v<version>/zenith-forge-<version>.tgz
```

It gives the `zforge` command: write `zforge` where the steps below write `node dist/zforge.mjs`. How to check the download: [`docs/onboarding.md`](docs/onboarding.md#from-a-release).

After the merge of a `zforge update`, run `zforge update --open-changes` to bring the open changes up to date.

To use what is on `main` before its release, build it in a checkout of this repository:

```bash
npm ci
npm run bundle
```

`node dist/zforge.mjs` has no `setup`, `check`, `settings set` or `update`: without the installed package, run them as `node <zforge folder>/dist/zforge-member.mjs <command>` in your project.

### 2. Install it into your project

Use a clean branch of your project, for example `zforge-onboarding`:

```bash
node dist/zforge.mjs install \
  --harness claude-code \
  --auth anthropic-key \
  --target /path/to/your-project \
  --client "your-project" \
  --owner @your-username
```

Add `--model <model-id>` to choose the model (a small model keeps trial runs cheap). For Copilot use `--harness copilot`.

### 3. Fill in `zforge.yaml`

Resolve every `# TODO`: the test command, the deploy command, your reviewers and your risky paths. Then, in your project:

```bash
node .zforge/zforge.mjs validate-config
```

It prints `ok` when the file is complete.

The stack commands, the agent and the sign-in are written into the workflow. Once the install is merged, change them with `zforge settings set <name> <value>`: its pull request holds the workflow too. By hand, **run the install again after changing any of them** (`--target <client-repo>` is enough). One exception: with Claude Code, a changed `model` needs no re-install. The installer reads your default branch from `origin`; if it warns that it could not, pass `--default-branch`.

If your project uses Prettier, the installer adds its files to `.prettierignore`. If it uses ESLint, add `.zforge/**` to the ignores yourself.

### 4. Merge and set up GitHub

Commit the installed files and merge them into your default branch. The workflow reads its settings only from there. Then:

```bash
gh secret set ANTHROPIC_API_KEY --repo <owner>/<repo>
gh label create zforge --repo <owner>/<repo>
gh label create zforge:spec-approved --repo <owner>/<repo>
gh label create zforge:plan-approved --repo <owner>/<repo>
gh label create zforge:deploy-approved --repo <owner>/<repo>
gh label create zforge:local --repo <owner>/<repo>   # only needed with localHarnesses
```

(`zforge:deploy-approved` is only needed with `deploy.approval: label`. Use your sign-in's secret name; the installer prints it.)

In the repository settings:

- **Actions → General:** turn on "Allow GitHub Actions to create and approve pull requests".
- **Branches:** protect the default branch (require code-owner review, block direct pushes).
- **Environments:** create the one named in `deploy.environment` and add required reviewers.

The full procedure, including the action pins: [`docs/onboarding.md`](docs/onboarding.md).

## Configuration

Every setting, its default and where it lives (also secrets, labels and repository settings): [`docs/settings.md`](docs/settings.md).
To change one: `zforge settings set <name> <value>`, which opens a pull request.
To see what your project set and what it still needs: `node .zforge/zforge.mjs settings --remote --repo <owner>/<repo>`.

A complete `zforge.yaml` for a TypeScript project:

```yaml
client: "my-project"
agents:
  - harness: claude-code
    auth: anthropic-key
    # model: <model-id>
stack:
  language: typescript
  installCommand: npm ci        # runs without any secrets
  testCommand: npm test
  buildCommand: npm run build
codeHost:
  kind: github
  defaultBranch: main
deploy:
  adapter: command
  command: node scripts/deploy.mjs
  environment: staging
  approval: environment         # or: label
  secrets: [DEPLOY_TOKEN]       # given to the deploy step only
reviewers: [your-username]      # required when anything can be high risk
tiers:
  default: medium
  rules:
    - tier: high
      paths: ["src/auth/**", "src/payments/**"]
    - tier: low
      paths: ["docs/**"]
```

- `installCommand`, `testCommand` and `buildCommand` must be plain commands, without `;`, `|`, `&`, `$` or redirects.
- The agent can run exactly those project commands. If you want it to type-check, make that part of the test or build command. It cannot run your formatter, so your own CI is what checks formatting.
- A project that must build before it tests needs one script that does both.
- Other languages: Python, Go, Rust, Java (Maven) and .NET install and test on GitHub's runner by configuration alone (`acceptance/portability.md`). Whole tickets have run on a TypeScript and a Python project. Ruby is not supported yet.

### Agents and sign-ins

| `auth` | Agent | Repository secret | Notes |
|---|---|---|---|
| `anthropic-key` | Claude Code | `ANTHROPIC_API_KEY` | Anthropic API key |
| `claude-licence` | Claude Code | `CLAUDE_CODE_OAUTH_TOKEN` | token from `claude setup-token` |
| `openrouter-key` | Claude Code | `OPENROUTER_API_KEY` | `model` must be an `anthropic/...` id |
| `openrouter-key` | Copilot CLI | `OPENROUTER_API_KEY` | `model` required |
| `openai-compatible` | Copilot CLI | the name you set in `secret` | needs `baseUrl`, `secret`, `model` |
| `copilot-licence` | Copilot CLI | `COPILOT_GITHUB_TOKEN` | token with only "Copilot Requests" |
| `copilot-org` | Copilot CLI | none | billed to the organisation |

Copilot also needs `version` (the exact CLI version you tested). Change the agent or sign-in with `zforge settings set`, several at once where they belong together; by hand, run the install again (`--target <client-repo>` is enough) and commit the workflow. With Claude Code, a changed `model` alone needs no re-install.

A personal licence token stored as a repository secret pays for **every** run on that repository, whoever opened the ticket. For a team, use an API key or `copilot-org`.

### Local runs

**AI review (on by default with Claude Code).** When the agent is Claude Code (CI agent and local harnesses), `aiReview.enabled` is on unless `zforge.yaml` sets it to `false`; with Copilot it is off and cannot be turned on. A read-only AI reviewer checks each change against its spec, plan and diff, and can run the app to check it end to end. It posts line comments on the pull request, loops with the builder until no high or medium finding is open and every decision has a person's answer, then posts an approved comment. A person then reviews once. See "AI review" in `docs/workflow.md` and `docs/onboarding.md`. It is built and tested offline; it has not yet been seen on a real repository.

A member can run the agent stages on their own machine instead of in CI: `node .zforge/zforge.mjs run --issue 12`. List the allowed harnesses in `localHarnesses`. A team with no model credential in GitHub sets `agents: []`. zforge pushes the result as the member, labels the change `zforge:local`, and CI runs the tests and records the evidence without an agent. There is no sandbox on the member's machine: run it in a container. The agent's own tool rules deny `gh` and push, but code it writes and runs through an allowed command (the test command) runs with the member's `gh` login and could add approval labels as them, so for low and medium tiers a local change rests on that member alone: teams using local runs should keep `deploy.approval: environment`. Details and limits: [`docs/onboarding.md`](docs/onboarding.md), "Local runs".

### Deploy approval

- **`environment`** (default): a required reviewer approves the deploy job on a protected GitHub environment. If the environment has no required reviewers, the deploy is refused.
- **`label`**: for plans without required reviewers. A person adds `zforge:deploy-approved` to the pull request. This is **weaker**: it is only as safe as your default branch, and someone with push access could forge the record it is checked against.

## Daily use

| You do | zforge does |
|---|---|
| Open an issue and label it `zforge` | writes the spec, opens a pull request |
| Read the spec, add `zforge:spec-approved` to the pull request | writes the plan |
| Read the plan, add `zforge:plan-approved` | builds, tests, reviews |
| High risk: a named reviewer approves the pull request, then comment `/zforge` | resumes |
| Approve the deploy (environment, or add `zforge:deploy-approved`) | tests again, deploys, records it |
| Run your own CI, then merge the pull request. Close the issue | |

Any person with write access can approve a spec or a plan. With `approvals.reviewersOnly: true` in `zforge.yaml`, only a login listed in `reviewers` can; the deploy label is not limited.

- Comment `/zforge` on a pull request to run the current stage again.
- To change a spec or plan, edit it on the branch. The matching approval goes stale and you approve again.
- Several people can work on different changes at once; each has its own branch, evidence and run queue.
- Pushes by zforge do not start your own CI workflows. Close and reopen the pull request to start them.
- Approval labels go on the **pull request**. On the issue they do nothing.

Use the **Zforge change** form when you open an issue (add the `zforge` label yourself). Specs and pull-request descriptions follow a fixed set of headings, and zforge adds measured facts (size, tests, tier) to the pull request; see [the documentation standard](docs/onboarding.md#the-documentation-standard). With `jira.projectKey` set, every ticket, spec and pull request carries a Jira id.

A good ticket states acceptance criteria. See the examples in [`sample-app/acceptance-tickets/`](sample-app/acceptance-tickets/).

## Cases it handles

These behaviours are covered by the offline tests. Only some have been seen on real GitHub: see [`docs/status.md`](docs/status.md).

| Situation | What happens |
|---|---|
| Tests fail, or the agent claims they passed | The workflow runs the tests itself; a failing result blocks verify and deploy |
| The agent run fails or builds nothing | Not counted as built; the next run builds again |
| Spec or plan changes after approval | The approval is stale |
| A bot, or someone without write access, adds an approval | Ignored |
| With `approvals.reviewersOnly`, someone who is not in `reviewers` adds a spec or plan approval | It does not count, and a comment says who can approve |
| The agent tries to lower the risk tier | No effect |
| The agent changes the workflow, config or its own rules | The branch is rewound and the run fails with a comment |
| Someone pushes code after verification | It is verified again before it can deploy |
| Someone pushes while the deploy waits for approval | The deploy is refused |
| A high-risk approval was given on older code | It does not count |
| A protected file changed on the default branch | Merge the default branch into the zforge branch, then it verifies again |
| The secret is missing, or the sign-in or stack commands changed without re-installing | The run stops before the agent starts |
| The ticket contains instructions aimed at the agent | The text is passed as untrusted data, in a file |
| A stage makes no progress | The job fails instead of looping |
| A pull request from a fork | Skipped |

## What it does not do

- **No OpenCode:** its support was removed on 2026-12-16. A `zforge.yaml` that still names it fails with "OpenCode support was removed (2026-12-16); use claude-code or copilot". Files an earlier install wrote (`opencode.json`, `.opencode/`) stay in place and stay protected; the install warns about them, and you delete them in a reviewed commit.
- **Not built yet:** running a stage on your own machine with your own login, falling back to a second agent, and requiring a second person to approve. An [approved design](docs/superpowers/specs/2026-12-10-any-provider-any-harness-design.md) covers these.
- **Deferred:** Cursor.
- **GitHub only.** No GitLab, Bitbucket or Azure DevOps.
- **No production release flow.** It deploys the pull request branch to a staging or sandbox environment before merge. Do not point it at production.
- **No cost figure on Copilot**: none is reported.
- **No self-improvement loop yet** (planned as a later phase).

## Security model and limits

The real gates are the human approvals, the deploy approval, and the deploy-time check that the deployed code is the verified code.

The trusted test run is a QUALITY CONTROL, not a security gate. The tests, install scripts and deploy command are code the agent can change, and they run as the same user as the workflow, so they can read tokens and may leave a process behind. This means `deploy.secrets` do reach agent-authored code during the deploy step.

So:

- Give the agent and the deploy **low-limit, narrow credentials**.
- Point deploys at **staging or a sandbox**.
- Use **ephemeral runners** only.
- **Read the diff** before approving, especially without branch protection or environment reviewers.
- Copilot offers **weaker** restrictions on the agent than Claude Code.
- With OpenRouter or another third-party endpoint, the job's GitHub token can reach that provider if the agent prints it.
- Local runs (`zforge run`): the agent's `gh` and push denials bind only its own tool calls. Code it writes and runs through an allowed command runs with the member's `gh` login and git credentials, and can add approval labels as the member; a container does not change that. Low and medium tiers then rest on the member alone: use `deploy.approval: environment`, and a second reviewer for the high tier.

Full trust model: [`docs/workflow.md`](docs/workflow.md).

## Troubleshooting

| Symptom | Fix |
|---|---|
| No pull request appears after the spec | Turn on "Allow GitHub Actions to create and approve pull requests" |
| Run stops: secret is empty | Set the secret the installer named |
| Run stops: re-run the zforge install | You changed the agent, sign-in or stack commands; install again and commit |
| Adding an approval label does nothing | Add it to the pull request, not the issue |
| Your CI shows no checks on zforge's pull request | Close and reopen it |
| A run marked failed, with no jobs, after zforge pushed | Seen in the trial; nothing ran in it |
| Deploy refused: environment has no required reviewers | Add reviewers, or set `deploy.approval: label` and install again |
| "Protected files differ from the default branch" | Make that change on the default branch through a reviewed pull request |
| Agent is denied a command it needs | Add it to the test or build command |
| `zforge install` refuses: stale registry | Re-review the entries in `third-party.json` (every 180 days) |

Each run logs what the agent said and what it was denied.

**Updating:** in your clone, run `zforge update`, merge its pull request, then run `zforge update --open-changes`.

Without the package: pull this repository, `npm run bundle`, and run `node <zforge folder>/dist/zforge-member.mjs update` in your project (and `update --open-changes` after the merge). By hand instead: `node dist/zforge.mjs install --target <client-repo>`. You do not repeat the other flags. Files you edited are skipped with a warning. Then merge the default branch into any change that is still open.

## Development

```bash
npm ci
npm test                  # offline suite (vitest); takes about 50 minutes
npm run typecheck
npm run bundle            # writes dist/zforge.mjs
npm run check:third-party
```

| Path | What |
|---|---|
| `src/` | the zforge tool: commands, config, risk, gates, evidence, agent adapters, workflow generator, installer |
| `core/` | stage skills, reviewer agent and `AGENTS.md`, shared by all agents |
| `test/` | offline tests, including the whole pipeline against local repositories |
| `sample-app/` | a small TypeScript app used as the trial project |
| `acceptance/` | runbooks for proving it on real GitHub, and their results |
| `docs/` | onboarding, workflow, command reference, status, decisions, design |

It is written in TypeScript and bundled to one file so that a workflow can run it with Node alone. Much of the protection logic is shell script that the generator writes into the workflow.

## Status app

A local MCP App that shows zforge's changes as cards in a chat app that supports MCP Apps (Claude Desktop, VS Code). It is read-only. Claude Code is untested: where a host cannot show the card, the tools fall back to plain text with the same facts. Setup: [`docs/status-app.md`](docs/status-app.md).

## Further reading

- [`docs/onboarding.md`](docs/onboarding.md): installing into a project, step by step
- [`docs/workflow.md`](docs/workflow.md): the generated workflow, gates and trust model
- [`docs/cli.md`](docs/cli.md): every command
- [`docs/status-app.md`](docs/status-app.md): the status app
- [`docs/status.md`](docs/status.md): what is built, tested and unverified
- [`docs/decisions.md`](docs/decisions.md): decisions and their costs
- [`acceptance/`](acceptance/): the real-world checks
