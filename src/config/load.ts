import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { factoryConfigSchema, type FactoryConfig } from './schema.js';

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export function loadConfig(path: string): FactoryConfig {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (e) {
    throw new ConfigError(`Cannot read config ${path}: ${(e as Error).message}`);
  }
  return parseConfig(raw, path);
}

/** Parses and validates factory.yaml text; `label` names its source (a path) in error messages. */
export function parseConfig(raw: string, label: string): FactoryConfig {
  let data: unknown;
  try {
    data = parse(raw);
  } catch (e) {
    throw new ConfigError(`Invalid YAML in ${label}: ${(e as Error).message}`);
  }
  const result = factoryConfigSchema.safeParse(data);
  if (!result.success) {
    const lines = result.error.issues.map(
      (i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`,
    );
    throw new ConfigError(`Invalid config ${label}:\n${lines.join('\n')}`);
  }
  return result.data;
}
