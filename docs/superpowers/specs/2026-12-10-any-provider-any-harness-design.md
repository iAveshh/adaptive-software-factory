# Any provider, any harness, any team member: design

Date: 2026-12-10. Status: draft, awaiting owner approval. Extends `2026-12-09-adaptive-software-factory-design.md`.
Where the two disagree, this one wins (it replaces "client's own API key" and the fixed harness list).

## Intent

Whoever uses the factory brings what they have: a model API key, or a Claude or Copilot licence (personal or
enterprise). Several members of one team use it on one repository, on different changes, each with an organisation
key or their own licence. If one agent setup is unavailable, another can be used. Nothing belonging to the
factory's author is built in.

## Goals

- Harness and sign-in are separate settings. Harnesses: Claude Code, Copilot CLI, OpenCode.
- Organisation credentials run in CI. A member's personal licence is used on that member's own machine.
- An ordered list of agent setups; the next one is used when the previous one cannot run.
- Branch, evidence, approvals, verification record and deploy are the same wherever the agent ran.

## Non-goals

- Cursor (still deferred). A model proxy. Storing per-member credentials in GitHub.
- Equal strength across harnesses: differences are documented, not hidden.
- Cost figures where a harness reports none (recorded as not reported).

## Anti-goals (failure even if it "works")

- A step that holds more than one agent credential, or any credential it does not need.
- A member's personal licence leaving their machine, or paying for another member's change.
- Switching agent halfway through a stage.
- A weaker harness silently getting the same claims as a stronger one.

## Approaches

| Approach | Trade-off | Decision |
|---|---|---|
| A. One adapter per harness, sign-in chosen in config | three harnesses to test and secure | **Picked by owner** |
| B. OpenCode only | one adapter; loses advisor and existing adapters; no Anthropic endorsement found for Claude licences through it | rejected |
| Model proxy in front of everything | licence sign-ins generally cannot be routed through one | ruled out |

For personal licences the owner picked **the member's own machine** over per-member GitHub secrets (which any
teammate with write access could read).

## Sign-in options

| `auth` | Harness | Where | Credential |
|---|---|---|---|
| `anthropic-key` | claude-code, opencode, copilot | CI or local | `ANTHROPIC_API_KEY` |
| `openrouter-key` | opencode, copilot; claude-code with Claude models only | CI or local | `OPENROUTER_API_KEY` |
| `opencode-key` | opencode | CI or local | OpenCode Console key |
| `openai-compatible` | opencode, copilot | CI or local | `baseUrl` + key secret name |
| `claude-licence` | claude-code | CI (token from `claude setup-token`) or local login | token / own login |
| `copilot-org` | copilot | CI | built-in token, `copilot-requests: write`, billed to the organisation |
| `copilot-licence` | copilot, opencode | CI (user token) or local login | token / own login |

All of this is from official documentation read 2026-12-10 and is UNVERIFIED until run. The build verifies each row
it ships and marks the rest unverified in the acceptance runbook. Docs warn when `claude-licence` or a user's
Copilot token is configured for CI on a repository more than one person uses: it is one person's licence paying for
everyone. Anyone may still do this on their own repository.

## Configuration

`factory.yaml` (read from the default branch) holds the team's choices:

```yaml
agents:                       # CI setups, tried in order; may be empty (local-only team)
  - harness: claude-code
    auth: anthropic-key
  - harness: opencode
    auth: openrouter-key
    model: openrouter/<vendor>/<model>
localHarnesses: [claude-code, copilot, opencode]   # what members may use locally
approvals:
  notAuthor: false            # true: the ticket's author cannot approve its spec or plan
```

The old `harness:` / `harnessVersion:` keys keep working as a one-entry `agents` list. `factory install` installs
the files for every harness named in either list.

## CI behaviour

- Before each agent stage, take the first `agents` entry whose credential is present and whose CLI installs.
- If that run fails and left the work tree and remote branch unchanged, try the next entry for the same stage.
  If it changed anything, do not switch; the stage fails as today.
- Each entry gets its own step; a step holds only that entry's credential.
- The evidence records harness, sign-in kind and model per run (never the credential).
- With no usable entry (including an empty list), the workflow comments that the stage is ready and names the
  local command.

## Local runs

`node .factory/factory.mjs run <change-id>` (or a ticket number for a new change):

- Runs the next agent stage only (spec, plan, build, or verify) with the member's own signed-in CLI, in a separate
  git worktree on `factory/<id>`, with the same skills and permission rules as CI. It stops at every human gate.
- Uses the trusted CLI and config from the default branch. Refuses if the branch moved since it started; never
  force-pushes.
- Pushes the branch and evidence as the member. A change marked with the label `factory:local` is not picked up by
  CI agents, so the two never work the same change at once.
- CI then does the trusted part without any model credential: risk tier, gate checks, tests, and recording the
  verified code. Deploy runs only in CI.

Honest limits, to be stated in the docs:

- The spec, plan, review and checkpoint records from a local run are only as trustworthy as that member's machine.
  Low and medium tiers rest on the environment approval; high tier also on another person's GitHub review.
- On the member's machine the agent has that user's access. There is no operating-system sandbox; the harness
  permission rules are the only limit. Running it in a container is recommended.

## OpenCode adapter

OpenCode allows everything by default, so the adapter ships a deny-everything-first configuration and allows only
what the other adapters allow. It reads the existing skills and `AGENTS.md`. No advisor (reviewer-subagent
fallback). Its configuration paths join the protected-path list. Run output format and cost are undocumented:
parse defensively and fail closed.

## Teams

Existing behaviour covers parallel changes (one branch, evidence folder and run queue per change). `notAuthor`
adds the option to require a second person at the spec and plan gates; the high tier already requires a named
reviewer.

## Build order

1. `agents` list and sign-in options for Claude Code and Copilot in CI. Then the real GitHub test.
2. OpenCode adapter.
3. Local run and the credential-free CI verification.
4. Fallback between entries, and `notAuthor`.

Each step is usable and tested on its own.

## Constraints

- Existing guarantees stay: trusted CLI from the default branch, protected paths, human gates, verified-code check.
- TypeScript, tests first, no new runtime dependency without a third-party registry entry.
- Plan limits seen on the owner's account: no branch protection or deploy reviewers on a private repository.

## Left to the builder

File layout, config schema details, workflow rendering, and how each CLI is detected and installed.
