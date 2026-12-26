// What a truthful Claude Code run shows, for the stub agents: for each checkpoint record the run added, the answer and
// then the `checkpoint record` call, before the result line. Arguments: the checkpoints.json from before the run, the one
// now, the result fixture. AGENT_NO_ANSWER=<stage>: the calls without the answers. AGENT_STOP=<stage>: the reviewer
// answers STOP and the agent goes on as if it had not.
import { existsSync, readFileSync } from 'node:fs';

const [was, now, fixture] = process.argv.slice(2);
const list = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : []);
const seen = new Set(list(was).map((r) => JSON.stringify(r)));
const added = list(now).filter((r) => !seen.has(JSON.stringify(r)));
const stage = process.env.ZFORGE_STAGE;
const stop = process.env.AGENT_STOP === stage;
const out = [];
let n = 0;
const line = (type, content) => out.push(JSON.stringify({ type, message: { role: type, content: [content] }, parent_tool_use_id: null }));
const reviewer = (text) => {
  const id = `toolu_${++n}`;
  line('assistant', { type: 'tool_use', id, name: 'Agent', input: { subagent_type: 'reviewer' } });
  line('user', { type: 'tool_result', tool_use_id: id, content: text });
};
if (stop) reviewer('STOP\nThe migration drops the accounts table.');
for (const r of added) {
  if (r.advisorError !== undefined) continue;
  if (process.env.AGENT_NO_ANSWER !== stage) {
    if (r.source === 'advisor') {
      const id = `toolu_${++n}`;
      line('assistant', { type: 'server_tool_use', id, name: 'advisor', input: {} });
      line('assistant', { type: 'advisor_tool_result', tool_use_id: id, content: { type: 'advisor_result', text: 'fine' } });
    } else reviewer('APPROVE\nfine');
  }
  const id = `toolu_${++n}`;
  line('assistant', { type: 'tool_use', id, name: 'Bash', input: { command: `node .zforge/zforge.mjs checkpoint record --change c --id ${r.id} --source ${r.source}` } });
  line('user', { type: 'tool_result', tool_use_id: id, content: 'recorded' });
}
const result = readFileSync(fixture, 'utf8');
process.stdout.write(out.length === 0 ? result : `${out.join('\n')}\n${JSON.stringify(JSON.parse(result))}\n`);
