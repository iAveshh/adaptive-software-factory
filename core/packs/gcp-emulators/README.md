# Pack: gcp-emulators

Local stand-ins for Google Cloud Pub/Sub and Firestore, the emulators of the Google Cloud CLI. No Google Cloud account is needed.

A service container cannot be given a command, so these start in the workflow's trusted `env-start` step (a `docker run -d` before any repository code, with no secret and no token), and the step waits up to 120 seconds for the port.

## Inputs

| Input | Meaning | Default |
| --- | --- | --- |
| `services` | which emulators to start: `pubsub` (port 8085), `firestore` (port 8086) | `[pubsub]` |

## Outputs

For a resource called `events`:

| Variable | Value |
| --- | --- |
| `FACTORY_EVENTS_PUBSUB_HOST` | `localhost:8085` |
| `FACTORY_EVENTS_FIRESTORE_HOST` | `localhost:8086` |
| `FACTORY_EVENTS_PROJECT` | `factory-local` |

An output of an emulator you did not list is still published, but nothing answers there: list the services you use. Set `PUBSUB_EMULATOR_HOST` or `FIRESTORE_EMULATOR_HOST` in the test from these.

## Secrets

There are none. The emulators take no credential; the project id `factory-local` is a made-up test value.

## Image

`gcr.io/google.com/cloudsdktool/google-cloud-cli:596.0.1-emulators`, pinned by digest in `pack.yaml` and reviewed in `third-party.json` (entry `image:gcr.io/google.com/cloudsdktool/google-cloud-cli`). Google removes versions older than a year from its registry, so this pin will stop pulling about a year after its date; re-review and update it before then.
