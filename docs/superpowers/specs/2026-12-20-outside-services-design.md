# Outside services in the factory: Databricks, Postgres and bundles: design (2026-12-20)

Status: draft for the owner, revised on 2026-12-20 after an independent review by Opus. Not approved, not planned, not built. Nothing in it was run. Read against the code at `main` (commit 11043ad) and the network-limits draft on the PR 8 branch (`docs/superpowers/specs/2026-12-20-network-limits-design.md` there). Web pages were read on 2026-12-20.

**Superseded in scope (2026-12-20):** the owner said Databricks, Lakebase and Postgres were only examples. The general design for any cloud service, managed database, data platform or VM is `docs/superpowers/specs/2026-12-20-cloud-environments-design.md`. It keeps this draft's trust rules and sandbox stage, replaces client-written scripts with a catalog of packs, and carries this draft's Databricks flow as its appendix A. Read this one for the Databricks background and the security reasoning it builds on.

The owner's question: how will the factory's agents build and test changes for client apps that depend on things outside the repository, such as Databricks (Lakebase, bundles), Postgres and other databases, and cloud resources?

## Short answer

Today the factory can build and test a client app only if its tests run with no outside service and no credential, and it can deploy with one shell command. It has no way to give tests a database, to try a change against a real Databricks workspace before people approve it, or to clean up afterwards. The recommended path is three steps: recipes now, declared local services next, and later a guarded sandbox stage that gives each change its own Lakebase branch and bundle deployment. The agent never holds a client credential.

## How it works today

The factory knows about a few client commands (install, test, build, format, and the app start for the AI review) and one deploy command. It knows nothing about databases, cloud accounts or bundles. Every job runs on a plain `ubuntu-latest` runner with no service containers.

| Step | What runs | Secrets it is given | Network |
| --- | --- | --- | --- |
| Install (`deps`) | `stack.installCommand`, by a trusted step | none | open |
| Agent (spec, plan, build, verify) | the agent, which may run git, a few `gh pr` commands, the factory CLI and the three stack commands | its own AI sign-in and the job's GitHub token | open |
| Trusted tests | `stack.testCommand`, then `stack.buildCommand` | none passed. The environment is only `PATH`, a fresh `HOME`, `TMPDIR`, `CI=1` and `LANG`. Test code can still read the secrets of other steps on the same machine through `/proc` today (`docs/workflow.md`, "Credentials and residual risk") | open |
| AI review | the app, started by `aiReview.e2e.start`, checked at a localhost address | the reviewer's AI sign-in | open |
| Deploy | one shell command, `deploy.command`, in a GitHub environment, after a person approves | the environment secrets named in `deploy.secrets` | open |

Sources in the code: `src/config/schema.ts` (the config), `src/cli/run-tests.ts` (the test environment), `src/deploy/command.ts` (deploy), `src/ci/workflow.ts` (the jobs), `docs/workflow.md` ("Credentials and residual risk").

Four rules shape everything below:

- **The agent is untrusted.** It never gets a client credential. Only trusted steps from the default branch hold secrets.
- **The trusted test run is the proof.** Its result is the evidence people rely on, and it has no secrets on purpose.
- **Deploy happens once per change, before merge, to staging or a sandbox.** It must not target production; that is advice in the onboarding guide, and the factory cannot check it. By default a low-risk change does not deploy.
- **Nothing passes through the consultant's systems.** Any outside service is the client's, reached with the client's credentials.

The trial app shows the easy case. It is a Cloudflare Worker whose storage is emulated on the runner, so tests need no outside service, and its "deploy" is a build that publishes nothing.

## Where it falls short

A client app that needs a real database, a Databricks workspace or a cloud account cannot be tested or deployed well today. The gaps, biggest first:

| Gap | What it means for a client |
| --- | --- |
| No way to declare a service for tests | `factory.yaml` has no place to say "tests need Postgres 16". There are no service containers. A test that starts its own container (Testcontainers) may work today, because Docker is on the runner, but nobody has tried it and nothing records it. |
| Tests are given no credentials | A test cannot reach a Lakebase branch, a Databricks dev workspace or a cloud sandbox. This is on purpose, but there is no second, guarded test step for the cases that need it. |
| No check before deploy that needs the outside service | `databricks bundle validate` needs a workspace login, so it cannot run in the test step. The first time the bundle meets the workspace is the deploy, after all approvals. |
| Deploy is one command, once, with no clean-up | No per-change target, no smoke test after the deploy, and no step that removes what was created when the pull request closes. The workflow has no "pull request closed" trigger. |
| Only Node is set up | The workflow sets up Node only. Other tools come unpinned from the runner image, or must be squeezed into the single install command (the Databricks CLI, a pinned Python or Java, Terraform). |
| The agent cannot look at the service | It cannot read a schema, list a catalog or run the Databricks CLI. It writes code against a service it has never seen and learns of mistakes only from failing tests. |
| Local runs have the opposite problem | On a member's computer the agent has that person's access. If the machine holds a production Databricks or database login, the agent can reach it. |
| The network-limits draft would close the door further | The draft in PR 8 gives the trusted tests no network and no Docker. That is right for safety, and it breaks Testcontainers and any test that calls a service. Its owner decision 5 is this same question. |

