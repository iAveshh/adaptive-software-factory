# Any project by config alone: design and implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the factory is installed in a project of another language, only `factory.yaml` changes, and it runs; every setting is easy to find.

**Architecture:** the trusted config step publishes one "stack path" and the runner's real home; the one function that builds the environment of project commands (`minimalEnv`) uses them. `stack.tools` renders the official `actions/setup-*` steps before the config step. The installer detects the project type. One catalog of settings feeds a command and a generated page.

**Tech Stack:** TypeScript, zod 4, vitest, GitHub Actions.

**Spec:** the "Design" section below (asked for by the owner on 2026-12-21: "pick and place from 1 project to another and change parameters/config").

## What was seen (2026-12-21, main 25fe3a9)

Probe on a real `ubuntu-latest` runner, no agent: [trial run 50896003640](https://github.com/iAveshh/factory-trial-pastebin/actions/runs/50896003640). Each project was installed, only `factory.yaml` was changed, then the rendered `deps` step and the trusted `run-tests` ran.

| Project | Result | Cause |
|---|---|---|
| Java (Maven), .NET | pass | |
| Python (pip) | fail, `No module named pytest` | `deps` installs into `~/.local`; `run-tests` uses a fresh HOME |
| Go | fail, `EACCES ... rmdir` | Go's module cache is read-only; removing the fresh HOME throws, and the test result is lost although the tests passed |
| Rust | fail, `cargo: not found` | the trusted PATH leaves out `~/.cargo/bin` |

Also: the installer writes `language: typescript`, `npm test`, `npm ci` into every project without a warning, and there is no single list of settings.

## Design

1. **Fresh HOME removal never fails a run** and also removes read-only trees.
2. **Project commands see what the install step installed.** The config step publishes `FACTORY_STACK_HOME` (the runner's HOME) and `FACTORY_STACK_PATH` (declared tools first, then the trusted PATH, then `~/.local/bin` and `~/.cargo/bin`). HOME stays fresh; only the named package folders are pointed at the real home. Trusted code keeps `FACTORY_TRUSTED_PATH`; it never uses the stack path. Known limit, the same as `node_modules` today: code run as the runner's user can change installed packages between the install and the trusted tests.
3. **`stack.tools`** (optional): `node`, `python`, `java`, `go`, `dotnet`, each a version. Rust needs none (`rust-toolchain.toml` in the project). Rendered as official actions, before any repository code, with every cache off.
4. **The installer detects** the project type at the repository root and writes matching commands; when it finds none it writes a placeholder that `validate-config` refuses.
5. **One catalog of settings**, `factory settings` to see them in a project, and `docs/settings.md` generated from the catalog.

Out of scope: `environments`, `ci`, `clientCi`, deploy targets, model defaults (other threads own them); several projects with different config in one repository; Windows runners.

## Global Constraints

- A `factory.yaml` without `stack.tools` keeps its `commandsFingerprint` value unchanged.
- With `FACTORY_STACK_HOME` unset (local runs, an older workflow) `minimalEnv` returns exactly what it returns today.
- `LD_LIBRARY_PATH` is never set or passed on (a user-writable library folder would reach the trusted git, gh and node).
- No secret value is ever printed. No credential file location (`~/.m2/settings.xml`, `~/.gradle`, `~/.nuget`, `~/.npmrc`, `~/.config`) is passed to project commands.
- Action refs, by major tag as the existing three: `actions/setup-python@v7`, `actions/setup-java@v6`, `actions/setup-go@v7`, `actions/setup-dotnet@v6`.
- Comments and messages in the plain style of the surrounding code. Do not change model ids or defaults.

## Review Focus

- A read-only tree or a symlink in the fresh HOME: removal must not follow the link or change modes outside the HOME.
- A project with two markers (`package.json` and `pyproject.toml`): the installer must say what it chose and what else it saw.
- `stack.tools` changed without re-running the install: the run must stop with the existing "re-run the install" message.
- A YAML version written without quotes (`python: 3.10` parses as the number 3.1): refuse it with a message that says to quote it.
- `factory settings --remote` with a token that may not read secrets: "could not check", never "missing".

---

### Task 1: project commands see the installed packages (batch A)

**Files:** create `src/stack/env.ts`, `src/stack/remove-tree.ts`; modify `src/cli/run-tests.ts`, `src/cli/run-format.ts`, `src/deploy/command.ts`, `src/env/names.ts`, `src/ci/script.ts`; test `test/stack-env.test.ts`, `test/workflow.test.ts`.

**Interfaces produced:**
- `stackEnv(parent: NodeJS.ProcessEnv): Record<string, string>`: `{}` unless `FACTORY_STACK_HOME` is an absolute path. Else, with H that path: `PATH` = `FACTORY_STACK_PATH` when set; `PYTHONUSERBASE=H/.local`, `GOMODCACHE=H/go/pkg/mod`, `CARGO_HOME=H/.cargo`, `RUSTUP_HOME=H/.rustup`, `POETRY_VIRTUALENVS_PATH=H/.cache/pypoetry/virtualenvs`, `WORKON_HOME=H/.local/share/virtualenvs`, `UV_PYTHON_INSTALL_DIR=H/.local/share/uv/python`; and `JAVA_HOME`, `DOTNET_ROOT`, `GOTOOLCHAIN` copied from `parent` when set there.
- `removeTree(dir: string): void`: removes the tree; on `EACCES`/`EPERM` gives the owner `rwx` on the folders inside `dir` (lstat, never through a symlink) and tries once more; a second failure writes `warning: could not remove <dir>` to stderr and never throws.

- [ ] Tests first: `stackEnv({})` is `{}`; the full map for `/home/runner`; a relative `FACTORY_STACK_HOME` gives `{}`; `minimalEnv(home, {PATH:'/bin'})` equals today's five keys; `removeTree` removes a tree with a `0555` folder and leaves the target of a symlink and its mode alone; `run-tests` with a test command that leaves a `0555` folder in `$HOME` writes `test-result.json` with exit 0 and exits 0. These tests must run as a non-root user to mean anything (root ignores modes): skip the mode assertions with `process.getuid?.() === 0`.
- [ ] `minimalEnv` ends with `...stackEnv(parent)`. Every `rmSync(home, ...)` in `run-tests.ts` and `run-format.ts` becomes `removeTree(home)`.
- [ ] `deployEnv` sets `PATH` to `FACTORY_STACK_PATH` when set (HOME is already the real one).
- [ ] Add `stack` and `tool` (if absent) to `RESERVED_RESOURCE_NAMES`.
- [ ] `RESOLVE_TOOLS` also writes `FACTORY_STACK_HOME=$HOME` and `FACTORY_STACK_PATH=${FACTORY_TOOL_DIRS:+$FACTORY_TOOL_DIRS:}$TP:$HOME/.local/bin:$HOME/.cargo/bin` to `GITHUB_ENV` and exports them.
- [ ] The `deps` command runs with `PATH="$FACTORY_STACK_PATH"` (only its own process, inside the existing `env -u ...`); the builder agent's command line (not the reviewer's) gets the same, with the agent program found on the trusted PATH first. When the variable is unset, today's PATH applies. Project commands are started as `/bin/sh` (`sh` on Windows).
- [ ] `npx vitest run test/stack-env.test.ts test/cli.test.ts test/deploy.test.ts test/workflow.test.ts test/env-schema.test.ts test/format.test.ts` passes; commit.

### Task 2: `stack.tools` (batch A)

**Files:** modify `src/config/schema.ts`, `src/ci/workflow.ts`, `src/ci/sign-in.ts`, `third-party.json`, `src/install/install.ts` (only `SHIPPED_ENTRIES` if the existing actions are listed there, and the "pinned by tag" warning), `docs/third-party.md`; test `test/config.test.ts`, `test/workflow.test.ts`, `test/third-party.test.ts`.

**Interfaces produced:** `config.stack.tools?: { node?: string; python?: string; java?: string; go?: string; dotnet?: string }`, each matching `/^\d+(\.\d+){0,2}(\.x)?$/`; a non-string value is refused with `must be a version in quotes, such as "3.12"`; `node` below major 22 is refused with `the factory's own tools need Node 22 or later`; an empty object is refused.

- [ ] Tests first: each refusal; without `tools` the rendered workflow has no new step and the fingerprint equals the value pinned before this task; with `tools` the fingerprint changes when a version changes; in the `run` and `deploy` jobs the order is checkout, the tool steps, `stack-tools`, the factory's own `setup-node` 22, `config`; no other job has tool steps; every `uses:` is in `PINNED_ACTIONS` and can be pinned with `--pins`.
- [ ] Render: `setup-python` with `python-version`, `update-environment: false` (it would set `LD_LIBRARY_PATH`), id `tool-python`; `setup-java` with `distribution: temurin`, `java-version`; `setup-go` with `go-version`, `cache: false`; `setup-dotnet` with `dotnet-version`, `cache: false`; `setup-node` with `node-version`, `package-manager-cache: false`. Same `if` as `harness-setup`.
- [ ] Step `stack-tools` writes `FACTORY_TOOL_DIRS` (colon list, no trailing colon) to `GITHUB_ENV`: the folder of `steps.tool-python.outputs.python-path` (passed through `env`), `$JAVA_HOME/bin`, and the folders of `command -v go`, `dotnet`, `node`, only for declared tools. It fails with `::error::` when one is not found.
- [ ] `npm run check:third-party` and the tests pass; commit.

### Task 3: the installer detects the project (batch B)

**Files:** create `src/install/detect.ts`; modify `src/install/install.ts` (`scaffold` stack lines, the Prettier ignore list), `src/cli/stage.ts` (`configProblems`/`validateConfigProblems`); test `test/install-detect.test.ts`, `test/install.test.ts`, `test/config.test.ts`.

**Interfaces produced:**
- `interface DetectedStack { language: string; testCommand: string; installCommand?: string; buildCommand?: string; tools?: { node?: string; python?: string }; from: string; also: string[] }`
- `detectStack(root: string): DetectedStack | null` (root folder only, no subfolders; reads regular files only, no symlinks, at most 1 MB each; a file that cannot be parsed counts as present without details)
- `export const TEST_COMMAND_UNSET = 'factory-test-command-not-set'`

| Marker, first match wins | language | install | test | build |
|---|---|---|---|---|
| `package.json` + `pnpm-lock.yaml` | `typescript` if `tsconfig.json`, else `javascript` | `npx --yes pnpm@10 install --frozen-lockfile` | `npx --yes pnpm@10 test` | `npx --yes pnpm@10 run build` if the script exists |
| `package.json` + `yarn.lock` | same | `yarn install --frozen-lockfile` | `yarn test` | `yarn build` if the script exists |
| the same, `packageManager` yarn 2 or later | same | `npx --yes corepack yarn install --immutable` | `npx --yes corepack yarn test` | `npx --yes corepack yarn run build` if the script exists |
| `package.json` | same | `npm ci` with a `package-lock.json`, else `npm install` | `npm test` | `npm run build` if the script exists |
| `poetry.lock` | `python` | `pipx run poetry install` | `pipx run poetry run pytest` | |
| `uv.lock` | `python` | `pipx run uv sync` | `pipx run uv run pytest` | |
| `requirements.txt` | `python` | `python3 -m pip install -r requirements.txt`, and `-r` for each of `requirements-dev.txt`, `dev-requirements.txt`, `requirements-test.txt` | `python3 -m pytest` | |
| `pyproject.toml` or `setup.py` | `python` | `python3 -m pip install -e .`; `-e ".[<extra>]"` when pytest is only in an extra of `[project.optional-dependencies]` (`test`, `tests`, `testing`, `dev`, else the first in the file). Warns to add pytest when it is only in `[dependency-groups]` (`--group` needs pip 25.1, `ubuntu-latest` has 24.0) or listed nowhere | `python3 -m pytest` | |
| `go.mod` | `go` | `go mod download` | `go test ./...` | `go build ./...` |
| `Cargo.toml` | `rust` | `cargo fetch` | `cargo test` | `cargo build` |
| `mvnw` / `pom.xml` | `java` | | `sh mvnw -B test` / `mvn -B test` | |
| `gradlew` / `build.gradle(.kts)` | `java` | | `sh gradlew test` / `gradle test` | |
| `*.sln`, `*.slnx`, `*.csproj` | `csharp` | `dotnet restore` | `dotnet test` | |
| `Gemfile` | `ruby` | none | the placeholder, with a warning: the runner has no Bundler and `stack.tools` does not cover Ruby | |
| `composer.json` | `php` | `composer install --no-interaction` | `composer test` | |

`tools.python` from a `.python-version` and `tools.node` from an `.nvmrc` or `.node-version`, only when the value (a leading `v` removed) passes the Task 2 rule; else left out.

- [ ] Tests first: one per row; two markers give `also`; none gives `null`; every detected command passes `stackCommandPrefixes`; a detected scaffold parses with `factoryConfigSchema`.
- [ ] The scaffold writes the detected values, each command with the comment `# found from <from>; check it`, omits `installCommand` when there is none, and prints the warning `factory.yaml: stack commands were guessed from <from> (also seen: ...); check them`. With `null`: `language: other`, `testCommand: factory-test-command-not-set`, no `installCommand`, and a warning that names `stack.testCommand`.
- [ ] `validate-config` refuses `TEST_COMMAND_UNSET` with `stack.testCommand: not set yet; write the command that runs your tests`.
- [ ] When the target uses Prettier, `factory.yaml` joins the managed `.prettierignore` entries (a client's formatter check failed on it).
- [ ] The installer's last `next:` line is `see every setting and what is still missing: node .factory/factory.mjs settings --remote --repo <owner>/<repo>`.
- [ ] Tests pass; commit.

### Task 4: one place for every setting (batch C)

**Files:** create `src/settings/catalog.ts`, `src/cli/settings.ts`, `docs/settings.md` (generated); modify `src/cli/main.ts`, `src/cli/subcommands.ts`, `README.md` ("Configuration": two lines that point to it), `docs/onboarding.md` ("Fill in factory.yaml": one line), `docs/cli.md`; test `test/settings.test.ts`.

**Interfaces produced:**
- `interface Setting { path: string; group: 'Project' | 'Agent and sign-in' | 'Commands' | 'Risk and approvals' | 'Deploy' | 'AI review' | 'Your CI' | 'Jira' | 'Services' | 'Network' | 'Other'; what: string; default: string; required?: true; reinstall: boolean; example?: string }`; `SETTINGS: readonly Setting[]`; arrays of objects use `[]` (`tiers.rules[].paths`), maps use `<name>`.
- `settingsMarkdown(): string`
- `factory settings [--config p] [--all] [--markdown] [--remote --repo o/r]`

- [ ] Tests first: every leaf of `factoryConfigSchema` has exactly one catalog entry and no entry lacks a leaf (walk the zod schema; unwrap optional, default, prefault, pipe and transform); `docs/settings.md` equals `settingsMarkdown()`; `reinstall: true` for a path exactly when changing it changes `commandsFingerprint` or `signInFingerprint`, or the rendered workflow, checked over a table of one changed value per path.
- [ ] `docs/settings.md` holds: where settings live (one table: `factory.yaml`; repository secrets; environment secrets; labels; GitHub repository settings), a short copy-paste example for Node, Python, Go, Rust, Java and .NET, then one table per group (setting, what it does, default, re-install needed), then secrets, labels and repository settings with the exact `gh` command or the page to open.
- [ ] `factory settings` prints, per group, the settings present in `factory.yaml` with their values (`--all` adds the others with their defaults), then `Needs your attention` with the `validateConfigProblems` lines, a deploy command that is still the scaffold's TODO, and the names of the secrets and labels this config needs, each with its `gh` command. A value is printed as one line of JSON, control characters removed, at most 200 characters.
- [ ] `--remote` marks each needed secret, label, the deploy environment and "Allow GitHub Actions to create and approve pull requests" as `ok`, `missing` or `could not check (needs admin access)`, read with the caller's `gh` through the existing GitHub client. It reads only. Exit 1 when something required is missing or invalid, else 0.
- [ ] The agent may not call it: it is not added to the agent's allowed subcommands.
- [ ] Tests pass; commit.

### Task 5: proof and records (orchestrator)

- [ ] Independent Opus review of the whole branch against this plan; fixes by the builder.
- [ ] Full suite, typecheck, bundle, `check:third-party`, and the pipeline tests (`full-tests` label on the pull request).
- [ ] The probe again on a real runner from this branch, with `stack.tools` for Python, Java, Go, .NET: all five pass.
- [ ] Results in `acceptance/portability.md`; master plan, `docs/handoff.md` and `docs/status.md` updated.
- [ ] If the owner approves a private `factory-trial-python`: one ticket from label to merge with the CI agent.
