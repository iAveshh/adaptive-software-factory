// @vitest-environment jsdom
/** The board's depth and control: drill-downs, the View panel, stage lines, decision details and merged changes. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PollResult } from '../../src/status-app/store.js';
import { mount } from '../../src/status-app/view/main.js';
import { aiChange, board, change, fakeBridge, health, inFlight, iso, MIN, mergedChange, NOW, quiet, REPO, review, reviewText, run, snapshot, spent, timeline, type Initial } from './view-fixtures.js';

let root: HTMLElement;
let unmount: (() => void) | null = null;
const q = (sel: string) => [...root.querySelectorAll<HTMLElement>(sel)];
const one = (sel: string) => {
  const el = q(sel)[0];
  if (el === undefined) throw new Error(`no ${sel}`);
  return el;
};
const flush = () => vi.advanceTimersByTimeAsync(0);
const click = async (sel: string) => {
  one(sel).click();
  await flush();
};
const poll = () => vi.advanceTimersByTimeAsync(5000);
async function start(initial: Initial, polls: PollResult[] = []) {
  const bridge = fakeBridge(initial, polls);
  unmount = mount(root, bridge);
  await flush();
  return bridge;
}
const restart = async (initial: Initial, polls: PollResult[] = []) => {
  unmount?.();
  return start(initial, polls);
};
const prs = (sel: string) => q(sel).map((e) => e.dataset['pr']);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
  root = document.createElement('div');
  document.body.append(root);
});
afterEach(async () => {
  unmount?.();
  unmount = null;
  root.remove();
  delete document.documentElement.dataset['own'];
  await vi.advanceTimersByTimeAsync(100);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const done = () => [
  mergedChange(9, 1, [run('build', 2), run('verify', 0.5)], { leadMs: 3600_000, waits: { spec: 2 * MIN }, extraRuns: 0 }),
  mergedChange(8, 3, null, { leadMs: 30 * 3600_000, failedRun: true, extraRuns: 2, reviewRounds: 3 }),
  mergedChange(6, 20, [run('build', 8)]),
];
const paid = () => snapshot().open.map((v) => (v.pr === 15 ? { ...v, ...spent(run('draft-spec', 0.14), run('draft-plan', 0.22)) } : { ...v, costUsd: null, spend: null }));
const withMerged = async (open = paid(), merged = done()) => {
  const bridge = await start(board(health(), { open }), [quiet({ merged })]);
  await poll();
  return bridge;
};

describe('the header', () => {
  it('has the repository, Board and Spend, View, how fresh it is and pills that filter', async () => {
    await start(board());
    expect(one('[data-board-head]').textContent).toContain(REPO);
    expect(q('[data-tab]').map((t) => t.textContent)).toEqual(['Board', 'Spend']);
    expect(one('[data-updated]').textContent).toBe('live · updated 2m ago');
    expect(q('button[data-pill]').map((p) => [p.dataset['pill'], p.textContent, p.getAttribute('aria-pressed')])).toEqual([
      ['working', '3 working', 'false'], ['waiting', '2 waiting on people', 'false'], ['failed', '1 failed', 'false'],
    ]);
  });

  it('a pill clicked on the Spend view comes back to the filtered board', async () => {
    await start(board());
    await click('[data-tab="spend"]');
    await click('[data-pill="failed"]');
    expect(one('[data-tab="overview"]').getAttribute('aria-selected')).toBe('true');
    expect(prs('[data-rows] > li')).toEqual(['17']);
  });
});

describe('the figures', () => {
  it('each tile opens its merged changes, one tile at a time, and closes again', async () => {
    await withMerged();
    expect(q('button[data-tile]').map((t) => [t.dataset['tile'], t.getAttribute('aria-expanded')])).toEqual([
      ['merged', 'false'], ['lead', 'false'], ['waiting', 'false'], ['clean', 'false'], ['spend', 'false'],
    ]);
    const lines = () => q('[data-drill] [data-drill-line]').map((l) => l.textContent);
    await click('[data-tile="merged"]');
    expect(prs('[data-drill] [data-drill-line]')).toEqual(['9', '8']);
    await click('[data-tile="lead"]');
    expect(q('[data-drill]')).toHaveLength(1);
    expect(one('[data-drill]').dataset['drill']).toBe('lead');
    expect(lines()).toEqual(['#8Merged change 81d 6h', '#9Merged change 91h']);
    await click('[data-tile="waiting"]');
    expect(lines()).toEqual(['#9Merged change 9spec 2m']);
    await click('[data-tile="clean"]');
    expect(lines()).toEqual(['#8Merged change 8at least 2 extra runs']);
    await click('[data-tile="spend"]');
    expect(lines()).toEqual(['#9Merged change 9$2.50', '#8Merged change 8not reported']);
    expect(one('[data-tab="overview"]').getAttribute('aria-selected')).toBe('true');
    await click('[data-tile="spend"]');
    expect(q('[data-drill]')).toHaveLength(0);
  });

  it('opens without enough history, and says while the merged changes load', async () => {
    const bridge = await start(board(health({ enoughHistory: false })));
    await click('[data-tile="merged"]');
    expect(one('[data-drill]').textContent).toContain('Loading merged changes');
    expect(bridge.poll).toHaveBeenLastCalledWith(1, expect.objectContaining({ merged: true }));
  });

  it('a line opens the merged change’s detail', async () => {
    const bridge = await withMerged();
    await click('[data-tile="merged"]');
    await click('[data-drill-line][data-pr="9"]');
    const d = one('[data-merged-detail]');
    expect(d.textContent).toContain('ticket → merge1h');
    expect(d.textContent).toContain('wait at approvalsspec 2m');
    expect(d.textContent).toContain('extra runsnone seen');
    expect(d.textContent).toContain('failed runno');
    expect([...d.querySelectorAll('[data-agent-row]')].map((r) => r.getAttribute('data-agent-row'))).toEqual(['Build', 'Verify', 'Total']);
    await click('[data-merged-detail] [data-action="pr"]');
    expect(bridge.openLink).toHaveBeenLastCalledWith(`https://github.com/${REPO}/pull/9`);
    await click('[data-drill-line][data-pr="8"]');
    expect(one('[data-merged-detail]').textContent).toContain('extra runsat least 2 extra runs');
    expect(one('[data-merged-detail]').textContent).toContain('failed runyes');
    expect(one('[data-merged-detail]').textContent).toContain('review rounds3');
    expect(one('[data-merged-detail]').textContent).toContain('Spend not reported.');
    expect(one('[data-merged-detail]').textContent).not.toContain('$0.00');
  });

  it('a poll keeps the open drill-down and its line, and closes the line of a change that is gone', async () => {
    await start(board(), [quiet({ merged: done() }), quiet({ changed: [change(15, { title: 'Renamed' })] }), quiet({ merged: done().slice(1) })]);
    await poll();
    await click('[data-tile="merged"]');
    await click('[data-drill-line][data-pr="9"]');
    await poll();
    expect(one('[data-merged-detail]').textContent).toContain('ticket → merge');
    await poll();
    expect(q('[data-merged-detail]')).toHaveLength(0);
    expect(prs('[data-drill] [data-drill-line]')).toEqual(['8']);
  });
});

describe('recently merged', () => {
  it('is a chip per change with its time and dollars, which opens its detail', async () => {
    const h = health({ recent: [{ pr: 9, title: 'Merged change 9', leadMs: 3600_000 }, { pr: 8, title: 'Merged change 8', leadMs: 5 * 3600_000 }] });
    await start(board(h), [quiet({ merged: done() })]);
    expect(q('[data-recent] button[data-pr]').map((c) => c.textContent)).toEqual(['#9 · 1h', '#8 · 5h']);
    await poll();
    expect(q('[data-recent] button[data-pr]').map((c) => c.textContent)).toEqual(['#9 · 1h · $2.50', '#8 · 5h · not reported']);
    await click('[data-recent] button[data-pr="9"]');
    expect(one('[data-recent] [data-merged-detail]').textContent).toContain('failed runno');
    expect(one('[data-recent] button[data-pr="9"]').getAttribute('aria-expanded')).toBe('true');
    await click('[data-recent] button[data-pr="9"]');
    expect(q('[data-merged-detail]')).toHaveLength(0);
  });
});

/** A build that ran twice and waited once, with a spec run and no figure for the plan. */
const timed = () => {
  const tl = timeline('build').map((e) =>
    e.row === 'spec' ? { ...e, agent: [{ from: iso(90 * MIN), to: iso(86 * MIN) }], wait: [{ from: iso(86 * MIN), to: iso(44 * MIN) }], approvedBy: 'sam' }
    : e.row === 'build' ? { ...e, agent: [{ from: iso(30 * MIN), to: iso(28 * MIN) }, { from: iso(6 * MIN), to: iso(0) }] }
    : e);
  return change(15, { status: 'agent', stage: 'build', waitingSince: null, timeline: tl, current: { kind: 'agent-ci', since: iso(6 * MIN) },
    ...spent(run('draft-spec', 0.14), run('build', 1, 100), run('human-fix', 0.5), run('mystery', 0.25)) });
};

