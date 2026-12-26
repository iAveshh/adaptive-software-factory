/**
 * What a Claude Code run shows about its checkpoints: the answers the advisor or the `reviewer` subagent gave, and the
 * `checkpoint record` calls, in the order they happened. Read from the run's `stream-json` output or from the session
 * transcript the Stop hook names; both hold the same message content blocks. Only the main thread counts.
 *
 * UNVERIFIED(cc-advisor-blocks) on a real run: how Claude Code writes the advisor's blocks (`server_tool_use` named `advisor`, then
 * `advisor_tool_result` holding `advisor_result` or `advisor_redacted_result`; the names are in the 2.1.354 program) and
 * that the transcript holds them as the stream does. A plain `tool_use` / `tool_result` pair named `advisor` is read too.
 * A shape that is not recognised gives no answer: the record then does not count, and the reviewer is asked instead.
 */
export interface Answer {
  from: 'advisor' | 'reviewer';
  /** Position in the run. */
  pos: number;
  stop: boolean;
  text: string;
}

export interface RecordCall {
  pos: number;
  id: string;
  source: string;
  verdict: string | undefined;
  advisorError: boolean;
}

export interface Seen {
  /** False when the output shows no conversation at all (one result object, an unknown shape). */
  conversation: boolean;
  answers: Answer[];
  calls: RecordCall[];
}

type Block = Record<string, unknown>;

const isObject = (v: unknown): v is Block => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The words of a tool result: a string, or all its text blocks but the note Claude Code adds about the subagent. */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.flatMap((c) => (isObject(c) && c['type'] === 'text' && typeof c['text'] === 'string' && !c['text'].startsWith('agentId:') ? [c['text']] : [])).join('\n');
}

export type Said = 'approve' | 'concerns' | 'stop';

/** What may stand before a verdict on its line: markdown, quotes, brackets, a check box, numbering, emoji. */
const LEAD = /^(?:\[[ xX]\]|\d{1,2}[.)]|[a-zA-Z]\)|[\s\p{P}\p{S}\p{M}\p{Cf}])+/u;
/** A label before a verdict, such as `Final verdict:` or `My verdict is`. */
const LABEL = /^(?:[a-z]+\s+){0,3}?(?:verdict|decision|overall|recommendation|result|answer|assessment|conclusion)(?:\s+is\b|[\s*_`]*[:=>—–-])/i;

/** The verdict a line is or starts with. A word not in capitals counts only where it cannot be the start of a sentence. */
function lineVerdict(line: string, first: boolean): Said | null {
  const bare = line.replace(LEAD, '');
  const label = LABEL.exec(bare)?.[0];
  const m = /^(approve|concerns|stop)(?![\p{L}\p{N}_])/iu.exec(label === undefined ? bare : bare.slice(label.length).replace(LEAD, ''));
  if (m === null) return null;
  const word = m[1]!;
  const rest = m.input.slice(word.length);
  const counts = word === word.toUpperCase() || label !== undefined || /^[\s\p{P}\p{S}]*$/u.test(rest) || (first && /^[\s*_`]*(?:[.:,!—–]|-\s)/.test(rest));
  return counts ? (word.toLowerCase() as Said) : null;
}

/** The verdict of an answer (core/agents/reviewer.md), wherever its line is; STOP wins. Null: it holds none. */
export function verdictOf(answer: string): Said | null {
  const found = new Set(answer.split('\n').filter((l) => l.trim() !== '').map((l, i) => lineVerdict(l, i === 0)));
  return (['stop', 'concerns', 'approve'] as const).find((v) => found.has(v)) ?? null;
}

/** The advisor answers in its own form, so only a first line that starts with STOP is a STOP. */
const advisorStops = (answer: string): boolean => lineVerdict(answer.split('\n').find((l) => l.trim() !== '') ?? '', true) === 'stop';

const flag = (command: string, name: string): string | undefined => new RegExp(`--${name}(?:\\s+|=)["']?([a-z-]+)`).exec(command)?.[1];

function recordCalls(command: string, pos: number): RecordCall[] {
  return command.split(/\bcheckpoint\s+record\b/).slice(1).flatMap((part) => {
    const id = flag(part, 'id');
    const source = flag(part, 'source');
    return id === undefined || source === undefined ? [] : [{ pos, id, source, verdict: flag(part, 'verdict'), advisorError: /--advisor-error(\s|=)/.test(part) }];
  });
}

