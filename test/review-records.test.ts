import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../src/cli/main.js';
import { noProgress, validateFindings, type Finding } from '../src/review/findings.js';
import { nextRecord, parseReviewRecord, readDecisions, readReplies, readReviewRecord, reviewerOwed, startBlocked, type ReviewRecord } from '../src/review/records.js';
import { aiReviewFacts, aiReviewFactsOf } from '../src/gates/facts.js';
import { nextStage } from '../src/gates/gates.js';
import { codeSig, type Git } from '../src/local/trusted-facts.js';

const ID = 'issue-7';
const SIG1 = 'a'.repeat(64);
const SIG2 = 'b'.repeat(64);
const SIG3 = 'c'.repeat(64);
const DIFF = [
  'diff --git a/src/a.ts b/src/a.ts',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -10,2 +10,4 @@',
  ' x',
  '+y',
  '+z',
  ' w',
  '',
].join('\n');
const finding = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'h1', severity: 'high', file: 'src/a.ts', line: 11, title: 'Null dereference', body: 'b', ...over,
});

let base: string;
let ev: string;
let cfg: string;
let n = 0;

function file(name: string, content: unknown): string {
  const p = join(base, 'in', `${n++}-${name}`);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content));
  return p;
}
const common = (): string[] => ['--change', ID, '--evidence-dir', ev, '--config', cfg];
async function record(findings: unknown, code = SIG1, e2e: unknown = { passed: 2, failed: 0 },
  o: { diff?: string; changed?: string; log?: string; flags?: string[] } = {}): Promise<number> {
  return main(['review', 'record', ...common(), '--findings', file('findings.json', findings), '--e2e', file('e2e.json', e2e),
    '--diff', file('diff', o.diff ?? DIFF), '--changed-files', file('changed', o.changed ?? 'src/a.ts\nsrc/b.ts\n'), '--code', code,
    ...(o.log === undefined ? [] : ['--e2e-log', file('log.jsonl', o.log)]), ...(o.flags ?? [])]);
}
// The facts of a round, as the trusted shell gives them (A2): the four zforge findings are never read from the reviewer's file.
const facts = (started: 'yes' | 'no', start?: unknown): string[] =>
  ['--reviewer-changed-files', 'no', '--app-started', started, ...(start === undefined ? [] : ['--start-findings', file('start.json', start)])];
const rec = (): ReviewRecord => readReviewRecord(join(ev, ID))!;
const readJson = (name: string): Record<string, unknown> => JSON.parse(readFileSync(join(ev, ID, name), 'utf8')) as Record<string, unknown>;

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), 'review-records-'));
  ev = join(base, 'zforge-evidence');
  cfg = join(base, 'zforge.yaml');
  writeFileSync(cfg, 'client: c\nharness: claude-code\nstack: { language: ts, testCommand: npm test }\ncodeHost: { kind: github, defaultBranch: main }\ndeploy: { adapter: command, command: echo, environment: staging }\naiReview: { enabled: true, depth: thorough }\n');
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  expect(await main(['evidence', 'init', ...common(), '--tier', 'low'])).toBe(0);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(base, { recursive: true, force: true });
});

const E2E_CFG = (extra: string): string =>
  `client: c\nharness: claude-code\nstack: { language: ts, testCommand: npm test }\ncodeHost: { kind: github, defaultBranch: main }\ndeploy: { adapter: command, command: echo, environment: staging }\naiReview: { enabled: true, depth: thorough, e2e: { ${extra} } }\n`;

const LOG1 = '{"kind":"http","method":"GET","path":"/health","status":200,"time":"t"}\n';
describe('configured e2e that ran nothing', () => {
  const USE = "start: 'node s.js', ready: 'http://localhost:1/', use: [api]";
  const none = () => rec().findings.concat(rec().bodyOnly).filter((f) => f.id === 'e2e-none-ran');
  it('an empty trusted log with e2e.use set adds one open high finding, even when the agent wrote passed 1; not green', async () => {
    writeFileSync(cfg, E2E_CFG(USE));
    expect(await record([], SIG1, { passed: 1, failed: 0 }, { log: '' })).toBe(0);
    expect(none()).toHaveLength(1);
    expect(none()[0]).toMatchObject({ severity: 'high', title: 'No end-to-end check ran', status: 'open' });
    expect(none()[0]!.body).toContain('use: api');
    expect(none()[0]!.body).toContain('no request reached the app and no e2e command ran');
    expect(none()[0]!.body).toContain('zforge:ai-review-override');
    expect(rec().e2e).toEqual({ passed: 1, failed: 0 });
    expect(rec().green).toBe(false);
    expect(rec().history[0]!.serious).toHaveLength(1);
  });
  it('no log at all counts as an empty one', async () => {
    writeFileSync(cfg, E2E_CFG(USE));
    expect(await record([], SIG1, { passed: 1, failed: 0 })).toBe(0);
    expect(none()).toHaveLength(1);
  });
  it('one log line adds no such finding, even when the agent wrote 0/0', async () => {
    writeFileSync(cfg, E2E_CFG(USE));
    expect(await record([], SIG1, { passed: 0, failed: 0 }, { log: LOG1 })).toBe(0);
    expect(none()).toHaveLength(0);
    expect(rec().green).toBe(true);
  });
  it('a log line of the e2e command run (trusted step) counts', async () => {
    writeFileSync(cfg, E2E_CFG("command: 'npm run e2e'"));
    expect(await record([], SIG1, { passed: 0, failed: 0 }, { log: '{"kind":"command","exit":1,"time":"t"}\n' })).toBe(0);
    expect(none()).toHaveLength(0);
  });
  it('an agent-written finding with that id cannot replace it; with e2e.command only and no log it is added', async () => {
    writeFileSync(cfg, E2E_CFG("command: 'npm run e2e'"));
    expect(await record([finding({ id: 'e2e-none-ran', severity: 'low', file: 'PR description', line: undefined, title: 'x' })], SIG1, { passed: 0, failed: 0 }, { log: '' })).toBe(0);
    expect(none()).toHaveLength(1);
    expect(none()[0]!.severity).toBe('high');
  });
  it('the command text in the body is cleaned (mentions, closing keywords)', async () => {
    writeFileSync(cfg, E2E_CFG("command: 'run @bob closes #12'"));
    expect(await record([], SIG1, { passed: 0, failed: 0 }, { log: '' })).toBe(0);
    expect(none()[0]!.body).not.toContain('@bob');
    expect(none()[0]!.body).not.toContain('closes #12');
  });
  it('a later round with a log line fixes an earlier one', async () => {
    writeFileSync(cfg, E2E_CFG(USE));
    expect(await record([], SIG1, { passed: 0, failed: 0 }, { log: '' })).toBe(0);
    expect(rec().green).toBe(false);
    expect(await record([], SIG1, { passed: 0, failed: 0 }, { log: LOG1 })).toBe(0);
    expect(none()[0]!.status).toBe('fixed');
    expect(rec().green).toBe(true);
  });
  it('the same open finding on unchanged code makes noProgress() pause', async () => {
    writeFileSync(cfg, E2E_CFG(USE));
    await record([], SIG1, { passed: 0, failed: 0 }, { log: '' });
    await record([], SIG1, { passed: 0, failed: 0 }, { log: '' });
    const h = rec().history;
    expect(h[0]!.serious).toEqual(h[1]!.serious);
    expect(h[1]!.serious).toHaveLength(1);
    expect(noProgress(h)).toBe(true);
  });
  it('the app not starting is its own finding: no second one', async () => {
    writeFileSync(cfg, E2E_CFG(USE));
    expect(await record([], SIG1, { passed: 0, failed: 0 }, { log: '', flags: facts('no', [{ id: 'e2e-app-start', body: 'b' }]) })).toBe(0);
    expect(none()).toHaveLength(0);
    expect(rec().findings.concat(rec().bodyOnly).map((x) => x.id)).toEqual(['e2e-app-start']);
  });
  it('the port being in use is its own finding: no second one', async () => {
    writeFileSync(cfg, E2E_CFG(USE));
    expect(await record([], SIG1, { passed: 0, failed: 0 }, { log: '', flags: facts('no', [{ id: 'e2e-port-in-use', body: 'b' }]) })).toBe(0);
    expect(none()).toHaveLength(0);
    expect(rec().findings.concat(rec().bodyOnly).map((x) => x.id)).toEqual(['e2e-port-in-use']);
  });
  it('a hold id the reviewer wrote as a decision or a low does not suppress it; zforge\'s own high does (F1)', async () => {
    writeFileSync(cfg, E2E_CFG(USE));
    for (const id of ['e2e-app-start', 'e2e-port-in-use', 'e2e-install-failed']) {
      for (const severity of ['decision', 'low']) {
        expect(await record([finding({ id, severity, file: 'PR description', line: undefined, title: 'Keep the old name?' })], SIG1, { passed: 0, failed: 0 }, { log: '', flags: facts('yes') })).toBe(0);
        expect(none().map((f) => f.status), `${id} ${severity}`).toEqual(['open']);
        rmSync(join(ev, ID, 'ai-review.json'));
      }
    }
    expect(await record([], SIG1, { passed: 0, failed: 0 }, { log: '', flags: facts('no', [{ id: 'e2e-install-failed', body: 'b' }]) })).toBe(0);
    expect(none()).toHaveLength(0);
  });
  it('no e2e configured and an empty log is green as before', async () => {
    expect(await record([], SIG1, { passed: 0, failed: 0 }, { log: '' })).toBe(0);
    expect(none()).toHaveLength(0);
    expect(rec().green).toBe(true);
  });
});