describe('a stage line', () => {
  const line = (row: string) => one(`[data-stage-line="${row}"]`);
  const open = async () => {
    await start(board(health(), { open: [timed()] }), [quiet({ changed: [timed()] })]);
    await click('li[data-pr="15"] .row');
  };

  it('ends with the dollars of its agents, nothing where there is no figure, and totals under the stages', async () => {
    await open();
    const usd = (row: string) => line(row).querySelector('[data-stage-usd]')?.textContent;
    expect(['spec', 'plan', 'build', 'verify'].map(usd)).toEqual(['$0.14', '', '$1.50', '']);
    expect(one('[data-stage-line="other"] [data-stage-usd]').textContent).toBe('$0.25');
    expect(one('li[data-pr="15"] .timeline').textContent).not.toContain('$0.00');
    expect(one('[data-stage-total]').textContent).toContain('$1.89');
    expect(one('[data-stage-total]').textContent).toContain('by API key');
  });

  it('opens to every run, every wait and each agent, and stays open over a poll', async () => {
    await open();
    expect(line('spec').getAttribute('aria-expanded')).toBe('false');
    await click('[data-stage-line="spec"]');
    const spec = one('[data-stage-detail="spec"]');
    expect(spec.querySelectorAll('[data-run]')).toHaveLength(1);
    expect(spec.querySelector('[data-run]')?.textContent).toContain('4m00s');
    expect(spec.querySelector('[data-wait]')?.textContent).toContain('42m00s');
    expect(spec.querySelector('[data-wait]')?.textContent).toContain('approved by sam');
    await click('[data-stage-line="build"]');
    expect(one('[data-stage-detail="build"]').querySelectorAll('[data-run]')).toHaveLength(2);
    expect([...one('[data-stage-detail="build"]').querySelectorAll('[data-agent-row]')].map((r) => r.getAttribute('data-agent-row'))).toEqual(['Build', 'Requested fixes', 'Total']);
    await poll();
    expect(line('spec').getAttribute('aria-expanded')).toBe('true');
    expect(q('[data-stage-detail]')).toHaveLength(2);
  });

  it('old evidence: dollars by agent, tokens not recorded', async () => {
    await start(board(health(), { open: [change(15, { ...spent(run('draft-spec', 0.3, 0)) })] }));
    await click('li[data-pr="15"] .row');
    await click('[data-stage-line="spec"]');
    expect(one('[data-stage-detail="spec"]').textContent).toContain('tokens not recorded');
    expect(one('[data-stage-total]').textContent).toContain('tokens not recorded');
  });

  it('a stage with nothing to show is not a button', async () => {
    await start(board(health(), { open: [change(15, { costUsd: null, spend: null })] }));
    await click('li[data-pr="15"] .row');
    expect(line('deploy').tagName).not.toBe('BUTTON');
    expect(one('li[data-pr="15"]').textContent).toContain('Spend not reported.');
  });
});

