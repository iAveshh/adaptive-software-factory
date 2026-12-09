import type { FactoryConfig, Harness } from '../config/schema.js';

export interface InstallFile { path: string; content: string }

export interface CoreBundle {
  skills: { name: string; content: string }[];
  agents: { name: string; content: string }[];
  agentsMd: string;
}

export interface HeadlessOpts {
  /** The caller applies this when spawning; the adapter does not use it. */
  cwd: string;
  model?: string;
  advisorEnabled: boolean;
  maxTurns?: number;
  maxBudgetUsd?: number;
  allowedBashPrefixes?: string[];
  /** Copilot equivalent of allowedBashPrefixes. */
  allowedShellPrefixes?: string[];
}

export interface HarnessAdapter {
  id: Harness;
  advisor: 'native' | 'fallback';
  minVersion: string | null;
  ciSecretName: string;
  /** False when the harness reports no USD cost; `cost record` then stores `{costUsd:0,reported:false}`. */
  costReporting: boolean;
  /** Shell lines the CI workflow runs before the harness step (install, version check); may depend on the config. */
  ciSetup?: string[] | ((config: FactoryConfig) => string[]);
  headless(prompt: string, opts: HeadlessOpts): { command: string; args: string[]; env: Record<string, string> };
  parseRun(stdout: string): { costUsd: number | null; raw: string; isError: boolean };
  installFiles(core: CoreBundle, config: FactoryConfig): InstallFile[];
}
