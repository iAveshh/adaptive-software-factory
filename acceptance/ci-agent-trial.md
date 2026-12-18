# CI agent trial: the rows of `workflow-gaps.md` that need an agent in GitHub Actions

Repository: `factory-trial-pastebin` (it has the API key secret, branch protection and lint). Model: `claude-haiku-5-5`. Results go in `workflow-gaps.md`; a result is recorded only if observed.

## Tickets

| Ticket | What it covers | Agent stages |
|---|---|---|
| A, medium | the whole path in CI with the AI review; `/factory revise`, a ticket edited after the spec, an update merge while the plan waits, `/factory fix` from a review, `/factory update` after verification, the deploy, a fix after the deploy (the comment on an older deploy), re-labelling the delivered ticket. Rows WGA-1 to 5, 9, 10; WGB-1, 4, 5, 6, 8, 10; WGC-6, 8, 12 | about 18 |
| B, high tier | WGF-1: "dismiss stale approvals" switched on, a reviewer approves, and the deploy job's own evidence push follows | about 10 |
| C, small | a factory re-install on the default branch while the change is open, a merge conflict, a new dependency, a test that fails once. Rows WGC-5, 7, 15, 16; WGA-7 | about 7 |

Not covered: WGA-8 (a red default branch), WGB-3 (the cap on redrafts), WGB-7, WGB-9, WGC-3, WGC-14.

## Cost estimate

About 35 agent stages. Measured per recorded stage in this repository: Haiku in CI 0.012 to 0.024 USD (issues 15 and 9), Sonnet 5.5 locally 0.17 to 0.28 USD (issues 47, 48, 42).

- Haiku: 0.4 to 0.8 USD at the measured rates. Those tickets ran before the AI review and the documentation standard, so plan for 1 to 2.50 USD.
- Sonnet 5.5: 6 to 10 USD for the same tickets.

Stop and ask at 5 USD recorded. This is checked between stages: the factory's own limit is 10 USD for one agent run, and a run that fails before its cost is recorded is not in the total.

Recorded API spend of earlier trials: about 1 USD (failed runs not included).

## What the owner does

- Allows the review rule to be lifted for the install pull request and for the two or three changes made on the default branch during the trial.
- Allows "dismiss stale approvals" to be switched on for ticket B, and back off afterwards.
- Approves ticket B's pull request on GitHub (the factory's bot opens it, so the owner can).

Afterwards: `agents: []` again, the protection as before, and the secret deleted unless the owner keeps it.
