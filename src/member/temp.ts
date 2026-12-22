// A temporary folder that only this user can open (mkdtemp makes it with mode 0700), removed also when the program is
// stopped.
import { mkdtempSync, rmSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';
import { stopRunning } from '../cli/runner.js';

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'] as const;

/** The signal handlers of the folders that are there. */
const handlers = new Set<(signal: NodeJS.Signals) => void>();

/**
 * Runs `f` while a program on the member's terminal asks for something: Ctrl-C is for that program, so it neither
 * removes the folders nor ends this one.
 */
export async function withoutInterrupt<T>(f: () => Promise<T>): Promise<T> {
  const held = [...handlers];
  const ignore = (): void => {};
  const interrupts = ['SIGINT', 'SIGQUIT'] as const;
  for (const s of interrupts) {
    process.on(s, ignore);
    for (const h of held) process.off(s, h);
  }
  try {
    return await f();
  } finally {
    for (const s of interrupts) {
      for (const h of held) if (handlers.has(h)) process.on(s, h);
      process.off(s, ignore);
    }
  }
}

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
  handlers.add(stop);
  const unhook = (): void => {
    handlers.delete(stop);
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
