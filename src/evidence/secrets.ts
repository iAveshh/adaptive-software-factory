const SECRET_KEY = /(TOKEN|KEY|SECRET|PASSWORD|CREDENTIAL)/i;

/** Values of env vars whose names look secret-bearing (length >= 4), for scrubbing. Never print these. */
export function secretValuesFrom(env: NodeJS.ProcessEnv = process.env): string[] {
  return Object.entries(env)
    .filter(([k, v]) => SECRET_KEY.test(k) && typeof v === 'string' && v.length >= 4)
    .map(([, v]) => v as string);
}
