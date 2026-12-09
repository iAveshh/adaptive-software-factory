# Require a bearer token on write endpoints

Protect the write endpoints with a simple shared secret.

## Acceptance criteria

- Add `src/auth/` with a check for an `Authorization: Bearer <token>` header.
- The expected token comes from the `API_TOKEN` environment variable, read at startup.
- If `API_TOKEN` is unset, write endpoints (`POST /todos`, `PATCH /todos/:id/complete`) respond 401 to every request (fail closed); `GET /health` and `GET /todos` stay open.
- A missing or wrong token gets 401 with `{error}`; the comparison is constant-time.
- Secrets never appear in logs, error messages or responses: neither the configured token nor a presented one.
- Tests cover correct, wrong, missing and unconfigured cases, plus a test that nothing written to stdout/stderr contains the token.

## Notes

Touches `src/auth/` and `src/server.ts`, so this is a high-tier change under `factory.yaml` and needs the stricter gate.
