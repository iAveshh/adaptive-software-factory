# The merge line: finished changes land one after another, tested together

Status: draft. Asked by the owner on 2026-12-24 (card "Fix the two biggest gaps the team trial found": yes to both).
Who does the last merge is an open owner choice (see "Owner choice").

## Why

In the team trial (`acceptance/team-trial.md`, T2 and T3) 17 finished changes to one page all conflicted, and changes
that passed alone broke together. zforge checks each change against the default branch as it was at verification, and
stops at a conflict. A person sorted the rest out by hand.

**Solved means:** several developers finish changes to the same files, each says "merge" once, and the changes land
without anybody solving conflicts by hand in the ordinary case. The code that lands was tested, verified and reviewed
as one piece with everything that landed before it.

## Not in this design

- Batches (testing several changes in one go). The line is one at a time; see "Speed".
- Stacked pull requests, rebasing, a hosted service.
- One deploy at a time per environment (a separate finding of the trial).
- Same-numbered migrations (T4) as a rule of their own. The combined tests and review see both files.

## What people see

1. A change is finished (`done`). The "ready" comment says: comment `/zforge merge`.
2. zforge answers with the place in the line, for example "2 changes are before this one".
3. At its turn zforge merges the default branch in, lets the builder solve text conflicts, and runs the tests, verify and
   the AI review again on the result.
4. All green and the default branch has not moved: the pull request is merged. The next change gets its turn.
5. If zforge needs a person (a decision, a conflict it cannot solve, failing tests, a high-risk review), one comment says
   what is needed. The change gives up its turn, so the others go on. When it is finished again it goes back to its old
   place by itself.

`/zforge merge off` takes a change out. Nothing changes for a person who never uses the command.

## Decisions kept, and the one that changes

| Decision (handoff, section 7) | Here |
|---|---|
| zforge never rebases | kept: the default branch is merged in |
| No stacked pull requests | kept: a change only ever takes in the default branch, never another open change |
| One queue per change | kept: a turn is an ordinary run in the change's own queue |
| Deploys happen before merge | kept: only a `done` change can join. It is not deployed again after its turn, so the sandbox saw the change without its later neighbours. The comment before the merge says so |
| People approve | kept: `/zforge merge` counts only from a person with write access, never a bot, never edited |
| "A person merges" (`how-it-works.md`) | **changes** with `merge.by: zforge` |

### Owner choice

`merge.by: zforge`: zforge merges after the person's command. `merge.by: person`: the same line, but at the end zforge asks
a person to press Merge and the line waits for it. Both are built; the owner's answer sets the default.

Cost of `zforge`: GitHub starts no workflow for a push made with the job token (except dispatches), so a client's
"deploy on push to main" does not start. `zforge check` warns when a workflow has a `push` trigger that can match the default branch and names
`merge.by: person`. The branch rules always apply: a merge GitHub refuses is reported, never forced.

## Approaches

1. **zforge's own line, one at a time** (chosen). Works on every plan and repository type, and solves conflicts.
2. **GitHub's merge queue.** Only for organization repositories (public, or private on Enterprise Cloud); the owner's are on a
   personal account. It drops a conflicting pull request instead of solving it. A project that has it leaves the command unused.
3. **GitHub's auto-merge plus a required status.** Merges in the person's name, so workflows on main start. It needs two
   repository settings and a branch rule, and pull request events do not start workflows while a pull request
   conflicts, which is the very case here.
4. **A chain, as done by hand in the trial.** Fast, but a change then carries other open changes: a stacked pull request, and
   a squash merge brings the conflicts back.

## Parts

### 1. The command

`parseCommand` gets the kind `merge` (`/zforge merge`, `/zforge merge off`; any other text after it is an unknown command).

- At `done` the request is recorded. At any other stage it is refused once: "not finished yet (stage ...), comment it again when
  zforge says it is ready". So the person has always been able to see the finished code.
- `off` is answered at every stage, also when no turn is running.
- A change without a CI agent (`zforge:local`, `agents: []`) can only be merged when it already has the default branch;
  otherwise zforge says to run `zforge run` first, because nobody in CI could verify it.

### 2. The request and what it covers

A trusted commit records it, as other handled commands: `Zforge-Merge: <comment id> <CODE SIG> <queued|turn>`.

**A request is valid only while** the newest such line on the change's own commits carries the CODE SIG of the tip, and the
comment, read again from the API by its id, is still there, unedited, by a person who still has write access, and no later
`/zforge merge off` or `/zforge merge` of such a person exists.

Only trusted commits write the line, and they carry it to new code only from a valid state: the update merge of a turn, and the
persist after an agent run of that turn when nobody else pushed meanwhile. A person's push breaks the chain, the request ends, and
one comment says to comment `/zforge merge` again. So a request never covers code that somebody pushed later.

What a turn itself changes is not silent either:

- spec and plan approvals stay, as for `/zforge update`;
- the AI review runs again on the new code, and its decisions stop the turn;
- high tier: the named reviewer's approval is bound to the code (existing rule), so it is asked for again;
- the comment before the merge lists what was merged in, the files whose conflicts the builder solved, and the last deployed commit.

### 3. Who has the turn

