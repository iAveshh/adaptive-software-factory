// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PREFS, loadPrefs, savePrefs } from '../../src/status-app/view/prefs.js';

const store = (value: string | null) => {
  let kept = value;
  vi.stubGlobal('localStorage', { getItem: () => kept, setItem: (_k: string, v: string) => void (kept = v) });
};
afterEach(() => vi.unstubAllGlobals());

describe('the view preferences', () => {
  it('start at the default and come back as saved', () => {
    store(null);
    expect(loadPrefs()).toEqual(DEFAULT_PREFS);
    savePrefs({ hidden: ['lane', 'agents'], compact: true, sort: 'spend' });
    expect(loadPrefs()).toEqual({ hidden: ['lane', 'agents'], compact: true, sort: 'spend' });
  });
  it('drop what they do not know, and ignore a damaged value', () => {
    store('{"hidden":["lane","nonsense",7],"compact":"yes","sort":"random"}');
    expect(loadPrefs()).toEqual({ ...DEFAULT_PREFS, hidden: ['lane'] });
    for (const damaged of ['{', 'null', '7', '"x"', '{"hidden":"lane"}']) {
      store(damaged);
      expect(loadPrefs(), damaged).toEqual(DEFAULT_PREFS);
    }
  });
  it('are ignored where storage throws', () => {
    const refuse = () => {
      throw new Error('sandboxed');
    };
    vi.stubGlobal('localStorage', { getItem: refuse, setItem: refuse });
    expect(loadPrefs()).toEqual(DEFAULT_PREFS);
    expect(() => savePrefs(DEFAULT_PREFS)).not.toThrow();
  });
});
