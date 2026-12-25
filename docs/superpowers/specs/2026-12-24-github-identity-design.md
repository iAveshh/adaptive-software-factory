# zforge's own name and logo on GitHub: design

Status: approved by the owner on 2026-12-24. The owner asked for it on 2026-12-24 ("yes lets rename github actions to zforge with a logo") and chose the logo (the anvil, `docs/images/zforge-logo.svg`) the same day. Two independent reviews (Opus) found 12 and 6 points; this version answers them. Nothing is built.

## Why

A person who opens a zforge pull request cannot tell that zforge did the work. The pull request and its comments are by `github-actions[bot]`, the commits by `zforge-bot` with no picture.

## Goal

- Pull requests, comments and reviews made by zforge show the name and logo of zforge. So do its commits.
- A project that cannot install a GitHub App still sees at once that zforge is at work.
- No approval, stale check or other gate of zforge gets weaker, and an open change goes on through the update.

Not in scope: a hosted service, a Marketplace listing, a zforge name on merges, deployments and the Actions tab (see "What stays GitHub's").

## What GitHub allows

Read in GitHub's documentation on 2026-12-24.

- `github-actions[bot]` is the identity of the workflow's own token. Its name and picture cannot be changed.
- A GitHub App has its own name and logo, and a token made for it posts as `<app>[bot]`. The token lasts one hour. An App name is at most 34 characters and unique on GitHub, and cannot be another account's name.
- An App can be registered from a prepared form (the "manifest flow"): the person presses one button and GitHub hands the new App's key to the program that asked. The documented fields have no logo, so the logo is uploaded by hand (PNG, JPG or GIF under 1 MB, 200 by 200 pixels recommended).
- Events made with the workflow token start no workflow, except dispatches and, since 2026, a pull request's `opened`, `synchronize` and `reopened`, which wait for a person's "Approve workflows to run". Events made with an App's token start workflows at once.

## Approaches

| | What people see | Cost and risk |
|---|---|---|
| **1. An App per owner, used only to speak (chosen)** | zforge's name and logo on pull requests, comments, reviews and commits | One setup per GitHub account. One more secret, with narrow rights |
| 2. An App for everything, pushes and merges too | The same, and on pushes and merges | Every push starts workflows at once, the client's CI and zforge's own. The key could write code in every repository that has the App |
| 3. One public zforge App for all clients | The plain name `zforge` everywhere | Each client would need its private key, or a service of ours that hands out tokens. The project ruled out anything that passes through our systems |
| 4. A machine account with a personal token | Any free name and picture | Takes a paid seat in many organisations. GitHub does not mark it as a bot, so zforge would take its approvals for a person's. A long-lived token |
| 5. Only a line with the logo in each text | `github-actions[bot]`, with the logo and "zforge" in the text | No setup and no risk |

Approach 5 is part of the design too: everybody gets it with the update, and it is all that a project without an App needs.

## Design

### 1. For everybody: the zforge line

The description of a pull request opens with a small logo and **zforge**. Every comment and review body ends with the same line. It stands at the end there because several readers take the first lines by position (`src/review/post.ts`, `src/status-app/change.ts`), and bodies without the line, from before the update, must read the same. The line is added before a body's hash is taken. The picture is loaded from the public zenith-forge repository at the release's tag; without it the name still reads.

### 2. With an App: `zforge identity`

A person runs `zforge identity` in the project, signed in with `gh`:

1. It opens a local page with one button. GitHub shows the prepared form: name `zforge-<owner>` (they may change it, for example to `zforge` if it is free), private to that account, no webhook, and these repository rights: pull requests write, issues write, contents read.
2. The person presses "Create". The command receives the App's key and stores it as the repository secret `ZFORGE_GITHUB_APP_KEY` through `gh secret set`, from memory to standard input. It never writes the key to disk and never prints it, and drops the client secret and webhook secret that come with it. The local page listens on 127.0.0.1 only and accepts one answer, with the random `state` it sent.
3. It opens the App's install page (the person chooses the repositories) and its settings page for the logo, with the path of the PNG.
4. It writes `github.app` to `zforge.yaml` and opens a pull request with the new workflow, as `zforge settings` does.

