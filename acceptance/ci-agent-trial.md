# CI agent trial: the rows of `workflow-gaps.md` that need an agent in GitHub Actions

Repository: `factory-trial-pastebin` (it has the API key secret, branch protection and lint). Model: `claude-sonnet-5-5` (the owner chose it on 2026-12-18). Results go in `workflow-gaps.md`; a result is recorded only if observed.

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

The owner lifted the stop at 12 USD on 2026-12-19 ("can spend more on api"); the ceiling stays the 40 USD set earlier for API runs. A run that fails before its cost is recorded is not in the total.

Recorded API spend of earlier trials: about 1 USD (failed runs not included).

## What the owner does

- Allows the review rule to be lifted for the install pull request and for the two or three changes made on the default branch during the trial.
- Allows "dismiss stale approvals" to be switched on for ticket B, and back off afterwards.
- Approves ticket B's pull request on GitHub (the factory's bot opens it, so the owner can).

Afterwards: `agents: []` again, the protection as before, and the secret deleted unless the owner keeps it.

## Result, 2026-12-19

| Ticket | Pull request | Outcome | Recorded cost |
|---|---|---|---|
| A, issue 56 | 57 | spec to merge, with a revise, a changed ticket, a fix from a review, a deploy and a fix after it | 2.21 USD |
| B, issue 58, high tier | 60 | two approvals needed with "dismiss stale approvals" on (WGF-1), then deployed and merged | 1.02 USD |
| C, issue 62 | 63 | a flaky test, an AI review pause, an update after verification, a conflict, two runs queued, deployed and merged | 1.78 USD |
| D, issue 66 | 68 | the browser screenshot, the override label, deployed and merged | 1.34 USD |

Together 6.35 USD recorded on Sonnet 5.5, against an estimate of 6 to 10. Runs that failed before their cost was recorded (the first night's lost connections, one undone run) are not in it; they are estimated at 0.35 USD. The figures come from `cost.json` on the branches, not from the provider's bill.

What the trial found and what was fixed is at the top of `docs/superpowers/plans/2026-12-13-close-decisions-and-real-system-checks.md`. Not seen: WGA-8, WGB-3, WGB-9, WGB-10, WGC-3 and WGC-14, the fork case of WGA-1, and a triage-only member (WGB-6).
