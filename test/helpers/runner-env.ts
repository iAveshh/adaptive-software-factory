// On a GitHub runner the job's own variables (GITHUB_ENV, GITHUB_OUTPUT, RUNNER_TEMP, CI, ...) would otherwise leak
// into the simulated workflow jobs the tests start, which spread process.env into their environment: a step could
// then write to the real runner's files, or a test could see a value it does not expect.
const RUNNER_VARIABLE = /^(GITHUB_|RUNNER_|ACTIONS_)/;

/** Deletes the GitHub runner's variables from env, so a CI run sees the environment of a developer's machine. */
export function removeRunnerVariables(env: NodeJS.ProcessEnv): void {
  for (const name of Object.keys(env)) {
    if (RUNNER_VARIABLE.test(name) || name === 'CI') delete env[name];
  }
}
