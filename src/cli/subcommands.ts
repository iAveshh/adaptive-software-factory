export const SUBCOMMANDS = [
  'validate-config',
  'classify',
  'next-stage',
  'evidence init',
  'evidence write',
  'evidence verify',
  'checkpoint record',
  'checkpoint check',
  'deploy',
  'hook stop',
  'hook pre-deploy',
  'facts',
  'cost record',
] as const;
export type Subcommand = (typeof SUBCOMMANDS)[number];
