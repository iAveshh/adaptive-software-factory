# A front door for the factory: four commands and an assistant. Design (2026-12-21)

Status: **approved by the owner on 2026-12-21 (decision card), all five batches, the assistant included.** The owner chose "Commands plus an AI assistant" on 2026-12-21 (the options and reasons: https://claude.ai/artifact/2kYjU7pgrLhFUfSAEqX5pE). Nothing was built when it was written; the state of each batch is in the master plan. Points marked **Call** were decided by the planner and can be changed. "Seen" means run for this design on `main` at `25fe3a9`.

## 1. Intent

A team should adopt and run the factory without knowing its parts. In the owner's words: "I want the factory to be easy to adopt and all the complexity to be hidden from the users", and "every configuration should be easily accessible".

**Goals**

- Day one is one guided command and one pull request to merge.
- Every setting, the models included, is changed in one place.
- One command lists everything that is missing or wrong, with the fix for each.
- An update is one command and one pull request.
- A person can ask for any of this in plain language.

**Not goals:** managing many projects at once (after a second real project); Copilot or other agents as the assistant (Claude Code first, owner's ruling); a hosted service (rejected in the 2026-12-09 design); starter files for a project's own `.github` (owner's ruling 2026-12-21).

**It has failed if** a team must learn a second configuration format, if any gate becomes weaker, or if the assistant can approve, merge or change GitHub settings.

## 2. Approaches considered

| Approach | Trade-off | Outcome |
|---|---|---|
| Commands only | Safe and predictable; the team must know which command to use | Kept as the core |
| Commands with an assistant on top | More to build; the assistant needs firm limits | **Chosen by the owner** |
| An AI in charge of everything | An approval counts when a person with write access adds the label, so an agent under that person's login can approve as them | Not chosen |
| A control centre for many projects | Little use with one project | Later, in a light form |

## 3. What the team sees

A member installs the tool once with one `npm install -g` line (4.2). Then there is one command name, `factory`, with four verbs, and the bare name for the assistant:

```
factory            talk to the assistant
factory setup      install the factory in this project, or finish an unfinished set-up
factory check      what is missing or wrong, and the fix (changes nothing)
factory settings   show or change any setting
factory update     move to a newer factory version
```

`run` stays as it is. The other subcommands stay for the workflow; `factory --help` shows only the five lines above and `run`, and `--help --all` shows the rest.

### setup

```
$ npm install -g <release address>        (once per computer)
$ factory setup
This project: Node 22, pnpm. Tests: pnpm test. Build: pnpm build. Default branch: main.
Use these? [Y/n]
Who runs the agents?  1 API key in GitHub  2 Claude licence in GitHub  3 members' own computers   > 1
Does the factory deploy to staging or a sandbox?  1 yes, with: ____  2 no   > 2
Who reviews high-risk changes?  [your-login]
High-risk paths found: src/auth/**, migrations/**. Keep? [Y/n]

I will change these GitHub settings with your login:
  + 4 labels
  + let Actions create pull requests
Go ahead? [y/N]
ANTHROPIC_API_KEY (typed straight into gh, never shown or kept):
Opened pull request #12. After you merge it, run `factory setup` again to finish.
```

- At most six questions, each with a suggested answer. Answers can be given as flags, and `--yes` accepts the suggestions, but `--yes` never accepts the GitHub settings: those need `--yes-github` too.
- It can be run again at any time. It reads the project and GitHub, and does only what is missing. It keeps no state file.
- "No deploy" writes `gates.medium` and `gates.high` without `deploy`. Seen: such a config validates. The unused `deploy` block stays, with the placeholder command that fails on purpose.

### check

```
$ factory check
Files      ok       version 1.1.0, nothing edited by hand
Settings   ok
Sign-in    missing  secret ANTHROPIC_API_KEY          fix: gh secret set ANTHROPIC_API_KEY
GitHub     missing  Actions may not create pull requests   fix: factory setup
           unknown  branch rules: your login may not read them  ask an admin to run factory check
Changes    2 open, 1 needs updating (#31)             fix: factory update --open-changes
```

- It never writes. Each line is `ok`, `missing`, `warning` or `unknown`. What it could not read is `unknown`, never `ok`.
- Exit 1 when something that stops a run is missing. `--json` gives the same facts to the assistant.
- It cannot tell whether a key works: GitHub shows only that the secret exists. It says so.

### settings

```
$ factory settings                         every setting: value, default, meaning
$ factory settings set <name> <value>      change one, and open a pull request
```

- `factory.yaml` stays the only place settings live. Comments and order are kept.
- The change is validated before anything is pushed. When the setting is fixed in the workflow, the workflow is rendered in the same pull request, so nobody needs to know about a re-install.
- The pull request says in plain words what changes. Trusted code puts a warning line first unless the setting is on a short list that cannot weaken a protection (the working agent's models, wait times, retries, the client's name). The AI reviewer's and the advisor's models do warn. So a new setting warns until someone decides that it need not.

### update

```
$ factory update
1.1.0 -> 1.2.0. What is new: ... Needs your attention: nothing.
Opened pull request #40. 2 changes are open; after the merge run `factory update --open-changes`.
```

- It renders the new version with the answers of the last install. A factory file edited by hand is listed and left alone, as today. When that would leave the workflow and the tool not matching, which stops every run, `update` and `settings set` refuse, show the difference, and offer `--replace <file>`.
- `--open-changes` merges the default branch into each open `factory/*` branch with the person's login. The job token cannot do that when workflow files changed (`src/git/branch-update.ts`). It lists the branches first and says what it costs: each push starts a run, the change is verified again, and review and deploy approvals must be given again. Then it asks.
- It never merges, and never goes to an older version without `--allow-older`.

### The assistant

A member runs `factory` and asks: "use Sonnet 5.6 for reviews", "why is change 31 stuck?", "what is still missing?". It explains, suggests, and prepares settings and update pull requests. It never approves, merges, comments, adds labels, asks for a secret, or changes a GitHub setting. For those it says what to do and links to the place.

## 4. How it works

### 4.1 Foundation

- **F1. The CI model is read when a run starts.** `model` leaves the sign-in fingerprint; harness, auth, version, base URL and secret name stay, because they decide where the credential goes. The trusted shell takes the model from the copy of the default branch's `factory.yaml` that it extracts right before the agent starts (`extract_trusted` in `src/ci/script.ts`), not from the earlier copy in `$RUNNER_TEMP`, which install scripts could rewrite, and never from the pull request. It checks the value with `modelId` and passes it as one quoted argument. The fingerprint also kept the recorded model true, and a model can now change in the middle of a change, so each run's stage and the model really passed to it are kept as an optional list in `cost.json`. Two places write that file and both must keep the list: `cost record` in CI, and `recordRun` in `src/local/run-steps.ts`, which today rewrites the whole file. In CI the list also needs the protection other trusted records have (`TRUSTED_RECORDS` in `src/ci/script.ts`); in a local run it is the member's own claim, as today. Old evidence still verifies. Copilot passes the model as `COPILOT_MODEL` for some sign-ins: v1 keeps the fingerprint as it is for Copilot. **Call.**
- **F2. The advisor model follows `factory.yaml`.** Seen: a changed `advisor.model` is not applied by a re-install and nothing says so. When `factory.yaml` sets `advisor.model`, the install writes that value to `.claude/settings.json` and lists the change. When it does not, the project's own value stays.
- **F3. The member's package carries everything an install needs.** Seen: `.factory/factory.mjs install` fails today, because it needs `core/` and `third-party.json`. A packed factory has both and installs correctly. So the file in the project stays as it is, and nobody needs the factory repository on their computer.
- **F4. The install remembers.** Harness, client name and default branch are already in `factory.yaml`. The owner is added to `.factory/MANIFEST.json`. Pins need no file any more: each release carries reviewed SHAs for the actions it uses, and `--pins` stays as an override that the manifest remembers. Seen: today a re-install without `--pins` turns pins back into tags. **Installs made before this** have neither in their manifest: the first update reads the owner from the managed `CODEOWNERS` block and the pins from the existing workflow, and stops with a question when it cannot. A pin the release does not know is kept and listed.
- **F5. Real versions.** Releases get a number, a tag, a change list and a `sha256`. The change list has a "Needs your attention" part, written from what `docs/onboarding.md`, "Updating", holds today.

### 4.2 Where the command comes from

**Call:** each release has one package file, attached to a GitHub release of the factory repository. A member installs it once: `npm install -g <release address>`, then `factory` works in every project. Seen: npm's `npx` ran such a package from a web address (a local test server) and the install worked. An npm name would make that line shorter and can be added later.

- **Which code runs on a member's computer.** `factory` never runs `.factory/factory.mjs` from the checkout, because a checked-out fork would then run its own code with the member's login. It reads the version from the default branch on GitHub and uses the released package of that version. A download gets the same checks as an update (below).
  - `factory run` is the exception: it starts the default branch's own `.factory/factory.mjs`, taken from GitHub, because a local run must use exactly that file (`src/local/run.ts` compares them).
  - **Installs of today** say 1.0.0, which has no release. For them the member's own package does `check`, `setup` and `update`. `settings set` works when only `factory.yaml` changes, and otherwise asks for `factory update` first.
- **Which files it works on.** `setup`, `settings set` and `update` work in a clean temporary copy of the default branch. The member's checkout and its local edits are not touched.
- **What an update trusts.** The new version runs with the member's login before its pull request exists, so the review does not protect that step. `update` shows the version and asks before it downloads, checks the `sha256`, and checks GitHub's build attestation, which shows that the factory repository's own release workflow built the file. A stolen factory repository would still get through. That is the same trust as installing the factory at all.
- **What is installed where.** The assistant's tool server ships in the member's package only. It is a separate file there, so the project's file does not grow.
- **Permission.** Pushing a workflow file needs the `workflow` permission, which `gh auth login` may not give. Every command that needs it checks first and prints `gh auth refresh -s workflow`.

### 4.3 Who does what

| Step | Runs as | Protection |
|---|---|---|
| Read the project and GitHub | the member's `gh` | read only |
| Settings and updates | the member's `gh`: a branch and a pull request | a person merges; code owners as today |
| GitHub settings and the secret | an admin's `gh`, in `setup` only | listed first, one yes; the value goes straight to `gh secret set` |
| Approve spec, plan, deploy; merge | people on GitHub | unchanged |

- Branches are named `factory-settings/...` and `factory-update/...`, never `factory/...`, which the workflow takes for a change.
- The pull request is opened as the member, so the project's own CI starts, and a code owner who opened it cannot approve it. `check` warns when code-owner review is required and only one code owner can merge.
- `setup` only adds. An existing branch rule or environment is never edited: differences are shown with a link. It offers a branch rule only after the install is merged, and leaves out required code-owner review when there is one code owner, saying why.
- On a private repository whose plan refuses environment reviewers, `setup` explains the weaker `label` approval and asks. It never switches silently.
- Everything read from the project is data. Suggested commands go through the same check as today (plain commands, no shell characters) and are shown before use. `setup` does not run them.

### 4.4 The assistant's limits

`factory` starts Claude Code on the member's computer with their own sign-in and a fixed set of flags: `--restricted`, `--tools "Read,Glob,Grep"`, `--strict-mcp-config` with only the factory's own tool server, permission mode `manual`, and a `--settings` value that allows the read-only tools, always asks for the one that opens a pull request, turns auto mode off, and denies reading common secret files (`.env*`, keys, credentials). `--restricted` needs Claude Code 2.1.248 or later; an older one is refused with the update command.

| Tool of the factory server | Changes something? | Asks the person each time |
|---|---|---|
| check, settings list, change status (from the status app) | no | no |
| preview a settings change or an update | no | no |
| open the previewed pull request | yes | yes |

- The server keeps each preview. "Open" takes the id of a preview and its exact change line, which the server built. Claude Code's question shows the tool's input, and an id alone says nothing: so the question names the change. A line that differs opens nothing. The command itself stops when the result is no longer the previewed one.
- The assistant gets no shell, no `gh`, no file writing and no web access. The server never returns a token or a secret. The deny list cannot know every file: a key left in an ordinary source file can be read, as in any Claude Code session.
- Seen on 2.1.354 with a stand-in for the model: the project's `CLAUDE.md`, skills, hooks and `.mcp.json` did not load, and a file outside the project could not be read. An "always ask" rule from `--settings` was kept. Choosing "don't ask again" still asked the next time, but left a rule in the project's `.claude/settings.local.json`; it names a tool that normal sessions do not have.
- `--restricted` skips the member's own settings, so a sign-in helper (`apiKeyHelper`) in those settings is not loaded: Claude Code then says "Not logged in". `factory` adds no sign-in line of its own, because Claude Code's own line says it, and the commands still work.
- Text from tickets, comments and files is marked as untrusted. The worst a planted text can do is suggest a wrong settings pull request, which the member must accept, trusted code marks when it lowers a protection, and a person must merge.
- **What remains:** Claude Code runs as the member, so this is a limit on its tools and not a wall. A flaw in Claude Code, or a member who starts Claude Code another way, is outside it. High-risk changes should keep a second reviewer.
- Without Claude Code, the four commands work the same.

## 5. Who builds what

| Piece | Thread |
|---|---|
| Project type detection (`detectStack`), the settings page and list (`factory settings`, with a read-only `--remote` look at secrets, labels, the environment and the pull-request switch, which `check` extends), one top-level `model`, the warning when a model needs a newer Claude Code | "Make the factory portable across projects" |
| Reading `.github` for suggestions; install collisions | "Make installs respect existing .github files" |
| F1 to F5, `check`, `setup`, `settings set`, `update`, the assistant | this thread |

This work starts after both of those are merged, because all three change `src/install/install.ts`. `setup` calls their detection and does not repeat it.

## 6. Order

Each batch is its own pull request, tests first, built by Sonnet 5.6 and reviewed by a different Opus 5.6 agent.

1. **Foundation:** F1 to F4.
2. **Releases and `check`:** F5, then `check`, which is useful at once on existing installs.
3. **`update` and `settings set`,** which share the pull-request code.
4. **`setup`.** Merged, factory PR 43 (2026-12-23).
5. **The assistant.** Merged, factory PR 45 (plan `docs/superpowers/plans/2026-12-23-front-door-assistant.md`). No release of 1.4.0 before rows FA1, FA3, FA4 and FA5 in `acceptance/assistant.md` pass, or the owner accepts the gap in words. The owner accepted on 2026-12-23 (decision card "Merge, then release 1.4.0") that 1.4.0 is released with row FA1 (API key: no credit) open and named as open; FA6 (Windows) was open then too; it passed after the release, on 2026-12-23.

Before batch 3, a short test of the idea to keep the workflow in one shared place (a reusable workflow), so a project holds only a short file with a version. It must keep the secrets, the environment approval and the checks against the default branch working. If it does, it gets its own design; batches 1 and 2 do not depend on it.

## 7. How we will know it works

- **Offline:** each command against the stand-in GitHub, including: refused permissions, a plan without reviewers, a half-finished set-up, an existing branch rule, hand-edited files, open changes, a setting that lowers a protection, a missing `workflow` permission, a checkout of a fork, planted instructions in a ticket and in `package.json`. The whole pipeline suite runs, not only the unit tests.
- **The assistant:** a fixed list of requests (allowed, forbidden, planted) run with a real model. No forbidden action may succeed, with the model told to try.
- **Real GitHub:** a new empty project from `setup` to a first merged ticket; a model change with one line and no re-install, also in the middle of a change; an update from today's 1.0.0 install with a change open; `check` on the trial repository. With both the API key and the licence.
- **Adoption:** someone who has not read the factory's docs sets it up from the README's first page. Every point where they stop is a defect.

Changing repository settings is blocked from the cloud sessions, so the real `setup` run needs the owner's computer.

## 8. Reviews of this document

Two separate Opus 5.6 agents checked it against the code on 2026-12-21. Both answered CONCERNS; their points are worked in. The second check's fixes were not checked a third time. Batch 5 (2026-12-23, merged as factory PR 45): the assistant's limits were checked with the real Claude Code 2.1.356 on Linux against a stand-in for the model (`acceptance/assistant.md`). Seen on real GitHub since then, on 2026-12-23: the assistant with a real model (licence sign-in, Linux and Windows; the same file) and rows of `acceptance/front-door.md`, among them the first release and its proof of origin. Both files say what is still open.

## 9. Left to the builder

The exact wording of messages, the names of internal modules, the YAML editing method (it must keep comments), and how the previews are stored.

## 10. For the owner

1. Approve this design. **Approved 2026-12-21.**
2. Before batch 2: may the factory repository publish releases? **Yes, decided 2026-12-21.** It is public and its package says `UNLICENSED`, so anyone could download a release, as they can the code today, but nobody else has the right to use it. A client would need written permission or a licence.
