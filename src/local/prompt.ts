import type { Tier } from '../config/schema.js';
import type { RunFacts, Stage } from '../gates/gates.js';

/** The values the stage prompt names, as text. The workflow passes shell expansions; stagePrompt passes the values. */
interface PromptParts {
  skill: string;
  changeId: string;
  stage: string;
  pr: string;
  tier: string;
  facts: string;
  projectCommands: string;
  /** FORMAT_NOTE when stack.formatCommand is set, else empty. */
  format: string;
}

/**
 * The one text of the agent's stage prompt. The workflow (src/ci/script.ts, run_harness) renders it with shell
 * expansions inside double quotes, so it must never contain a double quote, `$`, a backtick or a backslash of its own.
 */
export function promptText(p: PromptParts): string {
  return `Run the ${p.skill} skill for change ${p.changeId}. Stage: ${p.stage}. Do this stage, then end. Never wait, poll or schedule anything: a person's approval starts a new run. Pull request: ${p.pr}. Tier: ${p.tier}. Ticket file: factory-work/ticket.md. Put temporary and draft files in factory-work/ (removed after the run). Facts: ${p.facts}. Shell rules: only listed commands are allowed. Run one command per shell call, as the skill writes it, with no ; && || or pipes, and read files with your file tools. A denied call means that command line is not allowed; it does not mean the shell is unavailable, so run the allowed commands one at a time. Apart from the git, gh and factory CLI commands the skill writes, the only project commands you may run are: ${p.projectCommands}. The plan and the build must not rely on any other project command, such as another package script or tool.${p.format}`;
}

/**
 * The prompt's last sentence when stack.formatCommand is set: the workflow's trusted format step formats the change's
 * files after the build and verify runs. It names no command (the agent may not run it).
 */
export const FORMAT_NOTE = ' Formatting: after the build and verify runs the factory formats the files this change touches with the configured format command, so do not plan a formatting step and do not report formatting as unchecked.';

/** The project commands as the prompt lists them (each JSON-quoted, comma-separated), as the workflow's PROJECT_COMMANDS. */
export function projectCommandsText(commands: readonly string[]): string {
  return commands.map((c) => JSON.stringify(c)).join(', ');
}

export const LOCAL_RUN_NOTE = 'Local run: never push; the factory pushes for you.';

/**
 * The agent prompt of one stage: the workflow's FACTORY_PROMPT for the same inputs (test/local-run.test.ts renders the
 * shell and compares), with the local-run note appended for a local run.
 */
export function stagePrompt(o: { skill: string; changeId: string; stage: Stage; pr: number | null; tier: Tier; facts: RunFacts; projectCommands: string; local: boolean; format?: boolean }): string {
  const text = promptText({
    skill: o.skill,
    changeId: o.changeId,
    stage: o.stage,
    pr: o.pr === null ? 'none' : String(o.pr),
    tier: o.tier,
    facts: JSON.stringify(o.facts),
    projectCommands: o.projectCommands,
    format: o.format === true ? FORMAT_NOTE : '',
  });
  return o.local ? `${text} ${LOCAL_RUN_NOTE}` : text;
}
