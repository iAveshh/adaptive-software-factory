import { describe, it, expect } from 'vitest';
import { checkDocument, hasJiraId, criteriaCount, docOpts, missingCriteria, specTitle, SPEC_HEADINGS, PR_HEADINGS } from '../src/evidence/document.js';
import { GOOD_PR, GOOD_SPEC } from './helpers/docs.js';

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
  it('pr.md: Project template is optional, last and may say None', () => {
    const tail = (body: string): string => `${goodPr}\n## Project template\n\n${body}\n`;
    expect(checkDocument('pr', tail('### Checklist\n\n- [x] Tests added'))).toEqual([]);
    expect(checkDocument('pr', tail('None'))).toEqual([]);
    expect(PR_HEADINGS).not.toContain('Project template');
    const before = goodPr.replace('## Out of scope', '## Project template\n\nNone\n\n## Out of scope');
    expect(checkDocument('pr', before)).toEqual(['section out of order: Project template']);
    const first = goodPr.replace('## Why', '## Project template\n\nNone\n\n## Why');
    expect(checkDocument('pr', first)).toEqual(['section out of order: Project template']);
    expect(checkDocument('pr', `${tail('None')}\n## Project template\n\nNone\n`)).toContain('section out of order: Project template');
    expect(checkDocument('spec', `${goodSpec}\n## Project template\n\nNone\n`)).toContain('unknown section: Project template');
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

describe('acceptance criteria and their lines in pr.md (docStandard 2)', () => {
  const spec = (criteria: string): string => GOOD_SPEC.replace('## Acceptance criteria\nThe thing works.\n', `## Acceptance criteria\n${criteria}\n`);
  const pr = (verified: string, extra = ''): string => GOOD_PR.replace('## How verified\nThe tests pass.\n', `## How verified\n${verified}\n`).replace('## Why\n', `## Why\n${extra}`);
  const three = spec('- The thing works.\n- It is fast.\n  - nested detail, not counted\n- [ ] It is logged.');

  it('criteriaCount counts the top-level list items only', () => {
    expect(criteriaCount(three)).toBe(3);
    expect(criteriaCount(spec('1. one\n2. two'))).toBe(2);
  });
  it('criteriaCount is 0 for prose criteria and a missing section', () => {
    expect(criteriaCount(GOOD_SPEC)).toBe(0);
    expect(criteriaCount(spec('It works, and it is fast.\nAlso logged.'))).toBe(0);
    expect(criteriaCount('# Spec\n\n## Problem\nx\n')).toBe(0);
  });
  it('criteriaCount respects code fences', () => {
    expect(criteriaCount(spec('- one\n\n```\n- not a criterion\n- nor this\n```\n- two'))).toBe(2);
  });
  it('criteriaCount does not count a thematic break as a criterion', () => {
    expect(criteriaCount(spec('- one\n\n* * *\n\n- two\n- - -\n***\n---\n  _ _ _\n- three'))).toBe(3);
    expect(criteriaCount(spec('* * *\n- - -'))).toBe(0);
  });
  it('missingCriteria accepts a bold AC label: - **AC1**: ...', () => {
    expect(missingCriteria(three, pr('- **AC1**: test/a.test.ts - passed\n**AC2**: manual - passed\n- AC3: c - passed'))).toEqual([]);
    expect(missingCriteria(three, pr('- **AC10**: x\n- **AC2**: y\n- AC3: z'))).toEqual([1]);
  });
  it('missingCriteria: all present, none missing', () => {
    expect(missingCriteria(three, pr('- AC1: test/a.test.ts "works" - passed\n- AC2: manual check - passed\n* AC3 - not verified'))).toEqual([]);
    expect(missingCriteria(three, pr('AC1: a\n  - AC2: b\n+ AC3 c'))).toEqual([]);
  });
  it('missingCriteria names the missing numbers', () => {
    expect(missingCriteria(three, pr('- AC1: a - passed\n- AC3: c - passed'))).toEqual([2]);
    expect(missingCriteria(three, pr('The tests pass.'))).toEqual([1, 2, 3]);
  });
  it('AC10 does not satisfy AC1', () => {
    const many = spec(Array.from({ length: 10 }, (_, i) => `- criterion ${i + 1}`).join('\n'));
    const lines = Array.from({ length: 10 }, (_, i) => `- AC${i + 1}: t - passed`).filter((l) => !l.startsWith('- AC1:')).join('\n');
    expect(missingCriteria(many, pr(lines))).toEqual([1]);
  });
  it('lines outside "How verified" do not count, nor lines in a code fence', () => {
    expect(missingCriteria(three, pr('- AC1: a - passed\n- AC3: c - passed', '- AC2: claimed under Why\n'))).toEqual([2]);
    expect(missingCriteria(three, pr('- AC1: a - passed\n```\n- AC2: in a fence\n```\n- AC3: c - passed'))).toEqual([2]);
  });
  it('prose criteria ask for nothing', () => {
    expect(missingCriteria(GOOD_SPEC, GOOD_PR)).toEqual([]);
  });
});

describe('hasJiraId (the ticket text, before an agent runs)', () => {
  it('finds an id of the project as free text writes it', () => {
    for (const t of ['KAN-5', 'KAN-5: add', 'Fixes KAN-5.', '(KAN-12)', '**KAN-5**', 'https://x.atlassian.net/browse/KAN-5', '### Jira ticket\n\nKAN-5']) expect(hasJiraId(t, 'KAN'), t).toBe(true);
  });
  it('is lenient about underscores, a branch name and lower case, which the agent can read an id from', () => {
    for (const t of ['_KAN-5_', '__KAN-5__', 'KAN-5-add-login', 'feature/KAN-5-login', 'kan-5']) expect(hasJiraId(t, 'KAN'), t).toBe(true);
  });
  it('an id inside an HTML comment (an issue template) does not count', () => {
    for (const t of ['<!-- e.g. KAN-123 -->', '### Jira ticket\n<!--\ne.g. KAN-123\n-->\nnone']) expect(hasJiraId(t, 'KAN'), t).toBe(false);
    expect(hasJiraId('<!-- e.g. KAN-123 -->\nKAN-5\n<!-- end -->', 'KAN')).toBe(true);
  });
  it('the spec title stays strict', () => {
    for (const id of ['_ABC-5_', '__ABC-5__', 'ABC-5-add-login', 'feature/ABC-5-login', 'abc-5']) {
      expect(checkDocument('spec', goodSpec.replace(/^# .*$/m, `# Add a thing ${id}`), { jiraKey: 'ABC' }), id).toContain('spec title needs a Jira id like ABC-123');
    }
  });
  it('not another project, a placeholder, a part of a word or a number with a leading zero', () => {
    for (const t of ['', 'ABC-5', 'KAN-<number>', 'KAN-', 'KAN-0', 'KAN-05', 'XKAN-5', 'KAN-5x', 'the KAN board, 5']) expect(hasJiraId(t, 'KAN'), t).toBe(false);
  });
});
