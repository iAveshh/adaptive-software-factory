// The harness step of a project with a GitHub App, executed: which programs the App's token reaches.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parse, stringify } from 'yaml';
import { zforgeConfigSchema } from '../src/config/schema.js';
import { getAdapter } from '../src/harness/index.js';
import { renderWorkflow } from '../src/ci/workflow.js';
import { useWorkflowExecBundle, ZFORGE_YAML, logOf, scenario } from './helpers/workflow-exec.js';
import type { Obj, Scn } from './helpers/workflow-exec.js';

useWorkflowExecBundle();

const TOKEN = 'ghs_the-app-voice-token';
const APP = { slug: 'zforge-acme', clientId: 'Iv23liAbCdEf', botId: 4242 };
const extra = (o: Obj): Obj => ({ ...o, stack: { ...o['stack'], formatCommand: 'echo fmt' }, network: { mode: 'report' }, github: { app: APP }, aiReview: { enabled: true, secondLook: { enabled: true }, e2e: { start: 'node s.js', ready: 'http://localhost:8787/', use: ['api'], command: 'echo e2e' } } });
const wfApp = parse(renderWorkflow(zforgeConfigSchema.parse(extra(parse(readFileSync(ZFORGE_YAML, 'utf8')) as Obj)), getAdapter('claude-code'))) as Obj;
const yaml = (fresh: string): string => stringify(extra(parse(fresh) as Obj));
/** The network set-up step is not run here (it needs root): the harness step runs with the limit off. */
const noNet = (x: string): string => x.replace('FX_NET=1\n', '');
const AT = String(Math.floor(Date.now() / 1000));
/** Every agent program (builder, reviewer, second look) writes the names of its variables that hold the token. */
const AGENT = 'echo "holds agent ${REVIEWER_RUN:-builder}:$(env | grep -F "$ENV_NAMES" | grep -v "^ENV_NAMES=" | cut -d= -f1 | tr "\\n" ",")" >> "$LOG"; mkdir -p zforge-work/review; ' +
  'echo \'{"findings":[{"id":"f1","severity":"high","file":"legit.txt","title":"t","body":"b"}]}\' > zforge-work/review/findings.json; echo \'{"passed":1,"failed":0}\' > zforge-work/review/e2e.json; cat "$FIXTURE"';

function run(name: string, stages: string, env: NodeJS.ProcessEnv = {}, agent = AGENT): Scn {
  const s = scenario(name, 'fake', agent, {
    STUB_PR: '42', STAGES: stages, ENV_NAMES: TOKEN, ZFORGE_GITHUB_VOICE_TOKEN: TOKEN, ZFORGE_VOICE_SLUG: APP.slug, ZFORGE_GITHUB_APP_BOT_ID: '4242', ZFORGE_VOICE_AT: AT, ...env,
  }, { preBranch: true, wf: wfApp, yaml });
  expect(s.run('run', {}, noNet), s.out()).toBe(0);
  return s;
}
const holds = (s: Scn): Map<string, string> => new Map([...logOf(s).matchAll(/^holds ([^:]*):(.*?):?$/gm)].map((m) => [m[1]!.trim(), m[2]!.replace(/[,:]$/, '')]));

describe("the App's token in the harness step", { timeout: 120_000 }, () => {
  it('is in no variable of the builder, the tests or the format command', () => {
    const h = holds(run('voice-build', 'verify,done'));
    const of = (start: string): [string, string][] => [...h].filter(([k]) => k.startsWith(start));
    for (const what of ['agent builder', 'run-tests', 'run-format']) {
      expect(of(what).length, `${what}: ${[...h.keys()].join(' | ')}`).toBeGreaterThan(0);
      for (const [, names] of of(what)) expect(names, what).toBe('');
    }
  });
  it('is in no variable of the reviewer, the second look or the app under review', () => {
    const h = holds(run('voice-review', 'ai-review,await-decision', { SL_COUNT: '1' }));
    const of = (start: string): [string, string][] => [...h].filter(([k]) => k.startsWith(start));
    for (const what of ['agent 1', 'agent 2', 'review e2e start', 'review e2e command', 'review record']) {
      expect(of(what).length, `${what}: ${[...h.keys()].join(' | ')}`).toBeGreaterThan(0);
      for (const [, names] of of(what)) expect(names, what).toBe('');
    }
  });
  it('is not among the names handed to the account of the building agent', () => {
    const s = scenario('voice-names', 'fake', AGENT, { STUB_PR: '42', STAGES: 'done', ZFORGE_GITHUB_VOICE_TOKEN: TOKEN }, { preBranch: true, wf: wfApp, yaml });
    expect(s.run('run', {}, (x) => noNet(x).replace('UNSET_FOR_TESTS=', 'echo "NAMES:$(net_agent_names)" >> "$LOG"\nUNSET_FOR_TESTS=')), s.out()).toBe(0);
    const names = /^NAMES:(.*)$/m.exec(logOf(s))![1]!.split(',');
    expect(names).toContain('GH_TOKEN');
    expect(names).not.toContain('ZFORGE_GITHUB_VOICE_TOKEN');
    expect(names).not.toContain('ZFORGE_VOICE');
  });
  it('a run without the token, or with the key of an App of another name, says so once and goes on', () => {
    const none = run('voice-none', 'done', { ZFORGE_GITHUB_VOICE_TOKEN: '', ZFORGE_VOICE_SLUG: '' });
    const out = (s: Scn): string => readFileSync(`${s.dir}/resolve.out`, 'utf8');
    expect(out(none).match(/::warning::/g)).toHaveLength(1);
    expect(out(none)).toContain('zforge got no token of its GitHub App zforge-acme');
    const renamed = run('voice-slug', 'done', { ZFORGE_VOICE_SLUG: 'renamed-app' });
    expect(out(renamed)).toContain('the key is of the GitHub App renamed-app, but zforge.yaml names zforge-acme');
    expect(out(run('voice-fine', 'done'))).not.toContain('::warning::');
  });
});
