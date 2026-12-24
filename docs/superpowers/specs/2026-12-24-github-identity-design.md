# zforge's own name and logo on GitHub: design

Status: waiting for the owner's approval. The owner asked for it on 2026-12-24 ("yes lets rename github actions to zforge with a logo") and chose the logo (the anvil, `docs/images/zforge-logo.svg`) the same day. Nothing is built.

## Why

A person who opens a zforge pull request cannot tell that zforge did the work. The pull request and its comments are by `github-actions[bot]`, the commits by `zforge-bot` with no picture.

## Goal

- Pull requests, comments and reviews made by zforge show the name and logo of zforge. So do its commits.
- A project that cannot install a GitHub App still sees at once that zforge is at work.
- No approval, stale check or other gate gets weaker, and an open change goes on through the update.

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
| 5. Only a heading with the logo in each text | `github-actions[bot]`, then "zforge" as the first line | No setup and no risk |

Approach 5 is part of the design too: everybody gets it with the update, and it is all that a project without an App needs.

## Design

### 1. For everybody: the heading

The description of a pull request and every comment or review body zforge posts opens with a small logo and **zforge**. It comes after a leading `<!-- zforge:… -->` marker, because code finds comments by a marker at the start. One function in the CLI and one in the shell add it, before any hash of the body is taken. The picture is loaded from the public zenith-forge repository at the release's tag; without it the name still reads.

### 2. With an App: `zforge identity`

A person runs `zforge identity` in the project, signed in with `gh`:

1. It opens a local page with one button. GitHub shows the prepared form: name `zforge-<owner>` (they may change it, for example to `zforge` if it is free), private to that account, no webhook, and these repository rights: pull requests write, issues write, contents read.
2. The person presses "Create". The command receives the App's key and stores it as the repository secret `ZFORGE_APP_PRIVATE_KEY` through `gh secret set`, from memory to standard input. It never writes the key to disk and never prints it. The local page listens on 127.0.0.1 only and accepts one answer, with the random `state` it sent.
3. It opens the App's install page (the person chooses the repositories) and its settings page for the logo, with the path of the PNG.
4. It writes `github.app` to `zforge.yaml` and opens a pull request with the new workflow, as `zforge settings` does.

For a second repository of the same account, GitHub does not show the key again. `zforge identity --key-file <pem>` takes a new key made on the App's page; an organisation can instead store the secret once for all its repositories (`--org`).

```yaml
github:
  app:
    enabled: true
    slug: zforge-acme        # posts as zforge-acme[bot]
    clientId: Iv23li...
    botId: 123456789         # for the commit picture
```

`zforge check` says whether the secret, the App's installation and the name fit.

### 3. In the workflow

- After the trusted config step and before any repository code, the official action `actions/create-github-app-token` (pinned like the others) makes a token limited to this repository and the three rights. Only this step reads the key.
- The token is a second token, `ZFORGE_VOICE_TOKEN`. zforge's trusted code uses it to open and describe the pull request, to post comments and reviews, and to remove labels. Everything else stays on the workflow token: reads, pushes, the merge step, dispatches, resolving review threads. An edit of a comment uses the identity that wrote it.
- The agent never gets the voice token: it is removed from the agent's environment, as the deploy secrets are, and left out of `net_agent_names`. Today the agent's skills post summaries with `gh pr comment`. They will write the text to a file instead, and trusted code posts it, cut to a length, with every `<!--` made harmless so that it cannot pose as a zforge record.
- The token lasts an hour and a job with the AI reviewer up to 90 minutes. From 55 minutes after it was made, and when GitHub refuses it (401 or 403), zforge speaks with the workflow token. A comment is then by `github-actions[bot]`, with the heading. It never makes a new token in the step that runs the agent, because the key would have to be there.
- A missing key or a failed token never stops a change: one warning, then the workflow token.
- Commits: author `<slug>[bot]` with GitHub's address for it, which shows the logo; committer stays `zforge-bot <zforge-bot@zforge.invalid>`. zforge recognises its commits by the committer, so those checks do not change.

### 4. Who is trusted (the security part)

Today "zforge wrote this" means "the author is `github-actions[bot]`". This is read in:

