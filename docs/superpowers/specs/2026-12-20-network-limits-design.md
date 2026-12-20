# Network limits for the agent and for the code it writes: design (2026-12-20)

Status: draft for the owner, revised on 2026-12-20 after an independent review by Fable 5.2. It is still a draft: not approved, not planned, not built. Nothing in it was run on a GitHub runner; what comes from documentation alone is marked "docs only".

Source: Batch B, item B2 of `docs/superpowers/plans/2026-12-20-quality-must-haves.md` (must-have 4). Read against the code at commit 4115e86 and updated for f0859fb on the same branch, which turns `aiReview.enabled` on by default where the harness can run the reviewer (`aiReviewDefault`, `src/config/schema.ts:61`). So the "app under AI review" row below applies to most Claude Code installs. Decisions marked **Call** are the designer's, for the absent owner.

## Intent

The agent, the tests it writes and the trusted steps run on one machine as one user, with open network access. Agent-written test code can read the tokens of its parent processes through `/proc/<pid>/environ` and send them anywhere (`docs/status.md`, "Honest limits"; `docs/workflow.md`, "Credentials and residual risk"). The documents call this an accepted residual. This design reduces it.

## Goals

1. Each kind of untrusted run reaches only what it needs:

   | Run | May reach | Version 1 (owner decision 2) |
   |---|---|---|
   | dependency install (`deps`) | the package registry | yes, enforced |
   | trusted test, build, format and baseline runs | nothing | yes, enforced |
   | the app under AI review | nothing outside the machine | yes, enforced |
   | the agent | the model provider, GitHub | later. In version 1 the agent runs as its own account without `sudo`, with the network open |
   | the deploy command | the deploy target | **report only, not a control** (see "Deploy") |

2. A blocked call is reported to people and to the builder.
3. It fails closed: if the limit cannot be set, the untrusted code does not run. (Goals 3 to 5 are about the runs of the agent's code under the `factory-code` account; in version 1 the agent's own network stays open and the deploy list only reports.)
4. Code the agent wrote cannot switch the limit off.
5. No new right for the agent. It loses rights.

## Non-goals

- Stopping a leak through a host that is allowed. The agent must reach GitHub and the model provider, and both can carry data out (see "Honest limits").
- Limiting people, or the trusted steps' own calls to GitHub.
- Self-hosted runners without root, macOS or Windows runners.
- Enforcing anything on a member's own machine.

## Anti-goals

- No third-party service that receives the job's network events.
- No rule set that only looks like a limit (see "The sudo problem").
- No limit that is silently skipped when its set-up fails.

## Constraints

