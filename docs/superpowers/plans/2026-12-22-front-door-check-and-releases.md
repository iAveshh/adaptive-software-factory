# Front Door Batch 2 (Releases and `factory check`) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A member installs one command, `factory`, from a numbered release, and `factory check` lists everything that is missing or wrong in a project, with the fix.

**Architecture:** A small second program, `dist/factory-member.mjs`, is what `factory` starts on a member's computer. It finds the project, reads the default branch's files through the member's `gh`, and never runs code from the checkout. `check` builds on the read-only checks of `factory settings --remote`. A release workflow in this repository tests, packs, attests and publishes one file when a version tag is pushed.

**Tech Stack:** TypeScript (Node 22), esbuild, vitest, GitHub Actions, `gh`.

**Spec:** `docs/superpowers/specs/2026-12-21-front-door-design.md`, sections 3 ("check"), 4.1 F5, 4.2 and 4.3.

**Before starting.** Factory PRs 24, 27 and 28 must be merged; start from that `main`. Names from PR 27 used here: `needs`, `Need` and `needLines` in `src/cli/settings.ts`, and the read methods in `src/github/client.ts`.

## Global Constraints

- Builders use Sonnet 5.6, each task is reviewed by a different agent on Opus 5.6. No Fable.
- `check` never writes, on GitHub or on disk. Each line is `ok`, `missing`, `warning` or `unknown`; what could not be read is `unknown`, never `ok`.
- Exit 1 when something that stops a run is missing; exit 0 with only warnings or unknowns; exit 2 for wrong use.
- No code from the checkout runs. A secret's name may be shown, never a value.
- Text from GitHub or the project is cleaned of control characters before it is printed (`plain` in `src/cli/settings.ts`).
- Simple English in every message and document.
- The owner allowed releases from this repository (2026-12-21). `private: true` stays, so nothing goes to npm.

## Decisions made here (the design left them open)

- **An older or newer project.** `check` uses the member's own version of the factory and says so when the versions differ: older than the project is a `warning` with the update command, because it may not know a new setting. Fetching the project's own version comes with `update` in batch 3, where rendering needs it.
- **`factory settings` and `factory run` through the member's program.** `settings` runs the member's copy on the checkout's `factory.yaml`. `run` starts the default branch's `.factory/factory.mjs`, written to a private temporary folder, and passes the arguments on; that file does its own check that it equals the default branch's.
- **First release:** 1.1.0.
- **Tests before a release:** `ci` has no run on `main` after a merge. The person who releases starts it by hand on `main` (all tests, long ones included) and tags that commit when it is green. A run on every merge would cost about 90 minutes of runner time each.
- **What a release proves:** the attestation proves that this repository's release workflow built the file from that tag. It does not stop a person who may push tags here: a tag runs the release workflow of its own commit. Only a tag rule in the repository's settings stops that, and the owner sets it before the first release (Task 4). The `sha256` only finds a broken download.

## Review Focus

1. `gh` is missing, not signed in, or the repository is private to the member: one plain line each, exit 1, no stack trace (Task 2).
2. A checkout of a fork, where `origin` is the fork: `check` names the repository it looked at, and `--repo` chooses another (Task 2).
3. A member without admin rights: branch rules, Actions settings and secrets are `unknown`, and the result says an admin should run it (Task 3).
4. `factory` started from a subfolder, or outside a git repository (Task 2).
5. The project was installed by another version of the factory: fingerprints differ although nothing is wrong, and `check` must not say `missing` (Task 3).
6. A tag that does not match the package's version, or a tag on a commit that is not on `main`: nothing is published (Task 1).

## Files

| File | Change |
|---|---|
| `.github/workflows/release.yml`, `scripts/release-check.mjs`, `CHANGELOG.md` (new) | releases |
| `package.json`, `src/version.ts` | version 1.1.0, `bin`, `files` |
| `src/member/main.ts` (new) | the member's program: the commands, help, `run` |
| `src/member/project.ts` (new) | which repository, its default branch, its files there |
| `src/member/check.ts` (new) | the report: facts to lines, exit code, `--json` |
| `src/cli/settings.ts` | exports `needs`, `Need`, `plain` |
| `src/github/client.ts` | open changes, code owners, branch rules |
| `src/install/install.ts` (or where `atomicWrite` is), `.github/workflows/ci.yml` | install works on Windows, with a small Windows job |
| `scripts/bundle.mjs` | builds `dist/factory-member.mjs` |

---

### Task 1: Numbered releases

