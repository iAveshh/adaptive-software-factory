# Front Door Batch 3 (`factory update` and `factory settings set`) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A member changes any setting, or moves a project to a newer factory version, with one command that opens a pull request, and never needs to know about a re-install.

**Architecture:** Both commands work the same way: a clean temporary clone of the default branch, an edit there (a line of `factory.yaml`, or a render of the installer), a check of the result, one branch, one pull request with the member's own login. When another factory version is needed, the member's program downloads that release, verifies it and starts it; each version renders only its own files.

**Tech Stack:** TypeScript (Node 22), `yaml`, `git`, `gh`, vitest.

**Spec:** `docs/superpowers/specs/2026-12-21-front-door-design.md`, sections 3 ("settings", "update"), 4.2 and 4.3.

## Global Constraints

- Builders use Sonnet 5.6, each task is reviewed by a different agent on Opus 5.6. No Fable.
- Nothing in the member's checkout changes: not a file, not a ref, not the index.
- The commands never merge, approve, label or change a GitHub setting. They push only branches named `factory-settings/...` or `factory-update/...`, never with force.
- Everything is checked before anything is pushed. A refused step leaves nothing on GitHub.
- No downloaded code runs before its `sha256` and its GitHub attestation were checked. A check that cannot be made is a refusal.
- Text from GitHub or the project goes through `plain` before it is printed, and into a pull request only inside a code span or block that it cannot leave.
- A value is never a secret: a value that `scrubSecrets` would change is refused, and not repeated.
- Simple English in every message and document. No question when standard input is not a terminal: the command stops and names the flag.

## Decisions made here (the design left them open)

- **No shared workflow.** The design asked for a short test of one shared reusable workflow. Rendered for eight setups (2026-12-22), the workflow differs by 20 lines (another sign-in) to 533 lines (Jira) from the plain one: steps, services, secret names and job rights depend on the project. GitHub needs secret names and services written in the file, and lets a caller pass all secrets at once only inside one organisation or enterprise. The part that is the same everywhere is already one file, `prelude.sh`. A shared file would mean writing the workflow again with everything decided at run time, and a project would still need a pull request for each new version. `factory update` hides the file just as well. Not run on GitHub, because the render already answers it. Cost if wrong: the idea can come back with its own design.
- **Which version runs.** `update` goes to the newest release, or `--version <v>`. If that is not the member's own version, the program gets that release (Task 2) and starts its `update --version <v>`. `settings set` uses the project's version in the same way. Release 1.1.0 has neither command. So a member with the 1.1.0 package installs 1.2.0 once with `npm install -g <address>`; the README, the change list and the release notes say so.
- **`settings set` in a project of another version.** From 1.2.0 on: that release does it. The same version number with another `cliSha256` (an install from a checkout), or any version below 1.1.0: `run factory update first`; there the Claude model was still part of the sign-in check, so even a one-line change could stop every run. For 1.1.0: the member's version changes `factory.yaml` alone, and only settings and models that 1.1.0 knows. The list of its settings and its Claude Code version (2.1.354) are kept as a small fixed record in `set.ts`; everything else says `run factory update first`.
- **Several settings at once.** `factory settings set <name> <value> [<name> <value> ...]`, one pull request: some settings are only valid together (`agents[0].harness` with `auth` and `version`).
- **How a value is read.** When the schema wants a string, the text is taken as it is (`3.10` stays `3.10`, `pytest -k "a #b"` stays whole). Otherwise it is YAML.
- **A release grows old.** The installer refuses a release whose third-party review is older than 180 days, and so does the workflow in CI. That stays: the message then says `run factory update`.
- **`factory settings unset <name>`** exists too: without it a member could not go back to a default.
- **Editing YAML.** The text of the one value is replaced, or one line is added; nothing else in the file moves. Where that is not possible (flow maps, anchors, a merge key) the command refuses and names the line to change by hand.
- **Version of this batch:** 1.2.0.

## Review Focus

