// Runs the tip's own commands as another account (CI: bench-grade), while the grader, the hidden files' copy and the results
// stay with the runner's user. Test support, never bundled. The launcher is `bench-as.sh` of factory-bench (allow-list
// environment, no secret); this file only builds the `sudo` calls and never gives the account the results folder.
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import type { GradeAs } from './grade.js';

export type Spawn = (file: string, args: string[], opts: { env?: NodeJS.ProcessEnv; encoding: 'utf8'; maxBuffer: number }) => SpawnSyncReturns<string>;

const realSpawn: Spawn = (file, args, opts) => spawnSync(file, args, opts);
const pause = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

export function sudoGradeAs(o: {
  account: string;
  /** Absolute path of bench-as.sh, a copy that the account cannot write. */
  asScript: string;
  /** Replaced by tests: a fake that does not need sudo. */
  runner?: Spawn;
  /** The proxy's list file and the hosts it holds while a dependency install runs; between steps it is emptied. */
  listFile?: string;
  hosts?: string[];
  sleep?: (ms: number) => void;
}): GradeAs {
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(o.account)) throw new Error(`bench: the account "${o.account}" is not a plain account name`);
  const runner = o.runner ?? realSpawn;
  const sleep = o.sleep ?? pause;
  const sudoEnv = { PATH: process.env['PATH'] ?? '/usr/bin:/bin' };
  const sudo = (args: string[]): SpawnSyncReturns<string> => runner('sudo', ['-n', ...args], { env: sudoEnv, encoding: 'utf8', maxBuffer: 1 << 20 });
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
  const gid = typeof process.getgid === 'function' ? process.getgid() : 0;
  return {
    launch(argv, env) {
      // NAME=value of non-secret settings on the command line (the step environment is built from a fixed list of names);
      // the launcher unsets every name that is not listed, so the list below is the whole environment of the command.
      const names = Object.keys(env);
      const kv = names.map((k) => `${k}=${env[k] ?? ''}`);
      return runner('sudo', ['-n', '-u', o.account, '--', '/usr/bin/env', ...kv, 'bash', o.asScript, names.join(' '), ...argv], { env: sudoEnv, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    },
    reap() {
      for (let i = 0; i < 3; i++) {
        sudo(['pkill', '-KILL', '-u', o.account]);
        sudo(['pkill', '-KILL', '-U', o.account]);
        sleep(200);
        // pgrep exits 1 when nothing matches.
        if (sudo(['pgrep', '-u', o.account]).status === 1 && sudo(['pgrep', '-U', o.account]).status === 1) return;
      }
      throw new Error(`bench: processes of the account ${o.account} survived`);
    },
    give(dir) {
      const r = sudo(['chown', '-hR', `${o.account}:`, dir]);
      if (r.status !== 0) throw new Error(`bench: could not hand ${dir} to ${o.account}: ${String(r.stderr ?? '').slice(0, 300)}`);
    },
    take(dir) {
      const r = sudo(['chown', '-hR', `${uid}:${gid}`, dir]);
      if (r.status !== 0) throw new Error(`bench: could not take ${dir} back: ${String(r.stderr ?? '').slice(0, 300)}`);
    },
    network(on) {
      if (!o.listFile) return;
      const tmpFile = `${o.listFile}.tmp`;
      // Made anew: a file or link already there is removed, never written through.
      rmSync(tmpFile, { force: true });
      writeFileSync(tmpFile, `${JSON.stringify({ phase: 'bench', mode: 'enforce', hosts: on ? o.hosts ?? [] : [] })}\n`, { flag: 'wx' });
      renameSync(tmpFile, o.listFile);
    },
  };
}

/** The hook of a CI grade job from its environment; undefined when BENCH_GRADE_AS is not set (the local default). */
export function gradeAsFromEnv(env: NodeJS.ProcessEnv): GradeAs | undefined {
  const account = env['BENCH_GRADE_AS'];
  if (!account) return undefined;
  const asScript = env['BENCH_AS_SCRIPT'];
  if (!asScript) throw new Error('bench: BENCH_GRADE_AS is set but BENCH_AS_SCRIPT is not');
  const hosts = (env['BENCH_NET_HOSTS'] ?? 'registry.npmjs.org').split(',').filter(Boolean);
  return sudoGradeAs({ account, asScript, listFile: env['BENCH_NET_LIST'], hosts });
}