## How other platforms handle it

The common pattern is the same everywhere: a person declares the environment once, a trusted set-up phase prepares it, and the agent then works with as few credentials as possible.

| Platform or tool | How outside services are provided | How credentials are handled | What we can take from it |
| --- | --- | --- | --- |
| [GitHub Copilot cloud agent](https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/customize-cloud-agent/customize-the-agent-environment) | A `copilot-setup-steps.yml` job on the default branch runs before the agent. It honours `steps`, `services`, `runs-on`, `permissions` and a timeout, so a Postgres service container can sit next to the agent. | [Agent secrets](https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/customize-cloud-agent/configure-secrets-and-variables) are a separate store. They reach the agent as environment variables. It has no access to the Actions secrets. | Set-up declared by people on the default branch. A separate, smaller secret store for the agent. |
| [OpenAI Codex cloud](https://learn.chatgpt.com/docs/environments/cloud-environment) | A set-up script runs when the container is made, with internet on. | Secrets "are only available to setup scripts" and "are removed before the agent phase starts". Agent internet is off by default. | The strictest model: credentials for set-up only, none for the agent. |
| [Devin](https://docs.devin.ai/product-guides/secrets) | A repository blueprint with set-up commands, saved as a snapshot. | Secrets have scopes (organisation, repository, session). They are bound only to the command that needs them, with an optional approval before each use. Advice: a dedicated account for the agent on each service. | Dedicated, low-right accounts. Approval before a secret is used. |
| [GitHub Actions service containers](https://www.freecodecamp.org/news/how-to-run-integration-tests-with-github-service-containers/) | `services:` under a job starts a container (Postgres, Redis) with a health check. GitHub removes it when the job ends. | A throwaway password in the workflow. No real secret. | The simplest way to give tests a real Postgres. |
| [Testcontainers](https://dotnet.testcontainers.org/cicd) | The test code starts its own containers. Docker is already on GitHub-hosted runners. | None needed. | Works with no change to the factory, as long as tests may use Docker. |
| [Neon branching](https://neon.com/docs/guides/branching-github-actions) | One action creates a database branch per pull request and returns its address. Another deletes it when the pull request closes. | One API key as a repository secret. | The create, use, delete shape for a per-change database. |
| [Lakebase branching](https://docs.databricks.com/aws/en/oltp/projects/manage-branches) | `databricks postgres create-branch` makes a copy-on-write branch with a time limit of up to 30 days, after which it deletes itself. A [team with about 100 pull-request databases](https://databricks.com/blog/lakebase-branching-cicd-lessons-100-pr-databases) reports a branch ready in under a minute. | That team runs pipelines as a service principal with short-lived tokens: "There are no long-lived database passwords in CI." Their rule: "Always set a TTL." | A per-change branch with a time limit, so a missed clean-up fixes itself. |
| [Databricks bundles with GitHub Actions](https://docs.databricks.com/aws/en/dev-tools/ci-cd/github) | `databricks bundle validate`, then `bundle deploy` to a named target, then `bundle run`. [Development mode](https://docs.databricks.com/aws/en/dev-tools/bundles/deployment-modes) prefixes resource names and pauses schedules. | Recommended: GitHub sign-in by OIDC (`DATABRICKS_AUTH_TYPE: github-oidc`, `id-token: write`) for a service principal. "To avoid storing `SP_TOKEN`, use workload identity federation instead." | Validate, deploy to a dev target, run. No stored token. |

Databricks now calls Asset Bundles "Declarative Automation Bundles" in its documentation. The commands are unchanged.

## Options

Outside services come in three levels, and each level needs a different answer.

| Level | Example | Needs a client credential |
| --- | --- | --- |
| 1. A stand-in on the runner | Postgres in a container for an app that uses Postgres or Lakebase; an emulator for cloud storage; Spark in local mode | no |
| 2. A real, private copy for one change | a Lakebase or Neon branch; a bundle deployed under a per-change name to a dev target | yes, limited to the sandbox |
| 3. The shared staging deploy | what `deploy.command` does today | yes |

Four ways to support them:

| Option | What it is | For | Against |
| --- | --- | --- | --- |
| A. Recipes only | No factory change. The client's test command uses Testcontainers. The client's deploy command runs `bundle validate`, `bundle deploy` and `bundle run`. We write the recipes down and try them. | Nothing to build. Usable now. | Covers level 1 by luck and level 3 only. The bundle meets the workspace after all approvals. No clean-up. Breaks when network limits are enforced. |
| B. Declared services and set-up | `factory.yaml` gains `services` (rendered as GitHub service containers), a trusted set-up list for tools, and a short list of plain variables the tests may see, such as a localhost database address. | Level 1 done properly. No credential involved. Fits the network-limits draft, because tests only talk to named local ports. | Stand-ins only. A Postgres container is not Lakebase, and nothing stands in for a Databricks workspace. |
| C. A guarded sandbox stage | Three new trusted commands: `sandbox.up` (make the branch, deploy the bundle to a dev target), `sandbox.check` (run the integration tests and `bundle validate`), `sandbox.down` (delete it). They run in their own job and GitHub environment with short-lived sandbox credentials, after verify and before the deploy approval (on the high tier, before the named reviewer). The result is evidence, and a failure goes back to the builder. | Level 2. The agent's work is proven against the real service before people spend time on it. Clean-up and a time limit are built in. | Real work in the trusted shell. Code from the pull request runs with a client credential. The deploy does that today too, but only after a person approves. Needs a new stage, a clean-up trigger and a sweep job. |
| D. Give the agent the credentials | The agent gets dev credentials or a Databricks tool server, as Copilot and Devin allow. | The agent can explore and fix by itself. Least to build. | Breaks the factory's first rule: the agent is untrusted and holds no client credential. Ticket text could steer an agent that holds a database login. Rejected. |

A middle way for the "agent cannot see the service" gap, without option D: a trusted step writes a read-only snapshot (table definitions, the bundle's resolved settings) to a file the agent may read. The agent sees the shape and never holds a login.

## Recommendation

Do A now, build B next, design C as its own project when a Databricks or database client is in sight, and never do D. The factory stays generic: it runs commands the client names, and we ship recipes for Postgres, Lakebase, Neon and bundles. No vendor code goes into the factory.

1. **Now, no code: recipes and one real try.** Add an "Outside services" page to the onboarding guide with the Testcontainers recipe and a bundle deploy recipe (`bundle validate`, `bundle deploy -t dev`, `bundle run`, signed in by OIDC). Try a Postgres test with Testcontainers once on the trial repository, so "may work" becomes "seen" or "fails".
2. **Next, small: declared services and set-up (B).** Tests get a real local Postgres with no credential. This is also the form that survives enforced network limits.
3. **Then, a project: the sandbox stage (C).** One private Lakebase branch and one bundle deployment per change, checked before people approve the deploy, removed when the pull request closes, with a time limit as the safety net.
4. **Later: the read-only snapshot for the agent.**

A sketch of the config after steps 2 and 3. Names are proposals, not built:

```yaml
stack:
  setup:                       # trusted steps, default branch only
    - python: "3.12"
    - databricks-cli: "0.250.0"
  services:
    postgres:
      image: postgres:16
      port: 5432
  testEnv:                     # plain values only, never secrets
    DATABASE_URL: postgres://test:test@localhost:5432/test

sandbox:
  environment: factory-sandbox # its own GitHub environment
  identity: oidc               # short-lived sign-in, no stored token
  up: scripts/sandbox-up.sh    # read from the default branch; create branch, bundle deploy -t dev
  check: scripts/sandbox-check.sh
  down: scripts/sandbox-down.sh
  ttlHours: 24
```

How a Databricks change would then move:

1. Build and trusted tests run against the local Postgres. No credential.
2. After verify, `sandbox.up` creates a Lakebase branch named after the change, with a time limit, and deploys the bundle to the dev target under a per-change prefix.
3. `sandbox.check` runs `bundle validate`, the migrations and the integration tests against that branch. The result is recorded as evidence. A failure goes back to the builder like a failed test.
4. People review and approve. The staging deploy runs as today.
5. When the pull request merges or closes, `sandbox.down` deletes what `sandbox.up` recorded. A new weekly sweep job removes anything left over.

A per-change database also fixes a problem the factory has today: it deploys before merge, so two open changes with different migrations would both alter one shared staging database.

## Security trade-offs

The sandbox stage runs code the agent wrote with a client credential, so the design must assume that credential is lost to any pull request and keep the damage inside the sandbox.

### Credentials

| Who | What it holds | Why |
| --- | --- | --- |
| The agent | its AI sign-in and the GitHub job token, as today | untrusted; ticket text can steer it |
| Trusted tests | nothing, plus the plain `testEnv` values | the evidence stays clean and a local database needs no secret |
| Sandbox stage | a short-lived sign-in that can only reach the sandbox | it runs pull-request code |
| Staging deploy | `deploy.secrets`, after a person approves, as today | unchanged |

- **Every sandbox step shows the credential to pull-request code.** `bundle validate` and `bundle deploy` read the pull request's `databricks.yml`, bundle build commands run on the runner, and the migrations and tests are the change's own code. Guarding the scripts does not change this. So the only real limit is what the sandbox identity can reach.
- **Short-lived sign-in first.** Databricks recommends GitHub OIDC for a service principal, so no token is stored. The sign-in must be tied to this repository and to the sandbox GitHub environment, so no other job can get it. The `id-token: write` right goes on the sandbox job only, never on the agent's job.
- **The GitHub sign-in token must be swapped before client code runs.** A job with `id-token: write` can ask GitHub for new tokens for any audience. The trusted step must trade its token for a sandbox token first, then remove the request variables from the environment. The client's other cloud trusts for this repository must be pinned to an environment name, or pull-request code could use them. Like other secrets on the runner, the variables may still be readable through `/proc` until untrusted code runs as a separate account (the network-limits draft).
- **The sandbox identity must not reach production.** It may create branches in one dev project and deploy to one dev target. The client sets this up; the factory cannot check it.
- **No production data by default.** A Lakebase or Neon branch copies its parent's data. A branch of production puts real customer data in front of agent-written code. Branch from a seeded or masked dev branch.
- **Tokens made at run time can leak into evidence.** The scrubber masks secret values it knows. A token minted during the run is not known to it, and evidence on a public repository is public. The sandbox step must register every minted token for masking before it runs client code.
- **The sandbox job holds little else.** It is its own job, with a read-only GitHub token and no AI sign-in.
- **Only verified code is checked.** Like the deploy, the stage must refuse any commit other than the one verify recorded. Its result is a quality check, not a security gate: the code under test could fake a pass, as with the trusted tests.
- **Clean-up never runs pull-request code.** `sandbox.down` must not check out the pull request and run `bundle destroy` from its files. That would run unreviewed code with the credential after the pull request has closed. `sandbox.up` writes a trusted record of what it made (branch name, deployment path), and `down` and the sweep delete only that.
- **Scripts come from the default branch.** The sandbox scripts are read from the default branch, as `factory.yaml` is. The factory's list of protected paths is fixed in the code today (`src/install/install.ts`), so a client cannot add its own.
- **Rules for `services` and `testEnv`.** Both live in `factory.yaml`, so a pull request cannot change them. Values are plain text: no `${{ }}`, no registry credentials, no secret. Images are pinned by digest. The same plain values are set for the agent's own test runs. Service images and set-up tools are third-party items under the 180-day review rule (`docs/third-party.md`).
- **Local runs are the weak spot.** On a member's computer the agent has that person's access, including any saved Databricks or database login. The factory cannot enforce anything there. The advice stays: run in a container that holds only a dev login.

### Network

This design leans on the network-limits draft in PR 8 and changes three things in it:

- **Declared services fit the draft.** GitHub starts the service containers, not the agent's code. Tests then need only named local ports. The draft has that mechanism, but today it names only the proxy's port and the app's port, so each service port must be added.
- **Testcontainers does not fit.** It needs Docker, and Docker on the runner is root by another door. The draft runs tests as an account without Docker in both `report` and `enforce` mode, so Testcontainers works only while the limits are `off`. After that a client moves to declared services. This proposes an answer to the draft's owner decision 5.
- **The sandbox stage needs a host list of its own**, such as the workspace address and the database address. Two limits: the draft's proxy carries only web traffic (HTTP, and tunnels to ports 443 and 22), and Postgres speaks its own protocol on port 5432, so a database address needs a firewall rule, not the proxy. And like the deploy, the stage runs as the runner's user in version 1, so its list can only report, not enforce. An automatic sandbox stage would then run unreviewed code with a credential and an open network.

### Cost and left-overs

- Every sandbox gets a time limit when it is created. Lakebase deletes an expired branch by itself.
- Clean-up runs when the pull request closes, and a weekly sweep removes what is left. Both are new: the workflow has no "pull request closed" trigger, and today's health job only checks the config, with no environment and no sign-in.
- A bundle run can start paid compute in the client's workspace. The stage needs a time limit and a cap on runs per change, like the agent's run limits.

### What stays true

No new right for the agent. The config and the sandbox scripts come from the default branch. People still approve the spec, the plan and the staging deploy.

## Decisions only the owner can make

1. **The path: A now, B next, C as a project, never D.** Recommendation: yes. The other choice is to stay with recipes only until a client asks.
2. **May the sandbox stage run without a person's approval each time?** It runs agent-written code with a client's dev credential. Recommendation: approval by default, as for the deploy. A client may switch to automatic when the identity is sandbox-only and the data is not production. Automatic is what makes the stage useful as fast feedback to the builder. It also means no person has seen the code before it runs with a credential.
3. **Sandbox data.** Recommendation: the factory's guide says "never branch from production", and a client who wants production-like data signs off on it in writing. The factory cannot check what a branch contains.
4. **Stored tokens.** Recommendation: OIDC first. A stored secret is allowed only as a GitHub environment secret, for services that offer no short-lived sign-in.
5. **Docker in tests.** Recommendation: declared services are the supported way. Testcontainers is allowed only while network limits are off. This is a proposed answer to decision 5 of the network-limits draft, which the owner still decides there.
6. **A read-only snapshot of the service for the agent.** It gives the agent more information, which falls under the "ask first" rule. Recommendation: yes, later, as a file written by a trusted step. Never a live login.
7. **Generic commands or built-in support for named vendors.** Recommendation: generic commands plus recipes. Built-in Lakebase or Neon support would add vendor code, third-party reviews and workflow size.
8. **Where the sandbox stage sits.** Recommendation: a new stage after verify with its own approval gate, before the deploy approval. The other place is after the deploy approval, which is safer and loses the early feedback.
9. **Network for the sandbox stage.** In version 1 of the network-limits draft its host list would only report. Recommendation: no automatic sandbox runs until that stage runs as an account without `sudo` and its list is enforced.
10. **Service images and set-up tools under the third-party rule.** Recommendation: yes, with a registry entry and the 180-day review.
11. **A place to prove it.** Step 1 needs nothing new. Steps 2 and 3 need a trial app that uses Postgres, and step 3 needs a Databricks workspace with Lakebase. Does the owner have one for trials, and may its cost count against the trial budget?

## Not verified

- That Testcontainers works inside the trusted test step today. Docker is on the runner, but nobody has run it there.
- That `bundle validate` fails without a workspace sign-in. The Databricks authentication page lists it with `deploy`, `run` and `destroy`, but does not say so outright.
- That the change id reaches the deploy command. It is in the job's environment, but this is not documented or tested.
- That a test run as the draft's code account can reach a service container's mapped port when only loopback is allowed. Docker forwards that port to a bridge address.
- Lakebase limits on the number of branches, and whether a free Databricks workspace offers Lakebase.
- Everything the network-limits draft itself marks as not verified.

## Sources

- Factory code at `main` (commit 11043ad) and the network-limits draft on the PR 8 branch.
- [Copilot cloud agent: customize the environment](https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/customize-cloud-agent/customize-the-agent-environment) and [secrets and variables](https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/customize-cloud-agent/configure-secrets-and-variables)
- [Codex cloud environments](https://learn.chatgpt.com/docs/environments/cloud-environment)
- [Devin secrets](https://docs.devin.ai/product-guides/secrets)
- [Lakebase: manage branches](https://docs.databricks.com/aws/en/oltp/projects/manage-branches) and [lessons from 100 pull-request databases](https://databricks.com/blog/lakebase-branching-cicd-lessons-100-pr-databases)
- [Databricks: GitHub Actions](https://docs.databricks.com/aws/en/dev-tools/ci-cd/github), [bundle deployment modes](https://docs.databricks.com/aws/en/dev-tools/bundles/deployment-modes) and [bundle authentication](https://docs.databricks.com/gcp/en/dev-tools/bundles/authentication)
- [Neon: branching with GitHub Actions](https://neon.com/docs/guides/branching-github-actions)
- [Testcontainers in CI](https://dotnet.testcontainers.org/cicd) and [GitHub service containers](https://www.freecodecamp.org/news/how-to-run-integration-tests-with-github-service-containers/)