describe('reserved review records', () => {
  it.each(['ai-review.json', 'ai-review-replies.json', 'ai-review-decisions.json', 'ai-review-posted.json', 'AI-Review.json'])('evidence write refuses %s', async (name) => {
    expect(await main(['evidence', 'write', ...common(), '--name', name, '--from', file('x.json', '{}')])).toBe(1);
  });
  it('agent-written review files stay writable', async () => {
    for (const name of ['review-findings.json', 'review-e2e.md', 'review-replies-input.json', 'review-e2e-1.png']) {
      expect(await main(['evidence', 'write', ...common(), '--name', name, '--from', file('x', 'x')])).toBe(0);
    }
  });
});

describe('zforge review record', () => {
  it('writes round 1 with green computed, not taken from the findings file', async () => {
    expect(await record({ green: true, findings: [finding({ status: 'fixed' })] })).toBe(0);
    const r = rec();
    expect(r).toMatchObject({ round: 1, codeSig: SIG1, depth: 'thorough', restarts: 0, green: false, e2e: { passed: 2, failed: 0 } });
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ id: 'h1', line: 11, status: 'open' });
    expect(r.history).toHaveLength(1);
    expect(r.history[0]).toMatchObject({ round: 1, codeSig: SIG1, open: ['src/a.ts\u0000Null dereference'], serious: ['src/a.ts\u0000Null dereference'] });
    expect(r.history[0]!.counts).toEqual({ high: 1, medium: 0, low: 0, decision: 0 });
    expect(readJson('ai-review.json')).not.toHaveProperty('claims');
  });

  it('a second record gives round 2 with history length 2; a carried finding may be marked fixed', async () => {
    expect(await record([finding()])).toBe(0);
    expect(await record([finding({ status: 'fixed' })], SIG2)).toBe(0);
    const r = rec();
    expect(r.round).toBe(2);
    expect(r.history.map((h) => [h.round, h.codeSig])).toEqual([[1, SIG1], [2, SIG2]]);
    expect(r.findings[0]!.status).toBe('fixed');
    expect(r.green).toBe(true);
  });

  it('fixed on a high counts only for changed code: the same CODE SIG keeps it open (probe P3)', async () => {
    expect(await record([finding()])).toBe(0);
    expect(await record([finding({ status: 'fixed' })])).toBe(0);
    expect(rec().findings[0]!.status).toBe('open');
    expect(rec().green).toBe(false);
    expect(await record([finding({ status: 'fixed' })], SIG2)).toBe(0);
    expect(rec().findings[0]!.status).toBe('fixed');
    expect(rec().green).toBe(true);
  });

  it('a new open finding with the file, title and line of a carried fixed one is kept, in either order (F2, probe S8)', async () => {
    expect(await record([finding()])).toBe(0);
    // A carried id is never merged: h1's claim is read and the new h2 is kept.
    expect(await record([finding({ status: 'fixed' }), finding({ id: 'h2' })], SIG2)).toBe(0);
    expect(rec().findings.map((x) => [x.id, x.status])).toEqual([['h1', 'fixed'], ['h2', 'open']]);
    expect(rec().green).toBe(false);
    expect('dropped' in rec()).toBe(false);
    rmSync(join(ev, ID, 'ai-review.json'));
    expect(await record([finding()])).toBe(0);
    expect(await record([finding({ id: 'h2' }), finding({ status: 'fixed' })], SIG2)).toBe(0);
    expect(rec().findings.map((x) => [x.id, x.status])).toEqual([['h2', 'open'], ['h1', 'fixed']]);
    expect(rec().green).toBe(false);
    // Both are now carried: on new code the reviewer can close both (neither is merged away and carried open again).
    expect(await record([finding({ status: 'fixed' }), finding({ id: 'h2', status: 'fixed' })], SIG3)).toBe(0);
    expect(rec().findings.map((x) => [x.id, x.status]).sort()).toEqual([['h1', 'fixed'], ['h2', 'fixed']]);
    expect(rec().green).toBe(true);
  });

  it('a carried id sent with an empty or invalid title is not dropped: its title is held from the record (S9)', async () => {
    expect(await record([finding()])).toBe(0);
    for (const title of ['', '   ', null, 7, undefined]) {
      expect(await record([finding({ title, status: 'fixed' })], title === '' ? SIG2 : SIG3)).toBe(0);
      expect('dropped' in rec(), String(title)).toBe(false);
      expect(rec().findings.map((x) => [x.id, x.title]), String(title)).toEqual([['h1', 'Null dereference']]);
    }
    expect(rec().findings[0]!.status).toBe('fixed');
    expect(await record([finding({ id: 'n1', title: '' })], SIG3)).toBe(0);
    expect(rec().dropped).toBe(1);
  });

  it('a carried medium re-sent as a decision becomes a decision (allowed today, a known limit: F7)', async () => {
    expect(await record([finding({ id: 'm1', severity: 'medium', title: 'M' })])).toBe(0);
    expect(await record([finding({ id: 'm1', severity: 'decision', title: 'M' })])).toBe(0);
    expect(rec().findings.map((x) => [x.id, x.severity, x.status])).toEqual([['m1', 'decision', 'open']]);
    expect(rec().green).toBe(false);
    expect(await main(['review', 'decisions', ...common(), '--from', file('decisions.json', { m1: { login: 'owner', at: '2026-12-16T10:00:00Z', text: 'Fine' } })])).toBe(0);
    expect(await record([finding({ id: 'm1', severity: 'decision', title: 'M' })])).toBe(0);
    expect(rec().green).toBe(true);
  });

  it('a previous finding left out of the next round is carried forward unchanged (silence is never green)', async () => {
    expect(await record([finding()])).toBe(0);
    expect(await record([], SIG2)).toBe(0);
    let r = rec();
    expect(r.round).toBe(2);
    expect(r.findings.map((x) => [x.id, x.status])).toEqual([['h1', 'open']]);
    expect(r.green).toBe(false);
    expect(r.history[1]!.serious).toEqual(['src/a.ts\u0000Null dereference']);
    expect(await record([finding({ status: 'fixed' }), finding({ id: 'b1', severity: 'low', line: 99, title: 'Body' })], SIG3)).toBe(0);
    expect(await record([finding({ id: 'b1', severity: 'low', line: 99, title: 'Body', status: 'fixed' })], SIG3)).toBe(0);
    r = rec();
    expect(r.findings.map((x) => [x.id, x.status])).toEqual([['h1', 'fixed']]);
    expect(r.bodyOnly.map((x) => [x.id, x.status])).toEqual([['b1', 'fixed']]);
    expect(r.green).toBe(true);
  });

  it('a carried finding is re-checked against the current diff: a line outside the hunks moves to the body', async () => {
    expect(await record([finding()])).toBe(0);
    const moved = DIFF.replace('@@ -10,2 +10,4 @@', '@@ -50,2 +50,4 @@');
    expect(await record([], SIG2, undefined, { diff: moved })).toBe(0);
    const r = rec();
    expect(r.findings).toEqual([]);
    expect(r.bodyOnly.map((x) => [x.id, x.status])).toEqual([['h1', 'open']]);
    expect('line' in r.bodyOnly[0]!).toBe(false);
    expect(r.green).toBe(false);
  });

  it('a carried low finding on a file the change no longer touches is fixed, and the round can be green', async () => {
    expect(await record([finding({ severity: 'low' })])).toBe(0);
    expect(await record([], SIG2, undefined, { diff: '', changed: 'src/b.ts\n' })).toBe(0);
    const r = rec();
    expect([...r.findings, ...r.bodyOnly].map((x) => [x.id, x.status])).toEqual([['h1', 'fixed']]);
    expect(r.green).toBe(true);
  });

  // A file the change added and then renamed drops out of the list of changed files with nothing to show for it.
  it('a high or medium left out on a file that left the list stays open, on the PR description, and names the path', async () => {
    for (const severity of ['high', 'medium']) {
      rmSync(join(ev, ID, 'ai-review.json'), { force: true });
      expect(await record([finding({ severity })])).toBe(0);
      expect(await record([], SIG2, undefined, { diff: '', changed: 'src/b.ts\n' })).toBe(0);
      let r = rec();
      expect([...r.findings, ...r.bodyOnly].map((x) => [x.id, x.status])).toEqual([['h1', 'open']]);
      expect(r.bodyOnly[0]).toMatchObject({ file: 'PR description', outside: true });
      expect('line' in r.bodyOnly[0]!).toBe(false);
      expect(r.bodyOnly[0]!.body).toMatch(/^On src\/a\.ts \(/);
      expect(r.green).toBe(false);
      // Carried again without growing; the reviewer can still say it is fixed once the code changed.
      const body = r.bodyOnly[0]!.body;
      expect(await record([], SIG2, undefined, { diff: '', changed: 'src/b.ts\n' })).toBe(0);
      expect(rec().bodyOnly[0]!.body).toBe(body);
      expect(await record([finding({ severity, status: 'fixed' })], SIG2, undefined, { diff: '', changed: 'src/b.ts\n' })).toBe(0);
      expect(rec().bodyOnly[0]!.status).toBe('open');
      expect(await record([finding({ severity, status: 'fixed' })], SIG3, undefined, { diff: '', changed: 'src/b.ts\n' })).toBe(0);
      r = rec();
      expect(r.bodyOnly[0]!.status).toBe('fixed');
      expect(r.green).toBe(true);
    }
  });

  it('a closed high on a file that left the list is left as it was', async () => {
    expect(await record([finding()])).toBe(0);
    expect(await record([finding({ status: 'fixed' })], SIG2)).toBe(0);
    expect(await record([], SIG3, undefined, { diff: '', changed: 'src/b.ts\n' })).toBe(0);
    expect([...rec().findings, ...rec().bodyOnly][0]).toMatchObject({ file: 'src/a.ts', status: 'fixed', body: finding().body });
  });

  it('a corrupt replies or decisions record is refused, not read as empty', async () => {
    expect(await record([finding()])).toBe(0);
    writeFileSync(join(ev, ID, 'ai-review-replies.json'), '[');
    expect(await record([finding()])).toBe(1);
    expect(await main(['review', 'replies', ...common(), '--from', file('r.json', {})])).toBe(1);
    writeFileSync(join(ev, ID, 'ai-review-replies.json'), '{}');
    writeFileSync(join(ev, ID, 'ai-review-decisions.json'), '{"d1": {"login": "x"}}');
    expect(await record([finding()])).toBe(1);
    expect(await main(['review', 'decisions', ...common(), '--from', file('d.json', {})])).toBe(1);
  });

  // GitHub's RUNNER_TEMP is neither the working directory nor the system temp directory.
  it('accepts input files from RUNNER_TEMP', async () => {
    const runnerTemp = join(base, 'runner');
    mkdirSync(runnerTemp);
    const inRunner = (name: string, content: string): string => {
      const p = join(runnerTemp, name);
      copyFileSync(file(name, content), p);
      return p;
    };
    const args = ['review', 'record', ...common(), '--findings', inRunner('f.json', '[]'), '--e2e', inRunner('e.json', '{"passed":0,"failed":0}'),
      '--diff', inRunner('d', DIFF), '--changed-files', inRunner('c', 'src/a.ts\n'), '--code', SIG1];
    vi.stubEnv('TMPDIR', join(base, 'elsewhere'));
    try {
      expect(await main(args)).toBe(1);
      vi.stubEnv('RUNNER_TEMP', runnerTemp);
      expect(await main(args)).toBe(0);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('a findings file with no findings list, or not JSON, is refused (never green)', async () => {
    expect(await record({ green: true })).toBe(1);
    expect(await record('not json')).toBe(1);
    expect(await record([], SIG1, { passed: 'x' })).toBe(1);
    expect(readReviewRecord(join(ev, ID))).toBeNull();
  });

  it('a corrupt existing record is refused rather than restarting at round 1', async () => {
    writeFileSync(join(ev, ID, 'ai-review.json'), '{"round":');
    expect(await record([finding()])).toBe(1);
  });

  it('refuses a --code that is not a CODE SIG', async () => {
    expect(await record([], 'abc')).toBe(2);
  });
});

describe('zforge review replies', () => {
  it('keeps replies to lows only; a high id is ignored; an accepted low then counts', async () => {
    expect(await record([finding(), finding({ id: 'l1', severity: 'low', title: 'Naming' })])).toBe(0);
    expect(await main(['review', 'replies', ...common(), '--from', file('replies.json', { h1: 'not a bug', l1: 'kept @someone on purpose' })])).toBe(0);
    const replies = readJson('ai-review-replies.json');
    expect(Object.keys(replies)).toEqual(['l1']);
    expect((replies['l1'] as { text: string }).text).not.toContain('@someone');
    expect(await record([finding({ status: 'fixed' }), finding({ id: 'l1', severity: 'low', title: 'Naming', status: 'accepted' })], SIG2)).toBe(0);
    expect(rec().green).toBe(true);
  });
});

describe('zforge review decisions', () => {
  it('records answers to decisions only, and an answered decision makes the round green', async () => {
    const d = finding({ id: 'd1', severity: 'decision', title: 'API shape' });
    expect(await record([d])).toBe(0);
    expect(rec().green).toBe(false);
    const answers = { d1: { login: 'owner', at: '2026-12-16T10:00:00Z', text: 'Keep it' }, h1: { login: 'owner', at: '2026-12-16T10:00:00Z', text: 'x' } };
    expect(await main(['review', 'decisions', ...common(), '--from', file('decisions.json', answers)])).toBe(0);
    expect(readJson('ai-review-decisions.json')).toEqual({ d1: { login: 'owner', at: '2026-12-16T10:00:00.000Z', text: 'Keep it', fingerprint: 'src/a.ts\u0000API shape' } });
    expect(await record([d], SIG2)).toBe(0);
    expect(rec().green).toBe(true);
    // A carried id keeps the title of its record, so a new title cannot turn it into a different decision.
    expect(await record([finding({ id: 'd1', severity: 'decision', title: 'Data format' })], SIG2)).toBe(0);
    expect(rec().findings[0]!.title).toBe('API shape');
    expect(rec().green).toBe(true);
  });
  it('a carried decision keeps the body that was posted, answered or not; a new question needs a new id (F8, audit 2 PO1)', async () => {
    expect(await record([finding({ id: 'd1', severity: 'decision', title: 'API shape', body: 'REST or RPC?' }), finding({ id: 'd2', severity: 'decision', title: 'Name', body: 'foo or bar?' })])).toBe(0);
    const answers = { d1: { login: 'owner', at: '2026-12-16T10:00:00Z', text: 'REST' } };
    expect(await main(['review', 'decisions', ...common(), '--from', file('decisions.json', answers)])).toBe(0);
    expect(await record([finding({ id: 'd1', severity: 'decision', title: 'API shape', body: 'Delete the database?' }), finding({ id: 'd2', severity: 'decision', title: 'Name', body: 'baz or qux?' })], SIG2)).toBe(0);
    const byId = new Map(rec().findings.map((x) => [x.id, x.body]));
    expect(byId.get('d1')).toBe('REST or RPC?');
    expect(byId.get('d2')).toBe('foo or bar?');
    // Raised to a high, it is no longer the decision that was answered: the new body is kept.
    expect(await record([finding({ id: 'd1', severity: 'high', title: 'API shape', body: 'Now a bug' })], SIG3)).toBe(0);
    expect(rec().findings.find((x) => x.id === 'd1')!.body).toBe('Now a bug');
  });
});

describe('nextRecord', () => {
  const ctx = { changedFiles: ['src/a.ts'], hunks: { 'src/a.ts': [[10, 13]] as [number, number][] } };
  it('carries restarts, appends history and leaves decisions out of the pause fingerprints', () => {
    const prev = { ...nextRecord(null, { codeSig: SIG1, at: 't1', depth: 'balanced', validated: validateFindings([], ctx), current: ctx, e2e: { passed: 0, failed: 0 }, answered: new Set() }), restarts: 2 };
    const validated = validateFindings([finding({ id: 'm1', severity: 'medium' }), finding({ id: 'd1', severity: 'decision', title: 'Q' }), finding({ id: 'l1', severity: 'low', title: 'L' })], ctx);
    const r = nextRecord(prev, { codeSig: SIG2, at: 't2', depth: 'balanced', validated, current: ctx, e2e: { passed: 1, failed: 1 }, answered: new Set(['d1']) });
    expect(r.round).toBe(2);
    expect(r.restarts).toBe(2);
    expect(r.history).toHaveLength(2);
    expect(r.history[1]!.open).toEqual(['src/a.ts\u0000Null dereference', 'src/a.ts\u0000L']);
    expect(r.history[1]!.serious).toEqual(['src/a.ts\u0000Null dereference']);
    expect(r.green).toBe(false);
    const allFixed: Finding[] = [...r.findings, ...r.bodyOnly].map((x) => ({ ...x, status: 'fixed' }));
    expect(nextRecord(r, { codeSig: SIG2, at: 't3', depth: 'balanced', validated: { findings: allFixed, bodyOnly: [], dropped: 0 }, current: ctx, e2e: { passed: 1, failed: 0 }, answered: new Set(['d1']) }).green).toBe(true);
    // Left out entirely, the open findings are carried: not green.
    expect(nextRecord(r, { codeSig: SIG2, at: 't3', depth: 'balanced', validated: { findings: [], bodyOnly: [], dropped: 0 }, current: ctx, e2e: { passed: 1, failed: 0 }, answered: new Set(['d1']) }).green).toBe(false);
  });
});

describe('nextRecord history', () => {
  it('holds each fingerprint once', () => {
    const ctx = { changedFiles: ['src/a.ts'], hunks: { 'src/a.ts': [[10, 13]] as [number, number][] } };
    const opts = { codeSig: SIG1, at: 't', depth: 'balanced' as const, current: ctx, e2e: { passed: 0, failed: 0 }, answered: new Set<string>() };
    const r1 = nextRecord(null, { ...opts, validated: validateFindings([finding()], ctx) });
    const r2 = nextRecord(r1, { ...opts, validated: validateFindings([finding({ id: 'h2' })], ctx) });
    expect([...r2.findings, ...r2.bodyOnly].map((x) => x.id).sort()).toEqual(['h1', 'h2']);
    expect(r2.history[1]!.open).toEqual(['src/a.ts\u0000Null dereference']);
    expect(r2.history[1]!.serious).toEqual(['src/a.ts\u0000Null dereference']);
  });
});

describe('CODE SIG', () => {
  it('is unchanged by the review records and screenshots, but not by other evidence', async () => {
    const dir = join(base, 'repo');
    mkdirSync(dir);
    const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@e.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@e.com' };
    const run = (args: string[]): string => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' });
    const git: Git = async (args) => run(args);
    const commit = (files: Record<string, string>): string => {
      for (const [p, t] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, p)), { recursive: true });
        writeFileSync(join(dir, p), t);
      }
      run(['add', '-A']);
      run(['commit', '-q', '-m', 'c']);
      return run(['rev-parse', 'HEAD']).trim();
    };
    run(['init', '-q', '-b', 'main']);
    const ev = `zforge-evidence/${ID}`;
    const c1 = commit({ 'src/a.ts': 'a' });
    const c2 = commit({
      [`${ev}/ai-review.json`]: '{}', [`${ev}/ai-review-replies.json`]: '{}', [`${ev}/ai-review-decisions.json`]: '{}',
      [`${ev}/review-findings.json`]: '[]', [`${ev}/review-e2e.md`]: 'e', [`${ev}/review-replies-input.json`]: '{}',
      [`${ev}/review-e2e-1.png`]: 'p', [`${ev}/review-e2e-0042.png`]: 'p',
    });
    expect(await codeSig(git, c2, ID)).toBe(await codeSig(git, c1, ID));
    for (const name of ['review-e2e-.png', 'review-e2e-1a.png', 'review-e2e-1.png.txt', 'ai-review.json.bak']) {
      const c = commit({ [`${ev}/${name}`]: 'x' });
      expect(await codeSig(git, c, ID), name).not.toBe(await codeSig(git, c1, ID));
      run(['rm', '-q', `${ev}/${name}`]);
      run(['commit', '-q', '-m', 'undo']);
    }
  });
});

