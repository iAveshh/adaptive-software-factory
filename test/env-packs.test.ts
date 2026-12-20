import { readFileSync } from 'node:fs';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IMAGE_RE } from '../src/env/names.js';
import { findPack, folderHash, loadPack } from '../src/env/packs.js';

const tmp = (): string => mkdtempSync(join(tmpdir(), 'packs-'));
const D = `sha256:${'b'.repeat(64)}`;
const PACK = (extra = ''): string => `id: mine
version: 1.0.0
levels: [local]
units:
  - name: main
    image: example.com/mine:1.0@${D}
    start: service
    ports: [8080]
    env: {}
inputs: {}
outputs:
  url: http://localhost:8080
${extra}`;
const write = (dir: string, files: Record<string, string>): void => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
};
/** A client folder holding factory-packs/<id>/pack.yaml. */
const client = (id: string, yaml: string): { src: { catalogDir: string; clientDir: string }; dir: string } => {
  const root = tmp();
  write(root, { [`${id}/pack.yaml`]: yaml });
  return { src: { catalogDir: 'core/packs', clientDir: root }, dir: join(root, id) };
};

describe('packs', () => {
  it('loads the catalog packs container and azurite', () => {
    const az = loadPack('core/packs/azurite');
    expect(az.id).toBe('azurite');
    expect(az.units).toHaveLength(1);
    expect(az.units[0]!.start).toBe('service');
    expect(az.units[0]!.ports).toEqual([10000, 10001, 10002]);
    expect(az.units[0]!.image).toMatch(IMAGE_RE);
    expect(loadPack('core/packs/container').generic).toBe(true);
  });

  it('folderHash changes when a byte changes and ignores nothing', () => {
    const a = tmp();
    const b = tmp();
    write(a, { 'pack.yaml': PACK(), 'README.md': 'x' });
    write(b, { 'pack.yaml': PACK(), 'README.md': 'x' });
    expect(folderHash(a)).toBe(folderHash(b));
    write(b, { 'README.md': 'y' });
    expect(folderHash(a)).not.toBe(folderHash(b));
    symlinkSync('/etc/passwd', join(b, 'link'));
    expect(() => folderHash(b)).toThrow(/symlink/);
  });

  it('findPack: catalog by major', () => {
    const src = { catalogDir: 'core/packs', clientDir: null };
    expect(findPack('azurite@1', src, {}).id).toBe('azurite');
    expect(() => findPack('azurite@2', src, {})).toThrow(/azurite@2: the catalog has version 1\./);
    expect(() => findPack('nope@1', src, {})).toThrow(/unknown pack nope/);
  });

  it('findPack: a client pack needs its recorded hash', () => {
    const { src, dir } = client('mine', PACK());
    expect(() => findPack('mine@1', src, {})).toThrow(/environments\.packs\.mine/);
    expect(() => findPack('mine@1', src, { mine: 'f'.repeat(64) })).toThrow(/does not match/);
    expect(findPack('mine@1', src, { mine: folderHash(dir) }).id).toBe('mine');
    const clash = client('azurite', PACK().replace('id: mine', 'id: azurite'));
    expect(() => findPack('azurite@1', { catalogDir: 'core/packs', clientDir: clash.src.clientDir }, {})).toThrow(/azurite is a catalog pack/);
  });

  it('refuses fields of later levels and unsafe text', () => {
    const load = (yaml: string): unknown => {
      const dir = tmp();
      write(dir, { 'pack.yaml': yaml });
      return loadPack(dir);
    };
    expect(() => load(PACK('up: ./up.sh\n'))).toThrow(/not supported yet/);
    expect(() => load(PACK('identity: {}\n'))).toThrow(/not supported yet/);
    expect(() => load(PACK().replace('env: {}', "env: { A: '${{ secrets.X }}' }"))).toThrow();
    expect(() => load(PACK().replace('[local]', '[sandbox]'))).toThrow();
    expect(() => load(PACK().replace('start: service', 'start: step'))).toThrow(/command/);
    expect(() => load(PACK().replace('ports: [8080]', 'ports: [8080]\n    health: \'sh -c "x"\''))).toThrow();
    expect(load(PACK())).toBeTruthy();
  });

  it('loads the emulator packs localstack and gcp-emulators', () => {
    const ls = loadPack('core/packs/localstack');
    expect(ls.id).toBe('localstack');
    expect(ls.units).toHaveLength(1);
    expect(ls.units[0]).toMatchObject({ start: 'service', ports: [4566] });
    expect(ls.units[0]!.image).toMatch(/^localstack\/localstack:4\.14\.0@sha256:[0-9a-f]{64}$/);
    expect(ls.inputs['services']).toMatchObject({ type: 'list', env: 'SERVICES' });
    const gcp = loadPack('core/packs/gcp-emulators');
    expect(gcp.units.map((u) => [u.name, u.start, u.when, u.ports])).toEqual([['pubsub', 'step', 'pubsub', [8085]], ['firestore', 'step', 'firestore', [8086]]]);
    expect(gcp.units[0]!.command).toEqual(['gcloud', 'beta', 'emulators', 'pubsub', 'start', '--host-port=0.0.0.0:8085', '--project=factory-local']);
  });
  it('the localstack README says, first, that it is the last free Community release', () => {
    const md = readFileSync('core/packs/localstack/README.md', 'utf8');
    const first = md.split('\n\n')[1] ?? '';
    expect(first).toMatch(/last free Community release/);
    expect(first).toContain('2026-03-23');
    expect(first).toMatch(/Moto/);
  });
});
