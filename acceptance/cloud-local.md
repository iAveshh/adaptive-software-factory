# Acceptance: cloud integrations at the local level and the client's CI

Status: NOT YET EXECUTED

Purpose: real proof for what `test/` only proves against stand-ins (the render, the shell logic). No test starts a container or talks to GitHub; these rows do.

Repository: `iAveshh/factory-trial-pastebin` (default branch `goshujin`, local runs, `agents: []`).

Expected cost: none for E0-1; E1-1 to E1-5 use GitHub-hosted runner minutes only (public images, no cloud account). Later rows (`C1-*`) add their own cost lines.

Record a result only if you saw it. Leave the Result cell empty until then.

| Row | What to do | What must be seen | Result |
| --- | --- | --- | --- |
| E0-1 | Add one Testcontainers Postgres test to factory-trial-pastebin through a normal factory ticket (local run). | The trusted test run passes in CI with the container started and removed. | |
| E1-1 | In factory-trial-pastebin add a Postgres `container` resource to `environments` (image pinned by digest, `thirdParty` entry, `FACTORY_DB_URL` output), re-run the install and commit the workflow with `factory.yaml`. Start a change whose test reads `FACTORY_DB_URL`. | The `run` job shows the service container started and healthy; the trusted test run passes against it and the evidence's `test-output.txt` shows it read the variable. | |
| E1-2 | The same change with a CI agent (or a local run with the container started by hand): the agent's own test run. | The agent's prompt names `FACTORY_DB_URL`; its own `npm test` sees the variable. | |
| E1-3 | Edit `environments` (a new port) on the default branch without re-running the install, then start a run. | The run stops in the `config` step with the "installed again with other commands" comment; no test ran. | |
| E1-4 | Add a `gcp-emulators` resource (`services: [pubsub]`) and run a change. | The `env-start` step starts the Pub/Sub emulator on a GitHub runner and sees port 8085 open; `FACTORY_EVENTS_PUBSUB_HOST` reaches the trusted test run. | |
| E1-5 | Pin an image digest that does not exist (or a health command that never passes) and start a run. | The job fails before its first step with the pull or health error in the Actions log, and no comment is posted on the pull request. Record what was seen. | |
| E1b-1 | In factory-trial-pastebin replace the Postgres resource by `needs: { db: { type: postgres } }` with `profile: local-only` (`factory profile add local-only`, paste the two lines, re-run the install, commit). Start a change with the same test. | The workflow has the same `fx-db` service; the trusted test run passes against it and `FACTORY_DB_URL` is read as before. | |
| C1-1 | In factory-trial-pastebin set `ci: { enabled: true, requiredChecks: [<its Actions check>], waitMinutes: 10 }`, re-run the install and commit. Run a change to verify, then push an empty commit to its `factory/*` branch while the factory's run is waiting. | The factory's run polls (the log shows `ci wait`), the check goes green on the empty commit, the run goes on to the deploy stage with no `await-ci` comment and no new factory commit. | |
| C1-2 | The same, but start the client's CI by closing and reopening the pull request instead of an empty commit. | Record whether the checks start and whether they count (same verified code). | |
| C1-3 | Push with the job token and look at the Actions list for the run GitHub recorded for a factory push: is there an "Approve workflows to run" button, does approving run it, does it satisfy the required check (master plan Q3). | Record what was seen, including when no button exists. | |
| C1-4 | Make a required check fail on the verified code (a test the trusted run does not include) in a local run (`factory:local`). | The `await-ci` comment `failed` lists the failed check and annotations, names no log text, and says to comment `/factory fix`; `/factory fix` runs one builder round that gets `ci-results.md`. | |
| C1-5 | The same with a CI agent put back for one ticket (Haiku; expected cost: a few cents per fix round; say it first). | Two fix rounds at most, each claimed by a `factory: ci fix` commit with a `Factory-Ci-Fix` line, then the stop at `await-ci` with the `fix-2`/`failed` comment. | |
| C1-6 | With the two new permissions, read the required checks through the job token on a repository with a ruleset, one with classic protection, and a private repository; leave `requiredChecks` unset. | Check runs and statuses are read; where the required list cannot be read the comment says `unreadable` and nothing is treated as green. | |
| C1-7 | After the run job, make a required check turn red (re-run it with a failing change on the same commit), then let the deploy job start. | The deploy job refuses and says why; nothing is deployed. | |
