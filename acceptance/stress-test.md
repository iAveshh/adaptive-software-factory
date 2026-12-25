# Stress test: what each wave teaches

A bigger test than the team trial: 80 tickets in 5 waves on `iAveshh/zforge-trial-orders`, an order desk with a TypeScript app, Postgres and a small Python service. Every agent runs on Haiku 5.5 on a Claude licence. Claude plays the runner, the approver and the product owner. Hidden tests, which the agents never see, check each merged ticket.

The owner's ruling of 2026-12-24: run all waves first, write down what each one teaches, and decide on the repairs together after the last wave. Only a gap that stops a wave is brought to the owner before that. So the rows below say what was seen, not what will be built.

Costs are zforge's own estimates at API prices.

## Wave 1: ten small tickets (2026-12-24)

All 10 merged, 24 of 24 hidden tests pass on the main branch. 100 recorded agent runs, 9.09 USD, of which 6.62 USD is the verify stage and 3.22 USD runs that failed. Not hands-off: main was repaired by hand once, conflicts with main were solved by hand in three changes, and main was merged by hand into three for the update of zforge.

| Id | What was seen | State |
| --- | --- | --- |
| W1 | Verify runs stopped at the limit of 60 steps, on four tickets. The comment did not say why. | Repaired, PR 71 (it paused the wave) |
| W2 | The stop hook could not write its counter, so it never told the agent which checkpoint was missing. | Repaired, PR 71 |
| W3 | In two tickets the agent recorded an answer of the advisor that never came, and zforge counted it. zforge takes the agent's word for `checkpoint record --source advisor`, so how many of the other advisor records are real is not known. | Open. Advisor off from wave 2 on |
| W4 | With Haiku the advisor gave no answer in 15 of 43 checkpoints, and one run ended in the middle of an advisor call. | Open. Advisor off from wave 2 on |
| W5 | Two changes, each green alone and merged without a conflict, broke main together. | Open. The merge order work (`/zforge merge`, PR 73, merged after wave 1) is meant to cover it for changes merged that way |
| W6 | A person pushed a branch with a workflow change while an agent ran for another change. zforge stopped that change and dropped 20 minutes of work. | Open, a repair is prepared but not proposed |
| W7 | An old deploy request holds the queue: the run for newer code waits until a person rejects it, and no comment says so. | Open |
| W8 | Each answer (`/decide`) starts its own run. Four queued runs (three answers and one update) held one deploy request back for 20 minutes. | Open |
| W9 | Questions that a person settled at the spec come back as blocking questions at the review. A section that says "None" is counted as a question too. | Repaired, waits for wave 4: "None" is no longer counted, and the review reads what people settled |
| W10 | A deploy approval is asked for a change that conflicts with main. | Open |
| W11 | A wrong sentence in the pull request text is a finding that the builder may not repair, so only `/dismiss` helps. | Repaired, waits for wave 4: test counts and commit ids no longer stand in the text (PR 71), and a fix run repairs the text |
| W12 | A small finding costs a fix run, a whole second verify and a second review. | Open |
| W13 | `aiReview.e2e.start` runs without a build, so the review says "the app did not start" when it begins in a new run. | Open. The app's start command now builds |
| W14 | A person cannot see at a glance that zforge works: everything is signed `github-actions`. | Handled in the work on zforge's own GitHub identity |
| W15 | A run that zforge stopped for containment is in no cost record (seen once). | Open |
| W16 | The verify skill told the agent to use `/security-review`, which zforge's runs refuse. One ticket stopped there, and the comment asked a person to give the agent more rights. | Repaired, PR 71 |
| W17 | When the deploy is approved in the GitHub environment, no comment says that a person must approve it, or where. | Open |
| W18 | Small things that confuse a person: the agents post comments of their own beside zforge's; `/zforge revise` shows nothing for 5 to 7 minutes; the pause comment lists an answered decision as open; a continued run does not name its ticket; each push of the bot leaves `action_required` runs. | Partly repaired, waits for wave 4: the pause comment no longer lists answered decisions |

What went well: the hidden tests found no fault in Haiku's code, the repairs T8 and T9 of the team trial were seen working on several changes, and on the last ticket the AI review found a gap that only existed since another ticket had been merged.

First sign, one sample only: a verify run without the advisor cost 0.04 USD. The one good verify run of the same ticket with the advisor cost 0.14 USD, and its two failed ones 0.35 and 1.11 USD.

## Wave 2: 24 connected tickets (2026-12-24 and 25)

23 of 24 merged. One ticket (sending the e-mails) was closed as not planned by the product owner. Hidden tests on the main branch: 53 pass, none fails; 2 more wait for tickets of later waves. 206 recorded agent runs, at least 14.50 USD (two stopped runs gave no figure). The advisor was off. Every first spec and plan was read by a separate approver on Opus 5.6. The reviews of the high-risk changes were done by another Opus 5.6 agent and approved in the owner's login.

Not hands-off: main was merged by hand into 9 changes to solve conflicts, and two pull requests of a person helped the last ticket (faster tests, and signed-in sessions for the reviewer).

