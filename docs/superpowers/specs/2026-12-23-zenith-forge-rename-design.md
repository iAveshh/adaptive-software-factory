# Design: the name zenith-forge and its own repository

Written 2026-12-23 against `main` at 9cb54ed. **Waits for the owner's answers (section 9) and approval. Nothing is renamed or created before that.**
Plan: `docs/superpowers/plans/2026-12-23-zenith-forge-rename.md`.

## 1. What the owner asked, and what is decided

- 2026-12-22: once the other work is closed, a new factory repository, the factory called **zenith-forge**, and every bot and tag renamed to match.
- 2026-12-22: the factory, its repository and its package are `zenith-forge`; **every part** is `zforge`.
- 2026-12-23: plan it now. Nothing is renamed until the owner approves this design.

**Done means:** a person who installs, runs or reads the current factory meets no old name; one whole ticket has run under the new name on real GitHub with the licence, one with the API key, and one from Jira; the history still says what was run under the old name.

**Not part of it:** new behaviour, the full rewrite of the docs (it comes after, master plan "Reminder"), real cloud accounts, and support for the old names.

## 2. What is there today

Read again from the code, because the list in the master plan was made at 3311cc8 and 79 files under `src`, `core`, `scripts` and `.github` changed since. The master plan's table still holds. These are new or were missing:

| What | Today | New |
|---|---|---|
| Built programs (the status app is not in the package) | `dist/factory.mjs`, `factory-member.mjs`, `factory-assistant.mjs`, `factory-status.mjs` | `dist/zforge*.mjs` |
| The assistant's tool server | `factory`, so tools are `mcp__factory__*` | `zforge`, `mcp__zforge__*` |
| Branches of the member commands | `factory-setup/install`, `factory-update/<version>`, `factory-settings/*` | `zforge-setup/`, `zforge-update/`, `zforge-settings/` |
| Release address and signer | `src/member/check.ts`, `src/member/release.ts`, `src/member/setup/context.ts` (docs links), `release.yml` | the new repository, `zenith-forge-<version>.tgz` |
| Two published releases | 1.3.0 and 1.4.0, immutable, signed for the present repository | stay as they are, under the old name |
| Users on the runner | `factory-agent`, `factory-code` | `zforge-agent`, `zforge-code` |
| Test variables for local services | `FACTORY_<RESOURCE>_<OUTPUT>` (`FACTORY_DB_URL`) | `ZFORGE_<RESOURCE>_<OUTPUT>` |
| Evidence records | the key `factory` in the AI reviewer's records, `factoryVersion` in the manifest and in `meta.json` | `zforge`, `zforgeVersion` |

Size: about 3,800 places in the code (`src`, `core`, `scripts`, `.github`, `sample-app`), about 1,700 in the living docs and 10,000 in the tests.

**Tried on a throwaway copy (2026-12-23, deleted, never pushed).** A plain replace over 376 files: the types were clean and the package built. The main test suite mostly passed (section 8). So the work is mostly mechanical; the care goes into section 4.

## 3. Naming rules

One rule for each kind of place, so a script can do it and a test can hold it:

1. `iAveshh/adaptive-software-factory` and the package name become `iAveshh/zenith-forge` and `zenith-forge`. So does the release file: `zenith-forge-<version>.tgz`.
2. The marked blocks `adaptive-factory` become `zforge`.
3. Everything else follows the letter case: `factory` to `zforge`, `Factory` to `Zforge`, `FACTORY` to `ZFORGE`. That includes names inside the code (`FactoryConfig` to `ZforgeConfig`): with no exception, the test in rule 6 stays one line.
4. In sentences, "the factory" becomes "zforge" without "the", and "a factory pull request" becomes "a zforge pull request". The name **zenith-forge** stands in the README's title, the package description and the first line of each living doc.
5. The committing bot is `zforge-bot` with the address `zforge-bot@zforge.invalid`. Today's address ends in `users.noreply.github.com`, which GitHub ties to the login in front of it, so a stranger with that login would be shown as the author. `.invalid` can belong to nobody. The workflow recognises its own commits by this name and address, so all places read one constant.
6. A test fails when the old name comes back outside the history.

