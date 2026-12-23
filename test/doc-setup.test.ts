// The documents of `zforge setup`: every flag is listed, and every link that setup prints or a first reader follows
// leads somewhere.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SETUP_USAGE } from '../src/member/setup.js';

const read = (path: string): string => readFileSync(path, 'utf8');
/** As GitHub makes the anchor of a heading: a link counts as its text, and a repeat of a heading gets -1, -2. */
const anchor = (heading: string): string => heading.trim().replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').toLowerCase().replace(/[^\p{L}\p{M}\p{N} _-]/gu, '').replaceAll(' ', '-');
const prose = (path: string): string => read(path).replace(/^ *```[\s\S]*?^ *```/gm, '');
const anchors = (path: string): string[] => {
  const seen = new Map<string, number>();
  return [...prose(path).matchAll(/^#{1,6} +(.*)$/gm)].map((m) => {
    const id = anchor(m[1]!);
    const n = seen.get(id) ?? 0;
    seen.set(id, n + 1);
    return n === 0 ? id : `${id}-${n}`;
  });
};

function follows(path: string, id: string | undefined, from = path): void {
  expect(existsSync(path), `${from}: ${path}`).toBe(true);
  if (id !== undefined) expect(anchors(path), `${from}: ${path}#${id}`).toContain(id);
}

const markdownIn = (dir: string): string[] => readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => join(dir, f));
const PAGES = ['README.md', ...markdownIn('docs'), ...markdownIn('docs/guides')];
const SOURCES = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')).map((f) => join('src', f));

describe('zforge setup: the documents', () => {
  it('docs/cli.md lists every flag of setup', () => {
    const section = /^## `zforge setup`[^\n]*\n([\s\S]*?)^## /m.exec(read('docs/cli.md'))?.[1] ?? '';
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
    // "point 5" of what you need is the one about the project's own CI.
    const prerequisites = /^## What you need\n([\s\S]*?)^## /m.exec(read('docs/guides/set-up-by-hand.md'))![1]!;
    expect(prerequisites).toMatch(/^5\. \*\*Your own CI/m);
  });

  it.each(PAGES)('every link of %s into the repository leads somewhere', (path) => {
    for (const [, link] of prose(path).matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^[a-z]+:/.test(link!)) continue;
      const [file, id] = link!.split('#') as [string, string | undefined];
      follows(file === '' ? path : join(dirname(path), file), id, path);
    }
  });

  // What a message or a written file of zforge names: `docs/<page>.md`, or the web address `${DOCS}/<page>.md`,
  // each with its anchor or with a heading in quotes after it. Lines that are only a code comment are left out.
  it('every page and heading that a string in the source names is there', () => {
    let found = 0;
    for (const source of SOURCES) {
      const code = read(source).replace(/^\s*(\/\/|\/\*|\*).*$/gm, '');
      for (const [, file, id, heading] of code.matchAll(/(?:\$\{DOCS\}\/|(?<![\w./-])docs\/)([\w./-]+?\.md)(?:#([\w-]+))?(?:, "([^"]+)")?/g)) {
        const path = join('docs', file!);
        found++;
        follows(path, id, source);
        if (heading !== undefined) follows(path, anchor(heading), source);
      }
    }
    expect(found).toBeGreaterThan(10);
  });

  it('the first page of the README takes a newcomer from nothing to the first ticket', () => {
    const first = read('README.md').split(/^## Status$/m)[0]!;
    for (const part of ['Node 22', 'gh auth login', 'API key', 'subscription', 'zforge setup', 'merge', 'dist/zforge-member.mjs', 'zforge check', 'zforge settings', 'zforge update']) {
      expect(first, part).toContain(part);
    }
  });

  it('newcomer 3, 12 and 13: the way that works today comes first and whole, and the words are explained', () => {
    const first = read('README.md').split(/^## Status$/m)[0]!;
    const at = (part: string): number => first.indexOf(part);
    // One line installs a release that exists: change this version when a new one is published, not before.
    const PUBLISHED = '2.0.0';
    const install = /^npm install -g https:\/\/github\.com\/iAveshh\/zenith-forge\/releases\/download\/v(\d+\.\d+\.\d+)\/zenith-forge-(\d+\.\d+\.\d+)\.tgz$/m.exec(first);
    expect(install).not.toBeNull();
    expect([install![1], install![2]]).toEqual([PUBLISHED, PUBLISHED]);
    expect(at(install![0])).toBeLessThan(at('npm run bundle'));
    expect(at(install![0])).toBeLessThan(at('\nzforge setup\n'));
    expect(first).not.toContain('asks once');
    expect(first).toContain('the spec (what will be built), the plan (how)');
  });
});
