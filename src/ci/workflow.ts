import { stringify } from 'yaml';
import { hasCiAgent, type FactoryConfig } from '../config/schema.js';
import type { CiAuth, HarnessAdapter } from '../harness/types.js';
import {
  CONFIG_SCRIPT, HEALTH_SCRIPT, PROMPT_PLACEHOLDER, RESOLVE_SCRIPT, STALE_SCRIPT, TICKET_SCRIPT, agentSecretCheck,
  STEP_SHELL, type LoopMode, deployHarnessScript, restoreStepScript, deployStepScript, depsScript, harnessCommand, predeployScript, runHarnessScript,
} from './script.js';
import { stackCommandPrefixes } from './prefixes.js';
import { commandsFingerprint, signInFingerprint } from './sign-in.js';

export { stackCommandPrefixes };

/**
 * Every third-party action the workflow uses, with its ref. These are MAJOR-VERSION TAGS, which a tag move can
 * silently change. The installer / onboarding MUST replace them with full commit SHAs (a SHA cannot be fabricated
 * here); a test asserts every `uses:` is listed here with an explicit ref.
 *
 * v7 of all three is node24, so self-hosted runners need 2.327.1 or later. They ran on GitHub-hosted runners in the
 * 2026-12-11 trial (acceptance/phase1-results.md, step 0.xxii); self-hosted runners were not tried.
 */
export const PINNED_ACTIONS = {
  'actions/checkout': 'actions/checkout@v7',
  'actions/setup-node': 'actions/setup-node@v7',
  'actions/upload-artifact': 'actions/upload-artifact@v7',
} as const;

type Step = Record<string, unknown>;

const TEMP = '${{ runner.temp }}';
const SKIP_GUARD = "env.FACTORY_SKIP != '1'";

// Expressions live only in `if:` and `env:` (never in `run:`), see script.ts.
const RUN_IF = [
  "(github.event_name == 'issues' && github.event.label.name == 'factory' && github.event.sender.type != 'Bot')",
  "(github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository" +
    " && github.event.sender.type != 'Bot'" +
    " && (github.event.action == 'synchronize' || startsWith(github.event.label.name, 'factory:')))",
  "(github.event_name == 'issue_comment' && github.event.issue.pull_request" +
    " && github.event.sender.type != 'Bot'" +
    " && startsWith(github.event.comment.body, '/factory')" +
    " && (github.event.comment.author_association == 'OWNER'" +
    " || github.event.comment.author_association == 'MEMBER'" +
    " || github.event.comment.author_association == 'COLLABORATOR'))",
].join(' || ');

export interface RenderOptions {
  /** Maps a PINNED_ACTIONS ref (`owner/repo@tag`) to a 40-hex commit SHA; that action is then rendered as `owner/repo@<sha>`. */
  pins?: Record<string, string> | undefined;
  /** Ships the scripts' comment lines too. For tests, which check that leaving them out changes nothing bash reads. */
  keepComments?: boolean;
}

/** GitHub does not run a workflow file over 500 KB (docs.github.com/en/actions/reference/limits). */
export const WORKFLOW_MAX_BYTES = 500_000;

// Whole lines only. A line inside a quoted string or heredoc that starts with # would go too: no script has one
// (test/workflow.test.ts, "workflow size").
const withoutComments = (script: string): string => script.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

let activePins: Record<string, string> = {};
const pinned = (ref: string): string => {
  const sha = activePins[ref];
  return sha === undefined ? ref : `${ref.slice(0, ref.indexOf('@'))}@${sha}`;
};

function validatePins(pins: Record<string, string>): void {
  const known = new Set<string>(Object.values(PINNED_ACTIONS));
  for (const [k, v] of Object.entries(pins)) {
    if (!known.has(k)) throw new Error(`unknown action pin key ${JSON.stringify(k)}; expected one of ${[...known].join(', ')}`);
    if (typeof v !== 'string' || !/^[0-9a-f]{40}$/.test(v)) throw new Error(`pin for ${k} must be a 40-character lowercase hex commit SHA`);
  }
}

