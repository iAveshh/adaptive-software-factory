// A temporary folder that only this user can open (mkdtemp makes it with mode 0700), removed also when the program is
// stopped.
import { mkdtempSync, rmSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';
import { stopRunning } from '../cli/runner.js';

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'] as const;

/** What is done when a signal stops the program. */
const atSignal = new Set<() => void>();

function stop(signal: NodeJS.Signals): void {
  stopRunning();
  for (const last of atSignal) last();
  process.exit(128 + constants.signals[signal]);
}

/** Runs `last` when a signal stops the program; the returned function takes that back. */
export function atStop(last: () => void): () => void {
  if (atSignal.size === 0) for (const s of SIGNALS) process.on(s, stop);
  atSignal.add(last);
  return () => {
    if (atSignal.delete(last) && atSignal.size === 0) for (const s of SIGNALS) process.off(s, stop);
  };
}

/**
 * Runs `f` while a program on the member's terminal asks for something: Ctrl-C is for that program, so it neither
 * removes the folders nor ends this one.
 */
export async function withoutInterrupt<T>(f: () => Promise<T>): Promise<T> {
  const ignore = (): void => {};
  const interrupts = ['SIGINT', 'SIGQUIT'] as const;
  for (const s of interrupts) {
    process.on(s, ignore);
    process.off(s, stop);
  }
  try {
    return await f();
  } finally {
    for (const s of interrupts) {
      if (atSignal.size > 0) process.on(s, stop);
      process.off(s, ignore);
    }
  }
}

/** `unhook` leaves the signals to the caller; `remove` removes the folder too. */
export function tempFolder(prefix = 'factory-member-'): { dir: string; unhook(): void; remove(): void } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const clean = (): void => rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  const unhook = atStop(clean);
  return {
    dir,
    unhook,
    remove: () => {
      unhook();
      clean();
    },
  };
}
