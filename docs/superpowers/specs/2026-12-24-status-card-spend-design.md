# The status card: spend per pull request and per agent, and more control

Asked by the owner on 2026-12-24: "in the card, also add the spend counter per PR and per agent (you are free to rework on the design, i want better control and info from the card)".
Draft shown the same day: `assets/status-app/spend-console.html` (open it in a browser; it is clickable). The merge needs the owner's yes.

## Intent

The board shows spend as one 14-day tile and a table by agent. What one pull request cost is hidden behind a separate tool, and merged pull requests show no cost at all. Nothing on the board can be filtered or sorted. The person who opens the card wants to know, without leaving it: what needs a person, what each pull request costs, which agent the money goes to, and on which pull requests.

## Goals

- Every pull request on the card shows its dollars and tokens where it is listed. Opening it shows each agent's part.
- Spend adds up both ways: by agent, and by pull request, open and merged. Picking an agent shows its spend per pull request.
- The person controls the view: filter, search, sort, period, theme.
- Calm look: white or dark grey, thin lines, square boxes, one bar colour, orange only for "a person is needed".

Not goals: acting on GitHub from the card (the app stays read-only; asked of the owner apart from this); more than one repository in one card; spend limits; spend by person.

## Approaches

1. **One overview and a Spend tab (taken).** The original board with spend added where it belongs, and a tab for the questions that only spend raises. A first draft had three tabs (Changes, Spend, Trends); it hid the figures and the lane, and the owner turned it down.
2. A pull request by agent grid. The most compact answer to the question, but ten possible agents do not fit a chat pane or a phone.
3. Only a dollar column and a longer page. Smallest change, but the board is already long and it adds no control.

## The board

Changed after the owner saw the draft: "this is only spends, the original card also had decisions call out etc.. i want a combination of both". So the first screen holds everything the original board had, with spend beside it. Two tabs: **Overview** and **Spend**.

**Header:** repository; "last 14 days"; a theme switch ("Light" or "Dark", names what a click gives). The card follows the host's theme until the person switches; the choice is kept in `localStorage` when that works and wins over the host from then on.

**Overview**, top to bottom:

1. *Counts*, buttons that filter the list below; a second click clears: waiting on people (tone `y`), waiting on a decision (`o`), agents working (`b`), in AI review (`p`), failed (`r`). The decision and AI review counts only with the AI reviewer on; when they go away, a filter by one of them clears. The same groups as the original header.
2. *Decision needed*, one call-out per decision that waits: the pull request, the question itself, who is asked, how long it has waited, "answer with /decide" and Reply on GitHub. More than three: the rest behind "Show all".
3. *The 14-day figures* with their lines and the change against the 14 days before: merged, ticket to merge, waiting on people, merged without a failed run, spend, AI review rounds. The spend figure opens the Spend tab on the same changes (merged, 14 days) and moves the focus to that tab. Under the figures, when closed changes could not be read: "N closed changes could not be read and are not counted."
4. *Where everything is right now*, the stage lane: a column per stage with its count and each change as a chip in its state's colour with a mark: ● waiting on a person, ◆ decision, ○ agent working, ↻ AI review, ✕ failed. The legend shows the marks, and a chip's label says its number, title and state in words. A column's head filters the list to that stage; a chip opens that change in the list and scrolls to it, clearing filters that hide it.
5. *In flight*, with the number of changes and what they have used so far. Search, person and sort (needs people first, highest spend, longest in this state, newest). A row has the title, owner, state and live timer, review badges, stage bar, dollars and tokens. An open row has the stage timeline with the agent's latest line, tests and review verdict, spend by agent, the buttons, and the AI review comments panel. When a filter leaves nothing it says so and offers "Clear filters", which moves the focus to the search box.
6. *Spend by agent*, the changes merged in the last 14 days (as the spend figure above it): a line per agent (see *Agent lines* below); "By pull request" opens the Spend tab.
7. *Waits and extra runs*: the median wait at each approval, extra agent runs.
8. *Recently merged*: number, title, ticket-to-merge time, and dollars once the merged changes have arrived.

Toasts, sliding rows and the live timers stay as they were.

**Spend:** All, Open or Merged; 7, 14 or 28 days (days since the merge; open changes always count under All and Open). The total, tokens, number of changes, average per change, and the billing words of `costText`. Under All and Merged it also says how many closed changes could not be read. Then a line per agent; an agent is a button that limits the list below to its spend. Then the changes, highest first, each opening to its agents and an Open PR button. A change without a figure is listed last as "not reported".

Nothing the original board showed is left out.

**Agent lines**, wherever spend is shown by agent: a header, then Agent, bar, Runs, New input, Cached, Output, At API prices. At 520 px or less the columns between the bar and the dollars give way to a second line under the agent's name ("2 runs · 1.3M tokens"). With no tokens recorded the columns show "—" and that line says "tokens not recorded".

**Review text:** the tool that opens the board, the waiting or the in-flight screen gives the card a cursor but no review text. The card asks for every open change's text on its first successful poll (`reviewText` on `zforge_poll`), which comes at once when a change has the AI reviewer on. No model-visible answer carries it.

**Other screens:** a chip shows its dollars, and opens to the same detail as a row. The one-change screen keeps its card and its token table.

## Rules for the figures

- Same rules as `2026-12-23-spend-counter-design.md`: unknown is never 0 (nor is a cost of 0 without a run a figure); a sum with a missing part has a `+`, on dollars and tokens; licence use is never called a charge.
- An average is shown over the changes that have a figure. With a missing part it says "about".
- The Overview ends with one line: "Dollars are Claude Code's estimate at API prices. On a Claude licence they are not a bill."
- Merged changes reach the card only through `zforge_poll` (app-only), with an own version so that they are sent only when they changed. They stay out of the model-visible answers, which would grow with every merge. For the model, `zforge_overview`'s text lists the five merged changes with the highest spend.
- Titles are untrusted text: rendered as text only. Links go through the existing allow-list.

## Colours

Own palettes, no host colours (a person's theme switch must not mix with the host's). Fonts still follow the host. From the Tredence palette, darkened where text needs 4.5:1. The values are in the draft's `:root` blocks. Every state has a shape or words besides its colour.

## Limits

- 28 days is as far as the app reads closed changes, by their last update.
- Runs before the spend counter have dollars but no tokens; the card says "tokens not recorded".
- A change that was closed without merging is not counted.
