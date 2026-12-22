import { describe, expect, it } from 'vitest';
import { PINNED_ACTIONS } from '../src/ci/workflow.js';
import { choosePins, remembered } from '../src/install/remembered.js';

const sha = (c: string): string => c.repeat(40);
const CHECKOUT = 'actions/checkout@v7';
const NODE = 'actions/setup-node@v7';
const UPLOAD = 'actions/upload-artifact@v7';
const shipped = { [CHECKOUT]: sha('1'), [NODE]: sha('2'), [UPLOAD]: sha('3') };
const block = (...lines: string[]): string => ['* @acme/all', '# BEGIN adaptive-factory', ...lines, '# END adaptive-factory', ''].join('\n');

describe('remembered', () => {
  it('reads the owner from the manifest and from the managed block, CRLF too', () => {
    expect(remembered({ owner: '@acme/a' }, undefined)).toEqual({ owner: '@acme/a' });
    expect(remembered({}, block('/.factory/ @acme/b', '', '# note', '/factory.yaml @acme/b'))).toEqual({ owner: '@acme/b' });
    expect(remembered({}, block('/.factory/ @acme/b').replace(/\n/g, '\r\n'))).toEqual({ owner: '@acme/b' });
    expect(remembered({ owner: '@acme/b' }, block('/.factory/ @acme/b'))).toEqual({ owner: '@acme/b' });
    expect(remembered({}, '* @acme/all\n')).toEqual({});
    expect(remembered(undefined, undefined)).toEqual({});
  });

  it('the given owner wins, without reading the block', () => {
    expect(remembered({ owner: '@a' }, block('/x @b', '/y @c'), '@d')).toEqual({ owner: '@d' });
    expect(remembered({}, '# BEGIN adaptive-factory\n', '@d')).toEqual({ owner: '@d' });
  });

  it.each([
    ['two owners', block('/x @a', '/y @b')],
    ['two owners on one line', block('/x @a @b')],
    ['a line without an owner', block('/x @a', '/y')],
    ['BEGIN without END', '# BEGIN adaptive-factory\n/x @a\n'],
    ['END without BEGIN', '/x @a\n# END adaptive-factory\n'],
    ['two blocks', block('/x @a') + block('/x @a')],
  ])('%s: throws, naming the file and --owner', (_name, text) => {
    expect(() => remembered({}, text, undefined, 'docs/CODEOWNERS')).toThrow(/^docs\/CODEOWNERS: .*--owner/);
  });

  it('a block and a manifest that name different owners: throws, naming both', () => {
    expect(() => remembered({ owner: '@a' }, block('/x @b'))).toThrow(/@b.*@a.*--owner/);
  });

  it('an invalid remembered owner throws', () => {
    expect(() => remembered({ owner: 'nope' }, undefined)).toThrow(/invalid owner "nope".*--owner/);
    expect(() => remembered({ owner: 7 }, undefined)).toThrow(/invalid owner.*--owner/);
  });

  it('pins is undefined only when the manifest has no pins key; writtenPins comes along', () => {
    expect(remembered({ pins: {} }, undefined)).toEqual({ pins: {} });
    expect(remembered({ pins: { [CHECKOUT]: sha('a') }, writtenPins: shipped }, undefined)).toEqual({ pins: { [CHECKOUT]: sha('a') }, writtenPins: shipped });
    for (const bad of [null, [], 'x', { [CHECKOUT]: 1 }]) expect(() => remembered({ pins: bad }, undefined)).toThrow(/MANIFEST\.json.*pins/);
  });
});

describe('choosePins', () => {
  it('takes the shipped ones when nothing else is known', () => {
    expect(choosePins({ existing: {}, shipped })).toEqual({ pins: shipped, own: {} });
  });

  it('an install made before this: the pins of the file are the team\'s own', () => {
    expect(choosePins({ existing: { [CHECKOUT]: sha('a'), [NODE]: sha('2') }, shipped })).toEqual({ pins: { ...shipped, [CHECKOUT]: sha('a') }, own: { [CHECKOUT]: sha('a') } });
  });

  it('the given pin wins over the file and over the remembered one', () => {
    const r = choosePins({ given: { [CHECKOUT]: sha('f') }, remembered: { [CHECKOUT]: sha('a'), [NODE]: sha('b') }, existing: { [CHECKOUT]: sha('d') }, written: shipped, shipped });
    expect(r.pins).toEqual({ ...shipped, [CHECKOUT]: sha('f'), [NODE]: sha('b') });
    expect(r.own).toEqual({ [CHECKOUT]: sha('f'), [NODE]: sha('b') });
  });

  it('a pin changed after the last install wins over the remembered one; an unchanged file takes the new shipped SHA', () => {
    const written = { ...shipped, [CHECKOUT]: sha('a') };
    expect(choosePins({ remembered: { [CHECKOUT]: sha('a') }, existing: { ...written, [CHECKOUT]: sha('d') }, written, shipped }).own).toEqual({ [CHECKOUT]: sha('d') });
    const next = { [CHECKOUT]: sha('7'), [NODE]: sha('8'), [UPLOAD]: sha('9') };
    expect(choosePins({ remembered: {}, existing: shipped, written: shipped, shipped: next })).toEqual({ pins: next, own: {} });
  });

  it('a release that moves a tag takes the new shipped SHA, not the SHA the file had for the old tag', () => {
    const written = { 'actions/checkout@v6': sha('6') };
    expect(choosePins({ remembered: {}, existing: { [CHECKOUT]: sha('6') }, written, shipped })).toEqual({ pins: shipped, own: {} });
  });

  it('own pins for a ref this release does not use are kept in own, never in pins', () => {
    const r = choosePins({ remembered: { 'actions/checkout@v6': sha('6') }, existing: {}, written: shipped, shipped });
    expect(r).toEqual({ pins: shipped, own: { 'actions/checkout@v6': sha('6') } });
  });

  it('shipped as the given pins drops every own pin', () => {
    expect(choosePins({ given: 'shipped', remembered: { [CHECKOUT]: sha('a'), 'actions/checkout@v6': sha('6') }, existing: { [NODE]: sha('b') }, written: {}, shipped })).toEqual({ pins: shipped, own: {} });
  });
});
