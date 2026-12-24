/** What the person picked in View, and the sort: kept in localStorage where the frame allows it. */
import type { Sort } from './controls.js';

export const SECTIONS = ['figures', 'waits', 'decisions', 'lane', 'flight', 'agents', 'recent'] as const;
export type Section = (typeof SECTIONS)[number];

export interface Prefs {
  hidden: Section[];
  /** Rows without owner and stage bar. */
  compact: boolean;
  sort: Sort;
}

export const DEFAULT_PREFS: Prefs = { hidden: [], compact: false, sort: 'people' };
const SORTS: readonly Sort[] = ['people', 'spend', 'longest', 'newest'];
const KEY = 'zforge-status-view';

/** Unknown values are dropped; a damaged value, or storage that throws, gives the default. */
export function loadPrefs(): Prefs {
  try {
    const x = JSON.parse(localStorage.getItem(KEY) ?? '{}') as { hidden?: unknown; compact?: unknown; sort?: unknown } | null;
    const hidden = x?.hidden;
    return {
      hidden: Array.isArray(hidden) ? SECTIONS.filter((s) => hidden.includes(s)) : [],
      compact: x?.compact === true,
      sort: SORTS.find((s) => s === x?.sort) ?? DEFAULT_PREFS.sort,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function savePrefs(p: Prefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    // A sandboxed frame: the choice holds for this view.
  }
}
