// A temporary folder that only this user can open (mkdtemp makes it with mode 0700), removed also when the program is
// stopped.
import { mkdtempSync, rmSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';
import { stopRunning } from '../cli/runner.js';

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'] as const;

/** `unhook` leaves the signals to the caller; `remove` removes the folder too. */
export function tempFolder(): { dir: string; unhook(): void; remove(): void } {
  const dir = mkdtempSync(join(tmpdir(), 'factory-member-'));
  const clean = (): void => rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  const stop = (signal: NodeJS.Signals): void => {
    stopRunning();
    clean();
    process.exit(128 + constants.signals[signal]);
  };
  for (const s of SIGNALS) process.on(s, stop);
  const unhook = (): void => {
    for (const s of SIGNALS) process.off(s, stop);
  };
  return {
    dir,
    unhook,
    remove: () => {
      unhook();
      clean();
    },
  };
}
