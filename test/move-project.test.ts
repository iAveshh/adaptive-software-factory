// The one-time move of our own projects from the old program to zforge (scripts/move-project.mjs; design, section 6).
// Deleted with the script once the projects are moved (plan, Task 6).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { today } from './helpers/fresh-fixture.js';

const SCRIPT = resolve('scripts/move-project.mjs');
const FIXTURE = resolve('test/fixtures/move-project');

let tmp: string;
let program: string;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'move-project-'));
  // The package as it is published: the bundle in dist/, with core/ and third-party.json beside it.
  const pkg = join(tmp, 'pkg');
  mkdirSync(join(pkg, 'dist'), { recursive: true });
  program = join(pkg, 'dist', 'zforge.mjs');
  const r = spawnSync(process.execPath, [resolve('scripts/bundle.mjs'), program], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`bundle failed: ${r.stderr}`);
  cpSync(resolve('core'), join(pkg, 'core'), { recursive: true });
  cpSync(resolve('third-party.json'), join(pkg, 'third-party.json'));
}, 120_000);
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** git under the repository's own settings for core.autocrlf. */
function gitAsSet(dir: string, ...args: string[]): string {
  const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}
const git = (dir: string, ...args: string[]): string => gitAsSet(dir, '-c', 'core.autocrlf=false', ...args);
const sha256 = (s: string | Buffer): string => createHash('sha256').update(s).digest('hex');
const read = (dir: string, rel: string): string => readFileSync(join(dir, rel), 'utf8');
const write = (dir: string, rel: string, text: string): void => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text);
};
const commit = (dir: string): void => {
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'change');
};
const files = (dir: string, rel = ''): string[] => readdirSync(join(dir, rel), { withFileTypes: true })
  .flatMap((e) => (e.name === '.git' ? [] : e.isDirectory() ? files(dir, join(rel, e.name)) : [join(rel, e.name).replaceAll('\\', '/')]));

/** The fixture as a committed repository, with LF endings and thirdParty entries reviewed today; `edit` runs before the commit. */
function project(edit: (dir: string) => void = () => {}): string {
  const dir = mkdtempSync(join(tmp, 'project-'));
  cpSync(FIXTURE, dir, { recursive: true });
  for (const f of files(dir)) write(dir, f, read(dir, f).replaceAll('\r\n', '\n'));
  write(dir, 'factory.yaml', read(dir, 'factory.yaml').replace(/reviewedAt: \S+/g, `reviewedAt: ${today()}`));
  git(dir, 'init', '-q', '-b', 'main');
  edit(dir);
  commit(dir);
  return dir;
}

const move = (dir: string, zforge: string = program): { status: number | null; out: string } => {
  const r = spawnSync(process.execPath, [SCRIPT, dir, '--zforge', zforge], { encoding: 'utf8', maxBuffer: 1 << 26 });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
};
// As the script's own status reads it: under another core.autocrlf the answer for a CRLF file hangs on the index's timestamps.
const status = (dir: string): string => gitAsSet(dir, 'status', '--porcelain', '--untracked-files=all');

/** Stops, says `say`, and leaves the tree as it was. */
function stops(dir: string, say: RegExp): void {
  const before = status(dir);
  const r = move(dir);
  expect(r.out).toMatch(say);
  expect(r.status).toBe(1);
  expect(status(dir)).toBe(before);
  expect(existsSync(join(dir, 'zforge.yaml'))).toBe(false);
}

