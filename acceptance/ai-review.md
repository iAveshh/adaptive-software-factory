# AI reviewer acceptance runbook (owner action)

**PARTLY EXECUTED.** First real run on 2026-12-17: trial repository iAveshh/factory-trial-pastebin, factory from branch ai-review-design 537cbab (install PR 34, merged as d9987ae), issue 35, PR 36, every agent stage local on `claude-sonnet-5-5`, `aiReview` balanced with `e2e.use: [api]` on `wrangler dev` (http://localhost:8787). Rows not seen stay empty. Spec: `docs/superpowers/specs/2026-12-16-ai-reviewer-design.md`. Setup: `docs/onboarding.md`, "AI review".

How to record: write only what you observed, with the date, the repository, the change and the pull request. If a row was not run, leave it empty. If it failed, write what happened. Do not write what you expect.

Prerequisites: a trial repository with `aiReview.enabled: true` and `e2e` set (see the onboarding examples), the factory installed again after that change, one ticket labelled `factory`, and for browser checks a Playwright outside the repository (`FACTORY_PLAYWRIGHT_DIR`).

## One ticket through at least two rounds

| Check | Result |
|---|---|
| Two review rounds ran on the trial repository | 2026-12-17, PR 39 (issue 38): round 1 (1 high, e2e 2/5, against a stale app, G2) and round 2 after the update (2 high: f-1 carried, `No end-to-end check ran`) |
| The review was posted as one `COMMENT` review per round (not approve or request changes) | 2026-12-17, PR 36: round 1 posted as one review with state COMMENTED, body "AI review · round 1 · 0 high, 0 medium, 0 low, 0 decision · e2e 0/0", reviewed commit c8600c4 |
| Line comments appeared on the changed lines | 2026-12-17, PR 39: f-1 posted as a line comment on worker/handlers/handleRead.ts:454 |
| Findings off the diff appeared in the review body | 2026-12-17, PR 39 round 2: "No end-to-end check ran" in the review body under "PR description" |
| Threads of fixed findings were resolved | 2026-12-17, PR 39 round 3: the reviewer marked f-1 fixed after exercising the app; its thread on worker/handlers/handleRead.ts is resolved |
| A reopened finding got a fresh comment | |
| A decision was posted, and an answer in its thread was recorded | posted: 2026-12-17, PR 43 round 2, two decisions (d-1 hash or retention of the stored IP, d-2 how operators read it), both on the spec, so in the review body with one PR comment each naming `/decide <id>`; a thread reply not tried (no line decision) |
| `/decide <id> <answer>` answered a decision about the description | 2026-12-17, PR 43: `/decide d-1 …` (13:53:19 UTC) and `/decide d-2` with the answer on the next line (13:53:26 UTC) each started a run (issue_comment, success); `ai-review-decisions.json` recorded both with login, time and text; CI then asked for the review round; round 3 checked the code follows the answers, closed both, e2e 8/8, "approved after 3 rounds", deploy approved 13:57:45 UTC and deployed to the sandbox |
| The approved comment "AI review: approved after <n> rounds" appeared only when green for the current code | 2026-12-17, PR 39: "AI review: approved after 3 rounds (no open high or medium; 0 low answered)" after round 3 (0 open, e2e 5/5, code 69ca734…); earlier PR 36: "AI review: approved after 1 rounds" (grammar fixed after, F4) once `ai-review.json` had green true for code 4c472ca…; BUT green came with e2e 0/0 because the reviewer's only API call was refused (F2, F3) |
| The status cards showed the review stage, the decisions, the counts and the comments panel | not checked: the status server in the owner's Claude app is the main-branch build (`factory_change` pr 43: "No open factory change #43"); needs the branch's `dist/factory-status.mjs` as the server |
| The human gate (deploy approval, or the reviewer's approval at the high tier) came only after green | 2026-12-17, PR 39: await-deploy-approval only after the approved comment; label added 12:18:48 UTC, CI deployed to the sandbox; earlier PR 36: the await-deploy-approval comment came after the approved comment; `factory:deploy-approved` added 07:21:44 UTC, CI deployed to the sandbox (`deploy.json`) |
| An approval given before the green record did not count | |

## The app and the browser

| Check | Result |
|---|---|
| The app started and `ready` answered | 2026-12-17, PR 39 rounds 2 and 3: "Installing dependencies", then the app started in the worktree and answered (round 3 exercised it, e2e 5/5). Before that, 2026-12-17 (issues 35 and 38) the app never started in the local worktree (no dependencies installed: `vite: not found`, G1); `ready` was answered by a stale `wrangler dev` Claude had started by hand at 06:58 UTC in the trial checkout, so both reviews reached that process, not the change (G2). Correction: an earlier version of this row said it started |
| `factory review http` reached the app and was refused for another origin | reached: 2026-12-17, PR 39 round 3 (e2e 5/5 against the app the factory started); refusal for another origin not tried on GitHub |
| A screenshot was saved (Playwright outside the repository) | 2026-12-19, PR 68 (CI agent, Playwright 1.65.2 on ubuntu 26.04): `review-e2e-1.png` (1280 x 1086) in the evidence shows the new footer text; the first try with 1.57.0 failed every run before the change was reached (fixed in 7559e30) |
| Without `FACTORY_PLAYWRIGHT_DIR`, browser checks were skipped with a note | |
| An app that does not start became one high finding | |
| A change outside `factory-work/` by the reviewer was discarded and recorded as a high finding | |

## Pause, override and restart

| Check | Result |
|---|---|
| The same open findings on unchanged code paused at `await-ai-review-help`, with one comment | 2026-12-17, PR 39: after a local ai-fix that changed nothing (G3 marker), CI posted one comment "AI review paused after round 2: the builder's last fix run changed no code and replied to nothing" listing both open highs and the ways on |
| `/factory` ran the reviewer again | |
| The label `factory:ai-review-override` counted as green for that code only | 2026-12-19, PR 68: during a pause with one open medium the label moved the change to the deploy approval; code pushed after it got its own review (round 3). The ready comment did not say that the review was overridden, and the pause comment promised a record that the factory does not keep (both fixed) |
| A job that ran out of iterations or time restarted itself with `workflow_dispatch` | |
| No restart happened at a human wait or after a failure | |

## Unverified assumptions to settle

| Assumption | Result |
|---|---|
| Playwright 1.65.2 installs and runs on the runner | 2026-12-19: yes (PR 68, PR 63) |
| Claude Code's matcher honours the reviewer's deny rules for shell operators | 2026-12-17: yes, and too broadly for forms: `Bash(*;*)` refused `factory review http POST / --data-file … --header "Content-Type: multipart/form-data; boundary=XB"` (the `;` inside quotes). Fix F2 adds `--form` |
| A local run: the reviewer ran on the member's machine, CI posted, and replies reached CI as `review-replies-input.json` | 2026-12-17: reviewer ran locally, CI (run 49999587525) recorded and posted; replies not exercised (no findings) |

## Findings from the first run (2026-12-17, issue 35)

| # | What happened | Fix |
|---|---|---|
| F1 | The stop hook accepts only draft-spec, draft-plan, build, verify, deploy, so it failed closed on `ai-review` eight times (the reviewer's turns spent on it); `ai-fix` would fail the same way, in CI too | on branch: `ai-review` and `ai-fix` need no checkpoints at stop |
| F2 | A multipart upload cannot pass the reviewer's `Bash(*;*)` deny rule (the Content-Type has `;`), so the reviewer could not test the upload end to end | on branch: `factory review http --form name=value` / `--form-file`, deny rules unchanged |
| F3 | Green with e2e configured and 0/0 checks run | on branch (round 2: from a trusted log the wrappers write outside the repository, not the agent's counts): the trusted record step adds a high finding "No end-to-end check ran" |
| F4 | "approved after 1 rounds" | on branch |
| F5 | PR title "… (issue-35) (issue-35)": the agent put the id in `pr.md`'s title and the factory appended it again | on branch: one trailing id removed before appending |
| F6 | After verify the local command said "next step is the deploy approval"; CI then asked for `ai-review` | on branch |
| G1 | A local `ai-review` does not install dependencies in its worktree, so the app could not start (`vite: not found`) | fixed (2529cc3); seen working 2026-12-17: "Installing dependencies" then the app started (PR 39 round 2) |
| G2 | (fixed 36fa789; not yet seen on GitHub) `ready` already answered by another process (a stale manual `wrangler dev`) counted as the app being ready; issue 38's review then found the header missing on that stale app (high f-1, e2e 2/5) | in progress |
| G3 | A local `ai-fix` that changes nothing pushes nothing, so CI keeps asking for `ai-fix` and never pauses (issue 38: the builder rightly changed no code, finding f-1 was about the environment) | fixed (72553fc); seen working 2026-12-17 (the pause row above) |
| H1 | With the app running (round 2, PR 39) the reviewer read only the diff and spec, sent no request and dropped the open f-1; the trusted `No end-to-end check ran` finding kept it from going green | fixed (bf32816, a7dfe5e): the run prompt names the app origin and the open finding ids; seen working 2026-12-17, round 3 exercised all 5 criteria and gave f-1 a status |
| H2 | PR 43 (issue 42, store the uploader's IP): round 1 green with no decision (e2e 4/4), although the spec's Open questions left the privacy choices (hash, retention, who reads it) "assumed no"; nothing told the reviewer to turn a spec's open questions or a personal-data trade-off into decisions | fixed (e2f1bbb); seen working 2026-12-17: round 2 posted one decision per open question |
| H3 | PR 43: the round 1 comment "AI review: approved after 1 round" (12:42:58 UTC) stayed on the pull request unchanged while round 2 had two open decisions, so a reader saw an approval that no longer held | fixed offline (0886ee0): a round that is not green edits the factory's earlier approved comments to "approval from round <n> no longer holds"; not yet seen on GitHub |
| H4 | PR 43: answered decisions are listed as "(fixed) · ◆ DECISION NEEDED" in the round 3 review, and the approved comment counts "0 low answered" without the 2 answered decisions | fixed offline (0886ee0, 6939f3b): "◆ DECISION ANSWERED by `<login>`" (no notification each round) and "; <d> decisions answered" in the approved comment; not yet seen on GitHub |
