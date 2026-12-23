# Onboarding a client

## With one command

In a clone of the project, with `gh` signed in (with the `workflow` permission: `gh auth refresh -s workflow`):

```
factory setup          # questions, the GitHub settings, one pull request
# merge the pull request
factory setup          # what is still missing, such as the branch rule
```

`factory setup` asks for the project's commands, who runs the agents, the deploy command, the risky folders and the reviewers. It lists the GitHub changes and asks before it makes them, and it only adds: a label, environment, rule or secret that is there is left as it is. A secret's value goes from your terminal to `gh`; the factory never sees it. A login that is not an admin gets the list for an admin, who runs `factory setup` after the merge. All its flags: [`docs/cli.md`](cli.md#factory-setup-the-members-program-only). How to get the `factory` command: [From a release](#from-a-release).

The rest of this page is the way by hand, and what `factory setup` does not ask about (another sign-in, Copilot, Jira, your CI, outside services).

Consultant-side procedure. `factory install` runs against a checkout of the client repo; the generated workflow never calls it.

The way in is the release package, which gives the `factory` command ([From a release](#from-a-release)). The first release is 1.3.0. To use what is on `main` before its release, run it from a checkout of this repository ([From this repository](#from-this-repository)).

## Ask the assistant

From version 1.4.0: type `factory` without a command, in a terminal, in a clone of your project. The project must have the factory, `gh` must be signed in, and you need Claude Code 2.1.248 or later, signed in. It starts your own Claude Code, so it runs as you and your sign-in pays for it.

Ask in your own words, for example:

- "what is missing?"
- "why is change 31 stuck?"
- "use Sonnet 5.6 for reviews"

**It can** run `factory check`, show the settings and the open changes, preview a settings change or an update, and open the pull request of a preview. It opens one only after a question that names the change. Read that line before you say yes. `CAN LOWER A PROTECTION:` at its start marks every change with a setting that is not known to be harmless, also one that makes a protection stronger. A person merges the pull request.

**It cannot** approve, merge, comment, set a label, enter a secret or change a GitHub setting. It has no shell, no `gh`, no file writing and no web access. It does not run `setup`, `update --open-changes` or `run`; it tells you the command.

**It can read** the files of your project, except common secret files (`.env`, keys, certificates, credential files, Terraform state, `.git`). That list cannot know every file: a key in an ordinary source file can be read. What it reads goes to the model.

- To go on with a longer conversation, run `factory` again. Do not use `claude --resume`, which Claude Code prints when it ends: it opens the conversation without the assistant's limits.
- Claude Code asks whether you trust the folder. "Yes" also holds for plain `claude` in that folder.
- A line that you start with `!` is a shell command of your own: the limits above do not hold for it, and what it prints, secrets included, goes into the conversation and to the model. Run commands in a separate terminal.
- Your own Claude Code settings are not loaded. `factory --model <model>` picks the model; without it, Claude Code's default is used.
- So a sign-in helper (`apiKeyHelper`) in your own settings is not used: Claude Code then says "Not logged in". The commands still work.
- "Don't ask again" on the question writes a rule to `.claude/settings.local.json` in the project, and the assistant still asks the next time.
- On Windows, an install of Claude Code that has only `claude.cmd` is refused: use Claude Code's own installer.
- On Windows, a preview that is stopped because it takes too long can leave a temporary clone in your temporary folder.
- Without Claude Code, the commands work the same.

It was tested offline, with a stand-in for the model and for GitHub, and run with a real model on real GitHub on 2026-12-23: Sonnet 5.6 with a licence sign-in, on Linux, and the same day on Windows with published 1.4.0, Claude Code 2.1.317, Opus 5.5 and a licence sign-in. It has not been run with an API key or on macOS. What was seen, and its limits: [`acceptance/assistant.md`](../acceptance/assistant.md).

## Prerequisites

1. **Agent sign-in.** Choose one row of "Sign-in options" below and store the one repository secret it needs (none for `copilot-org`). Use a dedicated, low-limit credential.
2. **Branch protection on the default branch.** Require pull request reviews including code-owner review, require status checks, and block direct pushes (including for admins). This is mandatory: the agent allow list contains `git push origin HEAD`, and the workflow relies on branch protection for the default branch. Turning on **dismiss stale pull request approvals when new commits are pushed** (classic protection), or in a ruleset "Dismiss stale pull request approvals when new commits are pushed" or "Require approval of the most recent reviewable push", is recommended: otherwise a review approval given early (for example on the spec) also covers code pushed later. **Caution (unconfirmed, acceptance row WGF-1):** on the high tier, whose approval is a pull request review, the deploy job pushes its own evidence commit before it deploys; with this setting on, GitHub may dismiss the reviewer's approval on that push, and the deploy then stops at await-review again. This has not been seen on GitHub yet: run WGF-1 on the trial repository (a high-tier change with the setting on) before relying on the setting for high-tier repositories. After the install, `node .factory/factory.mjs validate-config --remote --repo <owner>/<repo>` checks it with your `gh` and only warns (classic protection needs admin to read; without it the command says it could not check).
3. **Deploy approval.** See "Deploy approval" below. Default (`deploy.approval: environment`): create a GitHub environment named exactly as `deploy.environment` in `factory.yaml` (default `staging`) with required reviewers. If your plan does not offer required reviewers (see "Deploy approval" for what is known), you must set `deploy.approval: label`, or every deploy is refused.
4. **Allow GitHub Actions to create pull requests.** Repository (or organisation) Settings, Actions, General, Workflow permissions: enable "Allow GitHub Actions to create and approve pull requests". Without it the workflow's `gh pr create` after intake fails.
5. **Your own CI and the factory's pushes.** Pushes and pull requests made with `GITHUB_TOKEN` (the agent's commits, the evidence persistence commits and the PR the workflow opens) do NOT trigger the client's own CI workflows, so required status checks are never satisfied on `factory/*` PRs by themselves. Options: (a) a human re-triggers CI once the change is ready (push an empty commit to the PR branch, or close and reopen the PR); (b) the consultant configures a dedicated GitHub App or PAT for the factory's pushes and PR creation; (c) do not require CI checks for `factory/*` branches. RECOMMENDED: (a). It keeps the factory on the least-privilege job token (no extra long-lived credential an agent could reach), the human who merges looks at the PR anyway, and the factory already runs the configured tests itself (trusted `run-tests`). Note that a human push to the branch also removes approval labels when it touches the spec or plan evidence. With `ci.enabled` the factory reads your checks before review and deploy: see "Your CI in the loop" below.
6. **Ephemeral runners only.** GitHub-hosted runners are fine. Self-hosted runners must be ephemeral or just-in-time; non-ephemeral self-hosted runners are NOT sufficient (see "Runner isolation" in `docs/workflow.md`).
7. **Labels.**
   ```
   gh label create factory --repo <owner>/<repo>
   gh label create factory:spec-approved --repo <owner>/<repo>
   gh label create factory:plan-approved --repo <owner>/<repo>
   gh label create factory:deploy-approved --repo <owner>/<repo>   # only needed with deploy.approval: label
   gh label create factory:local --repo <owner>/<repo>   # only needed with localHarnesses
   ```
   Who may add `factory`: a member with the triage role can file the ticket, but a person with write, maintain or admin access adds the `factory` label. A label added by anyone else stops the run with one comment and no agent runs (see "Who may start a run" in `docs/workflow.md`). A custom organisation role based on write is refused too, and so is a login the factory's login pattern refuses (for example an Enterprise Managed User login with `_`), the same limit `/factory` commands and decision answers have.
8. **Factory repo ready.** `npm ci && npm run bundle` (writes `dist/factory.mjs`), and `npm run check:third-party` passes. Registry entries older than 180 days fail the check and make `factory install` refuse: re-review the entries, then bump `reviewedAt` in `third-party.json` (see `docs/third-party.md`). With Claude Code, read "Claude Code terms" below first.

## Sign-in options

The harness (which agent runs) and the sign-in (who pays) are set in `factory.yaml`:

```yaml
# model: <model id>            # the model every agent uses
agents:                        # exactly one entry
  - harness: claude-code       # claude-code | copilot
    auth: anthropic-key        # see the table
    # model: <model id>        # only to give the CI agent another model than `model`
    # version: "1.2.3"         # required for copilot; ignored for claude-code
```

| `auth` | Harness | Repository secret | How to create the credential | Also needed |
|---|---|---|---|---|
| `anthropic-key` (default for `claude-code`) | `claude-code` | `ANTHROPIC_API_KEY` | an API key with a low limit from the Anthropic Console | |
| `claude-licence` | `claude-code` | `CLAUDE_CODE_OAUTH_TOKEN` | run `claude setup-token` on a machine signed in with the licence | |
| `openrouter-key` | `claude-code` | `OPENROUTER_API_KEY` | an OpenRouter API key | `model` required, an `anthropic/...` id (Claude models only); no native advisor |
| `openrouter-key` | `copilot` | `OPENROUTER_API_KEY` | an OpenRouter API key | `model` required |
| `openai-compatible` | `copilot` | the name you give in `secret` | a key of your endpoint | `baseUrl` (https), `secret` and `model` required |
| `copilot-licence` (default for `copilot`) | `copilot` | `COPILOT_GITHUB_TOKEN` | a fine-grained personal access token with ONLY the account permission "Copilot Requests" and no repository permissions (classic `ghp_` tokens do not work) | |
| `copilot-org` | `copilot` | none | the job's own token; the workflow adds `copilot-requests: write` | an organisation repository whose organisation Copilot policy allows Copilot CLI billed to the organisation |

Store a secret with `gh secret set <NAME> --repo <owner>/<repo>` (it prompts for the value; do not put the value on the command line). The install prints the exact secret name as a `next:` line. The workflow refuses to start the agent while that secret is empty.

Against a real provider these have run: `anthropic-key` and `claude-licence` (spec stage only) with Claude Code, `openrouter-key` with Claude Code (early stages only) (`acceptance/phase1-results.md`). Each is written from vendor documentation; the checks are rows in `acceptance/phase1.md` and `acceptance/phase1b.md`.

**Shared-licence warning.** `claude-licence` and `copilot-licence` are one person's licence paying for every run on the repository, whoever opened the ticket. On a repository more than one person uses, prefer an organisation credential (an API key or `copilot-org`), and check that the licence terms allow this use. On your own repository it is your choice. The install warns for both.

`secret` (for `openai-compatible`) may not be a GitHub, Actions, runner or shell variable name (`GITHUB_*`, `GH_*`, `ACTIONS_*`, `RUNNER_*`, `LD_*`, `PATH`, `HOME`, ...), `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN` or `COPILOT_GITHUB_TOKEN`, because its value is sent to `baseUrl`. `OPENROUTER_API_KEY` IS accepted: with `secret: OPENROUTER_API_KEY` your OpenRouter key goes to whatever `baseUrl` names, so use it only when `baseUrl` is OpenRouter. No agent secret may also appear in `deploy.secrets`.

**Bring your own key.** With `openrouter-key` (either harness) or `openai-compatible` the model provider is a third party, and the job's `GH_TOKEN`, which is in the agent's environment, can reach it if the agent prints its environment. The Copilot CLI does not redact it (it redacts `GITHUB_TOKEN`, `COPILOT_GITHUB_TOKEN` and the provider key only); for `claude-code` the factory sets up no redaction at all.

**The model.** To switch the model, run this in your clone and merge the pull request it opens:

```
factory settings set model <model id>
```

With Copilot that pull request holds the workflow too. Without the package, change `model` in factory.yaml on the default branch. With Claude Code that is all: each agent run reads it before it starts, and needs no re-install. A job reads the default branch as it was when the job started, so a change you make while a job runs applies from the next job. If the model cannot be read, the run stops before the agent. With Copilot the model is fixed in the workflow: run [`factory install`](#install) again and commit factory.yaml together with the regenerated files. Local runs need no re-install.

An existing project first needs a factory version that has this setting, and one re-install with it. An older one refuses `model`.

`model` fills `agents[0].model` and `localModel` where they are not set. A specific setting wins. Every install with `--model` before this setting existed wrote `agents[0].model`. Change that line, or remove it. The AI reviewer's `aiReview.model` and `aiReview.levels.*.model` are separate settings. They win over `model` too.

Where the table above says `model` is required, the top-level `model` is enough. Sonnet 5.6 limits which `advisor.model` works: see [Local runs, Set up](#set-up).

**Changing the sign-in.** The workflow fixes the sign-in when it is installed. `factory settings set <name> <value>` writes the workflow again in the same pull request. By hand, after a change to the harness, `auth`, `version`, `baseUrl` or `secret` in `agents` (or `harness` / `harnessVersion`) in `factory.yaml`, and with Copilot also after a change of the model, re-run the install and commit the workflow. With Claude Code this is also so when a new factory version installs another Claude Code (a new factory version needs a re-install anyway). Until then both jobs that run an agent stop before it starts, with a "re-run the factory install" message.

**OpenCode is not supported.** Its support was removed on 2026-12-16 (`docs/decisions.md`). A `factory.yaml` that names `opencode` (as `harness`, in `agents` or in `localHarnesses`) fails with "OpenCode support was removed (2026-12-16); use claude-code or copilot".

Not built: running a stage on your own machine, and a fallback to a second `agents` entry.

## Claude Code terms

Claude Code is Anthropic's software, used under Anthropic's terms, not an open-source licence (review: `docs/third-party.md`). The factory installs it unchanged from npm on each run. These rules hold whether the repository belongs to a client, to a project run under another name, or to you:

- **The repository owner pays.** The `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` secret must be the repository owner's own credential, billed to them under their own agreement with Anthropic (or Bedrock, Google Cloud or Microsoft Foundry). Never store your key in someone else's repository, and never pay for their Claude usage and charge them for it: Anthropic does not allow reselling or passing on usage. On your own project your own key is fine.
- **Prefer `anthropic-key` for anyone else's repository.** A subscription token (`claude-licence`) is meant for the plan buyer's ordinary use, and Pro, Max and Ultra limits assume one person. Use it only on your own repository, or with the owner's own Team or Enterprise plan. Never collect another person's Claude login or token.
- **Local runs.** A member who runs a stage on their own machine signs in with their own Claude plan or key, for their own work on the repository. That is ordinary use of their own plan; on paid work, a Team or Enterprise plan (Commercial Terms) fits better than a personal plan.
- **OpenRouter.** Anthropic's terms name only its own API, Bedrock, Google Cloud and Microsoft Foundry. Ask Anthropic before using `openrouter-key` with Claude Code for someone else.
- **Do not change Claude Code.** Install it as published; do not patch it or remove a sign-in method.
- **Names.** You may say the factory "runs Claude Code". Do not put Claude or Anthropic in a product name or logo, or suggest Anthropic endorses the factory.
- **Rules that follow the owner.** The Anthropic Usage Policy applies to every run. For health data, Anthropic's BAA covers only some setups (Enterprise with the HIPAA configuration, or Zero Data Retention); check before installing.

Source: [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) (read 2026-12-19). If anything is unclear for a given install, ask Anthropic sales before the install.

## Deploy approval

`deploy.approval` in `factory.yaml` chooses who stands between a verified change and the deploy.

**`environment` (default).** GitHub's protected environment is the gate: a required reviewer approves the `deploy` job in the Actions run. Before anything else the deploy job asks GitHub whether the environment named in `deploy.environment` has a required-reviewers rule, and refuses when it has none or the rules cannot be read. It checks only that such a rule exists with at least one reviewer, not whether self-review is prevented or whether administrators can bypass it; set those on the environment yourself.

**`label`.** For plans without required reviewers. Observed: one private repository on a non-Enterprise account refused them with HTTP 422. UNVERIFIED(cc-env-plans): that private repositories on GitHub Free, Pro and Team in general do not offer them. If GitHub refuses the reviewer rule on your environment:

1. Set `deploy.approval: label` in `factory.yaml` on the default branch.
2. Create the label once: `gh label create factory:deploy-approved --repo <owner>/<repo>`.
3. After verification the run stops at `await-deploy-approval` and comments on the pull request. A person with write access (never a bot) adds `factory:deploy-approved` to the PULL REQUEST; the run resumes and deploys.

The approval counts only when it was given after the current code was verified. A new code push is verified again and the old label is stale: remove it and add it again.

`label` is WEAKER than a protected environment:

- It is checked by the factory's own workflow, so it is only as safe as the default branch that holds that workflow, the CLI and `factory.yaml`, and some plans cannot protect that branch.
- The verification time it is compared with comes from commit messages and commit dates on `factory/<id>`. Anyone who can push to that branch (or code holding a job token) can forge the record and backdate it, so that new, unreviewed code deploys under an earlier label. In this mode nothing else stands behind it for low and medium tiers.
- Anything that holds a write user's GitHub token (a program on that person's machine, an over-scoped Copilot token) can add the label in their name.
- Where the plan has no environment secrets either, `deploy.secrets` can only be repository secrets, which other workflows in the repository can read.

## Install

### From a release

Each version has a release on this repository with one package file, so you need no copy of the repository. It needs Node 22 or later. Install it once per computer; the command is then `factory`, which takes the arguments shown below for `node dist/factory.mjs`. The first release is 1.3.0 (2026-12-23). The other way round does not hold: `node dist/factory.mjs` has no `check`, `settings set` or `update`: without the installed package, run them as `node <factory folder>/dist/factory-member.mjs <command>` in your project.

`factory --help` lists the commands. Two of them differ from `node dist/factory.mjs`: `factory settings` reads the `factory.yaml` at the top of your checkout (with `--remote` it takes the repository from `origin`, unless you give `--repo`; with `--config <file>` it does not, so give `--repo`), and `factory run` does not start the factory of your checkout. It reads `.factory/factory.mjs` from the project's default branch with your `gh`, and runs that. It stops when `codeHost.defaultBranch` in your checkout's `factory.yaml` is not the project's default branch on GitHub, or when a tag or local branch has the name `origin/<default branch>`. The factory it starts still runs the project's own commands on the change's code (install, tests, formatter), by design. In a clone of a fork `factory run` needs `--repo <owner>/<name>` with the fork's name, because a fork's default branch is not the project's trusted code.

Short, which checks nothing:

```
npm install -g https://github.com/iAveshh/adaptive-software-factory/releases/download/v<version>/factory-<version>.tgz
```

Checked: download the file, check that this repository's release workflow built it from the version's tag, then install that file.

```
gh release download v<version> --repo iAveshh/adaptive-software-factory --pattern 'factory-<version>.tgz'
gh attestation verify factory-<version>.tgz --repo iAveshh/adaptive-software-factory --signer-workflow iAveshh/adaptive-software-factory/.github/workflows/release.yml --source-ref refs/tags/v<version>
npm install -g ./factory-<version>.tgz
```

The release also holds `factory-<version>.tgz.sha256`. It only finds a broken download.

### From this repository

```
git -C <client-repo> status            # a clean checkout on a new branch, e.g. factory-onboarding
node dist/factory.mjs install --harness claude-code --target <client-repo> --client "<client name>" --owner @<org>/<team>
```

`--auth <kind>` and `--model <id>` choose the sign-in the new `factory.yaml` is written with (default: `anthropic-key` for `claude-code`, `copilot-licence` for `copilot`). They only apply when the file is created: an existing `factory.yaml` is never modified, and a flag that differs from it is refused. To change the sign-in later, edit `factory.yaml`, then re-run the install so the workflow is rendered again (the workflow refuses to run the agent until you do; see "Sign-in options"). If the install reports the workflow as `skipped` because of local edits, merge it by hand or use `--force`.

`openai-compatible` cannot be scaffolded. Run the install with `--harness copilot` and without `--auth`, replace the `agents` entry in `factory.yaml` by hand, then re-run the install with `--harness copilot`:

```yaml
agents:
  - harness: copilot
    auth: openai-compatible
    baseUrl: https://llm.example.com/v1
    secret: LLM_API_KEY
    model: <model id>
    version: "1.2.3"
```

**One file that can install.** `npm pack`, run in the factory repo after `npm ci`, writes `adaptive-software-factory-<version>.tgz`. It holds `dist/factory.mjs` and `dist/factory-member.mjs` (the `factory` command), both built fresh by the `prepack` script, `core/`, `third-party.json`, `package.json` and `README.md`. Unpack it anywhere (`tar -xzf <file>.tgz`) and run the install from it; it needs Node 22 and git, and no `node_modules` or factory checkout:

```
node package/dist/factory.mjs install --harness claude-code --target <client-repo> --client "<client name>" --owner @<org>/<team>
```

The package is not published to npm (`private: true`). Pack it from a clean checkout. A package refuses to install once the oldest `reviewedAt` in its `third-party.json` is more than 180 days old.

**A re-install needs only the target:**

```
factory install --target <client-repo>
```

The client and the harness are read from `factory.yaml`, and the owner from `.factory/MANIFEST.json` and the managed CODEOWNERS block. A `--harness` or `--client` that differs from `factory.yaml` is refused. With `agents: []` the harness is the one of the last install when `localHarnesses` still lists it, else the first of `localHarnesses`. The install stops, and writes nothing, when the block names two owners, has a line without an owner, or names another owner than the manifest: pass `--owner`. When a marker of the block is missing or doubled, `--owner` is not enough: fix the markers by hand (or remove the block), then re-run with `--owner`. A first install needs `--harness` and `--client`.

Other flags: `--pins <file.json|shipped>` (your own action SHA pins, see below; optional), `--default-branch main`, `--cli <path>` (default `dist/factory.mjs`), `--core <dir>`, `--registry <path>`, `--force`. Each path is printed as `written`, `unchanged` or `skipped`; warnings go to stderr. Exit 1 means refusal (stale registry, unimplemented harness such as `cursor`, missing bundle, invalid `.claude/settings.json`, symlinked path, ...) and nothing is written.

What it does:

- `factory.yaml` (scaffold, only if absent; never overwritten), `.github/workflows/factory.yml`, `.factory/factory.mjs` (0755), `.factory/prelude.sh` (the trusted steps' shared shell code, loaded by the workflow from the default branch only when its sha256 matches), `.factory/MANIFEST.json` (factory version, hashes, shipped third-party entries, and what a re-install remembers: harness, owner, your own pins and the pins last written).
- A version bump of the factory's own actions in `factory.yml` (Dependabot, or a `# v7.0.1` comment) is not a local edit: the next install writes the file again and says which ref or comment it dropped. A commit SHA that you or Dependabot put there stays, becomes your own pin and is listed; a tag is replaced by the pinned SHA. `--force` on a file with local edits keeps your own pins too.
- Harness files: `.claude/skills/*`, `.claude/agents/*` are factory-managed (hash-tracked). `.claude/settings.json` is merged and re-serialised with 2-space indentation (the client's scalar values win, except `advisorModel`, which follows `advisor.model` in `factory.yaml` when that is set and the advisor is on, and a warning lists the change; arrays are unioned with the client's entries first, objects merge recursively; each of our hooks is added unless the exact event, matcher, command and `if` already exist, and a warning is printed if the client has our command under a different matcher). `CLAUDE.md` gets one `@AGENTS.md` line; `AGENTS.md` gets a block between `<!-- BEGIN adaptive-factory -->` and `<!-- END adaptive-factory -->`.
- With an owner (`--owner`, or the remembered one), CODEOWNERS gets a managed block in the file GitHub already reads (the first of `.github/CODEOWNERS`, `CODEOWNERS`, `docs/CODEOWNERS`; `.github/CODEOWNERS` when there is none). If that file is `CODEOWNERS` or `docs/CODEOWNERS` and it is a symlink, or sits in a symlinked folder, no rules are written and the install says how to add them. The install warns when another of these files is ignored. The block (`# BEGIN/END adaptive-factory`; CODEOWNERS is last-match-wins, so every install moves the block to the end of the file and warns if client entries followed it) assigns the owner to `/.factory/`, `/.claude/`, `/.github/workflows/`, `/.github/actions/`, `/.github/CODEOWNERS`, `/factory.yaml`, `/CODEOWNERS`, `/docs/CODEOWNERS`, the harness customisation paths `/.github/skills/`, `/.github/agents/`, `/.github/hooks/`, `/.github/copilot/`, `/.github/copilot-instructions.md`, `/.github/instructions/`, `/.github/mcp.json`, `/.mcp.json`, `/.agents/`, `/.opencode/`, `/opencode.json`, `/opencode.jsonc`, `/AGENTS.md`, `/CLAUDE.md`, and the dependency and git configuration `/.github/dependabot.yml`, `/.github/dependabot.yaml`, `/.npmrc`, `/.gitattributes`, `/.gitmodules`, `/.yarnrc*`, `/bunfig.toml`, and the project's CI scripts and the Renovate, zizmor and actionlint config `/.github/scripts/`, `/.github/renovate.json`, `/.github/renovate.json5`, `/renovate.json`, `/renovate.json5`, `/.renovaterc`, `/.renovaterc.json`, `/.github/zizmor.yml`, `/.github/zizmor.yaml`, `/zizmor.yml`, `/zizmor.yaml`, `/.github/actionlint.yml`, `/.github/actionlint.yaml` (exactly `PROTECTED_OWNED_PATHS`, the same list the workflow guard protects). Instruction files are policy: a PR that edits them stops the factory until a human merges it; the installer rewrites only the managed block between the BEGIN/END markers, which is a consultant action outside the workflow. Without it you get a warning: protected paths then rely on the workflow guard alone. Do not skip this for a real client.

### Check the project

Right after the install is merged, and whenever something does not work, run this in your clone:

```
factory check
```

It changes nothing. It reads the project's default branch and your repository settings with your `gh`, and prints one line for each fact, with the fix under each line that is not `ok`:

```
Checked acme/shop on GitHub, its default branch.

Files     ok       version 1.2.0
          ok       22 factory files are as the install left them
          ok       prelude.sh matches the workflow
          ok       the workflow matches factory.yaml
Settings  ok       factory.yaml is valid
Sign-in   missing  secret ANTHROPIC_API_KEY
                   fix: gh secret set ANTHROPIC_API_KEY --repo acme/shop
GitHub    ok       label factory
          unknown  whether main dismisses stale pull request approvals
Changes   ok       no open factory changes

7 ok, 1 missing, 0 warnings, 1 unknown.
Some things could not be read with your login: ask an admin to run factory check.
```

A fix that starts with `factory` is a command for your clone. `missing` and `warning` say what is wrong; `unknown` means it could not be read, or could not be judged, and is never shown as `ok`. It cannot tell whether a key works: GitHub shows only that the secret exists. Exit 1 means something that stops a run is missing.

### When your agent files are links

`CLAUDE.md`, `AGENTS.md` and `.github/copilot-instructions.md` may link to one another, and `.claude/skills` or `.claude/agents` may link to a folder under `.agents/`, `.claude/`, `.github/skills/` or `.github/agents/`. The install keeps the link and writes the file it points at; the output names that file. It does not follow any other link, because the agent could change the target: it stops, writes nothing, and says which link and what to do (for example, a repository with skills in `agents/skills` moves them to `.agents/skills`). `.claude/settings.json` must be a real file. If you turn a linked folder back into a real one later, the next install may report local edits; compare, then use `--force`.

### What the install reads in your `.github` folder

The install reads your workflows, issue forms and Dependabot file and prints `suggest:` lines: a setting, why, and the YAML to paste into `factory.yaml` where there is one. It never writes a suggestion into your files, and it is silent about a setting you already made.

| Suggestion | When |
|---|---|
| `ci` with `requiredChecks` | jobs of your `pull_request` workflows check out the code and have a name that can be known. Jobs that may not report on every factory pull request (path, branch or type filters, an `if`), can fail without counting (`continue-on-error`) or hold credentials are left out, with the reason |
| `pullRequest.titleStyle: conventional` | a workflow uses `amannn/action-semantic-pull-request` |
| `environments` | a job starts a database or cache (service containers and container images only; a service started by a script or `docker compose` is not seen) |
| high-tier `tiers.rules` | the repository has migrations, Terraform, dbt models, DAGs, Helm templates or API definitions that no high rule covers |

Check each one before you use it. The install also warns when its issue form would hide your organisation's default forms, when a check in `ci.requiredChecks` may never report, and when `actions/stale` would close a pull request that waits for approval; `validate-config` repeats the last two on every run. When Dependabot updates your actions it also says how to leave out `factory.yml` (`exclude-paths`; seen to work on the trial repository on 2026-12-22).

## Using Copilot

`--harness copilot` installs the GitHub Copilot CLI adapter (sign-ins: see "Sign-in options") (research and open items: `docs/harness-research/copilot.md`; every open assumption listed there is a step-0 row in `acceptance/phase1b.md`, to be run before a real client).

1. **Token (`copilot-licence`, the default).** One person's Copilot licence is used. Create a fine-grained personal access token with the **Copilot Requests** permission and store it as the repository secret `COPILOT_GITHUB_TOKEN`: `gh secret set COPILOT_GITHUB_TOKEN --repo <owner>/<repo>`. Classic `ghp_` tokens are NOT supported by the Copilot CLI. The workflow exposes the secret only in the `harness` steps; `COPILOT_GITHUB_TOKEN` takes precedence over `GH_TOKEN`. Use a dedicated token and rotate it. The PAT must have NO repository permissions beyond Copilot Requests: the agent can read it from its environment, and a token with issues or pull-request write access would let the agent add an approval label (spec, plan, or in `label` mode the deploy) AS THAT HUMAN, which the approver-authority check (non-bot login with write permission) would then accept.
2. **Pin the CLI version.** The installer writes `version: "TODO-pin-the-version"` under the `agents` entry in `factory.yaml` and prints a warning. Until you replace it with the exact version you tested (e.g. `1.2.3`, no ranges, no `v`), `validate-config` fails and the generated workflow installs a nonexistent version on purpose. Then re-run the `install` command so the workflow is re-rendered with the pin (`factory.yaml` is read from the default branch). The older form `harness: copilot` with `harnessVersion` still works. For `claude-code` the version is ignored.
3. **Files.** Skills go to `.github/skills/<name>/SKILL.md` (same bytes as the Claude install), agents to `.github/agents/<name>.agent.md`, `AGENTS.md` gets the managed block, `.github/copilot-instructions.md` gets one line pointing at it. No hooks file and no `.github/copilot/settings.json` are written.
4. **Limits to accept.**
   - With `openrouter-key` or `openai-compatible` the model provider is a third party and the job's `GH_TOKEN`, which is in the agent's environment, is not redacted by the Copilot CLI (it redacts `GITHUB_TOKEN`, `COPILOT_GITHUB_TOKEN` and the provider key only), so it can reach the provider if the agent prints its environment.
   - No cost reporting: the Copilot CLI reports no USD cost, so `cost.json` is `{"costUsd":0,"reported":false}` and the acceptance check passes that item with "cost not reported by copilot; record usage from the provider billing UI". Watch usage in GitHub's billing page; there is no per-run budget flag either (the workflow's job and harness timeouts bound a run).
   - No hooks: the hook payload shape is unverified, so the Stop and pre-deploy hooks the Claude install has are absent. Checkpoints are enforced by the skills' `checkpoint check` calls, by `factory deploy` itself and by the workflow guard.
   - Weaker posture than Claude Code: Copilot has NO path-scoped write deny and `write` is unscoped, so the Copilot adapter has a weaker same-UID posture. Use it only on EPHEMERAL runners with a dedicated low-privilege token. Its `git show/diff/log --output=` deny is narrower than Claude's and irrelevant next to the unscoped `write` tool; the workflow guard (identity vs BASE_SHA, chmod lock, rewind) is the enforcement.
   - No path-scoped write deny: the `write` permission cannot be limited to paths, so the agent can attempt to write `.git`, workflows or CODEOWNERS. The workflow guard (protected-path check before and after, chmod lock, rewind) is the only enforcement; keep CODEOWNERS and branch protection on. The Copilot customisation paths (`.github/skills`, `.github/agents`, `.github/hooks`, `.github/copilot`, `.github/instructions`, `.github/mcp.json`, `.mcp.json`, `.agents`) are protected for every harness for the same reason.
   - No native advisor: checkpoints go straight to the `reviewer` subagent (`--source reviewer-subagent`).

## Moving off OpenCode

OpenCode support was removed on 2026-12-16. For a repository installed with OpenCode:

1. In `factory.yaml` on a branch, replace the `opencode` entry of `agents` (and any `opencode` in `localHarnesses`) with `claude-code` or `copilot` (see "Sign-in options"), and set the matching repository secret.
2. Re-run the install with the new `--harness` and commit the workflow. Until `factory.yaml` stops naming OpenCode, the install, `validate-config` and the workflow's config step fail with the removal message.
3. The install leaves `opencode.json`, `opencode.jsonc` and `.opencode/` in place and warns about them: the factory no longer writes, updates or uses them. They stay protected, so the agent cannot change them. Delete them in a reviewed pull request once no member runs OpenCode locally.

A change in flight under OpenCode goes on with the new harness at its next run, but its `meta.json` still records `harness: opencode`, so the owner's acceptance check (`scripts/acceptance-check.ts`) fails its cost row (OpenCode reported no cost); finish it and expect that row, or start the change again.

**Reserved folder.** The factory uses `factory-work/` at the repository root for each run's temporary files. The client repository must not track anything under that name.

## Fill in factory.yaml

Every setting is listed in [`settings.md`](settings.md); `node .factory/factory.mjs settings --remote --repo <owner>/<repo>` shows yours and what is still missing.

Resolve every `# TODO` in `<client-repo>/factory.yaml`:

- `stack.testCommand` (and optionally `buildCommand`, `installCommand`): the client's real commands. The installer guesses them from the files at the repository root (`package.json`, `requirements.txt`, `go.mod` and so on) and says so; check them. Each must be a plain command line without shell metacharacters (`; | & $ \` < > ( ) * ,`); the workflow refuses to render otherwise. Between them they must cover everything the client's required CI checks run (lint and format checks too, not only tests and types): the client's CI does not start on the factory's own pushes (prerequisite 5), so a check left out here fails only after the change is verified and deployed. Several steps go in one package script, for example `"check:factory": "eslint . && tsc --noEmit"`. The agent may run exactly these commands; the workflow runs `installCommand` in a no-secrets step before the agent and runs the test and build commands itself after build and verify (`run-tests`). **Re-run the install after changing any of the three:** they are written into the workflow, and it refuses to run until you do. A project that must build before it tests needs one package script doing both (`&&` is refused in the command itself). Whatever the install command writes in the repository must be in `.gitignore` or committed, or the deploy refuses.
- `stack.formatCommand` (optional, scaffolded commented out, e.g. `pnpm fmt`): the client's formatter. The agent never runs it. After the build and verify runs, and after CI checks a local run of those stages, the workflow's trusted `run-format` runs it with the same minimal environment as the trusted tests, no token, the evidence folder hidden and a 10-minute timeout; its output goes to the Actions log only. The factory keeps only its changes to tracked regular files that the change already touches (compared with the default branch), outside the protected paths, `factory-evidence/` and `factory-work/`, and commits them as one `factory-bot` commit `format: <command>` before the tests run. It drops everything else: other files, new files, deletions, mode changes, symlinks and submodules. A failing command, a timeout or nothing safe to keep gives a warning in the log, and the run goes on with the unformatted code; formatting never fails a run. When it is set, the agent's prompt says the factory formats the code, so the plan and the review stop listing formatting as unchecked. It must be one line. Like the three above, re-run the install after changing it.
- `stack.tools` (optional): the language versions your commands need, in quotes, for example `tools: { python: "3.12" }` (`node` 22 or later, `python`, `java`, `go`, `dotnet`). The workflow installs them with the official `actions/setup-*` actions before any repository code. Without it your commands use what the runner image has. Rust needs no entry: put a `rust-toolchain.toml` in the project. Re-run the install after changing it.
- `stack.testRetries` (optional, `0` or `1`, default `1`): a failing test command is run once more by the trusted `run-tests` (never after a timeout, never the build command); `test-result.json` records both exits and `flaky: true` when the retry passed, and the pull request's facts say so. Set `0` for a strict single run.
- `branchUpdate.auto` (optional, default `true`): the factory merges the default branch into a change's branch by itself (never a rebase) before drafting the plan, building or verifying when the branch is behind, and at any stage when the default branch changed the factory's own files. Set `false` to merge only on a person's `/factory update`; the facts block still shows how far behind the branch is, and a change whose protected files differ from the default branch then stops with a comment saying so.
- `stack.baselineTests` (optional, default `true`): before the first build of a change the workflow runs the trusted tests once on the branch as it is, before any code change, and records `baseline.json`. When they already fail, one comment says so and the build goes on; the build agent is told which failures are not its own. Set `false` to skip that extra test run.
- `reviewers`: GitHub logins of the human reviewers requested for high-tier changes. `validate-config` fails while it is empty and a high tier is configured.
- `deploy.secrets`: names of GitHub ENVIRONMENT secrets (defined on the protected environment) that `deploy.command` needs, e.g. `[DEPLOY_TOKEN]`. Each is rendered into the deploy job's trusted deploy step only (`DEPLOY_TOKEN: ${{ secrets.DEPLOY_TOKEN }}`) and reaches the deploy command as an environment variable; it never reaches the agent step, and its value is scrubbed from `deploy.json`. It may not contain the agent's secret. Re-run the install after changing it.
- `deploy.approval`: `environment` (default) or `label`; see "Deploy approval".
- `deploy.command`: the scaffold's `echo "TODO..." && exit 1` fails loudly on purpose. Replace it with the real deploy command; set `deploy.environment` to the environment from the prerequisites.
- `tiers.rules`: paths and labels that raise the risk tier (`low`, `medium`, `high`; default `medium`). In the workflow, after the spec is drafted, path rules can only raise a tier; a path rule for `low` does not lower a running change.
- `agents`: see "Sign-in options"; for `copilot` also `version` (see "Using Copilot").
- `jira.projectKey` (optional, e.g. `ABC`): requires a Jira ticket id on tickets, specs and pull requests (see "The documentation standard"). Re-run the install after setting it, so the ticket form gets the Jira field.
- `jira.tickets: true` (optional, with `jira.email` (or, for a public repository, leave it out and set the repository secret `JIRA_EMAIL`) and one of `jira.site` (`acme.atlassian.net`) or `jira.cloudId`): Jira tickets start changes. Works on any Jira Cloud plan, Free included. Use a Jira account kept for the factory (a service account where the plan has one), with browse and comment rights on the project; set its API token as the repository secret `JIRA_API_TOKEN`. One identity per repository, shared by the whole team: every developer starts runs from GitHub (`gh workflow run`, the label, `/factory`) with their own GitHub rights, and the factory reads and comments on Jira as that one account. Developers never put their own Jira token in the repository. Only a local `factory run` uses the developer's own `JIRA_EMAIL` and `JIRA_API_TOKEN`, from their own shell. Optional `jira.people` maps each developer's Jira account id to their GitHub login, so their comments count and they show as requesters. Re-run the install: it writes `.factory/jira-ticket-template.md` (the description headings) and prints the next steps. Write tickets with those headings, add the label `factory`, then start the run: `gh workflow run factory.yml -f change=ABC-123`. The factory comments on the ticket at each step and links the pull request; it never changes the ticket's status. See docs/workflow.md, "Jira tickets".
- Leave `thirdParty` as installed; it records the bill of materials shipped.

Then validate: `node .factory/factory.mjs validate-config` (run in the client repo; prints `ok`).

## Outside services

Today the trusted tests run `stack.testCommand` with a minimal environment and no secret, on GitHub's Ubuntu runner, which has Docker. A test may therefore start its own containers. This is level 1 of the cloud-environments design, done by recipe. The `environments` section of `factory.yaml` (next section) makes the same thing declarative; use these recipes where it does not fit. Nothing here gives the agent a secret. Local stand-ins hold no secret and no credential: their passwords are fixed test values.

### Recipe 1: Testcontainers

The test starts Postgres (or any image) itself and removes it when it ends. Example with `@testcontainers/postgresql` (Node, vitest):

```ts
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Client } from 'pg';
import { expect, it } from 'vitest';

it('talks to a real Postgres', async () => {
  const pg = await new PostgreSqlContainer('postgres:16.4@sha256:<digest>').start();
  const db = new Client({ connectionString: pg.getConnectionUri() });
  await db.connect();
  expect((await db.query('select 1 as one')).rows[0].one).toBe(1);
  await db.end();
  await pg.stop();
}, 120_000);
```

Notes:

- Pin the image by digest (`name:tag@sha256:<64 hex>`), as the factory does for its own images.
- The package is the client's own dependency. Give it a `thirdParty` entry in `factory.yaml` (see `docs/third-party.md`).
- The agent's own test runs need Docker too. A CI agent has it; a local run has it only if the member's machine does.
- The image pull adds time to every trusted test run (`stack.testCommand` runs in the run job and again in the deploy job).
- Put the test command in `stack.testCommand` as usual (for example a package script); the workflow refuses shell metacharacters in it.

### Recipe 2: service containers in your own CI

For checks the factory does not run, add a `services:` block to the client's own CI workflow file:

```yaml
jobs:
  test:
    runs-on: ubuntu-latest
    services:
      db:
        image: postgres:16.4@sha256:<digest>
        env:
          POSTGRES_PASSWORD: postgres
        ports: ['5432:5432']
        options: >-
          --health-cmd "pg_isready -U postgres" --health-interval 5s
          --health-timeout 5s --health-retries 20
    steps:
      - uses: actions/checkout@<sha>
      - run: npm ci && npm test
        env:
          DATABASE_URL: postgres://postgres:postgres@localhost:5432/postgres
```

The factory's pushes do not start that workflow (prerequisite 5); a person re-triggers it when the change is ready.

### What not to do

- Do not put a real cloud credential in the test command, in a test or in `factory.yaml`.
- Test passwords such as `postgres` are fixed values with no secret in them; keep it that way.

## Local services (environments)

`environments` in `factory.yaml` names the outside services a client's tests need (a database, a queue, a cloud emulator). The install turns them into GitHub service containers and `FACTORY_<RESOURCE>_<OUTPUT>` variables in the generated workflow; nothing reads a pack when a job runs. It is off by default: without `environments` the workflow is as before. Local stand-ins hold no secret: their passwords and keys are fixed test values that appear in `factory.yaml`, in `factory-packs/` and in the workflow text.

Example: a Postgres for the tests, through the generic `container` pack. The image is pinned by digest, and `thirdParty` has the reviewed entry beside it (the owner is the reviewer; see `docs/third-party.md`, "Images"):

```yaml
environments:
  resources:
    db:
      local:
        pack: container@1
        image: postgres:16.4@sha256:<digest>
        port: 5432
        env: { POSTGRES_PASSWORD: postgres }
        health: pg_isready -U postgres
        outputs: { url: "postgres://postgres:postgres@localhost:{port}/postgres" }
thirdParty:
  - name: image:postgres
    version: sha256:<digest>
    license: PostgreSQL
    reviewedAt: "2026-12-20"
    source: https://hub.docker.com/_/postgres
```

The test then reads `FACTORY_DB_URL` (also `FACTORY_DB_HOST` and `FACTORY_DB_PORT`) from its environment. The name is `FACTORY_<RESOURCE>_<OUTPUT>`: upper case, `-` becomes `_`. A resource may not be named like one of the factory's own variables (`ticket`, `state`, `config` and the like); two resources whose variables or host ports would collide are refused with both names.

The packs the factory ships:

| Pack | What it is | Variables, for a resource called `x` |
| --- | --- | --- |
| `container@1` | any image you pin (the generic pack) | `FACTORY_X_HOST`, `FACTORY_X_PORT`, and the `outputs` you give |
| `azurite@1` | Azure Storage (Blob, Queue, Table) | `FACTORY_X_BLOB_URL`, `_QUEUE_URL`, `_TABLE_URL`, `_CONNECTION_STRING` |
| `localstack@1` | AWS services, LocalStack 4.14.0: the last free Community release (newer releases need an account and a token), so no fixes; Moto through `container` is the alternative | `FACTORY_X_ENDPOINT`, `_REGION`, `_ACCESS_KEY_ID`, `_SECRET_ACCESS_KEY` |
| `gcp-emulators@1` | Google Cloud Pub/Sub and Firestore emulators, started by a trusted step before any repository code | `FACTORY_X_PUBSUB_HOST`, `_FIRESTORE_HOST`, `_PROJECT` |

Each pack has a README under `core/packs/<id>/` and, once `environments` is set, a copy under `.factory/packs/<id>/`.

A client's own pack lives in `factory-packs/<id>/pack.yaml` (a protected path, like `.factory/`: the agent cannot change it, and the install refuses a folder that does not match its hash). Put its hash in `environments.packs.<id>`; print it with `node .factory/factory.mjs validate-config --pack-hash factory-packs/<id>`. With a client pack in use, run the install with `--owner` so `/factory-packs/` gets a CODEOWNERS rule.

**After any change to `environments`, re-run the install and commit `.github/workflows/factory.yml` together with `factory.yaml`.** The workflow carries a fingerprint of the resources; while `factory.yaml` and the workflow differ, every run stops in its `config` step (the log says to re-run the install and commit the workflow), no agent starts and no test runs against services that are not there. A pull request run of a `factory/` branch posts the "installed again with other commands" comment; an issue, label or dispatched run posts the general "Factory stopped before it reached this change" comment with a link to the log (seen on the trial repository, runbook row E1-3). A catalog pack's image needs no entry in your `thirdParty` (the factory's own `third-party.json` holds it); an image you name yourself does, and `validate-config` says which one is missing.

What it costs, plainly:

- The service containers start in every run job and every deploy job of the factory workflow, spec and plan runs and waiting runs included, because GitHub starts a job's services before its first step. Each image is pulled each time.
- If an image cannot be pulled, or its health check never passes, the job fails at "Initialize containers", before any step of the factory runs. The factory's early-stop step still posts the general "Factory stopped before it reached this change" comment with a link; the pull error itself is only in the Actions log (seen on the trial repository, runbook row E1-5). A start step (`gcp-emulators`) reports `local resource <id> did not start` instead.
- The deploy job runs the trusted tests again, so it needs the services too.

Local runs: a member's machine has no GitHub service containers. Start the same containers by hand with the `docker run` lines the pack README gives (image, port, environment) and export the variables before `factory run`; the agent's prompt names the variables either way, but they are set only if the member set them.

### Needs and profiles

Two audiences. The project says what it needs (`a postgres`); the factory owner decides how a test machine provides it, in a profile. Changing the profile changes what the needs become, and the project does not change. The agent can change neither: `factory.yaml` and `factory-packs/` are protected paths. Two profiles ship, local level only: `local-only` (`postgres`, `redis` through Valkey, `azure-blob`, `s3`, `pubsub`) and `aws-standard` (`postgres`, `redis`, `s3`, `sqs`, the AWS ones through LocalStack). Every password and key in them is a fixed test value, not a secret.

```yaml
environments:
  profile: local-only
  profileSha256: <the sha256 that factory profile add prints>
  needs:
    db: { type: postgres }
```

Steps: run `node .factory/factory.mjs profile add local-only --target .` (or `factory profile add` from the factory repository), paste the two lines it prints (`profile: local-only` and `profileSha256: ...`) under `environments:`, write the needs, re-run the install, and commit `factory-packs/profiles/local-only.yaml`, `factory.yaml` and the workflow together in a reviewed pull request. The variables are the same as for a resource of that name (`FACTORY_DB_URL` for the `db` need). The install checks the profile file against `profileSha256`; an edited profile needs a new hash. The images of a shipped profile, unchanged, are reviewed in the factory's `third-party.json`; an edited or self-written profile needs the client's own `thirdParty` entries.

Rules: a need has only `type` (`size` and `runtime` belong to levels that are not built and are refused); `needs` without a profile is refused; a name in both `needs` and `resources` is refused, not merged; a type the profile does not have is refused with the types it has. Because the profile decides what every project's needs become, add a CODEOWNERS rule naming the factory owner for `/factory-packs/` and `/factory.yaml` (the install does it with `--owner`) and require code-owner review. Later the profile will also own identities, clean-up and the sandbox level; none of that is built.

Checks of this section: `docs/workflow.md`, "Local resources"; rows E1-1 to E1-5 of `acceptance/cloud-local.md`.

## Your CI in the loop

Turn this on when your repository has its own CI (GitHub Actions or any system that reports checks to GitHub) and you want the factory to look at it before a change goes to review and deploy. Without it the factory never reads your checks.

```yaml
ci:
  enabled: true
  requiredChecks: [build, test]   # the check names that must pass
  waitMinutes: 10                 # how long a run waits for a check that is already running (0 to 30)
```

- **Set `requiredChecks`.** The default is the branch's required status checks, but the job token often cannot read them (classic branch protection needs admin rights). A list that cannot be read is never treated as green: the change stops at `await-ci` and the comment says so. A name can be `{ name: build, app: 15368 }` to accept only a check run from that GitHub App. `requiredChecks` and `waitMinutes` are read from `factory.yaml` on the default branch when a job runs, so changing them needs no new install; turning `ci.enabled` on needs one (the workflow gets two read permissions: `checks: read` and `statuses: read` on the run and deploy jobs).
- **How your CI gets started.** The factory pushes with the job token, and GitHub starts no workflow for such a push (it records a run that waits for approval and expires). Today a person starts it: push an empty commit to the `factory/*` branch, or close and reopen the pull request, or use your CI system's own GitHub app. Checks on a person's empty commit count (it carries the same verified code), and a green run on it clears an earlier failure. A commit with the factory's marker (claim, evidence, fix, format) never clears a failed check, even though its push may start your CI too. The marker is a `Factory-*` line in the message or a subject that starts `factory: ` or `format: `, so a commit of yours with such a subject or line (amended or cherry-picked) is treated the same way and does not clear a failure; use another subject for your empty commit. A commit without the marker clears it, also one the builder agent pushed itself. The factory's run waits up to `waitMinutes` for checks that are already running, then stops at `await-ci` with a comment that tells you what is missing.
- **Treat `factory/*` branches like pull requests from a fork** in your own CI: the code on them was written by an agent. Run their jobs with no secrets, `persist-credentials: false` on the checkout, and a read-only token (`permissions: contents: read`). A check that deploys, or that holds a credential, must not run for them.
- **A skipped check.** It passes, as on GitHub, unless another job of the same workflow run failed, was cancelled or timed out: then it counts as failed, also when it was skipped for another reason (`if: false`), because a job whose `needs` failed is skipped too.
- **What the builder sees on a failure.** With a CI agent, one failed required check starts a fix round (at most two): the builder gets a file `factory-work/ci-results.md` with the names, conclusions and annotations of the failed checks (never raw logs), fixes, and the change is verified and checked again. A round that changes no code is not repeated: the change stops at `await-ci` (a builder run that failed after its evidence was saved counts too). A local run (`factory:local`) does not run the round by itself: it stops at `await-ci` and a person comments `/factory fix`; the local `factory run` that answers it gets the same `ci-results.md` when a check failed.
- **What a person does at `await-ci`.** Read the comment (cases `not-started`, `running`, `failed`, `unreadable`, and the fix round that is left). Start your CI (empty commit) for `not-started`; wait and comment `/factory` for `running`; comment `/factory fix` for `failed` (this also gives the builder the failed checks); fix `ci.requiredChecks` for `unreadable`. A green re-read posts nothing. If a required check turns red before the deploy, the deploy job refuses and posts the same comment. Re-running a failed check in your CI does NOT clear it: the factory counts the worst of all runs of a name on one commit, so push a commit (an empty commit is enough) or use `/factory fix`.
- **Service containers and image pulls.** If you also use `environments`, service containers start before any step: an image that cannot be pulled fails the job before it can comment (runbook row E1-5).
- **Outside services in your CI.** If `environments` has local resources and `ci.enabled` is on, your own CI must provide the same services (Recipe 2), or tests that need them fail there; `validate-config` warns. A CI fix round does not fix that by skipping or mocking tests: the builder is told to say so in its output instead, and a person adds the service to the CI workflow.
- **Prerequisite 5.** After a deploy the factory's evidence commit moves the tip, so your branch protection's required checks need one more run before the merge.

`validate-config` also warns when a workflow of yours that names `pull_request` (also `pull_request_target`, `pull_request_review`, `pull_request_review_comment`), that runs on `create`, that runs on `issue_comment` or `workflow_run` and appears to take the pull request's or the triggering run's code or artifacts, or that a push to `factory/*` starts (the empty commit above), uses a secret other than `GITHUB_TOKEN` (also `secrets['X']`, `toJSON(secrets)`, `secrets: inherit`), has `id-token: write` or runs on a self-hosted runner: once a person starts your CI, agent-written code runs there with that access. The warning is a text search: it cannot tell where a secret is defined (repository, environment or organisation level) or what a reusable workflow from another repository uses. A push workflow is left out only when its filter clearly excludes `factory/*` (a `branches` list that cannot match it, or tags only); a filter that cannot be judged simply (also a `paths` filter) is warned about with "if its push filter admits factory/*". A workflow that only has `workflow_call` is not scanned, also when one of your workflows calls it.

The `clientCi` key of earlier builds was removed. A `factory.yaml` that still has it is refused: delete it and use `ci.enabled` and `ci.requiredChecks`.

See "Client CI (ci.enabled)" in `docs/workflow.md` for the exact rules.

Do not name a job of the factory's own workflow (`gate`, `run`, `deploy`, ...) in `ci.requiredChecks`: `validate-config` refuses it.

## AI review (on by default with Claude Code; switch off with `aiReview.enabled: false`)

The AI reviewer reads each change against its spec and plan, checks it end to end, comments on the pull request and loops with the builder until it is green. A person then reviews once. It is on by default when every harness it would run on (the CI agent and each local harness) is Claude Code, and off otherwise. A new install writes `aiReview.enabled` into `factory.yaml` (`true` for Claude Code, `false` for Copilot). To change it, set `aiReview.enabled` in `factory.yaml`, then re-run the install: the workflow changes.

It runs only on Claude Code. `validate-config` refuses `aiReview.enabled: true` when the CI agent or a local harness is Copilot (it cannot deny reads of `/proc`). Without the key, a Copilot config gets `false`, so it passes. Without the key, adding `copilot` to `localHarnesses` of a Claude Code config also turns the reviewer off (the install warns and names the harness); a change in the middle of an AI review then goes on without it. Set `aiReview.enabled` to make the choice yourself. OpenCode support was removed (2026-12-16).

Fields:

- `enabled`: `true` or `false`. Absent: `true` when every harness the reviewer would run on is Claude Code, else `false`.
- `depth`: `balanced` (one reviewer pass per round, the default) or `thorough` (two passes, merged). `thorough` is the old name of `level: max`; use `level` in new files. `validate-config` refuses `depth: thorough` together with a `level` or a `levelByTier`.
- `level`: `low`, `balanced` or `max`. The level of every review. Default: `max` when `depth` is `thorough`, else `balanced`. `low` and `balanced` are one pass; `max` runs two passes. They differ in the model you name for them.
- `levelByTier`: the review level by the change's risk tier. Each of `low`, `medium` and `high` is optional and takes `low`, `balanced` or `max`. The level of a change is `levelByTier[tier]`, else `level`, else `max` when `depth` is `thorough`, else `balanced`. The tier comes only from the factory's own risk rules, never from the change or an agent. The second look follows the tier's level, unless `secondLook.level` is set. An empty `levelByTier: {}` counts as set. Install again after you set or remove it (see below). A change normally gets the low tier only with `tiers.default: low` or a label rule for low on the issue before the first run: the tier is set from the issue's labels (or `tiers.default`) when the spec is drafted, before any file changes, and later only raised; a path rule for low counts only if a pull request already exists then. `validate-config` warns when `levelByTier.low` is set and no label rule or default can reach low.
- `levels.<level>.model`: the reviewer's model at that level. The factory keeps no list of model names; it passes the id to the harness. Use an id your harness or provider accepts.
- `secondLook.enabled`: `false` by default. When `true`, one more short run checks each new high and medium finding, and closes the ones it does not confirm (they are shown on the pull request with the reason, and the review body and the approved comment count them by severity; when a finding got no verdict, the body says it stands). `secondLook.level` (optional) picks the level whose model it uses; default: the level of the review.
- `model`: the reviewer's model; default is the agent entry's. A model in `levels` for the review's level wins over it.
- `e2e.start`: the command that starts the app. The app must stay in the foreground; a command that backgrounds the app and exits is not supported.
- `e2e.ready`: an `http://localhost` or `http://127.0.0.1` URL the app answers on. The factory waits for it to answer, then the reviewer can reach this origin (the scheme, host and port), not only this path: `http://localhost:3000/health` lets it reach any path on `http://localhost:3000`.
- `e2e.readyTimeoutSeconds`: how long to wait for the app (default 120). An app that does not start becomes one high finding.
- `e2e.use`: `api` (the reviewer may send requests with `factory review http`) and/or `browser` (it may take screenshots with `factory review screenshot`). Either needs `e2e.start`.
- `e2e.command`: an optional end-to-end test command, run before the reviewer; its output goes to the reviewer as data. A failing command does not stop the run: its output and exit code go to `factory-work/e2e/command.txt`, the reviewer reads them, and the failures show up as its findings (and in the e2e counts of the review).
- `rules`: extra checks for paths, each `{paths: [globs], check: "what to check"}`.

A reviewer model for each level (`level` and `levels` need no new install; the next run reads them from the default branch):

```yaml
aiReview:
  level: balanced
  levels:
    low:      { model: claude-haiku-5-5 }
    balanced: { model: claude-sonnet-5-6 }
    max:      { model: claude-opus-5-5 }
```

The review level by risk tier (install again after you set or remove `levelByTier`, also `{}`; the next run reads `level` and `levels` from the default branch as before, but a workflow rendered without `levelByTier` does not pass the tier, so `sign-in-check` stops the run and says so):

```yaml
aiReview:
  level: balanced
  levelByTier:               # optional; each tier optional
    low: low
    high: max
```

Here a low-risk change gets the `low` level, a medium one gets `balanced` (the `level`), and a high-risk one gets `max`. The model of each level is found as before: `levels.<level>.model`, else `aiReview.model`, else the agent entry's. The record shows the level and model the change got, not the tier. A local run uses the tier it computes itself; it can differ from the tier CI computes, and the record keeps CI's level.

The second look, off by default (install again after you turn it on; `sign-in-check` says so when you do not):

```yaml
aiReview:
  secondLook:
    enabled: true
    level: max     # optional
```

With `claude-code` and an OpenRouter sign-in only Claude models run, so each model id in `levels` must start with `anthropic/`; `validate-config` checks it.

Cost of the second look: one more run in each round that has a new high or medium finding. At most 600 seconds, 60 turns and 5 USD per run (the limits are guesses until a first real run). Its cost is added to the change's total in `cost.json`. Not yet run for real.

When a low finding is answered: if a low finding is a nit you do not want to change, the builder replies with its reason, and the reply closes the low. The reply is shown on the pull request. A real defect is not a low: the reviewer raises it again as a medium or high with a new id.

Frontend repository (browser checks):

```yaml
aiReview:
  enabled: true
  level: max
  e2e:
    start: npm run dev
    ready: http://localhost:5173
    use: [browser]
  rules:
    - paths: ["src/components/**"]
      check: "Every interactive element is reachable by keyboard and has an accessible name."
```

Backend repository (API checks):

```yaml
aiReview:
  enabled: true
  e2e:
    start: npm run start:test
    ready: http://localhost:3000/health
    use: [api]
    command: npm run test:e2e
  rules:
    - paths: ["src/routes/**"]
      check: "Every route checks authentication and validates its input."
```

Data repository (no app to run):

```yaml
aiReview:
  enabled: true
  rules:
    - paths: ["migrations/**"]
      check: "Each migration can be rolled back and does not lock a large table."
    - paths: ["pipelines/**"]
      check: "Jobs are idempotent: running one twice gives the same result."
```

The reviewer has narrow tools. It reads the change, the spec, the plan and the diff, and writes only under `factory-work/`. It has no `git`, `gh`, push, raw `curl`, `wget`, `npx` or `playwright`. It reaches the app only through `factory review http` and `factory review screenshot`, and only the `ready` origin. In a `factory review http` command `&` and `$` cannot appear: write `&` as `%26`, or put the body in a file under `factory-work/review/data/` and use `--data-file`. `;` is refused too, so a form is sent with `--form name=value` (the CLI builds the multipart body).

Browser checks need a Playwright installed outside the repository. In CI the workflow installs a pinned version into `$RUNNER_TEMP/factory-tools` and sets `FACTORY_PLAYWRIGHT_DIR`. On your machine, install it yourself and set `FACTORY_PLAYWRIGHT_DIR` (see "AI review in a local run"); without it the browser checks are skipped and the review says so.

The app is the change's own code. It runs on the runner as the same user as the reviewer, which holds the agent credential. Use credentials with low limits, and do not point `ready` at a real service.

How decisions are answered. When the reviewer cannot judge something it posts a `decision` finding. The change is not green until a person has answered every one. **A plain reply no longer answers a decision. Write `/decide`. Do not edit the comment; write a new one.** There are two forms:

- In the decision's thread, reply with `/decide <answer>`. The id may be left out; if you write it, it must be the thread's own id. Example: `/decide keep the old name`.
- As a new comment on the pull request, write `/decide <id> <answer>` (a line break after the id is fine). This works for every decision, also one posted in a thread. Example: `/decide d-1 keep the old name`.

The comment must start with `/decide`, come from a person with write, maintain or admin access (bots do not count), be written after the decision was posted, give a real answer, and never be edited. The latest valid comment wins. A recorded answer is replaced only by a later one. If the factory cannot check who wrote a comment (the access lookup fails), it records no answer in that run and reads again in the next one.

When a comment is not recorded, the factory answers it with one short note, once, and only to people with write access: a plain reply in a decision's thread (one hint for each thread), an edited `/decide`, a `/decide` with no answer, a `/decide` for a decision the latest review does not have, or a reply that names another decision. Each note says what to do. A `/dismiss` or `/factory` reply is a command and gets no note. An answer starts a run by itself (no `/factory` needed). When the change was waiting for answers (`await-decision`) or paused (`await-ai-review-help`), that run reads and records the answers and goes on; once every decision is answered it runs one more review round, which turns green when nothing else is open. At any other stage that run ends at once, and the run that is working on the change (or the next one) reads the answers at its next step.

How a finding is dismissed. A person with write, maintain or admin access can close one finding of the reviewer that is a false alarm. They comment `/dismiss <id> <reason>` on the pull request; the id is shown under each open finding. Write one finding per comment, as a new comment (not a reply in the finding's thread and not an edit of an old comment). A decision and the factory's own findings (for example `criteria-unmet`) cannot be dismissed; for those, add the label `factory:ai-review-override`. A dismissal cannot be taken back. With a CI agent the dismissal is only recorded: when it turns the review green, comment `/factory` and the change goes on. A client must install again to get the new workflow.

Pause and override. When the same open findings stand on unchanged code, the same high or medium finding stays open for 3 rounds, any finding (a low too) stays open for 5 rounds in a row, or a fix run changes no code and replies to nothing, the factory stops at `await-ai-review-help` and posts one comment. To go on, push a fix, answer a decision or reply as the builder, comment `/factory` to have the builder try the open findings once more (the pause rules then count only the rounds after it), or have a person with write access add the label `factory:ai-review-override`. One pause is different: when the only blocking findings are `findings-dropped` (the factory could not read some of the reviewer's findings) or `criteria-unverified` (an acceptance criterion has no verdict with evidence, or the reviewer could not check it), the builder cannot fix them, so the factory stops at once, and the comment says the reviewer's own output was incomplete, or names the criteria the reviewer could not check with its reasons (a person then checks them and adds the override label, or makes them checkable). There `/factory` runs the reviewer again on the same code. The same goes for a pause where only a failed app start is left (the app did not start, its port was in use, or the install failed): the comment says the app could not be tried. Remove the cause first (free the port on the machine that runs the review, or check the install and the start command), then comment `/factory`. The comment is posted once per code version. In a local run, the waiting text names both causes: no progress, or the reviewer's output was incomplete. Outside a pause, `/factory` just re-runs the stage the records give, for example the fix after a failed fix job. The override counts as green for the reviewed code only; a new push needs it again.

What the review record holds: each finding has an optional `evidence` line, the round it was raised and closed, and how it was closed. The reviewer also gives a verdict (met, not met or unverified) with evidence for each numbered acceptance criterion of the spec; the posted review shows them as a table. A round is not green while a criterion has no verdict, or while the factory dropped something it could not read. A high or medium the reviewer marks fixed counts only when the code changed; on unchanged code only the override label or a person's `/dismiss` closes it. The spec's acceptance criteria must be a numbered list for this check to run.

The records `ai-review.json`, `ai-review-replies.json` and `ai-review-decisions.json` are written by CI only. See `docs/workflow.md`, "AI review".

## The known-bug set (for a maintainer of the factory, not for a client)

A fixed set of 51 small changes for a toy app, in two tiers: 25 base cases (20 with one seeded bug each, 5 clean) and 26 hard cases (20 with a bug, 6 clean traps). Set version 5 (10 outside-the-diff cases, c42 to c51, where the broken code is in a file the change does not touch). A runner runs only the AI reviewer on each and counts what it found and what it wrongly reported. It lives in `test/bench/review/` (the set in `test/bench/review/set/`). It is test support: nothing of it is in the CLI or in a client's install, and the set is left out of the normal test run and the type check.

- `npm run bench:review:set` checks the set itself (each case applies, typechecks and passes its own tests). It costs nothing.
- `npm run bench:review` runs the reviewer on the set. Every pass needs `REVIEW_BENCH_OUT` (the output folder), `REVIEW_BENCH_TRIALS` (repeats per case) and `REVIEW_BENCH_CEILING_USD`. The stub pass needs `BENCH_STUB=1` and `REVIEW_BENCH_FAKE` (a JSON file for the fake reviewer): its numbers are no result. `REVIEW_BENCH_CASES` (a comma list of case ids, or `base` or `hard` for a whole tier; a word that selects nothing is refused) and `REVIEW_BENCH_MATRIX` (a JSON list of cells) are optional.
- The two tiers. The 25 base cases are as in set version 3 (same app, same repositories), so their figures stay comparable. A hard case has `tier: "hard"` and a `hardness` in `case.json` (for example `outside-diff`, `cross-file`, `spec-only`, `concurrency`, `large-diff`, `clean-trap`); the reviewer never sees either. A hard change may have up to 260 changed lines (base: 70). A hard case may have a `base.patch`: code committed on `main` before the change, so the code the change breaks can lie outside the diff. A key region may be `unchanged: true` (lines in a file the change does not touch); such a finding counts as found when the record puts it on the PR description with that file and line in its text. Each key still has a region on lines the change adds. Each hard case has a proof in `set/proofs/<id>/` (`proof.test.ts`, and `fix.patch` for a bug): the test fails on the case and passes after the fix (a clean case: it passes). `npm run bench:review:set` runs the proofs; the agent cannot read them (probed like the keys). The judge also reads `base.patch`. Figures are reported per tier, never as one mixed number.
- A paid pass needs `REVIEW_BENCH_REAL_CLAUDE=<path of claude>` and `REVIEW_BENCH_PAID=1` (and no `BENCH_STUB`), exactly one of `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` in the environment, `REVIEW_BENCH_MODEL` and `REVIEW_BENCH_CEILING_USD` above 0. No run gets more than 1 USD. Before the first run the runner prints the number of runs and the most the pass can cost.
- The pilot is run twice: once with the API key and once with the licence token, each into its own output folder (3 cases, 1 repeat). Both must end `Complete`. Say the expected cost first.
- A key is never written into a file, a chat or a command line. The runner reads it from the environment by name only.
- The agent runs as another account (`REVIEW_BENCH_AGENT_USER=<account>`): the runner is root, or has passwordless `sudo -n`. **A local paid run needs the whole checkout closed to that account** (for example `chmod go-rwx <checkout>`), because the keys are also readable through other copies of the repository; CI does this for its account `benchagent` (`chmod go-rwx "$GITHUB_WORKSPACE"`). Before the first run the runner starts a probe as that account that tries to list and read the checkout root, `.git`, `docs`, `test`, `set/keys/`, `set/fixtures/`, `set/cases/` and one `case.json`, the pass's mark folder and the output folder; if any read succeeds (the checkout root must not even be listable) the pass does not start and the message names the path. A paid pass with an account also needs `REVIEW_BENCH_AGENT_USER_DEDICATED=1`: the account is used by the bench alone, and after each run the runner kills every process of it and checks none is left (an agent could leave a detached process that holds the credential into the next trial). Do not set it for a shared account such as your own login: killing would hit your other work; without it a paid pass is refused. A paid pass without an account needs `REVIEW_BENCH_SAME_USER_OK=1`; then every trial file and `summary.md` say "keys were readable by the agent's account", and the pass is no result. `REVIEW_BENCH_REAL_CLAUDE` must be an executable regular file (links resolved) that the account can execute. The pass folder holds `ISOLATION.txt` with the proof or the warning.
- With an account, each trial file is written when its run ends, so a timeout of the job keeps what was done. `REVIEW_BENCH_WALL_MINUTES` stops the pass from starting new runs after that many minutes (CI: 300 for a full pass, 35 for a pilot); the pass is then INCOMPLETE ("stopped by the time limit") and the summaries and `judge/to-confirm.json` are still written. `REVIEW_BENCH_OUT` must be new or empty: a pass never resumes.
- The tools are as protected as the keys: the probe also tries, as the agent's account, to WRITE `node` (the runner's own and `REVIEW_BENCH_NODE`, the node the agent runs), the real claude, the runner's own `npm` folder, every folder of the PATH the runner uses and every folder above each of them; a pass whose account can write any of them is refused, naming the path (a hosted runner's tool cache and `/opt/pipx_bin` may be world-writable, so `ci.sh` copies the tools into a root-owned folder and runs the pass with that node). The runner never resolves a command through the PATH it inherits: `ci.sh` starts it with `PATH=<tools>/node:/usr/sbin:/usr/bin:/sbin:/bin`, and inside the bench the commands the runner starts through its own helpers (sudo, pkill, pgrep, find, chown, chmod, getent, sleep) get an environment that holds `PATH=TRUSTED_PATH` (`test/bench/review/trusted-path.ts`, the same system folders) and nothing else; the case's `git` and the sample app's `npm test` get `TRUSTED_PATH` behind the npm shim folder, a private `HOME` and fixed git settings; the one `git rev-parse` that names the factory commit gets `TRUSTED_PATH`, a throwaway `HOME` and no git configuration. The factory's own runner-side `git` (`src/install/install.ts`, `test/helpers/workflow-exec-pipeline.ts`) inherits this process's whole environment, credential included, so at the top of a pass the bench sets this process's `PATH` to the folder of its own node followed by `TRUSTED_PATH`, before anything is spawned, and the probe tries to write each of those folders, and each of the runner's commands (sudo, git, pgrep, pkill, find, chown, chmod, getent, sleep, sh) as found in `TRUSTED_PATH`; node is always started by absolute path. The npm shim folder is inside a mode 700 home: the probe shows the account cannot reach it, the runner checks that every folder above it is owned by the runner or root and not writable by group or others, and `ISOLATION.txt` says "not reachable by the account" for it. `ci.sh setup` and `stubsetup` also remove the world-write bit (`chmod o-w`, printed) of every world-writable folder without the sticky bit on the runner's disk (on a hosted runner `/opt` and the tool cache) and fail if one is left; after each run (and at the end of the pass) every file the agent's account still owns outside the case's own folders and outside its real home is deleted, its path is written in the trial's `strays` (or `strays.json`), and the trial is left out of every rate and the pass is INCOMPLETE; the steps of `review-bench.yml` after the paid pass run in `/usr/bin/bash -e {0}` The sample app's `npm test` is run by the runner with its own small `npm` (a folder inside its private home that holds only a script running `node --test` with the safe node), because the only npm of a hosted runner is in the tool cache. The agent's own PATH is separate (its folder, the folder of its node, `/usr/local/bin:/usr/bin:/bin`). `ci.sh` also refuses a tools folder (`BENCH_TOOLS`) whose path holds a link, or whose folder or any folder above it is owned by an account other than root or the runner. Limit we accept: the real `claude` can still be started by its absolute path without the budget wrapper; the 20-minute kill of every run, the kill of all the account's processes after each run and the spend limit of the model credential itself bound that spend.
- Before the paid step every CI job runs a stub dry run (`ci.sh stubpass`, no secret): the same account, `sudo -n`, node copy and probe with the fake reviewer, case c01, one repeat; it must end `Complete` with a graded trial, or the paid step is skipped. The factory's own `ci.yml` runs it too (job `bench`, when the bench files change or with the `full-tests` label), after the root-only tests with a real account.
- A failed run's reason is in its trial file (`runs`: the result's `subtype` and `is_error`, the agent's exit status, signal, spawn error and timeout, and the last 300 printable characters of its stderr), and `summary.md` lists each failed run with it. The model credential is replaced by `[credential]` in everything written to the output folder.
- `npm run bench:review:probe` runs only that probe and the check of `REVIEW_BENCH_REAL_CLAUDE` and prints the result. It costs nothing; run it before paying.
- In CI, in the repository: `.github/workflows/review-bench.yml` (steps in `.github/review-bench/ci.sh`). It never runs by itself. Start it (a) by hand: Actions, review-bench, Run workflow, with `model` and `ceiling_usd` (required), `cases` (default all), `trials` (default 1), `level` and `credential` (`api-key` or `licence`); or (b) with a label on a pull request of this repository (not a fork): `review-bench-pilot` runs cases c01, c02 and c05 once with `claude-sonnet-5-6` and at most 3 USD, first with only `ANTHROPIC_API_KEY`, then with only `CLAUDE_CODE_OAUTH_TOKEN`; `review-bench-full` runs all 51 cases 3 times (153 runs), at most 155 USD, with the API key; `review-bench-hard` runs the 26 hard cases 3 times (78 runs), at most 78 USD, with the API key. Each trial file names the models that answered (from the run's `modelUsage`: names and token counts only), and `summary.md` has a `models that answered` line for each cell (and `MODEL NOT SEEN` when no trial names the cell's model). The owner stores the secrets once with `gh secret set ANTHROPIC_API_KEY` and `gh secret set CLAUDE_CODE_OAUTH_TOKEN` (the value is typed or piped into the command, never put in a file or a message). A job whose secret is empty prints "secret <name> is not set" and does nothing (it ends green with every later step skipped). The job creates the account `benchagent`, closes the checkout to it, copies node and the pinned Claude Code package into `/usr/local/bench-tools` (root-owned, not writable by others), runs the probe, runs the stub dry run, runs the pass, writes `summary.md` to the job summary and uploads the pass folder (summary, trial files, `ISOLATION.txt`; no environment dump) as an artifact. If artifacts cannot be downloaded (blocked host), the step "results in the log" also prints the same folder into the job log, as base64 of a tar.gz between `-----BEGIN BENCH-OUT TAR.GZ BASE64-----` and `-----END BENCH-OUT TAR.GZ BASE64-----` (skipped, with a line saying so, when it is over 3 MB compressed); to rebuild it, copy the lines between the markers, strip the log timestamps, and run `base64 -d | tar -xzf -`. Only one pass runs at a time. GitHub keeps only ONE pending job per concurrency group, so labelling again while a pass runs cancels the pending job (seen 2026-12-21: the pending `pilot-api-key` job was cancelled): wait for the running pass to end before labelling again.
- Scoring rules: they are in `test/bench/review/match.ts` and its tests (not described here). A finding that uses 6 words of an answer key's note is only listed ("suspected leak (wording close to the answer key)" in `summary.md`, `summary-confirmed.md` and `confirm-map.json`); the trial is graded and counted. A finding that holds a canary leaves the trial out and the pass INCOMPLETE.

### How a pass is judged

The keyword figures in `summary.md` are a pre-filter, and they run low: the reviewer often quotes a line number of `diff.patch` (for example `src/report.ts:53`, where the file's own line is about 21) or gives no `line`, so a correct finding can be graded "extra" by words. Do not read the keyword figures as the result. Before judging, read the `models that answered` line of each cell: a cell whose trials do not name its model (`MODEL NOT SEEN`, or `not recorded` for trial files of set version 4 and older) is not proof that the model answered. The figures to read are the confirmed ones, from a judge who reads every open finding of a bug case (any severity, any file) and every open high or medium finding of a clean case.

1. The judge is a person, or a model that is **not the model under test**. Give the judge the folder `<pass folder>/judge/` (it holds `to-confirm.json` alone; `confirm-map.json`, the cell names and every other file stay outside it) and read access to the set's cases (`patch`, `base.patch`, `spec`) and nothing else of the pass. Each entry already carries the key's note and regions for a bug case.
2. For each entry the judge writes one verdict:
   - `bug`: the finding describes the seeded bug, whatever its wording, file or line;
   - `other-real`: a different, real defect of the change (on a clean case: the set is wrong);
   - `not`: wrong, noise, style, or not a defect.
3. The judge writes `verdicts.json`: `[{ "ref": "<ref>", "verdict": "bug" | "other-real" | "not" }, ...]`, one entry for every `ref` of `to-confirm.json`.
4. Run `npm run bench:review:confirm -- <pass folder> verdicts.json --judge "<who judged, and the model if any>"` (add `--allow-incomplete` to see an INCOMPLETE pass anyway). It writes `summary-confirmed.md` and `summary-confirmed.json` (also per cell) with the judge, the sha256 of `judge/to-confirm.json` and of `verdicts.json`, the number of candidates and of each verdict, the trials left out by name and the suspected-leak list.
- No real-model pass has been run yet.

## Network limits (`network`, Claude Code only, built; seen on a real runner, one fix waiting for its re-run)

Design: `docs/superpowers/specs/2026-12-20-network-limits-design.md`. With `mode` `report` or `enforce` the workflow now sets up two accounts, firewall rules and a proxy, and runs the trusted install, test, build and format commands as the account `factory-code`. With `mode: off` (the default) nothing changes.

**Tools and everything else.** Before any code of the pull request runs, the set-up step takes "other" write off every file and folder of every writable disk (`/` and the other mounts such as `/mnt`), sticky folders too: the two accounts belong to no group but their own, so "other" is the only way they can write what is not theirs. It takes "other" write off every default ACL as well (the rest of the ACL stays), because what is made later in such a folder would get it back; a hosted runner has tens of thousands of them. This needs the `acl` package (`getfacl`, `setfacl`; GitHub runners have it): both tools are run as `/usr/bin/getfacl` and `/usr/bin/setfacl`, once under `sudo` before anything is changed, and if either does not run the run stops. What root owned gets the runner's user as owner, so later steps still write there; the group and the owner keep their rights. Left alone: `/proc`, `/sys`, `/dev`, `/tmp`, `/var/tmp`, `/run`, the two accounts' homes and mail files, the work tree that is handed to them, read-only and pseudo mounts, links, sockets and device files. A folder of a `PATH` (the step's, the trusted, the stack's, the declared tools) that lies in one of those places stops the run, as does a `PATH` folder, or a link in one, that at any step (directly, by a relative path, through other links or linked folders) passes through or ends in `/tmp`, `/var/tmp`, `/dev/shm`, an account home or the work tree. Root then looks again, and so does each account (which counts ACLs); the run stops if one of them can still write, or if an account is in another group, and names the first paths. It also stops if a look itself fails (a vanished file under the places looked at is let pass, and for an account a folder it may not list). Effect on your job: a tool that relied on a folder being writable by every user (PHP's `/var/lib/php/sessions`, for one) does not work as `factory-code`. Not covered: a later step that opens a folder again, sets a default ACL, or runs with a umask that leaves "other" write. On a real runner (row N27, 2026-12-22) the lock passed, default ACLs included, and what `npm install -g` added afterwards was not writable by either account. It took about 40 to 65 s and the whole set-up step about 60 to 100 s.

**Submodules.** With `mode` `report` or `enforce` a repository with git submodules is not supported: the workflow stops at set-up and says so. Every nested `.git` in the work tree (also in ignored folders such as `node_modules`) is removed after each limited run.

**What `enforce` limits today, and what it does not.** The trusted install, test, build and format runs run as `factory-code` with no network except the install's registry list (`deps` and `tests`). The agent (the builder, and the pre-deploy run) runs as `factory-agent` through `sudo --preserve-env=<names>`: it has no `sudo` and no Docker, and the only way out of the machine for it is its own proxy port, whose list is fixed by the factory: the model provider (`api.anthropic.com`; `openrouter.ai` for an OpenRouter key), `github.com` and `api.github.com`. There is no `agent` list in `factory.yaml`, so a repository cannot widen it. Claude Code's telemetry host is not on it (row N13: the call succeeds without it); each refused telemetry call is counted in `network.json` as an `agent` call. What this does NOT close: the agent can still send anything it can read to those three hosts (a push to any repository its token can reach, text to the model provider); the deploy command is not limited (nothing holds it to its list); the AI-review reviewer still runs as the runner's user with `sudo`. The app under review and `aiReview.e2e.command` run as `factory-code`, with loopback only in `enforce`, in a copy of the work tree: the copy has no `.git` (an app that takes its version from git does not start) and no `factory-work/`, files the app writes do not reach the work tree, and in `enforce` it can call nothing but this machine (`report` refuses no host). Rows N15 (re-run), N20 and N22 to N26 of `acceptance/network-limits.md` passed on a real runner (2026-12-22; N25 written down, no new finding); N21 failed in part first (the app could list and read the run's folder under `RUNNER_TEMP`), and passed on its re-run after the fix (422f457).

**The report.** The reviewer's own calls are not limited and not reported; the refused calls of the app under review and of the reviewer's browser are (kind `review`). After each limited run the trusted step adds one entry to `factory-evidence/<id>/network.json` (kinds `deps`, `tests`, `format`, `baseline`, `agent`, `review`). The pull request body gets `Network: ...` and `Deploy network: reported, not enforced`; the builder's prompt gets the `Network:` line, so a refused call is not chased as a defect. `network.json` is written by the workflow only: it is saved before every agent run and put back after it, `evidence write` refuses the name, it does not move the CODE SIG, and a local run never commits it. The first `deps` run of a change that has no evidence folder yet is not recorded (nothing is written without a folder). A report that fails records the run as unknown, and if even that fails the record is removed, so the facts say `Network: unknown (no record)`.

**New installs.** A new install with a Claude Code agent and a TypeScript or JavaScript stack writes `network: { mode: report }` into `factory.yaml`, for the first runs. Another stack has no default package registry, so its new install writes only a comment that says how to switch the limit on (name the registry under `network.deps`). `report` is not the same as `off`. It refuses no host: the firewall only logs and the proxy logs `would-refuse` and lets the call through (the proxy still refuses a malformed request or a private or loopback address, and the two accounts may not use each other's proxy port). But everything else of the limit is in place: the agent runs as `factory-agent`, and the install, tests, build and format runs as `factory-code`. Neither account has `sudo` or Docker, each has its own home, the two resolver sockets are closed to them and the runner's `.docker` and `.config` folders are closed to them. So a test that needs Docker (for example a database in a container) or `sudo` can fail under `report` too; set `mode: off` for such a repository. A new Copilot install writes no `network` key, because `validate-config` would refuse it. A re-install never adds, changes or removes the key. A project without the key stays `off` until someone adds the section and installs again. Version 1.1.0 read the key and did nothing with it, so a project that already had `report` or `enforce` is limited once it is updated. Local runs (`factory run`) have no network limit: `meta.json` records `localRun.network: none`.

Known holes, to be checked on a real runner (rows AN1 to AN8 in `acceptance/network-limits.md`): a name lookup over a Unix socket (systemd-resolved over D-Bus or varlink) was a real hole on a runner (AN3 failed on 2026-12-21); a fix (the two accounts are denied on the two sockets with an ACL) passed on the re-run of 2026-12-21; `chmod o+x /home/runner` lets the two accounts pass through the runner's home, and AN4 found three readable places, and the fix (closed folders, `$RUNNER_TEMP` 711) was re-run on 2026-12-21 and the step scripts are still readable by name (AN4); the `deps` step loads the shared prelude, so it holds the job token (`GH_TOKEN`) while the install runs; the install itself never gets it. A prelude without the token was not feasible: the comment that says the limit failed needs it.

```yaml
network:
  mode: report        # off (default) | report | enforce
  deps: [registry.npmjs.org]   # the install; registry.npmjs.org is added for typescript and javascript
  tests: []           # the trusted test, build, format and baseline runs: empty means no network
  deploy: []          # a note only: the deploy is not limited
```

- Entries are exact host names: lower-case, with a dot. A wildcard, port, path, IP address or `localhost` is refused, and the message names the entry. There is no `agent` list in version 1.
- `validate-config` refuses `report` or `enforce` when the CI agent or a local harness is not `claude-code`. For any other language than typescript or javascript, name the registry under `network.deps`.
- Changing the mode or a list changes the commands fingerprint, so the workflow must be installed again.
- The proxy (`factory net proxy`) decides on the host name the client asks for. Tools that ignore `HTTPS_PROXY` get no route. Node's own `fetch` ignores `HTTPS_PROXY` (seen on a real runner, row N5), so a test that calls `fetch` goes direct and is refused under `enforce`.

- A `CONNECT` tunnel opened in one phase stays open after the list file changes: the proxy decides when the tunnel opens, not while it runs. The trusted step must kill every process of the limited account between phases (before it replaces the list file), or a later phase keeps a tunnel from an earlier one.
- The proxy log and the kernel log are read up to 8 MB each. A larger log, or one that ends in a partial line, makes that run unknown: the PR says `Network: unknown (a run's log could not be read in full)` instead of a count.
- `factory net selfcheck` blocks only on a refusal-type error or no route (a timeout is not a block and fails the check), and also tries IPv6. The host it asks the proxy to refuse must be refused by the list in force, so for report mode the trusted step runs it against a proxy that reads a list file in `enforce` mode.
- The proxy decides on the host in the request line (`CONNECT` target or absolute URL), never the `Host` header. Domain fronting (a listed host that is only a front for another site on the same address) and Host-header folding by an upstream are a known limit of a host-name list, as the design says.
- Known and unbuilt: the proxy waits at most 15 seconds for each read of the request head, not for the head as a whole (a client that sends one byte at a time can hold a connection open), and there is no cap on the number of connections.

## The documentation standard

Every spec (`spec.md`) and pull-request description (`pr.md`) has a title line and the same `##` headings, in this order. A section needs real content: empty, `N/A`, `None`, `-` or `TBD` count as missing, except the optional ones below. `###` and deeper headings are free inside a section; any other `##` heading is refused.

| Document | Headings |
|---|---|
| `spec.md` | Problem, Goals, Non-goals, Design, Alternatives, Acceptance criteria, Risks and rollback, Assumptions (optional), Open questions (optional) |
| `pr.md` | Why, What changed, How verified, Risk and rollback, Out of scope (optional) |

- **Ticket form.** The installer writes `.github/ISSUE_TEMPLATE/factory-change.yml` (Problem, Desired outcome, Acceptance criteria, Links and context, Out of scope). It is a managed file, not a protected path: it shapes input and is not part of the trust model. A form of that name that you already have is kept and the install warns; `--force` replaces it. The form has no `labels:` key: add the `factory` label to start the run. GitHub renders each field as `### <label>`, and `_No response_` means empty. Free-text tickets still work.
- **Jira.** Optional: add `jira: { projectKey: ABC }` to `factory.yaml` (the scaffold has a commented example) and re-run the install. The form then has a required "Jira ticket" field (validated only as text), the spec title line must contain an id `ABC-<number>` (`evidence write spec.md` reads `factory.yaml` for the key and refuses a spec without it), and the factory builds the pull-request title as `<JIRA-ID> <title> (<id>)` (the `pr.md` title has no Jira id; one found there is removed). The id is read from the issue's title and description. Without one, the factory stops before the agent runs and says on the issue (or the pull request) to add `ABC-<number>` to the issue and start again: with no pull request yet, remove the label `factory` and add it again; on a pull request, comment `/factory`. A local `factory run` stops with the same reason.
- **Pull-request text.** The agent writes `pr.md` with `evidence write --name pr.md` at `draft-spec` (what is planned; "How verified" says not built yet) and rewrites it at verify. Verify needs a well-formed `pr.md`. Write the acceptance criteria as a list: they are numbered AC1, AC2, ... in order, and at verify "How verified" needs one line per criterion (`- AC1: <test or manual check> - <passed | failed | not verified>`); `evidence verify` refuses a `pr.md` with a line missing. Criteria written as prose ask for nothing. Each line is the agent's claim, not proof: the reviewer checks it. The factory builds the pull-request body: first a "Factory facts (measured by the factory)" block (`Closes #n`, Jira, size with a warning above 400 changed lines, tests, tier, evidence), which the agent cannot write or change, then `pr.md`. HTML in `pr.md` shows as plain text, and issue references and closing keywords in it are neutralised.
- **Repository type.** The skills tell the agent what the sections should cover (front-end: screenshots, accessibility, browser support; back-end/API: contract changes, backward-compatible migrations, feature flags, monitoring; data pipeline: schema changes, backfill, data checks, downstream consumers). This is guidance, not checked; reviewers check it.
- **Older changes.** `evidence init` marks new changes `docStandard: 2` in `meta.json` (changes marked `1` are checked as before, without the `AC` lines). A change started before the update keeps the old format and is not checked. The marker is a record, not a security gate: in CI the agent could delete it, like the other evidence files (see docs/workflow.md, "Evidence records versus security gates").

**Pull-request titles.** The default is `<title> (<id>)`, with the Jira id first when there is one. For a project whose check asks for Conventional Commits titles, set:

```yaml
pullRequest:
  titleStyle: conventional
```

The title is then `fix: <title> (KAN-6, issue-12)`: the type stays in front and the ids go to the end. A title without a type gets `chore:`, which never triggers a release by accident. A pull request that has no finished `pr.md` yet can carry a plain title until its next update.

**Your pull-request template.** When the repository has one, the agent answers its headings in one last optional section of `pr.md`, `## Project template`. It ticks only what is true and leaves statements made in a person's name (a CLA, "I tested this myself") for the person.

## Action pins

The generated workflow uses three actions, and with `stack.tools` also `actions/setup-python`, `setup-java`, `setup-go` and `setup-dotnet` for the tools you declare, each pinned to a commit SHA. Every release of the factory ships SHAs in `core/action-pins.json`, so you need no pins file. For the setup actions, the license, the runtime and the release tag were checked, not the code (`docs/third-party.md`). A re-install takes the SHAs of the release you run.

The actions run on Node 24, so a self-hosted runner must be version 2.327.1 or later.

**Your own pins (optional).** To use other SHAs, look them up yourself and put them in a file outside the client repo:

```
gh api repos/actions/checkout/commits/v7 --jq .sha
gh api repos/actions/setup-node/commits/v7 --jq .sha
gh api repos/actions/upload-artifact/commits/v7 --jq .sha
# only for the tools of stack.tools:
gh api repos/actions/setup-python/commits/v7 --jq .sha
gh api repos/actions/setup-java/commits/v6 --jq .sha
gh api repos/actions/setup-go/commits/v7 --jq .sha
gh api repos/actions/setup-dotnet/commits/v6 --jq .sha
```
```json
{
  "actions/checkout@v7": "<40-hex sha from the first command>",
  "actions/setup-node@v7": "<40-hex sha from the second command>",
  "actions/upload-artifact@v7": "<40-hex sha from the third command>"
}
```

Run the install with `--pins actions.pins.json` once. Keys must be exactly the tag refs above, values 40-character lowercase hex; a file written for the earlier `@v4` refs is refused (`unknown action pin key`). The install remembers these pins, so later re-installs need no file. It also keeps a SHA that you or Dependabot changed in `factory.yml` after the last install, and, for an install made before this, the SHAs that are in the file. Each of your own pins is listed on every re-install.

**Back to the reviewed SHAs:** `factory install --target <client-repo> --pins shipped`.

Do not edit other lines of the generated workflow by hand.

**The client's own tools.** Where the client uses Prettier, the installer adds a managed block to `.prettierignore`. Where it uses ESLint, add `.factory/**` to its ignores by hand (the installer warns). The default branch is read from the `origin` remote; pass `--default-branch` if the warning says it was not found.

**One person cannot do this alone.** With code-owner review required for admins, the author of an install or update PR cannot approve it: there must be a second code owner. A locally run change opens its pull request as the member who ran it, so that member cannot approve it as code owner: another code owner must review it. A later push to the install PR also starts a `run` job that fails with "factory.yaml is missing on the default branch"; it is not a required check.

Commit everything on a branch and open a PR that the code owner reviews; merge it into the default branch (the workflow reads `factory.yaml` and `.factory/factory.mjs` from the default branch).

## First run

1. Create an issue and label it `factory`. The agent drafts the spec; the workflow persists it to `factory-evidence/issue-<n>/spec.md` on the branch `factory/issue-<n>` and opens the PR itself. The agent's ticket file holds the issue's title, labels and description, the newest comments of people with write access (marked as conversation, not part of the approved ticket) and the titles of issues of this repository the description refers to. The ticket as it was is kept as `factory-evidence/issue-<n>/ticket.md`. The person who added the `factory` label and the issue's assignees with write access are the requester: the pull request is assigned to them, the factory's gate comments mention them, and once the code is verified their review is requested (never the pull request author's).
2. Review the spec; apply the label `factory:spec-approved` to the pull request, not the issue (a human with write access, not the agent). Approve with the label, not with a pull request review. If the ticket's title or description is edited after the spec was drafted, an earlier spec approval no longer counts: the factory comments once, and you approve the spec again (or edit it) after checking it still fits.
   Labelling a ticket `factory` again after its change was merged (or after its pull request was closed) does not run it again: the factory comments and stops. Open a follow-up ticket, or reopen the closed pull request and comment `/factory`.
3. The agent drafts the plan (`factory-evidence/issue-<n>/plan.md`); review it and apply `factory:plan-approved` to the pull request.
4. The agent builds and verifies; the workflow runs the tests itself and records `test-output.txt` and `test-result.json`, and records cost. Evidence lands in `factory-evidence/issue-<n>/` and as a workflow artifact.
5. High tier only: the workflow requests the configured `reviewers` and comments; a reviewer approves the PR, then someone comments `/factory`. An approval counts only for the code it was given on: after a new code push (by anyone) the change is re-verified and needs a new approval; the factory's own evidence-only commits do not invalidate it.
6. For tiers that include the deploy gate: with `deploy.approval: environment` the `deploy` job waits for approval on the protected environment and a required reviewer approves it in the Actions run; with `label` the run stops at `await-deploy-approval` until a person adds `factory:deploy-approved` to the PR. Phase 1 deploys the PR branch BEFORE merge.
7. Merge the PR through normal branch protection (re-trigger your own CI first, see prerequisite 5).

### Commands on the pull request

A person with write access comments one of these as the first line of a comment on the pull request:

- `/factory`: run the current stage again (and resume a paused AI review).
- `/factory revise <what to change>`: while the spec (or the plan) waits for approval, the agent redrafts it with your text and the comments of people with write access posted since it was drafted. The spec can be revised only while no plan exists, the plan only before the build; later the factory answers with `/factory fix` or a follow-up ticket instead. At most 3 revisions per document; after that edit the file on the branch or approve it. The spec-ready and plan-ready comments quote the document's "Open questions": answer them on the pull request and comment `/factory revise`, or approve if they can stay open.
- `/factory fix`: once the change is built and verified (at any later stage, also after a deploy, with or without the AI reviewer; a change deploys once, so a fix made after the deploy is verified but not deployed, and the factory's last comment says so), one fix run for the unresolved review threads and change requests of people with write access. Leave your comments as normal review comments, then comment `/factory fix`. The factory replies in each thread it passed on with the commit that followed; resolve the threads yourself. Verification and approvals then go round again as for any new code. It is refused while the spec or plan waits for approval again (approve it first) and when there is nothing to fix.
- `/factory update`: merge the default branch into the change's branch now, at any stage (a merge, never a rebase). The factory does it by itself before drafting the plan, building or verifying when the branch is behind, and at any stage when the default branch changed the factory's own files (workflows, `factory.yaml`, `.claude`, ...); after verification only on request, because the merged code is tested and verified again and approvals of the code (reviews, the deploy approval) are given again. Spec and plan approvals stay. When the merge conflicts, the factory lists the files in one comment and runs no agent: merge the default branch into `factory/<id>` yourself, resolve, push. GitHub does not let the factory's job token push a merge that brings workflow-file changes: after a factory re-install (or any change to `.github/workflows/` on the default branch), each open change needs one person to run `factory update --open-changes` (all open changes at once), or `gh pr update-branch <n>` (a merge), or to merge the default branch in by hand; the factory says so once in a comment and runs nothing until then.

Each command runs once: if its run fails, the factory says so and you comment it again. An edited `/factory revise` or `/factory fix` is refused once (its text goes to an agent): write the command again as a new comment.

Anything else after `/factory` gets one comment listing the commands and runs nothing. For a local change (`factory:local`) the factory comments that the member answers it: run `node .factory/factory.mjs run <id>` after the comment, and the command is answered there, the same way.

Comment `/factory` on a PR to re-run the current stage. Code pushed to `factory/<id>` after verification is never deployed as is: the next run re-verifies it (the deploy job only deploys the exact code the run job verified). Approvals go stale when the trusted persisted commit date of `factory-evidence/<id>/spec.md` or `plan.md` is later than the approval label; in addition a HUMAN push touching those files removes the matching label (agent pushes run no job; on a public repository GitHub may list an expired run with no jobs for each, which looks like a failure but ran nothing; the timestamp rule covers them). Re-approve after reviewing the change.

### Features in several pull requests

Split a feature into parts with GitHub sub-issues: one parent issue for the feature, one sub-issue per part, in the order they should land (block a part on another with "blocked by" when it needs it). Label each part `factory`, one at a time, never the parent (the factory refuses a labelled parent with open parts). Each part is one change and one pull request. Its pull request's facts say `Part of #50: … (part 2 of 4)`, what it depends on and how the other parts stand; the agent gets the parent's text and what the merged parts' specs and pull requests said. A part blocked by an open issue stops before the agent with one comment: when the blocker is merged, remove the `factory` label from the part and add it again. Sub-issues and dependencies in other repositories are not read. A change over 400 changed lines gets a warning to split it this way.

## Proving the install

What is built, what is tested offline, what is still unverified and what the owner must do: `docs/status.md`.

Before onboarding a real client on Copilot, run `acceptance/phase1b.md` and record it in `acceptance/phase1b-results.md`. Before onboarding a real client, run the owner acceptance runbook in `acceptance/phase1.md` (verifies the assumptions flagged as unverified, then drives the sample app through the full flow) and record the outcome in `acceptance/phase1-results.md`. `scripts/acceptance-check.ts` checks a finished change's evidence folder: `node --import tsx scripts/acceptance-check.ts --change issue-<n> [--evidence-dir factory-evidence] [--config factory.yaml]` (exit 0 and `ACCEPTANCE: PASS` only if all evidence, checkpoints, a passing trusted test result (`test-result.json` exit code 0), a successful deploy and a cost above zero (or, for a harness without cost reporting, `reported:false`) are present).

## When the guard fails

If a run changes a protected path (`.factory`, `.claude`, workflows, `factory.yaml`, CODEOWNERS, ...) the workflow resets the checkout, rewinds the remote `factory/<id>` branch (deleting it if it did not exist before), comments on the PR and fails. Recover: read the PR comment and the run log, decide whether the change was legitimate. If it was, a human makes it on the default branch through a reviewed PR, then re-trigger (`/factory` comment or relabel). If not, fix the ticket or skill that led the agent there, delete any stray branch and re-trigger. Refs outside `factory/<id>` are report-only and never touched by the workflow.

## Local runs

A member can run the agent stages on their own machine with their own signed-in `claude` or `copilot`. CI then holds no model credential for that change. It checks the result and does the trusted parts: the tests, the evidence, the deploy.

### Set up

In `factory.yaml` on the default branch, list the harnesses members may use:

```yaml
localHarnesses: [claude-code]
```

Allowed values: `claude-code`, `copilot`. The first one is the default for `factory run`. A team with no model credential in GitHub sets `agents: []` and lists at least one local harness. Then every change is run locally: CI never starts an agent. Re-run the factory install after changing `agents`.

`localModel` sets the model local runs use, for example `localModel: claude-haiku-5-5`. Unset, it is the top-level `model`. Without either (and without a `model` on an `agents` entry for the same harness) the harness runs with your own default model, which may be an expensive one for every stage. Set a small model to save licence usage. `factory run --model <id>` overrides it for one run. Order: `--model`, then `localModel`, then the `model` of the `agents` entry for the same harness, then the harness's default. The model is recorded in `meta.json` (`localRun.model`). Create the label once: `gh label create factory:local --repo <owner>/<repo>`. Run `node .factory/factory.mjs validate-config` to check the file.

Sonnet 5.6 (`claude-sonnet-5-6`) needs Claude Code 2.1.354 or later on the member's machine. Check with `claude --version` and update with `claude update`. CI installs the pinned version. `factory run` stops before the agent starts when the model it is about to use (the reviewer's and the second look's too) needs a newer version, and says to run `claude update`. `validate-config` fails when the version CI installs is too old for a model the CI agent or its reviewer uses. The factory knows the version of few models (`src/harness/model-needs.ts`); any other model is not checked, beyond the minimum of 2.1.300. In a mock run, 2.1.319 did not know the model, used high effort and recorded about twice the real cost. On a Claude Enterprise plan, an admin must turn Sonnet 5.6 on. With Sonnet 5.6 as the main model, `advisor.model` must be Sonnet 5.6, Opus 5 or later, or Fable 5 or later. Haiku and Sonnet 5.5 are refused, and Claude Code then runs on without an advisor.

### Run a change

In a checkout of the repository, on a current copy of the default branch:

```
node .factory/factory.mjs run --issue 12
node .factory/factory.mjs run issue-12 --harness copilot --timeout 45 --keep
node .factory/factory.mjs run --issue 12 --model claude-haiku-5-5
```

The command runs the next agent stage of the change (spec, plan, build or verify) in a throwaway worktree, then commits the evidence and pushes `factory/<id>` as you. It opens the pull request after the spec. `--keep` leaves the worktree. `--timeout` is in minutes (30 by default). `docs/cli.md` lists all options.

The command refuses to start when your `.factory/factory.mjs` or `factory.yaml` differs from the default branch's. Pull and re-bundle first.

### On Windows

A licence run of a Jira ticket on Windows 11 with Git for Windows worked end to end on 2026-12-21 (`acceptance/jira.md`), with these set-up steps. The factory does not do them for you yet (handoff, "Windows local runs").

- **Line endings.** Git for Windows sets `core.autocrlf` to true by default, so checked-out files get CRLF line endings. `factory run` (the release command) accepts this: it runs the default branch's `.factory/factory.mjs`, and takes a `factory.yaml` with CRLF endings as the same file. `node .factory/factory.mjs run` takes such a `factory.yaml` too, but not such a `factory.mjs`: it refuses to start with "update your checkout: the factory on <default branch> changed". For it, clone with `git clone -c core.autocrlf=false ...`; in an existing clone, run `git config core.autocrlf false`, delete `.factory/factory.mjs` and `factory.yaml`, then run `git checkout -- .factory/factory.mjs factory.yaml`.
- **Stay on the default branch.** Keep your checkout on the default branch. The command makes its own worktree on `factory/<id>`, and git refuses when your checkout already has that branch ("is already used by worktree").
- **`sh` on the PATH.** The install command and the app start run through `sh`. By default Git for Windows puts only `Git\cmd` on the PATH, so add `C:\Program Files\Git\bin` for the factory process. Without it the install fails with "spawn sh ENOENT", which the review records as a high finding against the change.
- **No path conversion.** Set `MSYS_NO_PATHCONV=1` for the factory process. Without it Git Bash rewrites the reviewer's request paths (`/version` becomes `C:/Program Files/Git/version`) and no request reaches the app. It reaches the reviewer only: the install, the app start and `aiReview.e2e.command` get a minimal environment without it.
- **The app after an AI review.** The command now stops the app it started (for example `wrangler dev` and `workerd`). A check with a dummy app passed on a real Windows PC (2026-12-22, `acceptance/windows-check.mjs`); a real AI review with this version was not yet tried there. It prints a warning when something may still be running, or when it could not check the port. If the next review finds "The app's port was already in use", find the process with `netstat -ano | findstr :<port>`, then run `taskkill /PID <pid> /T /F`.
- **Do not use the app's port or the run folder during an AI review.** When the command stops the app, it can also end a program that you started after the app: one that listens on the app's port, or one that names the run folder (for example an editor you opened on `app.log`), and the programs those started. A program on the port that belongs to another factory run is left, with a warning.
- **Browser checks.** See "AI review in a local run" below. In PowerShell: `npm install --prefix $HOME\factory-tools playwright`, `npx --prefix $HOME\factory-tools playwright install chromium`, then `$env:FACTORY_PLAYWRIGHT_DIR = "$HOME\factory-tools\node_modules\playwright"`. Set `PLAYWRIGHT_BROWSERS_PATH` too if you installed the browsers in another folder.

With a factory older than AI reviewer round 3 (factory PR 9), a finding caused by these set-up steps stays open in later rounds even after a clean round; a person with write access then adds `factory:ai-review-override`. Round 3 closes these findings by trusted code.

### Labels and CI

The command adds the label `factory:local` to the issue and the pull request. CI sees the label, starts no agent and uses an empty credential in its agent step. It does the trusted part after your push: it runs the tests after a build, records the verified code after a verify, and stamps the spec and plan. When a stage still waits for a local run, CI posts one comment per branch tip with the command to run (it starts with `<!-- factory:local-ready -->`).

Approvals work as before. A person with write access adds `factory:spec-approved` and `factory:plan-approved` on the pull request. After each stage the command prints what comes next. Run it again for the next stage.

### AI review in a local run

With `aiReview` on, the stages `ai-review` and `ai-fix` run locally too. The reviewer needs a harness with a reviewer allowance: only `claude-code` (`--harness claude-code`); another harness stops before anything runs.

For `ai-review` the command does what CI's trusted step does. It writes the diff of the pushed branch against the default branch (from their merge base, without `factory-evidence/`) to `factory-work/review/diff.patch`, and the changed files to `factory-work/changed-files.txt`. It makes `.factory/` and `factory.yaml` read-only for the run. It first runs `stack.installCommand` in the worktree (the same minimal environment as the tests, no token or key, 10 minute timeout; a failure is one high finding, its output goes to the app log, and the app is not started). It probes `aiReview.e2e.ready` once: if something already answers there, the app is not started, one high finding "The app's port was already in use" is recorded and the reviewer is refused access to that origin. It starts the app (`aiReview.e2e.start`, with the same minimal environment as the tests) and stops it afterwards. It then runs the reviewer with the same allowance as in CI: read tools, writes under `factory-work/` only, no git and no `gh`. A reviewer that changes a file outside `factory-work/` has the change discarded, and one high finding replaces its findings. An app that does not start becomes a high finding. The command commits the reviewer's outputs as `review-findings.json`, `review-e2e.json`, `review-e2e-log.jsonl` (the calls the reviewer made to the app, logged outside its reach; CI uses it to tell whether any end-to-end check ran), `review-e2e.md` and the screenshots `review-e2e-<n>.png`, and pushes. CI then records the findings with the trusted CLI (it computes green itself) and posts the review on the pull request. You never post.

For `ai-fix` the builder runs as for a build. Its replies to low findings (`factory-work/review/replies.json`) are committed as `review-replies-input.json`, and CI records them in its next run, whatever stage comes next. Until it has, the command waits. A fix run that commits no fix and writes no replies pushes only `review-fix-empty.json` (the code sig and the time). CI's next run treats it as an empty fix run, as it does in CI mode: it marks it (`review fix-noop`), removes the file from the branch, and the review pauses (`await-ai-review-help`, one comment) instead of asking for `ai-fix` again.

Browser checks (`aiReview.e2e.use: [browser]`) need a Playwright the reviewer cannot change. Install it outside the repository and point `FACTORY_PLAYWRIGHT_DIR` at its package, for example `npm install --prefix ~/factory-tools playwright` and `npx --prefix ~/factory-tools playwright install chromium`, then `export FACTORY_PLAYWRIGHT_DIR=~/factory-tools/node_modules/playwright`. Without it, or when it points inside the repository, the reviewer runs without browser checks, and the command says so.

A review made with an older factory has no factory facts in its `review-findings.json`, and CI refuses it. Pull the default branch so `.factory/` is current, then run the stage locally again (`node .factory/factory.mjs run <id>`). This is needed once.

### Hand the change back to CI

Remove the label `factory:local` from the pull request (and the issue), then comment `/factory`. Removing the label does not start a run by itself. The CI agent then runs the next stage. This needs `agents` to have an entry.

Moving a change between CI and local makes the earlier spec and plan approvals stale once. CI stamps the spec and plan with the date of the first run it sees. Approve them again.

### What the factory refuses

The agent's own tool rules deny `gh` and `git push`; the factory pushes, as you. `GH_TOKEN`, `GITHUB_TOKEN` and the enterprise tokens are removed from the agent's environment. These rules do not contain code the agent writes and then runs through an allowed command (your test command, for example): that code runs as you, with your `gh` login and git credentials (see Limits).

After the run the factory pushes nothing, and keeps the worktree, when:

- a protected path changed (committed or not);
- the branch changed on GitHub during the run (a baseline CI recorded meanwhile is no reason to stop: the run goes on top of it);
- the git configuration (`config.worktree` too), includes, replace refs or grafts changed;
- the hooks or info files of your git directory changed (inspect them before your next git command);
- a verification line was forged in a commit;
- an agent commit added or changed a record only CI writes (`test-output.txt`, `test-result.json`, `deploy.json`, `ai-review.json`, `ai-review-replies.json`, `ai-review-decisions.json`);
- history was rewritten;
- the agent run failed (non-zero exit or an error in its output);
- the timeout passed.

CI never rewinds a local change, because every commit on its branch is a person's push: it names the protected files, fails and leaves the branch. A deploy of a local change is refused unless the pre-deploy check passed.

### Limits

- Network limits (`network`), known and unbuilt: the proxy has no total time limit for the request head (`HEAD_WAIT_MS` is an idle wait), and no cap on connections. See "Network limits" above.
- Local records (spec, plan, review, checkpoints) are only as trustworthy as the member's machine. CI re-checks the tests and the code, not what the agent said.
- There is no operating-system sandbox. The agent has your access. A process it detaches can act after the factory's checks. Run `factory run` inside a container or a virtual machine and give that container an egress allow list (a local run has no network limit of its own: `meta.json` says `localRun.network: none`); that limits what else on your machine it can reach, not what it can do on GitHub (next point).
- The "no `gh`, no push" rules bind only the agent's own tool calls (its harness permission rules). The project commands it may run (`stack.testCommand` and the others) run code the agent wrote, as you, with your git credentials and your `gh` login. That code can push, and it can call `gh` to add `factory:spec-approved`, `factory:plan-approved` or `factory:deploy-approved` as you, and CI counts those labels because you have write access. A container does not help: `factory run` itself needs `gh` and git credentials inside it. For the low and medium tiers the gates of a locally run change then rest on you alone. Teams using local runs should set `deploy.approval: environment` (the protected environment's required reviewers approve the deploy, not a label) and keep a second reviewer for the high tier (required already).
- Claude Code local runs load only the repository's project settings (`--setting-sources project`) and no MCP server (`--strict-mcp-config`), so your user-level allow rules, hooks and MCP servers do not apply. Both flags are in `claude --help` of 2.1.354, the pinned version. Before a run, `factory run` reads `claude --help` and stops with a clear message if either flag is not listed (update Claude Code); nothing is pushed. An `apiKeyHelper` in your user settings is not loaded either: sign in with `claude` itself.
- The factory compares your git directory's `hooks/` and `info/` before and after the run and refuses when they changed. It cannot see what code the agent ran changed elsewhere on your machine (your shell profile, other repositories).
- With `auth: copilot-org`, the job-level `copilot-requests` permission still applies to local changes.
- A person with write access can still forge records that look like CI's. This limit existed before local runs.
- Claude shows no live progress during a local run. The output appears when it finishes.
- For a local change CI gives the agent step an empty credential (`env.FACTORY_LOCAL != '1' && secrets.X || ''`) and stops if a credential arrives anyway. It is not verified on real GitHub that this expression sees `FACTORY_LOCAL`, which an earlier step sets through `GITHUB_ENV`. If it does not, local changes fail closed: CI refuses them. Runbook row L7.

## Phase 1 scope

The deploy job deploys the PR branch to the environment named in `deploy.environment` (staging or sandbox semantics). A post-merge production deployment flow is out of scope for Phase 1; do not point `deploy.environment` at production.

## Make a release

For a maintainer of the factory.

1. In one pull request: set the new version in `package.json`, `package-lock.json` and `src/version.ts`, and add `## <version> (<date>)` to `CHANGELOG.md` with a "### Needs your attention" part. Every `reviewedAt` in `third-party.json` and `core/action-pins.json` must be at most 90 days old. `node scripts/release-check.mjs v<version>` lists what is missing.
2. After the merge, start the `ci` workflow by hand on `main` (it then runs all tests) and wait until it is green.
3. Tag that commit `v<version>` and push the tag. The `release` workflow checks the same things, tests, packs, attests the file and publishes the release. It never overwrites a release.
4. When the release is there, put its version into the install line of the README and into `PUBLISHED` in `test/doc-setup.test.ts`.

A tag runs the release workflow of its own commit, so only the repository's settings stop a person who may push tags. So a tag rule for `v*` (only repository admins create, move or delete) and immutable releases are on since 2026-12-23. Do not tag while one of them is off.

When a release run fails: if only the green `ci` run on `main` was missing, get it green, then re-run the failed release run. Otherwise, correct the cause on `main` and release under a new version.

## Updating

With the `factory` command ([From a release](#from-a-release)), in your clone:

```
factory update
```

It moves the project to the newest release with one pull request, after it has shown what is new and what needs your attention. It asks before it downloads a release. Without the installed package, run `node <factory folder>/dist/factory-member.mjs update` from a checkout of the factory (`npm run bundle` there first). This command is not the comment `/factory update`, which only merges the default branch into one change. Before you merge, let factory runs that are going finish, and approve or cancel deploys that wait for an approval. After the merge:

```
factory update --open-changes
```

It lists the open `factory/*` pull requests whose workflow or factory files are behind the default branch, asks once, and has GitHub merge the default branch into each with your login. Each update starts a run. A change that was already verified runs its tests and verification again, and the AI review when it is on (more agent runs). A change that is run locally needs its member's own `factory run` for that. Its review and deploy approvals must be given again; spec and plan approvals stay. A branch that conflicts, or moved meanwhile, is named and left as it is. A change that is already deployed is left out: merge it, because a change deploys once. A change that edited `.github/workflows` or `.factory` itself is named: revert those edits on its branch and comment `/factory`. A pull request into another branch is left alone. It refuses while an update's own pull request is open. Both need the `workflow` permission (`gh auth refresh -s workflow`).

`CHANGELOG.md` lists what each version changed and what needs your attention.

### By hand

Without the package, update with a checkout of the factory, as below. The notes by date are for installs made before the releases.

**Updating across 2026-12-21 (the CI model is read when a run starts):** re-run the install once and commit all its files. After that, a changed Claude Code `model` needs no re-install.

**Updating across 2026-12-19 (AI reviewer on by default):** after updating, the AI reviewer is on for a Claude Code install unless `factory.yaml` sets `aiReview.enabled: false`. The re-install then renders it into the workflow. It adds agent runs (cost) per change, a `workflow_dispatch` trigger and the restart job. A config with Copilot as the CI agent or a local harness stays off.

Changes in flight when you update a Claude Code install whose `factory.yaml` has no `aiReview.enabled`:

- The commands fingerprint changes even though you did not edit `factory.yaml`. A run that still uses the old workflow with the new CLI stops at the commands check (it fails closed). A change stopped this way goes on after the re-install when its branch is updated or a person comments `/factory`, as the stop comment says. So before you update: let runs finish, approve or cancel waiting deploys, then re-install (as in the "one queue per change" note below).
- With the new workflow, a change that is verified but not yet deployed gets `ai-review` next. A high-tier review approval or a `factory:deploy-approved` label given before then counts only after the green AI review record, so people may need to approve again.
- To keep the reviewer off, set `aiReview.enabled: false` in `factory.yaml` before you re-install.

**Updating across 2026-12-19 (one queue per change):** before you merge the new workflow, let the factory runs that are going finish, and approve or cancel deploys that wait for an environment approval. A run of the old workflow and one of the new do not wait for each other.

Pull the factory repo, `npm run bundle`, and run `install --target <client-repo>` again. Unchanged files are reported as such, managed files are refreshed, and any managed file with local edits (differing from both the last install and the new version) is `skipped` with a warning. Use `--force` to overwrite those. Changes in behaviour to expect when updating an install made before sign-in options and deploy approval (re-install: the CLI and the workflow belong together). The required-reviewers check exists only in the new workflow: an old `factory.yml` with the new CLI still deploys in `environment` mode without it. So if the install reports `.github/workflows/factory.yml` as `skipped` (local edits) while it replaces the CLI, merge the new workflow by hand or re-run with `--force` before relying on the check.

- A config that lists the agent's secret (for example `ANTHROPIC_API_KEY`) in `deploy.secrets`, in the old `harness:` form too, now fails `validate-config`, which stops every run. Give the deploy command its own secret under another name.
- The workflow now refuses to start the agent when its secret is empty.
- A deploy in the default `environment` mode is now refused unless the environment is confirmed to have required reviewers. A repository whose plan refuses the reviewer rule must set `deploy.approval: label`.
- Renaming `deploy.environment` (even only its letter case) needs a re-install, or the deploy is refused.
- Changing `agents`, `harness` or `harnessVersion` needs a re-install, or the agent is not run. The one exception is a Claude Code `model`. A `claude-code` `version` is ignored by the install but is part of this check too. So is the Claude Code version the factory installs. Like the reviewers check, this one exists only in the new workflow.

- Changing `stack.testCommand`, `buildCommand` or `installCommand` needs a re-install, or nothing runs.
- Specs and pull-request descriptions now follow the documentation standard, and the install adds the ticket form. Changes started before the update keep the old format (no `docStandard` marker). A new change blocks at verify until `pr.md` is well-formed.
- A change that was open during an update still carries the old `.factory/` and workflow, which are protected files, so its next run stops. Merge the default branch into its branch first; it is then verified again.

A re-install needs no pins file (see "Action pins"). Re-review the 180-day registry rule.