| Place | What it decides |
|---|---|
| `src/github/client.ts` `revocations` (REVOKE_MARKER) | which approvals are stale |
| `src/ci/script.ts` `stamped_ids` | whether spec, plan or ticket changed since the approval |
| `src/review/post.ts`, `src/review/dismiss.ts` | which findings, reviews and answers are zforge's |
| `src/github/command.ts`, `src/cli/stage.ts`, `src/local/trusted-facts.ts` | who is not a person |
| `src/jira/report.ts`, `src/ci/script.ts` (Jira stop) | what was already said |
| `src/ci/script.ts` and `src/local/run.ts` (last commit of a local review) | that a CI agent's commit is not a member's |
| `src/status-app/change.ts`, `health.ts` | what the status card shows |
| the merge line of thread "Merge conflicting PRs in order" | its state comments |

All of them move to one function, `isZforge(login)`: true for `github-actions[bot]` and for `<slug>[bot]` of the `github.app` in the protected default branch's `zforge.yaml`. The shell gets the login as a checked literal of the render.

- **Both names stay trusted.** Records of open changes are by the old name, and the fallback posts under it. So trust gets no narrower than today, and wider only by an App whose key the client holds.
- **Forgetting a name is dangerous.** If the App's login were no longer trusted, its "approvals revoked" records would stop counting and a stale approval could count again. So switching off is `enabled: false`, which keeps the slug trusted, and `validate-config` refuses to change or remove a slug without `github.app.formerSlugs` naming the old one.
- **A renamed App** posts under a new login. The token step gives the App's real slug; when it differs from the setting, the run stops before the agent and says how to correct it.
- **No App can approve.** Any login that ends in `[bot]` is already refused as an approver, and this stays.

What the key could do in the wrong hands: post and edit comments, issues and pull request texts, and add or remove labels, as zforge, in the repositories where the App is installed. It cannot push, merge or approve. Without `network.mode`, the agent runs as the runner's own user with `sudo`, and code that breaks out could read any secret of its job from memory, this key too, as it could the model key today. The key does not expire, so the guide says: one App per client account, install it only where zforge runs, switch the network limit on, and how to replace the key.

### 5. What changes in behaviour

- **The client's CI starts at once when zforge opens a pull request**, without "Approve workflows to run". At that moment the branch holds only the spec evidence. Later pushes stay on the workflow token and wait for approval as today.
- Client workflows that react to comments, reviews or removed labels now also start for zforge's.
- zforge's own workflow ignores events of bots (`sender.type != 'Bot'`), so it cannot start itself.

### 6. What stays GitHub's

Merges by the merge step, deployments, pushes in the activity list and the Actions tab still show `github-actions[bot]`. Merging as the App would need the right to write code. It can be decided later on its own.

### 7. Update path

1. `zforge update` brings the heading. Without `github.app` nothing else changes.
2. `zforge identity` can run at any time later. Open changes go on: the next comment is by the new name, the old ones still count. A pull request keeps the author it was opened by.

## Tests

- Unit, first: `isZforge` in every place of the table, with the old name, the App, a stranger's App and a person; an old revocation still counts after the switch, and an App's one after `enabled: false`; the agent's environment has neither the key nor the token; markers in an agent's text do nothing; the switch to the workflow token at 55 minutes and after a 401, with no double comment; the workflow stays under 500 KB.
- `zforge identity` against a stand-in GitHub: the state check, the key never on disk or in the output, a cancelled form.
- On real GitHub, in the pastebin trial (never `zforge-trial-orders`): a change opened under the old name and finished under the new one; a new change from ticket to deploy; the name and logo in the timeline; a wrong key; a renamed App; the client's CI at opening. Not documented clearly enough to rely on, so seen first: that the manifest works without a webhook, and that the voice token can open a pull request with contents read.

## Order of work

1. After the merge line's pull request is in `main`: `isZforge` everywhere, with no change in behaviour.
2. The heading, and the agent's summaries through trusted code.
3. The voice token and the commit author.
4. `zforge identity`, `zforge check`, the guide and `security.md`.
5. The owner makes their App for the trial, then the real runs.
