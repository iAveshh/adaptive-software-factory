// The documents of `factory setup`: every flag is listed, and every link that setup prints or a first reader follows
// leads somewhere.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SETUP_USAGE } from '../src/member/setup.js';

const read = (path: string): string => readFileSync(path, 'utf8');
/** As GitHub makes the anchor of a heading. */
const anchor = (heading: string): string => heading.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replaceAll(' ', '-');
const anchors = (path: string): string[] => [...read(path).replace(/^```[\s\S]*?^```/gm, '').matchAll(/^#{1,6} +(.*)$/gm)].map((m) => anchor(m[1]!));

function follows(path: string, id: string | undefined): void {
  expect(existsSync(path), path).toBe(true);
  if (id !== undefined) expect(anchors(path), `${path}#${id}`).toContain(id);
}

describe('factory setup: the documents', () => {
  it('docs/cli.md lists every flag of setup', () => {
    const section = /^## `factory setup`[^\n]*\n([\s\S]*?)^## /m.exec(read('docs/cli.md'))?.[1] ?? '';
    const flags = SETUP_USAGE.match(/--[a-z-]+/g)!;
    expect(flags.length).toBeGreaterThan(15);
    for (const flag of flags) expect(section, flag).toMatch(new RegExp(`${flag}(?![a-z-])`));
  });

  it('every page that setup and the assistant name is there', () => {
    const parts = readdirSync('src/member/setup').filter((f) => f.endsWith('.ts')).map((f) => join('src/member/setup', f));
    const source = ['src/member/setup.ts', 'src/member/assistant.ts', ...parts].map(read).join('\n');
    const links = [...source.matchAll(/\$\{DOCS\}\/([\w.-]+)(?:#([\w-]+))?/g)];
    expect(links.length).toBeGreaterThan(0);
    for (const [, file, id] of links) follows(join('docs', file!), id);
    // "point 5" of the prerequisites is the one about the project's own CI.
    const prerequisites = /^## Prerequisites\n([\s\S]*?)^## /m.exec(read('docs/onboarding.md'))![1]!;
    expect(prerequisites).toMatch(/^5\. \*\*Your own CI/m);
  });

  it.each(['README.md', 'docs/onboarding.md', 'docs/cli.md'])('every link of %s into the repository leads somewhere', (path) => {
    for (const [, link] of read(path).replace(/^```[\s\S]*?^```/gm, '').matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^[a-z]+:/.test(link!)) continue;
      const [file, id] = link!.split('#') as [string, string | undefined];
      follows(file === '' ? path : join(dirname(path), file), id);
    }
  });

  it('the first page of the README takes a newcomer from nothing to the first ticket', () => {
    const first = read('README.md').split(/^## Status$/m)[0]!;
    for (const part of ['Node 22', 'gh auth login', 'API key', 'subscription', 'factory setup', 'merge', 'dist/factory-member.mjs', 'factory check', 'factory settings', 'factory update']) {
      expect(first, part).toContain(part);
    }
  });

  it('newcomer 3, 12 and 13: the way that works today comes first and whole, and the words are explained', () => {
    const first = read('README.md').split(/^## Status$/m)[0]!;
    const at = (part: string): number => first.indexOf(part);
    // One line installs a release that exists: change this version when a new one is published, not before.
    const PUBLISHED = '1.4.0';
    const install = /^npm install -g https:\/\/github\.com\/iAveshh\/adaptive-software-factory\/releases\/download\/v(\d+\.\d+\.\d+)\/factory-(\d+\.\d+\.\d+)\.tgz$/m.exec(first);
    expect(install).not.toBeNull();
    expect([install![1], install![2]]).toEqual([PUBLISHED, PUBLISHED]);
    expect(at(install![0])).toBeLessThan(at('npm run bundle'));
    expect(at(install![0])).toBeLessThan(at('\nfactory setup\n'));
    expect(first).not.toContain('asks once');
    expect(first).toContain('the spec (what will be built), the plan (how)');
  });
});
