import { describe, expect, it } from 'vitest';
import { changeSource, isJiraChange, issueNumberOf } from '../src/change-id.js';

describe('changeSource', () => {
  it('reads an issue id', () => {
    expect(changeSource('issue-7')).toEqual({ kind: 'issue', number: 7 });
    expect(changeSource('issue-7', 'ABC')).toEqual({ kind: 'issue', number: 7 });
    expect(issueNumberOf('issue-123')).toBe(123);
  });
  it('reads a Jira key of the configured project only', () => {
    expect(changeSource('ABC-12', 'ABC')).toEqual({ kind: 'jira', key: 'ABC-12' });
    expect(isJiraChange('ABC-9999999999', 'ABC')).toBe(true);
    for (const id of ['ABC-0', 'ABC-01', 'abc-12', 'XYZ-12', 'ABC-12x', 'ABC-', 'ABC-12345678901', 'AB-12']) expect(isJiraChange(id, 'ABC')).toBe(false);
    expect(changeSource('ABC-12')).toEqual({ kind: 'other' });
  });
  it('leaves other ids alone', () => {
    for (const id of ['issue-0', 'issue-07', 'hotfix-1', 'k2', 'ISSUE-3']) {
      expect(changeSource(id, 'ABC').kind).toBe('other');
      expect(issueNumberOf(id)).toBeNull();
    }
  });
});
