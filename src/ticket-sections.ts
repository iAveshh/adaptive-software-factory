/**
 * The sections of a zforge ticket, shared by the GitHub ticket form (zforge install) and the Jira description template
 * (jira.tickets), so the two never drift. The required ones are the sections a Jira description must have before the
 * agent runs.
 */
export interface TicketSection { name: string; description: string; required: boolean }

export const TICKET_SECTIONS: readonly TicketSection[] = [
  { name: 'Problem', description: 'What is wrong or missing today, and for whom?', required: true },
  { name: 'Desired outcome', description: 'What should be true when this is done?', required: true },
  { name: 'Acceptance criteria', description: 'Testable statements, one per line (optional).', required: false },
  { name: 'Links and context', description: 'Related issues, designs, documents (optional).', required: false },
  { name: 'Out of scope', description: 'What this change must not do (optional).', required: false },
];

/** The description template for a Jira ticket (written by zforge install with jira.tickets on). */
export function jiraTemplate(projectKey: string): string {
  return [
    '# Jira ticket template for the software zforge (managed by `zforge install`)',
    '',
    `Write the description of a ${projectKey} ticket with these headings (Jira's "Heading 2"). The required ones must be`,
    'there, or zforge comments on the ticket and does not start.',
    '',
    ...TICKET_SECTIONS.flatMap((s) => [`## ${s.name}`, '', `${s.description}${s.required ? ' (required)' : ''}`, '']),
    'Then add the label `zforge` to the ticket. A person with write access to the repository starts the run on GitHub:',
    `Actions > zforge > Run workflow, change = ${projectKey}-123 (or: gh workflow run zforge.yml -f change=${projectKey}-123).`,
    'zforge comments on the ticket at each step and links the pull request; it never changes the ticket\'s status.',
    '',
  ].join('\n');
}
