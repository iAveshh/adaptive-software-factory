import { describe, it, expect } from 'vitest';
import { checkDocument, docOpts, specTitle, SPEC_HEADINGS, PR_HEADINGS } from '../src/evidence/document.js';
import { GOOD_SPEC } from './helpers/docs.js';

const build = (title: string, headings: readonly string[], bodies: Record<string, string> = {}): string =>
  `${title}\n\n` + headings.map((h) => `## ${h}\n\n${bodies[h] ?? 'Something real.'}\n`).join('\n');

const goodSpec = build('# Show TB sizes (issue-19, #19)', SPEC_HEADINGS);
const goodPr = build('# Show TB sizes', PR_HEADINGS);
const without = (doc: string, heading: string): string => doc.replace(new RegExp(`${heading}\\n\\n[^\\n]*\\n\\n?`), '');
const swap = (doc: string, a: string, b: string): string => doc.replace(a, '@@').replace(b, a).replace('@@', b);
const setBody = (doc: string, h: string, body: string): string => doc.replace(new RegExp(`(## ${h}\\n\\n)[^\\n]*`), `$1${body}`);
const titled = (title: string): string => goodSpec.replace(/^# [^\n]*/, title);

describe('checkDocument', () => {
  it('accepts a well-formed spec', () => {
    expect(checkDocument('spec', goodSpec)).toEqual([]);
  });
  it('names a missing and an out-of-order heading', () => {
    expect(checkDocument('spec', without(goodSpec, '## Alternatives'))).toContain('missing section: Alternatives');
    expect(checkDocument('spec', swap(goodSpec, '## Goals', '## Non-goals'))).toContain('section out of order: Non-goals');
  });
  it('treats filler as empty only in required sections', () => {
    expect(checkDocument('spec', setBody(goodSpec, 'Design', 'N/A.'))).toContain('empty section: Design');
    expect(checkDocument('spec', setBody(goodSpec, 'Design', ''))).toContain('empty section: Design');
    expect(checkDocument('spec', setBody(goodSpec, 'Design', '-'))).toContain('empty section: Design');
    expect(checkDocument('spec', setBody(goodSpec, 'Design', 'tbd'))).toContain('empty section: Design');
    expect(checkDocument('spec', setBody(goodSpec, 'Open questions', 'None'))).toEqual([]);
    expect(checkDocument('spec', setBody(goodSpec, 'Assumptions', 'None.'))).toEqual([]);
  });
  it('refuses an unknown ## heading and allows ### subheadings', () => {
    expect(checkDocument('spec', goodSpec + '\n## Extras\n\nx\n')).toContain('unknown section: Extras');
    expect(checkDocument('spec', setBody(goodSpec, 'Design', '### Detail\n\ntext'))).toEqual([]);
  });
  it('reports a missing title line', () => {
    expect(checkDocument('spec', goodSpec.replace(/^# [^\n]*\n/, ''))).toContain('missing title line');
    expect(checkDocument('pr', goodPr.replace(/^# [^\n]*\n/, ''))).toContain('missing title line');
  });
  it('pr.md: same rules with PR_HEADINGS; Out of scope may be None', () => {
    expect(checkDocument('pr', goodPr)).toEqual([]);
    expect(checkDocument('pr', setBody(goodPr, 'Out of scope', 'None'))).toEqual([]);
    expect(checkDocument('pr', setBody(goodPr, 'Why', 'None'))).toContain('empty section: Why');
    expect(checkDocument('pr', without(goodPr, '## How verified'))).toContain('missing section: How verified');
    expect(checkDocument('pr', goodSpec)).toContain('unknown section: Problem');
  });
  it('with a Jira key the spec title must carry a valid id', () => {
    expect(checkDocument('spec', goodSpec, { jiraKey: 'ABC' })).toContain('spec title needs a Jira id like ABC-123');
    expect(checkDocument('spec', titled('# Show TB sizes (issue-19, #19, ABC-42)'), { jiraKey: 'ABC' })).toEqual([]);
    expect(checkDocument('spec', titled('# Show TB sizes (issue-19, ABC-0)'), { jiraKey: 'ABC' })).not.toEqual([]);
    expect(checkDocument('spec', titled('# Show TB sizes (issue-19, XABC-4)'), { jiraKey: 'ABC' })).not.toEqual([]);
    expect(checkDocument('pr', goodPr, { jiraKey: 'ABC' })).toEqual([]);
  });
});

describe('specTitle', () => {
  it('splits the title and the Jira id', () => {
    expect(specTitle(titled('# Show TB sizes (issue-19, #19, ABC-42)'))).toEqual({ title: 'Show TB sizes (issue-19, #19, ABC-42)', jiraId: 'ABC-42' });
    expect(specTitle(goodSpec)?.jiraId).toBeNull();
    expect(specTitle('no title\n')).toBeNull();
  });
});

describe('checkDocument: markdown details', () => {
  it('reads CRLF line endings', () => {
    expect(checkDocument('spec', goodSpec.replace(/\n/g, '\r\n'))).toEqual([]);
  });
  it('ignores a ## line inside a fenced block (also a longer fence)', () => {
    const fenced = setBody(goodSpec, 'Design', '```\n## Bogus\n```');
    expect(checkDocument('spec', fenced)).toEqual([]);
    const long = setBody(goodSpec, 'Design', '````\n```\n## Bogus\n```\n````');
    expect(checkDocument('spec', long)).toEqual([]);
    const tilde = setBody(goodSpec, 'Design', '~~~\n```\n## Bogus\n~~~');
    expect(checkDocument('spec', tilde)).toEqual([]);
  });
  it('reports a duplicate heading', () => {
    expect(checkDocument('spec', goodSpec + '\n## Goals\n\nAgain.\n')).toContain('section out of order: Goals');
  });
  it('accepts a heading indented by up to 3 spaces, not 4', () => {
    expect(checkDocument('spec', goodSpec.replace('## Goals', '   ## Goals'))).toEqual([]);
    expect(checkDocument('spec', goodSpec.replace('## Goals', '    ## Goals'))).toContain('missing section: Goals');
  });
  it('treats _No response_ and ellipses as empty', () => {
    for (const f of ['_No response_', '...', '…', '. . .']) expect(checkDocument('spec', setBody(goodSpec, 'Design', f)), f).toContain('empty section: Design');
    expect(checkDocument('spec', setBody(goodSpec, 'Assumptions', '_No response_'))).toEqual([]);
  });
});

describe('a Jira change (its id is a Jira key)', () => {
  const titled = (t: string) => GOOD_SPEC.replace('# Add a thing', t);
  it('the spec title carries exactly the change id', () => {
    expect(docOpts('ABC', 'ABC-12', true)).toEqual({ jiraKey: 'ABC', jiraId: 'ABC-12' });
    expect(docOpts('ABC', 'ABC-12')).toEqual({ jiraKey: 'ABC' });
    expect(docOpts('ABC', 'issue-3')).toEqual({ jiraKey: 'ABC' });
    expect(docOpts(undefined, 'ABC-12')).toEqual({});
    expect(checkDocument('spec', titled('# Add a thing (ABC-12)'), docOpts('ABC', 'ABC-12', true))).toEqual([]);
    expect(checkDocument('spec', titled('# Add a thing (ABC-7)'), docOpts('ABC', 'ABC-12', true))).toContain('spec title must carry the Jira id of this change, ABC-12, and no other');
    expect(checkDocument('spec', titled('# Add a thing (ABC-12, ABC-7)'), docOpts('ABC', 'ABC-12', true))).not.toEqual([]);
    expect(checkDocument('spec', titled('# Add a thing'), docOpts('ABC', 'ABC-12', true))).toContain('spec title needs a Jira id like ABC-123');
  });
});
