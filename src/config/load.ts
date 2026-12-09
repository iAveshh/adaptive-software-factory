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
  let data: unknown;
  try {
    data = parse(raw);
  } catch (e) {
    throw new ConfigError(`Invalid YAML in ${path}: ${(e as Error).message}`);
  }
  const result = factoryConfigSchema.safeParse(data);
  if (!result.success) {
    const lines = result.error.issues.map(
      (i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`,
    );
    throw new ConfigError(`Invalid config ${path}:\n${lines.join('\n')}`);
  }
  return result.data;
}
