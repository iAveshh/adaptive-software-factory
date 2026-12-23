// Draws the architecture picture: docs/images/architecture-light.svg and architecture-dark.svg.
//
// The fonts and icons are not dependencies of this repository. Install them for one run,
// from the repository root (package.json stays as it is):
//
//   npm install --no-save opentype.js@1.3.4 @fontsource/poppins@5.3.1 lucide-static@0.468.0
//   node scripts/draw-architecture.mjs [output-folder]
//
// The output folder is docs/images unless you name another one. All text is drawn as letter
// outlines, so the picture looks the same on a machine without the font. Licences:
// docs/third-party.md and docs/images/LICENSES.md.
//
// The script prints "edge <text>" when a text is too near the border, and "near <a> | <b>"
// when two texts are too close. A good run prints nothing.
//
// The committed files also carry a content-credentials block (an xmlns:c2pa attribute and a
// <metadata> element) that was added after drawing. This script does not write it.
//
// Layout, top to bottom, on a 1000 x 830 canvas:
//   y  16..112  the zforge command and its four subcommands, and the assistant bubble
//   y 150..704  "Your GitHub repository": a title row, then three lanes
//               (You, AI agents, zforge) with the ticket's path running through them
//   y 755..811  "Fits what you have": five short columns

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const INSTALL = 'npm install --no-save opentype.js@1.3.4 @fontsource/poppins@5.3.1 lucide-static@0.468.0';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const modules = join(root, 'node_modules');
const missing = ['opentype.js', '@fontsource/poppins', 'lucide-static'].filter((name) => !existsSync(join(modules, name, 'package.json')));
if (missing.length) {
  console.error(`Missing: ${missing.join(', ')}. Run this in ${root}, then run the script again:\n  ${INSTALL}`);
  process.exit(1);
}

const opentype = createRequire(import.meta.url)('opentype.js');
const poppins = (weight) => opentype.loadSync(join(modules, `@fontsource/poppins/files/poppins-latin-${weight}-normal.woff`));
// r: regular, b: medium, h: headings (semi-bold), m: the command and file names (semi-bold)
const fonts = { r: poppins(400), b: poppins(500), h: poppins(600), m: poppins(600) };

const THEMES = {
  light: { bg: '#ffffff', ink: '#1c1c1d', mute: '#6b6b6d', line: '#e6e7e8', front: '#f8f8f8', you: '#ffffff', youInk: '#1c1c1d', youMute: '#6b6b6d', hot: '#fe5000', tint: '#fff7f3', second: '#004e42', ai: '#fcfcfc', node: '#ffffff', edge: '#c7c7c7', zf: '#f8f8f8', chip: '#ffffff', icon: '#404041' },
  dark: { bg: '#0d1117', ink: '#e6e7e8', mute: '#a3a5a8', line: '#2b2f35', front: '#161a20', you: '#0d1117', youInk: '#e6e7e8', youMute: '#a3a5a8', hot: '#f58220', tint: '#241a14', second: '#6dcdb8', ai: '#11151b', node: '#1a1f26', edge: '#454a51', zf: '#161a20', chip: '#1f242b', icon: '#d2d4d6' },
};

const W = 1000;
const H = 830;
const REPO_TOP = 150;

// Lane tops and bottom inside the repository box.
const LANE_YOU = REPO_TOP + 58;
const LANE_AGENTS = LANE_YOU + 158;
const LANE_ZFORGE = LANE_AGENTS + 176;
const LANES_END = LANE_ZFORGE + 162;

// The height of the ticket's path in each lane.
const PATH_YOU = LANE_YOU + 90;
const PATH_AGENTS = LANE_AGENTS + 68;
const PATH_ZFORGE = LANE_ZFORGE + 66;

// The x position of each step, left to right.
const STEP_X = [185, 247, 309, 371, 433, 495, 562, 629, 692, 820, 880, 942];

