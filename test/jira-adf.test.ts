import { describe, expect, it } from 'vitest';
import { adfToText } from '../src/jira/adf.js';

const doc = (...content: unknown[]) => ({ type: 'doc', version: 1, content });
const p = (...content: unknown[]) => ({ type: 'paragraph', content });
const t = (text: string, marks?: unknown[]) => ({ type: 'text', text, ...(marks ? { marks } : {}) });
const h = (level: number, text: string) => ({ type: 'heading', attrs: { level }, content: [t(text)] });

describe('adfToText', () => {
  it('turns headings into ## sections, keeps paragraphs apart', () => {
    expect(adfToText(doc(h(2, 'Problem'), p(t('Sizes over 1 TB show in GB.')), h(1, 'Desired outcome'), p(t('Show TB.')), h(4, 'Detail'))))
      .toBe('## Problem\n\nSizes over 1 TB show in GB.\n\n## Desired outcome\n\nShow TB.\n\n### Detail');
  });

  it('lists, nested lists, task lists, code, quotes and panels', () => {
    const li = (...c: unknown[]) => ({ type: 'listItem', content: c });
    const out = adfToText(doc(
      { type: 'bulletList', content: [li(p(t('one'))), li(p(t('two')), { type: 'orderedList', content: [li(p(t('a'))), li(p(t('b')))] })] },
      { type: 'taskList', content: [{ type: 'taskItem', attrs: { state: 'DONE' }, content: [t('done')] }, { type: 'taskItem', attrs: { state: 'TODO' }, content: [t('todo')] }] },
      { type: 'codeBlock', attrs: { language: 'ts' }, content: [t('const x = 1;')] },
      { type: 'panel', attrs: { panelType: 'info' }, content: [p(t('note'))] },
    ));
    expect(out).toBe('- one\n- two\n  1. a\n  2. b\n\n- [x] done\n- [ ] todo\n\n```ts\nconst x = 1;\n```\n\n> note');
  });

  it('tables become pipe rows with pipes escaped', () => {
    const cell = (s: string) => ({ type: 'tableCell', content: [p(t(s))] });
    expect(adfToText(doc({ type: 'table', content: [{ type: 'tableRow', content: [cell('a|b'), cell('c')] }] }))).toBe('| a\\|b | c |');
  });

  it('mentions and links are inert text', () => {
    const out = adfToText(doc(p({ type: 'mention', attrs: { id: '5b10', text: '@Ana' } }, t(' see '), t('docs', [{ type: 'link', attrs: { href: 'https://x.example/d' } }]))));
    expect(out).toBe('@\u200bAna see docs (https://x.example/d)');
    expect(out).not.toMatch(/@Ana/);
  });

  it('unknown nodes are named, media too; bad input never throws', () => {
    expect(adfToText(doc({ type: 'mediaSingle', content: [{ type: 'media' }] }, { type: 'extension<script>' }))).toBe('[unsupported: mediaSingle]\n\n[unsupported: extensionscript]');
    for (const bad of [42, [], { type: 'paragraph' }, { type: 'doc', content: 'x' }]) expect(() => adfToText(bad)).not.toThrow();
    expect(adfToText({ type: 'paragraph' })).toBe('[unsupported: document]');
    expect(adfToText(null)).toBe('');
    expect(adfToText('plain v2 text')).toBe('plain v2 text');
  });

  it('1,000 levels of nesting do not overflow', () => {
    let n: unknown = p(t('deep'));
    for (let i = 0; i < 1000; i++) n = { type: 'blockquote', content: [n] };
    const out = adfToText(doc(n));
    expect(out).toContain('[unsupported: too deep]');
  });

  it('strips control characters', () => {
    expect(adfToText(doc(p(t('a\u0000b\u001bc'))))).toBe('abc');
  });
});
