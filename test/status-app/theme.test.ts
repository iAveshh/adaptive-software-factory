import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(process.cwd(), 'src/status-app/view/theme.css'), 'utf8');

/** The hex colours of the block that starts with `selector`. */
function palette(theme: 'light' | 'dark'): Map<string, string> {
  const block = new RegExp(`:root\\[data-theme="${theme}"\\]\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
  return new Map([...block.matchAll(/(--[a-z-]+):\s*(#[0-9a-f]{6})\b/gi)].map((m) => [m[1]!, m[2]!]));
}

const luminance = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string): number => {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x! + 0.05) / (y! + 0.05);
};

describe('the status card’s colours', () => {
  for (const theme of ['light', 'dark'] as const) {
    it(`${theme}: every text colour is at least 4.5:1 on each ground`, () => {
      const p = palette(theme);
      const text = ['--fg', '--muted', ...[...p.keys()].filter((k) => k.endsWith('-fg'))];
      expect(text.length).toBeGreaterThan(5);
      for (const ground of ['--bg', '--surface', '--sel-bg']) {
        for (const colour of text) {
          expect(p.has(colour) && p.has(ground), `${colour} on ${ground}`).toBe(true);
          expect(contrast(p.get(colour)!, p.get(ground)!), `${colour} on ${ground}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });
  }
  it('takes no colour from the host', () => {
    expect(css).not.toContain('var(--color-');
  });
});
