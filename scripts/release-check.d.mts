export interface ReleaseFiles {
  packageJson: string;
  versionTs: string;
  changelog: string;
  registry: string;
  actionPins: string;
}
export function readReleaseFiles(root: string): ReleaseFiles;
export function releaseNotes(changelog: string, version: string): string | undefined;
export function releaseProblems(tag: string, files: ReleaseFiles, now: Date): string[];
