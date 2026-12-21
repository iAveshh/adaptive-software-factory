import { describe, expect, it } from 'vitest';
import { EV, localPush, pipeline, sh, toLocalBuild, usePipelineBundle } from './helpers/workflow-exec-pipeline.js';

usePipelineBundle();

describe('default branch moved ahead of the factory branch', { timeout: 600_000 }, () => {
  // Seen on a real trial run: BASE_SHA (the default branch tip) was not an ancestor of the pushed tip (no merge of
  // the default branch had happened), so it was missing from the fresh repo that holds only factory/<id>;
  // branch_has_code's three-dot diff failed and a build that pushed code was not counted as built.
  it('a build that pushed code is counted when the default branch got a commit after factory/<id> was created', () => {
    const p = pipeline('basemove');
    toLocalBuild(p);
    sh(p.dir, `git clone -q "${p.origin}" mover && cd mover && git config user.email h@h && git config user.name human && echo moved > moved.txt && git add moved.txt && git commit -qm "main moved" && git push -q origin main`);
    const b = localPush(p, 'build', { 'src/feature.js': 'module.exports = 1;\n' });
    expect(b.out).not.toContain('left no code');
    expect(b.out).not.toContain('did not advance');
    expect(b.rc, b.out).toBe(0);
    expect(b.out).toContain('stage verify');
    expect(p.remoteFile(`${EV}/test-output.txt`)).toContain('all tests pass');
  });
});