export function seenIn(output: string): Seen {
  const answers: Answer[] = [];
  const calls = new Map<string, RecordCall[]>();
  const asked = new Map<string, 'advisor' | 'reviewer'>();
  let conversation = false;
  let pos = 0;
  const answer = (from: 'advisor' | 'reviewer', text: string): void => {
    // A reviewer's text without a verdict (an API error, "OK") is no answer: it is asked again.
    const said = from === 'reviewer' ? verdictOf(text) : null;
    if (from === 'reviewer' && said === null) return;
    answers.push({ from, pos: ++pos, stop: from === 'reviewer' ? said === 'stop' : advisorStops(text), text });
  };
  for (const line of output.split('\n')) {
    let v: unknown;
    try {
      v = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isObject(v) || (v['type'] !== 'assistant' && v['type'] !== 'user')) continue;
    if ((v['parent_tool_use_id'] ?? null) !== null || v['isSidechain'] === true) continue;
    const content = isObject(v['message']) ? v['message']['content'] : undefined;
    if (!Array.isArray(content)) continue;
    if (v['type'] === 'assistant') conversation = true;
    for (const b of content) {
      if (!isObject(b)) continue;
      const id = typeof b['id'] === 'string' ? b['id'] : undefined;
      const of = typeof b['tool_use_id'] === 'string' ? b['tool_use_id'] : undefined;
      const input = isObject(b['input']) ? b['input'] : {};
      if (b['type'] === 'server_tool_use' || b['type'] === 'tool_use') {
        if (id === undefined) continue;
        if (b['name'] === 'advisor') asked.set(id, 'advisor');
        else if (b['type'] === 'tool_use' && (b['name'] === 'Agent' || b['name'] === 'Task') && input['subagent_type'] === 'reviewer') asked.set(id, 'reviewer');
        else if (b['type'] === 'tool_use' && b['name'] === 'Bash' && typeof input['command'] === 'string') calls.set(id, recordCalls(input['command'], ++pos));
      } else if (b['type'] === 'advisor_tool_result') {
        const r = isObject(b['content']) ? b['content'] : {};
        if (r['type'] === 'advisor_result' && typeof r['text'] === 'string' && r['text'].trim() !== '') answer('advisor', r['text']);
        else if (r['type'] === 'advisor_redacted_result') answer('advisor', '');
      } else if (b['type'] === 'tool_result' && of !== undefined) {
        // A failed `checkpoint record` wrote nothing.
        if (b['is_error'] === true) calls.delete(of);
        const from = asked.get(of);
        const text = resultText(b['content']).trim();
        // A subagent started in the background has not answered yet.
        if (from !== undefined && b['is_error'] !== true && text !== '' && !text.startsWith('Async agent launched')) answer(from, text);
        asked.delete(of);
      }
    }
  }
  return { conversation, answers, calls: [...calls.values()].flat().sort((a, b) => a.pos - b.pos) };
}

export interface Match {
  /** The call the record came from, when the run shows one. */
  call: RecordCall | undefined;
  /** The answer behind it; absent: zforge saw none. */
  answer: Answer | undefined;
}

/**
 * Each record needs its own `checkpoint record` call and, before that call, its own answer of its source; one answer
 * serves one record. A STOP is never the answer behind a record that goes on.
 */
export function matcher(seen: Seen): (r: { id: string; source: string }) => Match {
  const usedCalls = new Set<RecordCall>();
  const used = new Set<Answer>();
  return (r) => {
    const call = seen.calls.find((c) => !usedCalls.has(c) && c.id === r.id && c.source === r.source && !c.advisorError && c.verdict !== 'stop');
    if (call === undefined) return { call, answer: undefined };
    usedCalls.add(call);
    const from = r.source === 'advisor' ? 'advisor' : 'reviewer';
    const answer = seen.answers.find((a) => !used.has(a) && a.from === from && !a.stop && a.pos < call.pos);
    if (answer !== undefined) used.add(answer);
    return { call, answer };
  };
}

/** The checkpoints whose record calls in this run have no answer behind any of them (for the Stop hook). */
export function unansweredIn(seen: Seen): string[] {
  const match = matcher(seen);
  const good = new Set<string>();
  const bad = new Set<string>();
  for (const c of seen.calls) {
    if (c.advisorError || c.verdict === 'stop') continue;
    const m = match(c);
    (m.answer === undefined ? bad : good).add(c.id);
  }
  return [...bad].filter((id) => !good.has(id));
}
