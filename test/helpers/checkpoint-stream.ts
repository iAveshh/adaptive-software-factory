// Lines of a Claude Code `--output-format stream-json` run (and of a transcript): the parts the checkpoint check reads.
let n = 0;
const nextId = (): string => `toolu_${++n}`;
type Extra = Record<string, unknown>;
const line = (type: 'assistant' | 'user', content: unknown[], extra: Extra = {}): string =>
  JSON.stringify({ type, message: { role: type, content }, parent_tool_use_id: null, ...extra });

export const advisor = (text = 'Looks right.', extra: Extra = {}): string => {
  const id = nextId();
  return [
    line('assistant', [{ type: 'server_tool_use', id, name: 'advisor', input: {} }], extra),
    line('assistant', [{ type: 'advisor_tool_result', tool_use_id: id, content: { type: 'advisor_result', text } }], extra),
  ].join('\n');
};

export const advisorResult = (content: Extra): string => {
  const id = nextId();
  return [
    line('assistant', [{ type: 'server_tool_use', id, name: 'advisor', input: {} }]),
    line('assistant', [{ type: 'advisor_tool_result', tool_use_id: id, content }]),
  ].join('\n');
};

export const reviewer = (text: string, o: { error?: boolean; extra?: Extra; type?: string } = {}): string => {
  const id = nextId();
  return [
    line('assistant', [{ type: 'tool_use', id, name: 'Agent', input: { subagent_type: o.type ?? 'reviewer', prompt: 'q' } }], o.extra),
    line('user', [{ type: 'tool_result', tool_use_id: id, is_error: o.error === true, content: [{ type: 'text', text }, { type: 'text', text: 'agentId: a1' }] }], o.extra),
  ].join('\n');
};

export const recordCall = (id: string, source: string, o: { verdict?: string; error?: boolean } = {}): string => {
  const tool = nextId();
  return [
    line('assistant', [{ type: 'tool_use', id: tool, name: 'Bash', input: { command: `node .zforge/zforge.mjs checkpoint record --change c1 --id ${id} --source ${source}${o.verdict ? ` --verdict ${o.verdict}` : ''} --summary "s"` } }]),
    line('user', [{ type: 'tool_result', tool_use_id: tool, is_error: o.error === true, content: 'recorded' }]),
  ].join('\n');
};

export const RESULT = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', num_turns: 2, total_cost_usd: 0.5 });

export const stream = (...parts: string[]): string =>
  `${[JSON.stringify({ type: 'system', subtype: 'init', apiKeySource: 'ANTHROPIC_API_KEY' }), ...parts, RESULT].join('\n')}\n`;