const checkout = (): Step => ({ uses: pinned(PINNED_ACTIONS['actions/checkout']), with: { 'fetch-depth': 0, 'persist-credentials': false } });
// package-manager-cache off: from v5 setup-node caches npm on its own when package.json names it, and a cache that
// agent-authored code can fill is a way to poison a later job.
const setupNode = (): Step => ({ uses: pinned(PINNED_ACTIONS['actions/setup-node']), with: { 'node-version': 22, 'package-manager-cache': false } });

const EVENT_ENV = {
  EVENT_NAME: '${{ github.event_name }}',
  ISSUE_NUMBER: '${{ github.event.issue.number }}',
};

/** Steps shared by the run and deploy jobs, up to (not including) the harness step. */
function prepSteps(config: FactoryConfig, adapter: HarnessAdapter, withStale: boolean): Step[] {
  const steps: Step[] = [
    checkout(),
    setupNode(),
    {
      id: 'config', name: 'Take factory.yaml from the default branch',
      env: { DEFAULT_BRANCH: '${{ github.event.repository.default_branch }}', GH_TOKEN: '${{ github.token }}', FACTORY_COMMANDS: commandsFingerprint(config) },
      run: CONFIG_SCRIPT,
    },
    {
      id: 'resolve', name: 'Resolve change id and check out factory branch',
      env: {
        ...EVENT_ENV,
        PR_NUMBER: '${{ github.event.pull_request.number }}',
        PR_HEAD_REF: '${{ github.event.pull_request.head.ref }}',
        DEFAULT_BRANCH: '${{ github.event.repository.default_branch }}',
        GH_TOKEN: '${{ github.token }}',
      },
      run: RESOLVE_SCRIPT,
    },
    {
      id: 'ticket', name: 'Fetch ticket text to a file', if: SKIP_GUARD,
      env: { ...EVENT_ENV, FACTORY_TICKET: `${TEMP}/ticket.md`, GH_TOKEN: '${{ github.token }}' },
      run: TICKET_SCRIPT,
    },
  ];
  if (withStale) {
    steps.push({
      id: 'stale', name: 'Remove stale approval labels',
      if: `${SKIP_GUARD} && github.event_name == 'pull_request' && github.event.action == 'synchronize'`,
      env: { BEFORE_SHA: '${{ github.event.before }}', AFTER_SHA: '${{ github.event.after }}', GH_TOKEN: '${{ github.token }}' },
      run: STALE_SCRIPT,
    });
  }
  // No CI agent (a local-only team): nothing to install.
  const setup = !hasCiAgent(config) ? undefined : typeof adapter.ciSetup === 'function' ? adapter.ciSetup(config, { shellPrefixes: stackCommandPrefixes(config) }) : adapter.ciSetup;
  if (setup && setup.length > 0) {
    // Runs BEFORE resolve (before the PR branch is checked out), from RUNNER_TEMP with npm config neutralised, so an
    // agent-committed .npmrc or package.json cannot redirect the registry or script shell.
    steps.splice(3, 0, {
      id: 'harness-setup', name: 'Install and check the harness',
      if: "github.event_name != 'pull_request' || startsWith(github.event.pull_request.head.ref, 'factory/')",
      // Two different paths: npm exits when user and global config are the same file. The second does not exist and
      // only root could create it.
      env: { NPM_CONFIG_USERCONFIG: '/dev/null', NPM_CONFIG_GLOBALCONFIG: '/nonexistent/factory-npmrc' },
      run: ['set -euo pipefail', 'cd "$RUNNER_TEMP"', ...setup].join('\n') + '\n',
    });
  }
  return steps;
}

/** The env variable of `auth.env` that holds the agent secret, or null (copilot-org). Fails closed on any other shape. */
function credentialEnv(auth: CiAuth): string | null {
  // Only an expression can reach a secret; a model id or URL that merely contains "secrets." is plain text.
  const refs = Object.entries(auth.env).filter(([, v]) => v.includes('${{'));
  if (auth.secretName === null) {
    if (refs.length > 0) throw new Error('sign-in without a secret must not reference one');
    return null;
  }
  if (refs.length !== 1 || refs[0]![1] !== `\${{ secrets.${auth.secretName} }}`) {
    throw new Error(`sign-in must hold exactly its one secret ${auth.secretName}`);
  }
  return refs[0]![0];
}

