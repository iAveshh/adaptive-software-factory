#!/usr/bin/env node
// The one-time move of our own projects from the old program (factory) to zforge (design, section 6). Never shipped;
// deleted once the projects are moved (plan, Task 6).
//
//   node scripts/move-project.mjs <clone> --zforge <path to the package's dist/zforge.mjs>
//
// It changes the clone's work tree and index, and commits and pushes nothing. Every check comes before the first change.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { Lexer, parse as parseYaml } from 'yaml';

const MANIFEST = '.factory/MANIFEST.json';
const CLI = '.factory/factory.mjs';
const PRELUDE = '.factory/prelude.sh';
const CONFIG = 'factory.yaml';
const WORKFLOW = '.github/workflows/factory.yml';
const SETTINGS = '.claude/settings.json';
const FOLDERS = [['factory-packs', 'zforge-packs'], ['factory-evidence', 'zforge-evidence']];
const CODEOWNERS = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'];
const MARKERS = [['# BEGIN adaptive-factory', '# END adaptive-factory'], ['<!-- BEGIN adaptive-factory -->', '<!-- END adaptive-factory -->']];
const BLOCK_FILES = [...CODEOWNERS, '.prettierignore', 'AGENTS.md', 'CLAUDE.md', '.github/copilot-instructions.md'];
/** The only folders the old install wrote files into that its manifest lists. */
const INSTALLED_IN = ['.factory/', '.claude/', '.agents/', '.github/'];
const HOOK_RE = /^node \.factory\/factory\.mjs hook (stop|pre-deploy)$/;
/** The project's ignore lists and configuration, where our paths are changed. */
const CONFIG_FILES = /^(\.gitignore|\.prettierignore|\.eslintignore|eslint\.config\.[cm]?[jt]s|\.github\/dependabot\.ya?ml)$/;
/** Our paths, not a part of a longer name, and not the same name in a folder of the project's (`config/factory.yaml`). */
const PATHS = /(?<![\w.-])(?<![\w-]\/)(\.github\/workflows\/factory\.yml|\.factory\/factory\.mjs|\.factory|factory\.yaml|factory-evidence|factory-packs|factory-work)(?![\w-]|\.\w)/g;
const NEW_PATH = (p) => p.replace(/factory/g, 'zforge');
/** In comments of the settings file: our labels, and our commands where they are written as commands. */
const LABELS = /(?<![\w./-])factory:(?=[a-z])/g;
const COMMANDS = /(?<=[`(])factory(?= (install|setup|update|settings|check|run|profile|validate-config|assistant|status|third-party)\b)/g;
const ENV_NAME = /\bFACTORY_(?=[A-Z0-9_])/g;
const LEFT = /factory|factories/i;

class Stop extends Error {}
const stop = (why) => {
  throw new Stop(why);
};
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const isMap = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
/** File text is data: no control character reaches the terminal. */
const shown = (s) => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, ' ');
const say = (s = '') => process.stdout.write(`${shown(s)}\n`);

let root = '';

const git = (...args) => execFileSync('git', ['-C', root, '--literal-pathspecs', ...args], { maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });

/** Stops when any part of `rel` is a link. */
function noLink(rel) {
  let at = root;
  for (const part of rel.split('/')) {
    at = join(at, part);
    let st;
    try {
      st = lstatSync(at);
    } catch (e) {
      if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return;
      throw e;
    }
    if (st.isSymbolicLink()) stop(`${rel} is a link or lies behind one; this script does not follow links`);
  }
}

function there(rel) {
  try {
    lstatSync(join(root, rel));
    return true;
  } catch {
    return false;
  }
}

/** Every file under the folder `rel`, ignored ones too; stops on a link. */
function walk(rel) {
  noLink(rel);
  if (!there(rel)) return [];
  return readdirSync(join(root, rel), { withFileTypes: true }).flatMap((e) => {
    const p = `${rel}/${e.name}`;
    if (e.isSymbolicLink()) stop(`${p} is a link; this script does not follow links`);
    return e.isDirectory() ? walk(p) : [p];
  });
}

const read = (rel) => {
  noLink(rel);
  return readFileSync(join(root, rel));
};

/** path -> git's file mode, from the index (which equals HEAD: the tree is clean). */
function trackedFiles() {
  return new Map(git('ls-files', '-s', '-z').toString().split('\0').filter((l) => l !== '')
    .map((l) => [l.slice(l.indexOf('\t') + 1), l.slice(0, 6)]));
}

// ---------- what was installed ----------

function manifest() {
  let m;
  try {
    m = JSON.parse(read(MANIFEST).toString());
  } catch (e) {
    if (e instanceof Stop) throw e;
    stop(`${MANIFEST} cannot be read: ${e.message}`);
  }
  if (!isMap(m) || !isMap(m.files) || typeof m.cliSha256 !== 'string') stop(`${MANIFEST} is not a manifest of an install`);
  for (const p of Object.keys(m.files)) {
    const parts = p.split('/');
    if (parts.some((x) => x === '' || x === '.' || x === '..') || p.includes('\\') || !INSTALLED_IN.some((d) => p.startsWith(d))) {
      stop(`${MANIFEST} lists ${JSON.stringify(p)}, which no install writes`);
    }
  }
  return m;
}

/** True when the workflow is as installed, or differs only in the refs (and comments) of the installed actions. */
function sameWorkflow(text, want, refs) {
  if (sha256(text) === want) return true;
  const was = Object.entries(isMap(refs) ? refs : {});
  const back = was.reduce((t, [name, ref]) => t.replace(usesRe(name), (_m, head, _ref, _note, cr) => `${head}${ref}${cr}`), text);
  return sha256(back) === want;
}

const usesRe = (name) => new RegExp(`^([ \\t]*(?:- )?uses:[ \\t]+${name.replace(/[^\w/-]/g, '')}@)([^\\s#]+)([ \\t]+#[^\\r\\n]*)?(\\r?)$`, 'gm');

/** Stops, naming every installed file that is not as the install left it. */
function checkUnedited(m, tracked) {
  const want = { ...m.files, [CLI]: m.cliSha256 };
  const edited = [];
  for (const [path, hash] of Object.entries(want)) {
    noLink(path);
    if (!tracked.has(path)) {
      edited.push(`${path} (not in git)`);
      continue;
    }
    // As git has it: a checkout with CRLF endings is no edit.
    const blob = git('cat-file', 'blob', `HEAD:${path}`);
    const same = path === WORKFLOW ? sameWorkflow(blob.toString(), hash, m.workflowActions) : sha256(blob) === hash;
    if (!same) edited.push(path);
  }
  const known = new Set([...Object.keys(want), MANIFEST]);
  edited.push(...walk('.factory').filter((p) => !known.has(p)).map((p) => `${p} (not written by the install)`));
  if (edited.length > 0) stop(`changed since the install; put these back, or move your part elsewhere, then run this again:\n${edited.map((p) => `  ${p}`).join('\n')}`);
}

/** The team's own action pins: the remembered ones, and a SHA somebody changed in the workflow since. */
function teamPins(m, program) {
  const pins = { ...(isMap(m.pins) ? m.pins : {}) };
  if (there(WORKFLOW)) {
    const text = read(WORKFLOW).toString();
    const written = Object.entries(isMap(m.writtenPins) ? m.writtenPins : {});
    for (const [ref, sha] of written) {
      const name = ref.slice(0, ref.indexOf('@'));
      const found = [...new Set([...text.matchAll(usesRe(name))].map((x) => x[2]))];
      if (found.length === 1 && /^[0-9a-f]{40}$/.test(found[0]) && !written.some(([r, s]) => r.startsWith(`${name}@`) && s === found[0])) pins[ref] = found[0];
    }
  }
  // The new program refuses a ref it does not use; better to know before anything is changed.
  const shipped = join(dirname(program), '..', 'core', 'action-pins.json');
  if (Object.keys(pins).length > 0 && existsSync(shipped)) {
    const known = JSON.parse(readFileSync(shipped, 'utf8')).pins ?? {};
    const unknown = Object.keys(pins).filter((r) => !(r in known));
    if (unknown.length > 0) stop(`${MANIFEST}: the new program has no action ${unknown.join(', ')}, so it cannot keep your pin; remove the pin first`);
  }
  return pins;
}

// ---------- marked blocks ----------

/** `text` without its old block; `block` is what was taken out, or null. */
function withoutBlock(text, path) {
  const lines = text.split(/(?<=\n)/);
  for (const [begin, end] of MARKERS) {
    const at = (marker) => lines.flatMap((l, i) => (l.trim() === marker ? [i] : []));
    const [b, e] = [at(begin), at(end)];
    if (b.length === 0 && e.length === 0) continue;
    if (b.length !== 1 || e.length !== 1 || e[0] < b[0]) stop(`${path}: broken block (it needs one "${begin}" followed by one "${end}"); fix it by hand`);
    const before = lines.slice(0, b[0]);
    const after = lines.slice(e[0] + 1);
    // The blank line the install put before its block.
    while (before.length > 0 && before.at(-1).trim() === '' && (after.length === 0 || after[0].trim() === '')) before.pop();
    return { text: [...before, ...after].join(''), block: lines.slice(b[0], e[0] + 1).join('').replace(/\r?\n$/, '') };
  }
  return { text, block: null };
}

/** The one owner of the CODEOWNERS blocks, or of the manifest; undefined when neither names one. */
function ownerOf(m, blocks) {
  const inBlocks = new Set(blocks.filter((b) => CODEOWNERS.includes(b.path)).flatMap((b) => b.block.split('\n'))
    .map((l) => l.trim()).filter((l) => l !== '' && !l.startsWith('#')).map((l) => l.replace(/^\S+\s*/, '')));
  if (typeof m.owner === 'string') inBlocks.add(m.owner);
  if (inBlocks.size > 1 || inBlocks.has('')) stop(`CODEOWNERS and ${MANIFEST} do not name one owner (${[...inBlocks].join(', ')}); make them agree first`);
  return [...inBlocks][0];
}

// ---------- the project's own files ----------

/** Our hooks out of .claude/settings.json; the project's own stay. */
function withoutHooks(text) {
  let settings;
  try {
    settings = JSON.parse(text);
  } catch (e) {
    stop(`${SETTINGS} is not valid JSON: ${e.message}`);
  }
  const taken = [];
  if (!isMap(settings) || !isMap(settings.hooks)) return { text, taken };
  for (const [event, groups] of Object.entries(settings.hooks)) {
    if (!Array.isArray(groups)) continue;
    const kept = groups.flatMap((g) => {
      if (!isMap(g) || !Array.isArray(g.hooks)) return [g];
      const hooks = g.hooks.filter((h) => !(isMap(h) && HOOK_RE.test(h.command)));
      taken.push(...g.hooks.filter((h) => !hooks.includes(h)).map((h) => `${event}: ${h.command}`));
      return hooks.length === g.hooks.length ? [g] : hooks.length === 0 ? [] : [{ ...g, hooks }];
    });
    if (kept.length === 0) delete settings.hooks[event];
    else settings.hooks[event] = kept;
  }
  if (taken.length === 0) return { text, taken };
  if (Object.keys(settings.hooks).length === 0) delete settings.hooks;
  return { text: `${JSON.stringify(settings, null, 2)}\n`, taken };
}

/** Old paths, labels and commands named in the comments of the settings file; its values stay as they are. */
function inComments(yaml) {
  // The lexer's own marks are not text of the file. After \x1f comes a scalar, which may start with `#`.
  let out = '';
  let scalar = false;
  let same = '';
  for (const token of new Lexer().lex(yaml)) {
    if (token === '\x02' || token === '\x18' || token === '\x1f') {
      scalar ||= token === '\x1f';
      continue;
    }
    same += token;
    out += !scalar && token.startsWith('#') ? token.replace(PATHS, NEW_PATH).replace(LABELS, 'zforge:').replace(COMMANDS, 'zforge') : token;
    scalar = false;
  }
  if (same !== yaml) stop(`${CONFIG}: its comments cannot be read safely; change them by hand first`);
  return out;
}

/** Our paths in an ignore list or configuration file; a comment line of an ignore list or of YAML stays. */
function inConfig(path, text) {
  const hashComments = !/\.[cm]?[jt]s$/.test(path);
  return text.split(/(?<=\n)/).map((l) => (hashComments && l.trimStart().startsWith('#') ? l : l.replace(PATHS, NEW_PATH))).join('');
}

// ---------- the new program ----------

/** The package's full program: `zforge` on the PATH is the member program, which has no `install`. */
function programAt(path) {
  let real;
  try {
    real = realpathSync(path);
  } catch {
    return stop(`no program at ${path}`);
  }
  return basename(real) === 'zforge-member.mjs' ? join(dirname(real), 'zforge.mjs') : real;
}

const run = (program, args) => spawnSync(process.execPath, [program, ...args], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 });
const output = (r) => `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? r.error.message : ''}`.trimEnd();

// ---------- the move ----------

/** Every check, and the new text of every file that changes. Changes nothing. */
function plan(program) {
  const tracked = trackedFiles();
  if (git('status', '--porcelain', '--untracked-files=all').length > 0) stop('the work tree is not clean; commit or remove what `git status` shows first');
  noLink('.factory');
  const m = manifest();
  checkUnedited(m, tracked);
  // The install writes into these; an old hook or block that git does not hold would stay beside the new one.
  const local = [SETTINGS, ...BLOCK_FILES].filter((p) => there(p) && !tracked.has(p));
  if (local.length > 0) stop(`not in git, so its old hooks or block cannot be replaced; commit it, or move it away: ${local.join(', ')}`);
  if (!tracked.has(CONFIG)) stop(`${CONFIG} is not there or not in git`);
  const remove = [...new Set([...Object.keys(m.files), CLI, MANIFEST])].filter((p) => tracked.has(p));

  const moves = FOLDERS.filter(([from]) => there(from));
  // `git mv` takes ignored files along, and under the new name the way back (`git clean`) deletes them.
  const untracked = moves.flatMap(([from]) => walk(from)).filter((p) => !tracked.has(p));
  if (untracked.length > 0) stop(`git does not track these files in a folder that moves; move them elsewhere, then run this again:\n${untracked.map((p) => `  ${p}`).join('\n')}`);
  const taken = ['zforge.yaml', '.zforge', '.github/workflows/zforge.yml', ...FOLDERS.map(([, to]) => to), ...remove.filter((p) => !p.startsWith('.factory/')).map((p) => p.replace(/factory/g, 'zforge')).filter((p) => p.includes('zforge'))];
  const used = [...new Set(taken)].filter((p) => {
    noLink(p);
    return there(p);
  });
  if (used.length > 0) stop(`these new names are taken already: ${used.join(', ')}`);

  const writes = new Map();
  const blocks = [];
  let hooks = [];
  const removed = new Set(remove);
  const kept = [...tracked].filter(([path, mode]) => !removed.has(path) && mode !== '160000');
  for (const [path, mode] of kept) {
    const isBlockFile = BLOCK_FILES.includes(path);
    const isConfig = CONFIG_FILES.test(path);
    const special = isBlockFile || isConfig || path === SETTINGS || path === CONFIG;
    if (mode === '120000') {
      if (special) stop(`${path} is a link; this script does not follow links`);
      continue;
    }
    // Run records and pinned packs keep their text.
    if (FOLDERS.some(([from]) => path.startsWith(`${from}/`))) continue;
    // latin1 keeps every byte as it is, and all that is changed is ASCII.
    const before = read(path).toString('latin1');
    if (!special && (before.includes('\0') || !before.includes('FACTORY_'))) continue;
    let text = before;
    if (isBlockFile) {
      const out = withoutBlock(text, path);
      text = out.text;
      if (out.block !== null) blocks.push({ path, block: Buffer.from(out.block, 'latin1').toString() });
    }
    if (path === SETTINGS) {
      const out = withoutHooks(Buffer.from(text, 'latin1').toString());
      if (out.taken.length > 0) text = Buffer.from(out.text).toString('latin1');
      hooks = out.taken;
    }
    if (isConfig) text = inConfig(path, text);
    if (path === CONFIG) text = Buffer.from(inComments(Buffer.from(text, 'latin1').toString())).toString('latin1');
    text = text.replace(ENV_NAME, 'ZFORGE_');
    if (text !== before) writes.set(path, Buffer.from(text, 'latin1'));
  }

  // What the new program cannot read, before anything changes.
  const valid = run(program, ['validate-config', '--config', CONFIG]);
  if (valid.status !== 0) stop(`the new program does not accept ${CONFIG}:\n${output(valid)}`);
  const config = parseYaml(read(CONFIG).toString());
  const env = config?.environments;
  if (env?.profile !== undefined) {
    const profile = `factory-packs/profiles/${env.profile}.yaml`;
    if (!tracked.has(profile) || sha256(git('cat-file', 'blob', `HEAD:${profile}`)) !== env.profileSha256) {
      stop(`${profile} does not match environments.profileSha256`);
    }
    // The install reads the file of the work tree.
    if (sha256(read(profile)) !== env.profileSha256) {
      stop(`${profile} in your checkout does not match environments.profileSha256, though git's copy does (line endings): set core.autocrlf to false and check out again`);
    }
  }

  const owner = ownerOf(m, blocks);
  const branch = config?.codeHost?.defaultBranch;
  const install = ['install', '--target', root,
    ...(typeof m.harness === 'string' ? ['--harness', m.harness] : []),
    ...(typeof branch === 'string' ? ['--default-branch', branch] : []),
    ...(owner === undefined ? [] : ['--owner', owner])];
  return { remove, moves, writes, blocks, hooks, install, pins: teamPins(m, program) };
}

function apply(program, p) {
  say('Taken out (read these: a line somebody added inside a block is not put back):');
  for (const b of p.blocks) {
    say(`\nfrom ${b.path}:`);
    for (const line of b.block.split('\n')) say(`  | ${line.replace(/\r$/, '')}`);
  }
  if (p.hooks.length > 0) say(`\nfrom ${SETTINGS}, hooks:`);
  for (const h of p.hooks) say(`  | ${h}`);
  say('');

  for (const [path, content] of p.writes) {
    noLink(path);
    writeFileSync(join(root, path), content);
  }
  git('rm', '-q', '-f', '--', ...p.remove);
  for (const [from, to] of p.moves) git('mv', '--', from, to);
  git('mv', '--', CONFIG, 'zforge.yaml');

  // Inside .git: in the clone, and in no commit.
  const pins = join(root, '.git', 'zforge-move-pins.json');
  const withPins = Object.keys(p.pins).length > 0;
  if (withPins) writeFileSync(pins, JSON.stringify(p.pins));
  const installed = run(program, withPins ? [...p.install, '--pins', pins] : p.install);
  if (withPins) unlinkSync(pins);
  say(output(installed));
  if (installed.status !== 0) stop('`zforge install` failed (its output is above)');

  const written = [...(installed.stdout ?? '').matchAll(/^written (.+)$/gm)].map((x) => x[1]);
  const touched = [...new Set([...p.writes.keys()].map((x) => (x === CONFIG ? 'zforge.yaml' : x)).concat(written))].filter(there);
  const ignored = spawnSync('git', ['-C', root, 'check-ignore', '--', ...touched], { encoding: 'utf8' }).stdout.split('\n').filter((x) => x !== '');
  git('add', '--', ...touched.filter((x) => !ignored.includes(x)));
  if (ignored.length > 0) say(`\nWARNING: git ignores these, so a commit leaves them out: ${ignored.join(', ')}`);

  const valid = run(join(root, '.zforge', 'zforge.mjs'), ['validate-config']);
  say(`\nzforge validate-config: ${output(valid)}`);
  if (valid.status !== 0) stop('the moved project does not pass `zforge validate-config`');
}

/** Every line, and every path, that still names the old program. */
function left() {
  const records = new Map();
  const lines = [];
  for (const [path, mode] of trackedFiles()) {
    if (mode === '160000' || mode === '120000' || path === '.zforge/zforge.mjs') continue;
    const folder = FOLDERS.map(([, to]) => `${to}/`).find((f) => path.startsWith(f));
    if (folder === undefined && LEFT.test(path)) lines.push(`${path} (the name of the file)`);
    const text = read(path).toString();
    if (text.includes('\0')) continue;
    const found = text.split('\n').flatMap((l, i) => (LEFT.test(l) ? [`${path}:${i + 1}: ${l.trim().slice(0, 200)}`] : []));
    if (folder === undefined) lines.push(...found);
    else if (found.length > 0) {
      const at = records.get(folder) ?? { lines: 0, files: 0 };
      records.set(folder, { lines: at.lines + found.length, files: at.files + 1 });
    }
  }
  say('\nLines that still say factory, for a person to read:');
  for (const l of lines) say(`  ${l}`);
  if (lines.length === 0) say('  none');
  const n = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
  for (const [folder, at] of records) say(`  ${folder}: ${n(at.lines, 'line')} in ${n(at.files, 'file')} (run records and packs, kept as they were)`);
}

function main(argv) {
  const at = argv.indexOf('--zforge');
  const rest = argv.filter((_a, i) => at < 0 || (i !== at && i !== at + 1));
  if (at < 0 || argv[at + 1] === undefined || rest.length !== 1) {
    process.stderr.write('usage: node scripts/move-project.mjs <clone> --zforge <path to the package\'s dist/zforge.mjs>\n');
    return 2;
  }
  let changing = false;
  try {
    const program = programAt(resolve(argv[at + 1]));
    try {
      root = realpathSync(resolve(rest[0]));
      if (realpathSync(git('rev-parse', '--show-toplevel').toString().trim()) !== root) stop(`${rest[0]} is not the top folder of a clone`);
    } catch (e) {
      if (e instanceof Stop) throw e;
      stop(`${rest[0]} is not a git clone`);
    }
    if (!lstatSync(join(root, '.git')).isDirectory()) stop(`${rest[0]} is a linked work tree; use a clone of its own`);
    if (!there(MANIFEST)) {
      if (there('.zforge/MANIFEST.json') && !there(CONFIG) && !there('.factory')) {
        say('nothing to move: this project runs zforge already');
        return 0;
      }
      stop(`nothing to move: there is no ${MANIFEST}`);
    }
    const p = plan(program);
    changing = true;
    apply(program, p);
    left();
    if (there('factory-work')) say('\nfactory-work/ holds the local runs of the old program, and git may show it as untracked now: delete or rename it.');
    say('\nNothing is committed or pushed. All changes are staged: read them with `git diff --cached -M`.');
    return 0;
  } catch (e) {
    process.stderr.write(shown(`stopped: ${e instanceof Stop ? e.message : e.stack}\n`));
    if (changing) process.stderr.write(`The clone is changed in part. To go back, run in ${root}:\n  git reset --hard && git clean -fd\n`);
    else process.stderr.write('Nothing was changed.\n');
    return 1;
  }
}

process.exitCode = main(process.argv.slice(2));
