# Pack: azurite

A local stand-in for Azure Storage (Blob, Queue and Table), the Azurite emulator from Microsoft (MIT licence). One GitHub service container; no Azure account is needed.

## Inputs

None.

## Outputs

For a resource called `files`:

| Variable | Value |
| --- | --- |
| `FACTORY_FILES_BLOB_URL` | `http://localhost:10000/devstoreaccount1` |
| `FACTORY_FILES_QUEUE_URL` | `http://localhost:10001/devstoreaccount1` |
| `FACTORY_FILES_TABLE_URL` | `http://localhost:10002/devstoreaccount1` |
| `FACTORY_FILES_CONNECTION_STRING` | the development-storage connection string for those three endpoints |

The ports are fixed (10000, 10001, 10002); only one `azurite` resource fits in a run.

## Secrets

There are none. The account name `devstoreaccount1` and its key are the values Microsoft publishes for Azurite (see the Azurite README, "Default storage account"). They appear in this folder and in the rendered workflow. Do not put a real storage key anywhere near this resource.

## Image

`mcr.microsoft.com/azure-storage/azurite:3.38.0`, pinned by digest in `pack.yaml` and reviewed in `third-party.json` (entry `image:mcr.microsoft.com/azure-storage/azurite`).
