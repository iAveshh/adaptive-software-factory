# zenith-forge Rename Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The factory, its repository and its package are called zenith-forge, every part is called zforge, and one ticket of each kind has run under the new name on real GitHub.

**Architecture:** One script renames the code in one pull request, held by a test that finds the old name. Then the repository gets its name, release 2.0.0 comes from there, and a one-time script moves our own installed projects.

**Tech Stack:** TypeScript (Node 22), vitest, esbuild, GitHub Actions, `gh`.

**Spec:** `docs/superpowers/specs/2026-12-23-zenith-forge-rename-design.md`

The owner's four answers are in the design, section 9. The owner approved the start on 2026-12-23; the merge of the rename needs its own yes.

## Global Constraints

- Sonnet 5.6 builds; a different agent on Opus 5.6 reviews each task. No Fable.
- Names: `zenith-forge` for factory, repository, package and release file; `zforge` / `Zforge` / `ZFORGE` for every part. Never plain `forge`.
- Untouched: `docs/superpowers/`, `docs/decisions.md`, `docs/harness-research/`, `acceptance/`, released sections of `CHANGELOG.md`, `test/bench/review/set/`.
- No behaviour changes. A test's expected text changes in its name only.
- The secrets `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `JIRA_API_TOKEN` and `JIRA_EMAIL` keep their names.
- The owner merges, renames the repository and pushes the tag. Every merge into `main` needs the owner's plain yes.
- Run the suites as a non-root user; as root some permission tests fail.

## Review Focus

1. A name built from parts (`'fact' + ...`, a regex such as `[Ff]actory`, an escaped `\.factory`) that the script or the test misses: the old name must not appear in a rendered install (Task 3 looks at the output, not the source).
2. A commit by the old bot address on a branch made before the rename: not recognised, so open changes are closed first (Tasks 1 and 6).
3. A factory file that was edited by hand: the move stops and names it. A line somebody added inside a marked block: the move prints every block it takes out, for a person to read (Task 4).
4. A project's own words with "factory" in them (a class `WidgetFactory`, a folder `factories/`): the move leaves them alone (Task 4).
5. An old label, `/factory` comment or branch after the move: nothing runs (Task 6, row Z1).

## Tasks

### Task 1: Freeze and starting point

**Files:** none in this repository.

- [x] No factory pull request is open and no other thread works on the factory. Ask the coordinator.
- [x] Start `ci` by hand on `main`; expected: green with all pipeline shards. Write its run id into the pull request of Task 3.
- [x] Trial repository: list the open pull requests from `factory/*` and the open issues with the label `factory` (2026-12-23: pull requests 87 and 99, eleven issues). Show the owner the list; close them after their yes.
- [x] `factory-trial-python` and `factory-bench`: list every line with the old name (`git grep -inE factory`) and every open change. Put the lists into the task notes: Task 6 works from them.

### Task 2: Take out what only old versions need

**Files:** modify `src/member/check.ts`, `src/member/set.ts`, `src/member/update.ts`; tests `test/member-check.test.ts`, `test/member-set.test.ts`, `test/member-update.test.ts`.

**Produces:** `doer(...)` returns `'own' | { release: string }`; `FIRST_WITH_COMMANDS` is gone; the oldest version `update --version` takes is `2.0.0`, as `const OLDEST = '2.0.0'` in `src/member/check.ts`.

- [x] Failing test in `member-update.test.ts`: `update --version 1.4.0` stops before any download with `there is no zforge 1.4.0: the oldest you can update to is 2.0.0` (Task 3 has not run yet: write `factory` for `zforge` here).
- [x] Delete the code for 1.1.0: `V1_1_0`, `doer` and the uses of both in `set.ts`, and the last line of `settable` in `check.ts`, and only the test cases about 1.1.0's missing commands. The scenes in `member-update.test.ts` that use 1.1.0 as "an older project" stay, with another number where `OLDEST` needs it.
- [x] Set 2.0.0 in `package.json`, `package-lock.json` and `src/version.ts`.
- [x] Run the three test files and `npm run typecheck`: pass. Commit.

### Task 3: Rename the code, the tests and the living docs

**Files:** create `scripts/rename-to-zforge.mjs` (deleted again in this task) and `test/old-name.test.ts`; rename every tracked file with `factory` in its path outside the untouched list; modify all others in scope.

**Produces:** `src/version.ts` exports `ZFORGE_VERSION`; `src/bot.ts` exports `BOT_NAME = 'zforge-bot'` and `BOT_EMAIL = 'zforge-bot@zforge.invalid'`, used by `src/ci/script.ts` and `src/cli/update.ts`.

- [x] Write `test/old-name.test.ts`. It lists `git ls-files`, leaves out the untouched paths and itself, and has the tests `no path holds the old name` and `no text holds the old name`, both `/factory|factories/i`. Exceptions are exact strings in one list, each with its reason:
  - the frozen set's `app/factory.yaml`, read in `test/bench/review/run-case.ts`;
  - paths of history files that living docs and `test/final-fixes.test.ts` name;
  - the names of our other repositories (`factory-trial-pastebin`, `factory-trial-python`, `factory-bench`, `factory-acceptance*`), until Task 6;
  - in `CHANGELOG.md` (checked down to `## 1.4.0`) and the README: the sentences that tell people how to leave the old package;
  - `test/fixtures/status-app/`: recordings of GitHub's answers, see below;
  - `scripts/move-project.mjs`, its test and its fixture, until Task 6.
- [x] Add a third test there, `an install holds the old name nowhere`: install for `claude-code` and for `copilot` with `aiReview`, `ci`, `jira` and `environments` on, into a temporary folder. No path and no text matches, except in `.zforge/zforge.mjs`: that bundle holds zod's own `factory` variables, so there the test looks for `FACTORY_`, `Factory-`, `factory:`, `factory/`, `factory-`, `factory.yaml`, `.factory` and `/factory`, outside the parts esbuild marks as `node_modules/`.
- [x] Run it. Expected: all three fail.
- [x] Write the script with these replacements in this order: `iAveshh/adaptive-software-factory` to `iAveshh/zenith-forge`; `adaptive-software-factory` to `zenith-forge`; `adaptive-factory` to `zforge`; every release file, `factory-<anything>.tgz` on one line, also with a version, `$VERSION`, `${TAG#v}`, `${NEWER_RE}` or an escaped dot, to `zenith-forge-<the same>.tgz`; `the factory` and `The factory` to `zforge`; then `FACTORY`, `Factory`, `factory`. It skips the exceptions above. Paths with `git mv`, then remove the empty folders it leaves. Run it over code, tests, `README.md` and the living docs (`onboarding`, `cli`, `settings`, `workflow`, `status-app`, `third-party`, `status`, `handoff`, `architecture.html`). Afterwards `git grep -nE 'zforge-[^ ]*tgz'` finds nothing.
- [x] Status app recordings: their file names are encoded addresses and some texts are base64, so the script cannot do them. Decode, replace, encode again and rename the files together with the lookups in the tests.
- [x] Commit the script's result alone, with the script's text in the commit message, so the reviewer can run it again and compare.
- [x] By hand, in a second commit:
  - `release.yml`, step `pack`: `npm pack` now writes `zenith-forge-<version>.tgz` itself, so the `mv` goes (onto the same name it fails). `test/release.test.ts`: the stand-in `npm` writes that name, and the assertion that the packed name is gone goes too.
  - the bot constants. `script.ts` also matches the address as a pattern (`fgit log --committer=`): take the escaped form from `BOT_EMAIL`. Test: a commit made with the constants is found by that pattern.
  - the ruleset that `setup` makes and finds by name, `factory: protect <branch>`: `ruleName` in `src/member/github-setup.ts` and the same text in `src/member/setup/apply.ts` both changed.
  - the product name in the README's title, the `description` in `package.json` and the first line of each living doc; sentences the script broke; the README's note on leaving the old package, with the message an old `factory update` gives (`could not download release ...: check your network and run this again`).
- [x] Tests that fail for the name alone, seen in the try of 2026-12-23 (44 in the main suite): lists in another order, because `zforge` sorts after `files` and `main` and `factory` before them; branch patterns such as `f*/**` in `test/ci-config.test.ts`; the frozen set. Correct the expected text, never the code, unless the order reaches a user or a hash; then say so in the pull request.
- [x] Recompute the render hashes and snapshots. Proof that only the name changed: render each hashed configuration from the commit before and after with the prelude's hash masked, as `test/workflow.test.ts` does, apply the script's replacements and the bot's address to the old one, and compare; compare the prelude's text the same way. Expected: no difference except `ZFORGE_SIGN_IN` and `ZFORGE_COMMANDS`, if those hashes move, and the sentences corrected by hand; list and explain each. Put the command and its output into the pull request.
- [x] `CHANGELOG.md`: `## 2.0.0 (<date>)` with the Unreleased lines and "Needs your attention": the new names, that `factory update` does not lead here, remove the old package.
- [x] README install line and `PUBLISHED` in `test/doc-setup.test.ts`: 2.0.0 at the new address. The line gives 404 until Task 5 is done; no other release happens in between.
- [x] Delete the rename script. Run `npm run typecheck`, `npm run bundle`, the main suite and all `workflow-exec-pipeline-*` tests: pass. The frozen set is untouched: `npx tsx test/bench/review/set-hash.ts` (without `--write`) says `matches set/SET_SHA256`.
- [x] Release try without a tag: `npm pack`, the `pack` step's commands and `sha256sum --check --strict` in a temporary folder. Expected: `zenith-forge-2.0.0.tgz: OK`.
- [x] Commit. The pull request opens after Task 4.