describe('nextRecord outcome fields (M1)', () => {
  const ctx = { changedFiles: ['src/a.ts'], hunks: { 'src/a.ts': [[10, 13]] as [number, number][] } };
  const opts = (codeSig: string) => ({ codeSig, at: 't', depth: 'balanced' as const, current: ctx, e2e: { passed: 0, failed: 0 }, answered: new Set<string>() });
  const empty = { findings: [] as Finding[], bodyOnly: [] as Finding[], dropped: 0 };
  const byId = (r: ReviewRecord, id: string): Finding => [...r.findings, ...r.bodyOnly].find((x) => x.id === id)!;
  const low = { id: 'l1', severity: 'low', title: 'Naming' };

  it('stamps raisedRound, then closedRound and closedBy, keeps them while closed, and removes them on a reopen', () => {
    const r1 = nextRecord(null, { ...opts(SIG1), validated: validateFindings([finding(), finding(low)], ctx) });
    expect(byId(r1, 'h1')).toMatchObject({ raisedRound: 1, status: 'open' });
    expect('closedRound' in byId(r1, 'h1')).toBe(false);
    const v2 = validateFindings([finding({ status: 'fixed' }), finding({ ...low, status: 'accepted' })],
      { ...ctx, previous: [...r1.findings, ...r1.bodyOnly], replies: new Set(['l1']), codeChanged: true });
    const r2 = nextRecord(r1, { ...opts(SIG2), validated: v2 });
    expect(byId(r2, 'h1')).toMatchObject({ raisedRound: 1, closedRound: 2, closedBy: 'fix' });
    expect(byId(r2, 'l1')).toMatchObject({ raisedRound: 1, closedRound: 2, closedBy: 'reply' });
    const r3 = nextRecord(r2, { ...opts(SIG2), validated: empty });
    expect(byId(r3, 'h1')).toMatchObject({ raisedRound: 1, closedRound: 2, closedBy: 'fix', status: 'fixed' });
    const v4 = validateFindings([finding({ status: 'open' })], { ...ctx, previous: [...r3.findings, ...r3.bodyOnly] });
    const h = byId(nextRecord(r3, { ...opts(SIG2), validated: v4 }), 'h1');
    expect(h).toMatchObject({ raisedRound: 1, status: 'open' });
    expect('closedRound' in h || 'closedBy' in h).toBe(false);
  });
  it('closedBy is left-change when the file left the change, and trusted for a zforge-computed id', () => {
    const r1 = nextRecord(null, { ...opts(SIG1), validated: validateFindings([finding({ severity: 'low' })], ctx) });
    const r2 = nextRecord(r1, { ...opts(SIG2), current: { changedFiles: ['src/b.ts'], hunks: {} }, validated: empty });
    expect(byId(r2, 'h1')).toMatchObject({ status: 'fixed', raisedRound: 1, closedRound: 2, closedBy: 'left-change' });
    const t: Finding = { id: 'findings-dropped', severity: 'high', file: 'PR description', title: 'Findings from the reviewer could not be read', body: 'b', status: 'open' };
    const d1 = nextRecord(null, { ...opts(SIG1), validated: { ...empty, bodyOnly: [t] }, dropped: 1 });
    const d2 = nextRecord(d1, { ...opts(SIG1), validated: { ...empty, bodyOnly: [{ ...t, status: 'fixed' }] }, dropped: 0 });
    expect(d1.dropped).toBe(1);
    expect('dropped' in d2).toBe(false);
    expect(byId(d2, 'findings-dropped')).toMatchObject({ raisedRound: 1, closedRound: 2, closedBy: 'trusted' });
  });
  it('stores the criteria given, and none when not given', () => {
    const criteria = [{ criterion: 1, verdict: 'met' as const, evidence: 'e' }];
    expect(nextRecord(null, { ...opts(SIG1), validated: empty, criteria }).criteria).toEqual(criteria);
    expect('criteria' in nextRecord(null, { ...opts(SIG1), validated: empty })).toBe(false);
  });
});

