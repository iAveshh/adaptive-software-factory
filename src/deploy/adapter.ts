export interface DeployRecord {
  adapter: string;
  command: string;
  startedAt: string;
  finishedAt: string;
  exitCode: number | null;
  timedOut: boolean;
  output: string;
  success: boolean;
  /** The commit that was deployed (the verified remote tip), when the trusted deploy step passes it. */
  commit?: string;
}

export interface DeployAdapter {
  name: string;
  deploy(ctx: { environment: string; cwd: string }): Promise<DeployRecord>;
}
