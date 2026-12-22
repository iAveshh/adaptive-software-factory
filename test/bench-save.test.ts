// saveRun: what the run job hands to the grade job. Scrubbed, no .git, no node_modules.
import { describe, expect, it } from 'vitest';
import { existsSync, lstatSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveRun } from './bench/save.js';

describe('saveRun', () => {
  it('keeps the tip runnable: a test file that sends an Authorization / Bearer header is not rewritten (real run 50867214082: it became a SyntaxError)', () => {
    const d = mkdtempSync(join(tmpdir(), 'bench-save-'));
    const tip = join(d, 'tip');
    mkdirSync(tip);
    const code = "const auth = { authorization: 'Bearer ' + TOKEN };\nconst h = { Authorization: `Bearer ${TOKEN}` };\nconst k = \"canary-credential-value-123\"; const t = \"ghp_abcdefghijklmnopqrstuvwx\";\n";
    writeFileSync(join(tip, 'server.test.js'), code);
    const res = join(d, 'run-1.json');
    writeFileSync(res, '{"total_cost_usd":0.01}');
    const out = join(d, 'out');
    saveRun(out, '1', 1, { stage: 'done', jobs: 1, ended: 'done', resultFiles: [res], tipDir: tip }, { model: 'm' }, ['canary-credential-value-123']);
    const saved = readFileSync(join(out, 'runs', '1-1', 'tip', 'server.test.js'), 'utf8');
    expect(saved).toContain("authorization: 'Bearer ' + TOKEN");
    expect(saved).toContain('Authorization: `Bearer ${TOKEN}`');
    expect(saved).not.toContain('canary-credential-value-123');
    expect(saved).not.toContain('ghp_abcdefghijklmnopqrstuvwx');
  });

  it('copies the tip without .git and node_modules, scrubs the credential and token patterns, writes run.json', () => {
    const d = mkdtempSync(join(tmpdir(), 'bench-save-'));
    const tip = join(d, 'tip');
    mkdirSync(join(tip, '.git'), { recursive: true });
    mkdirSync(join(tip, 'node_modules', 'x'), { recursive: true });
    mkdirSync(join(tip, 'src'));
    writeFileSync(join(tip, '.git', 'config'), 'x');
    writeFileSync(join(tip, 'node_modules', 'x', 'i.js'), 'x');
    writeFileSync(join(tip, 'src', 'a.js'), 'const k = "canary-credential-value-123"; const t = "ghp_abcdefghijklmnopqrstuvwx";\n');
    writeFileSync(join(tip, '.gitignore'), 'node_modules\n');
    const res = join(d, 'run-1.json');
    writeFileSync(res, '{"total_cost_usd":0.01,"note":"canary-credential-value-123"}');
    const out = join(d, 'out');
    saveRun(out, '1', 2, { stage: 'done', jobs: 4, ended: 'done', resultFiles: [res], tipDir: tip }, { model: 'm' }, ['canary-credential-value-123']);
    const dir = join(out, 'runs', '1-2');
    expect(existsSync(join(dir, 'tip', '.git'))).toBe(false);
    expect(existsSync(join(dir, 'tip', 'node_modules'))).toBe(false);
    expect(existsSync(join(dir, 'tip', '.gitignore'))).toBe(true);
    const a = readFileSync(join(dir, 'tip', 'src', 'a.js'), 'utf8');
    expect(a).not.toContain('canary-credential-value-123');
    expect(a).not.toContain('ghp_abcdefghijklmnopqrstuvwx');
    expect(readFileSync(join(dir, 'results', 'run-1.json'), 'utf8')).not.toContain('canary-credential-value-123');
    expect(JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8'))).toMatchObject({ id: '1', trial: 2, ended: 'done', results: ['run-1.json'], model: 'm' });
  });

  const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));

  it('drops symlinks, special files and hard-link sharing from the tip and the results, counts the drops, never fails on them', () => {
    const d = mkdtempSync(join(tmpdir(), 'bench-save-links-'));
    const outside = join(d, 'outside.txt');
    writeFileSync(outside, 'outside-secret');
    const tip = join(d, 'tip');
    mkdirSync(join(tip, 'src'), { recursive: true });
    writeFileSync(join(tip, 'src', 'a.js'), 'ok\n');
    symlinkSync('/proc/self/environ', join(tip, 'env-link'));
    symlinkSync(outside, join(tip, 'src', 'out-link'));
    symlinkSync(d, join(tip, 'dir-link'));
    linkSync(outside, join(tip, 'src', 'hard'));
    const res = join(d, 'run-1.json');
    writeFileSync(res, '{}');
    const resLink = join(d, 'run-2.json');
    symlinkSync('/proc/self/environ', resLink);
    const out = join(d, 'out');
    const dropped = saveRun(out, '1', 1, { stage: 'done', jobs: 1, ended: 'done', resultFiles: [res, resLink], tipDir: tip }, {}, []);
    const dir = join(out, 'runs', '1-1');
    for (const f of walk(dir)) expect(lstatSync(f).isSymbolicLink(), f).toBe(false);
    expect(existsSync(join(dir, 'tip', 'env-link'))).toBe(false);
    expect(existsSync(join(dir, 'tip', 'src', 'out-link'))).toBe(false);
    expect(existsSync(join(dir, 'tip', 'dir-link'))).toBe(false);
    expect(readFileSync(join(dir, 'tip', 'src', 'a.js'), 'utf8')).toBe('ok\n');
    // A hard link is copied as a file of its own: no inode is shared with the file outside.
    const h = lstatSync(join(dir, 'tip', 'src', 'hard'));
    expect(h.nlink).toBe(1);
    expect(h.ino).not.toBe(lstatSync(outside).ino);
    expect(existsSync(join(dir, 'results', 'run-2.json'))).toBe(false);
    expect(dropped).toBe(4);
    const rj = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8'));
    expect(rj.results).toEqual(['run-1.json']);
    expect(rj.dropped).toBe(4);
  });
});