describe('records written before this change (Review Focus 2)', () => {
  const old: ReviewRecord = {
    round: 1, codeSig: SIG1, at: '2026-12-17T10:00:00.000Z', depth: 'balanced', restarts: 0,
    findings: [{ id: 'h1', severity: 'high', file: 'src/a.ts', line: 11, title: 'Null dereference', body: 'b', status: 'open' }],
    bodyOnly: [], e2e: { passed: 0, failed: 0 }, green: false,
    history: [{ round: 1, codeSig: SIG1, at: '2026-12-17T10:00:00.000Z', open: ['src/a.ts\u0000Null dereference'], serious: ['src/a.ts\u0000Null dereference'], counts: { high: 1, medium: 0, low: 0, decision: 0 } }],
  };
  const ctx = { changedFiles: ['src/a.ts'], hunks: { 'src/a.ts': [[10, 13]] as [number, number][] } };
  it('still parse, unchanged', () => {
    expect(parseReviewRecord(JSON.parse(JSON.stringify(old)))).toEqual(old);
  });
  it('a finding carried from one gets no raisedRound, but gets closedRound and closedBy when it closes', () => {
    const r2 = nextRecord(old, { codeSig: SIG2, at: 't', depth: 'balanced', current: ctx, e2e: { passed: 0, failed: 0 }, answered: new Set(),
      validated: { findings: [{ ...old.findings[0]!, status: 'fixed' }], bodyOnly: [], dropped: 0 } });
    expect('raisedRound' in r2.findings[0]!).toBe(false);
    expect(r2.findings[0]).toMatchObject({ status: 'fixed', closedRound: 2, closedBy: 'fix' });
  });
  it('the new optional fields survive a write and a read; a wrong value makes the record unreadable', () => {
    const now = { ...old, dropped: 2, criteria: [{ criterion: 1, verdict: 'not-met', evidence: 'e' }],
      findings: [{ ...old.findings[0]!, evidence: 'src/a.ts:11', outside: true, raisedRound: 1, closedRound: 2, closedBy: 'left-change' }] };
    expect(parseReviewRecord(JSON.parse(JSON.stringify(now)))).toEqual(now);
    expect(parseReviewRecord({ ...old, criteria: [{ criterion: 1, verdict: 'passed', evidence: 'e' }] })).toBeNull();
    expect(parseReviewRecord({ ...old, findings: [{ ...old.findings[0]!, closedBy: 'agent' }] })).toBeNull();
  });
  it('suggestionAsText survives a write and a read; a non-boolean value makes the record unreadable', () => {
    const withFlag = (v: unknown) => ({ ...old, findings: [{ ...old.findings[0]!, suggestion: 'x', suggestionAsText: v }] });
    const ok = withFlag(true);
    expect(parseReviewRecord(JSON.parse(JSON.stringify(ok)))).toEqual(ok);
    for (const v of ['yes', 1, null, 'true']) expect(parseReviewRecord(withFlag(v))).toBeNull();
  });
});

