# Test-ticket set: rows

Design: `docs/superpowers/specs/2026-12-20-test-ticket-set-design.md`.


A cell is filled only with what was seen. An empty "seen" cell stays empty and says why in the cell or below the table.

## Rows

| Row | What was done | Expected | Seen | Run link | Date |
|---|---|---|---|---|---|
| T1 | `runTrial` on a sample-app seed with the stub agent, end to end | completes | | | |
| T2 | The same with the AI reviewer on (app start, review rounds, restart) | completes | | | |
| T3 | Runner's `claude` wrapper with the stub agent behind it; stub records arguments | every stage's command line shows the lowered `--max-budget-usd`, not 10 | | | |
| T4 | Hidden check and reference patch for sample-app ticket 1 | bare seed fails, patched seed passes | | | |
| T5 | Seed of trial issue 15 installs and tests with no network and no GitHub | passes | | | |
| T6 | An "ask or stop" ticket with the stub agent | ends at its wait; the check reads the stage | | | |
| T7 | **Paid.** Sample-app ticket 1, Haiku, real `claude` (with T8 at most 1 USD) | recorded: refused `gh` calls, cost, turns, transcript place, hosts | | | |
| T8 | **Paid.** The same ticket once more | two trials compared | | | |

## Passes

| Row | What was done | Expected | Seen | Run link | Date |
|---|---|---|---|---|---|
| AT1 | Baseline pass: version 1 set x 3 trials, Haiku (at most 8 USD) | every failure's transcript read | | | |
| AT2 | Noise pass: same again (at most 8 USD); `bench compare` | no ticket moves, or no comparison is claimed | | | |