### Task 4: The one-time move of our projects

**Files:** create `scripts/move-project.mjs`, `test/move-project.test.ts`; and `test/fixtures/move-project/`; all are deleted after Task 6. They are on the same branch as Tasks 2 and 3.

**Produces:** `node scripts/move-project.mjs <clone> --zforge <program>`: changes the work tree, commits and pushes nothing. It prints each marked block it takes out, and ends with a list of every line that still says `factory`, for a person to read. `<program>` is the `zforge` that installs: a local build in the tests, the published 2.0.0 in Task 6, because `check` compares the installed program with the published one.

**What it changes in the project's own files, and nothing else:** `\bFACTORY_[A-Z0-9_]+` in tracked files (tests, the project's own workflows), so `WIDGET_FACTORY_URL` stays, and not in the evidence folder; the paths `.factory/`, `factory.yaml`, `factory-evidence/`, `factory-packs/`, `factory-work/` and `.github/workflows/factory.yml` in ignore lists and configuration (`.prettierignore` outside our block, `.gitignore`, `eslint.config.*`, `dependabot.yml`). Not changed: the project's script names (`test:factory`), and the text of files in `factory-packs/`, because `factory.yaml` pins a profile by its hash.

- [x] Fixture, committed because CI's checkout has no tags: a small project as the published 1.4.0 installs it (its bundle replaced by a short file, with that file's hash in the manifest), with a CODEOWNERS block, prettier block, a hook of the project's own, an `eslint.config.js` that ignores `.factory/**`, `factory-packs/profiles/x.yaml`, one evidence folder, a test that reads `FACTORY_DB_URL` a class `WidgetFactory`, a variable `WIDGET_FACTORY_URL`, and an evidence file that names `FACTORY_DB_URL`.
- [x] Failing tests:
  - `moves everything`: afterwards no file that the old manifest lists is there; `zforge.yaml` holds the old settings; the project's own hook is there and ours calls `.zforge/zforge.mjs`; `zforge-packs/` and `zforge-evidence/` hold the old content; the test reads `ZFORGE_DB_URL`; `eslint.config.js` ignores `.zforge/**`; CODEOWNERS has one block with the same owner; `zforge validate-config` ends with 0.
  - `leaves the project's own words`: `WidgetFactory`, `WIDGET_FACTORY_URL`, the script `test:factory` and the text of the evidence file are unchanged.
  - `stops on an edited file`: a changed `.factory/prelude.sh` gives exit 1, names the file, and `git status --porcelain` is empty. A workflow whose action pins alone differ is not an edit, as in `onlyRefsDiffer`.
  - `stops on a dirty work tree`.
  - `a second run changes nothing`, after the first run's result was committed.