**Files:** Create `.github/workflows/release.yml`, `scripts/release-check.mjs`, `CHANGELOG.md`, `test/release.test.ts`. Modify `package.json`, `package-lock.json`, `src/version.ts`, `docs/onboarding.md`, `src/third-party/registry.ts` (or a sibling) for the age of `core/action-pins.json`.

**Interfaces:** Produces a GitHub release `v<version>` with two files: `factory-<version>.tgz` and `factory-<version>.tgz.sha256`. `node scripts/release-check.mjs <tag>` exits 0 or prints each problem.

- [ ] **Step 1: Write the failing tests** (`test/release.test.ts`):
- `release-check` refuses a tag that is not `v` + the version in `package.json`; a version that differs from `FACTORY_VERSION`; no `## <version> (<date>)` section in `CHANGELOG.md`; a section without a `### Needs your attention` part; a registry entry or `core/action-pins.json` whose `reviewedAt` is older than 90 days (the package stops installing at 180, so a release always has half that time left). It passes on the repository as it is; the date is an argument of the check, and the test passes a fixed one, so the test does not start to fail in 2027.
- The workflow file parses and: runs only on `push` of tags `v*`; every `uses:` is a 40-character SHA; the job that runs repository code (`npm ci`, tests, bundle, pack) has only `contents: read` and `actions: read`; only the job that publishes has `contents: write`, `id-token: write` and `attestations: write`, and it runs no repository code and no install; no `run:` holds `${{ github.ref_name }}` directly (it goes through `env`).

- [ ] **Step 2: Run** `npx vitest run test/release.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- Job `build`: checkout with full history; `node scripts/release-check.mjs "$TAG"` first (it needs no installed packages); stop unless the tag's commit is an ancestor of `origin/main`; stop unless the newest completed `ci` run for that commit with `head_branch` `main` and an event other than `pull_request` succeeded (`gh api .../actions/workflows/ci.yml/runs?head_sha=`); `npm ci --ignore-scripts` with no npm cache (check that esbuild still works; if not, run only its own install script by name), `npm run bundle`, `npm run check:third-party`, `npx vitest run test/package.test.ts test/bundle.test.ts test/release.test.ts`; `npm pack`; rename to `factory-<version>.tgz`; write the `sha256`; upload both and the changelog section as one artifact.
- Job `publish` (needs `build`): download the artifact, check the `sha256`, attest with `actions/attest` (`subject-path`, `create-storage-record: false`, which keeps it to the two permissions above), then `gh release create "$TAG" --repo "$GITHUB_REPOSITORY" --verify-tag --notes-file` (this job has no checkout). A release that exists is never overwritten.
- `CHANGELOG.md` starts with 1.1.0: what batch 1, the portability work and the `.github` install work changed, and under "Needs your attention" everything the "Updating" part of `docs/onboarding.md` asks for: finish running changes first, one re-install, the AI reviewer's default, `deploy.secrets`, and the environment's reviewers.
- [ ] **Step 4: Run** `npx vitest run test/release.test.ts test/cli-support.test.ts test/package.test.ts`. Expected: PASS.
- [ ] **Step 5: `docs/onboarding.md`:** two ways to install. Short: `npm install -g <release address>`, which checks nothing. Checked: download the file with `gh release download`, run `gh attestation verify <file> --repo iAveshh/adaptive-software-factory --signer-workflow iAveshh/adaptive-software-factory/.github/workflows/release.yml --source-ref refs/tags/v<version>`, then `npm install -g ./<file>`. Also how a release is made. Commit: `Releases: one tested, attested package for each version tag`.

---

### Task 2: The `factory` command on a member's computer

**Files:** Create `src/member/main.ts`, `src/member/project.ts`, `test/member.test.ts`. Modify `src/install/install.ts`, `.github/workflows/ci.yml`, `scripts/bundle.mjs`, `package.json` (`bin`, `files`), `test/bundle.test.ts`, `test/package.test.ts`.

**Interfaces:** Produces:
```ts
export interface Project { root: string; repo: string; defaultBranch: string; sha: string }
/** From the folder (or a parent) and `git remote get-url origin`, or --repo. Throws ProjectError with one plain line. */
export async function findProject(o: { cwd: string; repo?: string; run: Runner }): Promise<Project>;
/** A file of the default branch at `sha`, read through gh; undefined when it does not exist. */
export async function trustedFile(p: Project, path: string, run: Runner): Promise<Buffer | undefined>;
export async function memberMain(argv: string[], deps?: { run?: Runner; cwd?: string }): Promise<number>;
```
`Runner` is the type `src/github/client.ts` uses. Order of matching: `update plan` and `update done` first, then the five commands, then the other names in `SUBCOMMANDS`. So `factory run` is always the member's `run` below, never the member's copy of the old one. `bin.factory` is `dist/factory-member.mjs`; `dist/factory.mjs` stays in the package, because the install copies it.

- [ ] **Step 1: Write the failing tests** with a stand-in `gh` and `git` on `PATH`, as other tests do:
- `factory` and `factory --help` list exactly `setup`, `check`, `settings`, `update` and `run`; the ones that are not built yet say `(not available yet)`. `--help --all` adds the list of `SUBCOMMANDS`. `--version` prints the version.
- Every subcommand of `dist/factory.mjs` still works through `factory`, for example `factory install --target <dir> ...` and `factory update plan`; the installed `.factory/factory.mjs` is byte for byte `dist/factory.mjs`.
- `findProject`: from a subfolder; `git@`, `ssh://` and `https://` addresses, with and without `.git`; `--repo`; outside a repository: `this folder is not in a git repository; go to your project, or pass --repo <owner>/<name>`; no `gh`: `the GitHub command line (gh) is not installed: https://cli.github.com`; not signed in: `sign in first: gh auth login`; not found: `<repo> does not exist or your login cannot read it`.
- `factory run` in a clone of a fork (the API says `fork: true`) refuses and names the fork, unless `--repo` names it: a fork's default branch is not the project's trusted code.
- `atomicWrite` with a Windows path (`path.win32`) puts its temporary file next to the target. Today it splits on `/`, so every install fails on Windows.
- `factory run <id>` starts the default branch's `.factory/factory.mjs` with the same arguments and gives its exit code back. A different `.factory/factory.mjs` in the checkout that writes a marker file never runs. The temporary folder has mode 0700 (not asserted on Windows) and is removed after.

