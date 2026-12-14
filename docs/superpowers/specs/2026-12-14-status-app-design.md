# Factory status app (MCP App): design

Status: approved by the owner on 2026-12-14. Nothing built.

## Intent

People who use the factory spend their time finding out where changes stand and what is waiting on them: in the trial that meant reading pull requests, labels, comments and evidence files one by one. This app shows it inside the chat app or editor they already work in, as cards that update by themselves and animate when a stage changes. It should feel like a well-made developer tool: dense, calm, smooth.

## Who it is for (owner)

- **Developers:** "what is waiting for me?" and "where is change #15?": one card per change.
- **Technical program managers:** "how is this repository doing?": a health view for one repository.

One repository at a time (owner).

## Goals

- A developer card per change: stage bar (spec, plan, build, verify, deploy), what it waits on and for how long, tests, review result, cost, and buttons that open the pull request, the diff and the evidence folder on GitHub.
- A health view for one repository over the last 14 days: changes merged (and the change against the 14 days before), median time from ticket to merge, the share of tracked time (waits on people plus agent runs) spent waiting on people, total and per-change cost; under it, a bar splitting agent work from waiting on people; then only the changes that need attention (waiting on a person, failed run). Clicking one opens its developer card in place (proposal accepted by default; the owner may change it).
- **Live:** a card shows a change on GitHub within about 15 seconds, without the user asking again (owner).
- **Smooth:** stage changes animate (owner): see "Motion".
- Works in any host that supports MCP Apps; in a host that does not, every tool still returns a useful text answer.

## Non-goals

- Approving, merging, re-running or commenting from a card. Every button opens GitHub.
- Several repositories in one view.
- A hosted service, webhooks, or any stored history of our own.
- Changing the factory's workflow or evidence format.
- A terminal interface.

## Anti-goals (a failure even if it works)

- Anything that lets the agent in the session approve a gate, directly or by steering a button. The human approval must stay a human act on GitHub.
- The GitHub token reaching the card (browser code) or the model.
- Figures that look precise but are not: too little history, or stage times guessed.
- Janky motion: flashing, layout jumps, animation on first paint, motion for users who asked for less.

## Constraints

- MCP Apps extension (`io.modelcontextprotocol/ui`, spec 2026-01-26): a tool names a `ui://` HTML resource the host shows in a sandboxed iframe; the view may call the server's tools whose `_meta.ui.visibility` includes `"app"`; by default the view has no network access (`connect-src 'none'`), and we keep it that way: all data comes through the server.
- The host's theme arrives in `hostContext` (`theme`, CSS variables such as `--color-background-primary`, `--font-mono`).
- The spec does not say whether a view keeps running while it scrolls up the conversation; this differs per host and must be tested.
- Supported hosts per the MCP Apps overview: Claude, Claude Desktop, VS Code with GitHub Copilot and others. Claude Code is not confirmed.
- Node 22, TypeScript, esbuild single-file bundle, as the factory.
- New dependencies need a `third-party.json` entry (licence read, `reviewedAt`), as every factory dependency.
- GitHub REST rate limit: 5,000 requests an hour per user; conditional requests answered `304` do not count.

## Approaches (owner chose A)

| Approach | Trade-off |
|---|---|
| **A · Local server checks GitHub** | A server on the user's machine, started by the host, polls GitHub with the user's login using conditional requests. Changes appear up to ~15 s late; the factory is untouched; each person uses their own access |
| B · The factory announces each stage | The workflow writes a status record per stage change and the server watches only that. Less polling, exact times; changes the protected workflow |
| C · Hosted relay with webhooks | True push; needs a hosted service holding access to client repositories, which the 2026-12-09 design rules out |

## Design

### Shape

One stdio MCP server, `dist/factory-status.mjs`, bundled with its views inlined. The user adds it to their host's MCP settings:

```
node /path/to/dist/factory-status.mjs --repo owner/name
```

