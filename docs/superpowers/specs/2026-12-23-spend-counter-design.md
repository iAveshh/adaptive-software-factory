# Tokens and spend for each agent and each pull request

Asked by the owner on 2026-12-23: "plan and also add a token/spend counter for each agent and each PR in zforge".
Built without a separate approval of this design, as the ask says; the merge needs the owner's yes.

## What is there today

`cost.json` holds a total and one entry per agent run (`stage`, `model`, `costUsd`). Only the status app shows it, as one bare
dollar figure. Missing: tokens; who was billed (an API key or a Claude licence); any figure on the pull request; and
runs that failed, timed out or were interrupted, so the total can be too low without saying so.

## Goals

- On every zforge pull request, without installing or setting anything: tokens and spend for each agent, and the total.
- The status app and its tools (so the assistant too): the same for one change, and for each agent over the last 14 days.
- Never call licence use money that was charged. Never show a total as complete when a run is missing from it.

Not in this change: budgets or limits that stop a run; a figure for Copilot (it reports none); subagents apart from the
agent that started them (Claude Code's own figures already include them).

## Decisions

1. **One counter.** `cost.json` is extended, not replaced. Each run may also hold `tokens` `{ input, cacheWrite, cacheRead,
   output }`, `billing` (`api` or `licence`) and `failed: true`. Files without them stay valid. Old zforge versions read
   the new file (they ignore unknown keys of a run).
2. **Tokens come from `modelUsage`**, summed over the models. Claude Code's `usage` leaves subagents out; `modelUsage` and
   `total_cost_usd` include them (code.claude.com/docs, "Track cost and usage"). No `modelUsage`: tokens unknown, never 0.
3. **The dollar figure is Claude Code's own estimate at API prices**, for a key and for a licence. The text says "about" and,
   for a licence, "worth about $X at API prices", never "spent".
4. **Billing.** CI: the `auth` of the agent in `zforge.yaml` (`claude-licence`: licence; else api). Local: what Claude Code
   says in its `init` event (`apiKeySource`: anything but `none` is api). With `none`: api when a cloud provider or another
   token is set in the environment (`CLAUDE_CODE_USE_BEDROCK` and the other known providers,
   `ANTHROPIC_AUTH_TOKEN` or `ANTHROPIC_BASE_URL`), unknown with a `CLAUDE_CODE_USE_*` switch zforge does not know, else licence. A provider set only in a settings file
   is not seen. No `init` event: unknown. Unknown is said as unknown.
5. **A run that states no cost is still a run.** With `--stage`, `cost record` adds it with `costUsd: null` (and still
   refuses it, exit 1). An error result of subtype `error_during_execution` with cost 0 is unknown too: Claude Code zeroes the
   figures after a crash. The text then says "at least" and how many runs gave no figure. With no figure from any run it
   says `unknown`, never "not reported" (that is only for a harness that reports no costs). A total or a run above 1e9 USD
   is damaged and reads as unreadable; a total below the sum of its runs reads as that sum.
6. **A failed local run pushes nothing**, so its spend is kept on the member's machine
   (`<state>/zforge/spend/<owner>__<repo>/<change>.jsonl`) and joins `cost.json` at that member's next pushed run of the change. A push that reports an error but left its commit as the branch's tip on GitHub counts as done.
7. **On the pull request**: one line in the facts block, then a table (one row per agent, a total row). Built by zforge from
   numbers and checked names only; no text of `cost.json` reaches the description unchecked. The description is built before the
   deploy, so the comment that says a change is deployed carries the line and the table too, with the deploy agent in it.
8. **No setting.** It is always on.

Alternatives not taken: a separate usage file (two counters that can disagree); a comment per run (noise on the pull request); a
price table of our own (goes stale, and Claude Code has one).

## What a person sees

    Spend: worth about $1.40 at API prices, on a Claude licence (an estimate, not a bill); 1.2M tokens in 7 agent runs

    | Agent | Runs | New input | Cached input | Output | At API prices |
    |---|---:|---:|---:|---:|---:|
    | Spec | 1 | 41.2k | 210.5k | 6.1k | $0.30 |
    | Build | 2 (1 failed) | ... |
    | **Total** | 7 | ... | **$1.40** |

- API key: `Spend: about $1.40 by API key; ...`. Both: `about $0.80 by API key, plus use of a Claude licence worth about $0.60 at API prices; ...`.
- Billing not recorded (older runs): `about $1.40 at API prices (billing not recorded)`.
- A run without a figure: `at least $1.40 ...`, and `1 run gave no figure`. No figure at all: `Spend: unknown; 1 run gave no figure`.
- A dollar figure and no tokens: `tokens not recorded`.
- A CI fix round is listed as "CI fixes" and a person's `/zforge fix` as "Requested fixes" (`cost record --agent`), apart
  from "AI review fixes"; the model is still the one of the stage `ai-fix`. In a local run, a `/zforge fix` that got the
  failed CI checks is listed as "CI fixes"; in CI every person's fix is "Requested fixes".
- The 14 days in the status app: a merged change with no readable cost or with a run without a figure makes the total
  "at least" (`+` on the tile), with the number of such changes.
- Nothing reported (Copilot): `Spend: not reported by the agent (3 runs)`. No `cost.json`: no line.

"New input" is `input + cacheWrite`. An unknown figure is `—`; a sum with an unknown part has a `+` after it.

## Limits

- A CI run whose branch is rewound (it could not be contained or persisted) loses its entry with the rest of its evidence,
  and the total does not say "at least".
- A failed local run counts only after a later pushed run by the same member on the same machine. Until then the total
  is low and does not say "at least".
- Runs made before this version have no tokens and no billing.
