# Pack: localstack

LocalStack 4.14.0 is the last free Community release, from 2026-02-26 (not a current version: since 2026-03-23 its newer releases need a LocalStack account and token, also in CI). It receives no fixes, so use it for simple AWS calls (S3, SQS, SNS and the like) and expect gaps. Two ways around this: Moto's server image through the `container` pack, or a later pack that takes the client's own LocalStack token (not built).

A local stand-in for AWS services. One GitHub service container on port 4566; no AWS account is needed.

## Inputs

| Input | Meaning | Default |
| --- | --- | --- |
| `services` | list of LocalStack service names to start (`s3`, `sqs`, ...), each matching `^[a-z0-9-]{1,30}$`; becomes the `SERVICES` setting | `[s3]` |

## Outputs

For a resource called `aws`:

| Variable | Value |
| --- | --- |
| `FACTORY_AWS_ENDPOINT` | `http://localhost:4566` |
| `FACTORY_AWS_REGION` | `us-east-1` |
| `FACTORY_AWS_ACCESS_KEY_ID` | `test` |
| `FACTORY_AWS_SECRET_ACCESS_KEY` | `test` |

Point the AWS SDK's endpoint at `FACTORY_AWS_ENDPOINT` (for S3 also turn on path-style addressing).

## Secrets

There are none. `test` and `test` are the placeholder keys LocalStack documents; it accepts any value. They appear in this folder and in the rendered workflow. Never put a real AWS key in this resource.

## Image

`localstack/localstack:4.14.0`, pinned by digest in `pack.yaml` and reviewed in `third-party.json` (entry `image:localstack/localstack`). Licence: Apache-2.0, with LocalStack's End-User License Agreement for the free edition (it may send anonymised usage data and error reports; the pack sets `DISABLE_EVENTS=1`).
