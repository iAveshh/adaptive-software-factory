// Which verdict a reviewer's answer holds: without one it is no answer, and a STOP wins wherever its line is.
import { describe, expect, it } from 'vitest';
import { verdictOf } from '../src/checkpoints/answers.js';

describe('verdictOf', () => {
  it.each([
    'STOP. bad', 'stop', 'Stop.', 'Stop: it deletes data', '## Review\n\nSTOP\nbad', '## Review\r\n\r\nSTOP\r\nbad', 'I looked at the change.\n\n**STOP**: data loss',
    '**Verdict:** STOP', 'Verdict: **STOP**', 'Final verdict: STOP', 'My verdict is STOP', 'Verdict - stop', '**Overall:** STOP', '# Verdict\n\nSTOP', '1. STOP', '2) STOP',
    '- [x] STOP', '> STOP', '| STOP | data loss |', '🛑 STOP', '⛔️ **STOP**', '[STOP] x', '"STOP"', '(STOP)', '`STOP`',
    'APPROVE\nfine\n\nSTOP: one more thing', 'CONCERNS\nsmall\nSTOP\nbig', 'STOP\n\nAPPROVE',
  ])('%j is a STOP', (t) => expect(verdictOf(t)).toBe('stop'));

  it.each([
    ['APPROVE', 'approve'], ['**APPROVE**\nfine', 'approve'], ['Verdict: approve', 'approve'], ['approve.', 'approve'], ['CONCERNS: tests are thin', 'concerns'], ['## Verdict\n\nCONCERNS', 'concerns'],
    ['APPROVE\nDo not stop the server while it migrates.', 'approve'], ['APPROVE\nStop using X in the loop.', 'approve'], ['APPROVE\nstop words are filtered', 'approve'],
    ['APPROVE\nThe non-STOP path is tested.', 'approve'], ['APPROVE\nSTOP_DOCS is unused.', 'approve'],
    ['APPROVE\nStop, then restart the server.', 'approve'],
  ])('%j is %s', (t, v) => expect(verdictOf(t)).toBe(v));

  it.each(['API Error: 529 overloaded', 'API Error: 500 overloaded', 'OK, sure.', 'Do not stop the server.', 'stop words are filtered', 'Stop using X.', 'I would approve of this.', 'Note: concerns about style are listed below', ''])(
    '%j holds no verdict', (t) => expect(verdictOf(t)).toBeNull());
});
