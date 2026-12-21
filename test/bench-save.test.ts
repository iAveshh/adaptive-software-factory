// saveRun: what the run job hands to the grade job. Scrubbed, no .git, no node_modules.
import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveRun } from './bench/save.js';

describe('saveRun', () => {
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
});
