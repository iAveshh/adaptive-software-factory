# Cloud integrations in the factory, for any client: services, VMs, deploy targets and the client's own CI (2026-12-20)

Status: draft for the owner, revised on 2026-12-20 after an independent review by a separate Opus agent (CONCERNS, 15 findings, all applied; see "Review"), then widened the same day at the owner's request to cover deploy targets (App Service, Lambda, Cloud Run and others), the split between the factory owner's catalog and the project's needs, and working beside the client's own CI and CD; the widened version had a second Opus review. Not approved, not planned, not built. Nothing in it was run. Researched and written by Opus. Read against the code at `main` (commit 11043ad), the outside-services draft (factory PR 10, `docs/superpowers/specs/2026-12-20-outside-services-design.md`) and the network-limits draft (factory PR 8, `docs/superpowers/specs/2026-12-20-network-limits-design.md` on that branch). Web pages were read on 2026-12-20.

**What this replaces.** The PR 10 draft answered the question for Databricks, Lakebase, Postgres and bundles. The owner then said those were only examples: the factory must support cloud services and VMs in general (any cloud, managed databases, data platforms, VMs), in a way teams can use mostly out of the box with small changes. This document is that general design. It keeps PR 10's trust rules and its sandbox stage, and replaces its "every client writes its own scripts" with a shared, tested catalog of **packs**. PR 10's Databricks material becomes one worked example (appendix A). The owner then stressed that the factory "is nothing without cloud integrations": factory owners and users must be able to plug in App Service, serverless, databases and similar platforms easily, beside the client's own CI. The sections "Two audiences", "Deploy targets" and "The client's own CI and CD" answer that.

## Short answer

Every serious platform we looked at (GitHub Copilot's cloud agent, OpenAI Codex, Devin, HashiCorp, Snowflake, Databricks, Google Cloud) converges on the same five ideas:

1. **People declare the environment once, in a file, on the default branch.** A trusted set-up phase builds it. The agent works inside it.
2. **Fake it locally first, use the real thing for one change second, share staging last.** Emulators and service containers for tests; a private, short-lived copy of the real service (a database branch, a namespaced stack, a throwaway VM) for one change; the shared staging deploy only after people approve.
3. **No stored cloud keys.** CI signs in with short-lived tokens (GitHub OIDC, workload identity federation, Vault dynamic secrets), bound to one repository and one environment.
4. **The agent proposes; something else applies.** The agent writes code and infrastructure-as-code; a trusted pipeline plans, checks policy and cost, and applies only after people approve. The agent never holds a broad credential.
5. **Everything made for a change has a name, a tag and an expiry date,** and is removed when the change closes, with a sweeper as the safety net.

The recommended design builds exactly that into the factory, generically:

- An **environment manifest** in `factory.yaml` lists the resources an app needs (a database, a bucket, a queue, a Databricks workspace, a VM), each with a **local** stand-in for tests and an optional **sandbox** version for real checks.
- Each resource is provided by a **pack**: a small, versioned folder with a fixed contract (`pack.yaml` plus `up`, `down`, `sweep` and optional `check` and `describe` scripts). The factory ships a starter catalog, and teams add their own packs in a protected folder.
- One **identity** layer turns the job's GitHub OIDC token into a short-lived, sandbox-only cloud credential, for any provider that supports it.
- A guarded **sandbox stage** after verify creates the change's resources (strong identities never meet the change's code; only a narrow `run` identity does), runs the client's integration checks, records evidence and leaves the resources until the pull request closes or their time limit passes.
- The **agent never holds a cloud credential.** It gets a read-only snapshot written by a trusted step, and infrastructure plans as evidence.
- The **project declares needs by type** (`postgres`, `object-store`, `web-app`); the **factory owner picks a profile** (`aws-standard`, `azure-standard`, `gcp-standard`, `databricks`) that maps each type to a pack per environment, as Score, Radius and Crossplane do. Changing cloud changes the profile, not the project.
- **Deploy targets are packs too:** App Service, Container Apps, Functions, Lambda, ECS, Cloud Run, Kubernetes, Vercel and Databricks, each with a per-change preview in the sandbox account (an app or slot, an alias, a tagged revision; restricted address by default) and the real staging deploy after approval.
- **The client's own CI stays the judge.** The factory reads the client's checks on the verified commit from any CI that reports to GitHub, sends failures back to the builder, and can hand the deploy to the client's own CD instead of doing it.

In the factory's own config, a team that uses a catalog pack fills in three to six values (an account id, a role, a region, a parent branch). The real set-up work is on the client's cloud side: a dedicated sandbox account or project, three trust rules, the roles and a budget. The factory ships a **bootstrap module per cloud** that creates all of that in one reviewed apply, so this too is mostly out of the box (see "Effort"). Anything the catalog does not cover is either an OpenTofu/Terraform module the client writes (the generic pack runs any module per change) or a short script pack.

## Contents

