# One model setting

**Goal:** switching the model is one line in `factory.yaml`, and a model the installed Claude Code does not know stops before money is spent.

**Why:** today a team sets `agents[0].model` for CI and `localModel` for local runs, and must know both. Sonnet 5.6 needs Claude Code 2.1.354; an older one ran it anyway, at about twice the recorded cost (mock run on 2.1.319).

## Global constraints

- A config without `model` behaves exactly as before: same parsed values, same render, same fingerprint.
- The specific setting always wins over `model`.
- Reading the CI model at run time is not part of this (front door, batch 1, Task 1). That task reads `agents[0].model`, so `model` is filled in there when the config is loaded.
- `advisor.model` is not filled: it is a different role, and the install keeps the project's own value.

## Task 1: `model`

`src/config/schema.ts`: optional top-level `model: modelId`. In the final transform: `agents[0].model ??= model`, `localModel ??= model`. The refinements that need a model (OpenRouter, openai-compatible) look at the agent's model, else `model`. The AI reviewer needs nothing: with `aiReview.model` unset it already uses the agent's model, in CI and in local runs. When the CI agent and a local harness are different programs (claude-code and copilot) and `model` is set while `localModel` is not, `validate-config` warns that both get the same model id.

Tests: the old single `harness` form and the `agents` form; a specific value wins; `agents: []` with a local harness; OpenRouter with only `model`; a config without `model` parses, renders and fingerprints as before; the CI render has `--model <id>`.

Settings list: `model` comes first in its group, "The model every agent uses, unless a setting below names another."; the lines of `agents[].model`, `localModel` and `aiReview.model` name it as their default. The scaffold writes it as a commented line where the scaffold now writes the model, and `factory install --model` writes the top-level key. `docs/onboarding.md`: "To switch the model, change `model` in factory.yaml" and, until the front door's Task 1 lands, "then run `factory install` again".

## Task 2: the version a model needs

`src/harness/model-needs.ts`: `modelNeeds(model: string | undefined): string | undefined`, the lowest Claude Code version for a model id, from a short table with its source (`claude-sonnet-5-6`: 2.1.354; also with a provider prefix or a date suffix). Unknown models: undefined, nothing is checked.

- `validate-config`: an error when a `claude-code` CI agent's version (its `version`, else the factory's pin) is lower than any model that agent can run needs: the agent's, `aiReview.model`, each `aiReview.levels.*.model`. The message names the setting, the model, both versions and what to change.
- `factory run` (local): compares `claude --version` with the model it is about to use (the second look's too) before the agent starts, and stops with "run `claude update`". A version it cannot read warns and goes on.

Tests: each refusal, equal and newer versions pass, unknown model passes, copilot is never checked.

## Review focus

1. `model` set together with `harness: copilot` and `localHarnesses: [claude-code]`.
2. `factory run --model X` with an old CLI.
3. A re-install of an existing project that has `agents[0].model`: nothing moves.
4. The model id on Bedrock or OpenRouter (`anthropic/claude-sonnet-5.6`).
5. A pre-release version string from `claude --version`.