For a second repository of the same account, GitHub does not show the key again. `zforge identity --key-file <pem>` takes a new key made on the App's page. An organisation can store the secret once for its repositories by hand; the command does not, because GitHub's own command would replace the list of repositories that may read it.

```yaml
github:
  app:
    enabled: true
    slug: zforge-acme        # posts as zforge-acme[bot]
    clientId: Iv23li...
    botId: 123456789         # how zforge knows the App again, also after a rename
```

**The App needs `network.mode: report` or `enforce`.** Only then do the building agent, the installs and the tests run under accounts of their own, which cannot read the trusted step's variables or use `sudo`. `validate-config` refuses `github.app` without it. New TypeScript and JavaScript projects start with `report`. A project that cannot switch it on (Copilot, tests that need Docker) keeps the zforge line only.

`zforge check` reports the secret and the bot user; the person's `gh` login cannot read the App's installation, so a missing installation is reported by the workflow's warning.

### 3. In the workflow

In the `run` job, after the trusted config step and before any repository code, the official action `actions/create-github-app-token` (pinned like the others) makes a token limited to this repository and the three rights. Only this step is given the key. The `deploy` job gets no key and no voice token, because the project's deploy command runs there as the trusted account. The token becomes a second token, `ZFORGE_GITHUB_VOICE_TOKEN`:

| Call | Token | If the voice token fails |
|---|---|---|
| open the pull request, while the branch holds evidence only | voice | workflow token |
| open the pull request when the branch already holds code | workflow | |
| comments, reviews and review comments | voice | workflow token |
| records that a gate reads: "approvals revoked" and the stamp of spec, plan and ticket | workflow, always | |
| edit the title, description or labels | workflow | |
| edit a comment | the token that wrote it | left as it is, with a warning |
| comments before the token exists (config step, `early`) | workflow | |
| everything in the `deploy` job | workflow | |
| reads, pushes, the merge step, dispatches, resolving threads | workflow | |

- **Reviews** go by the workflow token when a workflow of the project listens to `pull_request_review` or `pull_request_review_comment`: such a workflow runs the branch's code, and with the voice token it would start without a person's yes. The trusted step looks for this on the branch's tip before each review.
- **Failures.** Any failure falls back, not only a refusal. Every post carries its own hidden id. After an unclear failure (a timeout), zforge first looks for that id by the App's user id, takes over the number of the post it finds (a review's also into the record of posted reviews), and posts again only when there is none. The token lasts an hour and a job with the AI reviewer up to 90 minutes, so from 55 minutes on zforge uses the workflow token. It never makes a new token in the step that runs the agent, because the key would have to be there.
- A missing key or a failed token never stops a change: one warning, then the workflow token.
- **Secrecy.** The voice token is unset and redacted wherever `GH_TOKEN` is, and left out of `net_agent_names`. The AI reviewer and the second look run as the runner's own user, also with the network limit on. The token is taken out of their environment too, and they can run no code: their tools are reading, without `/proc`, and one zforge command. That is the same fence that protects the workflow token from them today.
- **The agent's own comments.** The skills for plan, build, verify, checkpoint and deploy post with `gh pr comment`. They will write one file, `say.md` in the agent's own `zforge-work` folder. After the agent has ended (`net_agent_end`) and before `work_close` deletes the folder, the trusted step copies it, refusing a link or anything but a small regular file, and posts it, also when the run failed. The deploy job does the same with the workflow token. The post starts with "Agent summary", is cut to a length, has secrets blanked, and every `<!--` and `@name` made harmless. `gh pr comment`, `gh pr edit` and `gh pr create` leave the agent's allowed commands.
- **Commits.** Only the author changes, at the `commit-tree` calls that use `BOT_NAME` (`src/ci/script.ts` and `src/cli/update.ts`): `<slug>[bot]` with GitHub's address for it, which shows the logo. The committer stays `zforge-bot <zforge-bot@zforge.invalid>`, and zforge recognises its commits by the committer. The agent's own commits (the `git config` lines) keep `github-actions[bot]` as committer and get the App as author; they must never get `zforge-bot`, which the stamp and forgery checks trust.

### 4. Who is trusted (the security part)

Today "zforge wrote this" means "the author is `github-actions[bot]`".

