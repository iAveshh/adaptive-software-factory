# Only reviewers approve specs and plans (a switch, off by default)

## Why

Any person with write access can approve a spec or a plan, also for their own ticket. The owner wants that to stay the
default, so that developers are independent, and wants a team to be able to turn on "only the owner approves".

## Decision

One new setting in `zforge.yaml`:

```yaml
approvals:
  reviewersOnly: true   # default false
```

- `false` (default, also when the block is missing): nothing changes.
- `true`: the labels `zforge:spec-approved` and `zforge:plan-approved` count only when a login listed in `reviewers`
  added them. The present checks stay on top: not a bot, and write, maintain or admin access at the time of the run.
- `reviewers` is the list that already names who approves a high-risk change, so there is no second list to keep.
- `true` with an empty `reviewers` list is a config error: nobody could approve anything.

## What it does not do

- It does not cover the deploy approval. That has its own setting (`deploy.approval`); with `environment`, the required
  reviewers of the GitHub environment decide.
- It does not stop a reviewer from approving their own ticket.
- It does not decide who merges the pull request, or who may use `/zforge` commands. Neither approves a gate.

## A label from somebody else

The label stays on the pull request but does not count, so a reviewer who agrees has to remove it and add it again.
Without a word from zforge that looks broken. zforge therefore posts one comment per such label event: who added it, that
it does not count, who can approve, and that a reviewer removes the label and adds it again. Logins are written without `@`.

Every text that says who approves a spec or plan names the reviewers when the switch is on.

## Approaches considered

1. **A switch that uses `reviewers`** (chosen): one word to change, one list.
2. A separate `approvers` list: more exact, but a second list that drifts from the first.
3. Only repository admins: no list, but in a company the admins are often not the product owner, and the reader of
   `zforge.yaml` cannot see who approves.

## Trust

The switch and the list are read from the default branch's `zforge.yaml` (as `reviewers` is today), so a pull request
cannot lift the rule for itself. A lookup that fails means "not an approver".
