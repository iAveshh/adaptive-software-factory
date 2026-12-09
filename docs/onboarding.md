# Onboarding a client

Consultant-side procedure. `factory install` runs from the factory repo against a checkout of the client repo; the generated workflow never calls it.

## Prerequisites

1. **API key.** Create a dedicated, low-limit Anthropic key and store it as a repository secret named after the adapter's `ciSecretName` (`ANTHROPIC_API_KEY` for `claude-code`): `gh secret set ANTHROPIC_API_KEY --repo <owner>/<repo>`. For `copilot` see "Using Copilot" below.
2. **Branch protection on the default branch.** Require pull request reviews including code-owner review, require status checks, and block direct pushes (including for admins). This is mandatory: the agent allow list contains `git push origin HEAD`, and the workflow relies on branch protection for the default branch.
3. **Protected environment.** Create a GitHub environment named exactly as `deploy.environment` in `factory.yaml` (default `staging`) with required reviewers. Its approval is the deploy gate.
4. **Ephemeral runners only.** GitHub-hosted runners are fine. Self-hosted runners must be ephemeral or just-in-time; non-ephemeral self-hosted runners are NOT sufficient (see "Runner isolation" in `docs/workflow.md`).
5. **Labels.**
   ```
   gh label create factory --repo <owner>/<repo>
   gh label create factory:spec-approved --repo <owner>/<repo>
   gh label create factory:plan-approved --repo <owner>/<repo>
   ```
6. **Factory repo ready.** `npm ci && npm run bundle` (writes `dist/factory.mjs`), and `npm run check:third-party` passes. Registry entries older than 180 days fail the check and make `factory install` refuse: re-review the entries, then bump `reviewedAt` in `third-party.json` (see `docs/third-party.md`). Before onboarding a client, also close the open TODO in `docs/third-party.md`: review the Claude Code license and add its registry entry.

## Install

```
git -C <client-repo> status            # a clean checkout on a new branch, e.g. factory-onboarding
node dist/factory.mjs install --harness claude-code --target <client-repo> --client "<client name>" --owner @<org>/<team>
```

Flags: `--pins <file.json>` (action SHA pins, see below), `--default-branch main`, `--cli <path>` (default `dist/factory.mjs`), `--core <dir>`, `--registry <path>`, `--force`. Each path is printed as `written`, `unchanged` or `skipped`; warnings go to stderr. Exit 1 means refusal (stale registry, unimplemented harness such as `cursor`, missing bundle, invalid `.claude/settings.json`, symlinked path, ...) and nothing is written.

What it does:

- `factory.yaml` (scaffold, only if absent; never overwritten), `.github/workflows/factory.yml`, `.factory/factory.mjs` (0755), `.factory/MANIFEST.json` (factory version, hashes, shipped third-party entries).
- Harness files: `.claude/skills/*`, `.claude/agents/*` are factory-managed (hash-tracked). `.claude/settings.json` is merged and re-serialised with 2-space indentation (the client's scalar values win, arrays are unioned with the client's entries first, objects merge recursively; each of our hooks is added unless the exact event, matcher, command and `if` already exist, and a warning is printed if the client has our command under a different matcher). `CLAUDE.md` gets one `@AGENTS.md` line; `AGENTS.md` gets a block between `<!-- BEGIN adaptive-factory -->` and `<!-- END adaptive-factory -->`.
- With `--owner`, `.github/CODEOWNERS` gets a managed block (`# BEGIN/END adaptive-factory`; CODEOWNERS is last-match-wins, so every install moves the block to the end of the file and warns if client entries followed it) assigning the owner to `/.factory/`, `/.claude/`, `/.github/workflows/`, `/.github/actions/`, `/.github/CODEOWNERS`, `/factory.yaml`, `/CODEOWNERS`, `/docs/CODEOWNERS`, and the harness customisation paths `/.github/skills/`, `/.github/agents/`, `/.github/hooks/`, `/.github/copilot/`, `/.github/copilot-instructions.md`, `/.github/instructions/`, `/.github/mcp.json`, `/.mcp.json`, `/.agents/`, `/AGENTS.md`, `/CLAUDE.md`. Instruction files are policy: a PR that edits them stops the factory until a human merges it; the installer rewrites only the managed block between the BEGIN/END markers, which is a consultant action outside the workflow. Without it you get a warning: protected paths then rely on the workflow guard alone. Do not skip this for a real client.

