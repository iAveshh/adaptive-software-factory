// The rendered workflow with the project's GitHub App (github.app): the step that makes its token, and where the token goes.
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { zforgeConfigSchema, type ZforgeConfig } from '../src/config/schema.js';
import { getAdapter } from '../src/harness/index.js';
import { PINNED_ACTIONS, renderWorkflow } from '../src/ci/workflow.js';
import { commandsFingerprint } from '../src/ci/sign-in.js';

type Obj = Record<string, any>;
const APP = { slug: 'zforge-acme', clientId: 'Iv23liAbCdEf', botId: 4242 };
const BASE = {
  client: 'c', harness: 'claude-code', stack: { language: 'ts', testCommand: 'npm test', installCommand: 'npm ci', formatCommand: 'npm run fmt' },
  codeHost: { kind: 'github', defaultBranch: 'main' }, deploy: { adapter: 'command', command: 'echo', environment: 'staging', secrets: ['DEPLOY_TOKEN'] },
  network: { mode: 'enforce' }, aiReview: { enabled: false },
};
const mk = (over: Record<string, unknown> = {}): ZforgeConfig => zforgeConfigSchema.parse({ ...BASE, ...over });
const WIDE = {
  aiReview: { enabled: true, depth: 'thorough', secondLook: { enabled: true }, e2e: { start: 'npm start', ready: 'http://localhost:8787/', use: ['api', 'browser'], command: 'npm run e2e' } },
  ci: { enabled: true }, jira: { projectKey: 'ABC', tickets: true, site: 'x.atlassian.net', email: 'a@b.co' },
};
const adapter = getAdapter('claude-code');
const off = mk();
const on = mk({ github: { app: APP } });
const render = (c: ZforgeConfig, inlinePrelude = true): Obj => parse(renderWorkflow(c, adapter, { inlinePrelude })) as Obj;
const wf = render(on);
const steps = (w: Obj, job: string): Obj[] => w['jobs'][job].steps;
const step = (w: Obj, job: string, id: string): Obj => steps(w, job).find((s) => s['id'] === id)!;
const text = (o: unknown): string => JSON.stringify(o);
const ACTION = PINNED_ACTIONS['actions/create-github-app-token'];

describe('without an App in use', () => {
  it('enabled: false renders as no App does, but for the fingerprint', () => {
    const disabled = mk({ github: { app: { ...APP, enabled: false } } });
    const strip = (y: string): string => y.replace(/ZFORGE_COMMANDS: \w+/g, '');
    expect(strip(renderWorkflow(disabled, adapter))).toBe(strip(renderWorkflow(off, adapter)));
    expect(renderWorkflow(off, adapter)).not.toMatch(/ZFORGE_GITHUB|ZFORGE_VOICE|create-github-app-token/);
  });
  it('the fingerprint covers each part of github.app, and is the old one without it', () => {
    const fp = (app: Obj): string => commandsFingerprint(mk({ github: { app } }));
    const all = [commandsFingerprint(off), fp(APP), fp({ ...APP, enabled: false }), fp({ ...APP, slug: 'other' }), fp({ ...APP, clientId: 'Iv23liZZZZZZ' }), fp({ ...APP, botId: 1 })];
    expect(new Set(all).size).toBe(all.length);
  });
});

describe('the step that makes the token', () => {
  const run = steps(wf, 'run');
  const voice = run.find((s) => s['id'] === 'voice')!;
  it('is the one step that names the key, right after config and before any repository code', () => {
    expect(text(wf).split('ZFORGE_GITHUB_APP_KEY }}').length - 1).toBe(1);
    expect(run.findIndex((s) => s['id'] === 'voice')).toBe(run.findIndex((s) => s['id'] === 'config') + 1);
    expect(voice['uses']).toBe(ACTION);
    expect(voice['continue-on-error']).toBe(true);
    expect(voice['timeout-minutes']).toBe(2);
    expect(voice['if']).toBe("github.event_name != 'pull_request' || startsWith(github.event.pull_request.head.ref, 'zforge/')");
    expect(voice['with']).toEqual({
      'client-id': APP.clientId, 'private-key': '${{ secrets.ZFORGE_GITHUB_APP_KEY }}',
      owner: '${{ github.repository_owner }}', repositories: '${{ github.event.repository.name }}',
      'permission-contents': 'read', 'permission-issues': 'write', 'permission-pull-requests': 'write',
    });
  });
  it('its time is noted by the config step, just before', () => {
    expect(step(wf, 'run', 'config')['run']).toContain('echo "ZFORGE_VOICE_AT=$(date +%s)" >> "$GITHUB_ENV"');
  });
  it('the token reaches the resolve, ticket and harness steps only; no other job names it or the key', () => {
    expect(run.filter((s) => text(s).includes('steps.voice.outputs.token')).map((s) => s['id'])).toEqual(['resolve', 'ticket', 'harness']);
    for (const [name, job] of Object.entries(wf['jobs'] as Obj)) {
      if (name !== 'run') expect(text(job), name).not.toMatch(/ZFORGE_GITHUB_APP_KEY|ZFORGE_GITHUB_VOICE_TOKEN|steps\.voice|create-github-app-token/);
    }
    for (const s of run) {
      if (['resolve', 'ticket', 'harness'].includes(s['id'])) expect(s['env']['ZFORGE_GITHUB_APP_BOT_ID']).toBe('4242');
    }
  });
  it('a SHA pin replaces its tag', () => {
    const sha = 'a'.repeat(40);
    expect(renderWorkflow(on, adapter, { pins: { [ACTION]: sha } })).toContain(`actions/create-github-app-token@${sha}`);
  });
  it('the widest render with the App stays under 460,000 bytes and every script parses', () => {
    const wide = mk({ ...WIDE, github: { app: APP } });
    const y = renderWorkflow(wide, adapter);
    expect(Buffer.byteLength(y)).toBeLessThanOrEqual(460_000);
    for (const job of Object.values((parse(renderWorkflow(wide, adapter, { inlinePrelude: true })) as Obj)['jobs'] as Obj)) {
      for (const s of job.steps as Obj[]) if (typeof s['run'] === 'string') {
        const r = spawnSync('bash', ['-n'], { input: s['run'], encoding: 'utf8' });
        expect(r.stderr, String(s['name'])).toBe('');
      }
    }
  });
});

