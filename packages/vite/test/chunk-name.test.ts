import { describe, expect, it } from 'vitest';
import {
  CHUNK_FILE_NAMES,
  chunkFileName,
  chunkName,
} from '../src/chunk-name.ts';

describe('chunkName', () => {
  it.each([
    ['http://localhost:4421/chunks/runtime.Dk3x9QaB.mjs', 'runtime'],
    // A hash with `-` or `_`, at either end, and of another length.
    ['http://localhost:4421/chunks/runtime.ab-Cd.mjs', 'runtime'],
    ['http://localhost:4421/chunks/tempo.-_x.mjs', 'tempo'],
    ['http://localhost:4421/chunks/tempo.x_-.mjs', 'tempo'],
    ['http://localhost:4421/chunks/tempo.aB3-_9xYz01Q.mjs', 'tempo'],
    ['http://localhost:4421/chunks/lit.a.mjs', 'lit'],
    // A name with `-` or `_` (a scoped package's `+`, or a group's), and one
    // whose end looks like a hash.
    ['http://localhost:4421/chunks/lit-html.Dk3x9QaB.mjs', 'lit-html'],
    [
      'http://localhost:4421/chunks/lit_reactive-element.Ab-_9x.mjs',
      'lit_reactive-element',
    ],
    ['http://localhost:4421/chunks/_runtime.Ab-Cd.mjs', '_runtime'],
    ['http://localhost:4421/chunks/runtime-ab.Cd.mjs', 'runtime-ab'],
    // A name with a `.`, which a package's may hold.
    [
      'http://localhost:4421/chunks/lodash.debounce.Ab-_9x.mjs',
      'lodash.debounce',
    ],
    // A query, and a path.
    ['http://localhost:4421/chunks/tempo.Ab-_9x.mjs?v=1', 'tempo'],
    ['dist/chunks/tempo.Ab-_9x.mjs', 'tempo'],
    ['chunks/tempo.Ab-_9x.mjs', 'tempo'],
  ])('%s is %s', (url, name) => {
    expect(chunkName(url)).toBe(name);
  });

  it.each([
    // A graphic's own module, an asset, and a file outside chunks/.
    ['http://localhost:4421/lower-third.mjs?componentId=1'],
    ['http://localhost:4421/assets/inter.Ab-_9x.woff2'],
    ['http://localhost:4421/mychunks/tempo.Ab-_9x.mjs'],
    // No hash.
    ['http://localhost:4421/chunks/tempo.mjs'],
  ])('%s is no chunk', (url) => {
    expect(chunkName(url)).toBeUndefined();
  });

  it('reads back the names the pattern writes', () => {
    for (const name of ['runtime', 'lit_reactive-element', 'runtime-ab']) {
      for (const hash of ['Dk3x9QaB', 'ab-Cd', '-_', 'x_y-z0123456789']) {
        const file = CHUNK_FILE_NAMES.replace('[name]', name).replace(
          '[hash]',
          hash
        );
        expect(chunkName(`http://localhost:4421/${file}`)).toBe(name);
      }
    }
  });
});

describe('chunkFileName', () => {
  it.each([
    ['runtime', 'chunks/runtime.[hash].mjs'],
    ['lodash.debounce', 'chunks/lodash.debounce.[hash].mjs'],
    ['lit_reactive-element', 'chunks/lit_reactive-element.[hash].mjs'],
    // A scoped package's `+`, and the one before a group's name.
    ['lit+reactive-element', 'chunks/lit_reactive-element.[hash].mjs'],
    ['+runtime', 'chunks/_runtime.[hash].mjs'],
    // What an old npm name may hold.
    ["a~b!c'd(e)f*", 'chunks/a_b_c_d_e_f_.[hash].mjs'],
    ['s~c+x(y)', 'chunks/s_c_x_y_.[hash].mjs'],
    // A Windows device name, as outputName() does.
    ['con', 'chunks/con_.[hash].mjs'],
    // Never a pattern of its own.
    ['[hash]', 'chunks/_hash_.[hash].mjs'],
  ])('%s is %s', (name, pattern) => {
    expect(chunkFileName(name)).toBe(pattern);
  });

  it('writes only safe names, which chunkName() reads back', () => {
    for (const name of ["a~b!c'd(e)f*", 's~c+x(y)', '+runtime', 'Ab.c']) {
      const file = chunkFileName(name).replace('[hash]', 'Ab-_9x');
      const read = chunkName(`http://localhost:4421/${file}`);
      expect(read).toMatch(/^[A-Za-z0-9._-]+$/);
      expect(file).toBe(`chunks/${read}.Ab-_9x.mjs`);
    }
  });
});
