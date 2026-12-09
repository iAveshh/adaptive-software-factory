# Adaptive Software Factory: Design

Date: 2026-12-09
Status: approved; implemented in Phase 1/1b (see docs/status.md)

## 1. Intent and why

The owner is an independent consultant who builds and deploys software in
client workspaces. They want one reusable, end-to-end "factory": a
pipeline that takes a client's request through spec, plan, build, verify
and deploy, using Claude Code agents, with humans approving the points
that matter.

"Adaptive" means two things:

1. **Per client:** the factory fits each client's stack, tracker, code
   host, deploy target and approval rules through configuration, with no
   forking.
2. **Over time:** the factory gets better across engagements. Changes to
   its prompts, skills, routing and checks are proposed, scored against a
   fixed evaluation suite, and kept only if they score better.

Why this shape: client code must stay in the client's environment (this
is what makes security review and procurement easy), but the consultant
still wants every engagement to make the next one better.

## 2. Goals, non-goals, anti-goals

**Goals**
- Request to deployed change, end to end, in a client's own repo and CI.
- Human approval gates at spec, plan, and production deploy (configurable
  per client).
- Evidence with every change: tests run, review notes, security scan,
  deploy result, cost.
- A measurable improvement loop that cannot silently make the factory
  worse.
- A client onboarding that takes hours, not days.
- Works on the AI coding tool the client already pays for: Claude Code
  first-class, GitHub Copilot and Cursor supported (see section 5).

**Non-goals**
- Hosting a multi-tenant service that touches client code (that was
  approach B and was rejected).
- Replacing client engineers' review of production changes.
- Building a general-purpose agent framework. The factory sits on Claude
  Code.

**Anti-goals (failure even if it technically works)**
- Client source code, secrets or tickets leaving the client environment.
- An improvement loop that adopts a change because it "looks better" with
  no eval evidence.
- Fast output that clients cannot audit or maintain.
- Dependence on unvetted community plugins inside client workspaces.

## 3. Constraints

- **Trust boundary (decided by the owner):** nothing passes through the
  consultant's infrastructure. Runs use the client's own credentials
  (the client's Anthropic API key, or their Copilot or Cursor
  licenses) in the client's CI, under the client's data terms. The
  consultant's own seat or key is not used in client CI.
- Runs on the client's CI with a supported harness: Claude Code, GitHub
  Copilot (CLI and coding agent) or Cursor (CLI). The harness is a
  `factory.yaml` setting.
- Language and stack agnostic. GitHub is the first code-host adapter;
  others come later.
- Telemetry is opt-in per client and metrics only: no code, no ticket
  text, no secrets.
- Every third-party skill or plugin is reviewed and version-pinned before
  it enters a client install.

## 4. Approaches considered

- **A. Per-client plugin only.** Safest, but each client's factory learns
  alone and improvements ship by hand.
- **B. Hosted central service.** Strongest learning and one dashboard, but
  client code passes through the consultant's infrastructure, and the
  consultant ends up running a product.
- **C. A, plus a learning loop in the consultant's own lab.** Chosen by
  the owner. Clients get the contained plugin. The lab improves it using
  opt-in metrics and its own golden tasks, then ships new plugin versions.

## 5. Architecture

Two planes that never share client code.

**Client plane** (installed per client, runs in their repo and CI)
- **Portable core:** stage skills as `SKILL.md` files, shared
  instructions in `AGENTS.md`, subagent definitions, and gate scripts.
  The same files are the source of truth for all harnesses. Initial
  research (search results, to be verified in Phase 1): Copilot reads
  `AGENTS.md`, `.github/skills/`, `.claude/skills/` and `.agents/skills/`
  and has `.agent.md` custom agents; Cursor reads `AGENTS.md`,
  `.cursor/skills/` and `.claude/agents/`, and has `.cursor/hooks.json`.
- **Harness adapters:** a thin layer per harness for packaging (Claude
  Code plugin, Copilot `.github/` layout, Cursor `.cursor/` layout),
  headless invocation in CI, hooks, model selection and cost capture.
  Features that exist only in one harness (the advisor, slash commands,
  Claude Code hooks) are adapter-specific, with an equivalent or a
  fallback in the others.
- `factory.yaml` per client: stack, tracker, code host, deploy adapter,
  approval gates, risk tiers, advisor model, telemetry opt-in.
- CI workflow that runs the pipeline headless (`claude -p`) on a trigger
  (labelled issue, PR comment, schedule).
- Evidence folder per change: spec, plan, test output, review, deploy
  record, cost.