// Each step: [kind, icon, title, subtitle]. Kind: y = you, o = you, only sometimes,
// a = AI agents, z = zforge.
const STEPS = [
  ['y', 'ticket', 'Write a ticket'],
  ['a', 'file-text', 'Spec'],
  ['y', 'check', 'Approve spec'],
  ['a', 'list-checks', 'Plan'],
  ['y', 'check', 'Approve plan'],
  ['a', 'hammer', 'Build'],
  ['a', 'shield-check', 'Verify'],
  ['a', 'scan-eye', 'AI review'],
  ['o', 'user', 'Named reviewer', 'high risk only'],
  ['o', 'check', 'Approve deploy', 'if you deploy'],
  ['z', 'rocket', 'Deploy'],
  ['y', 'git-merge', 'Merge'],
];
const PATH_Y = { y: PATH_YOU, o: PATH_YOU, a: PATH_AGENTS, z: PATH_ZFORGE };

const TITLE = 'zenith-forge architecture';
const DESCRIPTION = 'The zforge command sets up and changes one file, zforge.yaml, in your GitHub repository; file changes arrive as a pull request. A ticket then moves between three lanes. You write the ticket, approve the spec and the plan, and merge. High-risk changes also need a named reviewer, and a deploy, if you set one up, needs your approval. AI agents write the spec, the plan and the code, verify it and review it. zforge, which is plain code and not AI, picks the next step, runs your tests itself, guards its own files, records every step and deploys only verified code.';

/** One decimal place at most. */
const n = (value) => +value.toFixed(1);