Without `--repo` it reads the `origin` remote of the folder the host starts it in. Source: `src/status-app/` (server, GitHub reading, stage and figures logic) and `src/status-app/view/` (the view). (Builder's call on finer layout.)

### Sign-in

The token comes from `GH_TOKEN`, then `GITHUB_TOKEN`, then `gh auth token`. It stays in the server process: never in a tool result, a view message or a log. The docs recommend a fine-grained token with read-only access to that one repository (contents, pull requests, issues, actions, metadata). The signed-in login comes from `GET /user`. With `deploy.approval: environment` the token also needs read access to deployments. The server makes only `GET` requests (enforced in one place in the GitHub client, with a test).

### Tools

| Tool | Seen by | Returns |
|---|---|---|
| `factory_overview` | model and app | the health view; text: the four figures and the attention list |
| `factory_waiting` | model and app | cards for every change waiting on a person, yours first; text: one line per change |
| `factory_change` (`id` or PR number) | model and app | one developer card; text: stage, waiting on, tests, review, cost, PR link |
| `factory_poll` (`cursor`) | app only | what changed since `cursor`, and a new cursor |

"Waiting for me" (owner): every change waiting on a person shows for everyone, because anyone with write access can approve the spec, plan and deploy. At the top, marked as yours: changes whose ticket you opened, and high-tier reviews where you are in `reviewers`. Then the rest, longest wait first. Waiting on a person means `await-spec-approval`, `await-plan-approval`, `await-review`, `await-deploy-approval`, or a deploy waiting on its environment.

### Where each fact comes from

| Fact | Source |
|---|---|
| Changes | pull requests whose head branch starts with `factory/`; open ones for cards, merged or closed in the window for figures |
| Stage | `nextStage` from `src/gates` (a pure function), fed by a new REST adapter that builds its inputs: evidence files present at the head, `specUpdatedAt`, `planUpdatedAt` and `deployUpdatedAt` from the commit times of those files (commits API with `path`), approvals from the timeline's label events with their times, high-tier review from the pull request reviews, tier from `meta.json`, gates and `deploy.approval` from `factory.yaml` on the default branch. It does not repeat the factory's approver-authority check (display only; the factory's own comments stay authoritative). The latest `factory` workflow run overrides the result: running means the agent is working, failed means failed. With `deploy.approval: environment`, a run waiting on its environment (`pending_deployments`) shows as waiting on deploy approval |
| Tests, review, cost, deploy | `factory-evidence/<id>/test-result.json` (`exitCode`), the latest `pre-done` or `pre-deploy` entry in `checkpoints.json` (its leading verdict word, such as `APPROVE` or `CONCERNS`; anything else shows "see review" and links `review.md`), `cost.json` (`costUsd`; when it is not reported the card says "cost not reported" and the totals say how many changes they leave out), `deploy.json` (`success`) at the pull request's head |
| Time in each stage | waiting on people starts at the commit time of `spec.md` (spec approval) or `plan.md` (plan approval), or at the marker comment (`<!-- factory:await-review`, `<!-- factory:await-deploy-approval`) or the pending deployment's creation, and ends at the matching approval (label event, review, or environment approval); workflow run start to end is agent work. No change to the factory |
| Ticket | the change id `issue-<n>` (branch `factory/issue-<n>`) names the issue. Ticket to merge runs from the issue's creation to the pull request's merge. A change without an issue starts at the pull request's creation and has no ticket opener |

Fewer than 3 merged changes in the window: the figures say "not enough history yet" instead of numbers. A stage time that cannot be worked out is left out of the split and the view says how many changes were left out.

### Live updates

- "Within about 15 seconds" is measured from the change on GitHub to the view: one server poll (15 s) plus one view poll (5 s), so at most about 20 s.
- Each host starts its own server; two open hosts poll twice. That stays far inside the rate limit, so there is no shared cache.

- The server polls only while a view has asked for news in the last 60 seconds; otherwise it is idle.
- Every 15 seconds: the open `factory/*` pull requests and the latest workflow runs, with `If-None-Match`. Only a pull request whose ETag changed is read in full (labels, comments, evidence).
- Each open view calls `factory_poll` every 5 seconds and gets only differences.
- Rate-limited or offline: back off (30 s, 60 s, up to 5 min) and show "updated 2m ago · paused" in the view's footer. Never an error wall.
- If the host freezes or recreates a view, it starts again from a fresh `factory_poll` with no cursor.

### Look (owner chose Dense)

Dark, compact, numbers first, in the spirit of GitHub and Linear (mockups in `docs/superpowers/specs/assets/status-app/`: `visual-direction.html`, option B, and `tpm-layout.html`, option C, each marked "chosen"). Follows the host's light or dark theme through its CSS variables and fonts; our own colours only for status: green done, amber waiting on people, blue agent working, red failed. Monospace for numbers, ids and branch names.

### Motion (owner: cards animate as stages change)

- No animation on first paint.
- A stage completing: its segment fills left to right (about 400 ms, ease-out); the next segment starts its waiting pattern.
- Status badge: cross-fade to the new text and colour (about 200 ms).
- Figures: count from the old to the new value (about 600 ms).
- Attention list and card stack: items enter, leave and reorder by sliding (FLIP, about 250 ms).
- A failure: one soft red pulse on the card, not repeated.
- "Waiting for 12m" ticks by the minute without moving the layout.
- Only `transform` and `opacity` are animated; `prefers-reduced-motion` turns all of it into instant changes.

### Buttons

Open the pull request, its diff, and the evidence folder on GitHub, through the host's open-link request (`ui/open-link`). Nothing else. A host that refuses it gets the link as copyable text.

### Testing

- Offline (vitest): stage and figures logic against recorded GitHub responses from the trial repository (issues 9 and 15), including stale approvals, a failed run and too little history; the GitHub client refuses any method but `GET`; the token never appears in tool results; text fallbacks; polling backoff.
- View: rendered in jsdom for structure and state changes; motion checked by hand.
- On real hosts: a short runbook for Claude Desktop, VS Code with Copilot and Claude Code: does the card render, follow the theme, update within 15 s while visible, and keep updating when scrolled away. Results recorded as observed, as for the factory's acceptance runs.

## Host support

The first version targets hosts that render MCP Apps (Claude Desktop, VS Code with Copilot). Claude Code is a runbook entry: if it does not render cards, the text answers are the interface there.

## Calls made while writing this (owner may change)

- Spec and plan waiting times from the evidence commit times, so no factory change is needed.
- Stage worked out by the factory's own `nextStage` over a REST adapter, without the approver-authority check.
- Environment-mode deploy approval read from the pending deployment.
- Review result from the checkpoint verdict word, not from `review.md`.
- A change without an issue counts from its pull request's creation.
- No shared cache between hosts.

## Left to the builder

- The view's framework (small; Preact or plain DOM), state handling and component split.
- Exact colours, spacing and type scale within the Dense look and the host variables.
- The MCP SDK and ext-apps package versions, with their `third-party.json` entries.
- File layout under `src/status-app/` and the bundle script change.