/**
 * The push range of a pull_request synchronize event (empty for other events): the loop of a locally run change stamps a
 * pushed spec or plan with its own date (stamp_push).
 */
const PUSH_RANGE_ENV = (): Record<string, string> => ({ BEFORE_SHA: '${{ github.event.before }}', AFTER_SHA: '${{ github.event.after }}' });

/**
 * runJob: the run job's agent step, which also runs the loop of a change labelled factory:local (FACTORY_LOCAL=1, set by
 * resolve) in local mode. For such a change GitHub gives it an EMPTY credential (the expression below), so no model
 * credential reaches the runner; the script refuses to go on if one arrives anyway, and never starts the agent then.
 */
function harnessStep(config: FactoryConfig, adapter: HarnessAdapter, auth: CiAuth, script: (cmd: string, head: string, credential: string | null, projectCommands: string[], transient: readonly string[], mode: LoopMode) => string, extraIf = '', runJob = false): Step {
  // Throws for adapters without a headless implementation; the error propagates to the caller.
  const prefixes = stackCommandPrefixes(config);
  const entry = config.agents[0]!;
  const cred = credentialEnv(auth);
  const h = adapter.headless(PROMPT_PLACEHOLDER, {
    cwd: '.', advisorEnabled: config.advisor.enabled && auth.advisor, allowedBashPrefixes: prefixes, allowedShellPrefixes: prefixes,
    ...(entry.model === undefined ? {} : { model: entry.model }),
    secretEnvVars: cred === null ? [] : [cred],
  });
  const fixed = harnessFixedEnv(config, cred);
  for (const k of [...Object.keys(auth.env), ...Object.keys(h.env)]) {
    if (k in fixed) throw new Error(`the harness env may not override ${k}`);
  }
  for (const k of Object.keys(h.env)) if (k in auth.env) throw new Error(`the harness env may not override ${k}`);
  const authEnv = { ...auth.env };
  if (runJob && cred !== null) authEnv[cred] = `\${{ env.FACTORY_LOCAL != '1' && secrets.${auth.secretName} || '' }}`;
  return {
    id: 'harness', name: 'Run the factory harness', if: SKIP_GUARD + extraIf,
    // The only places the agent credential appears: this step, in the run and deploy jobs, under the env name the
    // adapter's ciAuth gives it.
    env: { ...fixed, ...authEnv, ...h.env, ...(runJob ? PUSH_RANGE_ENV() : {}) },
    run: script(harnessCommand(h), cred === null ? '' : agentSecretCheck(cred, auth.secretName!, runJob), cred, prefixes, adapter.transientEventTypes ?? [], runJob ? 'either' : 'agent'),
  };
}

function harnessFixedEnv(config: FactoryConfig, cred: string | null): Record<string, string> {
  return {
    // GH_TOKEN stays for every sign-in: the trusted gh calls use it, and copilot-org signs in with it.
    GH_TOKEN: '${{ github.token }}',
    DEFAULT_BRANCH: '${{ github.event.repository.default_branch }}',
    FACTORY_CONFIG: `${TEMP}/factory.yaml`,
    FACTORY_STATE_DIR: TEMP,
    FACTORY_TICKET: `${TEMP}/ticket.md`,
    // Compared with factory.yaml before the agent starts (sign-in-check).
    FACTORY_SIGN_IN: signInFingerprint(config),
    // The NAME of the credential variable, so the failure reports can blank its value whatever it is called.
    FACTORY_CREDENTIAL_ENV: cred ?? '',
  };
}

/**
 * Step `harness` of the run job when factory.yaml has no CI agent (`agents: []`): the loop in local mode, with no
 * credential and no agent; it checks what members pushed with `factory run` (the command `false` is never started:
 * run_harness refuses in local mode).
 */
function noAgentHarnessStep(config: FactoryConfig): Step {
  const prefixes = stackCommandPrefixes(config);
  return {
    id: 'harness', name: 'Run the factory harness (no CI agent)', if: SKIP_GUARD,
    env: { ...harnessFixedEnv(config, null), ...PUSH_RANGE_ENV() },
    run: runHarnessScript('false', '', null, prefixes, [], 'local'),
  };
}

