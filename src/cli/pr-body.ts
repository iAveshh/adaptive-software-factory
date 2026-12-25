/**
 * The pull request's title and body (trusted: zforge builds them, never the agent): pr.md's title and sections,
 * then a block of facts zforge measures itself (issue, Jira id, size, tests, tier, evidence folder). pr.md is
 * agent-written text: it is used only when it meets the standard, and is scrubbed, de-mentioned and capped.
 */
import { SIGNATURE, signedFirst } from '../github/signature.js';
import { closeSync, existsSync, openSync, readSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ZforgeConfig } from '../config/schema.js';
import { checkDocument, specTitle } from '../evidence/document.js';
import { scrubSecrets } from '../evidence/scrub.js';
import { secretValuesFrom } from '../evidence/secrets.js';
import { COMMON_OPTS, config, folderFor, parse, required } from './context.js';
import { GhCliClient } from '../github/client.js';
import { relationFacts } from '../github/relations.js';
import { decodeFacts } from '../jira/relations.js';
import { bareGit, baseLine, measure } from '../git/branch-update.js';
import { PROTECTED_PATHS } from '../install/install.js';
import { spawnRunner } from './runner.js';
import { isJiraChange, issueNumberOf } from '../change-id.js';
import { networkFactLine, networkRecordSchema } from '../net/report.js';
import { spendText } from '../evidence/spend.js';
import { INTEGRITY_LINE_MAX, integrityLines, testIntegrity, type TestIntegrity } from '../evidence/test-integrity.js';

/** GitHub's limit on a pull request body, in characters. */
export const PR_BODY_MAX = 65_536;
const TITLE_MAX = 256;
/** Changed lines above which the body carries a warning (owner-accepted; Google gives no hard limit). */
const LARGE = 400;
/** No evidence file read here is larger (spec.md and pr.md are refused above 5 MiB on the branch anyway). */
export const READ_MAX = 5 << 20;

