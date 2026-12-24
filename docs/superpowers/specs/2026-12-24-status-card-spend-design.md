# The status card: spend per pull request and per agent, and more control

Asked by the owner on 2026-12-24: "in the card, also add the spend counter per PR and per agent (you are free to rework on the design, i want better control and info from the card)".
Draft shown the same day: `assets/status-app/spend-console.html` (open it in a browser; it is clickable). The merge needs the owner's yes.

## Intent

The board shows spend as one 14-day tile and a table by agent. What one pull request cost is hidden behind a separate tool, and merged pull requests show no cost at all. Nothing on the board can be filtered or sorted. The person who opens the card wants to know, without leaving it: what needs a person, what each pull request costs, which agent the money goes to, and on which pull requests.

## Goals

- Every pull request on the card shows its dollars and tokens where it is listed. Opening it shows each agent's part.
- Spend adds up both ways: by agent, and by pull request, open and merged. Picking an agent shows its spend per pull request.
- The person controls the view: filter, search, sort, period, theme.
- The look and feel of the original card (see Look).
- Depth: every figure, stage, decision and agent opens to what is behind it.

Not goals: acting on GitHub from the card (the owner chose "Show and filter only"); more than one repository in one card; spend limits; spend by person.

## Approaches

1. **One overview and a Spend tab (taken).** The original board with spend added where it belongs, and a tab for the questions that only spend raises. A first draft had three tabs (Changes, Spend, Trends); it hid the figures and the lane, and the owner turned it down.
2. A pull request by agent grid. The most compact answer to the question, but ten possible agents do not fit a chat pane or a phone.
3. Only a dollar column and a longer page. Smallest change, but the board is already long and it adds no control.

## The board

Two rounds of the owner's feedback decide this section. On a draft that put spend first: "this is only spends, the original card also had decisions call out etc.. i want a combination of both". On the combined card, whose look had drifted: "the card design is slightly off, check the original card design from the handoff.. use the same look and feel, feature wise what you showed is good, see if we can further improve that, i want control and depth". Asked if the card may act on GitHub, the owner chose "Show and filter only".

### Look

The original's: `assets/status-app/tpm-board.html` (right side), `live-board.html`, `ai-review-cards.html`, and the built board at commit `14a7acc`. Its palettes, host colours, radii, spacing, type sizes and monospace figures come back as they were in that commit's `theme.css`: blue agent, purple AI review, amber waiting on a person, orange decision, red failed, green done. Separate rounded tiles, uppercase section labels, one-line rows, green chips for merged changes. What is new uses the same parts. What the original cut off at 760 px (tile labels, the state's timer) must fit.

### Header

Line one: repository, a two-part switch **Board | Spend**, at the right **View** and "live · updated 5s ago" (or paused). Line two: the original's pills, now buttons that filter the list: working, waiting on people, in review, waiting on a decision, failed; pressed has a brighter border and fill; a second click clears. The review and decision pills only with the AI reviewer on.

**View** opens a small panel in the card: a checkbox for each section (figures, waits, decisions, stage lane, in flight, spend by agent, recently merged), "Compact rows" (no owner and stage bar), the theme (same as the app, light, dark) and "Reset". Decisions cannot be hidden while one waits: the checkbox says so. Kept in `localStorage` (`zforge-status-view`, `zforge-status-theme`), together with the sort; a value that does not parse is ignored.

### Board, top to bottom (the original's order)

1. **Figures**, one row of tiles (three per row under 660 px, two under 480): Merged · 14d, Ticket → merge, Waiting on people, No failed run, Spend · 14d, Review rounds. Each is a button that opens its **drill-down** under the row, one at a time, listing the merged changes of the 14 days behind the figure:
   - merged: newest first; ticket → merge: slowest first, with the time; waiting on people: longest first, with the wait at each approval; no failed run: those that had a failed run, with their extra runs; spend: highest first; review rounds: most first.
   - A line opens the merged change's detail (below). Without enough history the tile still opens, as the list is known.
2. **Median wait at each approval** and extra agent runs, as in the original.
3. **Decision needed**: the original's orange box, one line per decision (diamond, pull request, question, how long, who is asked, "answer with /decide", Reply on GitHub), and "Details", which opens the finding's text, its `file:line` and people's comments in place. More than three: "Show all".
4. **Where everything is right now**: the lane with the original's legend. A column head filters by stage, a chip opens its change in the list.
5. **In flight**: count and spend so far, then search, person, sort. A row on one line: status icon, number and title, open finding badges (zeros left out), owner, stage bar, state and timer, dollars. The state in a row is short ("plan approval · 2h 14m", "build · agent 6m01s", "decision · 48m"); its full words are the tooltip and accessible name.
6. **Spend by agent**, merged in the last 14 days: bars in the style of the stage timeline, runs, tokens, dollars; an agent opens the Spend view with it picked.
7. **Recently merged**: the original's green chips, `#57 · 5h · $1.32`; a chip opens the merged change's detail under them.

### An open change

The stage timeline, as in the original, and now also the way into depth: each stage line ends with the dollars of its agents. A click on a line opens it: every agent run (start, length), every wait (from, length, who approved), and each agent of the stage with runs, new input, cached input, output and dollars. Agents belong to stages so: Spec; Plan; Build and Requested fixes; Verify and CI fixes; AI review, Second look and AI review fixes; Deploy check. "Other" and "Earlier runs" get a line of their own after the stages. A total line closes it, with the billing words. Then the agent's latest line, tests and review verdict, the buttons, and the AI review panel, where a finding opens to its full text.

### A merged change's detail

Ticket to merge time, the wait at each approval, extra runs, failed run or not, review rounds, spend by agent (the same columns), Open PR.

### Spend view

As built: scope, period, total, by agent, by change, in the original's look. A picked agent adds one line: runs, failed runs, dollars per run, share of the total.

## Rules for the figures

- Same rules as `2026-12-23-spend-counter-design.md`: unknown is never 0 (nor is a cost of 0 without a run a figure); a sum with a missing part has a `+`, on dollars and tokens; licence use is never called a charge.
- An average is shown over the changes that have a figure. With a missing part it says "about".
- The Overview ends with one line: "Dollars are Claude Code's estimate at API prices. On a Claude licence they are not a bill."
- Merged changes reach the card only through `zforge_poll` (app-only), with an own version so that they are sent only when they changed. They stay out of the model-visible answers, which would grow with every merge. For the model, `zforge_overview`'s text lists the five merged changes with the highest spend.
- Titles are untrusted text: rendered as text only. Links go through the existing allow-list.

## Other screens

A chip is the original's one-line chip with its dollars at the end, and opens to the same detail as a row. The one-change screen keeps its card and its token table.

## Colours

The original's own palettes, and the host's colours when it gives them. With a theme picked in View that is not the host's, only our own colours are used, so the two never mix.

## Limits

- 28 days is as far as the app reads closed changes, by their last update.
- Runs before the spend counter have dollars but no tokens; the card says "tokens not recorded".
- A change that was closed without merging is not counted.