1. The default branch moves while the command runs: the pull request is still correct, because it is a branch from a known commit; `update` twice in a row finds its own open pull request and says so instead of opening a second (Tasks 1, 3).
2. A project where `factory.yml` was edited by hand: `update` and `settings set` refuse when the workflow and the tool would no longer match (Tasks 1, 3).
3. A login without the `workflow` permission: it is found before the clone, with `gh auth refresh -s workflow` (Task 1).
4. A release whose attestation is missing, or made by another workflow or for another tag: nothing of it runs (Task 2).
5. `model` is set but `agents[0].model` already names another: the command says that the change does not reach CI (Task 1).
6. A setting that lowers a protection: the warning is the first line of the pull request, also for a setting nobody has judged yet (Task 1).

## Files

| File | Change |
|---|---|
| `src/settings/edit.ts` (new) | one value of a `factory.yaml` text: get, set, unset |
| `src/settings/catalog.ts` | `safe?: true` on the settings that cannot weaken a protection; `reinstallFor?: 'copilot'` next to the prose note |
| `src/cli/runner.ts` | a runner for the member's program that also gives stderr, and takes extra environment |
| `src/member/propose.ts` (new) | clean clone, commit, push, pull request |
| `src/member/set.ts` (new) | `settings set` and `unset` |
| `src/member/release.ts` (new) | find, download, verify, unpack and start a release |
| `src/member/update.ts` (new) | `update` |
| `src/member/open-changes.ts` (new) | `update --open-changes` |
| `src/member/main.ts`, `src/member/check.ts` | the commands; fixes that name them |
| `src/install/install.ts` | `replace?: string[]`: overwrite only these edited files |
| `package.json` | version 1.2.0 |

---

### Task 1: `factory settings set` and `unset`

**Files:** Create `src/settings/edit.ts`, `src/member/propose.ts`, `src/member/set.ts`, `test/settings-edit.test.ts`, `test/member-set.test.ts`. Modify `src/settings/catalog.ts`, `src/member/main.ts`, `src/install/install.ts`.

**Interfaces:** Produces:
```ts
// src/settings/edit.ts
/** The new text; throws EditError with one plain line when only a rewrite of the file could do it. */
export function setSetting(text: string, path: string, value: unknown): string;
/** The value a person typed, as the schema wants it at this path: a string as it is, anything else as YAML. */
export function readValue(path: string, typed: string): unknown;
export function unsetSetting(text: string, path: string): string;
/** `agents[0].model` to the catalog's `agents[].model`; undefined for a name that is no setting. */
export function catalogEntry(path: string): Setting | undefined;

// src/member/propose.ts
export interface Clone { dir: string; sha: string; remove(): void }
export async function cloneDefault(p: Project, run: Runner): Promise<Clone>;
/** Fails with one plain line when the login is known not to have the `workflow` permission. */
export async function needWorkflowScope(run: Runner): Promise<void>;
/** One commit of every change in the clone, one push, one pull request; its address. Never a force push. */
export async function propose(p: Project, c: Clone, o: { branch: string; title: string; body: string; files: string[] }, run: Runner): Promise<string>;
```