/** The file's text (at most READ_MAX bytes), or null when it cannot be read. Never throws. */
function readText(path: string, whole = false): string | null {
  let fd: number | null = null;
  try {
    fd = openSync(path, 'r');
    const buf = Buffer.alloc(READ_MAX);
    let n = 0;
    for (let r = 1; r > 0 && n < READ_MAX; n += r) r = readSync(fd, buf, n, READ_MAX - n, null);
    return whole && n >= READ_MAX ? null : buf.subarray(0, n).toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** A diff file's whole text, or null when it cannot be read or has READ_MAX bytes or more (a cut patch is unknown). */
export const readPatch = (path: string): string | null => readText(path, true);

/**
 * A path from the diff in the facts block (the builder's text): one short line where every character but a letter,
 * digit, `.`, `_`, `/`, space or `-` is `?`, so no link, bold, image, HTML, mention, issue reference, bidi control or
 * parenthesis can render.
 */
const safePath = (p: string): string => oneLine(p, 120).replace(/[^A-Za-z0-9._/ -]/g, '?');

function json(text: string | null): Record<string, unknown> | null {
  try {
    const v: unknown = text === null ? null : JSON.parse(text);
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** A Conventional Commits type at the start of a title, with its optional scope and `!`. */
const CONVENTIONAL = /^((?:feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(?:\([^()]*\))?!?):\s*(?=\S)/i;

/** One line of untrusted text: control characters out, whitespace collapsed, at most `max` characters. */
const oneLine = (s: string, max: number): string => sliceSafe(s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim(), max);

/** The Jira id of the configured key in the spec title: its first token matching ^KEY-[1-9][0-9]*$ (Ruling 3). */
function jiraId(spec: string | null, key: string | undefined): string | null {
  const t = key === undefined || spec === null ? null : specTitle(spec);
  if (t === null) return null;
  const re = new RegExp(`^${key}-[1-9][0-9]*$`);
  return t.title.split(/[\s(),]+/).find((w) => re.test(w)) ?? null;
}

/** "+a −d in n files" from `git diff --numstat` output (binary files count as files with no lines); null: unknown. */
function size(numstat: string | null): { text: string; lines: number } {
  if (numstat === null) return { text: 'unknown', lines: 0 };
  let add = 0;
  let del = 0;
  let files = 0;
  for (const line of numstat.split('\n')) {
    const m = /^(\d+|-)\t(\d+|-)\t./.exec(line);
    if (m === null) continue;
    files++;
    add += m[1] === '-' ? 0 : Number(m[1]);
    del += m[2] === '-' ? 0 : Number(m[2]);
  }
  return { text: `+${add} −${del} in ${files} files`, lines: add + del };
}

/** pr.md without its title line (the title is the pull request's own). */
function sections(pr: string): string {
  const lines = pr.replace(/\r\n?/g, '\n').split('\n');
  const at = lines.findIndex((l) => l.trim() !== '');
  return lines.slice(at + 1).join('\n').trim();
}

/** `@` would notify whoever it names: a zero-width space after it keeps the text and drops the mention. */
export const unmention = (s: string): string => s.replace(/@/g, '@​');

/** At most `n` UTF-16 units of `s`, never ending on half a surrogate pair. */
export function sliceSafe(s: string, n: number): string {
  const t = s.slice(0, n);
  return /[\ud800-\udbff]$/.test(t) ? t.slice(0, -1) : t;
}

/**
 * Agent-written text must not link, close or reopen issues when the pull request merges: a zero-width space after the
 * `#` of `#5`, after the `/` of `owner/repo#5` and after the `-` of `GH-5`, and inside a closing keyword before a URL.
 */
export const unlink = (s: string): string =>
  s
    .replace(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)(?=:?\s+https?:\/\/)/gi, (m) => `${m[0]}​${m.slice(1)}`)
    .replace(/(?<=[A-Za-z0-9_.-])\/(?=[A-Za-z0-9_.-]+#\d)/g, '/​')
    .replace(/#(?=\d)/g, '#​')
    .replace(/\b(GH-)(?=\d)/gi, '$1​');

/** `title` without a Jira id of project `key`: a leading token, or one in a trailing `(…)` part or `, ID` part. */
function withoutJira(title: string, key: string): string {
  const id = `${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-[1-9][0-9]*`;
  const out = title
    .replace(new RegExp(`^${id}(?=\\s|$)\\s*`), '')
    .replace(new RegExp(`\\s*\\(\\s*${id}\\s*\\)\\s*$`), '')
    .replace(new RegExp(`\\s*\\(([^()]*?),\\s*${id}\\s*\\)\\s*$`), ' ($1)')
    .replace(new RegExp(`\\s*\\(\\s*${id}\\s*,\\s*([^()]*)\\)\\s*$`), ' ($1)')
    .replace(new RegExp(`,\\s*${id}\\s*$`), '')
    .trim();
  return out === '' ? title : out;
}

/**
 * For Conventional Commits titles, where the key goes to the end: `title` also without a leading `KAN-6:` or `[KAN-6]`.
 */
function withoutJiraLead(title: string, key: string): string {
  const id = `${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-[1-9][0-9]*`;
  // The key, then what joins it to the rest: a colon, or a dash that stands alone.
  const out = title.replace(new RegExp(`^(?:\\[\\s*${id}\\s*\\]|${id}(?=:|\\s|$))\\s*(?:(?::|[-\u2013\u2014](?=\\s|$))\\s*)?`), '');
  return out === '' ? title : withoutJira(out, key);
}

/** The heading of the zforge block: pr.md text that names it is altered, so only zforge's block carries it. */
const BLOCK_HEADING = 'Zforge facts (measured by zforge)';

/**
 * pr.md's part of the body: no issue links (also through the entities of # and @), no raw HTML at all (every `<` is
 * escaped, so no comment, details, script, pre or similar block can hide or swallow text), and no copy of the block
 * heading.
 */
export const defang = (s: string): string =>
  unlink(s)
    .replace(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b/gi, (m) => `${m[0]}\u200b${m.slice(1)}`)
    .replace(/&(?=num;|commat;|#0*(?:35|64)(?![0-9])|#x0*(?:23|40)(?![0-9a-f]))/gi, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/Zforge facts \(measured by zforge\)/gi, (m) => `${m.slice(0, 12)}\u200b${m.slice(12)}`);

/** The fence that closes a code block still open at the end of `text` (with a leading newline), or ''. */
function closer(text: string): string {
  let open: string | null = null;
  for (const line of text.split('\n')) {
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (m === null) continue;
    if (open === null) {
      if (!(m[1]![0] === '`' && m[2]!.includes('`'))) open = m[1]!;
    } else if (m[1]![0] === open[0] && m[1]!.length >= open.length && m[2]!.trim() === '') open = null;
  }
  return open === null ? '' : `\n${open}`;
}

/** The evidence files the pull request is built from. */
export const PR_SOURCES = ['pr.md', 'spec.md', 'meta.json', 'test-result.json', 'baseline.json', 'cost.json'] as const;

/**
 * `files`, when given, are the evidence files' texts (null: absent) and `evidenceDir` is not read: a local run reads
 * them from the committed tip.
 */
export function buildPrText(o: {
  id: string; evidenceDir: string; numstat: string | null; config: ZforgeConfig; secrets: string[];
  files?: Partial<Record<(typeof PR_SOURCES)[number], string | null>>;
  /** Item 5: the relation lines (relationLines: zforge-built from API data, titles already defanged). */
  relations?: string[];
  /** Item 8: the measured "Base:" line (baseLine). */
  baseLine?: string;
  /** The test-integrity facts of the diff (null: unknown). Absent (an older workflow): no line. */
  integrity?: TestIntegrity | null;
  /** The network lines (networkFactLine, or the unknown line). Absent (an older workflow, or the limit off): none. */
  network?: string[];
}): { title: string; body: string; ready: boolean } {
  const read = (n: (typeof PR_SOURCES)[number]): string | null => (o.files ? (o.files[n] ?? null)?.slice(0, READ_MAX) ?? null : readText(join(o.evidenceDir, n)));
  const clean = (s: string): string => unmention(scrubSecrets(s, o.secrets));
  const pr = read('pr.md');
  const ready = pr !== null && checkDocument('pr', pr).length === 0;
  const meta = json(read('meta.json'));
  const tier = typeof meta?.['tier'] === 'string' && /^(low|medium|high)$/.test(meta['tier']) ? meta['tier'] : 'unknown';
  const issue = issueNumberOf(o.id)?.toString() ?? null;
  // A Jira change's id is its Jira key: the facts line comes from the id, never from agent-written text.
  const jira = o.config.jira?.tickets === true && isJiraChange(o.id, o.config.jira.projectKey) ? o.id : jiraId(read('spec.md'), o.config.jira?.projectKey);
  const tr = json(read('test-result.json'));
  const codes = Array.isArray(tr?.['exitCodes']) && tr['exitCodes'].length === 2 && tr['exitCodes'].every((c) => Number.isInteger(c)) ? (tr['exitCodes'] as number[]) : null;
  const flaky = tr?.['flaky'] === true && codes !== null ? ` (flaky: the first run exited ${codes[0]}, the retry ${codes[1]})` : '';
  const tests = typeof tr?.['command'] === 'string' && Number.isInteger(tr['exitCode']) ? `${oneLine(tr['command'], 300)} → exit ${String(tr['exitCode'])}${flaky}` : 'not run yet';
  const base = json(read('baseline.json'));
  const baseRed = base?.['measured'] === true && Number.isInteger(base['exitCode']) && base['exitCode'] !== 0;
  const sz = size(o.numstat);
  const evidence = `zforge-evidence/${o.id}/`;

  // The integrity line is cleaned on its own and cut after the cleaning, so the line in the body is at most
  // INTEGRITY_LINE_MAX characters; the rest of the block is cleaned as a whole, as before.
  const integrity = o.integrity === undefined ? [] : integrityLines(o.integrity, safePath).map((l) => sliceSafe(clean(l), INTEGRITY_LINE_MAX));
  const before = [
    `### ${BLOCK_HEADING}`,
    ...(issue === null ? [] : [`Closes #${issue}`]),
    ...(o.relations ?? []),
    ...(jira === null ? [] : [`Jira: ${jira}`]),
    `Size: ${sz.text} (against the default branch, without zforge-evidence/)`,
    ...(sz.lines > LARGE ? [`Warning: ${sz.lines} changed lines; more than ${LARGE} is hard to review well. Split the feature into sub-issues of one parent issue (one pull request each).`] : []),
    ...(o.baseLine === undefined ? [] : [o.baseLine]),
    `Tests: ${tests}`,
  ];
  // What the agent runs used (numbers and zforge's own names only). No cost.json: no line.
  const costJson = read('cost.json');
  const spend = costJson === null ? null : spendText(costJson);
  const after = [
    ...(o.network ?? []),
    ...(baseRed ? [`Base: the tests failed on the branch before this change (exit ${String(base['exitCode'])}), so not every failure is the change's`] : []),
    ...(spend === null ? [] : [spend.line]),
    `Tier: ${tier}`,
    `Evidence: ${evidence}`,
  ];
  // The table follows the block.
  const block = [clean(before.join('\n')), ...integrity, clean(after.join('\n')), ...(spend === null || spend.table === '' ? [] : [`\n${spend.table}`])].join('\n');

  const conventional = o.config.pullRequest?.titleStyle === 'conventional';
  if (!ready) {
    const line = `Zforge change ${o.id}${issue === null ? '' : ` for #${issue}`}. Tier: ${tier}. Evidence: ${evidence}.`;
    return { title: `${conventional ? 'chore: ' : ''}Zforge change ${o.id}`, body: signedFirst(`${clean(`${line}\n\nThe description is not ready yet (pr.md missing or incomplete).\n\n---\n`)}${block}\n`), ready: false };
  }

  let prTitle = oneLine(pr.replace(/\r\n?/g, '\n').split('\n').find((l) => l.trim() !== '')!.replace(/^# /, ''), TITLE_MAX);
  // The title carries the Jira id once: one the agent put in pr.md (leading, or in a trailing part) is removed first.
  const key = o.config.jira?.projectKey;
  if (jira !== null && key !== undefined) prTitle = conventional ? withoutJiraLead(prTitle, key) : withoutJira(prTitle, key);
  // Conventional titles: the type stays in front, so the Jira id moves to the end with the change id. Without a type it
  // is `chore`, which never triggers a release by accident.
  let type = 'chore';
  if (conventional) {
    const m = CONVENTIONAL.exec(prTitle);
    if (m !== null) {
      type = m[1]!.replace(/^[a-z]+/i, (w) => w.toLowerCase());
      prTitle = prTitle.slice(m[0].length);
      // A Jira id after the type, or as its whole scope.
      if (jira !== null && key !== undefined) {
        prTitle = withoutJiraLead(prTitle, key);
        type = type.replace(new RegExp(`\\(\\s*${key}-[1-9][0-9]*\\s*\\)`), '');
      }
    }
  }
  // zforge appends the change id: one the agent already ended the title with ("(id)" or "(id, #n)") is removed first.
  prTitle = prTitle.replace(new RegExp(`\\s*\\(${o.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:,\\s*#\\d+)?\\)\\s*$`), '');
  // A title that was only the ids leaves no subject, which title checks refuse.
  if (conventional && (prTitle === '' || prTitle === jira)) prTitle = 'Zforge change';
  // A Jira change's id is the Jira key: it appears once, in front (plain) or at the end (conventional).
  const ids = jira === null || jira === o.id ? o.id : `${jira}, ${o.id}`;
  const lead = conventional ? `${type}: ` : jira === null ? '' : `${jira} `;
  const suffix = !conventional && jira === o.id ? '' : ` (${conventional ? unlink(ids) : o.id})`;
  let shown = clean(`${lead}${prTitle}`);
  // `fix:` before a URL is a closing keyword, and altering it would lose the type: the URL is broken instead.
  if (conventional) shown = shown.replace(/^(fix:\s+https?:)(?=\/\/)/, '$1\u200b');
  const title = sliceSafe(unlink(shown), TITLE_MAX - suffix.length) + suffix;
  // The measured facts come first: reviewers see them before the agent's text, and nothing in it can hide them.
  const head = `${block}\n\n---\n\n`;
  let text = defang(clean(sections(pr)));
  // An open code block is closed with its own fence (tidy rendering; the facts are above it anyway).
  let close = closer(text);
  // The zforge line comes first, and counts against GitHub's limit.
  const max = PR_BODY_MAX - SIGNATURE.length - 2;
  if (head.length + text.length + close.length + 1 > max) {
    const note = `\n\n(The description was cut: it is longer than GitHub allows. The full text is in ${evidence}pr.md.)`;
    for (let cut = max - head.length - note.length - 1; ; ) {
      const t = sliceSafe(text, cut);
      close = closer(t);
      if (head.length + t.length + close.length + note.length + 1 <= max) {
        text = t + close + note;
        close = '';
        break;
      }
      cut -= close.length;
    }
  }
  return { title, body: signedFirst(`${head}${text}${close}\n`), ready: true };
}

/**
 * The network lines from the record file (only called when --network-file is given; without it an older workflow gets no
 * line). None when the limit is off; the unknown line when the file is absent or unreadable, so a missing or broken
 * record never reads as "nothing refused".
 */
export function networkLines(file: string, mode: string): string[] {
  if (mode === 'off') return [];
  const text = readText(file, true);
  if (text === null) return [existsSync(file) ? 'Network: unknown (the record could not be read)' : 'Network: unknown (no record)'];
  const parsed = networkRecordSchema.safeParse(json(text));
  const line = parsed.success ? networkFactLine(parsed.data, mode) : 'Network: unknown (the record could not be read)';
  return line === null ? [] : line.split('\n');
}

/**
 * `zforge pr-body --change <id> [--evidence-dir d] --numstat-file f --title-out f --body-out f [--repo R] [--git-dir <fresh
 * repo> --tip <sha> --base <sha>] [--patch-file f]`: writes both files. --repo: the relation lines of an issue's change
 * are read from the API (item 5); --git-dir: the "Base:" line is measured there (item 8); --patch-file: the
 * test-integrity line is measured from that diff (absent: no line, as an older workflow calls it). A read that fails
 * says so in the line.
 */
export async function prBodyCmd(argv: string[]): Promise<number> {
  const v = parse(argv, {
    ...COMMON_OPTS, 'numstat-file': { type: 'string' }, 'title-out': { type: 'string' }, 'body-out': { type: 'string' }, repo: { type: 'string' },
    'git-dir': { type: 'string' }, tip: { type: 'string' }, base: { type: 'string' }, 'patch-file': { type: 'string' }, 'network-file': { type: 'string' },
  });
  const folder = folderFor(v);
  const [numstatFile, titleOut, bodyOut] = [required(v, 'numstat-file'), required(v, 'title-out'), required(v, 'body-out')];
  const cfg = config(v);
  const issueNo = issueNumberOf(folder.changeId);
  let relations: string[] | undefined;
  if (typeof v['repo'] === 'string' && issueNo !== null) {
    try {
      relations = await relationFacts(new GhCliClient(spawnRunner, v['repo']), issueNo, v['repo']);
    } catch {
      relations = undefined;
    }
  } else if (cfg.jira?.tickets === true && isJiraChange(folder.changeId, cfg.jira.projectKey)) {
    // A Jira change: the ticket step read the relations from Jira (no Jira token here) and passed the lines on.
    relations = decodeFacts(process.env['ZFORGE_JIRA_RELATIONS']);
  }
  let line: string | undefined;
  const [gitDir, tip, base] = [v['git-dir'], v['tip'], v['base']];
  if (typeof gitDir === 'string' && gitDir.startsWith('/') && typeof tip === 'string' && typeof base === 'string' && /^[0-9a-f]{40}$/.test(tip) && /^[0-9a-f]{40}$/.test(base)) {
    line = baseLine(await measure(bareGit(gitDir), tip, base, PROTECTED_PATHS).catch(() => null), cfg.codeHost.defaultBranch);
  }
  const network = typeof v['network-file'] === 'string' ? networkLines(v['network-file'], cfg.network?.mode ?? 'off') : [];
  const r = buildPrText({
    id: folder.changeId, evidenceDir: folder.root, numstat: readText(numstatFile), config: cfg, secrets: secretValuesFrom(),
    ...(relations === undefined ? {} : { relations }), ...(line === undefined ? {} : { baseLine: line }),
    ...(typeof v['patch-file'] === 'string' ? { integrity: testIntegrity(readPatch(v['patch-file'])) } : {}),
    ...(network.length > 0 ? { network } : {}),
  });
  writeFileSync(titleOut, r.title);
  writeFileSync(bodyOut, r.body);
  return 0;
}
