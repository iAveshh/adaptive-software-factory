import { FACTORY_JOB_NAMES } from '../ci/workflow.js';
import type { FactoryConfig } from '../config/schema.js';
import type { ChecksClient } from '../github/client.js';
import { ciReport, type CheckReport, type CiReport, type RequiredCheck } from './state.js';

const UNKNOWN: CiReport = { state: 'unknown', checks: [] };
const nameOf = (r: RequiredCheck): string => (typeof r === 'string' ? r : r.name);

/**
 * Reads the required checks on a list of commits (newest first). It keeps what it read: the required list is fetched
 * once, and a later `read()` fetches only the commits that may still change (a required name pending or not reported
 * yet), so a wait costs few API calls. Any read error (a 403, a 429, a secondary limit) is `unknown`, never green.
 */
export class CiReader {
  private required: readonly RequiredCheck[] | null | undefined;
  private readonly seen = new Map<string, CheckReport[]>();

  constructor(
    private readonly gh: ChecksClient,
    private readonly cfg: FactoryConfig,
    private readonly commits: readonly string[],
  ) {}

  private settled(sha: string, names: readonly string[]): boolean {
    const reports = this.seen.get(sha);
    if (reports === undefined) return false;
    return names.every((n) => {
      const mine = reports.filter((r) => r.name === n);
      return mine.length > 0 && mine.every((r) => r.result !== 'pending');
    });
  }

  async read(): Promise<CiReport> {
    if (this.commits.length === 0) return UNKNOWN;
    try {
      if (this.required === undefined) this.required = this.cfg.ci.requiredChecks ?? (await this.gh.requiredChecks(this.cfg.codeHost.defaultBranch));
      const required = this.required;
      if (required === null || required.length === 0) return UNKNOWN;
      const names = required.map(nameOf);
      // A required name that is a job of the factory's own workflow is never counted: that check run is the factory's own
      // (the `gate` job's finishes with success), so it would say nothing about the client's CI.
      if (names.some((n) => FACTORY_JOB_NAMES.includes(n))) return UNKNOWN;
      await Promise.all(
        this.commits.filter((sha) => !this.settled(sha, names)).map(async (sha) => {
          this.seen.set(sha, await this.gh.checkReports(sha));
        }),
      );
      return ciReport(required, this.commits.map((sha) => ({ sha, reports: this.seen.get(sha) ?? [] })));
    } catch (e) {
      process.stderr.write(`warning: the CI checks could not be read: ${(e as Error).message.split('\n')[0]}\n`);
      return UNKNOWN;
    }
  }
}

/** One read of the required checks on `commits` (newest first); shared by facts, ci wait, ci results and the gate comment. */
export function readCi(gh: ChecksClient, cfg: FactoryConfig, commits: readonly string[]): Promise<CiReport> {
  return new CiReader(gh, cfg, commits).read();
}