## Using Copilot

`--harness copilot` installs the GitHub Copilot CLI adapter (research and open items: `docs/harness-research/copilot.md`; every open assumption listed there is a step-0 row in `acceptance/phase1b.md`, to be run before a real client).

1. **Token.** The client's own Copilot licence is used. Create a fine-grained personal access token with the **Copilot Requests** permission and store it as the repository secret `COPILOT_GITHUB_TOKEN`: `gh secret set COPILOT_GITHUB_TOKEN --repo <owner>/<repo>`. Classic `ghp_` tokens are NOT supported by the Copilot CLI. The workflow exposes the secret only in the `harness` steps; `COPILOT_GITHUB_TOKEN` takes precedence over `GH_TOKEN`. Use a dedicated token and rotate it.
2. **Pin the CLI version.** The installer writes `harnessVersion: "TODO-pin-the-version"` into `factory.yaml` and prints a warning. Until you replace it with the exact version you tested (e.g. `1.2.3`, no ranges, no `v`), `validate-config` fails and the generated workflow installs a nonexistent version on purpose. Then re-run the same `install` command so the workflow is re-rendered with the pin (`harnessVersion` is rendered into the workflow; `factory.yaml` is read from the default branch). For `claude-code` the field is optional and ignored.
3. **Files.** Skills go to `.github/skills/<name>/SKILL.md` (same bytes as the Claude install), agents to `.github/agents/<name>.agent.md`, `AGENTS.md` gets the managed block, `.github/copilot-instructions.md` gets one line pointing at it. No hooks file and no `.github/copilot/settings.json` are written.
4. **Limits to accept.**
   - No cost reporting: the Copilot CLI reports no USD cost, so `cost.json` is `{"costUsd":0,"reported":false}` and the acceptance check passes that item with "cost not reported by copilot; record usage from the provider billing UI". Watch usage in GitHub's billing page; there is no per-run budget flag either (the workflow's job and harness timeouts bound a run).
   - No hooks: the hook payload shape is unverified, so the Stop and pre-deploy hooks the Claude install has are absent. Checkpoints are enforced by the skills' `checkpoint check` calls, by `factory deploy` itself and by the workflow guard.
   - Weaker posture than Claude Code: Copilot has NO path-scoped write deny and `write` is unscoped, so the Copilot adapter has a weaker same-UID posture. Use it only on EPHEMERAL runners with a dedicated low-privilege token. Its `git show/diff/log --output=` deny is narrower than Claude's and irrelevant next to the unscoped `write` tool; the workflow guard (identity vs BASE_SHA, chmod lock, rewind) is the enforcement.
   - No path-scoped write deny: the `write` permission cannot be limited to paths, so the agent can attempt to write `.git`, workflows or CODEOWNERS. The workflow guard (protected-path check before and after, chmod lock, rewind) is the only enforcement; keep CODEOWNERS and branch protection on. The Copilot customisation paths (`.github/skills`, `.github/agents`, `.github/hooks`, `.github/copilot`, `.github/instructions`, `.github/mcp.json`, `.mcp.json`, `.agents`) are protected for every harness for the same reason.
   - No native advisor: checkpoints go straight to the `reviewer` subagent (`--source reviewer-subagent`).

## Fill in factory.yaml

Resolve every `# TODO` in `<client-repo>/factory.yaml`:

- `stack.testCommand` (and optionally `buildCommand`): the client's real commands.
- `deploy.command`: the scaffold's `echo "TODO..." && exit 1` fails loudly on purpose. Replace it with the real deploy command; set `deploy.environment` to the environment from the prerequisites.
- `tiers.rules`: paths and labels that raise the risk tier (`low`, `medium`, `high`; default `medium`).
- For `copilot`: `harnessVersion` (see "Using Copilot").
- Leave `thirdParty` as installed; it records the bill of materials shipped.