describe('a decision’s details and a finding’s text', () => {
  const comments = [{ id: 1, author: 'asha', at: iso(MIN), body: '<b>said 5</b>', kind: 'person' as const, url: `https://github.com/${REPO}/pull/33#c`, findingKey: 'd1' }];
  const text = () => {
    const t = reviewText(comments);
    t.findings['d1'] = { id: 'd1', title: 'Expiry limit?', body: '<i>The spec and the config differ.</i>' };
    return t;
  };
  const go = () => start(board(health(), { open: [aiChange(33)] }), [quiet({ changed: [aiChange(33)], reviewText: { 33: text() } }), quiet({ changed: [aiChange(33, { title: 'Renamed' })], reviewText: { 33: text() } })]);

  it('Details opens the finding, its place and people’s comments as text, and stays open over a poll', async () => {
    await go();
    await poll();
    await click('[data-action="decision-details"]');
    const d = one('[data-decision-detail]');
    expect(d.textContent).toContain('<i>The spec and the config differ.</i>');
    expect(d.textContent).toContain('worker/index.ts:42');
    expect(d.textContent).toContain('<b>said 5</b>');
    expect(d.querySelector('b, i')).toBeNull();
    await poll();
    expect(one('[data-action="decision-details"]').getAttribute('aria-expanded')).toBe('true');
    expect(q('[data-decision-detail]')).toHaveLength(1);
  });

  it('a finding in the panel opens to its full text', async () => {
    await go();
    await poll();
    await click('li[data-pr="33"] .row');
    expect(q('[data-item="d1"] [data-full]')).toHaveLength(0);
    await click('[data-item="d1"] [data-action="finding"]');
    expect(one('[data-item="d1"] [data-full]').textContent).toBe('<i>The spec and the config differ.</i>');
    expect(q('[data-item="d1"] [data-full] i')).toHaveLength(0);
  });
});

