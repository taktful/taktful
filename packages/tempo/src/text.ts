import type { Animation } from './anim.ts';
import {
  buildError,
  isArray,
  notOrdinary,
  ownCopy,
  ownOptions,
  shownValue,
} from './errors.ts';
import { hash } from './hash.ts';
import { fromTo, readTargetList, type PropertyOptions } from './tween.ts';

/**
 * Text helpers (§8, decision 4): `scramble` returns `text` property options,
 * a counter with a `format` that is a pure function of its number, seeded on
 * `hash`; `typewriter` returns a tween on the spans `split()` made. Neither
 * reads the page: `scramble` takes strings and numbers, and `typewriter`
 * only targets its spans.
 */

export interface ScrambleOptions {
  /** Required: the seed of `hash`, so the planning walk and the build agree. */
  seed: number;
  /** The graphemes the hidden part is filled from; default A to Z and 0 to 9. */
  chars?: string;
  /** How often the fill changes: this many times per grapheme revealed; default 3. */
  flicker?: number;
  /** The fraction of the duration before the first grapheme shows, in [0, 1); default 0. */
  revealDelay?: number;
}

export interface TypewriterOptions {
  /** Required: the time in ms from one span showing to the next. */
  each: number;
}

/** The `text` property options `scramble` returns. */
export interface ScrambleText extends PropertyOptions {
  from: 0;
  to: 1;
  ease: 'linear';
  format: (n: number) => string;
}

const CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

// Shown as written: a grapheme made only of white space or format
// characters (RLM, LRM, ALM, isolates, ZWSP, soft hyphen, word joiner), so
// a fill neither widens the line nor reorders it. The visible prepended
// number signs (U+0600 to U+0605 and others) are Cf too, and the same test
// applies to the whole grapheme each ends up in: the segmenter joins a sign
// to most characters after it, so it is filled with a digit or letter it
// joins, or a ZWJ and a combining mark, and kept where its grapheme is
// white space and format characters alone (a sign alone at the end, only a
// sign and a space or ZWJ, two signs alone, or a sign alone before a line
// break, a bidi mark or a NUL).
const WHITE = /^[\s\p{Cf}]+$/u;

// The step index j = floor(p · flicker · g) stays below this, in hash's
// int32 domain, so the fill keeps changing.
const STEPS = 2 ** 31;

/**
 * A function from a string to its graphemes by `Intl.Segmenter`, or its
 * code points where there is none, as `split()` falls back. Looked up at
 * each call, as `split()` does.
 */
function segmenter(): (s: string) => string[] {
  const Segmenter = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  if (!Segmenter) return (s) => Array.from(s);
  const seg = new Segmenter(undefined, { granularity: 'grapheme' });
  return (s) => Array.from(seg.segment(s), (x) => x.segment);
}

function fail(fn: string, message: string): never {
  throw buildError(`${fn}: ${message}`);
}

/**
 * The options' own enumerable keys, read once and checked against `allowed`
 * before any value is read, then copied (`ownOptions`, §4.3); unset options
 * are `{}`. Anything that is not an object is a build error.
 */
function readOptions(
  fn: string,
  options: unknown,
  allowed: readonly string[]
): Record<string, unknown> {
  if (options === undefined) return ownCopy(undefined);
  // A revoked Proxy is refused here, before Object.keys throws on it.
  const not =
    options !== null && typeof options === 'object'
      ? notOrdinary(options)
      : shownValue(options);
  if (not !== undefined) fail(fn, `options must be an object, got ${not}`);
  return ownOptions(fn, options, allowed);
}

/**
 * `text` property options that scramble `text` and reveal it from the
 * start (§8, decision 4): a counter from 0 to 1 with its own linear ease,
 * whose `format` at progress `p`, clamped to [0, 1], shows the first
 * `floor(g · clamp((p − revealDelay) / (1 − revealDelay), 0, 1))` of the
 * text's `g` graphemes as written and fills each later one, `i`, with the
 * grapheme of `chars` at `floor(hash(seed, i, floor(p · flicker · g)) · c)`,
 * `c` being the count of `chars`' graphemes. A grapheme of white space
 * and format characters alone is never filled.
 */
