# Acceptance: any project by configuration alone

Status: **all rows seen, 2026-12-21 to 22.** The language rows ran on GitHub's `ubuntu-latest` runner without an agent; the full ticket (P-9) ran on the private repository `iAveshh/factory-trial-python`.

Purpose: show that the factory works on a project that is not Node by changing `factory.yaml` alone. No agent ran in rows P-1 to P-8, P-10 and P-11, so they cost runner minutes only.

How: a throwaway workflow on the trial repository's branch `claude/project-thread-tqs4bu` made one small project for each language, ran `factory install` on it, and used the commands the installer wrote. It then ran the rendered `deps` step and the trusted `run-tests`, as the factory does. The runs are 50896003640 (before the change), 50911764619 and 50924173721 (after), and 50932543389 (rows P-10 and P-11).

| Row | What | Before | After |
| --- | --- | --- | --- |
| P-1 | Python, `requirements.txt` | Fail: the tests did not find the installed packages | **Pass** |
| P-2 | Python, `pyproject.toml` with a `src/` folder | not run | **Pass** |
| P-3 | Python with uv; Python with Poetry | not run | **Pass** (first try failed: the runner has neither tool; the installer now writes `pipx run ...`) |
| P-4 | Go | Fail: `run-tests` crashed on the read-only module folder | **Pass** |
| P-5 | Rust | Fail: `cargo` was not on the PATH | **Pass** |
| P-6 | Java with Maven; .NET | Pass | **Pass** |
| P-7 | The real rendered steps with `stack.tools` for Python 3.12, Java 21, Go 1.24, .NET 9.0 and Node 24 in one project: `setup-*`, `stack-tools`, `config`, `harness-setup`, `deps`, then the trusted tests | not possible | **Pass**. Each declared version was used, except that `dotnet` prints the newest SDK on the runner (11.0.101); the tests for net9.0 passed |
| P-8 | The agent program is found on the trusted PATH and starts with the project's PATH | not possible | **Pass** for `claude` 2.1.354 and `copilot` 1.0.129 (`--version` only) |
| P-9 | A real ticket, from label to merge, on a Python project (`src/` layout, `pyproject.toml`, Python 3.13 through `stack.tools`, `model: claude-sonnet-5-6`) | not run | **Pass** 2026-12-22. Issue 2, pull request 3: spec, plan, build, verify, AI review (2 rounds; one low finding, fixed), deploy step and merge. 52 tests pass. 2.29 USD (`cost.json`). See below |
| P-10 | Node with yarn 4 (the `packageManager` field) | not run | **Pass** (run 50932543389) |
| P-11 | After the install step no files were left that git does not know: pip editable, uv, Poetry, yarn 4 and .NET projects with a normal `.gitignore` | not run | **Pass** (run 50932543389) |

Not supported yet: Ruby. The runner has no Bundler and `stack.tools` has no Ruby. The installer says so.

Not tested on a runner: Gradle, PHP, pnpm, a deploy of a project that is not Node, macOS and Windows runners, self-hosted runners.

## The Python ticket (P-9)

- **What was set by hand** after `factory install`: the install command, the formatter, the deploy command, label approval and a reviewer. The language, the test command and the Python version were found by the installer.
- **Found and fixed:** the installer wrote `pip install -e .` although pytest was only in the `dev` extra, and gave no warning; the tests could not have started. It now finds the extra and writes `pip install -e ".[dev]"`.
- **The one `model` line worked:** the rendered workflow started the CI agent and the reviewer with `claude-sonnet-5-6`.
- **The approvals** were added by Claude for this one ticket with the owner's permission (2026-12-22), after it read the spec, the plan and the change and ran the result.
- **The deploy command only starts the tool.** The deploy job installed and tested the project first; no egg-info or cache file stopped it, because `.gitignore` covers them.
