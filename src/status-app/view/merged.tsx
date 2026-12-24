/** The merged changes: one's detail (from a figure's drill-down or a chip) and the chips of the last 7 days. */
import { Fragment } from 'preact';
import { APPROVALS } from './controls.js';
import type { Health, MergedChange } from '../health.js';
import { ageText } from '../text.js';
import { AgentSpend, Fallback, useGo } from './screens.js';
import { moneyOf } from './spend.js';

const duration = (ms: number): string => (Number.isFinite(ms) ? ageText(ms) : 'unknown');

/** The wait at each approval the change waited at, in gate order. */
export const waitsText = (m: MergedChange): string =>
  APPROVALS.flatMap((k) => (m.waits[k] === undefined ? [] : [`${k} ${ageText(m.waits[k]!)}`])).join(' · ');

/** A merged change's extra runs: a run that left no commit is not seen, so a count is a lower bound. */
export const extraRunsSeen = (n: number | null): string =>
  n === null ? 'extra runs not counted' : n === 0 ? 'none seen' : `at least ${n} extra run${n === 1 ? '' : 's'}`;

export function MergedDetail(p: { m: MergedChange }) {
  const { m } = p;
  const { go, refused } = useGo();
  const facts: [string, string][] = [
    ['ticket → merge', duration(m.leadMs)],
    ['wait at approvals', waitsText(m) || 'none recorded'],
    ['extra runs', m.extraRuns === null ? 'not counted' : extraRunsSeen(m.extraRuns)],
    ['failed run', m.failedRun ? 'yes' : 'no'],
    ['review rounds', m.reviewRounds === null ? 'not recorded' : String(m.reviewRounds)],
  ];
  return (
    <div class="inner" data-merged-detail={String(m.pr)}>
      <p class="inner-h">
        <span class="num tone-mut">#{m.pr}</span> {m.title}
        {m.owner === null ? null : <span class="tone-mut"> · @{m.owner}</span>}
      </p>
      <dl class="facts">
        {facts.map(([name, value]) => (
          <Fragment key={name}>
            <dt>{name}</dt>
            <dd class="num">{value}</dd>
          </Fragment>
        ))}
      </dl>
      <AgentSpend spend={m.spend} costUsd={m.costUsd} />
      <div class="acts">
        <button type="button" class="btn" data-action="pr" onClick={go(m.url)}>
          Open PR
        </button>
      </div>
      <Fallback url={refused} />
    </div>
  );
}

/**
 * Changes merged in the last 7 days as chips with their ticket-to-merge time and, once the merged changes are there, their
 * dollars. A chip opens the change's detail under them.
 */
export function Recent(p: {
  recent: Health['recent'];
  total: number;
  all: boolean;
  merged: readonly MergedChange[] | null;
  open: number | null;
  onAll(): void;
  onOpen(pr: number): void;
}) {
  // When more merged than the figures carry, the heading says so and "Show all" lists the rest from the merged changes,
  // which are newest first: the last 7 days' are the first `total` of them.
  const more = p.total > p.recent.length;
  const listed: Health['recent'] = more && p.all && p.merged !== null ? p.merged.slice(0, p.total) : p.recent;
  const picked = listed.some((r) => r.pr === p.open) ? p.open : null;
  const detail = p.merged?.find((m) => m.pr === picked);
  return (
    <div class="sec" data-section="recent" data-recent="">
      <h2 class="sub">
        {!more ? 'Recently merged · last 7 days' : `Recently merged · ${listed.length < p.total ? `${listed.length} newest of` : 'all'} ${p.total} in the last 7 days`}
        {more ? (
          <button type="button" class="link sub-r" data-action="all-recent" aria-expanded={p.all} onClick={p.onAll}>
            {p.all ? 'Show fewer' : `Show all ${p.total}`}
          </button>
        ) : null}
      </h2>
      {more && p.all && p.merged === null ? <p class="note">Loading merged changes…</p> : null}
      {p.recent.length === 0 ? <p class="note">Nothing merged in the last 7 days.</p> : null}
      <div class="merged">
        {listed.map((r) => {
          const m = p.merged?.find((x) => x.pr === r.pr);
          return (
            <button key={r.pr} type="button" class="m num" data-pr={String(r.pr)} title={r.title} aria-expanded={picked === r.pr} onClick={() => p.onOpen(r.pr)}>
              #{r.pr} · {duration(r.leadMs)}
              {m ? (
                <>
                  {' · '}
                  <span data-money="">{moneyOf(m.spend, m.costUsd).usd}</span>
                </>
              ) : null}
            </button>
          );
        })}
      </div>
      {picked === null ? null : detail ? <MergedDetail m={detail} /> : <p class="note">{p.merged === null ? 'Loading merged changes…' : 'No record of this change.'}</p>}
    </div>
  );
}
