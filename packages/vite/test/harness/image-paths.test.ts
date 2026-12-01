import { gdd, Type } from '@taktful/schema';
import { describe, expect, it } from 'vitest';
import {
  fillImagePaths,
  hasImagePath,
  type WalkSchema,
} from '../../src/harness/image-paths.ts';

const url = 'http://host:5173/__taktful/placeholder/1920x1080.svg';
const as = (schema: unknown) => schema as WalkSchema;

// The shapes a picture comes in: on its own, in an object, in each item of
// an array of objects, and in an object in an array in an object.
const photo = gdd.imagePath({ default: '' });
const picture = gdd.object({
  url: gdd.imagePath({ default: '' }),
  alt: gdd.singleLine({ default: 'Alt' }),
});
const credits = Type.Array(
  gdd.object({
    name: gdd.singleLine({ default: '' }),
    image: gdd.object({ url: gdd.imagePath({ default: '' }) }),
  }),
  { default: [] }
);
const deep = gdd.object({ people: credits, title: gdd.singleLine() });

describe('hasImagePath', () => {
  it('finds an image-path at any depth', () => {
    for (const schema of [photo, picture, credits, deep]) {
      expect(hasImagePath(as(schema))).toBe(true);
    }
  });

  it('does not take another file path, a string, or a tuple', () => {
    for (const schema of [
      gdd.filePath(),
      gdd.singleLine(),
      gdd.object({ a: gdd.filePath(), b: Type.Array(Type.String()) }),
      { type: 'array', items: [{ gddType: 'file-path/image-path' }] },
    ]) {
      expect(hasImagePath(as(schema))).toBe(false);
    }
  });
});

describe('fillImagePaths', () => {
  it('fills an image-path at the top level, empty or not', () => {
    expect(fillImagePaths(as(photo), '', url)).toBe(url);
    expect(fillImagePaths(as(photo), 'images/a.png', url)).toBe(url);
    expect(fillImagePaths(as(photo), undefined, url)).toBe(url);
  });

  it('fills the image-paths in an object, and keeps the rest', () => {
    const before = { url: '', alt: 'A face', extra: 1 };
    expect(fillImagePaths(as(picture), before, url)).toEqual({
      url,
      alt: 'A face',
      extra: 1,
    });
    // Copied, not changed.
    expect(before.url).toBe('');
  });

  it('makes a missing object that holds an image-path, not an array', () => {
    expect(fillImagePaths(as(picture), undefined, url)).toEqual({ url });
    expect(fillImagePaths(as(picture), null, url)).toEqual({ url });
    expect(fillImagePaths(as(deep), {}, url)).toEqual({});
  });

  it('fills each item of an array of objects', () => {
    const value = [
      { name: 'A', image: { url: '' } },
      { name: 'B', image: { url: 'http://elsewhere/b.jpg' } },
      { name: 'C' },
    ];
    expect(fillImagePaths(as(credits), value, url)).toEqual([
      { name: 'A', image: { url } },
      { name: 'B', image: { url } },
      { name: 'C', image: { url } },
    ]);
    expect(fillImagePaths(as(credits), [], url)).toEqual([]);
  });

  it('fills an array in an object', () => {
    expect(
      fillImagePaths(
        as(deep),
        { title: 'T', people: [{ name: 'A', image: { url: '' } }] },
        url
      )
    ).toEqual({ title: 'T', people: [{ name: 'A', image: { url } }] });
  });

  it('leaves a value of the wrong shape as it is', () => {
    expect(fillImagePaths(as(picture), 'a string', url)).toBe('a string');
    expect(fillImagePaths(as(picture), [1], url)).toEqual([1]);
    expect(fillImagePaths(as(credits), { not: 'an array' }, url)).toEqual({
      not: 'an array',
    });
  });

  it('takes a property named like an Object member', () => {
    const odd = gdd.object({ ['__proto__']: gdd.imagePath() });
    const value = JSON.parse('{"__proto__":""}') as unknown;
    const filled = fillImagePaths(as(odd), value, url);
    expect(Object.getPrototypeOf(filled)).toBe(Object.prototype);
    expect(JSON.stringify(filled)).toBe(JSON.stringify({ ['__proto__']: url }));
  });
});