**Lab plane** (the consultant's own repo and machines)
- Golden task suite: small, public or synthetic projects with known-good
  outcomes, covering the stack types the consultant serves.
- Eval runner: runs a candidate factory version over the golden tasks and
  records pass rate, retries, cost, time.
- Improvement agent: reads opt-in metrics and eval failures, proposes
  edits to the plugin (prompts, skills, routing, checks).
- Release gate: a candidate ships only if it beats the current version on
  the suite and does not regress any individual task. Otherwise it is
  reverted.

## 6. Pipeline and skill selection

Skills were chosen for fit to a regulated, client-facing,
dev-to-deploy flow. Where two options overlap, one is picked.

| Stage | Skill or tool | Why this one |
|---|---|---|
| Intake and spec | superpowers:brainstorming | Turns a vague request into an approved written design; hard gate before building |
| Research (as needed) | deep-research | Multi-source comparison for stack or vendor questions |
| Planning | superpowers:writing-plans | Produces bite-sized, testable steps a subagent can execute |
| Isolation | superpowers:using-git-worktrees | Keeps parallel work off the client's main branch |
| Build | superpowers:subagent-driven-development, superpowers:dispatching-parallel-agents | Independent tasks in parallel with review between them |
| Test discipline | superpowers:test-driven-development | Verification evidence is the factory's core output |
| Debugging | superpowers:systematic-debugging | Stops guess-and-retry loops |
| Review | superpowers:requesting-code-review, `/code-review`, `/security-review`, `/simplify` | Layered: spec compliance, correctness, security, cleanup |
| Completion | superpowers:verification-before-completion | No "done" without command output |
| Merge and ship | superpowers:finishing-a-development-branch, `/ship` | Branch to PR to merge, with CI watch (`/steward` after PR open) |
| Deploy | Per-client deploy adapter (see below) | Deploy targets differ per client |
| Scheduled and recurring work | `/schedule`, `/loop` | Nightly eval runs, dependency checks |
| Improving the factory | superpowers:writing-skills, skill-creator | Skill changes are tested, not just edited |
| Second opinion | `/advisor` (see section 7) | Stronger model at decision points |

**Deploy adapters (per client, only the ones needed)**
- Vercel plugin from the Anthropic Directory for Vercel clients.
- coderocket for generating GitHub Actions pipelines for new repos.
- Hand-written adapters (Terraform, Kubernetes, cloud CLIs) where neither
  fits.

**Ideas borrowed, not installed wholesale:** the community "Agent
Protocols" plugin (spec-driven development, security hardening, shipping
and launch, incident response) and the "Factory" plugin (separate PO, DEV,
QA, CR agents). The consultant reads them, copies what fits into the
`adaptive-factory` plugin with attribution, and pins the result.

**Excluded by default, with reasons**
- **ponytail:** its "write the least code" bias conflicts with the
  test-first discipline and its savings figures are the author's own,
  unverified. The lab can test it on the golden suite as a candidate
  change; it enters a client install only if it wins there.
- **software-framework, ultrapowers-dev and similar skill bundles:**
  broad pattern libraries that duplicate the chosen skills and widen the
  review surface in client workspaces. Individual skills (for example
  OWASP security) may be copied in after review.

## 7. How /advisor is integrated

`/advisor` is Claude Code's built-in advisor tool: the working model
consults a second, stronger model at key moments. It runs server-side,
needs Claude Code v2.1.260 or later, works in headless `-p` mode and the
Agent SDK, and the advisor must rank at or above the session's main model.
It is documented as experimental, and one third-party report describes
reliability problems, so the factory must not depend on it alone.

Consult points, written into the stage skills and enforced by a hook where
possible:

1. **Before committing to a design** (after spec, before plan).
2. **After the plan, before build starts** on any change tagged medium or
   high risk.
3. **When stuck:** after two failed fix attempts on the same failure.
4. **Before declaring done and before any production deploy.**
5. **In the lab:** on each improvement-agent proposal, before it enters
   the eval gate. The eval result decides, not the advisor.

**Harness note:** `/advisor` is a Claude Code feature. On Copilot and
Cursor the same checkpoints use the reviewer-subagent fallback with the
strongest model the client's plan allows. The checkpoint logic lives in
the portable stage skills, so it is the same on every harness.

Per client: `advisorModel` set in `factory.yaml`; advisor can be disabled
(`CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1`) where policy forbids it.

**Fallback when the advisor is unavailable:** checkpoints 1 to 4 run
through a reviewer subagent on a stronger model, so the pipeline's shape
does not change. Checkpoint 4 is two consults (before done, before
deploy). Checkpoint 5 (lab) has no fallback: the eval gate decides, and
the advisor is optional there. Advisor output is recorded in the evidence
folder.

## 8. Adaptation loop

1. Collect: per-run metrics (pass rate, retries, failed checks, cost,
   time, gate outcomes), opt-in, with no code.
