import { describe, expect, it } from 'vitest';
import { removeRunnerVariables } from './helpers/runner-env.js';

describe('test environment', () => {
  it('removes the GitHub runner variables and keeps the rest', () => {
    const env: NodeJS.ProcessEnv = { GITHUB_ENV: '/r/env', GITHUB_OUTPUT: '/r/out', RUNNER_TEMP: '/r/tmp', ACTIONS_RUNTIME_TOKEN: 't', CI: 'true', PATH: '/bin', HOME: '/h', MY_GITHUB_THING: 'x' };
    removeRunnerVariables(env);
    expect(env).toEqual({ PATH: '/bin', HOME: '/h', MY_GITHUB_THING: 'x' });
  });
  it('is applied before every test file', () => {
    expect(Object.keys(process.env).filter((k) => /^(GITHUB_|RUNNER_|ACTIONS_)/.test(k) || k === 'CI')).toEqual([]);
  });
});
