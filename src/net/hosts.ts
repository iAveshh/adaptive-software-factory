import type { FactoryConfig } from '../config/schema.js';

/**
 * An exact host name: lower-case labels of letters, digits and hyphens (not at either end), at least one dot, 253
 * characters at most. No port, path, wildcard or IP address (the last label must hold a letter).
 */
export const HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function isHostName(s: string): boolean {
  if (!HOST_RE.test(s)) return false;
  // An IPv4 address has an all-digit last label; a real top-level name does not.
  if (/^[0-9]+$/.test(s.slice(s.lastIndexOf('.') + 1))) return false;
  // A name whose every label is a number (decimal, octal or hex: `0x7f.0x1`, `0177.1`, `1.2.3`) is an address in disguise.
  return !s.split('.').every((l) => /^(?:[0-9]+|0x[0-9a-f]*)$/.test(l));
}

/** Languages whose package registry the factory knows (the free text of stack.language, compared in lower case). */
const NPM_LANGUAGES = ['typescript', 'javascript', 'ts', 'js'];

export function hasDefaultRegistry(c: Pick<FactoryConfig, 'stack'>): boolean {
  return NPM_LANGUAGES.includes(c.stack.language.trim().toLowerCase());
}

/** The configured lists, with the npm registry added to `deps` for a TypeScript or JavaScript stack. */
export function networkLists(c: Pick<FactoryConfig, 'stack' | 'network'>): { deps: string[]; tests: string[]; deploy: string[] } {
  const n = c.network;
  const deps = [...(n?.deps ?? [])];
  if (hasDefaultRegistry(c) && !deps.includes('registry.npmjs.org')) deps.unshift('registry.npmjs.org');
  return { deps, tests: [...(n?.tests ?? [])], deploy: [...(n?.deploy ?? [])] };
}

/**
 * The hosts the CI agent may reach through its own proxy port (version 1: not a `factory.yaml` list, so a repository cannot
 * widen it). The model provider of its sign-in (Claude Code: Anthropic; OpenRouter for an OpenRouter key), then GitHub, which
 * the agent pushes to and comments through. Claude Code's telemetry host is not on it: row N13 saw the call succeed without
 * it. Only a Claude Code agent has a list (the network section is refused for any other).
 */
export function agentHosts(c: Pick<FactoryConfig, 'agents'>): string[] {
  const model = c.agents[0]?.auth === 'openrouter-key' ? 'openrouter.ai' : 'api.anthropic.com';
  return [model, 'github.com', 'api.github.com'];
}
