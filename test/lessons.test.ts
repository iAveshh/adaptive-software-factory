import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LESSON_CAP, LESSONS_CAP, LESSONS_HEADER, lessonComment, lessonsFile, lessonText, postLesson } from '../src/evidence/lessons.js';
import { freshFixture } from './helpers/fresh-fixture.js';
import { bareGit } from '../src/git/branch-update.js';

let root: string;
beforeAll(() => { root = mkdtempSync(join(tmpdir(), 'lessons-')); });
afterAll(() => rmSync(root, { recursive: true, force: true }));

const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 'n', GIT_AUTHOR_EMAIL: 'n@x', GIT_COMMITTER_NAME: 'n', GIT_COMMITTER_EMAIL: 'n@x' };
function sh(cwd: string, cmd: string): string {
  const r = spawnSync('bash', ['-ec', cmd], { cwd, env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${cmd}\n${r.stderr}`);
  return r.stdout.trim();
}
/** A repository whose main holds what `setup` wrote, and a branch `b` from it with what `branch` wrote. */
function repo(setup: string, branch = 'true', format = 'sha1'): { git: ReturnType<typeof bareGit>; gitDir: string; base: string; tip: string } {
  const dir = mkdtempSync(join(root, 'r-'));
  sh(dir, `git init -q -b main --object-format=${format} && L() { mkdir -p "factory-evidence/$1" && printf '%s' "$2" > "factory-evidence/$1/lesson.md"; } && ${setup} && git add -A && git commit -q --allow-empty -m base`);
  const base = sh(dir, 'git rev-parse HEAD');
  sh(dir, `git switch -q -c b && L() { mkdir -p "factory-evidence/$1" && printf '%s' "$2" > "factory-evidence/$1/lesson.md"; } && ${branch} && git add -A && git commit -q --allow-empty -m change`);
  return { git: bareGit(join(dir, '.git')), gitDir: join(dir, '.git'), base, tip: sh(dir, 'git rev-parse HEAD') };
}

describe('lessonText', () => {
  it('removes control, zero-width and bidi characters before the secrets are scrubbed, and cuts at 1,000 bytes', () => {
    expect(lessonText('a\u0000\u001b[31mb\u200b\u202ec\u2066\ufeff\u{e0041}\r\nd\te\n')).toEqual({ text: 'a[31mbc\nd\te', cut: false });
    expect(lessonText(`t ghp_\u200b${'a'.repeat(30)} and hun\u200dter22`, ['hunter22']).text).toBe('t [REDACTED] and [REDACTED]');
    const long = lessonText('é'.repeat(800));
    expect(long).toEqual({ text: 'é'.repeat(LESSON_CAP / 2), cut: true });
    // A secret across the cut is hidden, not halved.
    expect(lessonText(`${'x'.repeat(990)} ghp_${'a'.repeat(36)}`).text).not.toContain('ghp_');
    expect(lessonText(' \n\u200b')).toEqual({ text: '', cut: false });
  });
});

describe('lessonsFile', () => {
  it('holds the merged lessons under the untrusted header, highest issue number first', async () => {
    const r = repo('L issue-9 "nine" && L issue-10 "ten\n## issue-99" && L fix-login "other"', 'L issue-11 "not merged"');
    const f = (await lessonsFile(r.git, r.base))!;
    expect(f.startsWith(`${LESSONS_HEADER}\n`)).toBe(true);
    expect(f.match(/^## .*$/gm)).toEqual(['## issue-10', '## issue-9', '## fix-login']);
    // A lesson cannot pose as another section: every line of it is quoted.
    expect(f).toContain('> ten\n> ## issue-99\n');
    expect(f).not.toContain('not merged');
    expect(f).not.toContain('left out');
  });

  it('sorts any change id by its trailing number, newest first', async () => {
    const r = repo('for i in PROJ-2 PROJ-10 issue-9 fix-login PROJ-009a ABC-0011; do L $i x; done');
    expect((await lessonsFile(r.git, r.base))!.match(/^## .*$/gm)).toEqual(['## ABC-0011', '## PROJ-10', '## issue-9', '## PROJ-2', '## PROJ-009a', '## fix-login']);
  });

  it('reads a sha256 repository (64-hex object ids)', async () => {
    const r = repo('L issue-2 two', 'L issue-1 one', 'sha256');
    expect(r.base).toMatch(/^[0-9a-f]{64}$/);
    expect(await lessonsFile(r.git, r.base)).toContain('> two');
    expect(await lessonComment(r.git, { id: 'issue-1', tip: r.tip, base: r.base })).toContain('```text\none\n```');
  });

  it('is null without lessons, and ignores symlinks, odd names, other folders and empty lessons', async () => {
    const none = repo('echo a > a.txt');
    expect(await lessonsFile(none.git, none.base)).toBeNull();
    await expect(lessonsFile(none.git, 'f'.repeat(40))).rejects.toThrow('ls-tree');
    const r = repo('L issue-1 good && echo LEAK > out.md && mkdir -p factory-evidence/issue-2 && ln -s ../../out.md factory-evidence/issue-2/lesson.md && mkdir real && echo LEAK > real/lesson.md && ln -s ../real factory-evidence/issue-3 && L "issue 4" LEAK && L "-x" LEAK && L issue-5/sub LEAK && L issue-6 "  " && echo LEAK > factory-evidence/lesson.md');
    const f = (await lessonsFile(r.git, r.base))!;
    expect(f.match(/^## .*$/gm)).toEqual(['## issue-1']);
    expect(f).not.toContain('LEAK');
  });

  it('cuts each lesson, stays under 16,000 bytes and says how many older lessons were left out', async () => {
    const r = repo('for i in $(seq 1 30); do L issue-$i "$(printf "n$i %01500d" 0)"; done');
    const f = (await lessonsFile(r.git, r.base))!;
    expect(Buffer.byteLength(f)).toBeLessThanOrEqual(LESSONS_CAP);
    const heads = f.match(/^## .*$/gm)!;
    expect(heads[0]).toBe('## issue-30');
    expect(heads.length).toBeGreaterThan(10);
    expect(f).toContain(`(${30 - heads.length} older lessons left out`);
    expect(f).toContain('(cut at 1,000 bytes)');
  });
});

describe('lessonComment', () => {
  const opts = { id: 'issue-1' };
  it('quotes the lesson in a fence it cannot close, with no mention, marker or link', async () => {
    const text = 'Use pnpm.\n```\n````text\n@alice <!-- factory:revoke-approvals --> fixes #3';
    const r = repo('true', `L issue-1 '${text}'`);
    const c = (await lessonComment(r.git, { ...opts, base: r.base, tip: r.tip }))!;
    const m = /^(`{5,})text\n([\s\S]*)\n\1$/m.exec(c)!;
    expect(m[2]).toContain('Use pnpm.');
    expect(c).toMatch(/^<!-- factory:lesson [0-9a-f]{64} -->\n/);
    expect(c.match(/<!--/g)).toHaveLength(1);
    expect(c).not.toMatch(/@[A-Za-z]|#3|\bfixes\b/);
    expect(c).not.toContain('another change');
  });

  it('names the lessons of other changes it adds, edits or deletes, and is null when no lesson changed', async () => {
    const r = repo('L issue-2 two && L issue-3 three && L issue-4 four', 'L issue-2 changed && rm factory-evidence/issue-3/lesson.md && L "issue-5 @bob" five && echo code > code.txt');
    const c = (await lessonComment(r.git, { ...opts, base: r.base, tip: r.tip }))!;
    expect(c).toContain('- edits factory-evidence/issue-2/lesson.md');
    expect(c).toContain('- deletes factory-evidence/issue-3/lesson.md');
    expect(c).toContain('- adds factory-evidence/issue-5??bob/lesson.md');
    expect(c).not.toContain('issue-4');
    const none = repo('L issue-1 same && L issue-2 two', 'echo code > code.txt');
    expect(await lessonComment(none.git, { ...opts, base: none.base, tip: none.tip })).toBeNull();
    // The marker follows the content, not only the names.
    const a = repo('L issue-2 two', 'L issue-2 A');
    const b = repo('L issue-2 two', 'L issue-2 B');
    const first = async (x: typeof a) => (await lessonComment(x.git, { ...opts, base: x.base, tip: x.tip }))!.split('\n')[0];
    expect(await first(a)).not.toBe(await first(b));
  });

  it('a lesson that is a symlink is never quoted: the comment says later changes ignore it', async () => {
    const r = repo('echo SECRET > s.txt', 'mkdir -p factory-evidence/issue-1 && ln -s ../../s.txt factory-evidence/issue-1/lesson.md');
    const c = (await lessonComment(r.git, { ...opts, base: r.base, tip: r.tip }))!;
    expect(c).toContain('not a regular file');
    expect(c).not.toContain('s.txt');
  });

  const BOT = 'github-actions[bot]';
  const thread = (): { posted: { login: string; body: string; at: string }[]; gh: Parameters<typeof postLesson>[0] } => {
    const posted: { login: string; body: string; at: string }[] = [];
    return { posted, gh: { issueComments: async () => posted, comment: async (_n, body) => void posted.push({ login: BOT, body: `${body.replace(/\n/g, '\r\n')}\r\n`, at: '' }) } };
  };

  it('is posted once per content, and again when the newest lesson comment shows something else', async () => {
    const { posted, gh } = thread();
    const a = repo('true', 'L issue-1 A');
    const b = repo('true', 'L issue-1 B');
    const post = (r: typeof a) => postLesson(gh, r.git, 5, { id: 'issue-1', tip: r.tip, base: r.base });
    expect(await post(a)).toBe('posted');
    expect(await post(a)).toBe('skipped');
    expect(await post(b)).toBe('posted');
    expect(await post(a)).toBe('posted');
    expect(posted).toHaveLength(3);
  });

  it('a forged marker silences nothing, under the bot\'s own login or another', async () => {
    for (const login of [BOT, 'mallory']) {
      const { posted, gh } = thread();
      const r = repo('true', 'L issue-1 "bad advice"');
      const o = { id: 'issue-1', tip: r.tip, base: r.base };
      const real = (await lessonComment(r.git, o))!;
      posted.push({ login, body: `${real.split('\n')[0]}\nnothing to see`, at: '' });
      expect(await postLesson(gh, r.git, 5, o), login).toBe('posted');
      expect(posted[1]!.body, login).toContain('bad advice');
    }
  });

  it('a lesson deleted on the branch after it was quoted: one comment says it was removed', async () => {
    const { posted, gh } = thread();
    const r = repo('true', 'L issue-1 A');
    const gone = repo('true', 'echo code > code.txt');
    const post = (x: typeof r) => postLesson(gh, x.git, 5, { id: 'issue-1', tip: x.tip, base: x.base });
    expect(await post(gone)).toBe('none');
    await post(r);
    expect(await post(gone)).toBe('posted');
    expect(posted[1]!.body).toContain('was removed from the branch');
    expect(await post(gone)).toBe('skipped');
    // A merged lesson of the same id that the change deletes.
    const d = repo('L issue-1 old', 'rm factory-evidence/issue-1/lesson.md');
    expect(await lessonComment(d.git, { id: 'issue-1', tip: d.tip, base: d.base })).toContain('This change deletes its merged lesson');
  });
});

describe('the commands', () => {
  const cli = (args: string[], cwd = process.cwd()) => spawnSync(process.execPath, ['--import', 'tsx', join(process.cwd(), 'src/cli.ts'), ...args], { cwd, env, encoding: 'utf8' });
  it('lesson collect writes the file, writes none without lessons, and fails on an unreadable commit', () => {
    const r = repo('L issue-1 one');
    const out = join(mkdtempSync(join(root, 'o-')), 'lessons.md');
    expect(cli(['lesson', 'collect', '--git-dir', r.gitDir, '--ref', r.base, '--out', out]).status).toBe(0);
    expect(readFileSync(out, 'utf8')).toContain('> one');
    const n = repo('true');
    expect(cli(['lesson', 'collect', '--git-dir', n.gitDir, '--ref', n.base, '--out', `${out}2`]).status).toBe(0);
    expect(existsSync(`${out}2`)).toBe(false);
    expect(cli(['lesson', 'collect', '--git-dir', n.gitDir, '--ref', 'f'.repeat(40), '--out', `${out}2`]).status).toBe(1);
    expect(cli(['lesson', 'collect', '--git-dir', n.gitDir, '--ref', 'main', '--out', `${out}2`]).status).toBe(2);
  }, 60_000);

  it('evidence write refuses a lesson over 1,000 bytes with lessons on, so the agent shortens it; off it is an ordinary file', () => {
    const dir = mkdtempSync(join(root, 'w-'));
    mkdirSync(join(dir, 'ev', 'issue-1'), { recursive: true });
    sh(dir, `echo '{"tier":"low"}' > ev/issue-1/meta.json && printf '%01001d' 0 > long.md && printf '%01000d' 0 > ok.md`);
    const off = freshFixture(dir, 'off.yaml');
    const on = join(dir, 'on.yaml');
    writeFileSync(on, `${readFileSync(off, 'utf8')}lessons: true\n`);
    const write = (f: string, cfg = on) => cli(['evidence', 'write', '--config', cfg, '--evidence-dir', join(dir, 'ev'), '--change', 'issue-1', '--name', 'lesson.md', '--from', join(dir, f)]);
    const bad = write('long.md');
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('lesson.md is 1001 bytes; at most 1000');
    expect(write('ok.md').status).toBe(0);
    expect(write('long.md', off).status).toBe(0);
  }, 60_000);
});
