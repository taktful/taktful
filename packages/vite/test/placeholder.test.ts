import { describe, expect, it } from 'vitest';
import {
  PLACEHOLDER_MAX,
  PLACEHOLDER_PATH,
  PLACEHOLDER_SIZES,
  placeholderPath,
} from '../src/dev-paths.ts';
import { placeholderSize, placeholderSvg } from '../src/placeholder.ts';

describe('placeholderSize', () => {
  it('reads the size from the path, up to the limit', () => {
    expect(placeholderSize(placeholderPath(1920, 1080))).toEqual({
      width: 1920,
      height: 1080,
    });
    expect(placeholderSize(placeholderPath(1, PLACEHOLDER_MAX))).toEqual({
      width: 1,
      height: PLACEHOLDER_MAX,
    });
    for (const { width, height } of PLACEHOLDER_SIZES) {
      expect(placeholderSize(placeholderPath(width, height))).toEqual({
        width,
        height,
      });
    }
  });

  it('takes no other path', () => {
    for (const path of [
      `${PLACEHOLDER_PATH}0x10.svg`,
      `${PLACEHOLDER_PATH}10x0.svg`,
      `${PLACEHOLDER_PATH}${PLACEHOLDER_MAX + 1}x10.svg`,
      `${PLACEHOLDER_PATH}10x100000.svg`,
      `${PLACEHOLDER_PATH}010x10.svg`,
      `${PLACEHOLDER_PATH}1.5x10.svg`,
      `${PLACEHOLDER_PATH}10X10.svg`,
      `${PLACEHOLDER_PATH}10x10.png`,
      `${PLACEHOLDER_PATH}10x10`,
      `${PLACEHOLDER_PATH}a/10x10.svg`,
      '/10x10.svg',
      `/src${PLACEHOLDER_PATH}10x10.svg`,
    ]) {
      expect(placeholderSize(path), path).toBeUndefined();
    }
  });
});

describe('placeholderSvg', () => {
  it('is an SVG of the size, with the size written in it and labelled corners', () => {
    const svg = placeholderSvg(1080, 1350);
    expect(svg).toMatch(
      /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="1080" height="1350" viewBox="0 0 1080 1350" preserveAspectRatio="none">/
    );
    expect(svg).toContain('>1080×1350</text>');
    for (const corner of ['TL', 'TR', 'BL', 'BR']) {
      expect(svg).toContain(`>${corner}</text>`);
    }
    expect(svg.trimEnd().endsWith('</svg>')).toBe(true);
  });

  it('parses as SVG at the smallest and largest sizes', () => {
    for (const [w, h] of [
      [1, 1],
      [PLACEHOLDER_MAX, PLACEHOLDER_MAX],
      [7, 3],
    ] as const) {
      const svg = placeholderSvg(w, h);
      expect(svg).not.toMatch(/NaN|Infinity/);
      // Every attribute value a plain number or colour.
      expect(svg).not.toMatch(/="-/);
    }
  });
});
