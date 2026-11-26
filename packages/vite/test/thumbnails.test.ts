import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findThumbnails } from '../src/thumbnails.ts';

const fixture = (name: string) =>
  new URL(`./fixtures/${name}`, import.meta.url).pathname;

describe('findThumbnails', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'taktful-thumbnails-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const add = (name: string, from: string) =>
    copyFileSync(fixture(from), join(dir, name));
  const listed = () =>
    findThumbnails(dir).map(({ name, width, height }) => ({
      name,
      width,
      height,
    }));

  it('is empty without thumbnails', () => {
    writeFileSync(join(dir, 'manifest.ts'), '');
    add('logo.png', 'size.png');
    expect(findThumbnails(dir)).toEqual([]);
  });

  it('lists thumbnail.* and thumbnail-<label>.*, by name, with sizes', () => {
    add('thumbnail.png', 'size.png');
    add('thumbnail-large.webp', 'large.webp');
    add('thumbnail-a.JPG', 'size.jpg');
    add('thumbnail-b.gif', 'size.gif');
    add('thumbnail-c.jpeg', 'progressive.jpg');
    // Not thumbnails by name.
    add('thumbnails.png', 'size.png');
    add('my-thumbnail.png', 'size.png');
    mkdirSync(join(dir, 'thumbnail-dir.png'));
    expect(listed()).toEqual([
      { name: 'thumbnail-a.JPG', width: 37, height: 21 },
      { name: 'thumbnail-b.gif', width: 37, height: 21 },
      { name: 'thumbnail-c.jpeg', width: 37, height: 21 },
      { name: 'thumbnail-large.webp', width: 3000, height: 2000 },
      { name: 'thumbnail.png', width: 37, height: 21 },
    ]);
    const png = findThumbnails(dir).find((t) => t.name === 'thumbnail.png')!;
    expect(png.path).toBe(join(dir, 'thumbnail.png'));
    expect(png.source.length).toBeGreaterThan(0);
  });

  it('refuses a format the spec does not allow', () => {
    writeFileSync(join(dir, 'thumbnail.svg'), '<svg/>');
    expect(() => findThumbnails(dir)).toThrow(
      'thumbnail.svg: a thumbnail is PNG, JPEG, GIF or WebP'
    );
  });

  it('refuses a file that is not the image its name says', () => {
    add('thumbnail.png', 'size.jpg');
    expect(() => findThumbnails(dir)).toThrow(
      'thumbnail.png: a JPEG image named .png'
    );
  });

  it('refuses a file it cannot read a size from', () => {
    writeFileSync(join(dir, 'thumbnail.webp'), 'not an image');
    expect(() => findThumbnails(dir)).toThrow(
      'thumbnail.webp: not a WEBP image, or one cut short'
    );
  });
});