export function scramble(text: string, options: ScrambleOptions): ScrambleText {
  const fn = 'scramble';
  if (typeof text !== 'string') {
    fail(fn, `text must be a string, got ${shownValue(text)}`);
  }
  const o = readOptions(fn, options, [
    'seed',
    'chars',
    'flicker',
    'revealDelay',
  ]);
  // Only undefined is unset: null is refused, not the default (§4.3).
  const { seed, chars = CHARS, flicker = 3, revealDelay = 0 } = o;
  if (seed === undefined) {
    fail(fn, 'seed is required, so that every build scrambles alike');
  }
  if (typeof seed !== 'number' || !Number.isFinite(seed)) {
    fail(fn, `seed must be a finite number, got ${shownValue(seed)}`);
  }
  if (typeof chars !== 'string') {
    fail(fn, `chars must be a string, got ${shownValue(chars)}`);
  }
  if (chars === '') fail(fn, 'chars must not be empty');
  if (typeof flicker !== 'number' || !Number.isFinite(flicker) || flicker < 0) {
    fail(
      fn,
      `flicker must be a finite number >= 0, got ${shownValue(flicker)}`
    );
  }
  if (
    typeof revealDelay !== 'number' ||
    !(revealDelay >= 0 && revealDelay < 1)
  ) {
    fail(
      fn,
      `revealDelay must be a number >= 0 and < 1, got ${shownValue(revealDelay)}`
    );
  }
  const graphemes = segmenter();
  const shown = graphemes(text);
  const fill = graphemes(chars);
  const white = shown.map((x) => WHITE.test(x));
  const g = shown.length;
  const c = fill.length;
  if (flicker * g >= STEPS) {
    const count = g === 1 ? '1 grapheme' : `${g} graphemes`;
    fail(
      fn,
      `flicker × the text's ${count} must be below 2^31, so that the fill keeps changing, got ${shownValue(flicker)} × ${g}`
    );
  }
  const format = (n: number): string => {
    // Clamped: an overshooting ease reaches past [0, 1]. NaN is taken as 0.
    const p = n >= 1 ? 1 : n > 0 ? n : 0;
    const r = (p - revealDelay) / (1 - revealDelay);
    const k = Math.floor(g * (r >= 1 ? 1 : r > 0 ? r : 0));
    if (k === g) return text;
    // Left to right, as written: (p · flicker) · g.
    const j = Math.floor(p * flicker * g);
    let out = shown.slice(0, k).join('');
    for (let i = k; i < g; i++) {
      out += white[i] ? shown[i] : fill[Math.floor(hash(seed, i, j) * c)];
    }
    return out;
  };
  return { from: 0, to: 1, ease: 'linear', format };
}

/**
 * A tween on `spans`, the elements `split()` made, that hides every span at
 * its start and shows span `i` from `i · each` ms on (§8, decision 4): a
 * staggered `fromTo` of `visibility` from `hidden` to `inherit` with
 * duration 0, so each span switches at its offset and the line keeps its
 * layout, and a hidden ancestor hides the typed spans. `spans` is a list as
 * `fromTo` reads one: an array, a NodeList or an HTMLCollection. It reads
 * nothing from the spans but each one's prototype, once, as every build
 * asks whether a target is an element (§4.3); it only targets them.
 */
export function typewriter(
  spans: readonly object[] | NodeList | HTMLCollection,
  options: TypewriterOptions
): Animation {
  const fn = 'typewriter';
  // Each entry is checked as it is read, so a later index is not read (a
  // getter not run) after a bad one, and a sparse array is refused at its
  // first hole. An entry is read as a target is (§4.3), a Proxy array's get
  // trap running once per index, and not called here: a span's own traps do
  // not run (the build then asks each target's prototype once).
  const list = readTargetList(
    spans,
    fn,
    { list: 'spans', item: 'span' },
    (span, i) => {
      if (isArray(span)) {
        fail(
          fn,
          `span ${i} is an array, as lines() returns: pass lines(spans).flat(), or give each line its own typewriter`
        );
      }
      if (
        span === null ||
        (typeof span !== 'object' && typeof span !== 'function')
      ) {
        fail(
          fn,
          `span ${i} must be an object, as split() returns, got ${shownValue(span)}`
        );
      }
    }
  );
  if (list === undefined) {
    fail(
      fn,
      `spans must be an array or list, as split() returns, got ${shownValue(spans)}`
    );
  }
  const o = readOptions(fn, options, ['each']);
  const { each } = o;
  if (each === undefined) fail(fn, 'each is required');
  if (typeof each !== 'number' || !Number.isFinite(each) || each < 0) {
    fail(fn, `each must be a finite number >= 0, got ${shownValue(each)}`);
  }
  const n = list.length;
  if (!Number.isFinite(each * (n - 1))) {
    fail(
      fn,
      `each × (n − 1) must be finite, got ${shownValue(each)} × ${n - 1} for ${n} spans`
    );
  }
  return fromTo(
    list,
    { visibility: 'hidden' },
    { visibility: 'inherit', duration: 0, stagger: each }
  );
}