describe('the View panel', () => {
  const shown = () => q('[role="tabpanel"] > [data-section]').map((e) => e.dataset['section']);
  const box = (s: string) => one(`[data-view-panel] input[data-section="${s}"]`) as HTMLInputElement;
  const toggle = async (s: string) => {
    box(s).click();
    await flush();
  };

  it('hides sections, is kept, and Reset brings them back', async () => {
    await start(board(health({ spend: spent(run('build', 1)).spend })));
    expect(q('[data-view-panel]')).toHaveLength(0);
    await click('[data-action="view"]');
    expect(one('[data-action="view"]').getAttribute('aria-expanded')).toBe('true');
    await toggle('lane');
    await toggle('agents');
    expect(shown()).toEqual(['figures', 'waits', 'flight', 'recent', 'dollars']);
    await restart(board(health({ spend: spent(run('build', 1)).spend })));
    expect(shown()).toEqual(['figures', 'waits', 'flight', 'recent', 'dollars']);
    await click('[data-action="view"]');
    await click('[data-action="reset-view"]');
    expect(shown()).toEqual(['figures', 'waits', 'lane', 'flight', 'agents', 'recent', 'dollars']);
  });

  it('cannot hide the decisions while one waits', async () => {
    localStorage.setItem('zforge-status-view', '{"hidden":["decisions"]}');
    await start(board(health(), { open: [aiChange(33)] }));
    expect(q('[data-decisions]')).toHaveLength(1);
    await click('[data-action="view"]');
    expect(box('decisions').disabled).toBe(true);
    expect(box('decisions').checked).toBe(true);
    expect(one('[data-view-panel]').textContent).toContain('one is waiting');
  });

  it('Compact rows drops the owner and the stage bar; the sort is kept', async () => {
    await start(board());
    await click('[data-action="view"]');
    expect(q('[data-rows] .own').length).toBeGreaterThan(0);
    await toggle('compact');
    expect(q('[data-rows] .own, [data-rows] .segs')).toHaveLength(0);
    const sort = one('[data-control="sort"]') as HTMLSelectElement;
    sort.value = 'newest';
    sort.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    await restart(board());
    expect(q('[data-rows] .own')).toHaveLength(0);
    expect((one('[data-control="sort"]') as HTMLSelectElement).value).toBe('newest');
  });

  it('Escape closes it and gives the focus back to View', async () => {
    await start(board());
    await click('[data-action="view"]');
    box('lane').focus();
    box('lane').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flush();
    expect(q('[data-view-panel]')).toHaveLength(0);
    expect(document.activeElement).toBe(one('[data-action="view"]'));
  });

  it('picks the theme: same as the app, light or dark; our own colours only when it differs from the app', async () => {
    const bridge = await start(board());
    const html = document.documentElement;
    await click('[data-action="view"]');
    const pressed = () => q('[data-theme-pick][aria-pressed="true"]').map((e) => e.dataset['themePick']);
    expect(pressed()).toEqual(['app']);
    await click('[data-theme-pick="light"]');
    expect([html.dataset['theme'], html.dataset['own'], pressed()]).toEqual(['light', '', ['light']]);
    bridge.setTheme('light');
    expect(html.dataset['own']).toBeUndefined();
    bridge.setTheme('dark');
    expect([html.dataset['theme'], html.dataset['own']]).toEqual(['light', '']);
    await click('[data-theme-pick="app"]');
    expect([html.dataset['theme'], html.dataset['own']]).toEqual(['dark', undefined]);
    await click('[data-theme-pick="light"]');
    await restart(board());
    expect(html.dataset['theme']).toBe('light');
  });

  it('still switches the theme where storage throws', async () => {
    const refuse = () => {
      throw new Error('sandboxed');
    };
    vi.stubGlobal('localStorage', { getItem: refuse, setItem: refuse });
    await start(board());
    await click('[data-action="view"]');
    await click('[data-theme-pick="light"]');
    expect(document.documentElement.dataset['theme']).toBe('light');
  });
});

