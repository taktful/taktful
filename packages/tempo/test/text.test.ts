import { afterEach, describe, expect, test } from 'vitest';
import {
  createProgram,
  duration,
  formatValue,
  hash,
  TempoError,
  timeline,
  to,
  type Value,
} from '../src/index.ts';
import { split } from '../src/split.ts';
import { exportFrames, live } from './support/live.ts';
import { Reference } from './support/reference.ts';
import { scramble, typewriter, type ScrambleOptions } from '../src/text.ts';

// The text helpers (§8, decision 4; §6, item 24): scramble's frames, its
// graphemes, options and build errors; typewriter's tween; both live and in
// export.

afterEach(() => {
  document.body.innerHTML = '';
});

function buildError(fn: () => unknown, message: string | RegExp): void {
  let caught: unknown;
  try {
    fn();
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(TempoError);
  expect((caught as TempoError).code).toBe('build');
  if (typeof message === 'string') {
    expect((caught as Error).message).toBe(message);
  } else {
    expect((caught as Error).message).toMatch(message);
  }
}

const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const graphemes = (s: string) => Array.from(seg.segment(s), (x) => x.segment);

/**
 * The draft's definition, written out again: the first
 * floor(g · clamp((p − d)/(1 − d), 0, 1)) graphemes as written, white space
 * as written, and the rest from chars by hash(seed, i, floor(p · flicker · g)).
 */
function expected(text: string, o: ScrambleOptions, n: number): string {
  const chars = graphemes(o.chars ?? 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789');
  const flicker = o.flicker ?? 3;
  const d = o.revealDelay ?? 0;
  const p = Math.min(1, Math.max(0, n));
  const g = graphemes(text);
  const k = Math.floor(g.length * Math.min(1, Math.max(0, (p - d) / (1 - d))));
  const j = Math.floor(p * flicker * g.length);
  return g
    .map((x, i) =>
      i < k || /^[\s\p{Cf}]+$/u.test(x)
        ? x
        : chars[Math.floor(hash(o.seed, i, j) * chars.length)]
    )
    .join('');
}

const PS = Array.from({ length: 101 }, (_, i) => i / 100);

function el(text: string, tag = 'p'): HTMLElement {
  const e = document.createElement(tag);
  e.textContent = text;
  document.body.append(e);
  return e;
}

describe('scramble (§8, decision 4)', () => {
  test('returns text property options: a counter from 0 to 1 with a linear ease and a format', () => {
    const o = scramble('HELLO', { seed: 7 });
    expect(Object.keys(o).sort()).toEqual(['ease', 'format', 'from', 'to']);
    expect(o).toMatchObject({ from: 0, to: 1, ease: 'linear' });
    expect(typeof o.format).toBe('function');
  });

  test('frames at sample times, fixed for a seed', () => {
    const { format } = scramble('HELLO, WORLD', { seed: 7 });
    // Pinned: a change to the hash, the indexes or the reveal shows here.
    expect(format(0)).toBe('AC9ZSO IT0JF');
    expect(format(0.1)).toBe('HL6MC2 PBMBO');
    expect(format(0.25)).toBe('HEL4X3 N2CL1');
    expect(format(0.5)).toBe('HELLO, 27Y4C');
    expect(format(0.75)).toBe('HELLO, WO2B2');
    expect(format(0.999)).toBe('HELLO, WORLT');
    expect(format(1)).toBe('HELLO, WORLD');
    for (const p of PS) {
      expect(format(p)).toBe(expected('HELLO, WORLD', { seed: 7 }, p));
    }
  });

  test('deterministic per seed: two calls agree, and another seed differs', () => {
    const a = scramble('Breaking news tonight', { seed: 42 }).format;
    const b = scramble('Breaking news tonight', { seed: 42 }).format;
    const c = scramble('Breaking news tonight', { seed: 43 }).format;
    for (const p of PS) expect(a(p)).toBe(b(p));
    expect(PS.filter((p) => a(p) !== c(p)).length).toBeGreaterThan(90);
  });

  test('reveals the first graphemes in order, one more at each g-th of the progress', () => {
    const text = 'abcdefghij';
    const { format } = scramble(text, { seed: 1, chars: '#' });
    for (let k = 0; k < 10; k++) {
      expect(format(k / 10)).toBe(text.slice(0, k) + '#'.repeat(10 - k));
      expect(format((k + 1) / 10 - 1e-9)).toBe(
        text.slice(0, k) + '#'.repeat(10 - k)
      );
    }
    expect(format(1)).toBe(text);
  });

  test('graphemes: emoji ZWJ sequences, combining marks and CJK are revealed and filled whole', () => {
    const family = '👨‍👩‍👧';
    const text = `${family}é東京🇳🇴`;
    expect(graphemes(text)).toHaveLength(5);
    const { format } = scramble(text, { seed: 9, chars: '*' });
    expect(format(0)).toBe('*****');
    expect(format(0.2)).toBe(`${family}****`);
    expect(format(0.4)).toBe(`${family}é***`);
    expect(format(0.6)).toBe(`${family}é東**`);
    expect(format(0.8)).toBe(`${family}é東京*`);
    expect(format(1)).toBe(text);
  });

  test('chars is split into graphemes: every fill is one of them, whole', () => {
    const chars = '👍🏽é東👨‍👩‍👧';
    const allowed = new Set(graphemes(chars));
    expect(allowed.size).toBe(4);
    const text = 'abcdefghijklmnopqrst';
    const { format } = scramble(text, { seed: 5, chars });
    const seen = new Set<string>();
    for (const p of PS) {
      const out = graphemes(format(p));
      const k = Math.floor(20 * p);
      expect(out).toHaveLength(20);
      expect(out.slice(0, k).join('')).toBe(text.slice(0, k));
      for (const x of out.slice(k)) {
        expect(allowed.has(x)).toBe(true);
        seen.add(x);
      }
      expect(format(p)).toBe(expected(text, { seed: 5, chars }, p));
    }
    expect(seen).toEqual(allowed);
  });

  test('white space is shown as written and never filled; punctuation is filled', () => {
    const text = 'a b\tc\nd e f!?';
    const { format } = scramble(text, { seed: 3, chars: 'X' });
    expect(format(0)).toBe('X X\tX\nX X XXX');
    // CRLF is one grapheme, and white space.
    expect(scramble('a\r\nb', { seed: 3, chars: 'X' }).format(0)).toBe(
      'X\r\nX'
    );
    // A space with a combining mark is one grapheme that is not white space.
    expect(scramble('a ́b', { seed: 3, chars: 'X' }).format(0)).toBe('XXX');
    // No-break spaces are white space: U+00A0, U+202F and U+2007.
    expect(
      scramble('1\u00a0000\u202f000\u20070', { seed: 3, chars: 'X' }).format(0)
    ).toBe('X\u00a0XXX\u202fXXX\u2007X');
  });

  test('format characters are shown as written, like white space', () => {
    // A score wrapped in RLMs: filled, they widened and reordered the line.
    const score = 'מכבי 2\u200f-\u200f1';
    expect(graphemes(score)).toHaveLength(10);
    const s = scramble(score, { seed: 6, chars: 'X' }).format;
    expect(s(0)).toBe('XXXX X\u200fX\u200fX');
    expect(s(5 / 10)).toBe('מכבי X\u200fX\u200fX');
    expect(s(6 / 10)).toBe('מכבי 2\u200fX\u200fX');
    // A soft hyphen: filled, it showed a letter where nothing is drawn.
    expect(scramble('Fot\u00adball', { seed: 6, chars: 'X' }).format(0)).toBe(
      'XXX\u00adXXXX'
    );
    // An isolate pair, LRM, ALM, ZWSP and a word joiner.
    expect(
      scramble('\u2067ab\u2069\u200ec\u061cd\u200be\u2060f', {
        seed: 6,
        chars: 'X',
      }).format(0)
    ).toBe('\u2067XX\u2069\u200eX\u061cX\u200bX\u2060X');
    for (const p of PS)
      expect(s(p)).toBe(expected(score, { seed: 6, chars: 'X' }, p));
  });

  test('a prepended number sign is kept or filled by the whole grapheme it ends up in', () => {
    // U+0600 joins most characters after it, and the whole grapheme
    // decides. One that holds a digit, a letter, or a ZWJ and a combining
    // mark is filled, however many signs it starts with; a sign alone at
    // the end, a grapheme of only a sign and a space or a ZWJ, two signs
    // alone, and a sign alone before a bidi mark or a NUL are kept (the
    // NUL is filled).
    const sign = '\u0600';
    const text = `${sign}1 ${sign} 2${sign}\u200f3${sign}\u0000${sign}`;
    expect(graphemes(text)).toEqual([
      `${sign}1`,
      ' ',
      `${sign} `,
      '2',
      sign,
      '\u200f',
      '3',
      sign,
      '\u0000',
      sign,
    ]);
    expect(scramble(text, { seed: 1, chars: 'X' }).format(0)).toBe(
      `X ${sign} X${sign}\u200fX${sign}X${sign}`
    );
    for (const [t, out] of [
      [`${sign}A`, 'X'],
      [`${sign}${sign}1`, 'X'],
      [`${sign}${sign}`, `${sign}${sign}`],
      [`${sign}${sign} 1`, `${sign}${sign} X`],
      [`${sign}\u200d\u0301`, 'X'],
      [`${sign}\u200d`, `${sign}\u200d`],
      [`${sign}\u200d1`, `${sign}\u200dX`],
      [`${sign}\n1`, `${sign}\nX`],
      [`${sign}\t1`, `${sign}\tX`],
    ] as const) {
      expect(scramble(t, { seed: 1, chars: 'X' }).format(0)).toBe(out);
    }
    expect(graphemes(`${sign}${sign}`)).toEqual([`${sign}${sign}`]);
    expect(graphemes(`${sign}\u200d\u0301`)).toEqual([`${sign}\u200d\u0301`]);
    // SPEC's list is every format character the segmenter joins to what
    // follows it: each is filled with a letter after it and kept alone. A
    // later ICU that adds one fails here: SPEC §8's list needs it then.
    const signs = [
      0x600, 0x601, 0x602, 0x603, 0x604, 0x605, 0x6dd, 0x70f, 0x890, 0x891,
      0x8e2, 0x110bd, 0x110cd,
    ];
    const prepended: number[] = [];
    for (let cp = 0; cp <= 0x10ffff; cp++) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      const ch = String.fromCodePoint(cp);
      if (/\p{Cf}/u.test(ch) && graphemes(`${ch}A`).length === 1) {
        prepended.push(cp);
      }
    }
    expect(prepended).toEqual(signs);
    for (const cp of signs) {
      const ch = String.fromCodePoint(cp);
      const { format } = scramble(`${ch}A${ch}`, { seed: 1, chars: 'X' });
      expect(format(0)).toBe(`X${ch}`);
    }
  });

  test('chars of white space alone fills with blanks', () => {
    expect(scramble('ab c', { seed: 1, chars: ' ' }).format(0)).toBe('    ');
    expect(scramble('ab', { seed: 1, chars: '\u2007' }).format(0.5)).toBe(
      'a\u2007'
    );
  });

  test('without Intl.Segmenter a grapheme is a code point, looked up at each call', () => {
    const text = 'e\u0301🇳🇴';
    const Segmenter = Intl.Segmenter;
    expect(scramble(text, { seed: 1, chars: '*' }).format(0)).toBe('**');
    let s: (n: number) => string;
    try {
      (Intl as { Segmenter?: unknown }).Segmenter = undefined;
      s = scramble(text, { seed: 1, chars: '*' }).format;
      // chars is split into code points too: a whole flag gives its two
      // halves, each fill one of them (with the segmenter, the whole flag).
      const flag = scramble('ab', { seed: 1, chars: '🇳🇴' }).format;
      const halves = ['🇳', '🇴'];
      const at = (i: number) => halves[Math.floor(hash(1, i, 0) * 2)]!;
      expect(Array.from(flag(0))).toEqual([at(0), at(1)]);
    } finally {
      (Intl as { Segmenter?: unknown }).Segmenter = Segmenter;
    }
    // Four code points: e, the combining acute and the flag's two halves.
    expect(s(0)).toBe('****');
    expect(s(0.25)).toBe('e***');
    expect(s(0.5)).toBe('e\u0301**');
    expect(s(0.75)).toBe('e\u0301\u{1f1f3}*');
    expect(s(1)).toBe(text);
    // Made with the segmenter back, whole graphemes again.
    expect(scramble(text, { seed: 1, chars: '*' }).format(0.5)).toBe(
      'e\u0301*'
    );
  });

  test('revealDelay: nothing is revealed until it, then the graphemes over the rest', () => {
    const text = 'abcd';
    const o = { seed: 2, chars: '#', revealDelay: 0.5 };
    const { format } = scramble(text, o);
    expect(format(0)).toBe('####');
    expect(format(0.5)).toBe('####');
    expect(format(0.625)).toBe('a###');
    expect(format(0.75)).toBe('ab##');
    expect(format(0.875)).toBe('abc#');
    expect(format(0.999)).toBe('abc#');
    expect(format(1)).toBe('abcd');
    const f = scramble('Hello world', { seed: 4, revealDelay: 0.3 }).format;
    for (const p of PS) {
      expect(f(p)).toBe(
        expected('Hello world', { seed: 4, revealDelay: 0.3 }, p)
      );
    }
    // Just under 1, the last grapheme still waits: (p − d)/(1 − d) < 1.
    const near = scramble('ab', { seed: 1, chars: '#', revealDelay: 0.5 });
    expect(near.format(1 - 2 ** -53)).toBe('a#');
    expect(near.format(1)).toBe('ab');
  });

  test('flicker: the fill changes flicker times per grapheme revealed, and never with 0', () => {
    const text = 'abcdefghij';
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    // g = 10, flicker 3: j = floor(30p), so the fill holds over each 30th.
    const { format } = scramble(text, { seed: 11, chars });
    const fillAt = (p: number) => format(p).slice(-1);
    // j / 30 · 3 · 10 can round below j, so each step is read inside it.
    for (let j = 0; j < 27; j++) {
      expect(fillAt(j / 30 + 1e-9)).toBe(fillAt((j + 1) / 30 - 1e-9));
      expect(fillAt(j / 30 + 1e-9)).toBe(
        chars[Math.floor(hash(11, 9, j) * chars.length)]
      );
    }
    const still = scramble(text, { seed: 11, chars, flicker: 0 }).format;
    for (const p of PS.filter((p) => p < 0.9)) {
      expect(still(p).slice(-1)).toBe(still(0).slice(-1));
    }
    const fast = scramble(text, { seed: 11, chars, flicker: 0.5 }).format;
    for (const p of PS) {
      expect(fast(p)).toBe(
        expected(text, { seed: 11, chars, flicker: 0.5 }, p)
      );
    }
  });

  test('flicker: the step index takes max(1, ceil(flicker · g)) values over [0, 1), one more or fewer where the product rounds, and each draws a fill while the text is not whole', () => {
    // The step index rises from 0 at p = 0 to its last value just below
    // p = 1. With the default revealDelay and a filled last grapheme the
    // text is whole only at p = 1, so the fills are that last index plus
    // one. The last index is read off format there: the last
    // grapheme's fill is the one hash gives for it, and not the one for the
    // index either side.
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    const fillOf = (seed: number, i: number, j: number) =>
      chars[Math.floor(hash(seed, i, j) * chars.length)];
    const fills = (text: string, flicker: number, seed: number) => {
      const { format } = scramble(text, { seed, chars, flicker });
      const g = graphemes(text).length;
      expect(format(0).slice(-1)).toBe(fillOf(seed, g - 1, 0));
      expect(format(1)).toBe(text);
      const last = format(1 - 2 ** -53).slice(-1);
      const j = Math.floor((1 - 2 ** -53) * flicker * g);
      expect(last).toBe(fillOf(seed, g - 1, j));
      expect(last).not.toBe(fillOf(seed, g - 1, j - 1));
      expect(last).not.toBe(fillOf(seed, g - 1, j + 1));
      return j + 1;
    };
    expect(fills('abcdefghij', 3, 1)).toBe(30);
    expect(fills('ab', 2.5, 1)).toBe(5);
    // flicker · g below 1: one fill, never redrawn.
    expect(scramble('a', { seed: 1, chars, flicker: 0.5 }).format(0.99)).toBe(
      fillOf(1, 0, 0)
    );
    // SPEC's rounding cases: 5/3 · 3 rounds to 5 and shows 6 fills; 29/7 · 7
    // is 29.000000000000004 and shows 29, where ceil would give 30.
    expect((5 / 3) * 3).toBe(5);
    expect(fills('abc', 5 / 3, 2)).toBe(6);
    expect((29 / 7) * 7).toBe(29.000000000000004);
    expect(fills('abcdefg', 29 / 7, 1)).toBe(29);

    // A last grapheme shown as written makes the text whole when the last
    // filled one is revealed: 'a ' at the default rate has six values of
    // the index, but from p = 0.5 it shows 'a ', so only 0 to 2 draw a fill.
    const trailing = scramble('a ', { seed: 1 });
    const drawn = new Set<number>();
    for (let n = 0; n <= 600; n++) {
      const p = n / 600;
      const j = Math.floor(p * 3 * 2);
      if (p < 0.5) {
        expect(trailing.format(p)).toBe(`${fillOf(1, 0, j)} `);
        drawn.add(j);
      } else expect(trailing.format(p)).toBe('a ');
    }
    expect(trailing.format(0.5 - 2 ** -54)).toBe(`${fillOf(1, 0, 2)} `);
    expect(Math.floor((1 - 2 ** -53) * 3 * 2)).toBe(5);
    expect([...drawn].sort()).toEqual([0, 1, 2]);

    // With a revealDelay the reveal fraction can round to 1 at 1 − 2⁻⁵³:
    // with revealDelay 0.3, flicker 5/3 over 'abc' has six values of the
    // index, but the text is whole from 1 − 2⁻⁵³, where it is 5, so the
    // last fill is index 4's, at 1 − 2⁻⁵², and 5 fills show.
    const delayed = scramble('abc', {
      seed: 2,
      chars,
      flicker: 5 / 3,
      revealDelay: 0.3,
    });
    expect(Math.floor((1 - 2 ** -53) * (5 / 3) * 3)).toBe(5);
    expect(delayed.format(1 - 2 ** -53)).toBe('abc');
    expect(Math.floor((1 - 2 ** -52) * (5 / 3) * 3)).toBe(4);
    const last = delayed.format(1 - 2 ** -52).slice(-1);
    expect(last).toBe(fillOf(2, 2, 4));
    expect(last).not.toBe(fillOf(2, 2, 5));
  });

  test('a progress outside [0, 1] is clamped, and NaN is taken as 0', () => {
    const { format } = scramble('HELLO', { seed: 7 });
    expect(format(-0.5)).toBe(format(0));
    expect(format(-Infinity)).toBe(format(0));
    expect(format(NaN)).toBe(format(0));
    expect(format(1.5)).toBe('HELLO');
    expect(format(Infinity)).toBe('HELLO');
  });

  test('the end state is the text as written, and an empty text stays empty', () => {
    for (const text of ['HELLO', 'a  b', '  ', '👨‍👩‍👧 é', 'שלום עולם', 'مرحبا']) {
      expect(scramble(text, { seed: 1 }).format(1)).toBe(text);
    }
    const empty = scramble('', { seed: 1 }).format;
    for (const p of [0, 0.5, 1]) expect(empty(p)).toBe('');
  });

  test('on a text counter: the frames are the format of the linear progress, and the reference agrees', () => {
    const title = el('xxxx');
    const p = createProgram();
    const s = scramble('Goal! 2-1', { seed: 21 });
    p.place(to(title, { text: s, duration: 1000 }), { at: 0 });
    const ref = new Reference(p.core);
    for (let T = -100; T <= 1100; T += 25) {
      const want = s.format(Math.min(1, Math.max(0, T / 1000)));
      const v = p.sample(T).get(title)?.get('text');
      if (T < 0) {
        expect(v).toBeUndefined();
        continue;
      }
      expect(formatValue(v as Value)).toBe(want);
      const chan = [...ref.sample(T).keys()].find(
        (c) => c.target === title && c.name === 'text'
      )!;
      expect(formatValue(ref.sample(T).get(chan) as Value)).toBe(want);
      p.write(T);
      expect(title.textContent).toBe(want);
    }
  });

  test('placed later in a timeline, its authored from fills backwards; fill forwards keeps the text', () => {
    const title = el('Kickoff');
    const s = scramble('Goal!', { seed: 2 });
    const p = createProgram();
    p.place(timeline().add(to(title, { text: s, duration: 500 }), 1000), {
      at: 0,
    });
    p.write(0);
    expect(title.textContent).toBe(s.format(0));
    p.write(999);
    expect(title.textContent).toBe(s.format(0));
    const other = el('Kickoff');
    const q = createProgram();
    q.place(
      timeline().add(
        to(other, { text: s, duration: 500, fill: 'forwards' }),
        1000
      ),
      { at: 0 }
    );
    q.write(999);
    expect(other.textContent).toBe('Kickoff');
    q.write(1250);
    expect(other.textContent).toBe(s.format(0.5));
    q.write(1500);
    expect(other.textContent).toBe('Goal!');
  });

  test('an overshooting ease given over its own is clamped', () => {
    const title = el('x');
    const p = createProgram();
    const s = scramble('HELLO', { seed: 7 });
    p.place(to(title, { text: { ...s, ease: 'inOutBack' }, duration: 1000 }), {
      at: 0,
    });
    // inOutBack dips below 0 early and passes 1 late.
    p.write(100);
    expect(title.textContent).toBe(s.format(0));
    p.write(900);
    expect(title.textContent).toBe('HELLO');
  });

  test('build errors', () => {
    const e = (o: unknown) => () => scramble('x', o as ScrambleOptions);
    buildError(
      () => scramble(5 as never, { seed: 1 }),
      'scramble: text must be a string, got 5'
    );
    buildError(
      () => scramble('x', undefined as never),
      'scramble: seed is required, so that every build scrambles alike'
    );
    buildError(
      e({}),
      'scramble: seed is required, so that every build scrambles alike'
    );
    buildError(e({ seed: undefined }), /seed is required/);
    for (const [seed, shown] of [
      [null, 'null'],
      [NaN, 'NaN'],
      [Infinity, 'Infinity'],
      ['7', '"7"'],
      [7n, '7n'],
    ] as const) {
      buildError(
        e({ seed }),
        `scramble: seed must be a finite number, got ${shown}`
      );
    }
    buildError(e({ seed: 1, chars: '' }), 'scramble: chars must not be empty');
    buildError(
      e({ seed: 1, chars: null }),
      'scramble: chars must be a string, got null'
    );
    buildError(
      e({ seed: 1, chars: ['A'] }),
      'scramble: chars must be a string, got an array'
    );
    for (const [flicker, shown] of [
      [-1, '-1'],
      [NaN, 'NaN'],
      [Infinity, 'Infinity'],
      [null, 'null'],
      ['3', '"3"'],
    ] as const) {
      buildError(
        e({ seed: 1, flicker }),
        `scramble: flicker must be a finite number >= 0, got ${shown}`
      );
    }
    for (const [revealDelay, shown] of [
      [1, '1'],
      [1.5, '1.5'],
      [-0.1, '-0.1'],
      [NaN, 'NaN'],
      [null, 'null'],
      ['0.5', '"0.5"'],
    ] as const) {
      buildError(
        e({ seed: 1, revealDelay }),
        `scramble: revealDelay must be a number >= 0 and < 1, got ${shown}`
      );
    }
    // flicker · g must stay below 2^31, so the step index is an int32 for
    // hash and the fill keeps changing.
    buildError(
      e({ seed: 1, flicker: 1e308 }),
      "scramble: flicker × the text's 1 grapheme must be below 2^31, so that the fill keeps changing, got 1e+308 × 1"
    );
    buildError(
      () => scramble('ab', { seed: 1, flicker: 2 ** 30 }),
      "scramble: flicker × the text's 2 graphemes must be below 2^31, so that the fill keeps changing, got 1073741824 × 2"
    );
    const edge = scramble('ab', { seed: 1, flicker: 2 ** 30 - 0.5 }).format;
    for (const p of PS)
      expect(edge(p)).toBe(
        expected('ab', { seed: 1, flicker: 2 ** 30 - 0.5 }, p)
      );
    // An empty text has no steps: any finite flicker builds.
    expect(scramble('', { seed: 1, flicker: 1e308 }).format(0.5)).toBe('');
    buildError(
      e({ seed: 1, flick: 3 }),
      'scramble: unknown option "flick"; it takes seed, chars, flicker, revealDelay'
    );
    buildError(e(null), 'scramble: options must be an object, got null');
    buildError(e([1]), 'scramble: options must be an object, got an array');
    buildError(e(7), 'scramble: options must be an object, got 7');
    // Inherited and non-enumerable keys are not read (§4.3).
    expect(() => e(Object.create({ seed: 1 }))()).toThrow(/seed is required/);
    const hidden = Object.defineProperty({ seed: 1 }, 'flicker', {
      value: -1,
      enumerable: false,
    });
    expect(e(hidden)().format(1)).toBe('x');
  });
});

/** Each span's inline visibility, or '-' where none is written. */
const shown = (spans: readonly HTMLElement[]) =>
  spans.map((s) => s.style.visibility || '-').join(',');

describe('typewriter (§8, decision 4)', () => {
  test('hides every span at the start and shows span i from i · each on', () => {
    const spans = split(el('Hi there'));
    expect(spans).toHaveLength(7);
    const a = typewriter(spans, { each: 40 });
    expect(duration(a)).toBe(240);
    const p = createProgram();
    p.place(timeline().add(a, 100), { at: 0 });
    const at = (T: number) => (p.write(T), shown(spans));
    expect(at(0)).toBe(Array(7).fill('hidden').join(','));
    expect(at(99)).toBe(Array(7).fill('hidden').join(','));
    for (let i = 0; i < 7; i++) {
      const want = (n: number) =>
        Array.from({ length: 7 }, (_, k) =>
          k < n ? 'inherit' : 'hidden'
        ).join(',');
      expect(at(100 + 40 * i - 0.5)).toBe(want(i));
      expect(at(100 + 40 * i)).toBe(want(i + 1));
    }
    expect(at(5000)).toBe(Array(7).fill('inherit').join(','));
    // The spans' other inline styles are split()'s, untouched.
    expect(spans.every((s) => s.style.display === 'inline-block')).toBe(true);
    // The reference evaluator gives the same values: ordinary vars.
    const ref = new Reference(p.core);
    for (const T of [0, 99, 100, 139.5, 140, 260, 339.5, 340, 5000]) {
      const lib = p.sample(T);
      const r = ref.sample(T);
      for (const s of spans) {
        const chan = [...r.keys()].find(
          (c) => c.target === s && c.name === 'visibility'
        )!;
        expect(formatValue(r.get(chan) as Value)).toBe(
          formatValue(lib.get(s)!.get('visibility') as Value)
        );
      }
    }
  });

  test('placed on its own, it hides the spans from where it is placed', () => {
    const spans = split(el('abc'));
    const p = createProgram();
    p.place(typewriter(spans, { each: 10 }), { at: 50 });
    p.write(0);
    expect(shown(spans)).toBe('-,-,-');
    p.write(50);
    expect(shown(spans)).toBe('inherit,hidden,hidden');
    p.write(65);
    expect(shown(spans)).toBe('inherit,inherit,hidden');
  });

  test('each 0 shows every span at once; no spans is a tween of length 0', () => {
    const spans = split(el('abc'));
    const a = typewriter(spans, { each: 0 });
    expect(duration(a)).toBe(0);
    const p = createProgram();
    p.place(timeline().add(a, 10), { at: 0 });
    p.write(9);
    expect(shown(spans)).toBe('hidden,hidden,hidden');
    p.write(10);
    expect(shown(spans)).toBe('inherit,inherit,inherit');
    const none = typewriter([], { each: 30 });
    expect(duration(none)).toBe(0);
    const q = createProgram();
    q.place(none, { at: 0 });
    q.write(0);
  });

  test('spans from split() by words, and masked, as by characters', () => {
    const words = split(el('one two three'), { by: 'words' });
    const a = typewriter(words, { each: 100 });
    expect(duration(a)).toBe(200);
    const p = createProgram();
    p.place(a, { at: 0 });
    p.write(150);
    expect(shown(words)).toBe('inherit,inherit,hidden');
    const masked = split(el('four five'), { by: 'words', mask: true });
    const q = createProgram();
    q.place(typewriter(masked, { each: 100 }), { at: 0 });
    q.write(0);
    expect(shown(masked)).toBe('inherit,hidden');
    // The masks are not targeted.
    expect(masked.map((s) => s.parentElement!.style.visibility)).toEqual([
      '',
      '',
    ]);
  });

  test('reads nothing from the spans but each prototype, once: building calls no other trap of theirs', () => {
    const log: string[] = [];
    const spy = (k: number) =>
      new Proxy(
        { k },
        {
          get: (t, key) => (
            log.push(`get ${String(key)}`),
            Reflect.get(t, key)
          ),
          has: (t, key) => (
            log.push(`has ${String(key)}`),
            Reflect.has(t, key)
          ),
          getPrototypeOf: (t) => (log.push('proto'), Reflect.getPrototypeOf(t)),
          ownKeys: (t) => (log.push('keys'), Reflect.ownKeys(t)),
        }
      );
    typewriter([spy(0), spy(1)] as never, { each: 20 });
    expect(log).toEqual(['proto', 'proto']);
  });

  test('build errors', () => {
    const spans = split(el('ab'));
    buildError(
      () => typewriter(spans, {} as never),
      'typewriter: each is required'
    );
    buildError(
      () => typewriter(spans, undefined as never),
      'typewriter: each is required'
    );
    for (const [each, shown] of [
      [-1, '-1'],
      [NaN, 'NaN'],
      [Infinity, 'Infinity'],
      [null, 'null'],
      ['40', '"40"'],
    ] as const) {
      buildError(
        () => typewriter(spans, { each } as never),
        `typewriter: each must be a finite number >= 0, got ${shown}`
      );
    }
    buildError(
      () => typewriter(spans, { each: 1, stagger: 2 } as never),
      'typewriter: unknown option "stagger"; it takes each'
    );
    buildError(
      () => typewriter(spans, null as never),
      'typewriter: options must be an object, got null'
    );
    // A single element and a selector are not lists.
    buildError(
      () => typewriter(document.body as never, { each: 1 }),
      'typewriter: spans must be an array or list, as split() returns, got an object'
    );
    buildError(
      () => typewriter('abc' as never, { each: 1 }),
      'typewriter: spans must be an array or list, as split() returns, got "abc"'
    );
    // The entries: what lines() returns, null, and what is not an object.
    const host = el('ab cd');
    const chars = split(host);
    buildError(
      () =>
        typewriter([[chars[0]!, chars[1]!], [chars[3]!]] as never, { each: 1 }),
      'typewriter: span 0 is an array, as lines() returns: pass lines(spans).flat(), or give each line its own typewriter'
    );
    buildError(
      () => typewriter([chars[0], null] as never, { each: 1 }),
      'typewriter: span 1 must be an object, as split() returns, got null'
    );
    buildError(
      () => typewriter([chars[0], 'b'] as never, { each: 1 }),
      'typewriter: span 1 must be an object, as split() returns, got "b"'
    );
    // Each entry is checked as it is read: with null at 0, a throwing
    // getter at 1 does not run, and a sparse array is refused at its first
    // hole, before a getter after it runs.
    let ran = 0;
    const getter = (list: unknown[], i: number) =>
      Object.defineProperty(list, i, {
        get() {
          ran++;
          throw new Error('read');
        },
      });
    buildError(
      () => typewriter(getter([null, 0], 1) as never, { each: 1 }),
      'typewriter: span 0 must be an object, as split() returns, got null'
    );
    // eslint-disable-next-line no-sparse-arrays
    const sparse = getter([chars[0], , 0], 2);
    buildError(
      () => typewriter(sparse as never, { each: 1 }),
      'typewriter: span 1 must be an object, as split() returns, got undefined'
    );
    expect(ran).toBe(0);
    // A revoked Proxy, as the list or as an entry, is named as spans.
    const revoked = () => {
      const r = Proxy.revocable({}, {});
      r.revoke();
      return r.proxy;
    };
    buildError(
      () => typewriter(revoked() as never, { each: 1 }),
      'typewriter: spans is a revoked Proxy'
    );
    buildError(
      () => typewriter([chars[0], revoked()] as never, { each: 1 }),
      'typewriter: span 1 is a revoked Proxy'
    );
    // An array of spans is read as fromTo reads targets (§4.3): each index
    // with a normal get, so a Proxy's get trap gives the span checked, and
    // a read that throws is named as a span, the error its cause.
    buildError(
      () =>
        typewriter(
          new Proxy([chars[0], chars[1]], {
            get: (t, k, r) =>
              k === '1' ? null : (Reflect.get(t, k, r) as unknown),
          }) as never,
          { each: 1 }
        ),
      'typewriter: span 1 must be an object, as split() returns, got null'
    );
    const readError = new Error('read');
    let unread: unknown;
    try {
      typewriter(
        Object.defineProperty([chars[0], 0], 1, {
          get() {
            throw readError;
          },
        }) as never,
        { each: 1 }
      );
    } catch (e) {
      unread = e;
    }
    buildError(() => {
      throw unread;
    }, 'typewriter: span 1 could not be read');
    expect((unread as Error).cause).toBe(readError);
    // A list whose prototype cannot be read, asked whether it is a
    // NodeList, is named as spans too, the trap's error its cause.
    const trapError = new Error('trap');
    const unreadable = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw trapError;
        },
      }
    );
    let caught: unknown;
    try {
      typewriter(unreadable as never, { each: 1 });
    } catch (e) {
      caught = e;
    }
    buildError(() => {
      throw caught;
    }, "typewriter: spans' prototype could not be read");
    expect((caught as Error).cause).toBe(trapError);
    // Plain objects are targets, as for fromTo.
    expect(duration(typewriter([{}, {}], { each: 5 }))).toBe(5);
    // each · (n − 1) must be finite: the last span's offset.
    buildError(
      () => typewriter(split(el('abc')), { each: 1e308 }),
      'typewriter: each × (n − 1) must be finite, got 1e+308 × 2 for 3 spans'
    );
    expect(duration(typewriter(split(el('ab')), { each: 1e308 }))).toBe(1e308);
  });

  test('takes a NodeList or an HTMLCollection, as fromTo does', () => {
    // By words, split()'s spans are the host's children.
    for (const read of [
      (h: HTMLElement) => h.querySelectorAll('.word'),
      (h: HTMLElement) => h.children,
    ]) {
      const host = el('one two three');
      const spans = split(host, { by: 'words' });
      const list = read(host);
      expect(list).toHaveLength(3);
      const p = createProgram();
      p.place(typewriter(list, { each: 10 }), { at: 0 });
      p.write(0);
      expect(shown(spans)).toBe('inherit,hidden,hidden');
      p.write(10);
      expect(shown(spans)).toBe('inherit,inherit,hidden');
      p.write(20);
      expect(shown(spans)).toBe('inherit,inherit,inherit');
    }
  });
});

