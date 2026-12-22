# Installs where agent files are links: implementation plan

**Goal:** `factory install` works in a repository that keeps `CLAUDE.md`, `AGENTS.md` or `.claude/skills` as a symlink. Today it stops (13 of 54 sampled public repositories).

**Why it is safe to follow some links:** the danger of a link is that the factory's text lands somewhere the agent may change, or outside the repository. So a link is followed only when its target is itself a protected path of the same kind.

## Seen in the 54 repositories

| Link | Repositories |
|---|---|
| `CLAUDE.md` to `AGENTS.md`, or the reverse | zod, dbt-core, home-assistant, helm-charts, saleor, cal.com, mlflow, pytorch |
| `CLAUDE.md` and `AGENTS.md` to `.github/copilot-instructions.md` | wikipedia-ios |
| `.claude/skills` to `../.agents/skills` | backstage, dbt-core, sentry, home-assistant, pytorch, supabase, next.js |
| `.claude/skills` to `../agents/skills` | cal.com |

## Rules

1. Only the harness's own files may go through a link, and never `.claude/settings.json`. Every other path (`factory.yaml`, `.factory/`, workflows, forms, CODEOWNERS, `.prettierignore`) keeps refusing links as today.
2. A link is followed when its target is relative, stays inside the repository, exists, and resolves (through at most 8 links) to:
   - for an instruction file (`CLAUDE.md`, `AGENTS.md`, `.github/copilot-instructions.md`): one of those same three paths, a regular file;
   - for a skill or agent file: a path under `.agents/`, `.claude/`, `.github/skills/` or `.github/agents/`.
3. Any other link still stops the install before anything is written. The message names the link, where it points, and what to do: point it at a protected folder such as `.agents/skills`, or replace it with a real file or folder.
4. The link itself is never changed. The file it points at is written, and output, manifest and `.prettierignore` name that real path. `prevHash` falls back to the manifest entry of the link's path, so a folder turned into a link later is not taken for a local edit.
5. One real file gets one write. When the pointer file (`CLAUDE.md`, `.github/copilot-instructions.md`) and `AGENTS.md` are the same real file, it gets the managed block only: no `@AGENTS.md` line, which would import itself.
6. `CLAUDE.md` linked to `.github/copilot-instructions.md` while `AGENTS.md` is another file stops too (added after review).
7. The protected list does not change. cal.com's `agents/skills` is not protected, so cal.com still stops, with the clearer message.

## Tests (first)

- each row of the table installs (cal.com: stops, nothing written, message names `agents/skills`); the link is still a link with the same target; a second install rewrites nothing;
- `CLAUDE.md` to `AGENTS.md` holds the block once and no `@AGENTS.md` line; client text kept, CRLF kept; same for the reverse and for both to `.github/copilot-instructions.md`; `--harness copilot` with `.github/copilot-instructions.md` linked to `../AGENTS.md`;
- a client's own skill in `.agents/skills` is not touched; a client file at a factory skill's path is kept with the local-edit warning;
- stops with nothing written: absolute target, `../` out of the repository, dangling, a loop, `CLAUDE.md` to `factory.yaml` or `README.md`, `.claude/skills` to `src/`, `.claude/settings.json` linked, `.factory` linked;
- a normal install turned into the linked layout, then a newer skill text: updated, no local-edit warning;
- whatever reads the manifest or the installed skills (local run, validate-config, health) works with the linked layout.