- [x] Implement in the order of the design, section 6.
- [x] Run the tests: pass. Try it on a fresh clone of each project without pushing; read the whole difference, and run the project's own build and tests. Commit.
- [x] One pull request for Tasks 2 to 4, with the label `full-tests`; `ci` green, Windows job included. Opus review of the whole. The owner merges when they have time for Task 5 the same day.

### Task 5: The repository and release 2.0.0

- [x] Owner: rename `adaptive-software-factory` to `zenith-forge` in the repository's settings. Nobody makes a new repository with the old name afterwards, because that ends the redirects.
- [x] Owner: the project's repository list names the new address. Then check from a session: clone, push to a `claude/*` branch, read a pull request.
- [ ] Check in the settings, and write down each: visibility public; tag rule `v*`; immutable releases; approval for outside contributors; both bench secrets; the Claude app. Set again what did not survive, before the tag.
  Seen 2026-12-23: public; tag rule active; immutable releases on; the Claude app works. Not readable from a session: the approval for outside contributors and the names of the secrets. The repository kept its id.
- [x] Start `ci` by hand on `main`: green.
- [x] Owner types: `Push tag v2.0.0 at <commit> to iAveshh/zenith-forge`. The tag goes from the owner's PC, because cloud sessions are refused.
- [x] Release run green. On Linux and on Windows: the checksum, `gh attestation verify zenith-forge-2.0.0.tgz --repo iAveshh/zenith-forge --signer-workflow iAveshh/zenith-forge/.github/workflows/release.yml --source-ref refs/tags/v2.0.0`, install, `zforge --version` prints 2.0.0.