- [ ] **Step 2: Run** `npx vitest run test/member.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Read files with `gh api repos/<repo>/git/blobs/<sha>` (the contents API stops at 1 MB and the bundle is about 2 MB); find the blob's id in the tree of `sha`. `run` keeps the member's working folder. Fix `atomicWrite` with `basename`. Add a job on `windows-latest` to `ci.yml` that packs, installs the package globally, runs `factory --version` and installs the factory into a new repository; `npm` and `gh` start through their `.cmd` or `.exe` there. Subcommands other than the five go to the imported `main` of `src/cli/main.ts`.
- [ ] **Step 4: Run** `npx vitest run test/member.test.ts test/bundle.test.ts test/package.test.ts test/cli-support.test.ts && npm run typecheck`. Expected: PASS. In `test/package.test.ts`, the unpacked package's `factory` installs into a new repository.
- [ ] **Step 5: Commit:** `factory: one command for members, which never runs code from the checkout`.

---

### Task 3: `factory check`

**Files:** Create `src/member/check.ts`, `test/member-check.test.ts`. Modify `src/member/main.ts`, `src/cli/settings.ts` (exports), `src/github/client.ts`, `docs/onboarding.md`, `docs/cli.md`.

**Interfaces:**
- Consumes: `findProject`, `trustedFile`; `needs(cfg, repo, organisation)`; the client's `staleReviewDismissal`, `checkRegistry`, `validateConfigProblems`, `signInFingerprint`, `commandsFingerprint`.
- Produces:
  ```ts
  export type Mark = 'ok' | 'missing' | 'warning' | 'unknown';
  export interface CheckLine { group: 'Files' | 'Settings' | 'Sign-in' | 'GitHub' | 'Changes'; mark: Mark; what: string; fix?: string; stopsRuns?: true }
  export async function checkProject(p: Project, gh: GhCliClient, run: Runner, now: Date): Promise<CheckLine[]>;
  export function render(lines: CheckLine[], repo: string): string;
  export function exitCode(lines: CheckLine[]): 0 | 1;
  ```
  `--json` prints `{ "repo", "version", "projectVersion", "lines" }`.

- [ ] **Step 1: Write the failing tests.** One test for each row, with the stand-in GitHub; each asserts the whole line.

| Group | Fact | Mark |
|---|---|---|
| Files | no `factory.yaml` on the default branch: the only line is `the factory is not installed` | `missing`, stops runs |
| Files | version of `MANIFEST.json` equal, older or newer than the member's | `ok`, `warning`, `warning` |
| Files | a managed file, or `.factory/factory.mjs` (`cliSha256`), whose hash is not the manifest's | `warning`, names it; a change of action versions only (`onlyRefsDiffer`, exported from `src/install/install.ts`) is `ok` |
| Files | `prelude.sh` does not have the hash written in the project's own workflow (ending newlines removed first, as the workflow does) | `missing`, stops runs; no line when the workflow has no hash |
| Files | the workflow's sign-in or command fingerprint is not that of `factory.yaml` | `missing`, stops runs, fix `factory install --target .`; only when the manifest's `cliSha256` is that of the member's own `dist/factory.mjs`, else `unknown`: `your factory is another version than the project's` |
| Settings | `factory.yaml` cannot be read by this version (an unknown setting, for example) | `missing`, stops runs; `warning` when the versions differ, as above; the lines from `needs` are then `unknown` |
| Settings | each `validateConfigProblems` (third-party entries older than 180 days are among them) | `missing`, stops runs; `warning` when the versions differ, as above |
| Settings | the deploy command is still the placeholder, and a gate deploys | `missing`, stops runs |
| Sign-in | the agent's secret is there / not / not readable | `ok` with `(only its name can be checked)`, `missing` stops runs, `unknown` |
| GitHub | every other entry of `needs` | its status; `missing` stops runs unless it is optional |
| GitHub | stale approvals are not dismissed | `warning` |
| GitHub | no pull request with approval is required on the default branch | `warning` |
| GitHub | code-owner review is required, and `CODEOWNERS` names one person for the factory's files | `warning`: `one code owner cannot approve their own pull request` |
| Changes | open `factory/*` pull requests: how many, and which are behind a changed workflow file | `ok`, or `warning` with `gh pr update-branch <number>` |

