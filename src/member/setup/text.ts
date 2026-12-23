// The texts of `factory setup`: its last lines and the description of its pull request.
import { shownProblem } from '../../cli/settings.js';
import { agentSecretName, hasCiAgent, type FactoryConfig } from '../../config/schema.js';
import type { InstallResult } from '../../install/install.js';
import type { Change, Look } from '../github-setup.js';
import { code, fenced, say } from '../rewrite.js';
import type { Done } from './apply.js';
import type { Answers, Context, Runs } from './context.js';

/** What is said when the test command only says yes. */
export const UNTESTED = 'No tests run: the test command is `true`, so every change counts as tested. Set the real command with `factory settings set stack.testCommand <command>`.';
export const untested = (cfg: FactoryConfig): boolean => cfg.stack.testCommand.trim() === 'true';

/** `ownForm`: the project has its own form of that name, so the factory's form is not there. */
export function sayTicket(x: Context, local: boolean, ownForm: boolean): void {
  const form = ownForm ? '' : '?template=factory-change.yml';
  say(`Start your first ticket: open https://github.com/${x.p.repo}/issues/new${form} and add the label factory.`);
  if (local) say('Then, in a clone of the project, run: factory run --issue <its number>');
}

export const missingSecrets = (names: string[]): string => (names.length === 1 ? `The secret ${names[0]!} is not set` : `The secrets ${names.join(' and ')} are not set`);
export const unreadSecrets = (names: string[]): string => (names.length === 1 ? `Whether the secret ${names[0]!} is set` : `Whether the secrets ${names.join(' and ')} are set`) + ' could not be read';

/** What cannot run without them: without the agent's secret nothing, without a deploy's only the deploy. */
export const stops = (names: string[], cfg: FactoryConfig): string =>
  (hasCiAgent(cfg) && names.includes(agentSecretName(cfg.agents[0]!) ?? '') ? 'no change can run' : 'no deploy can run');

// ---------- the pull request ----------

const AGENTS: Record<Runs, string> = {
  key: 'GitHub runs them, paid with an Anthropic API key',
  licence: "GitHub runs them, paid with one person's Claude subscription",
  local: "each team member's own computer",
};

interface Text { answers: Answers; warning: string | undefined; cfg: FactoryConfig; installed: InstallResult; owner: string; paths: string[]; missing: string[]; unread: boolean; found: Look; done: Done; admin: boolean }

export function pullText(t: Text): string {
  const { answers: a, cfg } = t;
  const lines = ['This adds the software factory to the project. `factory setup` wrote it. Nothing changes until you merge it.'];
  const section = (title: string, body: string[]): void => {
    if (body.length > 0) lines.push('', `## ${title}`, '', ...body);
  };
  const until = t.missing.length > 0 ? stops(t.missing, cfg).replace(/^no/, 'No') : '';
  if (t.missing.length > 0) lines.push('', `**${missingSecrets(t.missing)}. ${until} until then.** After the merge, \`factory setup\` sets it.`);
  if (t.unread) lines.push('', '**Whether the secret is set could not be read.** An admin runs `factory setup` after the merge.');
  if (t.done.unreadSecret.length > 0) lines.push('', `**${unreadSecrets(t.done.unreadSecret)}.** After the merge, \`factory setup\` looks again.`);
  if (untested(cfg)) lines.push('', `**${UNTESTED}**`);
  const command = (s: string): string => code(shownProblem(s));
  const stack = cfg.stack;
  section('Your answers', [
    `- Tests: ${command(stack.testCommand)}`,
    ...(stack.installCommand === undefined ? [] : [`- Install: ${command(stack.installCommand)}`]),
    ...(stack.buildCommand === undefined ? [] : [`- Build: ${command(stack.buildCommand)}`]),
    `- AI agents: ${AGENTS[a.runs]}`,
    a.deploy === null ? '- Deploy: none' : `- Deploy: ${command(a.deploy.command)} in the GitHub environment ${command(a.deploy.environment)}, approved ${a.deploy.approval === 'label' ? 'with the label `factory:deploy-approved` (weaker)' : 'by a reviewer'}`,
    a.highRisk.length > 0 && a.reviewers.length > 0 ? `- A person approves every change in: ${a.highRisk.map(command).join(', ')}` : '- No folder needs a person\'s approval',
    ...(a.reviewers.length === 0 ? [] : [`- Reviewers: ${a.reviewers.map(command).join(', ')}`]),
    `- Owner of the factory's files (GitHub's CODEOWNERS file asks for their review when those change): ${command(t.owner)}`,
    ...(t.paths.length > 0 && (a.highRisk.length === 0 || a.reviewers.length === 0)
      ? [`- ${t.paths.map(command).join(', ')} look risky, but no approval is asked there: it needs a reviewer, who on the members' own computers must be someone else than the member.`] : []),
  ]);
  const list = (changes: Change[]): string[] => changes.map((c) => `- ${c.what.replace(/ \(gh asks.*$/, '')}`);
  if (!t.admin) section('GitHub settings an admin still has to make', [...list(t.found.changes), ...t.found.unknown.map((u) => `- check or set: ${u}`)]);
  else {
    section('GitHub settings made', list(t.done.made));
    section('GitHub settings not made yet', [...[...t.done.refused, ...(t.done.failed === undefined ? [] : [t.done.failed])].map((f) => `- ${f.change.what}: ${f.why}`), ...list(t.done.left)]);
  }
  section('Already there and left as it is', t.found.differs.map((d) => `- ${d.what}: ${d.link}`));
  section('Your own files, left alone', t.installed.skipped.map((f) => `- ${code(f)}`));
  // The installer speaks of its own --force for a file of the project's own, which is listed above.
  const warnings = t.installed.warnings.filter((w) => !t.installed.skipped.some((f) => w.startsWith(`${f}: local edits`)));
  // With answered commands the installer says nothing of the project itself.
  if (t.warning !== undefined && !warnings.some((w) => w.includes(t.warning!))) warnings.push(t.warning);
  section('Warnings', warnings.length === 0 ? [] : fenced(warnings.map(shownProblem).join('\n'), 'text'));
  section('Settings your project suggests', t.installed.suggestions.flatMap((s) => [`- ${code(s.setting)}: ${shownProblem(s.why)}`, ...(s.yaml === undefined ? [] : fenced(shownProblem(s.yaml), 'yaml').map((l) => `  ${l}`))]));
  section('After the merge', [`- ${t.admin ? 'Run `factory setup` again' : 'An admin runs `factory setup`'}: it adds what is still missing, such as the rule that protects the branch.`, '- Run `factory check` at any time: it lists what is missing or wrong.']);
  return lines.join('\n');
}

export const finish = (x: Context): string => (x.admin ? 'run `factory setup` again to finish' : 'an admin runs `factory setup` to finish');
