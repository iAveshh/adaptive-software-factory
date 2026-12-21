import { FACTORY_JOB_NAMES } from '../ci/workflow.js';
import type { FactoryConfig } from '../config/schema.js';
import type { ChecksClient } from '../github/client.js';
import { ciReport, type CheckReport, type CiCommit, type CiReport, type RequiredCheck } from './state.js';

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
  private readonly list: readonly CiCommit[];
  private readonly commits: readonly string[];

  /** `commits` newest first: a sha, or a sha with the factory flag (a commit the factory made). */
  constructor(
    private readonly gh: ChecksClient,
    private readonly cfg: FactoryConfig,
    commits: readonly (string | CiCommit)[],
    private readonly warn: (message: string) => void = (m) => void process.stderr.write(`${m}\n`),
  ) {
    this.list = commits.map((c) => (typeof c === 'string' ? { sha: c } : c));
    this.commits = this.list.map((c) => c.sha);
  }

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
      return ciReport(required, this.list.map((c) => ({ ...c, reports: this.seen.get(c.sha) ?? [] })));
    } catch (e) {
      this.warn(`warning: the CI checks could not be read: ${(e as Error).message.split('\n')[0]}`);
      return UNKNOWN;
    }
  }
}

/** One read of the required checks on `commits` (newest first); shared by facts, ci wait, ci results and the gate comment. */
export function readCi(gh: ChecksClient, cfg: FactoryConfig, commits: readonly (string | CiCommit)[], warn?: (message: string) => void): Promise<CiReport> {
  return new CiReader(gh, cfg, commits, warn).read();
}