- Every job runs on `ubuntu-latest` (`src/ci/workflow.ts:327`, 367, 455, 472, 499, 530).
- GitHub-hosted Linux runners "run using passwordless `sudo`", and each is a new virtual machine ([GitHub-hosted runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners); docs, and `docs/workflow.md` Flow step 6 relies on it).
- The agent runs in its own session under a timeout (`src/ci/script.ts:2272`); `deps` runs in its own session with no secret (`docs/workflow.md`, Flow step 6); the test command gets a minimal environment (`src/cli/run-tests.ts:19`).
- The shell that trusted steps share lives in `.factory/prelude.sh`, outside the workflow, loaded only when its sha256 matches (`docs/workflow.md`, first paragraph). The workflow has room: with everything on, the tested configs render at about 203 KB (Claude Code), 202 KB (Copilot) and 230 KB with Jira (measured at this branch's head; `docs/handoff.md` says about 199 KB), against the 460,000-byte limit (`test/workflow.test.ts:1664` and `:1874`). About 230 KB are free.
- No key goes into a chat, a file or a command line (`docs/handoff.md`, section 8).
- A third-party action or tool needs a registry entry and a re-review every 180 days (`docs/third-party.md`).
- Claude Code is pinned to 2.1.319 and runs with `--permission-mode dontAsk` (`docs/third-party.md`; `docs/decisions.md`, build ruling 13).

## The sudo problem

A trusted step can set firewall rules with `sudo`. But the agent's tests run as the same user, and that user also has passwordless `sudo`. One line, `sudo iptables -F` or `sudo nft flush ruleset`, removes the rules. The agent's own tool rules do not allow `sudo`, but the code it writes is not held by those rules (`docs/workflow.md`, "Defence layers").

The same holds for a network namespace: `sudo nsenter -t 1 -n` steps back into the machine's network. And the runner's user can use Docker, which is root by another door. Not verified on the current image. Reported by the reviewer from the advisory pages, not opened by the designer: harden-runner's `disable-sudo` was bypassed through the runner user's `docker` group (CVE-2025-32955), and the tool then added `disable-sudo-and-containers` (GHSA-mxr3-8whj-j74r). That is the same door.

So on a same-user runner with `sudo`, **firewall rules alone stop mistakes, not an attacker**. They are worth little as a control and would be dishonest to present as one.

**The real fix is a different user.** Untrusted code runs as an account that is not in `sudoers` and not in the `docker` group. Then:

- it cannot change firewall rules or namespaces;
- it cannot read `/proc/<pid>/environ` of the trusted steps, which belong to another user. This closes the token read named in `docs/status.md` for everything the untrusted code does not hold itself;
- it cannot overwrite system binaries or write a later step's runner files, two more residuals `docs/workflow.md` lists.

This is what `docs/workflow.md` already says about `deps`: "only running `deps` as a separate unprivileged user, in a container or in a separate job would" isolate it.

## Approaches considered

| | What it is | Stops same-user code with sudo? | For | Against |
|---|---|---|---|---|
| 1. Firewall rules by a trusted root step, agent stays the runner user | `iptables`/`nftables` output rules | no | few lines | undone in one command |
| 2. Namespaces around each run (`unshare -n`, bubblewrap) | no network device inside | only with "no new privileges" set, and Docker hidden | no extra user | Ubuntu limits unprivileged user namespaces through AppArmor (Claude Code's docs carry an "AppArmor profile for Ubuntu" for bubblewrap; docs only). Same-user processes left outside can still be talked to through files |
| 3. Containers: `--network none` for tests, an inner network plus a filtering proxy for the agent | Docker on the runner | yes, if the socket is not passed in | well-known; also works on a member's machine | the client's whole toolchain must exist in an image; image pulls cost time and need a registry; the factory's guard works on the runner's files |
| 4. Claude Code's own Bash sandbox | bubblewrap plus a local proxy for the commands Claude runs | no | no code of ours | Anthropic: "Bash sandboxing isn't a security boundary". It covers only commands the agent starts, not the trusted test run. Environment variables stay readable. Claude Code only ([overview](https://code.claude.com/docs/en/sandboxing), [reference](https://code.claude.com/docs/en/sandbox-reference)) |
| 5. GitHub's agent firewall | built into Copilot cloud agent and Copilot code review | does not apply | none for us | "only applies to processes started by the agent via its Bash tool"; "should not be considered a comprehensive security solution"; the page offers no use outside Copilot ([docs](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/coding-agent/customize-the-agent-firewall)) |
| 6. GitHub's Agentic Workflow Firewall (`github/gh-aw-firewall`, `awf`) | a Squid container, an agent container, host firewall rules; the agent runs as the host user without `CAP_NET_ADMIN` | yes, by design | built for GitHub Actions; maintained by GitHub | third-party under the 180-day rule; needs Docker and `sudo`; pulls images each job; says it "does not guarantee that source code or secrets remain confidential after the agent is fully compromised"; one allow list per call, to be fitted to our five kinds of run ([security architecture](https://github.github.io/gh-aw-firewall/reference/security-architecture)). MIT licensed, per its repository page (reported by the reviewer; the designer's page did not state it) |
| 7. Third-party egress actions | `step-security/harden-runner` (Apache-2.0), `bullfrogsec/bullfrog` (MIT) | partly: both have a "no sudo" switch (bullfrog `enable-sudo: false`; harden-runner `disable-sudo`, which was bypassed through Docker, and `disable-sudo-and-containers`; CVE-2025-32955 and GHSA-mxr3-8whj-j74r, reported by the reviewer from those pages) | one step | harden-runner shows job events in StepSecurity's web app and is free only for public repositories ([README](https://github.com/step-security/harden-runner)); bullfrog has published bypass reports (titles seen in a search, pages not read) ([README](https://github.com/bullfrogsec/bullfrog)). Both set one policy for a whole job; we need a different list per step. Both fall under the 180-day rule |
| **8. A separate user, firewall rules by owner, and a small proxy in the factory CLI** | below | **yes** | no third-party code; one list per kind of run; also removes the `/proc` read and `sudo` | the work tree must change hands, and root then works on files the agent controls (a new privileged surface); real work in the trusted shell |

**Chosen: 8**, with 4 as an optional extra layer for Claude Code. It is the only option that answers the sudo problem without third-party code and with a list per kind of run. Option 6 is the fallback if owning a proxy is judged worse than depending on GitHub's tool (owner decision 4).

## Design

### Two accounts

A trusted step creates them at the start of each job, with `sudo`, before any repository code runs:

- `factory-agent`: runs the harness.
- `factory-code`: runs everything the agent wrote when a trusted step starts it: `deps`, the test, build, format and baseline commands, the app under review, the reviewer's `e2e.command`.

Neither is in `sudoers` or in the `docker` group. Two accounts, not one, so that the app under review cannot read the reviewer's credential (a limit `docs/workflow.md` names under "AI review") and the trusted test run cannot read the agent's.

The deploy command stays with the runner's user: it is given `deploy.secrets` on purpose. See "Deploy" for what that means for its list.

What keeps which account, made concrete:

- **The trusted CLI stays the runner's user.** In `run-tests` only the child, the client's test command, is switched to `factory-code` (the CLI builds its environment today, `src/cli/run-tests.ts:19`). The CLI's own reads and writes of evidence stay with the runner's user.
- **The accounts must be able to work.** They need to pass through `/home/runner/work` to the work tree and to run `node`, `claude` and Playwright's browser from wherever the trusted steps installed them (the runner's tool cache and the runner user's home; from knowledge, not seen). Whether those places are readable and executable for another user is **not verified** and is a trial row. If not, the set-up step must grant read and execute on exactly those paths, never write.
- **Secrets are never on a command line.** A line like `sudo -u factory-agent env KEY=value …` can be read by every account in `/proc/<pid>/cmdline`. The trusted step keeps the secret in its own environment and passes only the **name**: `sudo --preserve-env=NAME -u factory-agent …`. That the runner's `sudo` allows this is not verified. The fallback is a file with mode 0400 owned by the account in its fresh home, read by a small launcher and removed. A trial row checks that no secret shows in any command line.

### The work tree changes hands

- Before an untrusted run the trusted step gives the work tree to the account that runs next, **except the protected paths**, which stay with the runner's user and read-only.
- What that buys, stated narrowly. Today's chmod lock can be undone by the agent because it owns the files (`docs/workflow.md`, "Defence layers", layer 2). Afterwards the account **cannot edit a protected file in place**. It can still rename a runner-owned `.factory` or `factory.yaml` away and create its own, because it owns the repository root and so may change the root's entries. The same holds for every parent directory of a protected path. So **the identity check and the rewind stay the control**, as today. (A sticky, runner-owned root and parents would stop the rename; that is not designed and not verified.)
- **Root on a tree the agent controls.** The hand-over runs `chown` as root over files an untrusted account wrote. Rules: first kill every process of the account that held the tree, so nothing can swap a path during the walk; use `chown -h` and a walk that never follows links (`-P`); never touch a path outside the work tree. A planted symlink to a root-owned file must stay untouched (trial row). Hard links to files the account cannot write are refused by Ubuntu's default kernel setting (from knowledge, not verified).
- After the run the tree goes back to the runner's user. Trusted steps already treat it as untrusted and read from a fresh repository (`docs/workflow.md`, "Defence layers").
- Each account gets a fresh home under `$RUNNER_TEMP`.
- The session kill after each run is done with `sudo`, by user, so a process that left its session is killed too. That closes the "surviving daemon" residual for these accounts.
- Trusted git calls already pin their configuration by environment (`tcli`, layer 6); a `safe.directory` entry goes there.

### Network rules

Set by the same trusted step, matched by the owner of the sending process:

- IPv4 and IPv6 each get the same rules. A rule set for one family only leaves the other open.
- `factory-code`: everything rejected and logged, except loopback to **named ports**: the proxy's code port, and the app's port during the AI review (from `aiReview.e2e.ready`).
- `factory-agent`, version 1: no network rule (its list comes later), except that it cannot reach the proxy's code port. When its list comes: loopback to the proxy's agent port and the app's port only.
- **DNS.** "No DNS" does not hold while loopback is open: Ubuntu's stub resolver listens on 127.0.0.53 and forwards queries, so data can leave inside looked-up names (from knowledge, not seen on a runner). So 127.0.0.53 is blocked by an explicit rule for `factory-code`, on top of the named-ports rule. The proxy resolves names itself, as the runner's user.
- **Open point.** Tests that start a local server on a port of their own choosing would fail under "named ports only". Trial row 8 shows whether the trial's tests do. If they do, the fallback is "loopback open except 127.0.0.53 and the proxy's other port", and then everything else that listens on the runner's loopback must be listed first (trial row 4).
- the runner's user is not limited by these rules.

### The proxy (`factory net proxy`, part of the trusted CLI)

- A plain forwarding proxy for HTTPS `CONNECT` and HTTP, about 150 lines, no dependency. It is started by the trusted step from the default-branch copy of the CLI and runs as the runner's user.
- Version 1 has one port, the code port. The trusted step switches its list by phase: the `deps` list during `deps`, empty during tests, build, format, baseline and review. The agent port is added with the agent's list, later.
- It decides on the host name the client asks for and resolves the name itself. It does not decrypt.
- After resolving, it refuses loopback, link-local and private addresses (both families), so an allowed name cannot be pointed at the machine or at the cloud's metadata address.
- `CONNECT` is allowed only to port 443, and to port 22 for a host on the list that needs git over SSH. Any other port is refused.
- Every refused request is one log line: time, port, host, port number.
- The accounts get `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY=localhost,127.0.0.1` in their environment. Risk: a tool that ignores these variables has no route at all and fails. Node's own `fetch` ignores `HTTPS_PROXY` by default (from knowledge, not verified), so install scripts and tools written on it may break under `enforce`; the report names the refused host.

### The allow lists (`factory.yaml`, protected, read from the default branch)

```yaml
network:
  mode: enforce            # off | report | enforce
  deps:   [registry.npmjs.org]         # added to the default for stack.language
  tests:  []                           # empty: the test run has no network
  deploy: [api.cloudflare.com]         # report only in version 1
  # agent: []                          # later, not in version 1
```

- Defaults the factory adds: for `deps`, the registry of `stack.language`.
- Later, for `agent`: `github.com` and `api.github.com` (the agent pushes and comments) and the model provider's host. The repository names a host only for OpenRouter (`src/harness/claude-code.ts:161`, `src/harness/copilot.ts:125`) and for a configured `baseUrl`; Anthropic's own host is Claude Code's default and appears nowhere in the code. The exact host lists for Claude Code and for Copilot are **not verified**.
- Entries are exact host names in version 1. No wildcards (later), no paths, no IP addresses. `validate-config` refuses anything else.
- `report` sets everything up and logs, but refuses nothing. It is for a client's first week.
- The lists and the mode are covered by the `FACTORY_COMMANDS` fingerprint, so a change needs a re-install.

### Each kind of run

- **`deps`:** as `factory-code`, code port with the `deps` list. Install scripts are repository code; they reach the registry and nothing else. The install after an update merge (`run-tests --install`) is the same.
- **Agent:** as `factory-agent`. Version 1: no network list. It loses `sudo`, Docker and the read of the trusted steps' `/proc`. Its own Bash commands (the test command it may run) have the same reach as the agent, because it starts them. It must be a separate account even without a list: code it starts as the runner's user could use `sudo` to undo the rules for `factory-code`.
- **Trusted tests, build, format, baseline:** as `factory-code`, no reach. A test that needs the network fails, and the report says which host.
- **AI reviewer:** the reviewer harness as `factory-agent`; the app and `e2e.command` as `factory-code`. The reviewer's wrappers (`review http`, `review screenshot`) keep their origin check (`src/review/http.ts`). The browser already refuses every request off the app's origin with a route guard (`src/review/http.ts:174`); the firewall adds what that guard cannot see, WebSocket connections (`src/review/http.ts:164`, marked unverified there). The trusted review log (`docs/workflow.md`, "AI review", "The e2e that ran") gets **no stronger** than today: the wrappers run as the reviewer's account, so that account must be able to write the log, and only the reviewer's tool rules keep its file tools away, as now. The gain is on the other side: the app, as `factory-code`, can no longer write it.
- **Deploy:** the deploy command runs code from the pull request as the runner's user, which has passwordless `sudo`. A list for it can be removed by the code it limits, so by this design's own rule ("The sudo problem") it is **not a control**. **Call:** the `deploy` list is **report only**: the facts say "Deploy network: reported, not enforced", and the goals table says the same. The other way, a third account without `sudo` that is handed `deploy.secrets`, is the real fix and is left for later: a client's deploy tool may need Docker, a login cache or the runner's tool paths, none of it tried, and a broken deploy costs more than an honest label. What version 1 does give: the trusted tests before the deploy run as `factory-code` and can no longer read `deploy.secrets`.
- **Tool installs by trusted steps** (the harness, Playwright): the runner's user, unchanged.
- **Copilot:** later, not in version 1. It has no path-scoped deny (`docs/workflow.md`, layer 0), so the separate account would help it most, but nothing about it running as another account was tried.

### Reporting a blocked call

- After each untrusted run the trusted step reads the new proxy lines and the kernel's reject log.
- `network.json` in the evidence folder (a CI-owned record that does not move the CODE SIG, like `baseline.json`): per stage, the kind of run, the host, the count.
- The pull request's facts block gets one line, for example "Network: 3 calls refused (tests: `registry.yarnpkg.com`)". Host names are shown as code, checked against the host-name pattern, at most 20, because the code that made the call chose them.
- The build prompt's facts say the same, so the builder knows why a command failed and does not chase it.
- A refused call does not fail the run by itself.

### Fail closed

- If an account, a rule or the proxy cannot be set up, the step stops before any repository code: "Factory stopped: could not set the network limit. The agent was not run." The chmod lock fails the same way today (`docs/workflow.md`, layer 2).
- Before each untrusted run a self-check runs as that account: a direct connection must be refused, and a proxy request for a host not on the list must be refused. If either gets through, the run does not start.
- If the proxy dies, the accounts have no route out at all.

### Local runs

On a member's machine the factory has no root and cannot be sure of the operating system. It can offer, not enforce:

- For Claude Code, `factory run` can turn on Claude Code's Bash sandbox with an empty host list, so commands the agent starts have no network (Linux, macOS, WSL2; Linux needs two packages; docs only). How the setting is passed on the pinned version is not verified.
- The advice already in `docs/onboarding.md` ("Run `factory run` inside a container or a virtual machine") gains one sentence: give that container an egress allow list.
- `meta.json` records which was used (`localRun.network: none | claude-sandbox`), so the facts never claim a limit that was not there.
- CI's part of a local change (trusted tests, deploy) runs with the full limit.

### Size

The account, rule and hand-over functions go into `.factory/prelude.sh`. The proxy, the self-check and the report are CLI commands. The workflow gets one set-up step per job and a wrapper word in front of each untrusted call. Target: under 4 KB in the largest render, measured by the existing size tests. Size is not a constraint here (about 230 KB are free); keeping logic in the prelude and the CLI is the habit, and the limit is not raised.

## Trust and security

- The set-up runs before any repository code and is trusted shell from the default branch. It uses `sudo`. Trusted steps could always use it, but this is new in kind: root now acts on a work tree that untrusted accounts wrote (the hand-over), again and again during a job. That is a new privileged surface, bounded by the rules under "The work tree changes hands" and by a trial row.
- The proxy is new code that decides security. It is small on purpose, has no dependency, and gets its own tests with a fake upstream.
- The lists are in `factory.yaml`, which the agent cannot change.
- `report` mode is not a control and the facts line says "not enforced". The same holds for the deploy list in every mode.

## Honest limits

- **Version 1 leaves the agent's network open.** Code the agent starts can send anything it can read anywhere. Version 1 closes the trusted runs (`deps`, tests, build, format, baseline, the app under review), the `sudo` door and the `/proc` read; it does not close the agent.
- **Allowed hosts carry data.** Even with the later agent list, code the agent starts can push to any repository on `github.com` with a token it brought, or send text to the model provider. An allow list narrows the ways out; it does not close them. Only the trusted test run, which has no network, is closed.
- **The deploy command is not limited.** Its list only reports.
- **Protected paths can still be renamed away** by the account that owns the root; the identity check catches it afterwards, as today.
- **The agent still holds its own credential and the job token.** They are in its environment by design. Code the agent starts can read them and use the allowed hosts.
- **Host names, not content.** The proxy sees the name asked for. A shared front-end host can serve another tenant (domain fronting; Claude Code's docs warn of the same for their proxy).
- **Tests that need Docker or the network break** under `enforce`. Adding `factory-code` to the `docker` group would undo the design.
- **What the runner leaves readable to every user** (its own files, step scripts, the event file) was not checked.
- **Kernel or `sudo` bugs** are out of scope.

## Testing

Offline: unit tests for the proxy (allow, refuse, wildcard, log line, malformed requests), for the list rules in `validate-config`, for the report; render tests for off-renders and size; the pipeline tests run with `network.mode: off`, because the test machine has no `sudo` set-up.

On GitHub only: everything about accounts and rules. Rows in a new `acceptance/network-limits.md`, empty until seen.

## What is not verified

- That `useradd`, owner-matched firewall rules and the reject log work on the current `ubuntu-latest` image.
- That the runner's user is in the `docker` group, and what else it can reach as root.
- That `/proc/<pid>/environ` of the step shell is unreadable to the new accounts.
- That Claude Code, Copilot, `gh`, `git`, `npm` and `pnpm` honour `HTTPS_PROXY`.
- The hosts Claude Code and Copilot need.
- That Chromium starts as `factory-agent` on the current image, and that the accounts can reach the work tree, `node`, `claude` and Playwright where they are installed.
- That the stub resolver on 127.0.0.53 exists on the runner and is closed by the rule; that the IPv6 rules hold.
- That `sudo --preserve-env=NAME` works on the runner and leaves no secret in a command line.
- That the hand-over leaves a planted symlink's target alone.
- That Node's `fetch` ignores `HTTPS_PROXY`, and which of the client's tools that breaks.
- The time `chown -R` takes on a tree with dependencies.
- Claude Code's sandbox settings on 2.1.319, and that it starts on the runner.
- The install route of `gh-aw-firewall`; its MIT licence, harden-runner's switches and the two advisories are as the reviewer reported them, not opened by the designer; bullfrog's bypass reports.

## Decisions only the owner can make

1. **Trusted steps create two accounts with `sudo` and run the agent and its code as them.** Recommendation: yes. Yes: this design, including root handing the work tree over. No: only option 1 is left, which stops mistakes and not an attacker, and the documents must keep saying so.
2. **Version 1 scope.** Recommendation: two accounts; tests, build, format, baseline and the app under review with no network; `deps` through the proxy with exact host names. Moved to "later": the agent's own allow list, wildcard entries, Copilot, an enforced deploy list (a third account), and "the factory pushes for the agent" (not designed here). Everything at once: the agent's ways out narrow sooner, but the first version then depends on host lists nobody has recorded and on Claude Code honouring the proxy, which only a paid run can show. Less (tests only, `deps` open): no proxy to own, and install scripts keep the open network.
3. **The default mode.** Recommendation: `off` for existing installs, `report` for a new install's first runs, `enforce` once the lists are known. `enforce` at once: safest, but a client's first run may fail on a missing host. `off` for all: nothing changes until someone turns it on.
4. **Own proxy or GitHub's `gh-aw-firewall`.** Recommendation: own proxy. Own: no third-party code, a list per kind of run, we carry its bugs. `gh-aw-firewall` (MIT, as reported): GitHub carries the bugs; we take a registry entry, image pulls in every job, Docker, and one more moving part to re-review every 180 days.
5. **Clients whose tests need the network or Docker.** Recommendation: they list the hosts under `network.tests`; Docker-based tests stay outside `enforce` and the facts say so. The other answer is to refuse `enforce` for them.
6. **Claude Code's sandbox as an extra layer, in CI and in local runs.** Recommendation: try it in local runs first; it is the only thing on offer there. No: local runs keep only the container advice.

## What must be tried on the trial repository before building

Only the last row needs a model call. Use a scratch workflow on the trial repository, not the factory workflow; work there is already allowed (`docs/handoff.md`, section 8).

1. Create an account without `sudo` and run a command as it under `setsid` and `timeout`; kill everything it started.
2. Owner-matched reject rules: a direct connection from the account fails; one from the runner's user works; the reject is in the log.
3. As the account: `sudo`, `docker`, and reading `/proc/<pid>/environ` of the step shell all fail. A DNS lookup as the account fails, also when sent straight to 127.0.0.53. An IPv6 connection fails. `factory-code` cannot reach the other account's port.
4. List what in `$RUNNER_TEMP`, the workspace and the runner's own folder is readable by another user, and what listens on loopback. Can the account pass through `/home/runner/work` and run `node`, `claude` and Playwright's browser where they are installed?
5. A 30-line stand-in proxy: `npm ci`, `pnpm install`, `git push` and `gh api` through it, with direct access refused. A script using Node's own `fetch`, to see whether it honours `HTTPS_PROXY`. (`claude --version` proves nothing here: it makes no network call. Only the paid row 13 shows that Claude Code honours the proxy.)
6. The hosts each tool asked for, written down from the log.
7. The hand-over (`chown -h`, no links followed) of the trial repository's tree with dependencies: the time. With a planted symlink to a root-owned file, and one swapped in by a process left running: the target's owner must not change.
8. The trial's own tests (`npm run test:factory`) as the account with no network: do they pass?
9. `wrangler dev` as `factory-code` and Chromium as `factory-agent`, loopback only: does the reviewer's screenshot still work?
10. A canary value passed to a command as the account, the way the design passes a secret: it must show in no `/proc/<pid>/cmdline` and in no `ps` output of any account.
11. A protected path under an account-owned root: confirm the account can rename it away, and that the identity check reports it.
12. Proxy rules: a listed name that resolves to a loopback or private address is refused; `CONNECT` to a port other than 443 and 22 is refused.
13. With the owner's yes for the spend (one spec stage on Haiku, about 0.02 USD by the recorded figures): one agent stage as `factory-agent`. In version 1 this shows that the agent works as another account; with the stand-in proxy set, it is the only row that shows Claude Code honours the proxy, which the later agent list needs.
