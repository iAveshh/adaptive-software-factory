# The merge line: finished changes land one after another, tested together

Asked by the owner on 2026-12-24 (card "Fix the two biggest gaps the team trial found": yes to both). The owner also
chose on a card, the same day, that **zforge merges itself after a person comments `/zforge merge`**. Reviewed by an agent
other than the author; its findings are worked in.

## Why

In the team trial (`acceptance/team-trial.md`, T2 and T3) 17 finished changes to one page all conflicted, and changes
that passed alone broke together. zforge checks each change against the default branch as it was at verification, and
stops at a conflict. A person sorted the rest out by hand.

**Solved means:** several developers finish changes to the same files, each says "merge" once, and the changes land
without anybody solving conflicts by hand in the ordinary case. The code that lands was tested, verified and reviewed
as one piece with everything that landed before it.

## Not in this design

- Batches (testing several changes in one go), stacked pull requests, rebasing.
- One deploy at a time per environment (a separate finding of the trial).
- A rule of its own for migrations with the same number (T4). The combined tests and review see both files.
- Conflicts outside the line: `/zforge update` still leaves them to a person.

## What people see

1. A change is finished (`done`). The "ready" comment says: comment `/zforge merge`.
2. zforge answers with the place in the line.
3. At its turn zforge merges the default branch in, the builder solves text conflicts, and tests, verify and AI review run
   again on the result.
4. All green and the default branch has not moved: zforge merges the pull request. The next change gets its turn.
5. If zforge needs a person, one comment says what for. The change gives up its turn, so the others go on. When it is
   finished again it goes back to its old place by itself.

`/zforge merge off` takes a change out. Nothing changes for a project that never uses the command. `mergeLine.enabled: false`
in `zforge.yaml` turns it off: then only people merge.

## Decisions kept, and the one that changes

| Decision (handoff, section 7) | Here |
|---|---|
| zforge never rebases | kept: the default branch is merged in |
| No stacked pull requests | kept: a change takes in the default branch, never another open change |
| One queue per change | kept: a turn is an ordinary run in the change's own queue |
| Deploys happen before merge | kept: only a `done` change can join. It is not deployed again after its turn, so the sandbox saw it without its later neighbours. The comment before the merge says so |
| People approve | kept: the command counts only from a person with write access, never a bot, never edited |
| A person merges | **changed by the owner**: a person asks, zforge merges |

## Approaches

1. **zforge's own line, one at a time** (chosen by the owner). Works on every plan and repository type, and solves conflicts.
2. **The same line, but a person presses Merge** each time. Not chosen: the line waits for each click.
3. **GitHub's merge queue.** Only for organization repositories (public, or private on Enterprise Cloud); it drops a
   conflicting pull request instead of solving it. A project that has it sets `mergeLine.enabled: false`.
4. **GitHub's auto-merge plus a required status.** Needs two repository settings and a branch rule, and pull request events
   start no workflow while a pull request conflicts, which is the very case here.
5. **A chain, as done by hand in the trial.** A change then carries other open changes, and squash brings the conflicts back.

## Parts

### 1. The command

`parseCommand` gets the kinds `merge` (`/zforge merge`) and `merge-off` (`/zforge merge off`). Another word after `merge` is an
unknown command. With `mergeLine.enabled: false` a person's merge command gets one comment saying so (from `command classify`), and the
command list does not offer it. Neither ever starts an agent by itself: a run that such a comment started acts only at stage `done`, and
otherwise ends with one comment ("not finished yet, stage ...; comment it again when zforge says it is ready"). So the
person could always see the finished code.

### 2. When a request counts

Nothing is recorded on the branch. The trusted CLI decides from GitHub each time it matters (`requestOf`). A request counts when:

- the newest `/zforge merge` or `/zforge merge off` of a person with write access is a `merge`, unedited;
- no such person wrote `/zforge fix` or `/zforge revise` after it;
- every push to `refs/heads/zforge/<id>` after it was made by the workflow's own bot, read from GitHub's list of repository
  activity (`GET /repos/{o}/{r}/activity?ref=...`; it names who pushed, which a commit cannot forge). A person's push that
  changed no file does not matter. Unreadable: the request does not count, and the comment says why.

So it never covers code a person pushed later. **Code zforge itself adds during a turn** is limited by a second rule, checked right
before the merge (`turnScope`): zforge computes again what merging the default branch into the branch as it was at the request gives
(`git merge-tree`). The final tip may differ from that result only in the files that conflicted, and in this change's
`zforge-evidence/` folder. If the builder changed anything else (a fix after the review or the client's checks, a clash of two
changes), the change is not merged: one comment lists those files and asks a person to look and comment `/zforge merge` again.

