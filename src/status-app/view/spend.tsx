/** Spend on the card: a change's dollars and tokens, the bars by agent, and the Spend tab. */
import { Fragment } from 'preact';
import { useLayoutEffect } from 'preact/hooks';
import { cell, costText, dollars, shortCount, sumSpends, tokensOf, type Spend, type SpendRow } from '../../evidence/spend.js';
import { changesText } from '../text.js';
import { agentRow, rankBySpend, type SpendItem } from './controls.js';
import { Fallback, useGo } from './screens.js';
import { rowStatus, StatusIcon, timerText } from './timeline.js';

/** A change's two money lines. Unknown is said, never $0.00. */
export interface MoneyText { usd: string; tokens: string }

const tokensText = (r: SpendRow): string => {
  const t = tokensOf(r);
  return t.none ? 'tokens not recorded' : `${cell(t, shortCount)} tokens`;
};
/** A row without a dollar figure: the agent reports none, or it is not known. */
export const usdText = (r: SpendRow, reported: boolean): string => (r.costUsd.none ? (reported ? 'unknown' : 'not reported') : cell(r.costUsd, dollars));

export function moneyOf(spend: Spend | null | undefined, costUsd: number | null): MoneyText {
  if (spend) return { usd: usdText(spend.total, spend.reported), tokens: tokensText(spend.total) };
  // Without runs behind it a 0 is no figure, as the totals treat it.
  return !costUsd ? { usd: 'not reported', tokens: '' } : { usd: dollars(costUsd), tokens: 'tokens not recorded' };
}

/** Dollars and, under them, tokens; `quiet` keeps the tokens for the tooltip and the accessible name only (one-line rows). */
export function Money(p: MoneyText & { quiet?: boolean }) {
  return (
    <span class="usd num" data-money="" title={p.quiet && p.tokens !== '' ? p.tokens : undefined}>
      <b>{p.usd}</b>
      {p.tokens === '' ? null : <span class={p.quiet ? 'sr' : undefined}>{p.tokens}</span>}
    </span>
  );
}

/** The closed changes the server could not read: they are in none of the figures. */
export function LeftOut(p: { n: number }) {
  if (!(p.n > 0)) return null;
  return (
    <p class="note" data-left-out="">
      {p.n === 1 ? '1 closed change could not be read and is not counted.' : `${p.n} closed changes could not be read and are not counted.`}
    </p>
  );
}

/** A bar's length as a share of the longest one. */
export function Bar(p: { share: number }) {
  return (
    <span class="bar" aria-hidden="true">
      <i style={{ transform: `scaleX(${p.share})` }} />
    </span>
  );
}

const runsOf = (r: SpendRow): string =>
  r.runs === null ? '—' : `${r.runs} run${r.runs === 1 ? '' : 's'}${r.failed > 0 ? `, ${r.failed} failed` : ''}`;

/** The columns of the agent lines; the second is the bar. */
const AGENT_HEADS = ['Agent', '', 'Runs', 'New input', 'Cached', 'Output', 'At API prices'];

/**
 * One line per agent and a total, under a header; with `onPick` each agent is a button. In a narrow chat the columns
 * between the bar and the dollars give way to a second line under the name.
 */