One Git reference on the repository, `refs/zforge/line`, points to a commit whose message holds JSON
`{ change, request, since }`. It is written with a lease, so two jobs cannot both give a turn. No reference: nobody has it.

A new trusted job `line` is the only writer. It checks out no code of a change and holds no agent credential.
Permissions: `contents`, `pull-requests`, `issues`, `actions`: write. Concurrency group `zforge-line`, `queue: max`.

It runs after a `run` job that reports a line state, and when a pull request is closed as merged (`pull_request: closed`).
Steps (`zforge line step`):

1. This run's change has the turn and its run ended: **ready** goes to step 2; an AI review that the restart job continues keeps the turn;
   anything else (stopped, failed, cancelled) releases it, with the comment of point 5 above.
2. **Merge**: only if the pull request is open, its head is the commit the run reported, the default branch is still the commit the
   run tested with, and the request is valid. `PUT pulls/<n>/merge` with `sha`. Default branch moved: the change keeps the turn
   and goes round again. GitHub refuses: comment with GitHub's reason, release.
   After the merge the job checks that the merge sits directly on the tested commit. If a person merged something in the same
   second, it says so on the pull request (GitHub offers no lease on the base).
3. **Next**: nobody has the turn: the open changes with a valid `queued` request, oldest request comment first. The first one gets the
   reference, then a `workflow_dispatch` with its change id and `turn: 1`. A dispatch that fails releases the reference.
4. A turn older than 6 hours (longer than any chain of runs should take) counts as lost: it is released, with a comment.

`turn: 1` alone gives nothing: the run acts on it only when the reference names its change and the request is valid.

### 4. The turn in the run job

- `branch_update` runs once although the change was verified (today it never does after verification), when a turn is active and the branch
  is behind. Its merge commit carries the `Zforge-Merge` line with `turn`.
- Behind by nothing: the change is ready at once.
- Then the ordinary stages: `resolve` (below), `verify`, `ai-review`, `ci`, `await-review`, `done`.
- `done` with a valid request: branch has the default branch tip: output `line=ready` with the tip and that commit; else the line is written as
  `queued` and output `line=queued`.
- Every other end of the job: output `line=stopped`.
- The prompts of verify and AI review name the changes merged in since the last verification and point to their specs in
  `zforge-evidence/`, and ask to look for clashes: same names or numbers, rules that contradict, layout that no longer fits.

### 5. Conflicts

Used by every update merge in a change with a CI agent, not only by the line. `branchUpdate.resolveConflicts: false` turns it off.

- `measure` also reads the conflict kinds from `git merge-tree`. Only `contents` and `add/add` conflicts in text files, at most 20
  files, none protected and none under `.github/workflows/` or `zforge-evidence/`, go to the builder. Anything else goes to a person as today.
- The trusted CLI commits the merge with the conflict markers in those files: parents tip and default branch,
  `Zforge-Verified-Code: none`, `Zforge-Conflicts: <n>`.
- New stage `resolve`, while a file of that list still has the markers on the tip. It runs the build skill with
  `zforge-work/conflicts.md` (untrusted header): the files, and the specs of both sides. The job: keep what both changes do; when they contradict
  each other, change nothing and say so.
- The agent gets no new right: it edits files and pushes its branch as in a build.
- After the run the trusted shell looks for markers again. Still there: the branch goes back to the tip before the merge (only zforge's own
  commits are dropped, with a lease, after a check that nobody else pushed), and the present conflict comment asks a person.
  The merge is never "undone" by a new commit: Git would then take the default branch as merged in, and lose its changes.
- A run that dies in between leaves the markers; the next run finds the stage `resolve` again. `verify`, `deploy` and the line cannot pass it.

### 6. Settings

| Setting | Default | |
|---|---|---|
| `merge.by` | owner's choice | `zforge` or `person` |
| `merge.method` | `auto` | `auto`: the first the repository allows of merge commit, squash, rebase; or one of them |
| `branchUpdate.resolveConflicts` | `true` | the builder solves text conflicts |

With one change at a time each method is safe: a change never holds another open change's commits.

## Limits, said openly

- **Speed.** One turn is a verify and a review, often 10 to 25 minutes (estimate). 17 changes take hours, but nobody has to be there.
- **Required checks.** Pushes with the job token start no client CI. A repository that requires its own checks needs a person's push, or a zforge
  App token, before the merge (`set-up-by-hand.md`, point 5). The turn then stops and says so.
- **Required reviews with "dismiss stale approvals".** The update dismisses them, so a person approves again.
- **High risk in a busy repository.** If others land between the turn and the reviewer's approval, the change goes round again.
- Two people who press Merge by hand outside the line are not stopped; the line takes their merge in.

## Proof

- Unit: parser, request validity (each way it ends), order, merge preconditions, conflict kinds.
- Workflow-exec tests with real Git and a fake GitHub: two changes on one line of one file both land, and the second was tested with the first; a
  clean merge that fails the tests does not land; a push during the turn ends the request; a high-tier change asks again; a dead run frees
  the line; an unsolved conflict puts the branch back; `off` during a turn; the default branch moves before the merge.
- Real GitHub (new page `acceptance/merge-line.md`): the rows above on a trial repository, on the owner's licence, after the release that holds it.
  To confirm there: a job token may write `refs/zforge/line`; its merge closes the ticket.
