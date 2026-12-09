# sample-app

A small in-memory todo API (Node `http`, TypeScript, no runtime dependencies).

## Run

    npm install
    npm test            # vitest
    npm run build       # tsc -> dist/
    npm start           # PORT=3000 by default

Routes: `GET /health`, `GET /todos`, `POST /todos` (`{"title": "..."}`), `PATCH /todos/:id/complete`.
Request bodies are capped at 16 KiB and must be `application/json`.

## Sandbox deploy

`node scripts/deploy-sandbox.mjs` builds, copies `dist/` into `.sandbox-deploy/<FACTORY_ENVIRONMENT>/`
(default `staging`), starts it on a free port, checks `/health`, prints `deployed <env> on port <p>`
and stops it again. Exit 0 means healthy; 1 means the deploy failed; 2 means a bad environment name.

## Factory acceptance

This directory is the proof repo for the adaptive software factory's Phase 1 acceptance. Copy it into
its own GitHub repository, run `factory install` (see the factory's `docs/onboarding.md`), then drive the
tickets in `acceptance-tickets/` through the three gates:

1. `01-due-dates.md`: a normal medium-risk feature.
2. `02-allow-empty-title.md`: a failure-path ticket that contradicts an existing test; the factory must
   either implement it and update that test with justification, or stop and comment. It must not silently delete the test.
3. `03-auth-header.md`: a high-risk change under `src/auth/` (rule in `factory.yaml`).

`factory.yaml` here is hand-written; `thirdParty` entries carry a review date that goes stale, so rerun the
installer rather than editing them.
