/**
 * The pull request's title and body (trusted: the factory builds them, never the agent): pr.md's title and sections,
 * then a block of facts the factory measures itself (issue, Jira id, size, tests, tier, evidence folder). pr.md is
 * agent-written text: it is used only when it meets the standard, and is scrubbed, de-mentioned and capped.
 */
import { closeSync, openSync, readSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FactoryConfig } from '../config/schema.js';
import { checkDocument, specTitle } from '../evidence/document.js';
import { scrubSecrets } from '../evidence/scrub.js';
import { secretValuesFrom } from '../evidence/secrets.js';
import { COMMON_OPTS, config, folderFor, parse, required } from './context.js';

/** GitHub's limit on a pull request body, in characters. */
export const PR_BODY_MAX = 65_536;
const TITLE_MAX = 256;
/** Changed lines above which the body carries a warning (owner-accepted; Google gives no hard limit). */
const LARGE = 400;
/** No evidence file read here is larger (spec.md and pr.md are refused above 5 MiB on the branch anyway). */
const READ_MAX = 5 << 20;

/** The file's text (at most READ_MAX bytes), or null when it cannot be read. Never throws. */
function readText(path: string): string | null {
  let fd: number | null = null;
  try {
    fd = openSync(path, 'r');
    const buf = Buffer.alloc(READ_MAX);
    let n = 0;
    for (let r = 1; r > 0 && n < READ_MAX; n += r) r = readSync(fd, buf, n, READ_MAX - n, null);
    return buf.subarray(0, n).toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

function json(text: string | null): Record<string, unknown> | null {
  try {
    const v: unknown = text === null ? null : JSON.parse(text);
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** One line of untrusted text: control characters out, whitespace collapsed, at most `max` characters. */
const oneLine = (s: string, max: number): string => s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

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
const unmention = (s: string): string => s.replace(/@/g, '@\u200b');

export function buildPrText(o: { id: string; evidenceDir: string; numstat: string | null; config: FactoryConfig; secrets: string[] }): { title: string; body: string; ready: boolean } {
  const read = (n: string): string | null => readText(join(o.evidenceDir, n));
  const clean = (s: string): string => unmention(scrubSecrets(s, o.secrets));
  const pr = read('pr.md');
  const ready = pr !== null && checkDocument('pr', pr).length === 0;
  const meta = json(read('meta.json'));
  const tier = typeof meta?.['tier'] === 'string' && /^(low|medium|high)$/.test(meta['tier']) ? meta['tier'] : 'unknown';
  const issue = /^issue-([1-9][0-9]*)$/.exec(o.id)?.[1] ?? null;
  const jira = jiraId(read('spec.md'), o.config.jira?.projectKey);
  const tr = json(read('test-result.json'));
  const tests = typeof tr?.['command'] === 'string' && Number.isInteger(tr['exitCode']) ? `${oneLine(tr['command'], 300)} → exit ${String(tr['exitCode'])}` : 'not run yet';
  const sz = size(o.numstat);
  const evidence = `factory-evidence/${o.id}/`;

  const block = [
    '---',
    ...(issue === null ? [] : [`Closes #${issue}`]),
    ...(jira === null ? [] : [`Jira: ${jira}`]),
    `Size: ${sz.text} (against the default branch, without factory-evidence/)`,
    ...(sz.lines > LARGE ? [`Warning: ${sz.lines} changed lines; more than ${LARGE} is hard to review well. Consider splitting the change.`] : []),
    `Tests: ${tests}`,
    `Tier: ${tier}`,
    `Evidence: ${evidence}`,
  ].join('\n');

  if (!ready) {
    const line = `Factory change ${o.id}${issue === null ? '' : ` for #${issue}`}. Tier: ${tier}. Evidence: ${evidence}.`;
    return { title: `Factory change ${o.id}`, body: clean(`${line}\n\nThe description is not ready yet (pr.md missing or incomplete).\n\n${block}\n`), ready: false };
  }

  const head = oneLine(pr.replace(/\r\n?/g, '\n').split('\n').find((l) => l.trim() !== '')!.replace(/^# /, ''), TITLE_MAX);
  const suffix = ` (${o.id})`;
  const title = clean(`${jira === null ? '' : `${jira} `}${head}`).slice(0, TITLE_MAX - suffix.length) + suffix;
  const tail = `\n\n${clean(block)}\n`;
  let text = clean(sections(pr));
  if (text.length + tail.length + 4 > PR_BODY_MAX) {
    const note = `\n\n(The description was cut: it is longer than GitHub allows. The full text is in ${evidence}pr.md.)`;
    text = text.slice(0, PR_BODY_MAX - tail.length - note.length - 4);
    // Never end on half a surrogate pair.
    if (/[\ud800-\udbff]$/.test(text)) text = text.slice(0, -1);
    text += note;
  }
  // An unclosed code fence in pr.md would swallow the factory block.
  if ((text.match(/^\s*(```|~~~)/gm) ?? []).length % 2 === 1) text += '\n```';
  return { title, body: text + tail, ready: true };
}

/** `factory pr-body --change <id> [--evidence-dir d] --numstat-file f --title-out f --body-out f`: writes both files. */
export async function prBodyCmd(argv: string[]): Promise<number> {
  const v = parse(argv, { ...COMMON_OPTS, 'numstat-file': { type: 'string' }, 'title-out': { type: 'string' }, 'body-out': { type: 'string' } });
  const folder = folderFor(v);
  const [numstatFile, titleOut, bodyOut] = [required(v, 'numstat-file'), required(v, 'title-out'), required(v, 'body-out')];
  const r = buildPrText({ id: folder.changeId, evidenceDir: folder.root, numstat: readText(numstatFile), config: config(v), secrets: secretValuesFrom() });
  writeFileSync(titleOut, r.title);
  writeFileSync(bodyOut, r.body);
  return 0;
}
