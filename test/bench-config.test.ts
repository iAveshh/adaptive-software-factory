import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('vitest.bench.config.ts', () => {
  it('does not strip the runner variables: a paid pass needs GITHUB_ACTIONS=true (real GitHub, 2026-12-21)', () => {
    const text = readFileSync('vitest.bench.config.ts', 'utf8');
    expect(text).not.toMatch(/setupFiles/);
  });
});
