import type { ChangeView } from '../change.js';
import { ageText } from '../text.js';
import type { Row, Span, TimelineEntry } from '../timeline.js';
import { reducedMotion } from './motion.js';

// Types only from ../timeline.js: its runtime code reads GitHub and must stay out of the view bundle.
export const ROWS: readonly Row[] = ['spec', 'plan', 'build', 'verify', 'review', 'deploy'];
/** The rows of a repository with the AI reviewer off: no review row. */
const ROWS_OFF: readonly Row[] = ROWS.filter((r) => r !== 'review');

/** The rows a change shows: the review row only when its repository has the AI reviewer on. */
export const rowsOf = (v: ChangeView): readonly Row[] => (v.aiReview === true ? ROWS : ROWS_OFF);
/** The lane's columns: a review column when any listed change's repository has the AI reviewer on. */
export const laneRows = (list: readonly ChangeView[]): readonly Row[] => (list.some((v) => v.aiReview === true) ? ROWS : ROWS_OFF);
export const ROW_OF_STAGE: Record<ChangeView['stage'], Row | null> = {
  'draft-spec': 'spec',
  'await-spec-approval': 'spec',
  'draft-plan': 'plan',
  'await-plan-approval': 'plan',
  build: 'build',
  verify: 'verify',
  // A copy of ROW_OF_STAGE in ../timeline.ts: keep the two in step.
  'ai-review': 'review',
  'ai-fix': 'review',
  // The builder solving text conflicts (the merge line).
  resolve: 'build',
  'await-decision': 'review',
  'await-ai-review-help': 'review',
  'await-review': 'verify',
  ci: 'verify',
  'ci-fix': 'verify',
  'await-ci': 'verify',
  'await-deploy-approval': 'deploy',
  deploy: 'deploy',
  'pending-deployment': 'deploy',
  done: null,
};

/**
 * b agent working, p the AI reviewer working, y waiting on a person (or a local run), o waiting on a person's decision,
 * r failed, g done, m nothing known.
 */
export type Tone = 'b' | 'p' | 'y' | 'o' | 'r' | 'g' | 'm';

/** The typical stage length when there are too few samples. */
const DEFAULT_MEDIAN_MS = 180_000;

const WAITING_ON: Partial<Record<ChangeView['stage'], string>> = {
  'await-spec-approval': 'waiting on spec approval',
  'await-plan-approval': 'waiting on plan approval',
  'await-decision': 'waiting on a decision',
  'await-ai-review-help': 'AI review paused · waiting on a person',
  'await-review': 'waiting on review',
  'await-deploy-approval': 'waiting on deploy approval',
  ci: 'waiting on your CI',
  'await-ci': 'waiting on your CI',
  'pending-deployment': 'waiting on deploy approval',
};

const t = (iso: string | null): number | null => {
  const ms = iso === null ? NaN : Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
};

/** Milliseconds since `since`; `null` for a missing or unparsable time, and never negative (a clock ahead of ours reads 0). */
export function elapsed(since: string | null, now: number): number | null {
  const at = t(since);
  return at === null ? null : Math.max(0, now - at);
}

/** The waiting stripe's classes: it moves, unless the person asked for less motion. */
const stripe = (tone: string): string | undefined => (tone !== 'y' ? undefined : reducedMotion() ? 'stripe no-motion' : 'stripe');

/** The row the change is on now: its timeline's current row, else its stage's row; null once done. */
export function currentRow(v: ChangeView): Row | null {
  return v.timeline.find((e) => e.state === 'current')?.row ?? ROW_OF_STAGE[v.stage];
}

/** The round the AI reviewer is running: the one after the round recorded at the head. */
export const runningRound = (v: ChangeView): number => (v.review?.round ?? 0) + 1;

/**
 * The AI review's rounds in words: the last finished round, and while the reviewer runs, the running one
 * (`round 1 · round 2 running`); empty with neither.
 */
export function roundsText(v: ChangeView): string {
  const done = v.review === undefined ? [] : [`round ${v.review.round}`];
  return [...done, ...(v.current.kind === 'ai-review' ? [`round ${runningRound(v)} running`] : [])].join(' · ');
}

/** The AI reviewer has approved the tip and the change now waits on a person (a review or deploy approval). */
export const aiApproved = (v: ChangeView): boolean => v.aiReview === true && v.review?.green === true && v.current.kind === 'waiting';