describe('rows, agents and chips', () => {
  it('a row says its state in a few words, with the full words in its tooltip and name', async () => {
    await start(board(health(), { open: [change(15, { stage: 'await-plan-approval', current: { kind: 'waiting', since: iso(134 * MIN) } }), change(18, { status: 'agent', stage: 'build', waitingSince: null })] }));
    const short = (pr: number) => one(`li[data-pr="${pr}"] [data-short]`).textContent;
    expect(short(15)).toBe('plan approval · 2h 14m');
    expect(short(18)).toBe('build · agent 4m00s');
    expect(one('li[data-pr="15"] [data-status]').title).toBe('waiting on plan approval · 2h 14m');
    expect(one('li[data-pr="15"] [data-status] .sr').textContent).toBe('waiting on plan approval · 2h 14m');
  });

  it('a row leaves out the findings that are zero', async () => {
    await start(board(health(), { open: [aiChange(33, { review: review(33) })] }));
    expect(one('li[data-pr="33"] [data-sev-badges]').textContent).toBe('◆1 M1 L1');
  });

  it('an agent in spend by agent opens the Spend view with it picked, and says what a run of it costs', async () => {
    await withMerged();
    const h = health({ spend: spent(run('build', 2), run('verify', 0.5)).spend });
    await restart(board(h, { open: [] }), [quiet({ merged: [mergedChange(9, 1, [run('build', 2), run('verify', 0.5)])] })]);
    await poll();
    await click('[data-pick-agent="Verify"]');
    expect(one('[data-tab="spend"]').getAttribute('aria-selected')).toBe('true');
    expect(one('[data-agent="Verify"]').getAttribute('aria-pressed')).toBe('true');
    expect(one('[data-agent-line]').textContent).toBe('Verify: 1 run, none failed, $0.50 a run, 20% of the total.');
  });

  it('a chip is one line: its number, title, state and dollars', async () => {
    await start(inFlight([{ v: paid().find((v) => v.pr === 15)! }]));
    const chip = one('.chip');
    expect(chip.querySelector('.who')).toBeNull();
    expect([...chip.children].map((c) => c.getAttribute('class')?.split(' ')[0])).toEqual(['dot', 'id', 'segs', 'title', 'end']);
    expect([...chip.querySelector('.end')!.children].map((c) => c.getAttribute('class')?.split(' ')[0])).toEqual(['st', 'usd']);
  });
});