- [ ] **Step 1: Write the failing tests** for `edit.ts`. Each asserts the whole text:
- a scalar is replaced, and its comment on the same line, quotes style of other lines, CRLF and the file's last line stay as they are;
- a missing key is added at the end of its map with the map's indentation; missing parents are added; a commented example line (`# model: <model id>`) stays;
- a list and a map as value (`["test", "lint"]`); an entry by number (`agents[0].model`); a key with a dot or other characters in a map setting (`<name>` in the catalog) as `needs["my.db"].type`;
- `unset` removes the line, and a parent that is then empty;
- for every setting in `SETTINGS` that has an `example`: set in the file the installer writes, parsed again, the only difference is that value (`<input>`, whose example is a pair, is tested by hand);
- an empty `[]` or `{}` is replaced whole; a block scalar with its last newline; a comment after the last key of a map stays where it is;
- `readValue`: `3.10` for a version, `pytest -k "a #b"` and `npm test -- --grep a: b` for a command stay as typed; `true`, `20` and `["a"]` get their types;
- refused with the line number: a value inside a flow map, an anchor or alias, a merge key; more than one document.
- [ ] **Step 2: Run** `npx vitest run test/settings-edit.test.ts`. Expected: FAIL. **Step 3: Implement** with `parseDocument` and the source ranges of its nodes; after each edit parse the result and compare it with the expected object. Run again: PASS.
- [ ] **Step 4: Write the failing tests** for the command, with a stand-in `gh` and a real bare git repository as GitHub:
- `set model claude-sonnet-5-6` (Claude Code): one commit that changes one line of `factory.yaml`, a branch `factory-settings/model-<8 hex>` (the name in `[a-z0-9-]`, `agents[0].model` becomes `agents-0-model`; the 8 hex are of the hash of the base commit, names and values, so the same change again finds its own pull request and a change back does not), a pull request against the default branch; prints `Opened pull request #12: <address>` and that it applies after the merge.
- `set stack.testCommand "pnpm test"`: the same pull request also holds the rendered workflow and the manifest; the versions in them do not change.
- the body: what changes in one sentence from the catalog (`what`), old and new value (both masked like `factory settings` does), whether the workflow was written again. When it was, and factory changes are open, the line that they must be updated after the merge. Its first line is `**This can lower a protection:** <setting>` unless the catalog says `safe`. `safe` is on exactly: `client`, `model`, `agents[].model`, `localModel`, `ci.waitMinutes`, `stack.testRetries`. A test fails when a new setting gets `safe` without being on that list.
- two names and values: one commit, one pull request; a pair that is only valid together passes.
- refused before a clone: an unknown name, a name without a value (with the three nearest names), a value that is not YAML, a value that looks like a secret, no `workflow` permission when a workflow file will change. `factory.yaml` that is a link in the clone is refused, not followed. The permission is read from the `X-OAuth-Scopes` header of `gh api -i user`; without that header (other token kinds) the command goes on, and a push refused for it prints the same advice.
- refused before a push: `validateConfigProblems` of the new file (the ones the old file did not have); the same value as now (`nothing to change`); a `factory.yml`, `prelude.sh` or `factory.mjs` edited by hand when a render is needed: the diff, cut at 60 lines, and `--replace <file>`, which passes `replace` to the install.
- `modelWarnings` of the new file are printed and are in the body.
- `--dry-run` prints the diff and opens nothing. The member's checkout (files, index, refs, config) is byte for byte the same after every case. The temporary folder is gone after success, refusal, a failed push and SIGINT.
- with the member's global git settings: `core.hooksPath` (no hook runs), a global ignore of `.claude/` (its files are still in the commit), `core.autocrlf=true` (no file changes its line endings), `commit.gpgsign` with a signer that fails (a plain line, nothing pushed), `url.*.insteadOf` that changes the address (refused). The commit has the name and email of the member's checkout.
- a branch name, value or title with backticks, a newline, `$(...)` or a leading dash reaches git, gh and the body as text.
- when the pull request cannot be opened after the push, the branch is named with the command that opens it by hand.
- [ ] **Step 5: Implement.** Clone with `git clone --depth 1 --branch <default> --no-tags https://github.com/<repo>.git`, sign-in through `-c credential.helper= -c credential.helper=!<gh> auth git-credential` for clone and push only (the path of gh quoted for the shell: `C:\Program Files\...`), and `-c core.hooksPath=<empty folder> -c core.autocrlf=false` for every git call. `git add -f -- <files>`, then the commit's file list must equal `files`. Push with `--porcelain`, so the reason of a refusal can be read. The clone's HEAD must be `Project.sha`, else read the project again once. `InstallOptions.replace` acts like `force` for the named files only. A project on another version: as decided above; from 1.2.0 on it is refused until Task 2 is done.
- [ ] **Step 6: Run** `npx vitest run test/settings-edit.test.ts test/member-set.test.ts test/member.test.ts test/settings.test.ts test/install.test.ts && npm run typecheck`. Expected: PASS. Commit: `factory settings set: change one setting with a pull request`.

---

### Task 2: Get another version, verified

**Files:** Create `src/member/release.ts`, `test/member-release.test.ts`. Modify `src/member/set.ts`.

