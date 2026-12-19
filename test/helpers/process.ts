import { readFileSync } from 'node:fs';

/**
 * Whether process `pid` still runs. A killed process whose parent has gone is re-parented to PID 1; where PID 1 does
 * not reap children (a container whose init is not a real init), it stays a zombie, which signal 0 still reaches. A
 * zombie runs nothing, so it counts as gone.
 */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) !== 'Z';
  } catch {
    return true;
  }
}