/** Trusted dependency install BEFORE the harness: NO secrets and no token in its env (install scripts run repo code). */
function depsStep(config: FactoryConfig): Step[] {
  const cmd = config.stack.installCommand;
  if (cmd === undefined) return [];
  stackCommandPrefixes(config);
  return [{ id: 'deps', name: 'Install dependencies (no secrets, isolated from later steps)', if: SKIP_GUARD, run: depsScript(cmd) }];
}

/** Uploads the evidence files the trusted persist step staged (never the agent-writable workspace folder). */
const artifactStep = (): Step => ({
  name: 'Upload the evidence artifact', if: 'always()',
  uses: pinned(PINNED_ACTIONS['actions/upload-artifact']),
  with: {
    name: 'factory-evidence-${{ github.job }}-${{ github.run_id }}-${{ github.run_attempt }}',
    path: `${TEMP}/factory-evidence-artifact`,
    'if-no-files-found': 'ignore',
  },
});

/** The run job's verified CODE SIG (job output, written by the trusted harness shell). */
const VERIFIED_CODE = '${{ needs.run.outputs.code }}';

const TRUSTED_ENV = (): Record<string, string> => ({
  GH_TOKEN: '${{ github.token }}',
  DEFAULT_BRANCH: '${{ github.event.repository.default_branch }}',
  FACTORY_CONFIG: `${TEMP}/factory.yaml`,
  FACTORY_STATE_DIR: TEMP,
  FACTORY_TICKET: `${TEMP}/ticket.md`,
});

/** Render .github/workflows/factory.yml. Throws if the adapter cannot run headless. */
export function renderWorkflow(config: FactoryConfig, adapter: HarnessAdapter, opts: RenderOptions = {}): string {
  const pins = opts.pins ?? {};
  validatePins(pins);
  activePins = pins;
  try {
    const yaml = renderDoc(config, adapter, opts.keepComments === true ? (s) => s : withoutComments);
    const bytes = Buffer.byteLength(yaml);
    if (!opts.keepComments && bytes > WORKFLOW_MAX_BYTES) {
      throw new Error(`the rendered workflow is ${bytes} bytes; GitHub does not run a workflow file over 500 KB`);
    }
    return yaml;
  } finally {
    activePins = {};
  }
}

// A function, so that no object is shared in the document (the YAML writer would emit an anchor and alias).
const workflowPermissions = (): Record<string, string> => ({ contents: 'write', 'pull-requests': 'write', issues: 'write' });

