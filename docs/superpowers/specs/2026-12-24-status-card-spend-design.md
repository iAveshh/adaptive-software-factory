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

1. **One board with three tabs (taken).** Counts on top that are also filters; tabs Changes, Spend and Trends. Each tab fits a chat pane, and what exists today keeps a place.
2. A pull request by agent grid. The most compact answer to the question, but ten possible agents do not fit a chat pane or a phone.
3. Only a dollar column and a longer page. Smallest change, but the board is already long and it adds no control.

## The board

**Header:** repository; a theme switch ("Light" or "Dark", names what a click gives). The card follows the host's theme until the person switches; the choice is kept in `localStorage` when that works and wins over the host from then on.

**Counts**, four buttons: waiting on people (tones `y` and `o`), agents working (`b` and `p`), failed (`r`), spend. The first three open Changes filtered to that state; a second click clears the filter. Spend opens the Spend tab. Its figure is the open changes plus those merged in the last 14 days, whatever period the tab is set to.

**Changes** (first tab): search in title, number and id; person (the owners of the open changes); stage; sort: needs people first (today's order), highest spend, longest in this state, newest. When a filter leaves nothing it says so and offers "Clear filters". A row has the title, owner, state and timer, review badges, stage bar, dollars and tokens. An open row has the stage timeline, tests and review verdict, spend by agent, the buttons Open PR, Diff, Evidence (and the Jira ticket), and the AI review panel. The decision strip stays above the list. The stage lane goes: the stage bars and the stage filter say the same.

**Spend:** All, Open or Merged; 7, 14 or 28 days (days since the merge; open changes always count under All and Open). The total, tokens, number of changes, average per change, and the billing words of `costText`. Then one bar per agent with runs, tokens and dollars; an agent is a button that limits the list below to its spend. Then the changes, highest first, each opening to its agents and an Open PR button. A change without a figure is listed last as "not reported".

**Trends:** the figures with their 14-day lines, the waits, extra runs and recently merged, as today.

**Other screens:** a chip shows its dollars, and opens to the same detail as a row. The one-change screen keeps its card and its token table.

## Rules for the figures

- Same rules as `2026-12-23-spend-counter-design.md`: unknown is never 0; a sum with a missing part has a `+`; licence use is never called a charge.
- An average is shown over the changes that have a figure. With a missing part it says "about".
- The Changes tab ends with one line: "Dollars are Claude Code's estimate at API prices. On a Claude licence they are not a bill."
- Merged changes reach the card only through `zforge_poll` (app-only), with an own version so that they are sent only when they changed. They stay out of the model-visible answers, which would grow with every merge. For the model, `zforge_overview`'s text lists the five merged changes with the highest spend.
- Titles are untrusted text: rendered as text only. Links go through the existing allow-list.

## Colours

Own palettes, no host colours (a person's theme switch must not mix with the host's). Fonts still follow the host. From the Tredence palette, darkened where text needs 4.5:1. The values are in the draft's `:root` blocks. Every state has a shape or words besides its colour.

## Limits

- 28 days is as far as the app reads closed changes, by their last update.
- Runs before the spend counter have dollars but no tokens; the card says "tokens not recorded".
- A change that was closed without merging is not counted.
