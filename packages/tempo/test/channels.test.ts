import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  CharMemo,
  MEMO_LONG_CHARS,
  MEMO_SHORT_CHARS,
  MEMO_SHORT_ENTRIES,
  acceptsMemoChars,
  cssAccepts,
  expandMemoChars,
  expandShorthand,
} from '../src/channels.ts';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// The most a memo holds: a full short map and a full long map.
const MEMO_CAP = MEMO_SHORT_ENTRIES * MEMO_SHORT_CHARS + MEMO_LONG_CHARS;

describe('cssAccepts memo', () => {
  // A fresh CSS.supports gets a fresh memo, and refusing skips the scratch
  // declaration, so the calls count the page lookups.
  function stubSupports() {
    const supports = vi.fn((_p: string, _v: string) => false);
    vi.stubGlobal('CSS', { supports });
    return supports;
  }

  // A box-shadow list of about 2 KB, distinct for each i, as a value
  // written beyond its range is each frame.
  function longShadow(i: number): string {
    const parts: string[] = [];
    for (let k = 0; k < 64; k++) parts.push(`${i}px ${k}px 3px 1px #abcdef`);
    return parts.join(', ');
  }

  test('a long value checked for 50 targets is one page lookup', () => {
    const supports = stubSupports();
    const value = longShadow(7);
    expect(value.length).toBeGreaterThan(MEMO_SHORT_CHARS);
    for (let i = 0; i < 50; i++)
      expect(cssAccepts('box-shadow', value)).toBe(false);
    expect(supports).toHaveBeenCalledTimes(1);
  });

  test('after the long map has cleared, seven long values checked for each of 50 targets, interleaved, are seven lookups (Fable)', () => {
    const supports = stubSupports();
    // Fill past the long cap once, so the map has cleared.
    const fill = Math.ceil(MEMO_LONG_CHARS / longShadow(0).length) + 10;
    for (let i = 0; i < fill; i++)
      cssAccepts('box-shadow', longShadow(1000 + i));
    supports.mockClear();
    // A bind checks a target's ends and probes in turn, then the next target.
    for (let t = 0; t < 50; t++)
      for (let k = 0; k < 7; k++) cssAccepts('box-shadow', longShadow(k));
    expect(supports).toHaveBeenCalledTimes(7);
  });

  test('long distinct values leave the memo under its character bound, and short values still hit', () => {
    const supports = stubSupports();
    expect(cssAccepts('opacity', '0.5')).toBe(false);
    expect(cssAccepts('opacity', '0.5')).toBe(false);
    expect(supports).toHaveBeenCalledTimes(1);

    // The peak is read after every call, so a memo that grows past the bound
    // and then clears is caught at its largest.
    const frames = MEMO_SHORT_ENTRIES + 500;
    let peak = 0;
    for (let i = 0; i < frames; i++) {
      expect(cssAccepts('box-shadow', longShadow(i))).toBe(false);
      peak = Math.max(peak, acceptsMemoChars());
    }
    expect(supports).toHaveBeenCalledTimes(1 + frames);
    // Without the bound the memo holds thousands of 2 KB keys (about 8 MB).
    expect(peak).toBeLessThanOrEqual(MEMO_CAP);
    // One short key, and the long map within its cap.
    expect(peak).toBeLessThanOrEqual(MEMO_SHORT_CHARS + MEMO_LONG_CHARS);

    // The latest long value is still remembered, and the long values did not
    // push the short one out.
    expect(cssAccepts('box-shadow', longShadow(frames - 1))).toBe(false);
    expect(cssAccepts('opacity', '0.5')).toBe(false);
    expect(supports).toHaveBeenCalledTimes(1 + frames);
  });

  test('a key at the short bound goes in the short map, one over in the long map, and one over the long cap is not stored', () => {
    const supports = stubSupports();
    const prop = 'background-image';
    const at = 'x'.repeat(MEMO_SHORT_CHARS - prop.length - 1);
    const over = at + 'x';
    cssAccepts(prop, at);
    cssAccepts(prop, at);
    cssAccepts(prop, over);
    cssAccepts(prop, over);
    expect(supports).toHaveBeenCalledTimes(2);

    // Filling the short map clears it, which drops the key at the bound and
    // keeps the one over it.
    for (let i = 0; i < MEMO_SHORT_ENTRIES; i++) cssAccepts('width', `${i}px`);
    const calls = supports.mock.calls.length;
    cssAccepts(prop, over);
    expect(supports).toHaveBeenCalledTimes(calls);
    cssAccepts(prop, at);
    expect(supports).toHaveBeenCalledTimes(calls + 1);

    const atCap = 'y'.repeat(MEMO_LONG_CHARS - prop.length - 1);
    cssAccepts(prop, atCap);
    cssAccepts(prop, atCap);
    expect(supports).toHaveBeenCalledTimes(calls + 2);
    const overCap = atCap + 'y';
    cssAccepts(prop, overCap);
    cssAccepts(prop, overCap);
    expect(supports).toHaveBeenCalledTimes(calls + 4);
    expect(acceptsMemoChars()).toBeLessThanOrEqual(MEMO_CAP);
  });
});

describe('expandShorthand memo', () => {
  // A background of about 2 KB, distinct for each i, as update data with
  // long values gives over an on-air period. Its longhands hold the text
  // again.
  function longBackground(i: number): string {
    const stops: string[] = [];
    for (let k = 0; k < 100; k++) stops.push(`rgb(${i % 256}, ${k}, 3) ${k}%`);
    return `linear-gradient(${i}deg, ${stops.join(', ')})`;
  }

  test('long distinct values leave the memo under its character bound, and a long value repeats from it', () => {
    const style = document.createElement('div').style;
    const setProperty = vi.spyOn(
      Object.getPrototypeOf(style) as CSSStyleDeclaration,
      'setProperty'
    );
    const value = longBackground(0);
    expect(value.length).toBeGreaterThan(MEMO_SHORT_CHARS);
    const first = expandShorthand('background', value);
    expect(first?.get('background-image')).toBe(value);
    expect(expandShorthand('background', value)).toEqual(first);
    expect(setProperty).toHaveBeenCalledTimes(1);

    // Each entry holds about 4 KB, so 600 of them pass the long cap.
    let peak = 0;
    for (let i = 1; i <= 600; i++) {
      expect(expandShorthand('background', longBackground(i))).not.toBeNull();
      peak = Math.max(peak, expandMemoChars());
    }
    // Without the bound the memo holds all 600 (about 2.4 M characters).
    expect(peak).toBeLessThanOrEqual(MEMO_CAP);
    expect(peak).toBeLessThanOrEqual(MEMO_LONG_CHARS);
  });
});

describe('CharMemo', () => {
  test('a key set again with a value of another size moves maps and reads the new value (Sol, Fable)', () => {
    const m = new CharMemo<string>((v) => v.length);
    m.set('k', 'old');
    m.set('k', 'x'.repeat(600));
    expect(m.get('k')).toBe('x'.repeat(600));
    expect(m.chars()).toBe(601);
    m.set('k', 'new');
    expect(m.get('k')).toBe('new');
    expect(m.chars()).toBe(4);
    // Over the long cap: not stored, and the old value is gone too.
    m.set('k', 'x'.repeat(MEMO_LONG_CHARS + 1));
    expect(m.get('k')).toBeUndefined();
    expect(m.chars()).toBe(0);
  });
});
