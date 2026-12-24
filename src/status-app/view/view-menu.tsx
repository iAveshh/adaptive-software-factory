/** View: which sections show, compact rows, the theme, and back to the default. */
import type { Theme } from './bridge.js';
import { DEFAULT_PREFS, SECTIONS, type Prefs, type Section } from './prefs.js';

const NAMES: Record<Section, string> = {
  figures: 'Figures', waits: 'Waits at approvals', decisions: 'Decisions needed', lane: 'Stage lane', flight: 'In flight',
  agents: 'Spend by agent', recent: 'Recently merged',
};
const THEMES = [[null, 'app', 'Same as the app'], ['light', 'light', 'Light'], ['dark', 'dark', 'Dark']] as const;

export function ViewMenu(p: {
  prefs: Prefs;
  theme: Theme | null;
  /** A decision waits: its section cannot be hidden. */
  waiting: boolean;
  onPrefs(prefs: Prefs): void;
  onTheme(theme: Theme | null): void;
}) {
  const { prefs } = p;
  return (
    <div class="panel" data-view-panel="" role="group" aria-label="View">
      <div class="checks">
        {SECTIONS.map((s) => {
          const locked = s === 'decisions' && p.waiting;
          return (
            <label key={s}>
              <input type="checkbox" data-section={s} disabled={locked} checked={locked || !prefs.hidden.includes(s)}
                onChange={(e) => p.onPrefs({ ...prefs, hidden: e.currentTarget.checked ? prefs.hidden.filter((h) => h !== s) : [...prefs.hidden, s] })} />
              <span>
                {NAMES[s]}
                {locked ? <span class="tone-mut"> (one is waiting)</span> : null}
              </span>
            </label>
          );
        })}
        <label>
          <input type="checkbox" data-section="compact" checked={prefs.compact} onChange={(e) => p.onPrefs({ ...prefs, compact: e.currentTarget.checked })} />
          <span>Compact rows</span>
        </label>
      </div>
      <div class="panel-f">
        <span class="segmented" role="group" aria-label="Theme">
          {THEMES.map(([value, id, label]) => (
            <button key={id} type="button" data-theme-pick={id} aria-pressed={p.theme === value} onClick={() => p.onTheme(value)}>
              {label}
            </button>
          ))}
        </span>
        <button type="button" class="btn" data-action="reset-view"
          onClick={() => {
            p.onPrefs(DEFAULT_PREFS);
            p.onTheme(null);
          }}>
          Reset
        </button>
      </div>
    </div>
  );
}