/** The change's state in words and colour; its timer is rendered apart (see `timerText`). */
export function rowStatus(v: ChangeView): { text: string; tone: Tone } {
  const row = currentRow(v) ?? 'deploy';
  switch (v.current.kind) {
    case 'agent-ci':
    case 'agent-local':
      return { text: `${row} · agent`, tone: 'b' };
    case 'ai-review':
      // The reviewer runs the round after the one recorded at the head.
      return { text: `review · round ${runningRound(v)}`, tone: 'p' };
    case 'waiting-decision':
      return { text: 'waiting on your decision', tone: 'o' };
    case 'waiting':
      if (aiApproved(v)) return { text: 'AI approved · waiting on you', tone: 'y' };
      // With approvals.reviewersOnly the card says that not any writer is waited for.
      return { text: `${WAITING_ON[v.stage] ?? 'waiting on a person'}${v.approvers === undefined ? '' : ' by a reviewer'}`, tone: 'y' };
    case 'waiting-local':
      return { text: 'waiting for a local run', tone: 'y' };
    case 'failed':
      return { text: `${row} failed`, tone: 'r' };
    case 'done':
      return { text: 'done', tone: 'g' };
    default:
      return { text: v.status, tone: 'm' };
  }
}

/** How far a running stage's bar fills: elapsed over the stage's typical length, never past 0.9 until it ends. */
export function barFill(elapsedMs: number, medianMs: number): number {
  if (!(medianMs > 0)) return 0.9;
  return Math.min(0.9, Math.max(0, elapsedMs / medianMs));
}

/** A duration as `4m05s` under an hour, `2h 10m` under a day, then `1d 2h`. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 3600) return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return ageText(ms);
}

/** An agent (the builder or the AI reviewer) is at work on the change. */
const agentAtWork = (v: ChangeView): boolean => v.current.kind === 'agent-ci' || v.current.kind === 'agent-local' || v.current.kind === 'ai-review';

/** The timer after the status words: time in the current state; `running` for an agent with no known start. */
export function timerText(v: ChangeView, now: number): string {
  const ms = elapsed(v.current.since, now);
  if (ms === null) return agentAtWork(v) ? 'running' : '';
  if (v.current.kind === 'done') return '';
  return v.current.kind === 'failed' ? `${clock(ms)} ago` : clock(ms);
}

const spanMs = (spans: Span[], now: number) =>
  spans.reduce((sum, s) => {
    const from = t(s.from);
    const to = t(s.to) ?? now;
    return from === null ? sum : sum + Math.max(0, to - from);
  }, 0);

/** The state of one stage segment in a stage bar. */
export type SegTone = Tone | 'n' | 'todo';
/** Each of the five rows' segment colour: done green, the current row in the change's tone, not-needed grey. */
export function segTones(v: ChangeView): SegTone[] {
  const tone = rowStatus(v).tone;
  return rowsOf(v).map((row) => {
    const e = v.timeline.find((x) => x.row === row);
    if (e === undefined) return 'todo';
    return e.state === 'done' ? 'g' : e.state === 'current' ? tone : e.state === 'not-needed' ? 'n' : 'todo';
  });
}

/** Five small segments; a running one fills to `barFill`. */
export function StageBar(p: { v: ChangeView; medianMs: Partial<Record<Row, number>> | null; now: number; mini?: boolean }) {
  const tones = segTones(p.v);
  const row = currentRow(p.v);
  const ms = elapsed(p.v.current.since, p.now);
  const running = ms !== null && agentAtWork(p.v);
  return (
    <span class={p.mini ? 'segs mini' : 'segs'} data-n={rowsOf(p.v).length === 6 ? '6' : undefined} aria-hidden="true">
      {rowsOf(p.v).map((r, i) => {
        const tone = tones[i] ?? 'todo';
        const fill = tone === 'todo' ? 0 : r === row && running && ms !== null ? barFill(ms, p.medianMs?.[r] ?? DEFAULT_MEDIAN_MS) : 1;
        return (
          <span key={r} class="sg" data-tone={tone}>
            <i class={stripe(tone)} style={{ transform: `scaleX(${fill})` }} />
          </span>
        );
      })}
    </span>
  );
}

/** An agent (the builder or the AI reviewer) works: the tone spins. */
const spins = (t: Tone): boolean => t === 'b' || t === 'p';

/** A spinner while an agent works, else a dot in the change's colour. */
export function StatusIcon(p: { tone: Tone }) {
  return spins(p.tone) ? <span class="spin" data-tone={p.tone} aria-hidden="true" /> : <span class="dot" data-tone={p.tone} aria-hidden="true" />;
}

/** A header count: `3 working` with a spinner (a still dot when nothing works), or a toned dot. */
export function Pill(p: { id: string; tone: Tone; n: number; label: string }) {
  return (
    <span class="pill" data-pill={p.id}>
      {spins(p.tone) && p.n > 0 ? <span class="spin" data-tone={p.tone} aria-hidden="true" /> : <span class="dot" data-tone={p.tone} aria-hidden="true" />}
      {p.n} {p.label}
    </span>
  );
}