### Task 6: Move the projects and run the rows

**Files:** create `acceptance/zenith-forge.md` with rows Z1 to Z8 of the design.

- [x] `factory-trial-pastebin`: run the move with the published 2.0.0, one pull request; the owner merges. Rename the six labels in place (`gh api -X PATCH repos/<repo>/labels/<old> -f new_name=<new>`). Rename the ruleset `factory: protect <branch>` if there is one, and look for old names in the other branch rules and required checks. `zforge check` then names nothing that the move left.
- [ ] Row Z1: after the merge, an issue with the label `zforge` starts one run; a `/factory` comment and a `factory/x` branch start none.
  Open: a `factory/x` branch was not tried; the workflow has no push trigger.
- [x] The same for `factory-trial-python`; `factory-bench` by its list from Task 1.
- [x] Owner, for row Z5: create a new private repository, give the Claude app access, set its secret.
- [x] For row Z6: release 2.0.1 with whatever the first rows repaired, by "Make a release" in `docs/onboarding.md`. Its pull request needs the owner's yes, and the owner types the tag line for `v2.0.1`.
- [x] Rows Z2 to Z8. Say the cost before Z3 and Z7. Each row gets its run or pull request number, or "not run" and why.
- [ ] Owner's PC: remove the old package and install the new one. The status app is not in the package: build it from a checkout (`npm ci && npm run bundle`, `docs/status-app.md`) and register it as `zforge-status`. Jira: the display name of the shared account, if one is set, becomes `zforge-bot`.
- [ ] Owner, last: rename the three repositories in use to `zforge-trial-pastebin`, `zforge-trial-python` and `zforge-bench`, then the project's repository list and the names in the living docs.
  Open: the repositories are renamed and the living docs name them; the project's repository list was not checked.
- [ ] Closing pull request, with Task 7: delete `scripts/move-project.mjs`, its test and its fixture; take their exceptions out of `test/old-name.test.ts`, and those for the three renamed repositories. The owner merges.
  Open: the change is made; the owner has not merged it yet.

### Task 7: Close

- [x] Master plan: this section done; the docs reminder may start when its other conditions hold. Handoff and status: new names, new address, what is still open.
- [x] `docs/decisions.md`: the four answers with their dates.

## Order and undo

Tasks 2, 3 and 4 are one pull request, so the way for our projects is ready and reviewed before `main` is renamed. Until the tag, all of it can be undone: revert that one merge, rename the repository back. After the tag, 2.0.0 stays published; a project goes back by reverting its one pull request and renaming its labels and its ruleset back.
