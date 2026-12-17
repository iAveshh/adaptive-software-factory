import type { ChangeView, ReviewText } from '../change.js';
import type { Row } from '../timeline.js';
import { Empty, FlipList, ReviewPanel } from './screens.js';
import { aiApproved, rowStatus, SevBadges, StageBar, StatusIcon, Timeline, timerText } from './timeline.js';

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

/** One compact row: icon, `#pr`, mini stage bar, title, AI review badges (with the reviewer on), status and timer. */
export function Chip(p: { v: ChangeView; mine: boolean; now: number; medianMs: Partial<Record<Row, number>> | null; open: boolean; onToggle(pr: number): void }) {
  const { v } = p;
  const st = rowStatus(v);
  const timer = timerText(v, p.now);
  return (
    <button type="button" class="chip" data-tone={st.tone} data-ai={v.aiReview === true ? '' : undefined} aria-expanded={p.open} onClick={() => p.onToggle(v.pr)}>
      <StatusIcon tone={st.tone} />
      <span class="id num">#{v.pr}</span>
      <StageBar v={v} medianMs={p.medianMs} now={p.now} mini />
      <span class="title" title={v.title}>
        {v.title}
      </span>
      {p.mine ? (
        <span class="mine" data-mine="">
          yours
        </span>
      ) : null}
      <SevBadges v={v} />
      <span class="st num" data-status="" data-tone={st.tone} data-green={aiApproved(v) ? '' : undefined}>
        {timer === '' ? st.text : `${st.text} · ${timer}`}
      </span>
    </button>
  );
}

/** Every change in list order as chips; a chip opens its stage timeline under it and, with the AI reviewer on, its comments panel. */
export function Chips(p: ChipsProps) {
  const now = p.now;
  return (
    <section class="screen">
      <FlipList tag="ul" attrs={{ class: 'chips', 'data-chips': '' }} keys={p.items.map(({ v }) => String(v.pr))}>
        {p.items.map(({ v, mine }) => (
          <li key={v.pr} data-pr={String(v.pr)}>
            <Chip v={v} mine={mine} now={now} medianMs={p.medianMs} open={p.open === v.pr} onToggle={p.onToggle} />
            {p.open === v.pr ? <Timeline v={v} line={p.lines.get(v.pr)} medianMs={p.medianMs} now={now} /> : null}
            {p.open === v.pr && v.aiReview === true ? <ReviewPanel v={v} text={p.reviewText.get(v.pr)} /> : null}
          </li>
        ))}
      </FlipList>
      {p.items.length === 0 ? (
        p.waitingOnly ? (
          <Empty title="Nothing is waiting on a person" body="Changes that need an approval or a review show up here." />
        ) : (
          <Empty title="No open factory changes" body="Changes appear here when the factory opens a pull request." />
        )
      ) : null}
      <button type="button" class="link" data-action="board" onClick={p.onBoard}>
        Open full board →
      </button>
    </section>
  );
}