export function AgentBars(p: {
  spend: Spend;
  /** In the Spend view: the picked agent, and picking one. */
  picked?: string | null;
  onPick?(agent: string): void;
  /** On the board: an agent leads to the Spend view. */
  onGo?(agent: string): void;
}) {
  const max = Math.max(0, ...p.spend.rows.map((r) => r.costUsd.sum));
  const cells = (r: SpendRow, total: boolean) => {
    const runs = total && !r.runs ? '' : runsOf(r);
    return (
      <>
        <span class="ag-n">
          {r.agent}
          <small class="ag-sub num">{r.runs === null || runs === '' ? tokensText(r) : `${runs} · ${tokensText(r)}`}</small>
        </span>
        {total ? <span /> : <Bar share={max > 0 ? r.costUsd.sum / max : 0} />}
        {/* Where the column is too narrow, "2 failed" goes to its own line whole. */}
        <span class="num ag-x">
          {runs.split(', ').map((part, i) => (
            <Fragment key={part}>
              {i === 0 ? null : ', '}
              <span class="nw">{part}</span>
            </Fragment>
          ))}
        </span>
        {[r.newInput, r.cached, r.output].map((f, i) => (
          <span key={i} class="num ag-x tone-mut">
            {cell(f, shortCount)}
          </span>
        ))}
        <b class="num">{usdText(r, p.spend.reported)}</b>
      </>
    );
  };
  return (
    <div class="agents" data-agents="">
      <div class="ag ag-head" data-agents-head="">
        {AGENT_HEADS.map((h) => (
          <span key={h}>{h}</span>
        ))}
      </div>
      {p.spend.rows.map((r) =>
        p.onPick ? (
          <button key={r.agent} type="button" class="ag" data-agent={r.agent} aria-pressed={p.picked === r.agent} onClick={() => p.onPick!(r.agent)}>
            {cells(r, false)}
          </button>
        ) : p.onGo ? (
          <button key={r.agent} type="button" class="ag" data-agent-row={r.agent} data-pick-agent={r.agent} onClick={() => p.onGo!(r.agent)}>
            {cells(r, false)}
          </button>
        ) : (
          <div key={r.agent} class="ag" data-agent-row={r.agent}>
            {cells(r, false)}
          </div>
        ),
      )}
      <div class="ag tot" data-agent-row={p.onPick ? undefined : 'Total'}>
        {cells(p.spend.total, true)}
      </div>
    </div>
  );
}

export interface SpendView {
  scope: 'all' | 'open' | 'merged';
  days: 7 | 14 | 28;
  agent: string | null;
  /** The pull request whose agents are shown. */
  open: number | null;
}

const SCOPES = [['all', 'All'], ['open', 'Open'], ['merged', 'Merged']] as const;
const DAYS = [7, 14, 28] as const;

const ago = (iso: string, now: number): string => {
  const days = Math.floor((now - Date.parse(iso)) / 86_400_000);
  return days < 1 ? 'merged today' : `merged ${days}d ago`;
};

function Item(p: { i: SpendItem; agent: string | null; share: number; open: boolean; now: number; onToggle(): void }) {
  const { i } = p;
  const { go, refused } = useGo();
  const st = i.open ? rowStatus(i.open) : null;
  const row = p.agent === null ? null : agentRow(i, p.agent);
  const money = row === null ? moneyOf(i.spend, i.costUsd) : { usd: usdText(row, i.spend!.reported), tokens: tokensText(row) };
  const timer = i.open ? timerText(i.open, p.now) : '';
  return (
    <li data-pr={String(i.pr)}>
      <button type="button" class="row spend-row" aria-expanded={p.open} onClick={p.onToggle}>
        <StatusIcon tone={st?.tone ?? 'g'} />
        <span class="who">
          <span class="title" title={i.title}>
            <span class="id num">#{i.pr}</span>
            {i.title}
          </span>
          <span class="meta">
            {i.owner === null ? null : <span class="own">@{i.owner} · </span>}
            <span class="st num" data-tone={st?.tone}>
              {st === null ? ago(i.mergedAt!, p.now) : timer === '' ? st.text : `${st.text} · ${timer}`}
            </span>
          </span>
        </span>
        <Bar share={p.share} />
        <Money {...money} />
      </button>
      {p.open ? (
        <div class="det">
          {i.spend && i.spend.rows.length > 0 ? <AgentBars spend={i.spend} /> : <p class="note">No figures by agent.</p>}
          <div class="acts">
            <button type="button" class="btn" data-action="pr" onClick={go(i.url)}>
              Open PR
            </button>
          </div>
          <Fallback url={refused} />
        </div>
      ) : null}
    </li>
  );
}

/** A picked agent in one line: runs, failed runs, dollars a run and share of the total. */
function agentLine(r: SpendRow, total: SpendRow): string {
  const about = r.costUsd.unknown ? 'about ' : '';
  // Dollars a run are over the runs with a figure; a row without that count gives one only when no figure is missing.
  const priced = r.priced ?? (r.costUsd.unknown ? 0 : (r.runs ?? 0));
  const parts =
    r.runs === null
      ? ['number of runs not known']
      : [`${r.runs} run${r.runs === 1 ? '' : 's'}`, `${r.failed === 0 ? 'none' : r.failed} failed`, ...(r.costUsd.none || priced === 0 ? [] : [`${about}${dollars(r.costUsd.sum / priced)} a run`])];
  if (!r.costUsd.none && total.costUsd.sum > 0) {
    parts.push(`${r.costUsd.unknown || total.costUsd.unknown ? 'about ' : ''}${Math.round((r.costUsd.sum / total.costUsd.sum) * 100)}% of the total`);
  }
  return `${r.agent}: ${parts.join(', ')}.`;
}

