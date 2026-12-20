import { describe, expect, it } from 'vitest';
import { configImages, resolveEnvironments } from '../src/env/resolve.js';
import { environmentsSchema } from '../src/env/schema.js';

const D = `sha256:${'a'.repeat(64)}`;
const src = { catalogDir: 'core/packs', clientDir: null };
const env = (resources: Record<string, unknown>) => environmentsSchema.parse({ resources });

describe('resolveEnvironments', () => {
  it('a container resource becomes one service and its variables', () => {
    const r = resolveEnvironments(env({ db: { local: { pack: 'container@1', image: `postgres:16.4@${D}`, port: 5432, env: { POSTGRES_PASSWORD: 'postgres' }, health: 'pg_isready -U postgres', outputs: { url: 'postgres://postgres:postgres@localhost:{port}/postgres' } } } }), src);
    expect(r.services).toEqual([{ id: 'fx-db', image: `postgres:16.4@${D}`, ports: ['5432:5432'], env: { POSTGRES_PASSWORD: 'postgres' }, options: '--health-cmd "pg_isready -U postgres" --health-interval 5s --health-timeout 5s --health-retries 20' }]);
    expect(r.vars).toEqual({ FACTORY_DB_HOST: 'localhost', FACTORY_DB_PORT: '5432', FACTORY_DB_URL: 'postgres://postgres:postgres@localhost:5432/postgres' });
    expect(r.steps).toEqual([]);
    expect(r.images).toEqual([`postgres:16.4@${D}`]);
  });
  it('hostPort moves the published port and {port}', () => {
    const r = resolveEnvironments(env({ db: { local: { pack: 'container@1', image: `postgres:16.4@${D}`, port: 5432, hostPort: 15432, outputs: { url: 'x:{port}' } } } }), src);
    expect(r.services[0]!.ports).toEqual(['15432:5432']);
    expect(r.vars['FACTORY_DB_URL']).toBe('x:15432');
  });
  it('a fixed pack gives its units and outputs', () => {
    const r = resolveEnvironments(env({ files: { local: { pack: 'azurite@1' } } }), src);
    expect(r.services.map((s) => s.id)).toEqual(['fx-files']);
    expect(Object.keys(r.vars)).toEqual(['FACTORY_FILES_BLOB_URL', 'FACTORY_FILES_CONNECTION_STRING', 'FACTORY_FILES_QUEUE_URL', 'FACTORY_FILES_TABLE_URL']);
  });
  it('refuses, naming both: the same host port twice; variables that collide', () => {
    const two = { pack: 'container@1', image: `redis:7.4.1@${D}`, port: 6379 };
    expect(() => resolveEnvironments(env({ a: { local: two }, b: { local: two } }), src)).toThrow(/host port 6379 is used by a and b/);
    expect(() => resolveEnvironments(env({ a: { local: { ...two, outputs: { 'b-c': 'x' } } }, 'a-b': { local: { ...two, hostPort: 6380, outputs: { c: 'y' } } } }), src)).toThrow(/FACTORY_A_B_C comes from a\.b-c and a-b\.c/);
  });
  it('refuses an unknown input, a missing required input, an image without a digest, and a health command with a quote', () => {
    expect(() => resolveEnvironments(env({ files: { local: { pack: 'azurite@1', speed: 'fast' } } }), src)).toThrow(/files: azurite@1 has no input speed/);
    expect(() => resolveEnvironments(env({ db: { local: { pack: 'container@1', port: 5432 } } }), src)).toThrow(/db: image is required/);
    expect(() => resolveEnvironments(env({ db: { local: { pack: 'container@1', image: 'postgres:16', port: 5432 } } }), src)).toThrow(/db: image must be pinned by digest/);
    expect(() => resolveEnvironments(env({ db: { local: { pack: 'container@1', image: `postgres:16.4@${D}`, port: 5432, health: 'sh -c "x"' } } }), src)).toThrow(/db: health/);
  });
  it('reports every problem at once', () => {
    expect(() => resolveEnvironments(env({ a: { local: { pack: 'nope@1' } }, b: { local: { pack: 'container@1', port: 1 } } }), src)).toThrow(/unknown pack nope[\s\S]*b: image is required/);
  });
  it('configImages lists the images written in factory.yaml', () => {
    expect(configImages(env({ db: { local: { pack: 'container@1', image: `postgres:16.4@${D}`, port: 5432 } }, files: { local: { pack: 'azurite@1' } } }))).toEqual([`postgres:16.4@${D}`]);
  });
});