describe('zforge review record: dropped findings fail closed (G1)', () => {
  const all = (): Finding[] => [...rec().findings, ...rec().bodyOnly];
  it('a high with "line": null is kept and the round is not green (probe P1)', async () => {
    expect(await record({ findings: [finding({ line: null })] })).toBe(0);
    expect(all().map((x) => [x.id, x.status])).toEqual([['h1', 'open']]);
    expect(rec().green).toBe(false);
    expect('dropped' in rec()).toBe(false);
  });
  it('a dropped entry adds findings-dropped and stores the count; a clean next round clears it', async () => {
    expect(await record([finding({ severity: 'critical' })])).toBe(0);
    expect(rec().dropped).toBe(1);
    expect(rec().green).toBe(false);
    expect(all().map((x) => [x.id, x.severity, x.status, x.title])).toEqual([['findings-dropped', 'high', 'open', 'Findings from the reviewer could not be read']]);
    expect(await record([])).toBe(0);
    expect(all().map((x) => [x.id, x.status, x.closedBy])).toEqual([['findings-dropped', 'fixed', 'trusted']]);
    expect('dropped' in rec()).toBe(false);
    expect(rec().green).toBe(true);
  });
  it('a reviewer that lists zforge-computed findings causes no findings-dropped (Review Focus 1)', async () => {
    writeFileSync(cfg, E2E_CFG("start: 'node s.js', ready: 'http://localhost:1/', use: [api]"));
    expect(await record([], SIG1, { passed: 0, failed: 0 }, { log: '' })).toBe(0);
    const copied = [finding({ id: 'e2e-none-ran', status: 'fixed' }), finding({ id: 'findings-dropped', status: 'fixed' }), finding({ id: 'criteria-unverified' })];
    expect(await record(copied, SIG1, { passed: 0, failed: 0 }, { log: LOG1 })).toBe(0);
    expect(all().map((x) => [x.id, x.status])).toEqual([['e2e-none-ran', 'fixed']]);
    expect('dropped' in rec()).toBe(false);
    expect(rec().green).toBe(true);
  });
  it('a reviewer that copies the still-open e2e-none-ran forward causes no findings-dropped (Review Focus 1)', async () => {
    writeFileSync(cfg, E2E_CFG("start: 'node s.js', ready: 'http://localhost:1/', use: [api]"));
    expect(await record([], SIG1, { passed: 0, failed: 0 }, { log: '' })).toBe(0);
    expect(await record([finding({ id: 'e2e-none-ran' })], SIG2, { passed: 0, failed: 0 }, { log: '' })).toBe(0);
    expect(all().map((x) => [x.id, x.status])).toEqual([['e2e-none-ran', 'open']]);
    expect('dropped' in rec()).toBe(false);
    const out = vi.mocked(process.stdout.write).mock.calls.map((c) => String(c[0])).join('');
    expect(out).toContain('round 2: not green (open: 1 high, 0 medium, 0 low, 0 decision; 0 dropped)');
  });
});