2. Diagnose: improvement agent clusters failures and proposes one change
   at a time (prompt, skill text, routing rule, check).
3. Advise: `/advisor` reviews the proposal.
4. Evaluate: candidate runs the golden suite against the current version.
5. Decide: adopt only if the aggregate improves and no task regresses.
   Otherwise revert and record why.
6. Release: new plugin version, tagged, with a changelog. Clients update
   on their own schedule.

Research basis: the 2026 harness-evolution papers (for example Agentic
Harness Engineering) report gains from eval-gated, one-change-at-a-time
loops and warn that unchecked self-modification stagnates or degrades.

## 9. Governance and safety

- Human gates: spec approval, plan approval, production deploy approval,
  all on by default and configurable by risk tier.
- Least privilege: the factory's CI identity gets scoped tokens, branch
  protection stays on, no direct pushes to the client's main.
- Secrets never enter prompts, evidence folders or telemetry.
- Audit: every change has an evidence folder and a trace of which factory
  version produced it.
- Supply chain: third-party skills and plugins are read, pinned and
  vendored before use.

## 10. Phases

- **Phase 1 (first deliverable):** plugin skeleton, `factory.yaml`
  schema, pipeline stages wired to the chosen skills, advisor checkpoints
  with fallback, GitHub adapter, one deploy adapter, evidence folder, CI
  workflow, onboarding guide. Proven on a sample TypeScript web app on GitHub, on Claude Code.
- **Phase 1b:** Copilot and Cursor adapters, proven on the same sample app
  with the same acceptance run. Includes verifying each harness's
  headless flags, hooks and skill loading against official docs.
- **Phase 2:** golden task suite, eval runner, metrics format, improvement
  agent, release gate, nightly runs.
- **Phase 3:** more code-host and deploy adapters, opt-in telemetry
  pipeline, cross-client reporting.

## 11. Calls made by the designer (not yet confirmed by the owner)

- Plugin name `adaptive-factory`.
- GitHub as the first code host; Vercel or a generic CLI deploy as the
  first adapter.
- ponytail excluded by default; evaluated in the lab.
- Community plugins used as references and vendored after review, not
  installed as live dependencies.
- Golden suite starts at about 10 tasks across 2 to 3 stack types.
- Advisor consult points as listed in section 7.
- **Harness scope:** Claude Code is built first (Phase 1); Copilot and
  Cursor adapters follow in Phase 1b. The owner asked for all three; the
  split is the designer's call to keep Phase 1 provable.
- **Slash commands in section 6** (`/code-review`, `/security-review`,
  `/simplify`) belong to the Claude Code adapter. The portable stage
  skills carry the same review steps in plain instructions so Copilot and
  Cursor runs get them too.
- **Proof stack:** TypeScript web app on GitHub (owner's choice).
- **Approval gates in headless CI:** the pipeline never waits. Each gate
  ends the run and a human response re-triggers it. Spec and plan are
  committed to a pull request; approval is a PR review or label.
  Production deploy uses the code host's environment protection rule
  (GitHub environment approval). Intake runs a non-interactive variant of
  brainstorming that drafts the spec from the ticket and posts open
  questions as PR comments.
- **Risk tiers:** low, medium, high. Assigned by path and label rules in
  `factory.yaml`. The agent may raise a tier but never lower it. Defaults:
  low = spec gate only; medium = spec, plan, and deploy gates plus advisor
  checkpoint 2; high = all gates plus a required human reviewer on the
  PR.
- **Phase 1 deploy adapter:** a generic "run this command, capture
  output, gate on approval" adapter. Vercel and others are later
  adapters behind the same interface.
- **Phase 1 "proven":** one sample-repo feature through all three gates,
  one forced failure path (failing test, then recovery), and a deploy to
  a sandbox target, with the evidence folder complete.
- **Evidence and cost:** evidence is written to an `evidence/` folder on
  the PR branch, scrubbed for secrets before commit, and also saved as a
  CI artifact. Cost is taken from the headless run's JSON output; the
  builder confirms the field.
- **Commands that only a typed user line can start (`/ship`, `/steward`):**
  the headless pipeline does not call them. It uses the underlying git,
  `gh` and CI steps directly; those slash commands stay for interactive
  consultant use.
- **Superpowers:** a pinned plugin dependency, not vendored, subject to
  a license check in Phase 1. Other third-party material is vendored
  after review as stated in section 3.

## 12. Left to the builder

- Directory layout and packaging of the plugin.
- Exact `factory.yaml` schema and validation.
- Metrics schema and storage for the lab.
- Choice of eval runner implementation.
- Hook implementation details for enforcing checkpoints.