function draw(c) {
  let svg = '';
  const boxes = []; // the area of every text, to warn about overlaps
  const out = (line) => (svg += line + '\n');

  const width = (s, size, font) => fonts[font].getAdvanceWidth(s, size);

  const text = (s, x, y, size = 15, font = 'r', fill = c.ink, anchor = 'start') => {
    const w = width(s, size, font);
    if (anchor === 'middle') x -= w / 2;
    if (anchor === 'end') x -= w;
    if (x < 4 || x + w > W - 4) console.warn('edge', s);
    boxes.push([x, y - size * 0.75, x + w, y + size * 0.22, s]);
    out(`<path fill="${fill}" d="${fonts[font].getPath(s, x, y, size).toPathData(1)}"/>`);
    return w;
  };

  // A Lucide icon, centred on (x, y).
  const icon = (name, x, y, size, colour, stroke = 2) => {
    const shapes = readFileSync(join(modules, `lucide-static/icons/${name}.svg`), 'utf8')
      .replace(/<!--.*?-->/s, '')
      .replace(/<svg[^>]*>|<\/svg>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    out(`<g transform="translate(${n(x - size / 2)} ${n(y - size / 2)}) scale(${n((size / 24) * 100) / 100})" fill="none" stroke="${colour}" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round">${shapes}</g>`);
  };

  const rect = (x, y, w, h, radius, fill, extra = '') => out(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${radius}" fill="${fill}" ${extra}/>`);

  // A box whose right side slopes at 60 degrees; `cut` is how far the slope reaches.
  const slant = (x, y, w, h, cut, fill) => out(`<path d="M${x} ${y}H${x + w}L${n(x + w - cut)} ${y + h}H${x}z" fill="${fill}" stroke="${c.line}" stroke-width="1.2"/>`);
  const cutFor = (h) => n(h / Math.tan(Math.PI / 3));

  out(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="t d"><title id="t">${TITLE}</title><desc id="d">${DESCRIPTION}</desc>`);
  rect(0, 0, W, H, 0, c.bg);

  // --- The command: name on the left, then icon, subcommand and a few words for each.
  slant(16, 16, 968, 96, cutFor(96), c.front);
  text('zforge', 36, 59, 29, 'm', c.ink);
  text('one command to learn', 36, 88, 13, 'r', c.mute);
  const commands = [
    ['wand-sparkles', 'setup', 'sets it up'],
    ['stethoscope', 'check', 'finds what is off'],
    ['sliders-horizontal', 'settings', 'changes a setting'],
    ['refresh-cw', 'update', 'gets a new version'],
  ];
  commands.forEach(([name, command, words], k) => {
    const x = [202, 296, 413, 548][k];
    icon(name, x + 8, 53, 17, c.icon, 1.8);
    text(command, x + 23, 59, 15.5, 'm');
    text(words, x, 88, 13, 'r', c.mute);
  });

  // The assistant's speech bubble.
  out(`<path d="M692 34H912V92H708l-12 10V92H692z" fill="${c.chip}" stroke="${c.line}" stroke-width="1.2"/>`);
  text('or just ask the assistant', 706, 58, 13, 'r', c.mute);
  text('“Why is change 31 stuck?”', 706, 80, 14.5, 'b');

  // --- The repository box, with the arrow from the command into it.
  rect(16, REPO_TOP, 968, 554, 3, c.bg, `stroke="${c.line}" stroke-width="1.5"`);
  out(`<path d="M500 112V${REPO_TOP - 1}" stroke="${c.mute}" stroke-width="2" fill="none"/><path d="M492 ${REPO_TOP - 9}l8 10 8-10z" fill="${c.mute}"/>`);
  text('file changes arrive as a pull request you merge', 516, 137, 13, 'r', c.mute);
  icon('github', 47, REPO_TOP + 29, 20, c.ink);
  text('Your GitHub repository', 66, REPO_TOP + 35, 18, 'h');

  // The settings file tag, sized to its two texts and placed against the right edge.
  {
    const words = 'your settings in one file';
    const wordsWidth = width(words, 13, 'r');
    const nameWidth = width('zforge.yaml', 15, 'm');
    const w = wordsWidth + nameWidth + 58;
    const x = 967 - w;
    slant(n(x), REPO_TOP + 11, n(w), 36, cutFor(36), c.front);
    text('zforge.yaml', x + 14, REPO_TOP + 34, 15, 'm');
    text(words, x + 24 + nameWidth, REPO_TOP + 34, 13, 'r', c.mute);
  }

  // --- The three lanes: backgrounds, dividers, names.
  rect(17, LANE_YOU, 966, LANE_AGENTS - LANE_YOU, 0, c.you);
  rect(17, LANE_AGENTS, 966, LANE_ZFORGE - LANE_AGENTS, 0, c.ai);
  out(`<path d="M17 ${LANE_ZFORGE}H983V${LANES_END - 2}a2 2 0 0 1-2 2H19a2 2 0 0 1-2-2z" fill="${c.zf}"/>`);
  out(`<path d="M17 ${LANE_YOU}H983M17 ${LANE_AGENTS}H983M17 ${LANE_ZFORGE}H983" stroke="${c.line}" stroke-width="1.5"/>`);
  const laneName = (y, name, lines, ink, mute) => {
    text(name, 36, y, 19.5, 'h', ink);
    lines.forEach((line, i) => text(line, 36, y + 22 + i * 18, 13, 'r', mute));
  };
  laneName(LANE_YOU + 86, 'You', ['decide'], c.youInk, c.youMute);
  laneName(LANE_AGENTS + 68, 'AI agents', ['do the work'], c.ink, c.mute);
  laneName(LANE_ZFORGE + 60, 'zforge', ['keeps the rules.', 'Plain code, not AI'], c.ink, c.mute);

  // --- The ticket's path: straight inside a lane, an S-curve between lanes.
  let path = `M${STEP_X[0]} ${PATH_YOU}`;
  for (let k = 1; k < STEPS.length; k++) {
    const from = PATH_Y[STEPS[k - 1][0]];
    const to = PATH_Y[STEPS[k][0]];
    const middle = (STEP_X[k - 1] + STEP_X[k]) / 2;
    path += from === to ? `H${n(STEP_X[k])}` : `C${n(middle)} ${from} ${n(middle)} ${to} ${n(STEP_X[k])} ${to}`;
  }
  out(`<path d="${path}" fill="none" stroke="${c.hot}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>`);

  // The dotted loop from "AI review" back to "Build", with its label.
  const loopBottom = PATH_AGENTS + 55;
  out(`<path d="M${STEP_X[7]} ${PATH_AGENTS + 52}v8a16 16 0 0 1-16 16H${STEP_X[5] + 16}a16 16 0 0 1-16-16v-4" fill="none" stroke="${c.mute}" stroke-width="1.8" stroke-dasharray="2 6" stroke-linecap="round"/><path d="M${STEP_X[5] - 6} ${loopBottom + 3}l6-8 6 8z" fill="${c.mute}"/>`);
  {
    const words = 'fix and repeat';
    const w = width(words, 13, 'r');
    rect(n(STEP_X[6] - w / 2 - 7), PATH_AGENTS + 66, n(w + 14), 20, 4, c.ai); // a gap in the loop
    text(words, STEP_X[6], PATH_AGENTS + 81, 13, 'r', c.mute, 'middle');
  }

  // --- The steps: circles for yours, squares for the agents' and for zforge's.
  STEPS.forEach(([kind, name, title, subtitle], k) => {
    const x = STEP_X[k];
    const y = PATH_Y[kind];
    if (kind === 'y') {
      out(`<circle cx="${n(x)}" cy="${y}" r="26" fill="${c.you}"/><circle cx="${n(x)}" cy="${y}" r="22" fill="${c.tint}" stroke="${c.hot}" stroke-width="2"/>`);
      icon(name, x, y, 22, c.hot, name === 'check' ? 2.6 : 2);
      text(title, x, y - 36, 14, 'b', c.youInk, 'middle');
    }
    if (kind === 'o') {
      // dashed: not every ticket has this step
      out(`<circle cx="${n(x)}" cy="${y}" r="26" fill="${c.you}"/><circle cx="${n(x)}" cy="${y}" r="22" fill="${c.you}" stroke="${c.hot}" stroke-width="1.8" stroke-dasharray="4 5"/>`);
      icon(name, x, y, 22, c.hot, 2.2);
      text(title, x, y - 54, 14, 'b', c.youInk, 'middle');
      text(subtitle, x, y - 36, 13, 'r', c.youMute, 'middle');
    }
    if (kind === 'a') {
      rect(n(x - 23), y - 23, 46, 46, 3, c.node, `stroke="${c.edge}" stroke-width="1.5"`);
      icon(name, x, y, 25, c.icon, 1.6);
      text(title, x, y + 45, 14, 'b', c.ink, 'middle');
    }
    if (kind === 'z') {
      rect(n(x - 23), y - 23, 46, 46, 3, c.node, `stroke="${c.hot}" stroke-width="1.8" stroke-dasharray="4 5"`);
      icon(name, x, y, 25, c.icon, 1.6);
      text(title, x, y + 45, 14, 'b', c.ink, 'middle');
      text('verified code only', x, y + 64, 13, 'r', c.mute, 'middle');
    }
  });

  // --- zforge's four rules, in two columns and two rows.
  const rules = [
    ['route', 'Picks the next step'],
    ['flask-conical', 'Runs your tests itself'],
    ['lock', 'Guards its own files'],
    ['folder-check', 'Records every step'],
  ];
  rules.forEach(([name, words], k) => {
    const x = k % 2 ? 492 : 240;
    const y = LANE_ZFORGE + (k < 2 ? 56 : 102);
    icon(name, x, y, 22, c.second, 1.7);
    text(words, x + 22, y + 5, 14.5, 'r', c.ink);
  });

  // --- What it plugs into.
  text('Fits what you have', 36, 755, 18, 'h');
  const fits = [
    ['Tickets', 'GitHub issues or Jira'],
    ['AI agent', 'Claude Code (Copilot: early)'],
    ['Runs on', 'GitHub or your computer'],
    ['Your checks', 'your tests, your CI too'],
    ['Deploy', 'your command, if any'],
  ];
  fits.forEach(([name, words], k) => {
    const x = [36, 204, 424, 622, 804][k];
    text(name, x, 789, 14, 'b', c.ink);
    text(words, x, 811, 13, 'r', c.mute);
  });

  // Warn about texts that are closer than 5 units side by side.
  for (let i = 0; i < boxes.length; i++) {
    for (let k = i + 1; k < boxes.length; k++) {
      const p = boxes[i];
      const q = boxes[k];
      if (p[0] < q[2] + 5 && q[0] < p[2] + 5 && p[1] < q[3] && q[1] < p[3]) console.warn('near', p[4], '|', q[4]);
    }
  }
  out('</svg>');
  return svg;
}

const folder = resolve(process.argv[2] ?? join(root, 'docs/images'));
mkdirSync(folder, { recursive: true });
for (const [name, theme] of Object.entries(THEMES)) writeFileSync(join(folder, `architecture-${name}.svg`), draw(theme));
