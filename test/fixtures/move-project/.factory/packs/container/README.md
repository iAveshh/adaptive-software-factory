# Pack: container

The generic pack: any container image as one local resource, for the tests of the client's app.

## Resource inputs

| Input | Required | Meaning |
| --- | --- | --- |
| `image` | yes | The image, pinned by digest: `name[:tag]@sha256:<64 hex>` |
| `port` | yes | The container port (1 to 65535) |
| `hostPort` | no | The published port on the runner; default `port` |
| `env` | no | Environment of the container (a map of text) |
| `health` | no | A health command, for example `pg_isready -U postgres`. Letters, digits, space and `_ . / : = @ % + , -` only; no quote |
| `outputs` | no | Extra outputs (a map of name to text). `{port}` is replaced by the host port |

## Outputs

For a resource called `db`: `FACTORY_DB_HOST` (`localhost`), `FACTORY_DB_PORT` (the host port), and one `FACTORY_DB_<NAME>` for each entry of `outputs`.

## Example

```yaml
environments:
  resources:
    db:
      local:
        pack: container@1
        image: postgres:16.4@sha256:<digest>
        port: 5432
        env: { POSTGRES_PASSWORD: postgres }
        health: pg_isready -U postgres
        outputs: { url: "postgres://postgres:postgres@localhost:{port}/postgres" }
```

## Secrets

There are none. Passwords and keys in a local resource are fixed test values. They appear in the workflow text and in `factory.yaml`; do not use a real credential here.

An image named in `factory.yaml` needs an entry in the client's `thirdParty` (`image:<repository>`, `version: <digest>`); see `docs/third-party.md`.
