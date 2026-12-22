# Front door: rows on real GitHub

Batch 1 (the foundation), plan `docs/superpowers/plans/2026-12-21-front-door-foundation.md`. **None of these rows has been run yet.** They run on the trial repository after factory PR 28 is merged; the owner said cost is no concern (2026-12-21).

| Row | What | Passes when | Seen |
|---|---|---|---|
| FD1 | Re-install the trial with only `--target` | owner and pins unchanged, the pull request holds only the new version | not run |
| FD2 | A change after its spec, then `agents[0].model` changed by one line on the default branch, no re-install | the next run uses the new model, and `cost.json` names both | not run |
| FD3 | A ticket to merge with the API key | done, each run in `cost.json` has a stage and a model | not run |
| FD4 | The same with the licence, in CI (`claude-licence`) and in a local run | done, the local run keeps the CI entries | not run |
| FD5 | `auth` changed without a re-install | the run stops before the agent and says to re-install | not run |

FD4's local run needs a computer where the member is signed in to Claude Code.
