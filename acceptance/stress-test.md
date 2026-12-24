# Stress test: what each wave teaches

A bigger test than the team trial: 80 tickets in 5 waves on `iAveshh/zforge-trial-orders`, an order desk with a TypeScript app, Postgres and a small Python service. Every agent runs on Haiku 5.5 on a Claude licence. Claude plays the runner, the approver and the product owner. Hidden tests, which the agents never see, check each merged ticket.

The owner's ruling of 2026-12-24: run all waves first, write down what each one teaches, and decide on the repairs together after the last wave. Only a gap that stops a wave is brought to the owner before that. So the rows below say what was seen, not what will be built.

Costs are zforge's own estimates at API prices.

## Wave 1: ten small tickets (2026-12-24)

All 10 merged, 24 of 24 hidden tests pass on the main branch. 100 recorded agent runs, 9.09 USD, of which 6.62 USD is the verify stage and 3.22 USD runs that failed. Not hands-off: main was repaired by hand once, and main was merged by hand into three changes.

| Id | What was seen | State |
| --- | --- | --- |
| W1 | Verify runs stopped at the limit of 60 steps, on five tickets. The comment did not say why. | Repaired, PR 71 (it paused the wave) |
| W2 | The stop hook could not write its counter, so it never told the agent which checkpoint was missing. | Repaired, PR 71 |
| W3 | In two tickets the agent recorded an answer of the advisor that never came, and zforge counted it. zforge takes the agent's word for `checkpoint record --source advisor`. | Open. Advisor off from wave 2 on |
| W4 | With Haiku the advisor gave no answer in 15 of 43 checkpoints, and one run ended in the middle of an advisor call. | Open. Advisor off from wave 2 on |
| W5 | Two changes, each green alone and merged without a conflict, broke main together. | Covered for changes merged with `/zforge merge` (the merge order work). Open for merges by hand |
| W6 | A person pushed a branch with a workflow change while an agent ran for another change. zforge stopped that change and dropped 20 minutes of work. | Open, a repair is prepared but not proposed |
| W7 | A finished spec was dropped because one read of the remote failed after the run (`shallow file has changed since we read it`). The comment does not say how to go on. | Open, a repair is prepared but not proposed |
| W8 | An old deploy request holds the queue: the run for newer code waits until a person rejects it, and no comment says so. | Open |
| W9 | Each answer (`/decide`) starts its own run. Four such runs held one deploy request back for 20 minutes. | Open |
| W10 | Questions that a person settled at the spec come back as blocking questions at the review. A section that says "None" is counted as a question too. | Open |
| W11 | A deploy approval is asked for a change that conflicts with main. | Open |
| W12 | A wrong sentence in the pull request text is a finding that the builder may not repair, so only `/dismiss` helps. | Open |
| W13 | A small finding costs a fix run, a whole second verify and a second review. | Open |
| W14 | `aiReview.e2e.start` runs without a build, so the review says "the app did not start" when it begins in a new run. | Open. The app's start command now builds |
| W15 | A person cannot see at a glance that zforge works: everything is signed `github-actions`. | Handled in the work on zforge's own GitHub identity |
| W16 | Runs that zforge stops for containment are in no cost record. | Open |

What went well: the hidden tests found no fault in Haiku's code, the repairs T8 and T9 of the team trial were seen working on several changes, and on the last ticket the AI review found a gap that only existed since another ticket had been merged.

First sign, one sample only: a verify run without the advisor cost 0.04 USD. The same ticket's verify runs with the advisor cost between 0.14 and 1.11 USD.

## Waves 2 to 5

Each wave adds its own section here when it ends.