const MARK: Record<string, string> = { done: '✓', b: '◌', p: '◌', y: '●', o: '◆', r: '✕' };

function Line(p: { e: TimelineEntry; v: ChangeView; tone: Tone; medianMs: number; now: number }) {
  const { e, v, now } = p;
  const ms = elapsed(v.current.since, now);
  let bar = null;
  let time = '';
  let mark = '';
  if (e.state === 'done') {
    const agent = spanMs(e.agent, now);
    const wait = spanMs(e.wait, now);
    // No agent run is known for many done stages (a run that left no evidence commit): say done, not 0m00s.
    time = agent > 0 ? clock(agent) : e.local ? 'done locally' : 'done';
    mark = MARK['done'] ?? '';
    // Two parts: agent time, then the wait on the gate; a stage with no known times fills whole.
    bar =
      agent + wait === 0 ? (
        <i class="tl-part" data-part="done" style={{ flexGrow: 1 }} />
      ) : (
        <>
          <i class="tl-part" data-part="agent" style={{ flexGrow: agent }} />
          <i class="tl-part" data-part="wait" style={{ flexGrow: wait }} />
        </>
      );
  } else if (e.state === 'current') {
    const running = spins(p.tone);
    const fill = running ? (ms === null ? 0 : barFill(ms, p.medianMs)) : 1;
    time = running ? (ms === null ? 'running' : clock(ms)) : p.tone === 'y' || p.tone === 'o' ? (ms === null ? '' : clock(ms)) : '—';
    mark = MARK[p.tone] ?? '';
    const extra = stripe(p.tone);
    bar = <i class={extra === undefined ? 'tl-fill' : `tl-fill ${extra}`} data-tone={p.tone} style={{ transform: `scaleX(${fill})` }} />;
  } else if (e.state === 'not-needed') {
    time = 'not needed';
  } else {
    time = '·';
  }
  return (
    <li class="tl-row" data-row={e.row} data-state={e.state}>
      <span class="tl-n">{e.row}</span>
      <span class="tl-bar">{bar}</span>
      <span class="tl-t num">{time}</span>
      <span class="tl-by" title={e.approvedBy ?? undefined}>
        {e.approvedBy === null ? '' : `by ${e.approvedBy}`}
      </span>
      <span class="tl-m" data-tone={e.state === 'done' ? 'g' : p.tone}>
        {mark}
      </span>
    </li>
  );
}

/**
 * One line per stage: a bar, the time it took (or has taken so far), who approved its gate, and a mark.
 * Under them, a running agent's latest line, as plain text (it is untrusted agent output).
 */
export function Timeline(p: { v: ChangeView; line: string | undefined; medianMs: Partial<Record<Row, number>> | null; now: number }) {
  const { v } = p;
  const tone = rowStatus(v).tone;
  const running = agentAtWork(v);
  return (
    <div class="timeline" data-timeline={String(v.pr)}>
      <ol class="tl-rows">
        {v.timeline.map((e) => (
          <Line key={e.row} e={e} v={v} tone={tone} medianMs={p.medianMs?.[e.row] ?? DEFAULT_MEDIAN_MS} now={p.now} />
        ))}
      </ol>
      {running && p.line !== undefined && p.line !== '' ? (
        <p class="tl-say" data-line="">
          <span class="tone-mut">agent: </span>
          {p.line}
          <span class="caret" aria-hidden="true" />
        </p>
      ) : null}
    </div>
  );
}

/**
 * The AI review's open counts as badges: `◆n` (only with a decision waiting), then `Hn Mn Ln`; a zero count is dimmed.
 * Nothing without a review (or with the reviewer off).
 */
export function SevBadges(p: { v: ChangeView }) {
  const r = p.v.aiReview === true ? p.v.review : undefined;
  if (r === undefined) return null;
  const c = r.counts;
  const one = (k: string, n: number) => (
    <i key={k} class="sv" data-sev={k} data-zero={n === 0 ? '' : undefined}>
      {k === 'D' ? `◆${n}` : `${k}${n}`}
    </i>
  );
  const parts = [...(c.decision > 0 ? [one('D', c.decision)] : []), one('H', c.high), one('M', c.medium), one('L', c.low)];
  return (
    <span class="sev num" data-sev-badges="" title={`AI review round ${r.round}`}>
      {parts.flatMap((x, i) => (i === 0 ? [x] : [' ', x]))}
    </span>
  );
}