describe('options: keys checked before any value is read, each value from its own descriptor (§4.3, #1)', () => {
  const throwing = (what: string) => () => {
    throw new Error(`${what} getter ran`);
  };
  // An object whose keys are getters that throw, in this order.
  const getters = (...keys: string[]) => {
    const o = {};
    for (const k of keys) {
      Object.defineProperty(o, k, { get: throwing(k), enumerable: true });
    }
    return o as never;
  };
  // A Proxy over `o` whose descriptor trap deletes `key` as it gives its
  // second answer: Object.keys asks first, the copy second. Under
  // `inheritedThrows`, reading `key` after that check finds a getter on
  // Object.prototype that throws.
  const dropping = <T extends object>(o: T, key: string): T => {
    let asked = 0;
    return new Proxy(o, {
      getOwnPropertyDescriptor: (t, k) => {
        const desc = Reflect.getOwnPropertyDescriptor(t, k);
        if (k === key && ++asked === 2) Reflect.deleteProperty(t, k);
        return desc;
      },
    });
  };
  const inheritedThrows = (key: string, f: () => void): void => {
    Object.defineProperty(Object.prototype, key, {
      get: throwing(`inherited ${key}`),
      configurable: true,
    });
    try {
      f();
    } finally {
      Reflect.deleteProperty(Object.prototype, key);
    }
  };

  test('a getter on an unknown key never runs, nor one on a known key before it', () => {
    buildError(
      () => scramble('ab', getters('flick')),
      'scramble: unknown option "flick"; it takes seed, chars, flicker, revealDelay'
    );
    buildError(
      () => scramble('ab', getters('seed', 'flick')),
      'scramble: unknown option "flick"; it takes seed, chars, flicker, revealDelay'
    );
    const spans = split(el('ab'));
    buildError(
      () => typewriter(spans, getters('stagger')),
      'typewriter: unknown option "stagger"; it takes each'
    );
    buildError(
      () => typewriter(spans, getters('each', 'stagger')),
      'typewriter: unknown option "stagger"; it takes each'
    );
  });

  test('a Proxy that deletes a key as its descriptor is asked has no inherited getter read', () => {
    const spans = split(el('ab'));
    inheritedThrows('seed', () => {
      const o = dropping({ seed: 7 }, 'seed');
      expect(scramble('abcd', o).format(0.5)).toBe(
        scramble('abcd', { seed: 7 }).format(0.5)
      );
    });
    inheritedThrows('each', () => {
      expect(duration(typewriter(spans, dropping({ each: 40 }, 'each')))).toBe(
        40
      );
    });
  });

  test('a known getter runs once', () => {
    let reads = 0;
    const s = {
      get seed() {
        reads++;
        return 7;
      },
    };
    expect(scramble('abcd', s).format(0.5)).toBe(
      scramble('abcd', { seed: 7 }).format(0.5)
    );
    expect(reads).toBe(1);
    reads = 0;
    const t = {
      get each() {
        reads++;
        return 40;
      },
    };
    expect(duration(typewriter(split(el('ab')), t))).toBe(40);
    expect(reads).toBe(1);
  });
});

