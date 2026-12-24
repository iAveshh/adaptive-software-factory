# Work with zforge every day

This page shows how to ask for a change, approve it, correct it and see what waits for you.

## Write a good ticket

A ticket is a GitHub issue. Use the **Zforge change** form, or write free text.

1. Say what is wrong or missing, and for whom.
2. Say what should be true when it is done.
3. List acceptance criteria as a numbered list, one testable statement per line. They are checked one by one later.
4. Say what the change must not do.
5. Add the label `zforge`. You need write access.

Several people can work on different changes at once; each has its own branch, evidence and run queue.

Keep one ticket to one change. If you edit the title or description after the spec, you must approve the spec again. For tickets from Jira, see [Jira](guides/jira.md).

## Approve, or ask for changes

zforge opens a pull request and comments when it waits for you.

| It waits for | You do |
|---|---|
| Spec approval | add `zforge:spec-approved` to the pull request |
| Plan approval (medium and high risk) | add `zforge:plan-approved` |
| High risk | a reviewer named in `zforge.yaml` approves the pull request, then someone comments `/zforge` |
| Deploy, if you set one up | approve the run in Actions, or add `zforge:deploy-approved`, as your setup says |
| Merge | Read the diff. If GitHub asks for a review, approve the pull request. If the change was deployed, approve after the deploy: the deploy adds a commit that can dismiss an earlier approval. Then merge. |

Any person with write access can approve a spec or plan. With `approvals.reviewersOnly: true` in `zforge.yaml`, only the people in `reviewers` can. Another person's label then gets a comment and does not count: a reviewer who agrees removes it and adds it again. Turning it on, or taking somebody off `reviewers`, also applies to open changes: a reviewer removes and adds both labels again.

A reviewer's approval counts only for the code it was given on. After new code, the reviewer approves again.

Labels on the issue do nothing. Labels from a bot, or from a person without write access, do not count.

To change a spec or plan, comment `/zforge revise` with what you want. You can also edit the file on the branch. Its approval then no longer counts, so add the label again. zforge compares the time of the label with the time the file last changed. It uses the trusted persisted commit date: a date zforge sets itself when it saves the file.

The spec and plan comments quote "Open questions". Answer them in a comment, then comment `/zforge revise`. Or approve, if they can stay open.

## Commands on the pull request

Write the command on the first line of a new comment. You need write, maintain or admin access.

| Comment | What happens |
|---|---|
| `/zforge` | runs the current stage again, and resumes a paused AI review |
| `/zforge revise <what to change>` | redrafts the spec or plan that waits for approval, at most 3 times each |
| `/zforge fix <what to fix>` | one fix run after verification, for your text, unresolved review threads and requests for changes |
| `/zforge update` | merges the default branch into the change now; the code is then verified again |
| `/decide <id> <answer>` | answers a question of the AI reviewer |
| `/dismiss <id> <reason>` | closes one finding of the AI reviewer that is a false alarm |

Details that matter:

- `/zforge revise` works on the spec only before a plan exists, and on the plan only before the build.
- `/zforge fix` needs verified code. The text after it is optional if you left review comments.
- Do not edit a `/zforge revise`, `/zforge fix` or `/decide` comment. Write a new one.
- Each `revise`, `fix` or `update` runs once. If its run fails, comment it again.
- For a change built on a member's computer (label `zforge:local`), that member runs `zforge run <id>` after your comment.

## When the AI reviewer asks for a decision

With Claude Code, an AI reviewer checks each verified change. When it cannot judge something, it posts `DECISION NEEDED` with an id. The review cannot pass until a person answers.

- Reply in that thread with `/decide <answer>`.
- Or write a new comment: `/decide <id> <answer>`.

A plain reply is not recorded. To stop one finding, write `/dismiss <id> <reason>` as a new comment, not as a thread reply. A dismissal cannot be undone. More: [AI review](guides/ai-review.md).

## Big features in several pull requests

1. Create one parent issue for the feature.
2. Add one GitHub sub-issue per part, in the order they should land.
3. Where a part needs another one first, mark it "blocked by" that issue.
4. Label one part `zforge` at a time. Never label the parent.

Each part is one change and one pull request. The agent reads the parent and the merged parts. A blocked part stops with a comment; when the blocker is closed, remove the label and add it again. Sub-issues in other repositories are not read.

## What the pull request description holds

First comes a block of facts that zforge measures itself: the issue it closes, size, tests, risk tier and evidence. The agent cannot write it. A change over 400 changed lines gets a warning to split it.

Then comes the agent's text: **Why**, **What changed**, **How verified**, **Risk and rollback**, and **Out of scope**. "How verified" has one line per acceptance criterion. Those lines are the agent's claims, so check them.

## Change a setting

1. Run `zforge settings` to see your settings.
2. Run `zforge settings set <name> <value>`. It opens a pull request with `zforge.yaml`.
3. Read the old and new values, then merge the pull request.

The pull request can start with `This can lower a protection`. zforge leaves that line out only for settings it knows cannot weaken anything. So you may see it for a harmless change too.

To move to a newer zforge version, run `zforge update`. After you merge it, run `zforge update --open-changes` for open changes. See [update zforge](guides/updating.md).

## Stop or retry a change

- **Retry a stage:** comment `/zforge`. Before there is a pull request, remove the label `zforge` and add it again.
- **Stop a change:** close its pull request. If a run is going, cancel it in the Actions tab.
- **Take it up again:** reopen the pull request and comment `/zforge`.
- **After a merge:** open a new ticket. Labelling the old one again does not run it.

## See what is waiting

- zforge assigns the pull request to the people who asked, and mentions them when it waits.
- Run `zforge` and ask, for example `why is change 31 stuck?`. See [the assistant](guides/assistant.md).
- Run `zforge check` to count open changes and find outdated ones.
- Use the [status app](status-app.md) to see changes as cards in a chat app.

## See also

- [How it works](how-it-works.md)
- [Troubleshooting](troubleshooting.md)
- [AI review](guides/ai-review.md)
- [Deploy](guides/deploy.md)
