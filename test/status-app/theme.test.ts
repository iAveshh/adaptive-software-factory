import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(process.cwd(), 'src/status-app/view/theme.css'), 'utf8');

/** The hex colours of the block that starts with `selector`. */
function palette(theme: 'light' | 'dark'): Map<string, string> {
  const block = new RegExp(`:root\\[data-theme="${theme}"\\]\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
  return new Map([...block.matchAll(/(--[a-z-]+):\s*(#[0-9a-f]{6})\b/gi)].map((m) => [m[1]!, m[2]!]));
}

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const luminance = (hex: string): number => {
  const [r, g, b] = rgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string): number => {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x! + 0.05) / (y! + 0.05);
};
/** `color-mix(in srgb, top share, under)`. */
const mix = (top: string, share: number, under: string) =>
  `#${rgb(top).map((v, i) => Math.round(v * share + rgb(under)[i]! * (1 - share)).toString(16).padStart(2, '0')).join('')}`;

describe('the status card’s colours', () => {
  for (const theme of ['light', 'dark'] as const) {
    const p = palette(theme);
    const check = (colour: string, ground: string, on: string) => expect(contrast(p.get(colour)!, ground), `${colour} on ${on}`).toBeGreaterThanOrEqual(4.5);
    it(`${theme}: every text colour is at least 4.5:1 on the card, the tiles and its own tint`, () => {
      const text = ['--own-fg', '--own-muted', ...[...p.keys()].filter((k) => k.endsWith('-fg') && k !== '--own-fg')];
      expect(text.length).toBeGreaterThan(6);
      for (const ground of ['--own-bg', '--own-surface']) for (const colour of text) check(colour, p.get(ground)!, ground);
      // Badges, chips and boxes: the tone's text on 12% of the tone.
      for (const tone of ['ok', 'wait', 'run', 'bad', 'p', 'o']) check(`--${tone}-fg`, mix(p.get(`--${tone}`)!, 0.12, p.get('--own-bg')!), `the ${tone} tint`);
    });
  }

  it('keeps the original card’s colours', () => {
    expect(['--own-bg', '--own-surface', '--own-border', '--run', '--p', '--wait', '--o', '--bad', '--ok'].map((k) => palette('dark').get(k)))
      .toEqual(['#0d1117', '#161b22', '#30363d', '#58a6ff', '#a371f7', '#d29922', '#f0883e', '#f85149', '#3fb950']);
    expect(['--own-bg', '--own-surface', '--own-border', '--run', '--p', '--wait', '--o', '--bad', '--ok'].map((k) => palette('light').get(k)))
      .toEqual(['#ffffff', '#f6f8fa', '#d1d9e0', '#0969da', '#8250df', '#9a6700', '#bc4c00', '#d1242f', '#1a7f37']);
  });

  it('takes the host’s colours only while no theme of our own is picked', () => {
    const hosted = [...css.matchAll(/([^{}]*)\{[^{}]*var\(--color-[^{}]*\}/g)].map((m) => m[1]!.replace(/\/\*[\s\S]*?\*\//g, '').trim());
    expect(hosted).toEqual([':root:not([data-own])']);
  });
});
