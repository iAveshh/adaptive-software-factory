# Third-party registry

Spec rule: every third-party skill or plugin is reviewed and version-pinned before it enters a client install. `third-party.json` is the owner's record of what was reviewed. `factory third-party check` and `factory validate-config` (for a client's `thirdParty`) enforce the mechanical part.

## What the registry is

`third-party.json` is the factory's own bill of materials and the authoritative source for what an install ships. A client's `factory.yaml` `thirdParty` lists what that client's install includes: the installer copies the entries it ships (`SHIPPED_ENTRIES`: zod, yaml, picomatch) from `third-party.json` into the scaffolded `factory.yaml`, and refuses to install if `checkRegistry` on `third-party.json` fails. In this repo, `npm run check:third-party` (after `npm run bundle`) runs the same check.

## Policy

- Before adding an entry, the owner reads the license text and confirms it permits depending on and redistributing the software in client installs, and reads the code or package for anything that runs at install or run time.
- Each entry records name, exact version, SPDX license identifier, `reviewedAt` (YYYY-MM-DD) and an https `source`.
- Pinning: every entry is an exact semver version (`X.Y.Z`, optionally with a pre-release or build suffix). Ranges, wildcards, partial versions, `latest` and `next` all fail the check. The one exception is a GitHub Actions entry (source under `https://github.com/actions/`), which may be a `vN` tag in this registry; see the Actions rule below.
- Freshness: an entry older than 180 days fails the check and must be re-reviewed (update `reviewedAt` only after actually re-reading the license and the changes since the last review). licenses recorded as the placeholder values "unverified" or "unknown" (case-insensitive) fail.
- Production consequence: the check uses the wall clock. 180 days after `reviewedAt`, `factory validate-config` FAILS. The generated workflow runs it on every run and in the weekly health job, so a stale review blocks work until the owner re-reviews and bumps `reviewedAt`. This is the intended policy.
- Actions: onboarding a client MUST replace the `actions/checkout`, `actions/setup-node` and `actions/upload-artifact` tags (`@v7`) in the rendered workflow with commit SHAs. The SHAs cannot be determined offline, so they are not recorded here.
- Bundled npm packages (zod, yaml, picomatch) are listed because they are inside `dist/factory.mjs`; `esbuild` is build-time only and is listed for completeness. Versions must equal `package-lock.json` (tested).

## superpowers 7.0.2 license review (2026-12-09)

Status: REFERENCED, NOT INSTALLED. The skills name superpowers skills "where available" and fall back to their inline steps; the installer does not ship superpowers (it is not in `SHIPPED_ENTRIES`, the scaffolded `thirdParty` or `.factory/MANIFEST.json`). The entry stays in `third-party.json` as the review record for when a client installs it themselves.

The plugin's `LICENSE` file (in the local Claude Code plugin cache, `<plugin-cache>/superpowers-marketplace/superpowers/7.0.2/LICENSE`) is the MIT License, "Copyright (c) 2025 Jesse Vincent"; `plugin.json` also declares `MIT`. Excerpt that permits use:

> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software ... The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

Conclusion: depending on it and redistributing it in client installs is permitted, provided the copyright and permission notice travel with any copy.

## TODO (owner): Claude Code license

`@anthropic-ai/claude-code` 2.1.319 (the version the workflow installs) is intentionally omitted from `third-party.json` pending an owner license review: no license text is available locally (the installed binary carries no license file or identifiable license wording). The owner must review the Claude Code license and terms before onboarding a client, then add the entry with the real license identifier.

## Considered, not installed

Reference-only; if used they are vendored after review (design spec section 6, skill selection; governance is section 9), never installed from a marketplace.

- Factory plugin: reference only, not installed.
- Agent Protocols: reference only, not installed.
- ponytail: reference only, not installed.
- software-framework: reference only, not installed.
- ultrapowers-dev: reference only, not installed.
