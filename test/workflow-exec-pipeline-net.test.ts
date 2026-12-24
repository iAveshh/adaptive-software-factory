// The deploy job with the network limit on, run for real. The fake sudo runs everything as this same user, and the
// set-up step is stood in for (no accounts, rules or proxy): this proves the steps' own files, not any right.
import { describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PRELUDE_CORE, PRELUDE_LOADER } from '../src/ci/script.js';
import { usePipelineBundle, EV, ISSUE, LABELED, pipeline, zforgeYaml } from './helpers/workflow-exec-pipeline.js';
import type { Obj } from './helpers/workflow-exec-pipeline.js';

usePipelineBundle();

const SUDO = `#!/bin/bash
while :; do case "$1" in -n | --preserve-env=*) shift ;; -u) shift 2 ;; --) shift; break ;; *) break ;; esac; done
case " $* " in *" net selfcheck "*) exit 0 ;; esac
case "$1" in env | sh | mkdir | tar) exec "$@" ;; esac
exit 0
`;

describe('pipeline with the network limit on', () => {
  it('deploys although the install reports into the tracked network.json, and records the install once', () => {
    const on = pipeline('net-on', { yaml: `${zforgeYaml()}network: { mode: report, deps: [], tests: [] }\n` });
    writeFileSync(join(on.dir, 'bin/sudo'), SUDO, { mode: 0o755 });
    const setUp = 'mkdir -p "$NETD" && echo report > "$NETD/mode" && : > "$NETD/deps" && : > "$NETD/tests" && : > "$NETD/agent" && mkdir -p "$RUNNER_TEMP/home-zforge-code" "$RUNNER_TEMP/home-zforge-agent" && net_keep && echo ZFORGE_NET=on >> "$GITHUB_ENV"';
    for (const job of Object.values(on.wf['jobs'] as Obj)) {
      for (const st of (job.steps ?? []) as Obj[]) {
        if (typeof st['run'] !== 'string') continue;
        // A call to the proxy that was refused, seen during the install.
        st['run'] = st['run']
          .replace(PRELUDE_LOADER, () => PRELUDE_CORE)
          .replaceAll('export PATH="$ZFORGE_TRUSTED_PATH"', `export PATH="${on.dir}/bin:$ZFORGE_TRUSTED_PATH"`)
          .replace(/\nnet_setup\n/, () => `\n${setUp}\n`)
          .replace('\nnet_begin deps\n', () => '\nnet_begin deps\necho "2026-12-24T00:00:00Z deps refused example.com 443" >> "$NETD/proxy.log"\n');
      }
    }
    const first = on.job('run', ISSUE);
    expect(first.rc, first.out).toBe(0);
    on.approve('spec');
    expect(on.job('run', LABELED).rc).toBe(0);
    on.approve('plan');
    const built = on.job('run', LABELED);
    expect(built.rc, built.out).toBe(0);
    on.approve('deploy');
    const dep = on.job('deploy', LABELED);
    expect(dep.rc, dep.out).toBe(0);
    expect(dep.out).not.toContain('the work tree differs from the verified commit');
    const rec = JSON.parse(on.remoteFile(`${EV}/network.json`)) as { runs: { stage: string; kind: string; refused: unknown[] }[] };
    const refused = (kind: string): unknown[] => rec.runs.filter((r) => r.stage === 'deploy' && r.kind === kind).map((r) => r.refused);
    expect(refused('deps')).toEqual([[{ host: 'example.com', count: 1 }]]);
    // Not counted again under the tests that run after it.
    expect(refused('tests').flat()).toEqual([]);
  }, 240_000);
});