describe('the token in the harness step', () => {
  const run = step(wf, 'run', 'harness')['run'] as string;
  it('leaves the environment at once, and the tests and the format command get it to blank, not to use', () => {
    expect(run.startsWith('set -euo pipefail\nZFORGE_VOICE="${ZFORGE_GITHUB_VOICE_TOKEN:-}"\nunset ZFORGE_GITHUB_VOICE_TOKEN\n')).toBe(true);
    expect(run).toContain('UNSET_FOR_TESTS="ANTHROPIC_API_KEY ZFORGE_VOICE"');
  });
});

describe('the posts of the steps', () => {
  const run = (w: Obj, id: string): string => String(step(w, 'run', id)['run']);
  const wide = render(mk({ ...WIDE, github: { app: APP } }));

  it('the resolve and ticket comments after the token exists go through zforge say', () => {
    expect(run(wf, 'resolve')).not.toMatch(/gh issue comment "\$ISSUE_NUMBER" --body-file/);
    expect(run(wf, 'resolve').match(/zforge-trusted\.mjs say /g)).toHaveLength(2);
    expect(run(wide, 'ticket')).toContain('zforge-trusted.mjs say --repo "$GITHUB_REPOSITORY" --number "$ZFORGE_PR"');
    expect(run(wide, 'ticket')).not.toContain('gh pr comment "$ZFORGE_PR"');
  });
  it('the harness step opens through create_pr and says the local-run and summary comments by the App', () => {
    for (const w of [wf, wide]) {
      const h = run(w, 'harness');
      expect(h).toContain('create_pr "$t" "${b[@]}" || return 1');
      expect(h).toContain('issue_say "$ISSUE" "$LOCAL_MARK');
      expect(h).not.toContain('gh issue comment "$ISSUE" --body "$LOCAL_MARK');
      expect(h).toContain('tcli say --repo "$GITHUB_REPOSITORY" --number "${PR:-$ISSUE}" --body-file "$out"');
    }
  });
  it('the merge line, the deploy job and the other jobs have no voice token', () => {
    for (const [name, job] of Object.entries(wide['jobs'] as Obj)) {
      if (name === 'run') continue;
      expect(text(job), name).not.toContain('ZFORGE_GITHUB_VOICE_TOKEN');
      expect(text(job), name).not.toContain('steps.voice.');
    }
    expect(Object.keys(wide['jobs'] as Obj)).toEqual(expect.arrayContaining(['line', 'deploy']));
  });
});

describe('the commit author', () => {
  const wide = render(mk({ ...WIDE, github: { app: APP } }));
  const scripts = (w: Obj): [string, string][] => Object.entries(w['jobs'] as Obj).flatMap(([job, j]) => ((j as Obj)['steps'] as Obj[]).filter((s) => typeof s['run'] === 'string').map((s): [string, string] => [`${job}/${String(s['id'] ?? s['name'])}`, String(s['run'])]));

  it("every script that commits with commit-tree has the App's author, in the deploy job too; the committer stays", () => {
    const committing = scripts(wide).filter(([, run]) => run.includes('commit-tree'));
    expect(committing.map(([n]) => n)).toEqual(expect.arrayContaining(['run/harness']));
    expect(committing.some(([n]) => n.startsWith('deploy/'))).toBe(true);
    for (const [name, run] of committing) {
      expect(run, name).toContain("GIT_AUTHOR_NAME='zforge-acme[bot]' GIT_AUTHOR_EMAIL='4242+zforge-acme[bot]@users.noreply.github.com'");
      expect(run, name).not.toContain("GIT_COMMITTER_NAME='zforge-acme[bot]'");
    }
  });
  it("the agent's commits get the App as author and keep their committer, never zforge-bot", () => {
    const agent = scripts(wide).filter(([, run]) => run.includes('git config user.email '));
    expect(agent.length).toBeGreaterThan(0);
    for (const [name, run] of agent) {
      expect(run, name).toContain("git config author.name 'zforge-acme[bot]'\ngit config author.email '4242+zforge-acme[bot]@users.noreply.github.com'");
      expect(run, name).not.toMatch(/git config (user|committer)\.\w+ ["']?zforge/);
    }
  });
  it('nothing of it is rendered with the App off', () => {
    expect(text(render(mk({ ...WIDE, github: { app: { ...APP, enabled: false } } })))).not.toContain('zforge-acme[bot]');
  });
});