/** The total of the chosen changes, one bar per agent, and the changes by what they cost. */
export function SpendTab(p: {
  /** The changes of the chosen scope and period. */
  items: readonly SpendItem[];
  /** The merged changes have not come yet. */
  loading: boolean;
  /** Closed changes that could not be read. */
  leftOut: number;
  view: SpendView;
  now: number;
  onView(change: Partial<SpendView>): void;
}) {
  const total = sumSpends(p.items.map((i) => i.spend));
  // An agent that no chosen change has any more is dropped, so the list is not silently empty.
  const gone = !p.loading && p.view.agent !== null && !total?.rows.some((r) => r.agent === p.view.agent);
  const agent = gone ? null : p.view.agent;
  useLayoutEffect(() => {
    if (gone) p.onView({ agent: null });
  }, [gone]);

  const controls = (
    <div class="ctl">
      <span class="segmented" role="group" aria-label="Changes">
        {SCOPES.map(([v, label]) => (
          <button key={v} type="button" data-scope={v} aria-pressed={p.view.scope === v} onClick={() => p.onView({ scope: v })}>
            {label}
          </button>
        ))}
      </span>
      <span class="segmented" role="group" aria-label="Merged in">
        {DAYS.map((d) => (
          <button key={d} type="button" data-days={d} aria-pressed={p.view.days === d} onClick={() => p.onView({ days: d })}>
            {d} days
          </button>
        ))}
      </span>
    </div>
  );
  // Only merged changes can be left out, so not under "Open".
  const missing = p.view.scope === 'open' ? null : <LeftOut n={p.leftOut} />;
  if (p.loading || p.items.length === 0) {
    return (
      <>
        {controls}
        <p class="note">{p.loading ? 'Loading merged changes…' : 'No changes in this period.'}</p>
        {missing}
      </>
    );
  }

  const list = rankBySpend(p.items, agent);
  const value = (i: SpendItem): number => (agent === null ? (i.spend?.total.costUsd.sum ?? i.costUsd ?? 0) : agentRow(i, agent)!.costUsd.sum);
  const max = Math.max(0, ...list.map(value));
  const figured = p.items.filter((i) => i.spend && !i.spend.total.costUsd.none).length;
  const cost = total?.total.costUsd;
  const each = cost && !cost.none && figured > 0 ? `, ${cost.unknown ? 'about ' : ''}${dollars(cost.sum / figured)} each` : '';
  return (
    <>
      {controls}
      <div class="total" data-spend-total="">
        <div class="big num">{total ? usdText(total.total, total.reported) : 'unknown'}</div>
        <div class="num">
          {total ? tokensText(total.total) : 'tokens not recorded'} over {changesText(p.items.length)}
          {each}
        </div>
        {total ? <div class="note">{costText(total)}</div> : null}
        {missing}
      </div>
      {total && total.rows.length > 0 ? (
        <div>
          <h2 class="sub">
            By agent <span class="hint">Pick one to see where it was spent</span>
          </h2>
          <AgentBars spend={total} picked={agent} onPick={(a) => p.onView({ agent: a === agent ? null : a })} />
          {agent === null ? null : (
            <p class="note" data-agent-line="">
              {agentLine(total.rows.find((r) => r.agent === agent)!, total.total)}
            </p>
          )}
        </div>
      ) : null}
      <div>
        <h2 class="sub">{agent === null ? 'By change' : `By change: ${agent} only`}</h2>
        <ul class="rows" data-spend-list="">
          {list.map((i) => (
            <Item key={i.pr} i={i} agent={agent} share={max > 0 ? value(i) / max : 0} open={p.view.open === i.pr} now={p.now}
              onToggle={() => p.onView({ open: p.view.open === i.pr ? null : i.pr })} />
          ))}
        </ul>
      </div>
    </>
  );
}