describe('move-project', () => {
  let dir: string;
  let result: { status: number | null; out: string };
  const old = (rel: string): string => readFileSync(join(FIXTURE, rel), 'utf8').replaceAll('\r\n', '\n');

  beforeAll(() => {
    dir = project((d) => {
      // A line somebody added inside our block, and a record that the project ignores.
      write(d, 'AGENTS.md', read(d, 'AGENTS.md').replace('<!-- END adaptive-factory -->', 'A line a person added here.\n<!-- END adaptive-factory -->'));
      write(d, 'eslint.config.js', `${read(d, 'eslint.config.js')}// ignores factory-work/, **/.factory/**, ./factory.yaml and config/factory.yaml\n`);
    });
    result = move(dir);
  }, 120_000);

  it('moves everything', () => {
    expect(result.out).not.toMatch(/stopped/i);
    expect(result.status, result.out).toBe(0);
    const listed = Object.keys((JSON.parse(old('.factory/MANIFEST.json')) as { files: Record<string, string> }).files);
    expect(listed.length).toBeGreaterThan(15);
    // The install writes the files that are not named after the program again (the reviewer agent).
    expect(listed.filter((p) => p.includes('factory') && existsSync(join(dir, p)))).toEqual([]);
    for (const gone of ['.factory', 'factory.yaml', 'factory-packs', 'factory-evidence']) expect(existsSync(join(dir, gone)), gone).toBe(false);

    const cfg = parse(read(dir, 'zforge.yaml')) as Record<string, unknown>;
    const was = parse(old('factory.yaml').replace(/reviewedAt: \S+/g, `reviewedAt: ${today()}`)) as Record<string, unknown>;
    expect(cfg).toEqual(was);

    const settings = read(dir, '.claude/settings.json');
    expect(settings).toContain('echo project-own-hook');
    expect(settings).toContain('node .zforge/zforge.mjs hook stop');
    expect(settings).toContain('node .zforge/zforge.mjs hook pre-deploy');
    expect(settings).not.toContain('factory');

    for (const rel of ['packs/profiles/local-only.yaml', 'evidence/issue-1/ticket.md']) expect(read(dir, `zforge-${rel}`)).toBe(old(`factory-${rel}`));
    const profileSha256 = (cfg['environments'] as { profileSha256: string }).profileSha256;
    expect(sha256(read(dir, 'zforge-packs/profiles/local-only.yaml'))).toBe(profileSha256);

    expect(read(dir, 'test/db.js')).toContain('process.env.ZFORGE_DB_URL');
    expect(read(dir, 'eslint.config.js')).toContain('".zforge/**"');
    expect(read(dir, 'eslint.config.js')).toContain('// ignores zforge-work/, **/.zforge/**, ./zforge.yaml and config/factory.yaml');

    const owners = read(dir, '.github/CODEOWNERS');
    expect(owners.match(/^# BEGIN .*$/gm)).toEqual(['# BEGIN zforge']);
    expect(owners).toContain('* @acme/everyone');
    expect(owners).toContain('/zforge.yaml @acme/security');
    const ignore = read(dir, '.prettierignore');
    expect(ignore).toContain('# adaptive-factory: generated files and run records\n.zforge/\nzforge-evidence/\n');
    expect(ignore.match(/^# BEGIN .*$/gm)).toEqual(['# BEGIN zforge']);

    const valid = spawnSync(process.execPath, [join(dir, '.zforge/zforge.mjs'), 'validate-config'], { cwd: dir, encoding: 'utf8' });
    expect(valid.status, valid.stderr).toBe(0);
  });

  it('changes comments of zforge.yaml that name old paths and commands, and no other comment', () => {
    const text = read(dir, 'zforge.yaml');
    expect(text).toContain('# zforge.yaml: generated by `zforge install`.');
    expect(text).toContain("# A change labelled zforge:local runs on a member's computer (`zforge run`, node .zforge/zforge.mjs run);");
    expect(text).toContain('# its records go to zforge-evidence/. The factory skips it in CI.');
    expect(text).toContain('# Local services for the tests, from zforge-packs/profiles/.');
  });

  it('prints every block and hook it takes out, then every line that still names the old program', () => {
    expect(result.out).toContain('A line a person added here.');
    expect(result.out).toContain('| # BEGIN adaptive-factory');
    expect(result.out).toContain('| <!-- BEGIN adaptive-factory -->');
    expect(result.out).toContain('node .factory/factory.mjs hook stop');
    expect(result.out).toMatch(/src\/widget\.js:1: export class WidgetFactory/);
    expect(result.out).toMatch(/package\.json:\d+: "test:factory"/);
    expect(result.out).toMatch(/zforge-evidence\/: \d+ lines? in 1 file/);
  });

  it("leaves the project's own words", () => {
    expect(read(dir, 'src/widget.js')).toBe(old('src/widget.js'));
    expect(read(dir, 'test/db.js')).toContain('process.env.WIDGET_FACTORY_URL');
    expect(read(dir, 'package.json')).toBe(old('package.json'));
    expect(read(dir, 'zforge-evidence/issue-1/ticket.md')).toBe(old('factory-evidence/issue-1/ticket.md'));
  });

  it('commits nothing', () => {
    expect(git(dir, 'log', '--oneline').trim().split('\n')).toHaveLength(1);
    // Everything is staged, so `git diff --cached -M` shows the whole move, renames included.
    expect(status(dir).split('\n').filter((l) => l !== '' && l[1] !== ' ')).toEqual([]);
    expect(git(dir, 'diff', '--cached', '-M', '--name-status')).toMatch(/^R\d+\tfactory\.yaml\tzforge\.yaml$/m);
  });

  it('a second run changes nothing', () => {
    git(dir, 'commit', '-qm', 'moved');
    const r = move(dir);
    expect(r.out).toContain('nothing to move');
    expect(r.status).toBe(0);
    expect(status(dir)).toBe('');
  });
});

describe('move-project stops before the first change', () => {
  it('on an edited file, and names it', () => {
    stops(project((d) => write(d, '.factory/prelude.sh', `${read(d, '.factory/prelude.sh')}echo mine\n`)), /\.factory\/prelude\.sh/);
  });

  it('on an edited workflow', () => {
    stops(project((d) => write(d, '.github/workflows/factory.yml', `${read(d, '.github/workflows/factory.yml')}# mine\n`)), /\.github\/workflows\/factory\.yml/);
  });

  it('on a dirty work tree', () => {
    const dir = project();
    write(dir, 'notes.txt', 'not committed\n');
    stops(dir, /work tree/);
  });

  it('on a file of the project in .factory/', () => {
    stops(project((d) => write(d, '.factory/mine.txt', 'x\n')), /\.factory\/mine\.txt/);
  });

  it('on a new name that is taken', () => {
    stops(project((d) => write(d, '.claude/skills/zforge-plan/SKILL.md', 'mine\n')).replace(/$/, ''), /zforge-plan/);
  });

  it('on a broken block', () => {
    stops(project((d) => write(d, 'AGENTS.md', read(d, 'AGENTS.md').replace('<!-- END adaptive-factory -->\n', ''))), /AGENTS\.md/);
  });

  it('on a settings file the new program cannot read', () => {
    stops(project((d) => write(d, 'factory.yaml', `${read(d, 'factory.yaml')}unknownKey: 1\n`)), /unknownKey/);
  });

  it.skipIf(process.platform === 'win32')('on a link, which it does not follow', () => {
    const outside = join(tmp, 'outside-ignore');
    writeFileSync(outside, '.factory/\n');
    stops(project((d) => {
      unlinkSync(join(d, '.gitignore'));
      symlinkSync(outside, join(d, '.gitignore'));
    }), /link.*\.gitignore|\.gitignore.*link/);
    expect(readFileSync(outside, 'utf8')).toBe('.factory/\n');
  });

  /** Every file outside .git with its bytes, ignored ones too: `git status` does not show those. */
  const contents = (dir: string): [string, string][] => files(dir).sort().map((f) => [f, readFileSync(join(dir, f)).toString('base64')]);

  it.each(['factory-evidence/issue-1/run.log', 'factory-packs/profiles/run.log'])('on a file git does not track in a folder it moves: %s', (rel) => {
    const dir = project((d) => write(d, '.gitignore', `${read(d, '.gitignore')}*.log\n`));
    write(dir, rel, 'only on this computer\n');
    const before = contents(dir);
    stops(dir, new RegExp(rel.replaceAll('.', '\\.')));
    expect(contents(dir)).toEqual(before);
  });

  it('on a profile that the checkout gave other line endings', () => {
    const dir = project();
    const profile = 'factory-packs/profiles/local-only.yaml';
    git(dir, 'config', 'core.autocrlf', 'true');
    unlinkSync(join(dir, profile));
    git(dir, '-c', 'core.autocrlf=true', 'checkout', '--', profile);
    expect(read(dir, profile)).toContain('\r\n');
    const before = contents(dir);
    stops(dir, /local-only\.yaml.*core\.autocrlf.*false.*check out again/);
    expect(contents(dir)).toEqual(before);
  });

  it.each(['.claude/settings.json', 'AGENTS.md', 'CLAUDE.md', '.github/CODEOWNERS', '.prettierignore'])('on a file with our hooks or block that git does not track: %s', (rel) => {
    const dir = project((d) => {
      if (!existsSync(join(d, rel))) write(d, rel, 'mine\n');
      // The first commit of project() is made after this: an ignored file stays out of it.
      write(d, '.gitignore', `${read(d, '.gitignore')}/${rel}\n`);
    });
    expect(git(dir, 'ls-files', '--', rel)).toBe('');
    const before = contents(dir);
    stops(dir, new RegExp(`not in git.*${rel.replaceAll('.', '\\.')}`, 's'));
    expect(contents(dir)).toEqual(before);
  });

  it('in a folder that is not the top of a clone', () => {
    const dir = project();
    const r = move(join(dir, 'src'));
    expect(r.status).toBe(1);
    expect(status(dir)).toBe('');
  });

  it('where nothing is installed', () => {
    const dir = mkdtempSync(join(tmp, 'empty-'));
    git(dir, 'init', '-q');
    const r = move(dir);
    expect(r.out).toMatch(/MANIFEST\.json/);
    expect(r.status).toBe(1);
  });
});

describe('move-project', () => {
  it('takes a workflow whose action pins alone differ as not edited, and keeps the new pins', () => {
    const sha = 'a'.repeat(40);
    const dir = project((d) => write(d, '.github/workflows/factory.yml', read(d, '.github/workflows/factory.yml').replace(/(uses: actions\/checkout@)\S+[^\n]*/g, `$1${sha} # v7.9.9`)));
    const r = move(dir);
    expect(r.status, r.out).toBe(0);
    expect(read(dir, '.github/workflows/zforge.yml')).toContain(`actions/checkout@${sha}`);
  });

  it.skipIf(process.platform === 'win32')('takes the package program that lies beside the `zforge` command', () => {
    writeFileSync(join(dirname(program), 'zforge-member.mjs'), "process.exit(9);\n");
    const command = join(tmp, 'zforge');
    symlinkSync(join(dirname(program), 'zforge-member.mjs'), command);
    const r = move(project(), command);
    expect(r.status, r.out).toBe(0);
  });

  it('says to delete or rename a local factory-work/, which git no longer ignores', () => {
    const dir = project((d) => write(d, '.gitignore', `${read(d, '.gitignore')}factory-work/\n`));
    write(dir, 'factory-work/run/notes.txt', 'local\n');
    const r = move(dir);
    expect(r.status, r.out).toBe(0);
    expect(r.out.match(/^factory-work\/.*delete or rename it.*$/gm)).toHaveLength(1);
    expect(status(dir)).toContain('?? factory-work/run/notes.txt');
    expect(read(dir, 'factory-work/run/notes.txt')).toBe('local\n');
  });

  it('says how to go back when the install fails after the changes, and that works', () => {
    const fake = join(tmp, 'fails.mjs');
    writeFileSync(fake, "if (process.argv[2] === 'install') { console.error('boom from install'); process.exit(3); }\n");
    const dir = project();
    const head = git(dir, 'rev-parse', 'HEAD');
    const r = move(dir, fake);
    expect(r.status).toBe(1);
    expect(r.out).toContain('boom from install');
    expect(r.out).toContain('git reset --hard && git clean -fd');
    git(dir, 'reset', '-q', '--hard');
    git(dir, 'clean', '-qfd');
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(head);
    expect(status(dir)).toBe('');
    expect(existsSync(join(dir, 'factory.yaml'))).toBe(true);
  });
});
