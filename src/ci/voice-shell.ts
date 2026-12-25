/**
 * The rendered workflow with the project's GitHub App (github.app, enabled): what is added to the steps' scripts. Without
 * an App nothing here is rendered. The App's token reaches the config, resolve, ticket and harness steps of the run job
 * only, and in the harness step it leaves the environment at once: a shell variable that no other program inherits.
 */
import type { App } from '../github/app.js';

/** Replaces `find`, which must be in `script` exactly once: a changed script fails the render, never posts wrongly. */
function once(script: string, find: string, put: string): string {
  if (script.split(find).length !== 2) throw new Error(`the script changed: ${JSON.stringify(find)} is not there exactly once`);
  return script.replace(find, () => put);
}

const START = 'set -euo pipefail\n';

/** The config step, right before the token is made: when the token's hour began (a little early, never late). */
export const configVoice = (script: string): string => once(script, START, `${START}echo "ZFORGE_VOICE_AT=$(date +%s)" >> "$GITHUB_ENV"\n`);

export function resolveVoice(script: string, app: App): string {
  const s = once(script, START, `${START}if [ -z "\${ZFORGE_GITHUB_VOICE_TOKEN:-}" ]; then
  echo "::warning::zforge got no token of its GitHub App ${app.slug} (is the secret ZFORGE_GITHUB_APP_KEY set, and the App installed on this repository?); it posts as github-actions in this run"
elif [ "\${ZFORGE_VOICE_SLUG:-}" != '${app.slug}' ]; then
  echo "::warning::the key is of the GitHub App \${ZFORGE_VOICE_SLUG:-(unnamed)}, but zforge.yaml names ${app.slug}; zforge knows its App by github.app.botId, so correct github.app.slug"
fi
`);
  return s;
}

/** The token leaves the environment before anything else runs in the step. */
const TAKE = `ZFORGE_VOICE="\${ZFORGE_GITHUB_VOICE_TOKEN:-}"
unset ZFORGE_GITHUB_VOICE_TOKEN
`;

/** The run job's harness step: the agent's credential and the App's token are kept from the tests and the format command. */
export function harnessVoice(script: string, credential: string | null): string {
  const s = once(script, START, START + TAKE);
  return once(s, `UNSET_FOR_TESTS="${credential ?? ''}"`, `UNSET_FOR_TESTS="${credential ?? ''} ZFORGE_VOICE"`);
}