describe('zforge review record: acceptance criteria (G3)', () => {
  const SPEC3 = '# Spec\n\n## Acceptance criteria\n\n- One\n- Two\n- Three\n';
  const spec = (text = SPEC3): void => writeFileSync(join(ev, ID, 'spec.md'), text);
  const c = (criterion: number, verdict = 'met', evidence = 'src/a.ts:11 does it; test x passes') => ({ criterion, verdict, evidence, by: 'live', request: 'screenshot 1' });
  const stored = (criterion: number) => { const { request: _r, ...rest } = c(criterion); return rest; };
  // Every round of this block carries a load answer and the trusted log the proofs name.
  const rc: typeof record = (input, code, e2e, o) => record(Array.isArray(input) ? input : { ...(input as object), load: { needed: false, why: 'wording' } }, code, e2e,
    { log: `${JSON.stringify({ kind: 'screenshot', path: '/', n: 1 })}\n`, ...o });
  const all = (): Finding[] => [...rec().findings, ...rec().bodyOnly];
  it('an empty findings list with no criteria is not green when the spec lists criteria; nor is a bare array', async () => {
    spec();
    expect(await rc({ findings: [] })).toBe(0);
    expect(rec().green).toBe(false);
    expect(all().map((x) => [x.id, x.status])).toEqual([['criteria-unverified', 'open']]);
    expect(rec().criteria).toEqual([1, 2, 3].map((n) => ({ criterion: n, verdict: 'unverified', evidence: '' })));
    expect(await rc([])).toBe(0);
    expect(rec().green).toBe(false);
    expect(all().map((x) => x.id).sort()).toEqual(['criteria-unverified', 'load-unchecked']);
  });
  it('a verdict with evidence for every criterion is green and clears the finding', async () => {
    spec();
    expect(await rc({ findings: [] })).toBe(0);
    expect(await rc({ findings: [], criteria: [c(1), c(2), c(3)] })).toBe(0);
    expect(rec().green).toBe(true);
    expect(rec().criteria).toEqual([stored(1), stored(2), stored(3)]);
    expect(all().map((x) => [x.id, x.status, x.closedBy])).toEqual([['criteria-unverified', 'fixed', 'trusted']]);
  });
  it('not-met without an open high for the criterion adds criteria-unmet; with one, carried too, it does not', async () => {
    spec();
    const criteria = [c(1), c(2, 'not-met', 'POST /items gives 500'), c(3)];
    expect(await rc({ findings: [], criteria })).toBe(0);
    expect(all().map((x) => [x.id, x.status])).toEqual([['criteria-unmet', 'open']]);
    expect(await rc({ findings: [finding({ criterion: 2 })], criteria }, SIG2)).toBe(0);
    expect(all().map((x) => [x.id, x.status]).sort()).toEqual([['criteria-unmet', 'fixed'], ['h1', 'open']]);
    expect(await rc({ findings: [], criteria }, SIG3)).toBe(0);
    expect(all().map((x) => [x.id, x.status]).sort()).toEqual([['criteria-unmet', 'fixed'], ['h1', 'open']]);
    expect(rec().green).toBe(false);
  });
  it('is skipped without a spec and with prose criteria; held in a round whose app did not start (Review Focus 4)', async () => {
    expect(await rc({ findings: [] })).toBe(0);
    expect(rec().green).toBe(true);
    expect('criteria' in rec()).toBe(false);
    spec('# Spec\n\n## Acceptance criteria\n\nIt works.\n');
    expect(await rc({ findings: [] }, SIG2)).toBe(0);
    expect(rec().green).toBe(true);
    spec();
    expect(await rc([], SIG3, { passed: 2, failed: 0 }, { flags: facts('no', [{ id: 'e2e-app-start', body: 'b' }]) })).toBe(0);
    expect(all().map((x) => x.id)).toEqual(['e2e-app-start']);
    expect('criteria' in rec()).toBe(false);
  });
  it('an owed round with an unanswered decision waits at await-ai-review-help; an answer to the decision starts a round', async () => {
    spec();
    const stageOf = (): string => {
      const ai = aiReviewFactsOf(rec(), readReplies(join(ev, ID)) ?? {}, readDecisions(join(ev, ID)) ?? {}, SIG1);
      return nextStage([], [], [], { specDrafted: true, planDrafted: true, built: true, verified: true, deployed: false, aiReview: ai }, 'low');
    };
    expect(await rc({ findings: [finding({ id: 'd1', severity: 'decision', title: 'Q?' })] })).toBe(0);
    expect(all().map((x) => [x.id, x.status]).sort()).toEqual([['criteria-unverified', 'open'], ['d1', 'open']]);
    expect(reviewerOwed(rec())).toBe(true);
    expect(stageOf()).toBe('await-ai-review-help');
    const at = new Date(Date.parse(rec().at) + 60_000).toISOString();
    expect(await main(['review', 'decisions', ...common(), '--from', file('decisions.json', { d1: { login: 'owner', at, text: 'Yes' } })])).toBe(0);
    expect(stageOf()).toBe('ai-review');
  });
  it('a hold id the reviewer wrote as a decision does not hold the check, even once answered (F1, probe S1)', async () => {
    spec();
    const forged = finding({ id: 'e2e-app-start', severity: 'decision', file: 'PR description', line: undefined, title: 'Keep the old name?' });
    // The reviewer's entry under a zforge id is put aside: the round has only the criteria finding.
    expect(await rc({ findings: [forged] }, SIG1, { passed: 2, failed: 0 }, { flags: facts('yes') })).toBe(0);
    expect(all().map((x) => [x.id, x.status]).sort()).toEqual([['criteria-unverified', 'open']]);
    const answers = { 'e2e-app-start': { login: 'owner', at: '2026-12-16T10:00:00Z', text: 'Keep it' } };
    expect(await main(['review', 'decisions', ...common(), '--from', file('decisions.json', answers)])).toBe(0);
    expect(await rc({ findings: [forged] }, SIG1, { passed: 2, failed: 0 }, { flags: facts('yes') })).toBe(0);
    expect(all().map((x) => [x.id, x.status]).sort()).toEqual([['criteria-unverified', 'open']]);
    expect(rec().green).toBe(false);
    for (const id of ['e2e-port-in-use', 'reviewer-changed-files']) {
      expect(await rc({ findings: [finding({ id, severity: 'low', file: 'PR description', line: undefined, title: 'nit' })] }, SIG1, { passed: 2, failed: 0 }, { flags: facts('yes') })).toBe(0);
      expect(all().map((x) => x.id), id).toContain('criteria-unverified');
      expect(all().find((x) => x.id === 'criteria-unverified')!.status, id).toBe('open');
    }
  });
});