And:
- Two different builds with the same version number `1.0.0` and a healthy project: no `missing` line.
- No fix names `factory setup` or `factory update` before they exist: an older project gets the re-install command, an older member the `npm install -g` line.
- Classic protection answered with 404 `Branch not protected` is `no`, not `unknown`; 403 is `unknown`.
- Every read refused with 403: no `ok` line except those from files, exit 0, and the last line is `Some things could not be read with your login: ask an admin to run factory check.`
- A read that fails in another way (network, bad JSON) is `unknown`, never `ok` and never a crash.
- A secret, label or branch name with control characters is printed without them.
- The stand-in GitHub refuses anything but GET, and the test fails when a request is refused for that reason.
- Exit codes, as in the Global Constraints. `--json` holds the same marks.

- [ ] **Step 2: Run** `npx vitest run test/member-check.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Everything about files is read at `Project.sha`, not from the checkout. `needs` and its `check` stay the one place that knows what a config needs: `check` maps its statuses and does not repeat them. New client methods: `openFactoryChanges(): Promise<{ number: number; branch: string; workflowBehind: boolean }[] | null>` (at most 50 changes, then `and more`) and `approvalRules(branch: string): Promise<{ required: Tri; codeOwners: Tri }>` with `type Tri = 'yes' | 'no' | 'unreadable'`, both next to `staleReviewDismissal`, which reads the same two sources and today calls every error `unreadable`; correct its 404 too. `workflowBehind` is true when the change's branch is in the same repository and its `.github/workflows` tree is not the default branch's.
- [ ] **Step 4: Run** `npx vitest run test/member-check.test.ts test/member.test.ts test/settings*.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: `docs/onboarding.md` and `docs/cli.md`:** `factory check` right after the install, with a sample. Commit: `factory check: what is missing or wrong in a project, and the fix`.

---

### Task 4: Whole check, first release, real rows

- [ ] **Step 1:** Main suite and pipeline tests on GitHub (label `full-tests`); a different Opus 5.6 agent reviews the whole branch. Fix what it finds.
- [ ] **Step 2 (the owner, once, before the first tag):** in the repository's settings, a tag rule for `v*` (only the owner may create, move or delete) and immutable releases. Do not tag before both are on.
- [ ] **Step 3:** After the merge, start `ci` by hand on `main` and wait for green. Then push the tag `v1.1.0`. Check the release as a member would: `gh attestation verify`, the `sha256`, then `npm install -g <address>` on a clean container and `factory check`.
- [ ] **Step 4:** Rows in `acceptance/front-door.md`:

| Row | What | Passes when |
|---|---|---|
| FC1 | `factory check` on the trial repository, admin login | every line agrees with the GitHub settings pages |
| FC2 | the same with a login that is not admin | the admin facts are `unknown`, nothing is wrongly `ok` |
| FC3 | one label and the secret removed, then put back | both `missing`, exit 1, then `ok` |
| FC4 | on Windows (the owner's computer) | install and check work in PowerShell |
| FC5 | the release check with a tag that does not match the version (in a scratch repository, because the tag rule keeps tags) | no release appears, and the log shows the version message, not another stop |

- [ ] **Step 5:** Master plan, handoff and status page: what was seen and what was not.