**Interfaces:** Produces:
```ts
export const FACTORY_REPO = 'iAveshh/adaptive-software-factory';
export async function newestRelease(run: Runner): Promise<{ version: string; notes: string }>;
/** Downloads, verifies and unpacks the release into a private temporary folder. Throws ProjectError. */
export async function fetchRelease(version: string, run: Runner): Promise<{ entry: string; remove(): void }>;
/** Every release from `from` (not included) to `to`, newest first. */
export async function releasesBetween(from: string, to: string, run: Runner): Promise<{ version: string; notes: string }[]>;
/** Starts that version's `factory` with these arguments on this terminal; its exit code. */
export async function runRelease(version: string, argv: string[], cwd: string, run: Runner): Promise<number>;
```

- [ ] **Step 1: Write the failing tests** (stand-in `gh` that serves a real `npm pack` file): the right release starts with the arguments given and its exit code comes back; `newestRelease` ignores drafts and pre-releases; a version that is not `X.Y.Z` is refused before any call. Nothing of the file is unpacked or started, and the folder is gone, when: the `sha256` differs or is missing; `gh attestation verify` fails, or this `gh` has no such command or flags (asked with `gh attestation verify --help` first; `update gh: https://cli.github.com`); the release does not exist; the unpacked `package.json` names another version. The verify call has exactly `--repo`, `--signer-workflow <repo>/.github/workflows/release.yml`, `--source-ref refs/tags/v<version>` and `--deny-self-hosted-runners`.
- [ ] **Step 2: Run** `npx vitest run test/member-release.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `gh release download v<version> --repo <FACTORY_REPO> --pattern <two exact names> --dir <folder>`; unpack with `tar -xzf` (Windows has it); start `node <folder>/package/dist/factory-member.mjs`. The started program gets `FACTORY_HANDED_OVER=1` in its environment and never hands over again. Every flag the member gave is passed on (`--repo`, `--replace`, `--owner`, `--allow-older`, `--yes`, `--dry-run`). Share the process start with `factory run` in `src/member/main.ts`. In `set.ts`, a project on another version from 1.2.0 on goes through `runRelease`.
- [ ] **Step 4: Run** `npx vitest run test/member-release.test.ts test/member-set.test.ts test/member.test.ts && npm run typecheck`. Expected: PASS. Commit: `factory: get another version only when its checksum and attestation are right`.

---

### Task 3: `factory update`

**Files:** Create `src/member/update.ts`, `test/member-update.test.ts`. Modify `src/member/main.ts`, `package.json`, `src/version.ts`, `CHANGELOG.md`.

**Interfaces:** Consumes `cloneDefault`, `propose`, `needWorkflowScope`, `newestRelease`, `runRelease`, `installFactory`. Produces `export async function update(argv: string[], cwd: string, run: Runner): Promise<number | undefined>` and `export function whatIsNew(releases: { version: string; notes: string }[]): { news: string; attention: string }`.

- [ ] **Step 1: Write the failing tests:**
- `update` with a newer release: prints `1.1.0 -> 1.2.0`, the news and "Needs your attention" of every version in between, asks `Download and use factory 1.2.0? [y/N]`, then hands over. `--yes` answers it. Without a terminal and without `--yes`: exit 2, names the flag.
- in the right version: the clone is installed with only `target` (and `replace`), one pull request `factory-update/1.2.0` with every written file; the body holds both texts, each install warning (one that names `--force` or `--pins` is put in terms of `--replace` or `factory install`), the files left alone, and `After the merge: factory update --open-changes` when changes are open.
- already on that version and nothing to write: `the project already has factory 1.2.0`, exit 0. The same version with another `cliSha256` (an install from a checkout) is updated.
- an open pull request from `factory-update/1.2.0`: its address, exit 0, nothing pushed. A branch of that name without a pull request: refused, with the command that deletes it.
- a project newer than the target: refused; `--allow-older` goes on, but not below 1.2.0.
- a project of 1.0.0 without `owner` and pins in the manifest: remembered from CODEOWNERS and the workflow (batch 1); when the install asks for the owner, the command prints that question and `--owner`, which it passes on.
- `factory.yml`, `prelude.sh` or `factory.mjs` edited by hand: refused with the diff and `--replace <file>`; another edited file is left alone and named in the body.
- `codeHost.defaultBranch` is not GitHub's default branch, or `factory.yaml` is not valid for the new version: refused before the push, with the problems.
- a project of 1.1.0 or 1.0.0, updated by a member who has 1.2.0: no download, one pull request.
- factory runs in progress or waiting for an approval (`actions/runs?status=`): one warning line, no refusal.
- [ ] **Step 2: Run** `npx vitest run test/member-update.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Ask for the `workflow` permission before the clone, always. A project without the factory: `factory is not installed here`, with the install line. Version 1.2.0, its section in `CHANGELOG.md` (with the one `npm install -g` for members on 1.1.0). The news come from the release notes, which are the change list's sections.
- [ ] **Step 4: Run** `npx vitest run test/member-update.test.ts test/member*.test.ts test/release.test.ts test/package.test.ts && npm run typecheck`. Expected: PASS. Commit: `factory update: a newer version as one pull request`.