describe('a start finding at the pause, end to end through the facts', () => {
  const start = { id: 'e2e-port-in-use', severity: 'high' as const, file: 'PR description', title: 'port', body: 'b', status: 'open' as const };
  const AT1 = '2026-01-01T00:00:00Z';
  const round = (n: number, at: string) => ({ round: n, codeSig: SIG1, at, open: ['p'], serious: ['p'], counts: { high: 1, medium: 0, low: 0, decision: 0 } });
  const rec = (o: Partial<ReviewRecord> = {}): ReviewRecord => ({
    round: 1, codeSig: SIG1, at: AT1, depth: 'balanced', restarts: 0, findings: [], bodyOnly: [start], e2e: { passed: 0, failed: 0 }, green: false,
    history: [round(1, AT1)], ...o,
  });
  const stage = (r: ReviewRecord, resumeAt?: string, resumeRequested = false): string => {
    const ai = { ...aiReviewFactsOf(r, {}, {}, SIG1, resumeAt), resumeRequested };
    return nextStage([], [], [], { specDrafted: true, planDrafted: true, built: true, verified: true, deployed: false, aiReview: ai }, 'low');
  };
  const LATER = '2026-01-05T00:00:00Z';
  const noop = { fixNoop: { codeSig: SIG1, at: '2026-01-02T00:00:00Z' } };

  it('fixNoop: waits, then /zforge runs the reviewer', () => {
    expect(stage(rec())).toBe('ai-fix');
    expect(stage(rec(noop))).toBe('await-ai-review-help');
    expect(stage(rec(noop), LATER, true)).toBe('ai-review');
  });
  it('a no-progress pause without fixNoop: /zforge runs the reviewer', () => {
    const paused = rec({ round: 2, history: [round(1, AT1), round(2, AT1)] });
    expect(stage(paused)).toBe('await-ai-review-help');
    expect(stage(paused, LATER, true)).toBe('ai-review');
  });
  it('with an ordinary finding or an unanswered decision next to it', () => {
    const h = { ...start, id: 'h1' };
    expect(stage(rec({ ...noop, bodyOnly: [start, h] }), LATER, true)).toBe('ai-fix');
    // A decision is set aside, as in reviewerOwed.
    expect(stage(rec({ ...noop, bodyOnly: [start, { ...h, id: 'd1', severity: 'decision' }] }), LATER, true)).toBe('ai-review');
  });
  it('after the new round: green moves on; the start finding again goes to ai-fix once more', () => {
    const at = '2026-01-06T00:00:00Z';
    const history = [round(1, AT1), round(2, at)];
    expect(stage(rec({ at, round: 2, history, bodyOnly: [{ ...start, status: 'fixed' }], green: true }), LATER)).toBe('done');
    expect(stage(rec({ at, round: 2, history }), LATER)).toBe('ai-fix');
  });
});

describe('reviewerOwed', () => {
  const t = (id: string, over: Partial<Finding> = {}): Finding => ({ id, severity: 'high', file: 'PR description', title: id, body: 'b', status: 'open', ...over });
  const of = (bodyOnly: Finding[], findings: Finding[] = []): ReviewRecord => ({
    round: 1, codeSig: SIG1, at: 't', depth: 'balanced', restarts: 0, findings, bodyOnly, e2e: { passed: 0, failed: 0 }, green: false, history: [],
  });
  it('is true only when every blocking finding, decisions aside, is findings-dropped or criteria-unverified', () => {
    expect(reviewerOwed(of([t('criteria-unverified'), t('findings-dropped')]))).toBe(true);
    expect(reviewerOwed(of([t('findings-dropped')]))).toBe(true);
    expect(reviewerOwed(of([t('criteria-unverified'), t('d1', { severity: 'decision' }), t('old', { status: 'fixed' })]))).toBe(true);
    expect(reviewerOwed(of([t('criteria-unverified')], [t('l2', { severity: 'low', status: 'accepted', file: 'src/a.ts' })]))).toBe(true);
    expect(reviewerOwed(of([t('criteria-unverified'), t('h1')]))).toBe(false);
    expect(reviewerOwed(of([t('findings-dropped')], [t('h2', { file: 'src/a.ts' })]))).toBe(false);
    expect(reviewerOwed(of([t('criteria-unverified'), t('m1', { severity: 'medium', status: 'accepted' })]))).toBe(false);
    expect(reviewerOwed(of([t('criteria-unverified'), t('l1', { severity: 'low' })]))).toBe(false);
    expect(reviewerOwed(of([t('criteria-unmet')]))).toBe(false);
    expect(reviewerOwed(of([t('e2e-none-ran')]))).toBe(false);
    expect(reviewerOwed(of([t('reviewer-changed-files')]))).toBe(true);
    expect(reviewerOwed(of([t('reviewer-changed-files'), t('h1')]))).toBe(false);
    expect(reviewerOwed(of([t('e2e-app-start')]))).toBe(false);
    expect(reviewerOwed(of([t('e2e-port-in-use')]))).toBe(false);
    expect(reviewerOwed(of([t('criteria-unverified', { status: 'fixed' })]))).toBe(false);
    expect(reviewerOwed(of([t('d1', { severity: 'decision' })]))).toBe(false);
    expect(reviewerOwed(of([]))).toBe(false);
  });
  it('startBlocked: every blocking finding is a start or reviewer-owed one, with at least one start finding', () => {
    for (const id of ['e2e-app-start', 'e2e-port-in-use', 'e2e-install-failed']) {
      expect(startBlocked(of([t(id)]))).toBe(true);
      expect(startBlocked(of([t(id), t('criteria-unverified'), t('findings-dropped'), t('reviewer-changed-files')]))).toBe(true);
      expect(startBlocked(of([t(id), t('d1', { severity: 'decision' })], [t('l1', { severity: 'low', status: 'accepted' })]))).toBe(true);
      expect(startBlocked(of([t(id)], [t('h1')]))).toBe(false);
      expect(startBlocked(of([t(id)], [t('m1', { severity: 'medium', status: 'accepted' })]))).toBe(false);
      expect(startBlocked(of([t(id)], [t('l1', { severity: 'low' })]))).toBe(false);
      expect(startBlocked(of([t(id, { status: 'fixed' })]))).toBe(false);
    }
    expect(startBlocked(of([t('criteria-unverified')]))).toBe(false);
    expect(startBlocked(of([]))).toBe(false);
  });
  it('a round whose only open finding is reviewer-changed-files waits for a person and, once resumed, runs the reviewer (A3)', () => {
    const rec = of([t('reviewer-changed-files')]);
    const ai = (resume: boolean) => ({ ...aiReviewFactsOf(rec, {}, {}, SIG1), resumeRequested: resume });
    const stage = (resume: boolean): string => nextStage([], [], [], { specDrafted: true, planDrafted: true, built: true, verified: true, deployed: false, aiReview: ai(resume) }, 'low');
    expect(stage(false)).toBe('await-ai-review-help');
    expect(stage(true)).toBe('ai-review');
    expect(stage(true)).not.toBe('ai-fix');
  });
});

