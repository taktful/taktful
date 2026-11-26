import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { imageSize } from '../src/image-size.ts';

// Made with ImageMagick; large-head.jpg is the first 400 bytes of a JPEG.
const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

describe('imageSize', () => {
  it.each([
    ['size.png', 'png', 37, 21],
    ['large.png', 'png', 3000, 2000],
    ['size.jpg', 'jpeg', 37, 21],
    ['progressive.jpg', 'jpeg', 37, 21],
    ['large-head.jpg', 'jpeg', 3000, 2000],
    ['size.gif', 'gif', 37, 21],
    ['lossy.webp', 'webp', 37, 21],
    ['lossless.webp', 'webp', 37, 21],
    ['large.webp', 'webp', 3000, 2000],
    ['alpha.webp', 'webp', 37, 21],
  ])('%s is a %s of %ix%i', (name, format, width, height) => {
    expect(imageSize(fixture(name))).toEqual({ format, width, height });
  });

  it('reads an image in the middle of a larger buffer', () => {
    const png = fixture('size.png');
    const buffer = new Uint8Array(png.length + 7);
    buffer.set(png, 7);
    expect(imageSize(buffer.subarray(7))).toEqual({
      format: 'png',
      width: 37,
      height: 21,
    });
  });

  it('skips the fill bytes before a JPEG marker', () => {
    const jpeg = fixture('size.jpg');
    const filled = new Uint8Array([
      0xff,
      0xd8,
      0xff,
      0xff,
      ...jpeg.subarray(2),
    ]);
    expect(imageSize(filled)).toEqual({
      format: 'jpeg',
      width: 37,
      height: 21,
    });
  });

  it('reads past tables that come before the frame header', () => {
    const jpeg = fixture('size.jpg');
    // A Huffman table (c4), whose bytes would read as a size of 0x0909 if
    // it were taken for a frame header (c0 to cf).
    const table = [0xff, 0xc4, 0x00, 0x0c, ...Array<number>(10).fill(0x09)];
    const moved = new Uint8Array([0xff, 0xd8, ...table, ...jpeg.subarray(2)]);
    expect(imageSize(moved)).toEqual({ format: 'jpeg', width: 37, height: 21 });
  });

  it.each([
    ['nothing', new Uint8Array()],
    [
      'text',
      new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'),
    ],
    ['a PNG cut short', fixture('size.png').subarray(0, 20)],
    ['a JPEG cut before its frame', fixture('size.jpg').subarray(0, 30)],
    ['a GIF cut short', fixture('size.gif').subarray(0, 8)],
    ['a WebP cut short', fixture('lossy.webp').subarray(0, 20)],
  ])('is undefined for %s', (_, bytes) => {
    expect(imageSize(bytes)).toBeUndefined();
  });

  it('is undefined for a size of 0', () => {
    const png = fixture('size.png').slice();
    new DataView(png.buffer).setUint32(16, 0);
    expect(imageSize(png)).toBeUndefined();
  });
});