| Id | What was seen | State |
| --- | --- | --- |
| W19 | A finished spec was dropped because one read of the remote failed after the run (`shallow file has changed since we read it`). The comment does not say how to go on. | Open, a repair is prepared but not proposed |
| W20 | 19 of 23 first specs and 15 of 23 first plans were sent back, three of those plans mainly for a new migration number. In the plans the design was mostly right; the tests were not: they could not run as written, or existing tests that break were not named. The same mistakes (a test that needs the invoice service but does not start it, "revert the commit" for a change with a migration) come back in ticket after ticket, because nothing is carried over from one ticket to the next. | Open. Belongs to the question whether zforge learns from its own runs |
| W21 | "Set up the network limit" takes about 2.5 to 5 minutes in every run that was measured, longer than writing a spec or a plan. It is most of the waiting time, and `/zforge revise` shows nothing until it is over. | Open |
| W22 | A long `/zforge revise` comment is cut at 2,000 characters without a word. The lost end held the owner's answers. | Repaired, waits for wave 4: the command's own text is passed on up to 16,000 characters, and zforge says when something was cut |
| W23 | A question that the spec calls blocking does not block: the comment says "or approve if they can stay open", and the label is taken. | Open |
| W24 | The reviewer does not see what a person said in a revise comment or an answer. It asks answered questions again, and once it judged three times "high" what the person had asked for; the fix run then did the opposite of the person's words. | Repaired, waits for wave 4: the review and the build read what people wrote |
| W25 | Two changes merge without a conflict in git and would still break main: one renamed a field, the other brought a new test with the old name. Only running all tests after the merge shows it. | Open, with W5 (`/zforge merge`) |
| W26 | The one table of error codes in `docs/api.md` is a conflict for almost every two changes with a new call. Each neighbour that lands first costs a merge by hand and a full new check and review. | Open, with W5 |
| W27 | After main is merged into a deployed change, the new code is not deployed again. So what lands on main was never in the sandbox as such. | Open |
| W28 | A round of the AI review ran out of steps on a change with 12 criteria, because each round checks every criterion live again. Reviews were half the cost of that change. | Open |
| W29 | A finding on the pull request text cannot be repaired in a fix round, so a true finding is "answered" and the wrong sentence stays. Test counts given only in a comment are not seen by the next stage. | Partly repaired, waits for wave 4: a finding about the description is repaired in the fix run and reviewed again |
| W30 | On a high-risk change `/zforge` before the review rightly does nothing, but no comment says so. | Open |
| W31 | The AI review misses faults that only show when the app is run under load. On the sign-in change a separate reviewer on Opus 5.6 found that many sign-in calls at once stall every page. On the admin page the same kind of reviewer found that several switches of one admin at once block each other: 46 of 70 requests answered 500. zforge's review, its verify stage, about 1,280 tests and two readers of the design had all passed it. | Repaired, waits for wave 4. The reviewer must say whether the change can fail under load, and has a burst command |
| W32 | A new draft after `/zforge revise` can bring new contradictions, and nothing checks it. One new spec would have broken signing out. A person who only looks for their own points would approve it. | Open |
| W33 | An app with a sign-in cannot be checked by the AI review. The reviewer has no account, there is no setting for one, and `review http` hides the value of a session cookie. On the admin page 14 of 17 criteria came back as "unverified", which zforge turns into a high finding that no fix run can repair. One change earlier the same kind of criteria were called "met" from the tests alone. | Partly repaired, waits for wave 4. A criterion a passing test exercises counts as met, without a session. The reviewer still has no account |
| W34 | The agent has 20 minutes for each stage, fixed in the code. On the admin page the project's full test run took 105 seconds and the approved plan asked for about 14 of them. Two builds were stopped at the limit (in the first, about 16 minutes went to tests), and all their work was thrown away, because nothing had been committed. zforge measures the time of the tests before the agent starts, but nobody compares it with the plan. | Open. The tests of the app were made faster by hand |
| W35 | A spec named a migration number that main already used. The app would not have started. Only the approver saw it. | Open, with W20 |
| W36 | A comment that settles an open point of a plan, written just before the approval label, never reaches the build. | Repaired, waits for wave 4: the build reads the comments on the plan before its approval |
| W37 | The first `/zforge fix` on the admin page was counted as handled, but the agent only answered the old findings of the AI review and did not mention the person's four points, one of them serious. Sent again in sharper words, it worked. | Repaired, waits for wave 4: the fix run must answer every point, else it is not handled and the run stops |
| W38 | The same evidence (tests and reading the code, no session) was called "unverified" in two review rounds and "met" in the next two. So it is luck whether the change is stopped or passes. | Repaired, waits for wave 4. Each met names its proof (live, test or code) and zforge checks it |
| W39 | `/zforge update` answered that the branch already had everything from main, minutes after a change had been merged there. The answer came from a run that was queued before the merge, and the command was used up. | Open |

What went well:

- All four high-risk changes (sign-in, roles, rights, admin page) waited for the review of the named reviewer, and none was deployed before it.
- After new code reached a reviewed change, zforge took the old approval back and asked again.
- The hidden tests found no fault in the merged code of the wave.
- A contradiction between a ticket and its own feature issue was found in the spec.
- A change that was planned with the old name of a renamed field noticed the rename and used the new name.

## Later waves

Each wave adds its own section here when it ends.