[What changed from PR 10](#what-changed-from-pr-10) · [How the industry handles it](#how-the-industry-handles-it) · [Best practices](#best-practices-we-adopt) · [Options](#options) · [Recommended architecture](#recommended-architecture) · [Two audiences](#two-audiences-the-factory-owners-catalog-and-the-projects-needs) · [Deploy targets](#deploy-targets) · [The client's own CI and CD](#the-clients-own-ci-and-cd) · [Promotion](#promotion-across-environments-dev-qa-prod) · [VMs and private networks](#vms-and-private-networks) · [Security](#security) · [Rollout](#rollout) · [Owner decisions](#decisions-only-the-owner-can-make) · [Not verified](#not-verified) · [Appendix A: Databricks](#appendix-a-databricks-and-lakebase-as-a-worked-example) · [Sources](#sources)

## What changed from PR 10

| Topic | PR 10 draft | This design |
| --- | --- | --- |
| Scope | Databricks, Lakebase, Neon, Postgres, bundles | any cloud service, managed database, data platform, Kubernetes, VM |
| Local stand-ins for tests | `stack.services` (service containers) and `stack.testEnv` | the same mechanism, generalised: each resource names a local pack (service container, emulator, or nothing) and its outputs become test variables |
| Real per-change resources | three client-written scripts: `sandbox.up`, `check`, `down` | a manifest of resources, each from a pack with a tested contract; the client writes only the integration check command |
| Vendor knowledge | recipes in the onboarding guide, no vendor code | vendor knowledge lives in packs, outside the factory core; the core stays vendor-free |
| Sign-in | "OIDC first" for Databricks | one identity layer with adapters for AWS, Azure, Google Cloud, Vault, Databricks, Snowflake and a static-secret fallback |
| Clean-up record | a trusted record written by `sandbox.up` | a ledger in the client's sandbox account that only trusted jobs can write, checked against tags and a name prefix; a resource is deleted only when all three agree |
| Infrastructure changed by the agent | not covered | plans are evidence, policy and cost checks run before any apply, infrastructure paths raise the tier |
| VMs | not covered | a VM is a resource kind: built from an image, reached without inbound SSH, tagged and expired like any other |
| Private networks | not covered | runner placement is a client choice: GitHub-hosted (default), GitHub-hosted with private networking, or the client's own short-lived runners |
| Agent's view of the service | a read-only snapshot, later | the same, through each pack's `describe` script; live read-only tool servers stay out of version 1 |
| Kept unchanged | the trust rules, the sandbox stage's place after verify, "no production data", "clean-up never runs pull-request code", "scripts come from the default branch", the network-limits interplay | |

## How the industry handles it

### Defining the environment

| Who | How the environment is declared | Credentials during set-up vs. agent work |
| --- | --- | --- |
| GitHub Copilot cloud agent | `copilot-setup-steps.yml`, a GitHub Actions job on the default branch that runs before the agent; it honours `steps`, `services`, `runs-on`, `permissions` | a separate "Agents" secret store; Actions secrets are not readable. The agent's token is scoped to its own repository. Its firewall limits the agent's internet, but not set-up steps or MCP servers |
| OpenAI Codex cloud | a set-up script per environment, run with internet on | secrets reach the set-up script only and are removed before the agent phase. Agent internet is off by default; when on, an allowlist, and it can be limited to `GET`, `HEAD` and `OPTIONS` |
| Devin | a repository blueprint with set-up commands, saved as a snapshot | scoped secrets (organisation, repository, session), optional approval before each use, and the advice to give the agent its own low-right account on each service |
| Claude Code on the web | an environment with a set-up script, variables and a network policy chosen by a person | variables are set by the person; network policy is an allowlist or open |
| Dev containers (Codespaces, VS Code, many CI systems) | `devcontainer.json` plus reusable **Features**: versioned folders with `devcontainer-feature.json` and `install.sh`, options passed as variables, published to an OCI registry | not a secrets system |

Takeaway: the declaration lives on the default branch where people review it, set-up is trusted and runs first, and credentials shrink or disappear before untrusted work starts. The dev-container Feature is the clearest model for a reusable, versioned, parameterised unit: a folder, a metadata file and a script. Packs copy that shape.

### Local stand-ins

| Tool | What it stands in for |
| --- | --- |
| GitHub Actions service containers | Postgres, MySQL, Redis, Kafka and anything with an image, started by GitHub next to the job and removed after |
| Testcontainers (Java, Go, .NET, Node, Python) | the same, started by the test code; modules for databases, LocalStack, Azurite and the Google Cloud emulators |
| LocalStack | most AWS services (S3, SQS, DynamoDB, Lambda and more) |
| Azurite, Cosmos DB emulator | Azure Storage, Cosmos DB |
| Google Cloud emulators | Pub/Sub, Firestore, Bigtable, Spanner, Datastore |
| MinIO, Spark in local mode, DuckDB | S3-compatible storage, Spark jobs, warehouse-style SQL |

Takeaway: for most cloud services a stand-in exists and costs nothing. It is the right default for the trusted test run, which must stay free of credentials. Stand-ins drift from the real service (IAM, quotas, managed features), which is why a real check per change is still worth having.

### Real, private resources for one change

| Pattern | Examples | Shape |
| --- | --- | --- |
| Database branch or clone | Neon and Lakebase branches, Supabase and PlanetScale branches, Snowflake zero-copy clones (`CREATE DATABASE ..._pr_<n> CLONE ...`), a BigQuery dataset per change | seconds to create, copy-on-write, a time limit where offered; deleted when the pull request closes |
| Infrastructure-as-code stack per change | Terraform/OpenTofu workspace or state key per change, Pulumi stack per change; HCP Terraform "ephemeral workspaces" destroy their resources at a set time or after inactivity | any cloud resource, slower (minutes), needs clean-up discipline |
| Kubernetes namespace or virtual cluster per change | Argo CD ApplicationSet pull-request generator, vcluster, Okteto, Signadot, Qovery | cheap for apps that already run on Kubernetes |
| Platform-native dev targets | Databricks bundle `development` mode (prefixed names, paused schedules) | per-change names inside one shared dev workspace |
| Throwaway VM | an image built by Packer, a VM per change from IaC, reached through AWS Systems Manager, Google IAP or Azure Bastion rather than open SSH | minutes; must be tagged and expired |

Takeaway: the shape is always **create, use, delete, with a name derived from the change and a time limit as the safety net**. Snowflake's own tutorial runs clean-up "for every closed pull request", merged or not; the Lakebase team's rule is "always set a TTL".

### Credentials

| Practice | Who recommends it |
| --- | --- |
| GitHub OIDC to the cloud, no stored keys | GitHub (AWS, Azure, Google Cloud, HashiCorp Vault and others), Databricks ("use workload identity federation instead" of a stored token), Snowflake (a service user with `WORKLOAD_IDENTITY = (TYPE = OIDC ...)`, "a short-lived token for each workflow run") |
| Trust bound to repository and environment | the trust rule must check the token's `sub` (for example `repo:org/repo:environment:factory-sandbox`) and `aud`. Datadog Security Labs gathered over 500 AWS role names and could take over "a number of" roles whose rules lacked a `sub` check; per that article, AWS has refused new roles of that kind since June 2025, but old ones remain |
| Dynamic secrets for things without federation | HashiCorp Vault: credentials that "don't exist until a user or system reads them", minutes to hours, revoked after use; database, AWS, Azure and Google Cloud engines |
| The agent never sees the secret | auth proxies for agent sandboxes (LangSmith, Docker sandboxes, Infisical Agent Vault): the proxy adds the header on the way out, "the sandbox code does not need to know the API key", and fails closed |
| One low-right identity per agent | Devin; Google Cloud ("grant the agent only the IAM roles" it needs, and "use a deny policy to prevent read-write tool access to production resources") |

### The agent's view of the cloud

Every major cloud now ships tool servers (MCP) for agents: AWS, Azure, Google Cloud, plus database-level ones (AlloyDB, Cloud SQL) and the Terraform MCP server. Microsoft documents using the Azure MCP server with Copilot's cloud agent. The guidance that comes with them is consistent: a dedicated identity, read-only by default, deny rules for production, periodic review of the tool list, and screening of tool results for prompt injection. Our rule is stricter (the agent holds no client credential), so we take the useful part, **context**, without the credential: a trusted step writes a read-only description the agent reads as a file.

### Infrastructure changed by agents

HashiCorp's position is the clearest statement of the industry norm: the agent may propose a change, but "a run produces a plan (the proposal), and the apply (the mutation) happens only after the controls clear"; the agent should not "approve its own change, weaken policy, hold broad credentials"; its self-checks are not a control. Policy as code (OPA/Conftest, Checkov, Sentinel) and cost estimates (Infracost) run on the plan before anyone approves. This fits the factory's model directly: the agent writes `.tf` files, the trusted pipeline plans them, and people approve.

### Clean-up and cost

| Practice | Examples |
| --- | --- |
| Expiry at creation | Lakebase branch time limit, HCP Terraform ephemeral workspaces, `expires` tags |
| Clean-up on pull-request close | Neon and Snowflake tutorials, Argo CD pull-request generator |
| A scheduled sweeper by tag | aws-nuke, cloud-nuke, Cloud Custodian |
| Cost shown before apply | Infracost on the pull request |
| Budgets and alerts in the account | AWS Budgets, Azure cost alerts, Google Cloud budgets, in a dedicated sandbox account or project |

### Isolation of the code that runs

Agent sandboxes (E2B, Daytona, Modal, Docker sandboxes) use microVMs (Firecracker) or gVisor with an egress allowlist. For us the equivalent is the GitHub runner, which is already a fresh VM per job, plus the network-limits draft (PR 8), which adds a separate account without `sudo` and per-run allowlists.

## Best practices we adopt

1. **Declare, don't script per run.** The environment is data in `factory.yaml`, read from the default branch.
2. **Four levels of realism, cheapest first:** none (pure unit tests), local stand-in, per-change sandbox, shared staging.
3. **The trusted test run stays credential-free.** Only local stand-ins there.
4. **No long-lived cloud keys.** OIDC or workload identity first; Vault or a GitHub environment secret only where the service offers nothing else.
5. **Trust rules pinned to `repo` and `environment`.** The factory's doctor command checks what it can.
6. **A dedicated sandbox account, project or subscription,** with no route to production and a budget.
7. **The agent proposes, the pipeline applies.** The agent never holds a cloud credential; it reads snapshots and plans.
8. **Name, tag, expire.** Every resource carries the change id and an expiry time. Clean-up on close, sweeper weekly.
9. **Clean-up never runs pull-request code.**
10. **Policy and cost checks before apply** for infrastructure-as-code.
11. **No production data in sandboxes** unless the client signs off in writing.
12. **Vendor knowledge outside the core.** The factory core knows the contract, not the clouds.
13. **Needs by type, recipes by environment.** The project says what it needs; the factory owner's profile says how each environment provides it.
14. **Use the platform's own preview mechanism** (slots, aliases, tagged revisions, preview deployments) rather than inventing one.
15. **The client's CI is the final judge, through pull-request checks.** The factory never takes the client's pipeline secrets, and the client keeps secrets away from factory branches until they are verified, as for fork pull requests.

## Options

| Option | What it is | For | Against |
| --- | --- | --- | --- |
| A. Generic scripts and recipes (PR 10) | the client writes `up`, `check`, `down`; we publish recipes | nothing to build in the core beyond the stage | every client rewrites tagging, expiry, naming, clean-up and sign-in; mistakes there are security bugs; not "out of the box" |
| **B. Packs with a fixed contract, plus a generic infrastructure-as-code pack (recommended)** | the factory defines the contract and runs the lifecycle; a starter catalog of tested packs; OpenTofu/Terraform pack for anything else; script packs for the rest | out of the box for common services; safety rules (naming, marks, expiry, the ledger, split identities, masking) enforced once by the runner, not per client; vendor code stays out of the core; extensible | we maintain a catalog (third-party reviews, version pins, a real account per cloud for conformance tests); a bad pack is trusted code |
| C. Adopt an outside environment platform | HCP Terraform, Crossplane, Qovery, Bunnyshell, Signadot and similar | mature lifecycle, UI, cost features | adds a paid or hosted dependency per client; several pass through a vendor's systems, against "nothing passes through the consultant's systems"; does not cover databases and data platforms evenly. Packs can still call these where a client already has one |
| D. Give the agent cloud access (MCP servers, dev credentials) | as Copilot and Devin allow | the agent explores and fixes alone | breaks the first rule: the agent is untrusted. Rejected for version 1; a read-only, proxy-brokered variant is a later owner decision |

## Recommended architecture

```
                  factory.yaml (default branch)
                  environments: identities, resources, allow, policies, ledger
                               |
         +---------------------+----------------------+
         |                     |                      |
   trusted tests          sandbox stage          staging deploy
   (local packs:          create -> run -> record (deploy.command,
   service containers,    (no PR code / PR code   unchanged)
   emulators; no creds)    / no PR code)
                               |
                identity per GitHub environment: OIDC -> short-lived,
                sandbox-only credential; strong identities never meet PR code
                               |
                  client's sandbox account (one per repository)
                  every resource: fx-<repo>-<change> prefix, marks, ledger entry
                               |
     PR closed -> down (ledger + prefix + marks)   daily -> sweep (same rule)

   agent: no credential of its own; reads framed snapshots and scrubbed plans
```

### The four levels

| Level | Example | Credential | Where it runs |
| --- | --- | --- | --- |
| 0. None | unit tests with fakes | none | trusted tests |
| 1. Local stand-in | Postgres container, LocalStack, Azurite, Pub/Sub emulator, Spark local | none | trusted tests and the agent's own test runs |
| 2. Per-change sandbox | DB branch, Snowflake clone, namespaced IaC stack, bundle dev target, throwaway VM | short-lived, sandbox-only | sandbox stage |
| 3. Shared environments | today's `deploy.command`; after P1, dev, QA and production (see "Promotion") | one identity per environment, after approval | deploy job; after P1, the post-merge pipeline |

A client may use only level 1, only level 2, or both. Level 1 alone is valid and is the default for the starter templates.

### Two audiences: the factory owner's catalog and the project's needs

The owner's point is that every real app sits on cloud platforms: an App Service or Lambda to run on, a managed database, storage, a queue. The people who set the factory up for a client (the consultant, or a client's platform team: the **factory owner**) and the people who use it day to day (the **project team** and the agent) need different things. The industry has a name for this split, and three open projects show the same shape:

| Project | What the app team writes | What the platform team writes |
| --- | --- | --- |
| [Score](https://docs.score.dev/docs) (CNCF sandbox) | `score.yaml` next to the code: containers, and `resources` by type (`postgres`, `dns`, `route`) with placeholders such as `${resources.db.host}` | the implementation and provisioners that turn each type into the real thing for a target (Compose, Kubernetes, Cloud Run). Score "draws a line between developer-owned workload configuration and platform-owned infrastructure configuration" |
| [Radius](https://opensource.microsoft.com/blog/2025/06/30/expanding-platform-engineering-capabilities-with-radius-resource-types/) (Microsoft, CNCF) | the app and its dependencies, by resource type | resource types and **recipes** (existing Terraform or Bicep); "a single Radius Resource Type can have different Recipes depending on the Environment" |
| [Crossplane](https://docs.crossplane.io/v2.0/composition/composite-resources) | a small namespaced composite resource (formerly a claim): "a Postgres, size small" | the composite resource definition and the composition that builds it on a given cloud |

Humanitec and Backstage's software templates sell or package the same idea. The lesson for us: **the project declares what it needs by type; the factory owner decides, per environment, which pack provides it.** Switching a client from AWS to Azure changes the owner's choice, not the project's code or manifest.

So the manifest has two layers:

```yaml
# factory.yaml: written by the project team, short
environments:
  profile: azure-standard           # chosen by the factory owner for this client
  needs:
    db:    { type: postgres, size: small }
    files: { type: object-store }
    web:   { type: web-app, runtime: node-22 }
```

```yaml
# a profile: written once by the factory owner, reused across that client's repositories
# (shipped profiles: aws-standard, azure-standard, gcp-standard, databricks, local-only)
types:
  postgres:
    local:   { pack: container@1, image: "postgres:16@sha256:..." }
    sandbox: { pack: neon-branch@1, identity: neon, parent: dev-seed }
    envs: { dev: { pack: opentofu-stack@1, module: modules/azure-postgres, identity: dev } }
  object-store:
    local:   { pack: azurite@1 }
    sandbox: { pack: opentofu-stack@1, module: modules/azure-storage }
  web-app:
    sandbox: { pack: azure-app-service@1, preview: app-per-change, plan: fx-sandbox-plan }  # in the sandbox account
    envs: { dev: { pack: azure-app-service@1, app: shop-dev, identity: dev } }
identities: { ... }                  # as in the full manifest below, plus one per shared environment (see "Deploy targets" and "Promotion")
allow: { ... }
ledger: { ... }
production: [ ... ]
```

The factory expands `needs` with the profile into the full manifest shown next. Rules:

- **The profile owns** `identities`, `allow`, `ledger`, `production` and `policies`. A project's `factory.yaml` may not set or override them; the config check refuses it.
- **A project may add** a resource the profile does not cover by writing it out in full under `resources`, using the profile's identities. A name used in both `needs` and `resources` is refused, not merged.
- **Distribution.** A profile is a file. Version 1 copies it into each repository's `factory-packs/profiles/` and records its hash in `factory.yaml`, so every repository is self-contained and nothing passes through the consultant's systems. Fetching a hash-pinned profile from a central repository of the client is a later option (decision 19).
- **Who can change it.** `factory-packs/` is a protected path, so the agent cannot change it. Anyone with write access can still change it in a person's pull request, so the bootstrap adds a CODEOWNERS rule naming the factory owner for `factory-packs/` and `factory.yaml`. The variable names stay `FACTORY_<NEED>_<OUTPUT>` at every level, which is what lets the same code run against a local container, a sandbox branch and the staging database.

### The environment manifest

The full form, which a profile expands `needs` into, and which a project may also write by hand. A sketch: names are proposals, not built. Every field the rest of this document relies on is here.

```yaml
environments:
  production:                         # names packs must refuse as targets (a seatbelt, not a control)
    - arn:aws:iam::999988887777:root
    - dbc-prod.cloud.databricks.com
  iacPaths: [infra/**, "**/*.tf", databricks.yml]   # raise the tier to high (decision 7)

  identities:                         # how trusted jobs sign in; never given to the agent
    sandbox-create:  { adapter: aws-oidc, roleArn: arn:aws:iam::111122223333:role/fx-create,  region: eu-west-1 }
    sandbox-run:     { adapter: aws-oidc, roleArn: arn:aws:iam::111122223333:role/fx-run,     region: eu-west-1 }
    sandbox-cleanup: { adapter: aws-oidc, roleArn: arn:aws:iam::111122223333:role/fx-cleanup, region: eu-west-1 }
    sandbox-read:    { adapter: aws-oidc, roleArn: arn:aws:iam::111122223333:role/fx-read,    region: eu-west-1 }
    neon:            { adapter: env-secret, secret: NEON_API_KEY }   # no federation offered

  ledger: { pack: aws-ledger@1, table: fx-ledger }  # written only by the create and cleanup identities

  allow:                              # what packs and modules may use
    providers: [hashicorp/aws@5.80.0]  # OpenTofu providers, exact versions
    images:    [ami-0abc123]           # VM images
    vmSizes:   [t3.micro, t3.small]

  policies: [policy/baseline, policy/client]        # Conftest/OPA folders, on the default branch

  resources:
    db:
      local:   { pack: container@1, image: "postgres:16@sha256:...", port: 5432 }
      sandbox: { pack: neon-branch@1, identity: neon, project: proud-sun-123, parent: dev-seed }
    files:
      local:   { pack: localstack@1, services: [s3] }
      sandbox: { pack: opentofu-stack@1, module: infra/sandbox, state: { bucket: fx-state } }
    net:
      sandbox: { pack: opentofu-stack@1, module: infra/net }
    worker-vm:
      sandbox: { pack: vm@1, image: ami-0abc123, size: t3.small, subnet: { from: net.subnetId }, ttlHours: 4 }

  sandbox:
    approval: required                # mandatory until network limits are enforced (decision 3)
    check: npm run test:integration   # the client's integration tests, run with the outputs
    ttlHours: 24                      # default; a resource may set a shorter one
    keepUntil: closed                 # or "check": delete right after the check
    budgetUsd: 5                      # per change, from the packs' cost estimates
```

Rules:

- **Identities are split by job,** so pull-request code can never get a strong one (see "Identity"). `create` makes resources and writes the ledger; `run` is what pull-request code sees; `cleanup` deletes; `read` writes snapshots. A pack that does not name an identity uses `sandbox-create` for `up` and `sandbox-cleanup` for `down` and `sweep`.
- **Dependencies.** `{ from: <resource>.<output> }` passes one resource's output to another's input; the factory orders `up` by these links and refuses a cycle. No expression language and no `${{ }}`.
- **Outputs as variables.** Each output becomes `FACTORY_<RESOURCE>_<OUTPUT>`, upper-cased with `-` turned into `_` (`worker-vm.host` is `FACTORY_WORKER_VM_HOST`). Resource names must match `^[a-z][a-z0-9-]{0,30}$` and must not collide after that change. The same names at levels 1 and 2 mean the client's code does not care which it got. Outputs a pack marks as secret are masked and never written to evidence.
- **Local resources are part of the generated workflow.** GitHub service containers are static workflow text, so `local` packs of kind `container` are rendered at install time, like `deploy.environment` today: after changing them, re-run the install. Emulator packs that need more than an image start from a trusted step with `docker run` before the tests.

### Packs

A pack is a folder, modelled on dev-container Features:

```
packs/neon-branch/
  pack.yaml        # contract metadata
  up               # create; prints outputs as JSON
  down             # delete one change's resources
  sweep            # delete every expired resource
  check            # optional: health check after up
  describe         # optional: read-only snapshot for the agent
  README.md        # what the client's cloud admin sets up
```

`pack.yaml` declares:

| Field | Meaning |
| --- | --- |
| `id`, `version` | exact semver; the manifest pins `@major` and the install records the exact version and a hash |
| `levels` | any of `local`, `sandbox`, `shared` (deploy packs use `sandbox` for previews and `shared` for deploys to a named shared environment such as dev) |
| `inputs` | typed options with defaults (validated by the factory before anything runs) |
| `outputs` | names, and which are secret |
| `identity` | which adapters it accepts, and the least permissions each of its identities needs, written out for the client's cloud admin |
| `runsPullRequestCode` | `false` for packs whose `up` uses only the manifest's values (a database branch, a namespace, a VM from an allowed image); `true` for packs that read the change's files (`opentofu-stack`, `databricks-bundle`). It decides which job runs `up` |
| `hosts` | network hosts the scripts reach (feeds the network-limits allowlist) |
| `tools` | pinned CLIs with checksums (`neonctl`, `tofu`, `aws`, `databricks`) |
| `expiry` | `native` (the service deletes it, like a Lakebase branch time limit) or `sweep` |
| `marking` | how the pack marks what it makes: `tags`, `labels` (Google Cloud), `name` only (services without tags, such as Neon branches and Snowflake below Enterprise edition) |
| `cost` | a rough per-hour estimate, or `infracost` for IaC packs |

The contract every pack must meet, checked by a shared conformance test in the factory repository:

- **Names.** Every resource is named `fx-<repo>-<change>-<resource>` (shortened to the service's limits with a hash suffix).
- **Marks.** Where the service has tags or labels: `factory-repo`, `factory-change`, `factory-expires` with the expiry as epoch seconds (Google Cloud label values allow only lowercase letters, digits, `_` and `-`, so ISO times do not fit). Where it has none, the name carries the change, and the ledger carries the expiry.
- **Ledger first.** `up` writes each created resource's id, kind, change and expiry to the ledger before it returns. If the ledger write fails, `up` deletes what it made and fails.
- **Deletion needs three agreements.** `down` and `sweep` delete a resource only when the ledger, the name prefix and the marks (where the service has them) all agree. Anything that disagrees is reported in the health comment and left alone. A forged tag on a foreign resource is therefore never enough, and a stripped tag does not hide a resource the ledger knows.
- **`down` and `sweep` never read the pull request.** They receive the change id and read the ledger. They run from the default branch only.
- **Idempotent.** `up` twice gives the same resource; `down` on nothing succeeds.
- **Outputs on stdout as JSON, logs on stderr,** secrets registered for masking before they are printed anywhere.
- **Time-boxed.** Each script has a timeout.

**The starter catalog** (proposal, owner decision 5):

| Pack | Level | Covers |
| --- | --- | --- |
| `container` | local | any image as a service container (Postgres, MySQL, Redis, Kafka, MinIO, Mongo) |
| `localstack`, `azurite`, `gcp-emulators` | local | AWS, Azure Storage, Google Cloud emulated services |
| `opentofu-stack` | sandbox | **any cloud resource** through a module in the client's repo, one state key per change, plan with policy and cost, apply, destroy (see below) |
| `neon-branch`, `lakebase-branch` | sandbox | Postgres branches with native expiry |
| `snowflake-clone`, `bigquery-dataset` | sandbox | data warehouse per change |
| `databricks-bundle` | sandbox | bundle deploy to a dev target with a per-change prefix (appendix A) |
| `k8s-namespace` | sandbox | a namespace (or vcluster) per change on the client's dev cluster |
| `vm` | sandbox | a throwaway VM (see "VMs") |
| `aws-ledger`, `gcs-ledger`, `azure-ledger` | sandbox | the ledger store in the client's account |
| `script` | both | the escape hatch: the client's own `up`, `down`, `sweep`, run through the same contract checks |

`opentofu-stack` is what makes the design generic: any resource on any cloud that has an OpenTofu/Terraform provider works with no new pack, as long as the client writes the module. The specialised packs exist because they are much faster (seconds, not minutes), cheaper, and need no module.

**How `opentofu-stack` destroys without running pull-request code.** A plain `tofu destroy` would download the providers the pull request chose and trust a state file the pull request's apply could change. Instead, `down` runs a factory-generated root module with no resources, providers only from `allow.providers` and provider settings only from the manifest, against the change's state, and then removes only what the ledger also lists. `up` for this pack runs in the pull-request job (it applies the change's module), so its ledger entries are written afterwards by the trusted create job from the cloud's own listing of resources carrying the change's name prefix, not from the state file. Resources the module made without the prefix or marks are reported, not deleted, and the client's policy baseline refuses such a plan in the first place.

**Where packs live.** Catalog packs ship inside the factory and are installed into `.factory/packs/` with hashes checked at run time, like the shared set-up script; `.factory/` is already protected and install-owned. A client's own packs go in a new client-owned folder, `factory-packs/`, added to the protected-path list (`src/install/install.ts` and the workflow's matching list), with each pack's hash recorded in `factory.yaml`, so the install never overwrites them and the agent cannot change them. Every catalog pack and every tool it pins falls under the third-party rule (`docs/third-party.md`, 180-day review).

### Identity

Every cloud trust rule for this repository pins the token's `sub` to one GitHub environment. Each identity gets its own environment, so a job can only ever be given the identity of the environment it runs in, and pull-request code in a job can only mint tokens for that job's environment:

| GitHub environment | Identity | Runs pull-request code | Rights |
| --- | --- | --- | --- |
| `factory-sandbox` | `create` | no | create resources with the change's prefix and marks; write the ledger |
| `factory-sandbox-run` | `run` | **yes** | use the change's resources; apply IaC only with the prefix and marks (where the cloud can require them); no tagging of `factory-*` keys after creation; no ledger, state-admin or protected-resource rights |
| `factory-cleanup` | `cleanup` | no | delete resources with the prefix; read and update the ledger. Limited by a deployment-branch rule to the default branch, so no pull-request job can use it, and it needs no reviewer |
| `factory-read` | `read` | no | read-only listing and describe, for snapshots |

Adapters, one per sign-in method. Each takes the job's GitHub OIDC token, exchanges it and masks the result:

| Adapter | Exchange |
| --- | --- |
| `aws-oidc` | `AssumeRoleWithWebIdentity`. To carry the change id into IAM, a second `AssumeRole` with `Tags` (role chaining, needs `sts:TagSession`) marks the session `factory-change=<id>`; the client's policies then require that tag on created resources. `AssumeRoleWithWebIdentity` itself takes no tags, and GitHub's token carries no AWS tag claim |
| `azure-oidc` | federated credential on an app registration or managed identity |
| `gcp-wif` | workload identity federation to a service account |
| `vault-jwt` | Vault JWT auth, then a dynamic secret (database, AWS, Azure, Google Cloud) with a short lease |
| `databricks-oidc`, `snowflake-oidc` | the platform's own GitHub federation |
| `env-secret` | fallback: a secret on one GitHub environment only, for services with no federation (Neon's API key today). It cannot be narrowed by job, so a pack using it must not also need a strong identity |

Two runner facts shape this. The runner gives every step of a job with `id-token: write` the token request variables, and code in the job can read other processes' environments through `/proc` (`docs/workflow.md`, "Credentials and residual risk"). So removing variables in one step protects nothing; the protection is that the `run` job's tokens are only good for the `run` identity.

The factory's `doctor` command checks what it can read: that the four environments exist, that `factory-cleanup` is limited to the default branch, which jobs have `id-token: write` (the sandbox jobs, cleanup, read, and the deploy job when the deploy uses OIDC), and, where an identity can read its own trust rule, that it pins `sub` to this repository and its environment. It cannot prove that an identity has no route to production.

**One sandbox account per repository** is the recommended boundary (owner decision 13). In a shared account, the `run` identity of one repository can reach another repository's sandbox resources, and its mistakes or abuse spill over. The bootstrap module makes a per-repository account or project cheap to create.

### The sandbox stage

A new stage, `sandbox`, between `ci` (see "The client's own CI and CD") and `await-deploy-approval` (on the high tier, before `await-review`), with its own approval stage `await-sandbox-approval` when `approval: required`. `next-stage`, the stage list in `AGENTS.md`, the checkpoint rules and the status app learn both. It runs as three jobs:

1. **`sandbox-create`** (environment `factory-sandbox`, `id-token: write`, no pull-request code). Checks that the commit is the one verify recorded (the same code-signature check as the deploy), checks `budgetUsd` against the packs' estimates, then runs `up` for every pack with `runsPullRequestCode: false` in dependency order and writes the ledger.
2. **`sandbox-run`** (environment `factory-sandbox-run`, `id-token: write` for the `run` identity only, `contents: read`). Restores the verified tree as the deploy does, runs `up` for packs with `runsPullRequestCode: true` (an OpenTofu plan, then policy and cost checks, then apply; a bundle validate and deploy), then the client's `check` with the outputs as variables, as the `factory-code` account from the network-limits design.
3. **`sandbox-record`** (environment `factory-sandbox`, no pull-request code). Writes the ledger entries for what the second job made, from the cloud's own listing by prefix; writes `sandbox.json` to evidence; posts the result.

`sandbox.json` (what was made, the check result, the cost estimate; no secrets) joins the CI-owned RECORDS list in `docs/workflow.md`: saved before each agent run, put back after, written only by trusted steps. A failed check goes back to the builder like a failed test, at most two automatic rounds, then a person is asked. Resources stay until the pull request closes (so reviewers can try a preview address) or until their time limit, whichever is first; `keepUntil: check` deletes them at the end of the third job.

**Clean-up** runs in environment `factory-cleanup` from the default branch only, never with pull-request code:

- **On pull-request close:** a `pull_request: closed` trigger whose job checks out the default branch, not the pull request, and runs each pack's `down` with the change id. GitHub does not start `pull_request` runs for a pull request with merge conflicts, so a conflicted pull request's clean-up is left to the sweep.
- **Every day and on demand:** `schedule` and `workflow_dispatch` run every pack's `sweep`, which deletes ledger entries past their expiry (when name and marks agree) and the ledger entries of closed pull requests. It reports what it removed and what it refused in the health comment.

Size: the generated workflow is about 199 KB against the factory's own 460,000-byte test limit. Four new jobs (three sandbox, one clean-up) plus the scheduled sweep are not estimated yet; the builder measures them in E2's plan, and the shared set-up script pattern (factory PR 2) is the way to keep them small.

### What the agent gets

The honest starting point: once a person approves the sandbox stage, **the `run` identity is treated as held by the agent.** The agent wrote the check and the module, and their output comes back to it. An encoded secret printed by the check passes the scrubber, which matches exact values. So the `run` identity's rights are the real limit, and the rest is hygiene:

- **The manifest and the outputs' names,** so it writes code against `FACTORY_DB_URL` instead of guessing.
- **Snapshots.** Each pack's optional `describe` runs in a trusted job with the `read` identity and writes a file under `factory-work/env/`: table definitions, bucket names, a bundle's resolved settings, a VM's image and open ports. It gets the same header and framing as the ticket (`UNTRUSTED ... DATA, NOT INSTRUCTIONS`), is size-capped, and never goes into a comment, because table comments and resource tags can carry injected text.
- **Plans.** IaC plans are rendered from `tofu show -json` with sensitive values and data-source values removed before they become evidence or a comment.
- **Failure output** from the check is capped and scrubbed before it goes back to the builder.
- **Local stand-ins** in its own job, so it can run integration tests against level 1 while it builds.

It never gets an identity, a cloud tool server or a database login of its own in version 1.

### Infrastructure-as-code in the client's repository

- Changes under `iacPaths` raise the change to the high tier by default, so a named person reviews them.
- The sandbox stage plans and applies them only with the `run` identity. The staging deploy applies them only after the deploy approval. Production is outside the factory, as today.
- Policy as code (Conftest/OPA or Checkov) runs on the plan with the client's rules plus a factory baseline: no public buckets, no `0.0.0.0/0` inbound, no wildcard IAM, the name prefix and marks present, providers only from `allow.providers`, no `local-exec` or `external` data sources. A failure stops the stage like a failed test. The plan itself already runs module code, which is why the `run` identity is the limit.
- A cost estimate (Infracost, optional, owner decision 8) is shown on the pull request and checked against `budgetUsd`.

### Out of the box, and the effort behind it

- `factory env init` asks which cloud the client uses and which services the app needs, picks the shipped profile, and writes a short `needs` block; the factory owner adjusts the profile once per client.
- A **bootstrap module per cloud** (AWS, Azure, Google Cloud first) creates the sandbox account or project, the four identities with their trust rules pinned to the four environments, the ledger store, the state bucket, the deny rules for protected resources (seed data, ledger, state), tag protection for `factory-*` keys, and a budget alert. The client's admin reviews and applies it once.
- Each pack's README is a one-page checklist for anything the bootstrap cannot do (for example, a Databricks service principal).
- `factory env doctor` checks the manifest, the environments, pinned tools and what it can of the trust rules, and runs `up` then `down` once for each pack on a dry-run change id.
- Starter templates: "Postgres app" (level 1 only), "AWS serverless" (LocalStack + `opentofu-stack`), "Databricks app" (appendix A), "Kubernetes service" (`k8s-namespace`).

Rough effort, to be confirmed when E2 is planned:

| Piece | Client effort | Factory upkeep |
| --- | --- | --- |
| Level 1 only | minutes: list the services | low: image pins under the third-party rule |
| A catalog sandbox pack with the bootstrap | an hour or two of a cloud admin's time, once per repository | each pack needs a real account for its conformance test, re-run on every pack change and on the 180-day review: a few USD a month per cloud and an owner for each pack |
| `opentofu-stack` for a new kind of resource | the client writes or reuses a module | none beyond the pack itself |
| A `script` pack | the client writes and maintains it | none |

## Deploy targets

Today the factory deploys with one shell command (`deploy.adapter: command`, a fixed literal in `src/config/schema.ts`). Deploy targets become more values of that field, each a pack.

How the platforms themselves give one change its own preview:

| Platform | Per-change preview, natively | Sign-in from GitHub |
| --- | --- | --- |
| Azure App Service, Functions | deployment slots (Standard plan or higher; not on every Functions plan), or an app per change | OIDC federated credential; `azd pipeline config` sets this up by itself for GitHub or Azure DevOps |
| Azure Container Apps | revisions with labels and traffic weights | the same |
| Azure Static Web Apps | built-in preview environments per pull request | deployment token or OIDC |
| AWS Lambda | versions and aliases | `aws-actions/configure-aws-credentials` with OIDC; SAM or CDK |
| AWS ECS, App Runner | a service per change | the same |
| Google Cloud Run | a revision deployed with no traffic and a tag gets its own address | `google-github-actions/auth` with workload identity federation, then `deploy-cloudrun` |
| Kubernetes | a namespace per change (Argo CD pull-request generator, vcluster) | cluster OIDC or a cloud identity |
| Vercel, Netlify | preview deployment per pull request, built in | the platform's GitHub app or a token |
| Databricks | bundle `development` mode with a per-change prefix | Databricks OIDC |

**Previews live in the sandbox account, never inside a staging resource.** A slot of the staging app, an alias of the staging function or a tag on the staging Cloud Run service would give pull-request code the staging app's settings, network and runtime role, and need rights on staging to create. So a preview is a resource of its own in the per-repository sandbox account: an app per change on a sandbox App Service plan (or a slot of a sandbox app), a sandbox function with an alias per change, a sandbox Cloud Run service with a tag per change. The slot and tag mechanisms are still used; only their parent moves.

**Identities for deploys** extend the table in "Identity":

| Identity | Environment | Used for |
| --- | --- | --- |
| `run` (existing) | `factory-sandbox-run` | building the app and deploying the preview. Building runs pull-request code (`npm run build`, `cdk synth`, `sam build`), so this happens in the `sandbox-run` job |
| `preview-runtime` (new) | none: it is the identity the running preview has (a slot's managed identity, a Lambda execution role, a Cloud Run service account) | rights only to that change's sandbox resources; created by the bootstrap; it is one of the fixed roles `create` and `run` may pass (see "VMs") |
| one per shared environment (new: `dev`, later `qa`, `production`) | `deploy.environment` today; one GitHub environment each after P1 | deploys to that environment only, through OIDC or `deploy.secrets` (see "Promotion") |

**The pack contract for deploys.** A deploy pack is an ordinary pack whose `up` and `down` make and remove the preview (so previews use the ledger, marks and sweep like any resource) plus one more script, `deploy`, used only at the `shared` level, for a named shared environment. Shared-level packs never delete anything: `down` and `sweep` do not run at that level. The schema becomes `deploy: { adapter: command | pack, pack?: <id>@<major>, ... }`, keeping `command` as the escape hatch.

**Preview clean-up details.** Lambda aliases and Cloud Run tags cannot carry tags, so those packs use `marking: name`, and `down` must delete the underlying Lambda version and the Cloud Run revision too, or code storage and the revision limit fill up. Platform-managed previews (Vercel, Netlify, Static Web Apps) are outside the ledger: the platform cleans them up, and the platform builds pull-request code with its own preview secrets (see "The client's own CI and CD").

**Who can reach a preview** (decision 21). A public preview of unreviewed code is reachable by anyone. Recommendation: restricted by default (App Service access restrictions, Cloud Run without unauthenticated access, a Lambda behind IAM), with a trusted step that mints a short-lived signed address for the people on the pull request and for the AI reviewer's end-to-end check, so the reviewer agent never holds a cloud credential. The preview's host joins the network-limits allowlist of the AI review run.

The catalog's deploy packs (decision 18): `azure-app-service`, `azure-container-apps`, `azure-functions`, `aws-lambda`, `aws-ecs`, `gcp-cloud-run`, `k8s-manifests`, `vercel`, `databricks-bundle`, plus `command`.

Cost: a sandbox App Service plan that supports slots is a standing monthly cost; an app per change on a Basic plan, Lambda and Cloud Run cost nearly nothing when idle. The bootstrap states the standing cost of what it creates.

## The client's own CI and CD

Every client will already have pipelines: GitHub Actions, Azure Pipelines, GitLab CI, Jenkins, CircleCI, Buildkite, or a platform's own (Vercel, Netlify, Argo CD). The factory must work beside them, not replace them.

How others do it:

- **GitHub Copilot's cloud agent** treats its own pull requests like an outside contributor's: "GitHub Actions workflows do not run until approved by a human", because "workflows may have access to tokens, secrets, or repository permissions". Since March 2026 an admin can skip that approval per repository. Its **Agent Merge** watches a pull request and fixes failed Actions workflows, merge conflicts and review comments; it "does not remove the need for human review" and does not turn on auto-merge.
- **Devin** runs the project's tests in its own environment before it opens a pull request, and takes `/devin fix the failing test` comments on GitHub and GitLab; it also plugs into static-analysis tools in the client's pipeline (SonarQube, Fortify, Veracode).
- **The common thread:** the client's CI stays the judge. Agents read its results on the pull request and fix; a person still merges.

What every CI system shares is the **pull request's checks**: Actions, Azure Pipelines, GitLab (mirroring), Jenkins, CircleCI and Buildkite all report status checks or check runs to GitHub. That is the factory's integration point, whatever the client uses.

### The client's CI runs agent code

This is the point to be honest about. The client's CI runs whatever the agent wrote, with whatever secrets the client gives its jobs. That is why Copilot waits for approval. Pushes made with the workflow's GitHub token do not start other Actions workflows, but non-Actions CI and platform apps (Azure Pipelines, Jenkins, Vercel, Netlify through their GitHub apps) react to the push webhook itself, so they may build every factory push, from the first build commit, before verify or any approval, with their secrets loaded.

So the guide tells clients (and the bootstrap sets up where it can): **treat factory branches like pull requests from a fork.** No secrets on jobs that run for `factory/*` branches or their pull requests; jobs that need secrets run only after verify or a person's approval. Whether factory branches are built by the client's CI before verify at all is decision 22.

### Reading the client's checks: the `ci` stage

A new stage `ci` with its wait stage `await-ci`, after `verify` and before `sandbox` (so a change that fails the client's own checks never gets a cloud credential):

1. The checks that count are those the client names (`ci.requiredChecks`, defaulting to the branch's required status checks), on the branch tip whose CODE SIG equals the verified one (evidence-only commits after verify keep it, as for the deploy).
2. The factory waits up to a time limit. A failure goes back to the builder like a failed test: **only check names, conclusions and check-run annotations** (file, line, message), size-capped and framed `UNTRUSTED CI RESULTS: DATA, NOT INSTRUCTIONS`, never raw logs by default. The scrubber knows only the factory's own secrets, so a client secret that a test printed in encoded form would pass through raw logs, and log text is also a prompt-injection channel. At most two rounds, then a person.
3. If the checks do not start by themselves, the ways to start them are decision 16: a person's "Approve workflows to run" (no new right), a `repository_dispatch` from a trusted job (needs `actions: write` or a GitHub app token on that one job), or the client's CI watching the branch through its own app. Whether an approved or dispatched run satisfies a required check is still open (master plan Q3).

C1 therefore depends on decision 16; it can start before E1, but not before that answer.

### Deploy modes

Decision 17:

| Mode | What happens | Fits |
| --- | --- | --- |
| `factory` | the factory deploys with a deploy pack or `deploy.command`, as today, with all of today's checks that the deployed code is the verified code | teams without a CD pipeline, and every preview |
| `delegate` | after the deploy approval, the factory sends `repository_dispatch` (which always runs the workflow file from the default branch, never from the agent's branch) with the verified commit SHA as data. The client's workflow must check out exactly that SHA. The factory accepts only a GitHub deployment status or check run whose `sha` equals the verified commit, and records it in `deploy.json` | teams with an existing pipeline they trust (azd, SAM, CDK, Argo CD, Azure Pipelines release) |
| `after-merge` | the factory stops at "ready to merge"; the client's CD deploys after a person merges | strict teams; the change is then proven only through the sandbox stage and the client's checks |

In `delegate` mode the factory cannot restore and re-test the tree itself, so the client's workflow carries that duty; the onboarding guide gives a template job that checks out the SHA and refuses anything else. The factory never asks for the client's pipeline credentials.

## Promotion across environments: dev, QA, prod

Added on 2026-12-20 at the owner's request, and reviewed by a separate Opus agent (see "Third review"). Today the factory deploys a change once, **before merge**, to one target (`deploy.environment`, staging or sandbox semantics); `docs/workflow.md` says post-merge production flows are out of scope. Real clients move code through several shared environments, so the design needs a stance on that.

### How teams usually do it

1. **Build once, promote the same artifact.** One build per merged commit (a container image digest, a zip, a bundle) goes to every environment; nobody rebuilds for QA or prod, so what QA tested is what reaches prod. A signed provenance record (GitHub artifact attestations, SLSA) proves which workflow built it from which commit.
2. **Only configuration differs per environment:** addresses, sizes, feature flags, secrets. Frontend values baked in at build time (for example `NEXT_PUBLIC_*`) break this and must move to runtime configuration.
3. **Each environment is a gate.** In GitHub: one GitHub environment per stage (`dev`, `qa`, `production`), each with its own sign-in identity, required reviewers (with "prevent self-review"), an optional wait timer, and a deployment-branch rule.
4. **Promotion is a deliberate step:** merge deploys to dev, a QA sign-off promotes to QA, a release approval promotes to prod. Argo CD, Azure DevOps releases and Octopus often do this. Inside one environment, platforms add safe cut-overs (an App Service slot swap, Cloud Run traffic shifting, Lambda alias weights); these are not promotions between environments.
5. **Feature flags separate deploy from release:** code can reach prod switched off. Flag values are per-environment configuration.
6. **Rollback is redeploying the previous artifact** or swapping back, which only works if database migrations stay backward-compatible: expand in one release, contract in a later one.

### How it fits the factory

| Step | When | Code | Who acts | Identity |
| --- | --- | --- | --- | --- |
| Preview of one change | before merge | the change | factory (sandbox stage) | `run` in the sandbox account |
| Post-merge build | after merge | the merged commit | factory, its own job | `build`: push to the registry only |
| Dev | after merge | the recorded artifact | factory deploy pack, or the client's CD | `dev` |
| QA | after QA sign-off | the same artifact | the client's CD in version 1 | `qa` |
| Production | after release approval | the same artifact | the client's CD in version 1 | `production`, never used by a factory job unless the client opts in (P3) |

**The honest limit.** Merged code was written by the agent and reviewed by people. The merge review is the only control between that code and production: it reaches dev automatically (including its migrations, run with the `dev` identity), and later prod. So migrations and IaC under any shared environment raise the tier to high (a named reviewer), and the trusted tests run again on the merged commit before the dev deploy, because a squash or merge commit is not the verified tip and its CODE SIG check does not carry over.

Rules:

- **The agent's work ends at merge.** No agent runs in any promotion job, and no promotion job runs before merge. The post-merge pipeline is not part of the per-pull-request stage machine and writes nothing to the change's evidence folder.
- **The post-merge build is not trusted code.** It runs agent-written build scripts. So it runs in its own job, in a GitHub environment `factory-build` limited to the default branch, with `contents: read` and only a registry-push identity, and with no deploy identity. A **separate** later job, which does not run the build, records the digest and creates a GitHub artifact attestation. Every deploy checks that attestation (built by this repository's post-merge workflow from a default-branch commit) and deploys **by digest**. Dev, QA and production identities may only pull from the registry, and tags are immutable.
- **The release record lives outside the repository.** It is the GitHub attestation plus GitHub Deployments written by the record job, or a store in the client's account that only the `build` record job and promotion identities can write (the ledger model). It is never a file in the repository, under `factory-evidence/`, or a GitHub release, all of which a pull request or the agent's token could write.
- **Deployment-branch rules allow only the default branch** in version 1. Release tags are not allowed, because the agent's job token can push tags; if a client later wants tags, a tag ruleset must limit who creates them, and promotion still checks that the commit is in the default branch's history.
- **Each environment has its own GitHub environment and identity,** with trust rules pinned to the environment and, where the cloud supports custom claims, to `job_workflow_ref` (the post-merge workflow on the default branch), since an environment job's `sub` does not include the ref. Production credentials therefore cannot exist in any job that runs pull-request code. The profile's `production` refusal list applies to every job except that environment's own deploy job.
- **Releases, not commits.** Each merged commit makes a release; a dev deploy superseded by a newer one may be skipped. A promotion refuses a release that has not been deployed to the previous environment in `order`. A QA or prod promotion reports to every pull request merged since the previous release in that environment.
- **Hotfixes** follow the same path, fast: a hotfix release is built from the default branch (or a protected release branch), and skipping dev or QA needs the production approvers' explicit consent, recorded with the release.
- **Migrations run per environment** in the deploy pack's `deploy`. The planning skill tells the agent to split destructive changes into expand and contract steps across releases. Every spec and `pr.md` already has a "Risks and rollback" section under the documentation standard; promotion makes it matter.
- **Feature flags** are per-environment configuration owned by the profile or the client; the agent may add a flag in code, never set its value for QA or production.
- **Rollback** is promoting the previous release to that environment, or the platform's swap back, recorded the same way.
- **A failed dev deploy** leaves dev on the last good release, comments on the merged pull request and the ticket, and opens an issue for people to decide on a fix or revert.

### Vocabulary after this change

Profiles grow from three levels to named shared environments. `local` and `sandbox` stay. The old `staging` level becomes `envs.<name>`, and packs' `levels` field takes `local`, `sandbox` and `shared` (a shared environment, named in the profile). Shared-environment packs never delete anything. Until P1 ships, today's single pre-merge deploy to `deploy.environment` stays exactly as it is; after P1, `deploy.environment` names the dev environment. The project's `needs` do not change:

```yaml
types:
  postgres:
    local:   { pack: container@1, image: "postgres:16@sha256:..." }
    sandbox: { pack: neon-branch@1, identity: neon, parent: dev-seed }
    envs:
      dev:        { pack: opentofu-stack@1, module: modules/azure-postgres, identity: dev, vars: { sku: B1ms } }
      qa:         { pack: opentofu-stack@1, module: modules/azure-postgres, identity: qa, vars: { sku: B2s } }          # P3 only
      production: { pack: opentofu-stack@1, module: modules/azure-postgres, identity: production, vars: { sku: D4s } }  # P3 only
promotion:
  order: [dev, qa, production]
  artifact: image                     # image | zip | bundle; built once per merged commit
  modes: { dev: factory, qa: report-only, production: report-only }
```

Promotion modes are separate from the pre-merge deploy modes:

| Promotion mode | Meaning |
| --- | --- |
| `factory` | the factory deploys the recorded artifact with the environment's deploy pack |
| `delegate` | the factory dispatches the client's CD with the release id (from the default branch, as for pre-merge `delegate`) and accepts only a deployment status for a digest in the release record |
| `report-only` | the client's CD deploys on its own; the factory reads the GitHub deployment statuses and reports them on the pull requests and tickets |

Once previews exist (D1), today's pre-merge `deploy` stage becomes the preview inside the sandbox stage, the protected-environment deploy job, the `factory-deploy` skill and the `pre-deploy` checkpoint move to the post-merge pipeline, and a change is `done` before merge (ready to merge). P1's plan lists `docs/workflow.md` item 9 and the skills among the things it updates.

### What version 1 does

- **The factory takes a change up to dev.** Before merge: checks, sandbox and preview. After merge: the post-merge build and the dev deploy.
- **The client's CD promotes to QA and production** (`report-only` or `delegate`), as most clients already work.
- **Later, opt-in (P3):** a `factory promote <release> --to <env>` started only by `workflow_dispatch` from a person with write access (never by a comment in version 1), deploying the recorded artifact through that environment's required reviewers. Production never moves automatically, and a client must switch production promotion on explicitly.

## VMs and private networks

A VM is a resource like any other, with four extra rules:

1. **Built from an allowed image, configured by code.** The `vm` pack starts a VM only from `allow.images` (built by Packer or the cloud's image builder), in a size from `allow.vmSizes`, and applies cloud-init. Configuration-management code (Ansible) is tested first at level 1 with Molecule against containers, then at level 2 against the real VM.
2. **No inbound SSH.** The check reaches the VM through AWS Systems Manager, Google IAP or Azure Bastion with the `run` identity, or the VM calls out. The `vm` pack opens no inbound port by default; the policy baseline refuses `0.0.0.0/0`.
3. **One fixed instance role.** Systems Manager access needs an instance profile, so the identities may pass only the bootstrap's fixed roles (`iam:PassRole` pinned to them: this instance role and `preview-runtime`), and this one has the Systems Manager permissions and nothing else. Otherwise passing a role is a way to escalate.
4. **Small and short.** A resource-level `ttlHours` (4 by default for VMs) overrides the stage default; the sweep stops, then deletes.

Private resources (a database with no public address, an internal API) are not reachable from GitHub-hosted runners. Three ways, the client's choice (owner decision 9):

| Way | What it is | Trade-off |
| --- | --- | --- |
| Public endpoints with identity | the sandbox resource has a public endpoint guarded by IAM and the short-lived credential | simplest; not allowed by some clients' rules |
| GitHub-hosted runners with Azure private networking | GitHub's runners joined to the client's Azure virtual network (a paid GitHub plan; check GitHub's page for which) | no runner to run; Azure only |
| The client's own short-lived runners | one fresh runner per job in the client's network (actions-runner-controller or the cloud's equivalent), only for the sandbox, clean-up and deploy jobs, never the agent's job | works anywhere; the client runs it; must be one runner per job, or one job's code can stay behind for the next |

## Security

Everything in PR 10's "Security trade-offs" carries over. The points that matter most, and what this design changes:

- **The `run` identity is agent-held after approval.** Pull-request code (the check, module code during plan and apply, bundle build commands) runs with it. Its rights, in a per-repository sandbox account with deny rules on protected resources, are the only real limit.
- **Strong identities never meet pull-request code.** `create`, `cleanup` and `read` run only in jobs that check out the default branch or nothing; their environments' trust rules make tokens minted in the `run` job useless for them.
- **Deletion cannot be steered by tags alone.** The ledger, written only by `create` and `cleanup`, must agree with the name prefix and the marks; the `run` identity cannot write the ledger or change `factory-*` tags after creation; protected resources carry explicit deny rules.
- **The sandbox stage depends on the network-limits work.** It ships only after the `factory-code` account (no `sudo`, separate from the runner user) exists, and automatic sandbox runs only after the `run` job's network list is enforced (PR 10 decision 9, owner decision 14 here).
- **Minted tokens are masked** before client code runs, since the scrubber does not know them otherwise; encoded copies are not caught, which is why the first point stands.
- **Packs are trusted code.** A catalog pack runs with strong identities. Packs are pinned, hashed, reviewed under the third-party rule and tested by the conformance suite. A client's own packs carry the weight of `deploy.command` and live in the protected `factory-packs/` folder.
- **No live agent access in version 1.** Snapshots instead, framed as untrusted data.
- **Network.** Each pack's `hosts` feed the allowlists of the sandbox and clean-up jobs. Database ports outside HTTP need firewall rules, not the proxy (PR 10).
- **The client's CI runs agent code.** Factory branches must be treated like fork pull requests by the client's CI; only check names, conclusions and annotations go back to the builder, never raw logs by default (see "The client's own CI and CD").
- **Previews are sandbox resources with their own runtime identity,** never parts of staging, and their addresses are restricted by default.
- **Local runs.** On a member's computer the agent has that person's access. Packs run only in CI in version 1; a local run uses level 1 stand-ins only. The advice stays: run local agents in a container that holds no cloud login.

## Rollout

Each step is useful alone. Steps E2 onward each need their own plan and the owner's approval.

| Step | What | Builds on |
| --- | --- | --- |
| E0 | Recipes and one Testcontainers try on the trial repo (PR 10's S1, unchanged) | nothing |
| E1 | Manifest with `local` resources only: `container`, `localstack`, `azurite`, `gcp-emulators`; outputs as test variables; also for the agent's own test runs | replaces PR 10's S2 |
| E2 | The bootstrap module and identity adapter for the first cloud (decision 20; AWS in the sketches), `env-secret`, the ledger, the `sandbox` and `await-sandbox-approval` stages, the four new jobs and the sweep, the pack runner and conformance suite; packs `opentofu-stack`, `neon-branch`, `script` | replaces PR 10's S3; hard dependency on the network-limits `factory-code` account |
| E3 | Bootstrap modules for Azure and Google Cloud; adapters for Azure, Google Cloud, Vault, Databricks, Snowflake; packs `lakebase-branch`, `databricks-bundle`, `snowflake-clone`, `bigquery-dataset`, `k8s-namespace`, `vm` | E2 |
| E4 | `describe` snapshots; IaC plans as evidence; the policy baseline | E2 |
| C1 | Read the client's checks on the verified commit and send failures back to the builder (master plan Q3, for any CI that reports to GitHub); deploy mode `after-merge` documented | nothing; can start before E1 |
| E1b | `needs` and profiles, local level only; ship `local-only` and one cloud profile | E1 |
| D1 | Deploy packs for the first targets (decision 18) with previews in the sandbox account, restricted preview addresses, deploy mode `delegate` | E2, plus E3's adapter and bootstrap for each target beyond E2's cloud |
| P1 | A separate post-merge workflow file (its own concurrency group per environment, `cancel-in-progress: false`): trusted re-test of the merged commit, post-merge build in `factory-build`, attestation and release record, dev deploy through packs for every profile; the pre-merge deploy becomes the preview; doctor checks for the new environments and their branch rules. Replaces the old E5 | D1, E3 |
| P2 | `report-only` and `delegate` promotion: the client's QA and production deployments reported on the pull requests and tickets | P1 |
| P3 | Optional: `factory promote` (dispatch only) through `qa` and `production` behind required reviewers, rollback, hotfix path | P1; client opt-in |

E2 is the expensive step and should be trialled with the cheapest real cloud the owner can provide (owner decision 11).

## Decisions only the owner can make

**Owner's answers so far (2026-12-20):** decisions 1 (packs), 5 (starter catalog), 16 (how the client's CI is started: a person's approval or the client's own app for now, trusted dispatch next) and 19 (needs by type plus owner profiles) approved as recommended, with the go-ahead to build E0, E1, E1b and C1. The rest are open.

1. **The approach: packs with a fixed contract and a starter catalog (B).** Recommendation: yes. The alternative is PR 10's client-written scripts (A): less to build, but tagging, expiry, clean-up and sign-in are left to every client, and mistakes there are security bugs.
2. **The agent never holds a cloud credential of its own and gets snapshots instead,** accepting that the `run` identity counts as agent-held once a person approves the sandbox stage. Recommendation: yes for version 1. A later option is a read-only tool server behind a credential-injecting proxy; that is an "ask first" change and its own design.
3. **Sandbox approval.** Recommendation: required each time until the network-limits list for the `run` job is enforced; after that a client may switch to automatic for a sandbox-only account with no production data.
4. **OIDC first, static secrets only as environment secrets.** Recommendation: yes.
5. **The starter catalog.** Recommendation: E1's four local packs, then `opentofu-stack`, `neon-branch` and `script` in E2; the rest in E3 as clients need them. Which clouds the owner's likely clients use decides E3's order.
6. **Where packs live.** Recommendation: catalog packs in `.factory/packs/` (install-owned, already protected); client packs in a new protected, client-owned `factory-packs/` folder with hashes in `factory.yaml`.
7. **Infrastructure-as-code raises the tier to high by default.** Recommendation: yes, with a client switch to keep medium for sandbox-only modules.
8. **Cost checks.** Recommendation: a per-change budget from the packs' estimates in E2; Infracost as an optional add-on.
9. **Private networks.** Recommendation: public endpoints with identity by default; the client's own one-per-job runners as the supported private option; Azure private networking as a note.
10. **No production data.** Carried from PR 10 decision 3. Recommendation: default parents are dev or seeded data; production-like data needs the client's written sign-off.
11. **A place to prove it.** E1 needs nothing. E2 needs one real cloud: a sandbox AWS account with a small budget alert, plus a free Neon project. Which one, and may its cost count against the trial budget?
12. **PR 10.** Recommendation: merge it together with this design as the Databricks background, or close it in favour of this one, with appendix A carrying its content.
13. **One sandbox account (or project) per repository.** Recommendation: yes, made easy by the bootstrap module; a shared account is allowed only with a written note that one repository's sandbox can reach another's.
14. **The sandbox stage waits for the network-limits work.** Recommendation: yes, a hard dependency: no sandbox stage before the `factory-code` account, no automatic runs before the `run` job's list is enforced.
15. **The clean-up environment.** Recommendation: `factory-cleanup`, default branch only, no reviewer, with a delete-only identity; daily sweep.
16. **How the client's CI is started for factory pushes.** Recommendation: for now a person's "Approve workflows to run" (no new right) or the client's own GitHub app for non-Actions CI; a trusted `workflow_dispatch` (needs `actions: write` on one trusted job) as the next step. This is master plan Q3's open question.
17. **Default deploy mode.** Recommendation: `factory` for previews always; for the shared pre-merge deploy (dev after P1), `delegate` when the client already has a CD pipeline, `factory` otherwise; `after-merge` as the strict option.
18. **First deploy targets.** Recommendation: `azure-app-service`, `aws-lambda`, `gcp-cloud-run` and `command`; then Container Apps, ECS, Kubernetes, Vercel and Databricks as clients need them.
19. **Needs by type plus owner profiles.** Recommendation: yes, with shipped profiles `local-only`, `aws-standard`, `azure-standard`, `gcp-standard` and `databricks`; a client's profile copied into each repository's `factory-packs/profiles/` with its hash in `factory.yaml` and a CODEOWNERS rule for the factory owner. A central, hash-pinned profile repository per client is a later option.
20. **Which cloud first.** Recommendation: the cloud the owner's first real client uses; failing that, Azure (App Service, Postgres flexible server, Storage), because `azd` already automates the GitHub sign-in set-up, or AWS if decision 11 picks an AWS sandbox account.
21. **Who can reach a preview.** Recommendation: restricted by default, with a trusted step minting short-lived signed addresses for the pull request's people and the AI reviewer; public previews only when the client says so.
22. **Does the client's CI build factory branches before verify?** Recommendation: the client's CI may run its secret-free checks on every push, and any job with secrets runs only after the factory's verify (or a person's approval). The bootstrap and the guide say how for Actions; for other CI the client sets it up.
23. **How far the factory deploys.** Recommendation: up to dev in version 1; the client's CD promotes to QA and production (`report-only` by default); `factory promote` later as an opt-in started only by dispatch, with production promotion off unless the client switches it on.
24. **Build once, promote the artifact.** Recommendation: yes; the post-merge build runs in its own `factory-build` environment with only a registry-push identity, a separate job attests and records the digest, and every environment deploys that digest after checking the attestation. Clients whose platform cannot deploy a prebuilt artifact use `delegate`.
25. **Move shared environments to after merge.** Recommendation: yes once previews exist (D1): the pre-merge deploy becomes the per-change preview, and dev is the first shared environment, after merge. Until D1, today's pre-merge staging deploy stays as it is.

## Not verified

- Nothing here was run. Every pack, adapter, job and stage is a proposal.
- The size of the four new jobs and the sweep in the generated workflow.
- That the doctor can read trust rules on each cloud with a sandbox identity (AWS `GetRole` on itself may be denied).
- That an IAM policy can stop the `run` identity from changing `factory-*` tags on every resource type a client uses (AWS condition keys differ by service; Google Cloud labels and Azure tags have their own rules).
- That listing by name prefix finds everything an OpenTofu apply made, for every resource type.
- That Testcontainers and service containers are reachable from the `factory-code` account under the network-limits draft (PR 10's open point).
- Infracost's current sign-up and pricing terms; Neon's and Lakebase's branch limits on free plans; which GitHub plans offer Azure private networking.
- Cursor's cloud agent set-up was not read (its documentation address redirected elsewhere on 2026-12-20).
- That every CI system a client might use reports checks GitHub can read on the factory's pushes (Azure Pipelines, GitLab mirroring, Jenkins and CircleCI do so through their own GitHub integrations; not tried).
- How each deploy target's preview behaves on free or low tiers (App Service slots need a Standard plan or higher; Cloud Run tags and Lambda aliases have no such limit as far as we read; not checked in depth).
- Whether an approved or dispatched run of the client's CI satisfies a required check (master plan Q3).
- That `repository_dispatch` runs the workflow from the default branch and passes the SHA as described, on the trial repository.
- Function-URL or API Gateway access per Lambda alias; slot support on each Azure Functions plan.
- Signed, short-lived preview addresses on each platform (Cloud Run identity tokens, App Service access restrictions).
- That each deploy target can deploy a prebuilt artifact by digest (container platforms can; some zip-based and bundle flows rebuild).
- GitHub artifact attestations and required reviewers on the client's GitHub plan for private repositories.
- Whether the agent's job token can push tags or create releases on the trial repository (assumed yes, which is why tags are not allowed).
- Everything PR 10 and the network-limits draft list as not verified.

## Review

Reviewed by a separate Opus agent on 2026-12-20, verdict CONCERNS with 15 findings. All were applied:

| Finding | Change |
| --- | --- |
| Tags written by pull-request code could steer or dodge deletion | a ledger only trusted jobs write; deletion needs ledger, prefix and marks to agree; no `factory-*` tagging by `run`; deny rules on protected resources; one account per repository (decision 13) |
| `tofu destroy` and `bundle destroy` would run pull-request choices | destroy with a factory-generated empty root module and allowed providers; bundles deleted by listing the per-change prefix (appendix A) |
| The sandbox credential effectively reaches the agent | said plainly; plans rendered without sensitive and data values; failure output capped; approval mandatory until network limits are enforced |
| Clean-up had no identity or environment; conflicted pull requests skip close runs | `factory-cleanup` environment on the default branch with a delete-only identity; daily sweep covers conflicted pull requests |
| Removing token variables in one step protects nothing | identities split across environments, so tokens minted in the `run` job only fit the `run` identity; hard dependency on the `factory-code` account |
| AWS web-identity sign-in takes no session tags | role chaining with `AssumeRole` and `Tags` |
| `.factory/` is already protected but install-owned | client packs in a new `factory-packs/` folder with hashes in `factory.yaml` |
| Manifest fields referenced but undefined | all defined in the sketch; variable naming rule; `container` pack name fixed |
| "Out of the box" understated the cloud-admin work and pack upkeep | bootstrap module per cloud; effort table |
| ISO times are invalid Google Cloud labels; some services have no tags | epoch seconds; per-pack `marking` with name and ledger fallback |
| `iam:PassRole` for VM access is an escalation path | one pinned instance role with Systems Manager rights only |
| Stage unnamed; job count and `id-token` claims inconsistent; size not estimated | stages `sandbox` and `await-sandbox-approval`; `sandbox.json` as a record; job list and `id-token` list fixed; size marked as not verified |
| Service containers are static workflow text | rendered at install, re-run the install after a change; emulators by trusted `docker run` |
| Snapshots could carry injected text | ticket-style framing, size cap, never in comments |
| Two industry claims lacked a source | the AWS claim attributed to the Datadog article; the Azure plan claim softened |

### Second review (widened version)

Reviewed by a separate Opus agent on 2026-12-20, verdict CONCERNS with 12 findings. All were applied:

| Finding | Change |
| --- | --- |
| Previews as slots, aliases or tags of staging resources would run pull-request code with staging's settings and role | previews are resources in the sandbox account; new `preview-runtime` and `staging` identities; building the preview happens in `sandbox-run` |
| The client's CI runs agent code with its secrets; its logs come back to the agent | said plainly; factory branches treated like fork pull requests; only names, conclusions and annotations go back, framed and capped; decision 22 |
| `delegate` did not tie the deployed code to the verified commit | `repository_dispatch` from the default branch with the SHA; the client checks out that SHA; only a status for that SHA counts, recorded in `deploy.json` |
| Public previews and the AI reviewer's access | restricted by default with trusted signed addresses; decision 21 |
| The CI step had no stage, order or commit rule | stages `ci` and `await-ci` after verify, before sandbox; checks count on the tip with the verified CODE SIG; C1 depends on decision 16 |
| Profile merge, distribution and identities undefined | the profile owns identities, allow, ledger, production and policies; clashes refused; copied per repository with a hash; CODEOWNERS; `staging` identity defined |
| The pack contract did not cover deploys or staging | deploy packs use `up`/`down` for previews and a `deploy` script for staging; staging never deletes; schema sketch for `deploy.adapter` |
| Preview clean-up left versions and revisions; some previews outside the ledger | `down` deletes the underlying version or revision; `marking: name`; platform-managed previews named as outside the ledger |
| D1 depended on AWS-only E2 while the first targets include Azure and Google Cloud | E2 follows decision 20; D1 needs E3's adapters for other clouds |
| Standing cost of slot-capable plans | app per change on a Basic plan as the cheap default; the bootstrap states standing costs |
| Crossplane v2 wording | "namespaced composite resource (formerly a claim)" |
| Missing "Not verified" items | added |

### Third review (promotion)

Reviewed by a separate Opus agent on 2026-12-20, verdict CONCERNS with 11 findings. All were applied: the post-merge build is treated as untrusted (own environment, push-only identity, attestation by a separate job, deploy by digest, pull-only environment identities); release tags are not allowed in version 1; the release record lives outside the repository; `factory promote` is dispatch-only; the residual risk of merged code reaching dev and prod is stated, with a re-test of the merged commit and a high tier for shared-environment migrations and IaC; the `staging` vocabulary became `envs` and pack level `shared`; one name `production`; promotion modes `factory`, `delegate`, `report-only`; what happens to the `deploy` stage after D1; P1 is a separate post-merge workflow and absorbs E5; dev deploy failures, releases spanning several merges, hotfixes, feature flags, build-time config, expand and contract, and slot swaps are covered.

## Appendix A: Databricks and Lakebase as a worked example

PR 10's flow maps onto packs like this:

```yaml
environments:
  identities:
    dbx-create:  { adapter: databricks-oidc, host: https://dbc-123.cloud.databricks.com, clientId: 0000-sp-create }
    dbx-run:     { adapter: databricks-oidc, host: https://dbc-123.cloud.databricks.com, clientId: 0000-sp-run }
    dbx-cleanup: { adapter: databricks-oidc, host: https://dbc-123.cloud.databricks.com, clientId: 0000-sp-cleanup }
  resources:
    db:
      local:   { pack: container@1, image: "postgres:16@sha256:...", port: 5432 }
      sandbox: { pack: lakebase-branch@1, identity: dbx-create, project: app-db, parent: dev-seed }
    jobs:
      sandbox: { pack: databricks-bundle@1, identity: dbx-run, target: dev }
  sandbox:
    check: scripts/integration.sh      # migrations + integration tests against FACTORY_DB_URL
    ttlHours: 24
```

- Build and trusted tests run against the local Postgres. No credential.
- `sandbox-create` makes a Lakebase branch named for the change, with a native time limit, and writes the ledger. No pull-request code runs.
- `sandbox-run` runs `bundle validate` and `bundle deploy -t dev` (development mode prefixes names and pauses schedules) and the check, with the `run` service principal only.
- `sandbox-record` lists the workspace objects carrying the change's prefix and writes them to the ledger.
- On close, `down` deletes the branch and the listed workspace objects through the API with the `cleanup` service principal. It does not run `bundle destroy`, which would read the pull request's `databricks.yml` and its Python resource code, and the bundle's deploy state in the workspace that the `run` identity can write.

## Sources

- Factory code at `main` (11043ad), PR 10 and PR 8 drafts.
- GitHub: [OpenID Connect](https://docs.github.com/en/actions/concepts/security/openid-connect), [Copilot cloud agent: give access to resources](https://docs.github.com/en/copilot/tutorials/cloud-agent/give-access-to-resources), [customize the agent environment](https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/customize-cloud-agent/customize-the-agent-environment), [Azure private networking for hosted runners](https://docs.github.com/en/organizations/managing-organization-settings/about-azure-private-networking-for-github-hosted-runners-in-your-organization)
- Microsoft: [Azure MCP server with Copilot coding agent](https://learn.microsoft.com/en-us/azure/developer/azure-mcp-server/how-to/github-copilot-coding-agent)
- OpenAI: [Codex agent internet access](https://learn.chatgpt.com/docs/cloud/internet-access), [Codex cloud environments](https://learn.chatgpt.com/docs/environments/cloud-environment)
- [Devin secrets](https://docs.devin.ai/product-guides/secrets); [Claude Code on the web](https://code.claude.com/docs/en/claude-code-on-the-web)
- [Dev container Features](https://containers.dev/implementors/features/)
- HashiCorp: [ephemeral workspaces](https://developer.hashicorp.com/validated-designs/terraform/user-guide/ephemeral-workspaces), [HCP Terraform as the control plane for AI-driven infrastructure](https://www.hashicorp.com/en/blog/hcp-terraform-is-the-control-plane-for-ai-driven-infrastructure), [dynamic and static secrets in CI/CD](https://developer.hashicorp.com/well-architected-framework/secure-systems/secure-applications/ci-cd-secrets/dynamic-and-static-secrets)
- Google Cloud: [MCP AI security and safety](https://docs.cloud.google.com/mcp/ai-security-safety)
- [Datadog Security Labs: GitHub to AWS keyless authentication flaws](https://securitylabs.datadoghq.com/articles/exploring-github-to-aws-keyless-authentication-flaws.md)
- [Snowflake: per-PR databases for dbt projects](https://docs.snowflake.com/en/user-guide/tutorials/dbt-projects-on-snowflake-advanced-ci-cd-tutorial); [Lakebase: lessons from 100 PR databases](https://databricks.com/blog/lakebase-branching-cicd-lessons-100-pr-databases); [Neon branching with GitHub Actions](https://neon.com/docs/guides/branching-github-actions)
- [LangSmith auth proxy for agent sandboxes](https://www.langchain.com/blog/how-auth-proxy-secures-network-access-for-langsmith-agent-sandboxes); [Docker sandboxes: credentials](https://docs.docker.com/ai/sandboxes/security/credentials/)
- [vcluster preview environments](https://www.vcluster.com/docs/vcluster/integrations/github-actions/preview-environments); [Argo CD pull-request generator](https://developers.redhat.com/articles/2022/04/05/automate-cicd-pull-requests-argo-cd-applicationsets)
- [LocalStack with Testcontainers](https://docs.docker.com/guides/testcontainers-java-aws-localstack/run-tests); [Testcontainers Google Cloud module](https://github.com/testcontainers/testcontainers-java/blob/main/docs/modules/gcloud.md); [Ansible Molecule CI](https://docs.ansible.com/projects/molecule/ci/)
- [Score](https://docs.score.dev/docs); [Radius resource types and recipes](https://opensource.microsoft.com/blog/2025/06/30/expanding-platform-engineering-capabilities-with-radius-resource-types/); [Crossplane composite resources](https://docs.crossplane.io/v2.0/composition/composite-resources)
- [Copilot: skip approval for agent workflows (changelog)](https://github.blog/changelog/2026-03-13-optionally-skip-approval-for-copilot-coding-agent-actions-workflows/); [Copilot Agent Merge](https://docs.github.com/en/copilot/how-tos/copilot-on-github/use-copilot-agents/watch-and-fix-pull-requests); [Devin SDLC integration](https://docs.devin.ai/essential-guidelines/sdlc-integration)
- [azd pipeline config for GitHub Actions](https://learn.microsoft.com/en-us/azure/developer/azure-developer-cli/pipeline-github-actions); [Deploy to Cloud Run with GitHub Actions](https://cloud.google.com/blog/products/devops-sre/deploy-to-cloud-run-with-github-actions); [GitHub OIDC in Google Cloud](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-google-cloud-platform); [GitHub OIDC in Azure](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-azure); [App Service deployment best practices](https://learn.microsoft.com/en-au/azure/app-service/deploy-best-practices); [Static Web Apps preview environments](https://learn.microsoft.com/azure/static-web-apps/preview-environments)
- [aws-nuke (Thoughtworks Radar)](https://thoughtworks.com/radar/tools/aws-nuke); [Infracost](https://www.infracost.io/product/for-platform-managers)
