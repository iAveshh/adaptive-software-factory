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
    expect(r.vars).toEqual({ ZFORGE_DB_HOST: 'localhost', ZFORGE_DB_PORT: '5432', ZFORGE_DB_URL: 'postgres://postgres:postgres@localhost:5432/postgres' });
    expect(r.steps).toEqual([]);
    expect(r.images).toEqual([`postgres:16.4@${D}`]);
  });
  it('hostPort moves the published port and {port}', () => {
    const r = resolveEnvironments(env({ db: { local: { pack: 'container@1', image: `postgres:16.4@${D}`, port: 5432, hostPort: 15432, outputs: { url: 'x:{port}' } } } }), src);
    expect(r.services[0]!.ports).toEqual(['15432:5432']);
    expect(r.vars['ZFORGE_DB_URL']).toBe('x:15432');
  });
  it('a fixed pack gives its units and outputs', () => {
    const r = resolveEnvironments(env({ files: { local: { pack: 'azurite@1' } } }), src);
    expect(r.services.map((s) => s.id)).toEqual(['fx-files']);
    expect(Object.keys(r.vars)).toEqual(['ZFORGE_FILES_BLOB_URL', 'ZFORGE_FILES_CONNECTION_STRING', 'ZFORGE_FILES_QUEUE_URL', 'ZFORGE_FILES_TABLE_URL']);
  });
  it('refuses, naming both: the same host port twice; variables that collide', () => {
    const two = { pack: 'container@1', image: `redis:7.4.1@${D}`, port: 6379 };
    expect(() => resolveEnvironments(env({ a: { local: two }, b: { local: two } }), src)).toThrow(/host port 6379 is used by a and b/);
    expect(() => resolveEnvironments(env({ a: { local: { ...two, outputs: { 'b-c': 'x' } } }, 'a-b': { local: { ...two, hostPort: 6380, outputs: { c: 'y' } } } }), src)).toThrow(/ZFORGE_A_B_C comes from a\.b-c and a-b\.c/);
  });
  it.each([['github', 'app-key'], ['github', 'voice-token'], ['github', 'app-bot-id'], ['github-app', 'key']])('refuses %s with the output %s: that variable is zforge\'s', (name, out) => {
    const local = { pack: 'container@1', image: `x@${D}`, port: 80, outputs: { [out]: 'x' } };
    expect(() => resolveEnvironments(env({ [name]: { local } }), src)).toThrow(/ZFORGE_GITHUB_[A-Z_]+ belongs to zforge/);
  });
  it('a resource called github has its own variables', () => {
    const r = resolveEnvironments(env({ github: { local: { pack: 'container@1', image: `x@${D}`, port: 80, outputs: { url: 'u' } } } }), src);
    expect(r.vars['ZFORGE_GITHUB_URL']).toBe('u');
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
  it('configImages lists the images written in zforge.yaml', () => {
    expect(configImages(env({ db: { local: { pack: 'container@1', image: `postgres:16.4@${D}`, port: 5432 } }, files: { local: { pack: 'azurite@1' } } }))).toEqual([`postgres:16.4@${D}`]);
  });

  it('localstack: the services list becomes SERVICES and the endpoint variables', () => {
    const r = resolveEnvironments(env({ aws: { local: { pack: 'localstack@1', services: ['s3', 'sqs'] } } }), src);
    expect(r.services).toHaveLength(1);
    expect(r.services[0]).toMatchObject({ id: 'fx-aws', ports: ['4566:4566'] });
    expect(r.services[0]!.env['SERVICES']).toBe('s3,sqs');
    expect(r.vars['ZFORGE_AWS_ENDPOINT']).toBe('http://localhost:4566');
    expect(r.vars['ZFORGE_AWS_ACCESS_KEY_ID']).toBe('test');
  });
  it('gcp-emulators: a start step per listed service, no service container', () => {
    const r = resolveEnvironments(env({ events: { local: { pack: 'gcp-emulators@1' } } }), src);
    expect(r.services).toEqual([]);
    expect(r.steps).toHaveLength(1);
    expect(r.steps[0]).toMatchObject({ id: 'fx-events-pubsub', waitPort: 8085 });
    expect(r.vars['ZFORGE_EVENTS_PUBSUB_HOST']).toBe('localhost:8085');
    const both = resolveEnvironments(env({ events: { local: { pack: 'gcp-emulators@1', services: ['pubsub', 'firestore'] } } }), src);
    expect(both.steps.map((x) => [x.id, x.waitPort])).toEqual([['fx-events-firestore', 8086], ['fx-events-pubsub', 8085]]);
    expect(() => resolveEnvironments(env({ events: { local: { pack: 'gcp-emulators@1', services: ['spanner'] } } }), src)).toThrow(/events: services/);
  });
});
