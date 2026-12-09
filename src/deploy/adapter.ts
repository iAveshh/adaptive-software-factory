export interface DeployRecord {
  adapter: string;
  command: string;
  startedAt: string;
  finishedAt: string;
  exitCode: number | null;
  timedOut: boolean;
  output: string;
  success: boolean;
}

export interface DeployAdapter {
  name: string;
  deploy(ctx: { environment: string; cwd: string }): Promise<DeployRecord>;
}