**History keeps the old name:** `docs/superpowers/`, `docs/decisions.md`, `docs/harness-research/`, `acceptance/`, and the released sections of `CHANGELOG.md`. They say what was run then. `test/bench/review/set/` also stays untouched: a changed file changes the set's hash, and old and new results could no longer be compared.

**"Tag"** is read as labels, comment markers, commit trailers and release files. Version tags stay `v<number>`.

## 4. What needs care

| Risk | What we do |
|---|---|
| The workflow finds approvals and verified code by labels, branches, trailers and bot address. A half-renamed name fails silently as "not approved" or "not verified" | One pull request renames all; the full pipeline tests run on it (`full-tests` label); then real tickets |
| Files that carry a hash of themselves or of others (render hashes in `test/workflow.test.ts`, snapshots, the prelude's sha256) | Recomputed from the renamed code, and the reviewer checks that the difference between old and new render is the name only |
| The reserved names of local services (`src/env/names.ts`) are checked against every `FACTORY_*` variable | The same test runs against `ZFORGE_*` |
| Two factories at once in an installed project: both workflows run, and old hooks call a missing file | Section 6: old out and new in, in one pull request |
| Other work in progress | No other factory pull request is open or started from the freeze (Task 1) until the rename is merged. It touches almost every file |
| The release step renames the packed file; under the new names both are the same, and the step fails | The step goes, and packing is tried before the tag (plan, Task 3). A failed tag costs a version number |
| The workflow's size limit | `zforge` is one letter shorter. The existing size tests stay as they are |

## 5. The repository: three ways

| | A. Rename the present one | B. New one, with all commits | C. New one, one first commit |
|---|---|---|---|
| Name | `iAveshh/zenith-forge` | the same | the same |
| Issues, pull requests, releases | stay | stay behind in the old one | stay behind |
| Old links | GitHub redirects them, as long as nobody makes a new repository with the old name | work while the old one exists | work while the old one exists and is public |
| Settings (tag rule, immutable releases, Actions switches, secrets, Claude app) | stay; checked afterwards | set again by the owner | set again by the owner |
| "factory PR 37" and "(#37)" in docs and commits | still right | GitHub links "#37" in old commits to the new repository's number 37 | the docs name commits and pull requests that only the old one has |
| Work for the owner | one rename | create, make public, settings, secrets | the same |

**Recommended: A.** It gives the name that was asked for and loses nothing. The owner's words were "a new repository", so it is a question (section 9), not our decision.

What we know about A: GitHub redirects issues, stars, clones, fetches and pushes after a rename, not Pages sites or calls to an action hosted in the repository; we have neither. `gh attestation verify --repo` compares with the repository name written in the signature, so 1.3.0 and 1.4.0 were signed under the old name and may no longer verify. Nobody needs that: every project moves to 2.0.0. **Not tested:** whether the tag rule, immutable releases and the Claude app's access survive; Task 5 checks each.

**With B or C** these change:

- A cloud session can create the repository only as private. The owner makes it public (passkey).
- Push `main` only. Never push the old `v*` tags: each one starts the release workflow there.
- The owner sets: the `v*` tag rule, immutable releases, Actions approval for outside contributors, the bench's secrets `ANTHROPIC_API_KEY` and `CLAUDE_CODE_OAUTH_TOKEN`, access for the Claude app. The label `full-tests` is made again.
- With C, a secret scan of the one commit is enough. With B, the scan of 2026-12-21 is repeated for the commits since.
- The old repository gets a README that names the new one, and is archived.

## 6. Installed projects

`factory update` cannot cross over: it asks the old address, wants a file with the old name, and accepts only that repository's signature. The two ways:

1. **A bridge release** in the old repository that moves a project over with one pull request. It needs a release of its own, a hand-over between two signers, and tests; it is thrown away afterwards.
2. **A one-time script for our own projects**, never shipped.

**Chosen: 2.** Only our own repositories have the factory: `factory-trial-pastebin`, `factory-trial-python`, and `factory-bench`, which uses its CLI and names. The two releases have a handful of downloads, no forks and no client. If a client installs before the rename is done, this choice is wrong and the bridge comes back.

What the script does in a clone, for one pull request: takes out the files the manifest lists, `.factory/`, the marked blocks, our hooks and the old workflow; renames `factory.yaml`, `factory-packs/` and `factory-evidence/` with `git mv`; changes `FACTORY_*` and our paths in the project's own files (tests, workflows, ignore lists, `dependabot.yml`; the plan has the list); then runs `zforge install` with the remembered owner. The project's own words, such as its script `test:factory`, stay. It stops before changing anything when a listed file was edited by hand, and prints the marked blocks it takes out.

After the merge: rename the labels in place on GitHub, so closed issues keep them, and the branch rule that `factory setup` names `factory: protect <branch>`.

**Open changes are closed first.** On the trial repository that is two pull requests (87 and 99) and eleven open issues with the label `factory` (checked 2026-12-23).

**What an old `factory` command says afterwards:** with A, `factory update` finds release 2.0.0 and no file with the old name, and stops without running anything; its message blames the network ("could not download release v2.0.0 ...: check your network and run this again"). Read from the code, not tried. The README says to remove the old package.

**On a member's computer:** `npm uninstall -g adaptive-software-factory`, install zenith-forge, and register the status app again as `zforge-status`. Old run records under `~/.local/state/factory` can be deleted.

## 7. Version

The first release under the new name is **2.0.0**: every installed name changes, which is what a new first number says, and it can never be mistaken for a 1.x file. The code for projects on 1.1.0 (`FIRST_WITH_COMMANDS` and the 1.1.0 path in `check.ts`, `set.ts`, `update.ts`) goes: no project with the new name is older than 2.0.0.

## 8. Tests

**Before the rename: none of the open real-GitHub rows needs to run.** The rename changes names, not behaviour, and most open rows (`setup` on a new project, `update` from a published release, the assistant with an API key) would have to run again under the new name. If a row fails afterwards, the published 1.4.0 is there to see whether the fault is older. Needed before it: `ci` with all pipeline tests green on the last commit with the old name.

**After the rename, once, for both purposes:**

| Row | What | Closes |
|---|---|---|
| Z1 | A project's move: the pull request of section 6 on the trial repository; exactly one workflow runs after the merge | new |
| Z2 | One ticket to merge with the licence, in CI | FD4 in part |
| Z3 | One ticket to merge with the API key | FD3 |
| Z4 | One Jira ticket to merge | new names in Jira notices |
| Z5 | `zforge setup` on a new private repository, and its first ticket | FS1 to FS3 in part |
| Z6 | `zforge update` from 2.0.0 to 2.0.1, after download and signature check | FU3 |
| Z7 | The assistant with the API key | FA1 |
| Z8 | Install, `check` and signature check on Windows | FC4 and FU6 under the new name |

Z3 and Z7 need credit on the API account. Without it they stay open and are named as open; the release does not wait for them.

**The throwaway try:** a plain replace of the name in code and tests (376 files; not in the docs, and with the bench's frozen set left alone). Types clean, package built. Main suite as a non-root user, without the pipeline tests: 5,074 passed, 71 failed, 30 skipped. 27 of the 71 fail in this container without the rename too (no `getfacl` or network limit here). The other 44 come from the rename, and the causes we looked at are expected texts, not broken behaviour:

- **the order of names:** `factory` sorts before `files` and `main`, `zforge` after them, so lists come out in another order;
- hashes of rendered workflows;
- tests that compare the code with the docs, which the try did not rename;
- the bench's frozen set, whose `factory.yaml` keeps its name;
- branch patterns in tests, such as `f*/**`, that match the old name by its first letter.
- empty `core/skills/factory-*` folders that the try left behind, which the tests then listed.

We did not trace each of the 44, and the pipeline tests were not run on the copy. The plan does both.

## 9. Questions for the owner

1. Rename the present repository, a new one with all commits, or a new one with a fresh start? **Recommended: rename.** This also answers visibility: it stays public, because the release download needs that.
2. Rename the trial and bench repositories too? **Recommended:** the three in use (`zforge-trial-pastebin`, `zforge-trial-python`, `zforge-bench`), last; leave the three old acceptance ones.
3. Which version number? **Recommended: 2.0.0.**
4. Support the old names for a while? **Recommended: no.**

## 10. Our own calls, open to correction

The bot's address (section 3, rule 5); names inside the code renamed too; "zforge" in sentences; history files untouched; no bridge release; no test rows before the rename; the living docs get the new names now and their rewrite later.