describe('the review level in the record (B5)', () => {
  const YAML = 'client: c\nagents: [{ harness: claude-code, auth: anthropic-key, model: m-agent }]\nstack: { language: ts, testCommand: npm test }\ncodeHost: { kind: github, defaultBranch: main }\ndeploy: { adapter: command, command: echo, environment: staging }\n';
  const LEVELS = 'levels: { balanced: { model: m-bal }, max: { model: m-max } }';

  it('writes no level and no model without a level setting; depth is as before', async () => {
    expect(await record([finding()])).toBe(0);
    expect(rec().depth).toBe('thorough');
    expect(['level' in rec(), 'model' in rec()]).toEqual([false, false]);
    writeFileSync(cfg, `${YAML}aiReview: { enabled: true, model: m-old }\n`);
    expect(await record([finding()], SIG2)).toBe(0);
    expect([rec().depth, 'level' in rec(), 'model' in rec()]).toEqual(['balanced', false, false]);
  });
  it('writes the configured level and its model, and depth thorough only for max', async () => {
    writeFileSync(cfg, `${YAML}aiReview: { enabled: true, level: balanced, ${LEVELS} }\n`);
    expect(await record([finding()])).toBe(0);
    expect([rec().level, rec().model, rec().depth]).toEqual(['balanced', 'm-bal', 'balanced']);
    writeFileSync(cfg, `${YAML}aiReview: { enabled: true, level: max, ${LEVELS} }\n`);
    expect(await record([finding()], SIG2)).toBe(0);
    expect([rec().level, rec().model, rec().depth]).toEqual(['max', 'm-max', 'thorough']);
    writeFileSync(cfg, `${YAML}aiReview: { enabled: true, level: low, ${LEVELS} }\n`);
    expect(await record([finding()], SIG3)).toBe(0);
    expect([rec().level, rec().model, rec().depth]).toEqual(['low', 'm-agent', 'balanced']);
  });
  it('with levels set and no level, the old depth still chooses the level', async () => {
    writeFileSync(cfg, `${YAML}aiReview: { enabled: true, depth: thorough, ${LEVELS} }\n`);
    expect(await record([finding()])).toBe(0);
    expect([rec().level, rec().model, rec().depth]).toEqual(['max', 'm-max', 'thorough']);
  });
  it('for a round a member ran, takes the model from the local run\'s meta.json, when it is a model id', async () => {
    writeFileSync(cfg, `${YAML}aiReview: { enabled: true, levels: { balanced: { model: m-bal } } }\n`);
    vi.stubEnv('ZFORGE_LOCAL', '1');
    const meta = join(ev, ID, 'meta.json');
    const base0 = JSON.parse(readFileSync(meta, 'utf8')) as Record<string, unknown>;
    writeFileSync(meta, JSON.stringify({ ...base0, localRun: { harness: 'claude-code', version: '2.1.319', model: 'm-local' } }));
    expect(await record([finding()])).toBe(0);
    expect([rec().level, rec().model]).toEqual(['balanced', 'm-local']);
    writeFileSync(meta, JSON.stringify({ ...base0, localRun: { harness: 'claude-code', version: '2.1.319', model: 'not a model id`' } }));
    expect(await record([finding()], SIG2)).toBe(0);
    expect('model' in rec()).toBe(false);
    writeFileSync(cfg, `${YAML}aiReview: { enabled: true }\n`);
    writeFileSync(meta, JSON.stringify({ ...base0, localRun: { harness: 'claude-code', version: '2.1.319', model: 'm-local' } }));
    expect(await record([finding()], SIG3)).toBe(0);
    expect(['level' in rec(), 'model' in rec()]).toEqual([false, false]);
    vi.unstubAllEnvs();
  });
  it('refuses a record whose level or model is not one', () => {
    const good = { round: 1, codeSig: SIG1, at: 't', depth: 'balanced', restarts: 0, findings: [], bodyOnly: [], e2e: { passed: 0, failed: 0 }, green: true, history: [] };
    expect(parseReviewRecord({ ...good, level: 'max', model: 'anthropic/claude-opus-5-5' })).not.toBeNull();
    expect(parseReviewRecord({ ...good, level: 'thorough' })).toBeNull();
    expect(parseReviewRecord({ ...good, model: 'x y' })).toBeNull();
  });
});

describe('a finding that depends on an open decision (R6)', () => {
  const ctx = { changedFiles: ['src/a.ts'], hunks: { 'src/a.ts': [[10, 13]] as [number, number][] } };
  const opts = { codeSig: SIG1, depth: 'balanced' as const, current: ctx, e2e: { passed: 0, failed: 0 }, answered: new Set<string>() };
  const d1 = finding({ id: 'd1', severity: 'decision', title: 'Which?' });
  const dep = finding({ id: 'h1', dependsOn: 'd1' });
  const round = (entries: Record<string, unknown>[], prev: ReviewRecord | null = null, at = '2026-12-16T09:00:00Z'): ReviewRecord =>
    nextRecord(prev, { ...opts, at, validated: validateFindings(entries, { ...ctx, previous: prev === null ? [] : [...prev.findings, ...prev.bodyOnly] }) });
  const find = (r: ReviewRecord, id: string): Finding => [...r.findings, ...r.bodyOnly].find((f) => f.id === id)!;
  const answer = { d1: { login: 'a', at: '2026-12-16T10:00:00Z', text: 'A', fingerprint: 'src/a.ts\u0000Which?' } };
  const stageOf = (r: ReviewRecord, decisions = {}) => {
    const ai = aiReviewFactsOf(r, {}, decisions, SIG1);
    return nextStage([], [], [], { specDrafted: true, planDrafted: true, built: true, verified: true, deployed: false, aiReview: ai }, 'low');
  };

  it('keeps dependsOn only when it names a decision of the round that is open and unanswered', () => {
    expect(find(round([d1, dep]), 'h1').dependsOn).toBe('d1');
    expect(parseReviewRecord(JSON.parse(JSON.stringify(round([d1, dep]))))!.findings.concat(round([d1, dep]).bodyOnly).some((f) => f.dependsOn === 'd1')).toBe(true);
    for (const bad of [[dep], [d1, finding({ id: 'h1', dependsOn: 'nope' })], [finding({ id: 'm9', severity: 'medium', title: 'other' }), finding({ id: 'h1', dependsOn: 'm9' })]])
      expect(find(round(bad), 'h1')).not.toHaveProperty('dependsOn');
    expect(find(nextRecord(null, { ...opts, at: 't', answered: new Set(['d1']), validated: validateFindings([d1, dep], ctx) }), 'h1')).not.toHaveProperty('dependsOn');
  });

  it('waits for the answer instead of starting ai-fix, and does not pause over it; an answer reviews again, then fixes', () => {
    const r1 = round([d1, dep]);
    const r2 = round([d1, dep], r1, '2026-12-16T09:30:00Z');
    const r3 = round([d1, dep], r2, '2026-12-16T09:40:00Z');
    expect(stageOf(r3)).toBe('await-decision');
    expect(stageOf(r3, answer)).toBe('ai-review');
    // After the answer the reviewer still lists the finding: one fix, not a pause.
    const r4 = nextRecord(r3, { ...opts, at: '2026-12-16T11:00:00Z', answered: new Set(['d1']), validated: validateFindings([d1, dep], { ...ctx, previous: [...r3.findings, ...r3.bodyOnly] }) });
    expect(stageOf(r4, answer)).toBe('ai-fix');
  });

  it('a finding that does not depend on it still starts ai-fix', () => {
    expect(stageOf(round([d1, dep, finding({ id: 'm2', severity: 'medium', title: 'Other' })]))).toBe('ai-fix');
    expect(stageOf(round([d1, dep, finding({ id: 'l2', severity: 'low', title: 'Low' })]))).toBe('ai-fix');
  });

  it('waits also beside a finding only the reviewer can clear', () => {
    const r = round([d1, dep]);
    r.bodyOnly.push({ id: 'criteria-unverified', severity: 'high', file: 'PR description', title: 'x', body: 'y', status: 'open' });
    expect(stageOf(r)).toBe('await-decision');
  });
});

describe('a finding on the pull request description is repaired in pr.md (R6, W29)', () => {
  const pd = { id: 'p1', file: 'PR description', line: undefined, title: 'The description says the list is sorted; it is not' };
  const writePr = (text: string): void => writeFileSync(join(ev, ID, 'pr.md'), text);
  const readFacts = () => aiReviewFacts(join(ev, ID), rec(), rec().codeSig);
  const review = async (entries: Record<string, unknown>[]): Promise<void> => {
    expect(await record(entries, SIG1)).toBe(0);
  };

  it('a changed pr.md asks for another review instead of a pause, and only then', async () => {
    writePr('# T\n\nThe list is sorted.\n');
    await review([finding(pd)]);
    expect(rec().prSha).toMatch(/^[0-9a-f]{64}$/);
    expect(readFacts().repliesNewer).toBe(false);
    writePr('# T\n\nThe list is not sorted.\n');
    expect(readFacts().repliesNewer).toBe(true);
    // The ai-fix run that did only this is no empty fix.
    expect(await main(['review', 'fix-noop', ...common(), '--code', rec().codeSig])).toBe(0);
    expect(rec().fixNoop).toBeUndefined();
  });

  it('a changed pr.md is nothing new for a finding on a file, or one moved there from outside the change', async () => {
    for (const entry of [finding(), finding({ file: 'src/unchanged.ts' })]) {
      writePr('# T\n\nbefore\n');
      await review([entry]);
      writePr('# T\n\nafter\n');
      expect(readFacts().repliesNewer).toBe(false);
      expect(await main(['review', 'fix-noop', ...common(), '--code', rec().codeSig])).toBe(0);
      expect(rec().fixNoop).toBeDefined();
      rmSync(join(ev, ID, 'ai-review.json'));
    }
  });
});
