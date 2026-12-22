// What must be right before a tag is released: `node scripts/release-check.mjs <tag> [notes-file]` exits 0, or prints
// each problem. With a notes file it also writes the version's part of CHANGELOG.md there. The release workflow runs it
// before `npm ci`, so it imports Node built-ins only.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Half of the 180 days after which an install refuses the package (src/third-party/registry.ts). */
const MAX_REVIEW_AGE_DAYS = 90;
const DAY_MS = 86_400_000;

export function readReleaseFiles(root) {
  const read = (path) => readFileSync(join(root, path), 'utf8');
  return { packageJson: read('package.json'), versionTs: read('src/version.ts'), changelog: read('CHANGELOG.md'), registry: read('third-party.json'), actionPins: read('core/action-pins.json') };
}

/** The lines under `## <version> (<date>)` up to the next version, or undefined when there is no such part. */
export function releaseNotes(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const head = new RegExp(`^## ${version.replace(/[.+]/g, '\\$&')} \\(\\d{4}-\\d{2}-\\d{2}\\)$`);
  const at = lines.findIndex((l) => head.test(l));
  if (at < 0) return undefined;
  const end = lines.findIndex((l, i) => i > at && l.startsWith('## '));
  return `${lines.slice(at + 1, end < 0 ? lines.length : end).join('\n').trim()}\n`;
}

export function releaseProblems(tag, files, now) {
  const problems = [];
  const { version } = JSON.parse(files.packageJson);
  if (tag !== `v${version}`) problems.push(`the tag is "${tag}", and package.json's version needs the tag v${version}`);
  const inCode = /FACTORY_VERSION = '([^']*)'/.exec(files.versionTs)?.[1];
  if (inCode !== version) problems.push(`FACTORY_VERSION in src/version.ts is ${inCode ?? 'missing'}, package.json has ${version}`);
  const notes = releaseNotes(files.changelog, version);
  if (notes === undefined) problems.push(`CHANGELOG.md has no "## ${version} (<YYYY-MM-DD>)" section`);
  else if (!/^### Needs your attention$/m.test(notes)) problems.push(`CHANGELOG.md: the ${version} section has no "### Needs your attention" part`);
  const reviews = [
    ...JSON.parse(files.registry).map((e) => [`third-party.json: ${e.name}@${e.version}`, e.reviewedAt]),
    ['core/action-pins.json', JSON.parse(files.actionPins).reviewedAt],
  ];
  for (const [what, reviewedAt] of reviews) {
    const age = Math.floor((now.getTime() - Date.parse(`${reviewedAt}T00:00:00Z`)) / DAY_MS);
    // A date that does not parse gives NaN, which is refused too.
    if (!(age >= 0 && age <= MAX_REVIEW_AGE_DAYS)) problems.push(`${what}: reviewedAt ${reviewedAt ?? 'is missing'} is not a date of the last ${MAX_REVIEW_AGE_DAYS} days, review it again`);
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [tag, notesFile] = process.argv.slice(2);
  if (tag === undefined) {
    process.stderr.write('usage: node scripts/release-check.mjs <tag> [notes-file]\n');
    process.exit(2);
  }
  const files = readReleaseFiles('.');
  const problems = releaseProblems(tag, files, new Date());
  for (const p of problems) process.stderr.write(`${p}\n`);
  if (problems.length > 0) process.exit(1);
  if (notesFile !== undefined) {
    mkdirSync(dirname(notesFile), { recursive: true });
    writeFileSync(notesFile, releaseNotes(files.changelog, JSON.parse(files.packageJson).version));
  }
  process.stdout.write(`ok: ${tag} can be released\n`);
}