**Only verified code lands.** `Zforge-Verified-Code` on the branch is a record, and an agent can write one and have its run
killed before trusted code clears it. So when the tip's code differs from the code at the request (the change's evidence
folder aside), the merge needs the run job's own word: the job verified exactly this code in a verify stage (output
`line_verified`), or a run before it in the same AI review did and the restart job handed the code signature on
(dispatch input `verified`; never through `refs/zforge/line`). Without it the change stays `queued` and gets a turn. A
turn whose code differs from the request (`line wanted`: `turn <id> verify`) ignores inherited records until it has
verified. A turn that still ends `done` without it is `held`, so there is no loop. The price is one more verify run when
a finished change comes back through another run, for example after the high-risk review.

A locally run change (no agent in CI) is under the same rule: the agent's job token can set the label `zforge:local` and
forge the record. Its job verifies only when it checks a member's `zforge run` verify with the trusted tests. Its turn
does not force a verify; changed code that this job did not verify is `held`, and the comment asks a person to look and
comment `/zforge merge` again. The new request covers the code as it is then, whatever tested it.

Approvals: spec and plan approvals stay, as for `/zforge update`. The high-risk review is bound to the code (existing rule),
so it is asked for again. The comment before the merge names what was merged in, the files with solved conflicts and the
last deployed commit.

### 3. The line's state

One Git reference, `refs/zforge/line`, points to a commit whose one file `line.json` holds:

```json
{ "turn": { "change": "issue-12", "request": 123, "since": "...", "token": "<random>", "dispatched": true } , "entries": { "issue-12": { "request": 123, "state": "queued" } } }
```

`dispatched` says whether the turn's run was started: a step that died between saving and starting it is done again. `state` is `queued` or `held` (needs a person). Only the trusted job `line` writes it, with a lease. **It is a schedule, never
a permission:** the agent's job token could write it, and the most that gives is a wasted or a late turn. Everything that
allows a merge is read again from GitHub and Git. A file that cannot be parsed counts as empty, with a warning.

### 4. The job `line`

Needs `gate`, `run`, `deploy` and `restart`, with `always()`. Concurrency group `zforge-line`, `queue: max`, no agent credential, nothing of
a change is checked out or run. Permissions `contents`, `pull-requests`, `issues`, `actions`: write. It runs when

- the event is a closed pull request of this repository (merged or not), or
- the run was started for a turn (dispatch input `turn`), whatever its result, or
- the run ended at `done` or was started by a merge command (output `line`).

`zforge line step` does, in this order:

1. **Take in this run.** At `done` with a request that counts: the entry is `queued`. `merge off`, a closed pull request or a request
   that no longer counts: the entry goes (with a comment when a person has to know).
2. **End of a turn.** Only the run that carries the turn's `token` ends the turn, so a `/dismiss` or `/decide` run in between never does.
   If the restart job started the next run of an AI review, the turn goes on (that run gets the same `turn` input). Not ended at `done`,
   or failed or cancelled: the entry is `held`, the turn is free, one comment says that the others go on.
   A turn that stopped at a usage limit (run output `line_limited`) is not held: the entry stays `queued`, nothing is said beyond the
   limit's own comment, and this step gives no next turn. A later step gives turns again. The entry gets `paused: <time>`:
   changes without it go first, then paused ones by that time, until a run of the change ends without a limit.
   `held` ends when a later run of the change reaches `done`, or with a new `/zforge merge`.
3. **Merge** this run's change when it ended at `done`, the request counts, nobody else has the turn, the reported tip contains the default
   branch's present tip, the pull request's head is that tip, `turnScope` holds and the code is verified (part 2). `PUT pulls/<n>/merge` with `sha`. Method: the first
   the repository allows of merge commit, squash, rebase (each is safe, since no change holds another open one).
   Refused by GitHub: `held`, with GitHub's reason. The default branch moved meanwhile: stays `queued`.
   GitHub does not close the issue for the job token's merge, so zforge closes an `issue-<n>` change's issue.
   Then it reads the merge back. If somebody merged something else in the same second, it says so on the pull request.
4. **Next turn**, when nobody has one: the `queued` entry with the oldest request that still counts. Written to the
   reference first, then `workflow_dispatch` with `change` and `turn`. A failed dispatch frees the turn. Step 3 merges a current change
   that just finished without waiting for older requests, so the order is not strictly by who asked first.
5. **A lost turn:** one older than 6 hours, or whose pull request is closed, is freed at each step, and the person is told once on the change, which keeps its place. The job `line` also runs on a daily
   schedule. Reviews are read before each merge and before a turn: an open "request changes" of a person with write access, or a
   missing approval on a high-tier change, holds the change.

A project's `workflow_dispatch` input exists today only with the AI reviewer or Jira; the line needs it too. A run with `turn` is not counted
as a restart of an AI review.

### 5. The turn in the run job