**Records a gate reads do not change.** They get a posting path of their own that knows only the workflow token (today `revoke_comment` and the stamp share `post_why` with ordinary comments, the exit trap included). `revocations` (`src/github/client.ts`), `stamped_ids` (`src/ci/script.ts`) and the merge line's state comments (`src/line/`) are written with the workflow token and are read from `github-actions[bot]` only. So a renamed, removed or stolen App cannot make a stale approval count. This also holds in local runs, which never see the App.

**Everything else** asks one function, `isZforge(author)`: true for `github-actions[bot]`, and for the numeric user id `github.app.botId` from the protected default branch. The id stays the same when the App is renamed.

| Place | What it decides |
|---|---|
| `src/review/post.ts` | which findings and reviews are zforge's (with the recorded ids and hashes, as today) |
| `src/review/dismiss.ts`, `src/github/command.ts` | who is not a person |
| `src/jira/report.ts`, the Jira stop in `src/ci/script.ts` | what was already said |
| `src/ci/script.ts` and `src/local/run.ts`, last commit of a local review | that a CI agent's commit is not a member's; the committer check stays |
| `src/status-app/change.ts`, `health.ts` | what the status card shows |

The clients read only the login of an author today; they will also read the numeric id, and an author without one is not zforge's App. The identity is a required argument of these readers, so a caller cannot forget it. `github.app` joins `commandsFingerprint`, so an old workflow with another App is noticed. Actors of pushes stay a separate check on `github-actions[bot]`, because pushes keep the workflow token. If `github.app` is removed, old App comments are only no longer recognised as zforge's: a finding may be posted again. `enabled: false` avoids that.

**No App can approve in zforge.** Any login that ends in `[bot]` is already refused as an approver.

**What the key could do in the wrong hands**, in every repository where the App is installed: post, edit and label as zforge, open and close pull requests (which starts the client's CI without a person's yes), and probably submit an approving review. zforge ignores that review; whether GitHub's own "required reviews" rule counts it is tested before release, and the guide says the result. It cannot push code or merge. The key does not expire. The guide says: one App per client account, install it only where zforge runs, and how to replace the key.

**What stays as it is today:** the agent holds the workflow token and could misuse it to post as `github-actions[bot]`. This design neither repairs nor widens that.

### 5. What changes in behaviour

- **The client's CI starts at once when zforge opens a pull request**, without "Approve workflows to run". The trusted step has checked that the branch then holds evidence only. Later pushes wait for approval as today.
- Client workflows that react to comments (`issue_comment`) now also start for zforge's. GitHub runs these from the default branch, not from the change.
- zforge's own workflow ignores events of bots, so it cannot start itself.

### 6. What stays GitHub's

Edits and labels, merges by the merge step, deployments and the comments of the deploy job, pushes in the activity list and the Actions tab still show `github-actions[bot]`. Merging as the App would need the right to write code. It can be decided later on its own.

### 7. Update path

1. `zforge update` brings the zforge line. Without `github.app` nothing else changes.
2. `zforge identity` can run at any time later. Open changes go on: the next comment is by the new name, the old ones still count. A pull request keeps the author it was opened by.

## Tests

- Unit, first: `isZforge` in every place of the table, with the old name, the App, a renamed App, a stranger's App and a person; a revocation is always posted with the workflow token and an App's copy of one counts for nothing; the agent's environment has neither the key nor the token; markers and names in an agent's text do nothing; the fallback at 55 minutes and after 401, 404, 422 and a timeout, with no double comment; every reader takes bodies with and without the zforge line; a branch with code is opened with the workflow token; the workflow stays under our 460,000 byte limit.
- `zforge identity` against a stand-in GitHub: the state check, the key never on disk or in the output, a cancelled form.
- On real GitHub, in the pastebin trial (never `zforge-trial-orders`): a change opened under the old name and finished under the new one; a new change from ticket to deploy; the name and logo in the timeline; a wrong key; a renamed App; the client's CI at opening; an approving review of the App against branch protection. Not documented clearly enough to rely on, so seen first: that the manifest works without a webhook, and that the voice token can open a pull request with contents read.

## Order of work

1. After the merge line's pull request is in `main`: the author's id in the clients and `isZforge` everywhere, with no change in behaviour.
2. The zforge line, and the agent's summaries through trusted code.
3. The voice token and the commit author.
4. `zforge identity`, `zforge check`, the guide and `security.md`.
5. The owner makes their App for the trial, then the real runs.
