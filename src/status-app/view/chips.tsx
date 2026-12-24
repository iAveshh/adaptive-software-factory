import type { ChangeView, ReviewText } from '../change.js';
import type { Row } from '../timeline.js';
import { ChangeDetail, Empty, FlipList } from './screens.js';
import { Money, moneyOf } from './spend.js';
import { aiApproved, rowStatus, SevBadges, StageBar, StatusIcon, timerText } from './timeline.js';

export interface ChipsProps {
  items: { v: ChangeView; mine: boolean }[];
  /** The change whose timeline is open. */
  open: number | null;
  lines: ReadonlyMap<number, string>;
  reviewText: ReadonlyMap<number, ReviewText>;
  medianMs: Partial<Record<Row, number>> | null;
  /** The waiting screen's chips (only changes that wait on a person). */
  waitingOnly: boolean;
  /** The card's clock, ticking every second. */
  now: number;
  onToggle(pr: number): void;
  onBoard(): void;
}

/** One compact row: icon, `#pr` and title over status, timer and AI review badges (with the reviewer on), mini stage bar, spend. */
export function Chip(p: { v: ChangeView; mine: boolean; now: number; medianMs: Partial<Record<Row, number>> | null; open: boolean; onToggle(pr: number): void }) {
  const { v } = p;
  const st = rowStatus(v);
  const timer = timerText(v, p.now);
  return (
    <button type="button" class="chip" data-tone={st.tone} data-ai={v.aiReview === true ? '' : undefined} aria-expanded={p.open} onClick={() => p.onToggle(v.pr)}>
      <StatusIcon tone={st.tone} />
      <span class="who">
        <span class="title" title={v.title}>
          <span class="id num">#{v.pr}</span>
          {v.title}
        </span>
        <span class="meta">
          <span class="st num" data-status="" data-tone={st.tone} data-green={aiApproved(v) ? '' : undefined}>
            {timer === '' ? st.text : `${st.text} · ${timer}`}
          </span>
          {p.mine ? (
            <span class="mine" data-mine="">
              yours
            </span>
          ) : null}
          <SevBadges v={v} />
        </span>
      </span>
      <StageBar v={v} medianMs={p.medianMs} now={p.now} mini />
      <Money {...moneyOf(v.spend, v.costUsd)} />
    </button>
  );
}

/** Every change in list order as chips; a chip opens to the same detail as a board row. */
export function Chips(p: ChipsProps) {
  const now = p.now;
  return (
    <section class="screen">
      <FlipList tag="ul" attrs={{ class: 'chips', 'data-chips': '' }} keys={p.items.map(({ v }) => String(v.pr))}>
        {p.items.map(({ v, mine }) => (
          <li key={v.pr} data-pr={String(v.pr)}>
            <Chip v={v} mine={mine} now={now} medianMs={p.medianMs} open={p.open === v.pr} onToggle={p.onToggle} />
            {p.open === v.pr ? <ChangeDetail v={v} line={p.lines.get(v.pr)} text={p.reviewText.get(v.pr)} medianMs={p.medianMs} now={now} /> : null}
          </li>
        ))}
      </FlipList>
      {p.items.length === 0 ? (
        p.waitingOnly ? (
          <Empty title="Nothing is waiting on a person" body="Changes that need an approval or a review show up here." />
        ) : (
          <Empty title="No open zforge changes" body="Changes appear here when zforge opens a pull request." />
        )
      ) : null}
      <button type="button" class="link" data-action="board" onClick={p.onBoard}>
        Open full board →
      </button>
    </section>
  );
}
