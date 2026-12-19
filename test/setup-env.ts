// Runs before every test file (vitest.config.ts setupFiles).
import { removeRunnerVariables } from './helpers/runner-env.js';

removeRunnerVariables(process.env);