describe('live equals export (§6.4)', () => {
  /** A live player on a fake clock, 51 frames at irregular times; export replays it. */
  function frames(
    targets: () => readonly HTMLElement[],
    load: () => void,
    play: (run: ReturnType<typeof live>) => void,
    distinct: number
  ): string[] {
    load();
    const run = live(targets);
    play(run);
    let t = 0;
    const steps = [0, 16, 17, 3, 25, 40, 8, 17, 16, 31];
    const dts = [...Array.from({ length: 50 }, (_, i) => steps[i % 10]!), 1000];
    for (const dt of dts) {
      t += dt;
      run.clock.advance(t);
      run.clock.tick(t);
    }
    run.player.dispose();
    const states = run.frames.map((f) => f.state);
    expect(new Set(states).size).toBeGreaterThanOrEqual(distinct);
    for (const order of ['forward', 'shuffled', 'backward'] as const) {
      const { expected: want, actual } = exportFrames(
        run,
        load,
        targets,
        order
      );
      expect(actual).toEqual(want);
    }
    return states;
  }

  test('a scramble on a title', () => {
    const title = el('Final score');
    const states = frames(
      () => [title],
      () => {
        title.textContent = 'Final score';
      },
      (run) =>
        run.player.play(
          to(title, {
            text: scramble('Final score', { seed: 5 }),
            duration: 600,
          })
        ),
      20
    );
    expect(states.at(-1)).toContain('"text":"Final score"');
  });

  test('a typewriter on split spans, by characters and by words', () => {
    for (const by of ['chars', 'words'] as const) {
      const host = el('Live from Oslo');
      const spans = split(host, { by });
      const states = frames(
        () => spans,
        () => spans.forEach((s) => s.style.removeProperty('visibility')),
        (run) => run.player.play(typewriter(spans, { each: 45 })),
        // Every span shown in turn: 12 letters by characters, 3 words.
        by === 'chars' ? 12 : 3
      );
      expect(states.at(-1)).not.toContain('hidden');
      host.remove();
    }
  });
});
