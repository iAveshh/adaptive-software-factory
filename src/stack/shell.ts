/**
 * The shell that runs a project command (tests, install, format, app start, deploy). By absolute path: a package install
 * can put a `sh` into a tool folder of the stack PATH. Windows has no /bin/sh; local runs there use the `sh` of Git on
 * the PATH.
 */
export function projectShell(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'sh' : '/bin/sh';
}
