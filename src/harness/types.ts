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
}

export interface HarnessAdapter {
  id: Harness;
  advisor: 'native' | 'fallback';
  minVersion: string | null;
  ciSecretName: string;
  /** Shell lines the CI workflow runs before the harness step (install, version check). */
  ciSetup?: string[];
  headless(prompt: string, opts: HeadlessOpts): { command: string; args: string[]; env: Record<string, string> };
  parseRun(stdout: string): { costUsd: number | null; raw: string; isError: boolean };
  installFiles(core: CoreBundle, config: FactoryConfig): InstallFile[];
}