function renderDoc(config: FactoryConfig, adapter: HarnessAdapter, ship: (script: string) => string): string {
  // No CI agent (agents: [], a local-only team): no agent step, no credential and no deploy agent step. The deploy
  // step's own checkpoint check refuses a deploy whose pre-deploy checkpoint was not recorded.
  const auth = hasCiAgent(config) ? adapter.ciAuth(config.agents[0]!) : null;
  const run = auth === null ? noAgentHarnessStep(config) : harnessStep(config, adapter, auth, runHarnessScript, '', true);
  // A change labelled factory:local never runs the deploy agent: predeploy refuses a missing pre-deploy checkpoint.
  const deployAgent = auth === null ? [] : [harnessStep(config, adapter, auth, deployHarnessScript, " && steps.predeploy.outputs.need_agent == '1' && env.FACTORY_LOCAL != '1'")];
  const authPermissions = auth?.permissions ?? {};
  // A job-level block replaces the workflow's, so a sign-in that needs more (copilot-org) gets the whole set again.
  const agentJobPermissions = (): Record<string, unknown> =>
    Object.keys(authPermissions).length === 0 ? {} : { permissions: { ...workflowPermissions(), ...authPermissions } };
  const deploySecrets: Record<string, string> = {};
  for (const n of config.deploy.secrets) deploySecrets[n] = `\${{ secrets.${n} }}`;
  const doc = {
    name: 'factory',
    on: {
      issues: { types: ['labeled'] },
      pull_request: { types: ['labeled', 'synchronize'] },
      issue_comment: { types: ['created'] },
      schedule: [{ cron: '17 5 * * 1' }],
    },
    permissions: workflowPermissions(),
    concurrency: {
      // Keyed on the change id. issue_comment payloads do not carry the PR head ref, so there the group is the PR
      // number (pr-<n>) and may not serialise against runs keyed on the head ref; see docs/workflow.md.
      group:
        "factory-${{ github.event_name == 'schedule' && 'health' || github.event.pull_request.head.ref || " +
        "(github.event.issue.pull_request && format('pr-{0}', github.event.issue.number)) || " +
        "format('factory/issue-{0}', github.event.issue.number) }}",
      'cancel-in-progress': false,
    },
    jobs: {
      run: {
        if: RUN_IF,
        ...agentJobPermissions(),
        'runs-on': 'ubuntu-latest',
        'timeout-minutes': 60,
        // code: the CODE SIG of the verified tip (set with stage=deploy); the deploy job deploys only that code.
        outputs: { stage: '${{ steps.harness.outputs.stage }}', code: '${{ steps.harness.outputs.code }}' },
        steps: [...prepSteps(config, adapter, true), ...depsStep(config), run, artifactStep()],
      },
      deploy: {
        needs: 'run',
        if: "needs.run.outputs.stage == 'deploy'",
        // With deploy.approval: environment (default) this environment's required reviewers are the approval gate
        // (deploy-gate refuses one without them). With label the gate is factory:deploy-approved in the stage machine,
        // and the environment may have no reviewers.
        environment: config.deploy.environment,
        // actions: read lets predeploy's deploy-gate read the environment's protection rules. A job block replaces the
        // workflow's, so the whole set is listed.
        permissions: { ...workflowPermissions(), ...authPermissions, actions: 'read' },
        'runs-on': 'ubuntu-latest',
        'timeout-minutes': 30,
        steps: [
          ...prepSteps(config, adapter, false),
          // Trusted checks FIRST (no secrets): the stage must be deploy and the evidence complete; outputs the
          // verified remote tip.
          { id: 'predeploy', name: 'Check stage and evidence before deploy', if: SKIP_GUARD, env: { ...TRUSTED_ENV(), FACTORY_VERIFIED_CODE: VERIFIED_CODE, FACTORY_JOB_ENVIRONMENT: config.deploy.environment }, run: predeployScript(auth === null) },
          // The agent runs only to record a missing pre-deploy checkpoint; it never runs the deploy.
          ...deployAgent,
          // Trusted (no deploy secrets): the tree := the verified remote tip, with no untracked or ignored file.
          {
            id: 'restore', name: 'Restore the verified tree', if: SKIP_GUARD,
            env: { ...TRUSTED_ENV(), FACTORY_VERIFIED_TIP: '${{ steps.predeploy.outputs.tip }}', FACTORY_VERIFIED_CODE: VERIFIED_CODE },
            run: restoreStepScript(),
          },
          // AFTER the agent step, so the agent cannot alter the installed dependencies the deploy uses.
          ...depsStep(config),
          {
            // Environment secrets reach ONLY this trusted step (deploy.secrets), never the agent step.
            id: 'deploy', name: 'Deploy (trusted)', if: SKIP_GUARD,
            env: { ...TRUSTED_ENV(), FACTORY_VERIFIED_TIP: '${{ steps.predeploy.outputs.tip }}', FACTORY_VERIFIED_CODE: VERIFIED_CODE, ...deploySecrets },
            run: deployStepScript(config.deploy.secrets),
          },
          artifactStep(),
        ],
      },
      health: {
        if: "github.event_name == 'schedule'",
        permissions: { contents: 'read' },
        'runs-on': 'ubuntu-latest',
        'timeout-minutes': 5,
        steps: [
          checkout(), setupNode(),
          { name: 'Validate factory config', env: { DEFAULT_BRANCH: '${{ github.event.repository.default_branch }}' }, run: HEALTH_SCRIPT },
        ],
      },
    },
  };
  // Every run step uses the trusted shell (no BASH_ENV / ENV startup file); see STEP_SHELL.
  for (const job of Object.values(doc.jobs) as { steps: Step[] }[]) {
    job.steps = job.steps.map((st) => (typeof st['run'] === 'string' ? { ...st, run: ship(st['run']), shell: STEP_SHELL } : st));
  }
  return stringify(doc, { lineWidth: 0 });
}
