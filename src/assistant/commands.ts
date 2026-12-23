// Runs the member's program (factory-member.mjs) for one tool call: no shell, no input, a time limit, and at most
// MAX_KEPT of each output. fullRunner has no limit and cannot stop one program, so this is a runner of its own.
import { spawn } from 'node:child_process';

/** `stopped`: the seconds after which the program was stopped, because it had not ended. */
export interface Ran { code: number; out: string; err: string; stopped?: number }
export type Run = (args: string[]) => Promise<Ran>;

const LIMIT_S = 120;
/** A run that opens a pull request: it clones, writes the files and pushes. */
const OPEN_LIMIT_S = 300;
/** After SIGTERM the program removes its clone; one that does not end then is killed. */
const GRACE_MS = 10_000;
/** The start and the end of an output are kept: the preview is its last line. */
const MAX_KEPT = 1_000_000;

/** Only the options count: after `--` stand names and values. */
export function limitSeconds(args: string[]): number {
  const end = args.indexOf('--');
  return (end < 0 ? args : args.slice(0, end)).includes('--expect') ? OPEN_LIMIT_S : LIMIT_S;
}

const kept = (s: string): string => (s.length > 2 * MAX_KEPT ? s.slice(0, MAX_KEPT) + s.slice(-MAX_KEPT) : s);

export function programRunner(program: string, o: { limit?: (args: string[]) => number; graceMs?: number } = {}): Run {
  return (args) =>
    new Promise((resolve, reject) => {
      const seconds = (o.limit ?? limitSeconds)(args);
      const child = spawn(process.execPath, [program, ...args], { stdio: ['ignore', 'pipe', 'pipe'], shell: false });
      let out = '';
      let err = '';
      let stopped = false;
      let kill: NodeJS.Timeout | undefined;
      const limit = setTimeout(() => {
        stopped = true;
        child.kill('SIGTERM');
        kill = setTimeout(() => {
          child.kill('SIGKILL');
          // A program it started may still hold the pipes open.
          child.stdout.destroy();
          child.stderr.destroy();
        }, o.graceMs ?? GRACE_MS);
      }, seconds * 1000);
      const clear = (): void => {
        clearTimeout(limit);
        clearTimeout(kill);
      };
      child.stdout.setEncoding('utf8').on('data', (d: string) => (out = kept(out + d)));
      child.stderr.setEncoding('utf8').on('data', (d: string) => (err = kept(err + d)));
      child.on('error', (e) => {
        clear();
        reject(e);
      });
      child.on('close', (code) => {
        clear();
        resolve({ code: code ?? 1, out, err, ...(stopped ? { stopped: seconds } : {}) });
      });
    });
}
