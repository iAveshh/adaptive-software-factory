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
- Bundled npm packages (zod, yaml, picomatch) are listed because they are inside `dist/factory.mjs`; `esbuild` is build-time only and is listed for completeness. The status app's packages (MCP server, client, core and ext-apps, `@opentelemetry/api`, `@standard-schema/spec`, `preact`) are listed because they are bundled into the status app server or its view; see their review below. Versions must equal `package-lock.json` (tested).

## Network limits add no entry (2026-12-21)

The network limit (`network`, `factory net proxy`) uses our own proxy and `iptables`, `useradd` and `sudo` of the runner image. It adds no third-party skill, plugin, action or package, so this registry has no new entry for it. (GitHub's `gh-aw-firewall` was the fallback in the design; it is not used.)

## superpowers 7.0.2 license review (2026-12-09)

Status: REFERENCED, NOT INSTALLED. The skills name superpowers skills "where available" and fall back to their inline steps; the installer does not ship superpowers (it is not in `SHIPPED_ENTRIES`, the scaffolded `thirdParty` or `.factory/MANIFEST.json`). The entry stays in `third-party.json` as the review record for when a client installs it themselves.

The plugin's `LICENSE` file (in the local Claude Code plugin cache, `<plugin-cache>/superpowers-marketplace/superpowers/7.0.2/LICENSE`) is the MIT License, "Copyright (c) 2025 Jesse Vincent"; `plugin.json` also declares `MIT`. Excerpt that permits use:

> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software ... The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

Conclusion: depending on it and redistributing it in client installs is permitted, provided the copyright and permission notice travel with any copy.

## Status app packages license review (2026-12-14)

Status: BUNDLED into the local factory status MCP App server (not shipped to client installs; not in `SHIPPED_ENTRIES`). Versions equal `package-lock.json` (tested). Read in `node_modules`: each package's `LICENSE` file and the `license` field of its `package.json`.

- `@modelcontextprotocol/server` 2.5.0, `@modelcontextprotocol/core` 2.5.0: `package.json` declares `Apache-2.0`. The `LICENSE` file states that the MCP project is moving from MIT to Apache-2.0: new contributions are Apache-2.0, contributions whose authors have not consented to relicensing stay MIT, documentation (not specifications) is CC-BY-4.0; it then carries the full Apache License 2.0 and MIT texts. Recorded as `Apache-2.0`.
- `@modelcontextprotocol/ext-apps` 2.0.4: `package.json` declares `MIT`, but its `LICENSE` is the same MCP transition text as above (Apache-2.0 plus MIT for unrelicensed parts). Recorded as `MIT` (the declared id, which the registry test cross-checks); treat it as carrying the Apache-2.0 obligations too.
- `@opentelemetry/api` 1.9.1 (runtime dependency of the server package): `LICENSE` is the Apache License 2.0; `package.json` declares `Apache-2.0`.
- `preact` 11.3.0 (the view, bundled into the view HTML): `LICENSE` is the MIT License, "Copyright (c) 2015-present Jason Miller"; `package.json` declares `MIT`.
- `@standard-schema/spec` 1.1.0: `LICENSE` is the MIT License, "Copyright (c) 2024 Colin McDonnell"; `package.json` declares `MIT`.

- `@modelcontextprotocol/client` 2.5.0 (runtime dependency of ext-apps; a direct dependency here): bundled into the view HTML, because the view's `App` from `@modelcontextprotocol/ext-apps` imports it, and so into `dist/factory-status.mjs`, which carries the view. `package.json` declares `Apache-2.0`; its `LICENSE` is the same MCP transition text as `@modelcontextprotocol/server` (Apache-2.0 plus MIT for unrelicensed parts). Recorded as `Apache-2.0`. Its own dependencies `eventsource`, `eventsource-parser`, `jose` and `pkce-challenge` (all MIT) are reached by the view bundle's imports but contribute no code to it (esbuild metafile: 0 bytes in output), so they are not listed.

What ends up in each bundle was checked with an esbuild metafile (bytes in output per package): the view carries `preact`, `zod`, `@modelcontextprotocol/client`, `@modelcontextprotocol/core` and `@modelcontextprotocol/ext-apps`; the server carries the MCP server, core and ext-apps packages, `@opentelemetry/api`, `yaml` and `zod`. Not listed: `jsdom` is test-only.

Conclusion: depending on and redistributing all of them is permitted. MIT requires the copyright and permission notice to travel with any copy. Apache-2.0 (the MCP packages, `@opentelemetry/api`) requires, when redistributing, a copy of the license, notice of modified files, and that any `NOTICE` file the package ships is passed on (none of these packages ships one at these versions, so the requirement applies only if a later version adds one).

## Claude Code 2.1.319 license and terms review (2026-12-19)

Status: INSTALLED AT RUN TIME, NOT SHIPPED. The workflow runs `npm install -g @anthropic-ai/claude-code@2.1.319` on the runner. The factory never bundles, copies or changes Claude Code, so it does not redistribute it. A test checks that this entry's version equals `CLAUDE_CODE_VERSION` in `src/harness/claude-code.ts`.

Claude Code is not open source. Its [`LICENSE.md`](https://github.com/anthropics/claude-code/blob/main/LICENSE.md) reads "© Anthropic PBC. All rights reserved. Use is subject to Anthropic's Commercial Terms of Service", and the npm `license` field of 2.1.319 is `SEE LICENSE IN README.md`. There is no SPDX identifier, so the entry records `LicenseRef-Anthropic-Commercial-Terms`.

What Anthropic's [legal and compliance page](https://code.claude.com/docs/en/legal-and-compliance) says, and what it means for an install (read 2026-12-19):

- Terms: Commercial Terms for Claude API, Team and Enterprise users; Consumer Terms for Free, Pro, Max and Ultra users. Use is also subject to the Anthropic Usage Policy.
- Running Claude Code in a product or service for others needs the Commercial Terms (or a separate agreement) and two conditions: the binary is run as published, with no sign-in method removed or blocked; and the installer may not pay for, resell or intermediate Claude usage for its users. Each user signs in with their own API key, Claude plan or Bedrock / Google Cloud / Microsoft Foundry credential, billed to them.
- A customer may put its own API key in its own CI or secrets manager for its own authorised users, as long as usage is billed to the key owner and not resold.
- Subscription (OAuth) sign-in is for ordinary use by the plan's purchaser; Pro, Max and Ultra limits assume one person's usage. Products for others should use API keys. Nobody may collect or pass on another person's Claude.ai login or token.
- Names: "runs Claude Code" in plain text is allowed. The Claude Code or Anthropic name or logo may not be part of a product name or logo, or suggest Anthropic endorses it.

Conclusion: running the unchanged npm package in an install is permitted under Anthropic's terms when the repository owner's own credential pays (`docs/onboarding.md`, "Claude Code terms"). Re-read the page at each re-review: these terms change.

## Considered, not installed

Reference-only; if used they are vendored after review (design spec section 6, skill selection; governance is section 9), never installed from a marketplace.

- Factory plugin: reference only, not installed.
- Agent Protocols: reference only, not installed.
- ponytail: reference only, not installed.
- software-framework: reference only, not installed.
- ultrapowers-dev: reference only, not installed.