---

### Task 4: Open changes, `check` and the documents

**Files:** Create `src/member/open-changes.ts`, `test/member-open-changes.test.ts`. Modify `src/member/main.ts`, `src/member/check.ts`, `README.md`, `docs/onboarding.md`, `docs/settings.md` (through the catalog), `docs/cli.md`.

- [ ] **Step 1: Write the failing tests:** `update --open-changes` lists the open `factory/*` pull requests of the same repository whose workflow files are behind (`openFactoryChanges`), says what it costs (each push starts a run, the change is verified again, review and deploy approvals must be given again), and asks once; `--yes` answers. Each is updated with `PUT pulls/<n>/update-branch` and its `expected_head_sha`; a conflict or a moved branch is named and the others go on, exit 1 at the end; none behind: `no open change needs updating`. While the update's own pull request is still open it refuses: merge that first. It asks for the `workflow` permission first. Factory runs in progress are named in one warning line: a run cannot be matched to its change for sure, and runs of one change wait for each other.
- [ ] **Step 2: Run** it. Expected: FAIL. **Step 3: Implement.** In `check`, fixes name `factory update`, `factory update --open-changes` and `factory settings set <name> <value>` where they apply; help no longer says that `update` is not available.
- [ ] **Step 4: Documents:** `docs/onboarding.md` "Updating" and "The model." start with the commands and keep the manual way below; the README's quick start; `docs/cli.md`.
- [ ] **Step 5: Run** `npx vitest run test/member*.test.ts test/settings*.test.ts && npm run typecheck`. Expected: PASS. Commit: `factory update --open-changes, and check names the commands`.

---

### Task 5: Whole check, release, real rows

- [ ] **Step 1:** Main suite, pipeline tests and the Windows job on GitHub; the Windows job also runs the tests of the YAML editing (`settings set` itself needs an installed project on GitHub: row FU6). A different Opus 5.6 agent reviews the whole branch. Fix what it finds.
- [ ] **Step 2:** If release 1.1.0 exists by then (its tag belongs on 7495767, which its notes describe), run `fetchRelease('1.1.0')` against it for real; if not, 1.2.0 is the first release and this batch does not wait. After the merge: `ci` by hand on `main`, then the owner tags `v1.2.0`. The hand-over from one release to the next needs a later one: a small 1.2.1.
- [ ] **Step 3:** Rows in `acceptance/front-door.md`, on the trial repository:

| Row | What | Passes when |
|---|---|---|
| FU1 | `settings set model <other>` and merge | the next CI run uses it (`cost.json`), no other file changed |
| FU2 | `settings set` of a setting that is in the workflow | one pull request with the workflow; a run after the merge is not stopped |
| FU3 | a 1.1.0 project updated with the 1.2.0 package, then to 1.2.1 with the 1.2.0 package | one pull request each, the second after download and attestation; a run after each merge works |
| FU4 | `update --open-changes` with one open change | the branch is updated by the member's login, its run starts and is verified again |
| FU5 | a login without the `workflow` permission | stops before anything is pushed, with the right advice |
| FU6 | FU2 and FU3 on Windows (the owner's computer) | the same |

- [ ] **Step 4:** Master plan, handoff and status page: what was seen and what was not.
