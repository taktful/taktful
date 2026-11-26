import { describe, expect, it } from 'vitest';
import { packageChunk } from '../src/index.ts';

describe('packageChunk', () => {
  it.each([
    ['/repo/node_modules/lit/index.js', 'lit'],
    ['/repo/node_modules/@lit/reactive-element/x.js', 'lit+reactive-element'],
    // Apart from a package of the same name with a hyphen.
    ['/repo/node_modules/lit-reactive-element/x.js', 'lit-reactive-element'],
    // Not a group's name, and not another package's.
    ['/repo/node_modules/runtime/index.js', '+runtime'],
    ['/repo/node_modules/npm-runtime/index.js', 'npm-runtime'],
    ['/repo/node_modules/@npm/runtime/index.js', 'npm+runtime'],
    ['/repo/node_modules/gsap-extra/index.js', 'gsap-extra'],
    ['/repo/node_modules/tempo/index.js', '+tempo'],
    ['/repo/node_modules/runtime-export/index.js', '+runtime-export'],
    ['/repo/node_modules/tempo-export/index.js', '+tempo-export'],
    // pnpm's store: the package after the last node_modules/.
    [
      '/repo/node_modules/.pnpm/lit-html@3.3.1/node_modules/lit-html/lit-html.js',
      'lit-html',
    ],
    ['C:\\repo\\node_modules\\@scope\\pkg\\a.js', 'scope+pkg'],
  ])('%s is in %s', (id, chunk) => {
    expect(packageChunk(id)).toBe(chunk);
  });

  it.each([
    // A whole node_modules folder, not the text in a name.
    ['/repo/node_modules/node_modules-utils/index.js', 'node_modules-utils'],
    ['/repo/node_modules/foo/src/node_modules.js', 'foo'],
  ])('%s is in %s, by the folder', (id, chunk) => {
    expect(packageChunk(id)).toBe(chunk);
  });

  it.each([
    ['/repo/src/node_modules-helper/widget.ts'],
    ['/repo/src/card/graphic.ts'],
    // A file's URL stays with what imports it.
    ['/repo/node_modules/font/a.woff2?url'],
  ])('%s is in none', (id) => {
    expect(packageChunk(id)).toBeUndefined();
  });
});