Then validate: `node .factory/factory.mjs validate-config` (run in the client repo; prints `ok`).

## Pin the actions to commit SHAs

The generated workflow references two actions by tag, which can move. Pin them with commit SHAs by giving the installer a pins file. Look the SHAs up yourself (the installer cannot fabricate them) and create `actions.pins.json` in the factory repo (or anywhere outside the client repo):

```
gh api repos/actions/checkout/commits/v4 --jq .sha
gh api repos/actions/setup-node/commits/v4 --jq .sha
```
```json
{
  "actions/checkout@v4": "<40-hex sha from the first command>",
  "actions/setup-node@v4": "<40-hex sha from the second command>"
}
```

Re-run the install with `--pins actions.pins.json`. The workflow is then rendered with `uses: actions/checkout@<sha>`; keys must be exactly the tag refs above, values 40-character lowercase hex. The installer warns for every action still pinned by tag. Because the pins file is passed on each run, later re-installs stay idempotent and the workflow is never treated as locally edited. Do not edit the generated workflow by hand.

Commit everything on a branch and open a PR that the code owner reviews; merge it into the default branch (the workflow reads `factory.yaml` and `.factory/factory.mjs` from the default branch).

## First run

1. Create an issue and label it `factory`. The workflow opens a branch `factory/issue-<n>` and a PR with `factory-evidence/issue-<n>/spec.md`.
2. Review the spec; apply the label `factory:spec-approved` (a human, not the agent).
3. The agent drafts `plan.md`; review it and apply `factory:plan-approved`.
4. The agent builds and verifies (tests, review, security notes; cost is recorded). Evidence lands in `factory-evidence/issue-<n>/`.
5. For tiers that include the deploy gate, the `deploy` job waits for approval on the protected environment; a required reviewer approves it in the Actions run.
6. Merge the PR through normal branch protection.

Comment `/factory` on a PR to re-run the current stage. Pushing to `spec.md` or `plan.md` removes the matching approval label; re-approve after reviewing the change.

## Proving the install

What is built, what is tested offline, what is still unverified and what the owner must do: `docs/status.md`.

Before onboarding a real client on Copilot, run `acceptance/phase1b.md` and record it in `acceptance/phase1b-results.md`. Before onboarding a real client, run the owner acceptance runbook in `acceptance/phase1.md` (verifies the assumptions flagged as unverified, then drives the sample app through the full flow) and record the outcome in `acceptance/phase1-results.md`. `scripts/acceptance-check.ts` checks a finished change's evidence folder: `node --import tsx scripts/acceptance-check.ts --change issue-<n> [--evidence-dir factory-evidence] [--config factory.yaml]` (exit 0 and `ACCEPTANCE: PASS` only if all evidence, checkpoints, a successful deploy and a cost above zero (or, for a harness without cost reporting, `reported:false`) are present).

## When the guard fails

If a run changes a protected path (`.factory`, `.claude`, workflows, `factory.yaml`, CODEOWNERS, ...) the workflow resets the checkout, rewinds the remote `factory/<id>` branch (deleting it if it did not exist before), comments on the PR and fails. Recover: read the PR comment and the run log, decide whether the change was legitimate. If it was, a human makes it on the default branch through a reviewed PR, then re-trigger (`/factory` comment or relabel). If not, fix the ticket or skill that led the agent there, delete any stray branch and re-trigger. Refs outside `factory/<id>` are report-only and never touched by the workflow.

## Phase 1 scope

The deploy job deploys the PR branch to the environment named in `deploy.environment` (staging or sandbox semantics). A post-merge production deployment flow is out of scope for Phase 1; do not point `deploy.environment` at production.

## Updating

Pull the factory repo, `npm run bundle`, and re-run the same `install` command against the client repo. Unchanged files are reported as such, managed files are refreshed, and any managed file with local edits (differing from both the last install and the new version) is `skipped` with a warning. Use `--force` to overwrite those. After a re-install that rewrites the workflow, pass the same `--pins` file again, and re-review the 180-day registry rule.