The loop is unchanged but for this. With `turn` set and the request counting (`zforge line wanted`), `branch_update` runs once although the change is verified:

- clean: the ordinary update merge;
- text conflicts: stage `resolve`, below;
- other conflicts, protected paths, workflow files: today's comments; the turn ends.

Then the ordinary stages up to `done`. The prompts of verify and AI review name the changes merged in, point to their specs under
`zforge-evidence/`, and ask to look for clashes: same names or numbers, rules that contradict, a layout that no longer fits.
`turn` without a CI agent, or on a `zforge:local` change: a current change is merged under part 2 (its code as at the request, or
verified by this job); one behind the default branch makes zforge ask for `zforge run`.

### 6. Conflicts

- `measure` also reads the kinds from `git merge-tree`. Only `contents` and `add/add` conflicts of text files go to the builder: at most 20 files,
  none protected, none under `.github/workflows/` or `zforge-evidence/`. Anything else goes to a person.
- The trusted CLI commits the merge **with its conflict markers** (parents: tip and default branch). The marker lines carry both commit ids (`<<<<<<< <tip>`, `>>>>>>> <default branch commit>`), so a marker that a document shows itself is told apart. It is **not pushed**: only the runner's
  checkout moves to it. The builder gets `zforge-work/conflicts.md` (untrusted header) with the files and the specs of both sides,
  and the task: keep what both changes do; when they contradict each other, change nothing and say so. It commits and pushes as in a build.
- Afterwards trusted code checks the pushed tip: it contains both parents, it builds on the commit with the markers and adds no merge commit,
  no conflict block that the merge wrote is left (compared with the exact marker lines, so a document that shows markers is no problem), no
  conflicting file has a `<<<<<<< ` or `>>>>>>> ` line or a file mode that neither side had, and only the conflicting files differ from the merge.
- Until the builder pushes, the branch lacks what the default branch changed. While it does, and no protected file moved
  since the run began, the containment check raises no protected-file violation (so a person's push there is not rewound).
- When the check itself fails to run, the branch is kept and a comment says it may hold unchecked builder code.
- Any check fails: when something was pushed, the branch is put back to the tip before the run, with a lease on exactly the result that was
  checked. A lost lease (a person pushed) keeps the branch and asks. A branch that cannot be read after the run is kept, and a person is asked.
- A solution never carries the verification of the earlier code (`resolve` records none, also when the code is the same as before): verify and
  tests run again. A turn that failed and left the branch as it was (`resolve-failed`) keeps the record.
- A turn that ends over conflicts reports `await-conflict-help`, so the line does not merge it. As a second lock, `turnScope` refuses when a
  conflicting file at the tip still has a `<<<<<<< ` or `>>>>>>> ` line that neither side has.
- **A later run never moves the branch back.** When the change's own commits hold zforge's merge with conflicts and its conflict lines are
  still in the tip's files (a run died after the builder's push), the run posts a comment, reports `await-conflict-help` and runs no agent
  (`update resolve-left`). Otherwise nothing is special: the ordinary stages verify the tip. A commit that imitates the subject can only stop
  its own change.
- The agent gets no new right.

## Limits, said openly

- **Speed.** One turn is a verify and a review, about 10 to 25 minutes (an estimate). 17 changes take hours, but nobody has to be there.
- **Workflows on the default branch.** GitHub starts none for a push made with the job token. A deploy "on push to main" does not start by itself.
  `zforge check` warns when a workflow has a `push` trigger. The combined code is then deployed only when somebody starts that.
- **The client's own checks.** Pushes with the job token start none. With `ci.enabled` or required checks the turn stops and a person starts them, for
  example with an empty commit. Starting them from the line is a follow-up.
- **"Dismiss stale approvals"** in the branch rules: the update dismisses them, so a person approves again.
- **High risk.** The turn does not wait for the reviewer. If others land before the approval, the change goes round again.
- **Changed workflow files on main** (T5): the job token cannot push them. A person presses "Update branch", then comments `/zforge merge` again.
- **The last second.** GitHub's merge call takes no lease on the default branch. A person's merge in the same second is noticed after, not before.

## Proof

- Unit: parser, each way a request ends, `turnScope`, order, lost turns, conflict kinds, marker check.
- Pipeline tests with real Git and a fake GitHub: two changes on one line both land, and the second was tested with the first; a clean merge that
  fails the tests does not land; a person's push ends the request; a fix outside the conflict files asks again; an unsolved conflict leaves the branch
  as it was; a run in between does not end a turn; a failed turn run frees the line; `off` during a turn; the default branch moves before the merge.
- Real GitHub (`acceptance/merge-line.md`): the same rows on a trial repository, on the owner's licence, after the release that holds it. To confirm
  there: a job token may write `refs/zforge/line` and read the activity list, and its merge closes the ticket.
