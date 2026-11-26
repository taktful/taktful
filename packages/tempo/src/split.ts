import { cssAccepts } from './channels.ts';
import { TempoError } from './errors.ts';

/**
 * Per-character and per-word text (§8.4). The host calls `split()` in its
 * render, never at bind. It is idempotent: called again on the same element
 * with the same text and options, it returns the same spans, so renders stay
 * compatible (§5.6). `lines()` groups the spans by layout, in `render()` or a
 * hook.
 */
export interface SplitOptions {
  by?: 'chars' | 'words';
  /** Class of each span; default `char` or `word`. */
  className?: string;
  /**
   * Wrap each span in a mask: a span with `display: inline-block`,
   * `overflow: clip` and `overflow-clip-margin` inline, and by words
   * `white-space: nowrap`. `split()` still returns the inner spans, which
   * are `display: inline-block` inline, as unmasked spans are. The masks
   * go in the `white-space: nowrap` spans the spans go in unmasked.
   * Masked text never falls back to inline spans, as unmasked text does
   * (`split()`), so it is out of order where an inline-block reorders it:
   * right-to-left text in an `ltr` element, digits by characters in an
   * `rtl` one, Arabic by characters (its letters unjoined), conjuncts by
   * characters where a span ends after a virama, and by characters a mark
   * the segmenter splits off (Myanmar), on a dotted circle. Hebrew in an
   * `rtl` element is right by words and by characters, and Arabic by
   * words keeps its width (§8.4).
   */
  mask?: boolean;
  /** Class of each mask; default `mask`. Only with `mask: true`. */
  maskClassName?: string;
  /**
   * The mask's `overflow-clip-margin`, a CSS length; default `0.25em`.
   * One number with a unit, as `'0.25em'` or `'2px'`: not a keyword,
   * `calc()` or `var()`. Only with `mask: true`.
   */
  maskMargin?: string;
}

interface Mask {
  readonly className: string;
  readonly margin: string;
}

/** An element split() made, and the children it put in it. */
interface Container {
  readonly el: HTMLElement;
  readonly children: readonly Node[];
}

interface SplitRecord {
  readonly by: 'chars' | 'words';
  readonly className: string;
  readonly mask: Mask | null;
  /** Unmasked inline spans with no wrappers, for bidi and cursive text. */
  readonly inline: boolean;
  /**
   * What the text alone says about inline spans (textKeepsInline), for this
   * text and `by`, so a repeat split does not test it again; undefined when
   * masked, where it is not tested.
   */
  readonly byText: boolean | undefined;
  readonly text: string;
  readonly spans: HTMLElement[];
  /** The element's element children: spans, masks or word wrappers. */
  readonly tops: HTMLElement[];
  /** The element's children, text between them included, in order. */
  readonly nodes: Node[];
  /** The masks and word wrappers, each with its children. */
  readonly containers: Container[];
}

const records = new WeakMap<Element, SplitRecord>();

/** The mask `split()` wrapped each span in, for `lines()`. */
const masks = new WeakMap<Element, HTMLElement>();

type Kind = 'space' | 'join' | 'word' | 'punct';

interface Token {
  readonly text: string;
  readonly kind: Kind;
  readonly opening: boolean;
}

/** White space, with the word joiner, which a segmenter may leave alone. */
const SPACE = /^[\s\u2060]+$/u;
/**
 * No-break spaces and joiners (U+00A0, U+2007, U+202F, U+2060, U+FEFF):
 * white space a line never breaks at.
 */
const JOIN = /^[\u00A0\u2007\u202F\u2060\uFEFF]+$/u;
/** A joiner at a token's end or start: no break next to it. */
const JOIN_END = /[\u2060\uFEFF]$/u;
const JOIN_START = /^[\u2060\uFEFF]/u;
const OPENING = /^[\p{Ps}\p{Pi}]+$/u;
/** Scripts written without spaces, which break between words. */
const SPACELESS =
  /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]/u;
/** CJK punctuation, which leans as between words of those scripts. */
const CJK_PUNCT = /^[\u3000-\u303F\uFF00-\uFFEF]/u;

function spaceKind(text: string): Kind {
  return JOIN.test(text) ? 'join' : 'space';
}

/**
 * Spaces that do not collapse and break only after them (UAX #14 class
 * BA): the thin spaces U+2000-U+2006 and U+2008-U+200A, U+205F and the
 * Ogham space U+1680. They are punctuation, never white space between
 * runs.
 */
const BA_SPACE = /[\u1680\u2000-\u2006\u2008-\u200A\u205F]/u;
const BA_SPACES = /^[\u1680\u2000-\u2006\u2008-\u200A\u205F]+$/u;

/**
 * White space between runs, captured: JavaScript's `\s` but U+202F, U+FEFF
 * and the thin spaces, which stay inside a run (a segmenter keeps the first
 * two inside a word), and the zero-width space, a break a segmenter takes
 * for punctuation.
 */
const GAPS =
  /((?:[^\S\u202F\uFEFF\u1680\u2000-\u2006\u2008-\u200A\u205F]|\u200B)+)/u;

/**
 * The code units eachSegment() hands the segmenter at a time, and how many
 * at a window's end it keeps no segment of.
 */
const WINDOW = 256;
const MARGIN = 16;
/** How far past a window's end a word segmentation looks for a cut. */
const REACH = 4096;

/**
 * Where a window may end in a word segmentation: after punctuation of
 * Word_Break Other (UAX #29), ASCII and CJK, after which a word boundary
 * depends on the next character only, and which no rule looks back past
 * (they look back only past letters, numbers, Hebrew letters and regional
 * indicators), nor does a dictionary run (Thai, CJK) go on past it. Not
 * `"`, `'`, `.`, `,`, `:`, `;`, `_`, `-`, `@` or the grave accent, or the
 * full-width comma, full stop, colon and semicolon, which the rules join
 * letters or numbers across, or may.
 */
const WORD_CUT = /[!#$%&()*+/<=>?[\\\]^{|}~、。「-』！（）？]/;

/**
 * A WORD_CUT a grown window may end after: one not followed by a character
 * the segmenter joins to it (UAX #29 WB4), a grapheme extender (marks, the
 * zero-width non-joiner, the half-width sound marks), a spacing mark, a skin
 * tone or a format character, but those every segmenter breaks before (the
 * zero-width space and the Vietnamese reading marks U+16FF0 and U+16FF1)
 * and, where the segmenter breaks before them, the prepended Arabic number
 * signs and their kin, U+0600-U+0605, U+06DD, U+070F, U+0890, U+0891,
 * U+08E2, U+110BD and U+110CD: Node and Chromium 158 break before them,
 * Chromium 115 joins them to a cut before. Only where a window ends depends
 * on it; whether a boundary there is kept is decided by the segments.
 */
const wordCutFree = (prepended: string) =>
  new RegExp(
    `[!#$%&()*+/<=>?[\\\\\\]^{|}~\\u3001\\u3002\\u300C-\\u300F\\uFF01\\uFF08\\uFF09\\uFF1F](?!(?![\\u200B\\u{16FF0}\\u{16FF1}${prepended}])[\\p{Grapheme_Extend}\\p{Mc}\\p{Emoji_Modifier}\\p{Cf}])`,
    'u'
  );
const PREPENDED =
  '\\u0600-\\u0605\\u06DD\\u070F\\u0890\\u0891\\u08E2\\u{110BD}\\u{110CD}';
let WORD_CUT_FREE: RegExp | undefined;

/**
 * Where the first WORD_CUT_FREE is in the `reach` code units of `text` from
 * `from`, counted from `from`, or -1. A native search on a slice, not a
 * loop over the code units, which made one 64,000-character word take
 * 2.8 ms to split by words in Chromium 115, not 1 ms; and not to the text's
 * end, which costs 1.6 ns a code unit there, 1.6 ms more for a word of a
 * million characters with no cut. The slice runs two code units past
 * `reach`, so what follows a cut is seen, a skin tone included.
 * WORD_CUT_FREE is decided at the first call, by whether `seg` breaks
 * inside `/\u0600`: taking a cut Chromium 115 joins U+0600 to for one that ends
 * a grown window had the window segmented for nothing and the run again
 * whole (Sol: `'/\u0301'.repeat(2150) + '/\u0600a' + '/\u0301'.repeat(98)` 8.6 ms on
 * main, 16.0 so).
 */
function freeCut(
  seg: Intl.Segmenter,
  text: string,
  from: number,
  reach: number
): number {
  WORD_CUT_FREE ??= wordCutFree(
    Array.from(seg.segment('/\u0600')).length > 1 ? PREPENDED : ''
  );
  const found = WORD_CUT_FREE.exec(text.slice(from, from + reach + 2));
  return found && found.index < reach ? found.index : -1;
}

/** A segment's text, and whether the segmenter takes it for a word. */
type Each = (segment: string, isWordLike: boolean | undefined) => void;

/**
 * Calls `each` with a segmenter's segments of `text`, in order, as
 * `seg.segment(text)` gives them, but a long text a window of WINDOW code
 * units at a time: Chromium 115's segmenter takes time in proportion to
 * the whole input at each segment, so a URL of 16,000 characters took
 * 127 ms to split by words and of 64,000 1.8 s, now 24 ms and 84 ms
 * (Chromium 158 9 ms and 35 before; load average 4 to 5). A window keeps
 * the segments up to its last boundary at least MARGIN code units before
 * its end, by graphemes any, by words one after WORD_CUT, and the next
 * window starts there: a boundary there is one in the whole text, and the
 * segments after it are what they are in the whole text, as the rules look
 * ahead one or two characters and back only within a grapheme, or by words
 * not past WORD_CUT. A window with no such boundary grows. By words it
 * grows once, to the next WORD_CUT_FREE, or the text's end when there is
 * none within REACH code units (Thai, which has no punctuation, is
 * segmented whole, as is a run whose cuts are further apart), and a grown
 * window with none still is the rest of the text, so no more than two
 * windows are tried from one start. A window with no WORD_CUT_FREE in it
 * grows before it is segmented, so a run where no cut ends a segment (`/́`
 * repeated) is segmented whole at once. A window is tried for nothing only
 * where the segmenter joins something to a WORD_CUT_FREE, which the set is
 * chosen to rule out; then the run costs what it does whole and at most two
 * windows more, of WINDOW code units and up to REACH + WINDOW.
 * By graphemes it doubles until it holds the long grapheme and MARGIN code
 * units more, so the windows over that grapheme come to less than four
 * times its length, and short windows go on after it.
 *
 * @internal Exported for the tests, which check it against whole texts.
 */
export function eachSegment(
  seg: Intl.Segmenter,
  text: string,
  each: Each
): void {
  // Each segment's fields are copied out and the segment dropped: kept,
  // Chromium 115's segments (Array.from() keeps them) took 16,000 Thai
  // characters 326 ms, not 52, and crashed the page on 64,000.
  if (text.length <= WINDOW) {
    for (const s of seg.segment(text)) each(s.segment, s.isWordLike);
    return;
  }
  const cut = seg.resolvedOptions().granularity === 'word' ? WORD_CUT : null;
  let start = 0;
  let size = WINDOW;
  let grown = false;
  const got: { segment: string; end: number; word: boolean | undefined }[] = [];
  while (start < text.length) {
    if (cut && !grown) {
      // A new window by words: one with no WORD_CUT_FREE before its last
      // MARGIN code units has no boundary to keep, so it is not segmented
      // but grows at once, to the next one within REACH or the text's end
      // (64,000 code units of marked cuts with a real one every 300 took
      // 135 ms in Chromium 115 with those windows segmented, 51 without).
      const f = freeCut(seg, text, start, WINDOW - MARGIN + REACH);
      if (f < 0 || f >= WINDOW - MARGIN) {
        size = f < 0 ? text.length - start : f + 1 + MARGIN;
        grown = true;
      }
    }
    if (start + size >= text.length) {
      // The last window, all of whose segments are kept.
      for (const s of seg.segment(text.slice(start))) {
        each(s.segment, s.isWordLike);
      }
      return;
    }
    got.length = 0;
    for (const s of seg.segment(text.slice(start, start + size))) {
      got.push({
        segment: s.segment,
        end: s.index + s.segment.length,
        word: s.isWordLike,
      });
    }
    let keep = got.length - 1;
    for (; keep >= 0; keep--) {
      const end = got[keep]!.end;
      if (end > size - MARGIN) continue;
      if (!cut || cut.test(text[start + end - 1]!)) break;
    }
    if (keep < 0) {
      if (cut && grown) {
        // The window grew once and still has no such boundary: the rest
        // is segmented whole, as without windows, so a run where no cut
        // ends a segment costs what it did without them, and not the
        // windows that would double up to its length.
        size = text.length - start;
        continue;
      }
      let next = size * 2;
      if (cut) {
        // To the next cut no mark or joiner follows (`/́` is one segment)
        // within REACH, or with none the rest of the text.
        const from = start + size - MARGIN;
        const f = freeCut(seg, text, from, REACH);
        next =
          f < 0
            ? text.length - start
            : Math.max(next, from + f + 1 + MARGIN - start);
        grown = true;
      }
      size = next;
      continue;
    }
    for (let k = 0; k <= keep; k++) each(got[k]!.segment, got[k]!.word);
    start += got[keep]!.end;
    size = WINDOW;
    grown = false;
  }
}

/**
 * The text as words, punctuation, white space and joiners. The text is cut
 * at white space first, so a segmenter never puts a space in a word's token
 * (it attaches a format character such as U+200E to the space before it).
 */
function tokens(text: string): Token[] {
  const Segmenter = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  const seg = Segmenter && new Segmenter(undefined, { granularity: 'word' });
  const out: Token[] = [];
  text.split(GAPS).forEach((part, k) => {
    if (part === '') return;
    if (k % 2 === 1) {
      out.push({ text: part, kind: spaceKind(part), opening: false });
    } else if (!seg) {
      // Without Intl.Segmenter: each run of non-space a word.
      out.push({ text: part, kind: 'word', opening: false });
    } else {
      eachSegment(seg, part, (segment, isWordLike) => {
        out.push({
          text: segment,
          kind: BA_SPACES.test(segment)
            ? 'punct'
            : SPACE.test(segment)
              ? spaceKind(segment)
              : isWordLike
                ? 'word'
                : 'punct',
          opening: OPENING.test(segment),
        });
      });
    }
  });
  return out;
}

/*
 * Chromium's break opportunities inside a run without spaces, by the
 * characters on either side of a token boundary, as measured in Chromium
 * 158 at a width of 1px, which takes every one.
 */
/** The em dash and its longer forms, which break on both sides. */
const B2 = /[\u2014\u2E3A\u2E3B]/u;
/** The dashes that never break: the non-breaking hyphen and the bar. */
const NO_BREAK_DASH = /[\u2011\u2015]/u;
/** Closing punctuation, and the marks a line breaks after before `(`. */
const CLOSE = /[)\]}.,:;!]/u;
const OPEN_BRACKET = /^\p{Ps}/u;
const DIGIT = /^\p{Nd}/u;
const ASCII_DIGIT = /^[0-9]/;
const ASCII_LETTER = /^[A-Za-z]/;
const ASCII_ALNUM = /^[0-9A-Za-z]$/;
/**
 * What no em dash breaks after: a quote, another em dash, opening
 * punctuation (`(`, `„`), `¡`, `¿`, `´`, the non-breaking hyphen, a soft
 * hyphen and the zero-width joiner.
 */
const NO_BREAK_BEFORE_B2 =
  /["'\p{Pi}\p{Pf}\p{Ps}\u2014\u2E3A\u2E3B\u00A1\u00BF\u00B4\u2011\u00AD\u200D]/u;

/**
 * What no thin space breaks before (measured): closing punctuation, `!`,
 * `?`, `:`, `;`, `,`, `.`, `/`, quotes, `-`, `‐`, `–`, `…`, `|` and the
 * CJK full stops and commas, which break before nothing.
 */
const NO_BREAK_AFTER_BA =
  /[\p{Pe}\p{Pi}\p{Pf}!?:;,./"'\-\u2010\u2012\u2013\u2026|\u3001\u3002\uFF0C\uFF0E\uFF1A\uFF1B\uFF01\uFF1F]/u;

/** Whether `x` ends a word before `y`, as a dash, `…` or `?` does. */
function breaksAfter(
  x: string,
  b: Token,
  wordBefore: boolean,
  prev: string | undefined
): boolean {
  const opens = b.kind === 'word' || OPEN_BRACKET.test(b.text);
  const y = b.text[0]!;
  if (x === '-') {
    if (b.kind === 'word') {
      // Before an ASCII digit only after an ASCII letter or digit (`2-1`,
      // `U-21`, not `-5`, `8.-10.`, `Bodø-2` or `12--34`'s second), as
      // Chromium takes a minus sign, and never before another digit
      // (`12-٣٤`, `a-३`); before an ASCII letter always (`-ab`); before
      // another letter but at the run's start (`-økonomi`) or after a
      // non-breaking hyphen. `prev` is the character before it in the run.
      if (DIGIT.test(b.text)) {
        return (
          ASCII_DIGIT.test(b.text) &&
          prev !== undefined &&
          ASCII_ALNUM.test(prev)
        );
      }
      if (ASCII_LETTER.test(b.text)) return true;
      return prev !== undefined && prev !== '\u2011';
    }
    // Also before a second hyphen-minus and an ASCII quote.
    return opens || y === '-' || y === '"' || y === "'";
  }
  if (x === '?') return opens || y === '-';
  if (x === '…' || B2.test(x)) return opens;
  // Other dashes break after only inside a run, and not after a
  // non-breaking hyphen.
  if (/\p{Pd}/u.test(x) && !NO_BREAK_DASH.test(x)) {
    return wordBefore && opens && prev !== '\u2011';
  }
  return false;
}

/**
 * For each token of a run, the index of the nearest word at or before it,
 * and at or after it, or -1: one pass each way, so breaksBefore() does not
 * search the run at each token, which made a long run without spaces
 * quadratic.
 */
interface Nearest {
  readonly before: Int32Array;
  readonly after: Int32Array;
}

function nearest(run: readonly Token[]): Nearest {
  const before = new Int32Array(run.length);
  const after = new Int32Array(run.length);
  let last = -1;
  for (let k = 0; k < run.length; k++) {
    if (run[k]!.kind === 'word') last = k;
    before[k] = last;
  }
  last = -1;
  for (let k = run.length - 1; k >= 0; k--) {
    if (run[k]!.kind === 'word') last = k;
    after[k] = last;
  }
  return { before, after };
}

/**
 * Whether a run of tokens with no white space between them breaks into two
 * words before its token `k` (§8.4), where Chromium may break a line inside
 * the run: between two words that touch directly (CJK); after a dash, `…`
 * or `?` before a word or an opening bracket (a hyphen-minus before an
 * ASCII digit only after an ASCII letter or digit, before another digit
 * never); before an em dash; after closing punctuation before an opening
 * bracket; after a thin space before a word and most punctuation, also at
 * the run's start, but never before one; and between words of a script
 * written without spaces, or next to CJK punctuation, opening punctuation
 * joining the word after it and other the word before. Any other
 * punctuation joins the words on both sides, and punctuation at a run's
 * edge joins the word next to it, but a leading `-` (before an ASCII
 * letter), `…`, `?` or em dash, after which Chromium breaks too. No break
 * next to a joiner.
 */
function breaksBefore(
  run: readonly Token[],
  k: number,
  near: Nearest
): boolean {
  const a = run[k - 1]!;
  const b = run[k]!;
  if (JOIN_END.test(a.text) || JOIN_START.test(b.text)) return false;
  // Never before a thin space.
  if (BA_SPACE.test(b.text[0]!)) return false;
  const before = near.before[k - 1]! < 0 ? undefined : run[near.before[k - 1]!];
  const after = near.after[k]! < 0 ? undefined : run[near.after[k]!];
  const x = a.text.at(-1)!;
  // After a thin space, before a word and most punctuation, also at a
  // run's start.
  if (BA_SPACE.test(x)) return !NO_BREAK_AFTER_BA.test(b.text[0]!);
  // Before an em dash after a word, but after a quote, another em dash or
  // opening punctuation.
  if (before && b.kind === 'punct' && B2.test(b.text[0]!)) {
    if (!NO_BREAK_BEFORE_B2.test(x)) return true;
  }
  // Punctuation at the end joins the word before it.
  if (!after) return false;
  if (a.kind === 'word' && b.kind === 'word') return true;
  if (a.kind === 'punct') {
    const prev = a.text.length > 1 ? a.text.at(-2) : run[k - 2]?.text.at(-1);
    if (breaksAfter(x, b, before !== undefined, prev)) return true;
  }
  // Punctuation at the start joins the word after it.
  if (!before) return false;
  if (a.kind === 'punct' && CLOSE.test(x) && OPEN_BRACKET.test(b.text)) {
    return true;
  }
  if (
    SPACELESS.test(before.text) ||
    SPACELESS.test(after.text) ||
    CJK_PUNCT.test(a.text) ||
    CJK_PUNCT.test(b.text)
  ) {
    return (
      (a.kind === 'word' || !a.opening) && (b.kind === 'word' || b.opening)
    );
  }
  return false;
}

interface Piece {
  readonly text: string;
  readonly kind: 'word' | 'space' | 'join';
}

/**
 * The text as words, white space and joiners (§8.4): a word keeps the
 * punctuation next to it, and breaks where breaksBefore() says.
 */
function words(text: string): Piece[] {
  const out: Piece[] = [];
  const ts = tokens(text);
  const gap = (t: Token) => t.kind === 'space' || t.kind === 'join';
  for (let i = 0; i < ts.length;) {
    const t = ts[i]!;
    if (gap(t)) {
      // No-break spaces in a row are one joiner (the segmenter gives each
      // its own token), so `a\u00A0\u00A0b` is one group.
      const last = out[out.length - 1];
      if (t.kind === 'join' && last?.kind === 'join') {
        out[out.length - 1] = { text: last.text + t.text, kind: 'join' };
      } else {
        out.push({ text: t.text, kind: t.kind as 'space' | 'join' });
      }
      i++;
      continue;
    }
    // A run of tokens with no white space between them.
    let j = i;
    while (j < ts.length && !gap(ts[j]!)) j++;
    const run = ts.slice(i, j);
    const near = nearest(run);
    let word = run[0]!.text;
    for (let k = 1; k < run.length; k++) {
      if (breaksBefore(run, k, near)) {
        out.push({ text: word, kind: 'word' });
        word = run[k]!.text;
      } else {
        word += run[k]!.text;
      }
    }
    out.push({ text: word, kind: 'word' });
    i = j;
  }
  return out;
}

/** No-break spaces and joiners at the start and the end of a gap. */
const JOIN_HEAD = /^[\u00A0\u2007\u202F\u2060\uFEFF]*/u;
const JOIN_TAIL = /[\u00A0\u2007\u202F\u2060\uFEFF]*$/u;

/**
 * The pieces with the no-break spaces at each gap's edges as joiners of
 * their own (`er~ viktig`, `aaaa ~bbb`), next to joiners in a row merged,
 * so a mask can hold them with the word next to them.
 */
function edgeJoins(pieces: readonly Piece[]): Piece[] {
  const out: Piece[] = [];
  const push = (text: string, kind: Piece['kind']) => {
    if (text === '') return;
    const last = out[out.length - 1];
    if (kind === 'join' && last?.kind === 'join') {
      out[out.length - 1] = { text: last.text + text, kind };
    } else {
      out.push({ text, kind });
    }
  };
  for (const p of pieces) {
    if (p.kind !== 'space') {
      push(p.text, p.kind);
      continue;
    }
    const head = JOIN_HEAD.exec(p.text)![0];
    const rest = p.text.slice(head.length);
    const tail = JOIN_TAIL.exec(rest)![0];
    push(head, 'join');
    push(rest.slice(0, rest.length - tail.length), 'space');
    push(tail, 'join');
  }
  return out;
}

/** A word's graphemes, or its code points without Intl.Segmenter. */
function graphemes(text: string): string[] {
  const Segmenter = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  if (Segmenter) {
    const seg = new Segmenter(undefined, { granularity: 'grapheme' });
    const out: string[] = [];
    eachSegment(seg, text, (g) => out.push(g));
    return out;
  }
  return Array.from(text);
}

/**
 * One CSS dimension token with a plain unit, maybe with CSS white space
 * around it: the only form a margin can take that is a length. The engine
 * refuses calc() there, and anything else (a keyword, a comment, an escape,
 * var(), if(), a custom function) is refused before the page is asked.
 */
const LENGTH =
  /^[ \t\n\r\f]*\+?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?[a-zA-Z]+[ \t\n\r\f]*$/;

function classNameOf(name: unknown, option: string, fallback: string): string {
  if (name === undefined) return fallback;
  if (typeof name !== 'string' || name.trim() === '') {
    throw new TempoError(
      'state',
      `split: ${option} must be a non-empty string of class names, not ${typeof name === 'string' ? JSON.stringify(name) : String(name)}`
    );
  }
  return name;
}

function maskOf(options: SplitOptions): Mask | null {
  const { mask, maskClassName, maskMargin } = options;
  if (mask !== undefined && typeof mask !== 'boolean') {
    throw new TempoError('state', 'split: mask must be true or false');
  }
  if (!mask) {
    if (maskClassName !== undefined || maskMargin !== undefined) {
      throw new TempoError(
        'state',
        'split: maskClassName and maskMargin need mask: true'
      );
    }
    return null;
  }
  const className = classNameOf(maskClassName, 'maskClassName', 'mask');
  const margin = maskMargin ?? '0.25em';
  const bad = () =>
    new TempoError(
      'state',
      `split: maskMargin must be a CSS length, not ${typeof margin === 'string' ? JSON.stringify(margin) : String(margin)}`
    );
  // Only a non-negative number with a unit, so a CSS-wide keyword or a
  // var() never reaches the page, which takes them: a stylesheet rule on
  // the mask's class with !important themes the margin instead.
  if (typeof margin !== 'string' || !LENGTH.test(margin)) throw bad();
  if (!cssAccepts('overflow-clip-margin', '0px')) {
    throw new TempoError(
      'state',
      'split: this engine lacks overflow-clip-margin, which mask: true needs'
    );
  }
  // A length the margin takes: a margin is never negative or a percentage,
  // and a width is never a visual box or a declaration list.
  if (
    !cssAccepts('overflow-clip-margin', margin) ||
    !cssAccepts('width', margin)
  ) {
    throw bad();
  }
  return { className, margin };
}

/**
 * A right-to-left character (Bidi_Class R or AL) or an Arabic number (AN),
 * by block, as JavaScript has no Bidi_Class property: Hebrew to Arabic
 * Extended-A (U+0590-U+08FF, with Syriac, Thaana, N'Ko, Samaritan and
 * Mandaic), the Hebrew and Arabic presentation forms (U+FB1D-U+FDFF,
 * U+FE70-U+FEFC), the right-to-left blocks of the SMP (U+10800-U+10FFF,
 * U+1E800-U+1EFFF), and the right-to-left mark, embedding, override and
 * isolate. In Unicode 15 no R, AL or AN character lies outside those
 * blocks but the right-to-left mark. Arabic numbers count: a neutral
 * between two of them takes right-to-left, so `٣ - ٢` shows `٢ - ٣`, and
 * inline-block spans, neutral themselves, showed `٣ - ٢` (Fable). Left
 * out are the characters in those blocks of other classes, which never
 * reorder text by themselves: the marks (NSM), the Persian digits (EN,
 * U+06F0-U+06F9), the Arabic comma (CS, U+060C), the Arabic percent and
 * per-mille signs (ET) and the symbols and ornate punctuation (ON, ES),
 * from Unicode 15's data. A code point not yet assigned in those blocks
 * counts, as its default class is R or AL.
 */
const RTL =
  /(?![\p{M}\u0606\u0607\u0609\u060A\u060C\u060E\u060F\u066A\u06DE\u06E9\u06F0-\u06F9\u07F6-\u07F9\uFB29\uFD3E-\uFD4F\uFDCF\uFDFD-\uFDFF\u{1091F}\u{10B39}-\u{10B3F}\u{1EEF0}\u{1EEF1}])[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC\u200F\u202B\u202E\u2067\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;
/**
 * A cursive-joining script written left to right: Mongolian (U+1800-U+18AF,
 * U+11660-U+1167F) and Phags-pa (U+A840-U+A87F). The right-to-left ones
 * (Arabic, Syriac, N'Ko, Mandaic, Adlam, Hanifi Rohingya, Sogdian and the
 * rest) are in RTL's blocks.
 */
const CURSIVE = /[\u1800-\u18AF\uA840-\uA87F\u{11660}-\u{1167F}]/u;

/**
 * The viramas (Canonical_Combining_Class Virama in Unicode 15, which
 * JavaScript cannot name), Khmer's coeng (U+17D2) among them.
 */
const VIRAMAS =
  '\\u094D\\u09CD\\u0A4D\\u0ACD\\u0B4D\\u0BCD\\u0C4D\\u0CCD\\u0D3B\\u0D3C\\u0D4D\\u0DCA\\u0E3A\\u0EBA\\u0F84\\u1039\\u103A\\u1714\\u1715\\u1734\\u17D2\\u1A60\\u1B44\\u1BAA\\u1BAB\\u1BF2\\u1BF3\\u2D7F\\uA806\\uA82C\\uA8C4\\uA953\\uA9C0\\uAAF6\\uABED\\u{10A3F}\\u{11046}\\u{11070}\\u{1107F}\\u{110B9}\\u{11133}\\u{11134}\\u{111C0}\\u{11235}\\u{112EA}\\u{1134D}\\u{11442}\\u{114C2}\\u{115BF}\\u{1163F}\\u{116B6}\\u{1172B}\\u{11839}\\u{1193D}\\u{1193E}\\u{119E0}\\u{11A34}\\u{11A47}\\u{11A99}\\u{11C3F}\\u{11D44}\\u{11D45}\\u{11D97}\\u{11F41}\\u{11F42}';
const VIRAMA = new RegExp(`[${VIRAMAS}]`, 'u');
/**
 * The viramas that join the letter after them, all but the killers that
 * join nothing: Myanmar's asat U+103A (cut after it, `ကျွန်တော်` is as
 * wide as unsplit, 133px at 32px in Noto Sans Myanmar, 158 and 115, so by
 * words `ကျွန်တော်သွားမယ်` keeps inline-block spans), and the Thai and Lao
 * phinthu U+0E3A and U+0EBA (cut after each, `สมฺมาสมฺพุทฺธสฺส` is 203px,
 * `ปญฺญา` 90px and `ພຸທ຺ທໍ` 76px either way in Noto Sans Thai and Lao;
 * Fable).
 */
const JOINING = VIRAMAS.replace('\\u103A', '')
  .replace('\\u0E3A', '')
  .replace('\\u0EBA', '');
/**
 * A grapheme ending in a joining virama, or one and a zero-width joiner.
 */
const VIRAMA_END = new RegExp(`[${JOINING}]\\u200D?$`, 'u');
const MARK = /\p{M}/u;
/**
 * A grapheme that starts with a mark: one the segmenter splits off the
 * letter it follows (Myanmar's vowel sign aa U+102C and visarga U+1038,
 * Tai Tham, Ahom). Alone in a span it is shaped alone, on a dotted circle
 * (`အားကစား` 215px to 331px; Fable).
 */
const MARK_START = /^\p{M}/u;
/**
 * What a virama before joins nothing with: punctuation, a symbol or a
 * zero-width space (`ಕ್.`, `ಕ್,x`; Fable), and an ASCII digit, a Latin
 * letter or a word joiner U+2060, which start no conjunct in a script with
 * a virama (`ಕ್1`, `ಕ್x` and `ಕ್`+U+2060+`ಷ` as wide cut as unsplit in
 * Noto Sans Kannada, 158 and 115); white space is skipped before this. Not
 * the dotted circle U+25CC, the usual base for a reph or a kinzi shown
 * alone (`र्◌` 20px unsplit, 36px cut; Fable). A zero-width non-joiner is
 * not here: the segmenter keeps it in the virama's grapheme, so VIRAMA_END
 * does not see the virama.
 */
const UNJOINED = /^(?!\u25CC)[\p{P}\p{S}\u200B\u2060\p{sc=Latin}0-9]/u;
/**
 * A virama grapheme that joins across UNJOINED all the same: Myanmar's
 * U+1039, whose stacks form across a zero-width space and whose kinzi sits
 * on punctuation (`က္`+ZWSP+`က` 36px to 72px, Sol; `အင်္။` 61px to 85px,
 * Fable), and a virama and a zero-width joiner, which changes the font a
 * following symbol falls back to (Fable). Across U+FEFF too, which is
 * white space to `\s` but has no width (`ဒ္`+U+FEFF+`ဓ` 20px unsplit, 42px
 * cut; Fable). All at 32px.
 */
const JOINS_ACROSS = /[\u1039\u200D]$/u;

/**
 * What may join across a word's edge: a virama or a joiner before it,
 * maybe with marks after them (joinsAtEnd), a mark or a joiner after it.
 * These are the edges where the grapheme segmenter may hold the two sides
 * in one grapheme, or a span edge may stop a conjunct: UAX #29's word
 * rules keep extending characters, emoji sequences and regional indicator
 * pairs in one word, and Hangul syllables are letters, but a grapheme may
 * run on past a virama and marks to the consonant after (rule GB9c), which
 * a word segmenter can cut.
 */
const EDGE_BEFORE = new RegExp(`^[${JOINING}\\u200D]$`, 'u');
const EDGE_MARK = /^[\p{M}\u200C]$/u;
const EDGE_AFTER = /^[\p{M}\u200C\u200D]/u;

/**
 * Whether a word ends in a joining virama or a joiner, maybe with marks
 * after it (EDGE_BEFORE). It reads back over the trailing marks only.
 */
function joinsAtEnd(a: string): boolean {
  for (let i = a.length; i > 0;) {
    const low = a.charCodeAt(i - 1);
    const n = i > 1 && low >= 0xdc00 && low <= 0xdfff ? 2 : 1;
    const c = a.slice(i - n, i);
    if (EDGE_BEFORE.test(c)) return true;
    if (!EDGE_MARK.test(c)) return false;
    i -= n;
  }
  return false;
}

/**
 * A grapheme that starts with white space but a no-break space U+00A0. A
 * mark after white space is one grapheme with it, or without
 * Intl.Segmenter its own, and in most scripts shows on a dotted circle
 * unsplit too, so it is as wide in its own span (`मात्रा ा और ि` 171px
 * either way at 32px in Noto Sans Devanagari, 158 and 115, as in
 * Myanmar, Thai, Khmer, Tamil and Latin; Fable), but in Noto Sans Sinhala,
 * Balinese and Javanese it sits on the space unsplit, and 19px to 20px
 * wider cut, as on main. A mark after a no-break space, the base Unicode
 * names for a mark shown alone, sits on it unsplit (`मात्रा`, U+00A0 and
 * `ा` 69px, 85px cut; 16px to 20px wider cut for 17 of 22 marks in 15
 * scripts, all but the Thai, Lao and Latin ones).
 */
const BLANK_START = /^(?!\u00A0)\s/u;

/** Whether a span edge between graphemes `g` and `next` breaks shaping. */
function cutsAt(g: string, next: string): boolean {
  if (/^\s/u.test(next) && !(next[0] === '\uFEFF' && JOINS_ACROSS.test(g))) {
    return false;
  }
  if (MARK_START.test(next)) return !BLANK_START.test(g);
  return VIRAMA_END.test(g) && (JOINS_ACROSS.test(g) || !UNJOINED.test(next));
}

/**
 * Whether a split would end a span after a virama before another letter: a
 * conjunct the grapheme segmenter does not hold in one grapheme (Kannada
 * `ಕ್ಷ`, Tamil `ஸ்ரீ`, Sinhala `ශ්‍රී`, Gurmukhi `ਪ੍ਰ`, Khmer `ខ្មែរ` in
 * Chromium 115), which a span edge stops shaping, so the consonants show
 * unjoined, with a visible virama, and the word grows wider (Kannada
 * `ಕನ್ನಡ ಕ್ಷಮಿಸಿ` 196px to 277px; Fable). Devanagari, Bengali, Gujarati,
 * Oriya, Telugu and Malayalam conjuncts are one grapheme, ending in a
 * consonant, so they never count. A virama at the text's end, or before
 * white space, punctuation, a symbol, a zero-width space, an ASCII digit,
 * a Latin letter or a word joiner, joins nothing, so it does not count
 * (UNJOINED), except Myanmar's and a virama with a joiner (JOINS_ACROSS),
 * which also join across U+FEFF. Also a grapheme that starts with a
 * mark, which shaped alone shows on a dotted circle (MARK_START), after
 * another that does not start with white space other than a no-break
 * space (BLANK_START). And a word that starts or ends inside a grapheme,
 * but for one that starts with such white space: the word segmenter cuts
 * Myanmar `အင်္ဂ` after the kinzi, inside a grapheme to the grapheme
 * segmenter of Chromium 158, so its spans were cut there by words in 158
 * and 115, and by characters, whose graphemes are each word's, in 158
 * (55px to 74px at 32px; Fable). By characters every grapheme edge is a
 * span edge, by words only a word's edges. `pieces` gives split()'s
 * words(text), made once when first needed.
 */
function splitsConjunct(
  text: string,
  by: 'chars' | 'words',
  pieces: () => readonly Piece[]
): boolean {
  if (!VIRAMA.test(text) && !MARK.test(text)) return false;
  const Segmenter = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  if (by === 'words') {
    // Only a word's edge after a virama or a joiner (maybe with marks after
    // them), or before a mark or a joiner, and not before white space, can
    // break a conjunct or cut a grapheme, and each is tested on the two
    // pieces around it: a grapheme pass over the whole text made the first
    // split of 16,000 Devanagari characters by words about 95 ms in
    // Chromium 115, not 45, and of Tamil, whose words end in a virama,
    // 250 ms, not 50. No piece that starts with U+FEFF, white space to
    // `\s`, follows a word: both segmenters keep U+FEFF in the word before
    // it, so it starts a piece, a joiner, only after white space.
    let seg: Intl.Segmenter | undefined;
    const ps = pieces();
    for (let k = 0; k + 1 < ps.length; k++) {
      const a = ps[k]!.text;
      const b = ps[k + 1]!.text;
      if (ps[k]!.kind !== 'word' && ps[k + 1]!.kind !== 'word') continue;
      if (/^\s/u.test(b)) continue;
      if (!joinsAtEnd(a) && !EDGE_AFTER.test(b.slice(0, 2))) continue;
      if (!Segmenter) {
        if (
          cutsAt(Array.from(a).at(-1)!, String.fromCodePoint(b.codePointAt(0)!))
        ) {
          return true;
        }
        continue;
      }
      seg ??= new Segmenter(undefined, { granularity: 'grapheme' });
      const segs = seg.segment(a + b);
      const next = segs.containing(a.length)!;
      // A word that starts inside a grapheme, but not inside one that
      // starts with white space: a mark after it (BLANK_START).
      if (next.index !== a.length) {
        if (BLANK_START.test(next.segment)) continue;
        return true;
      }
      if (cutsAt(segs.containing(a.length - 1)!.segment, next.segment)) {
        return true;
      }
    }
    return false;
  }
  const gs = graphemes(text);
  // By characters every grapheme edge is a span edge; a word's edge must
  // be one too, as its graphemes are the word's (Myanmar `အင်္ဂ` in 158),
  // but anywhere in a grapheme that starts with white space (BLANK_START).
  const at = new Uint8Array(text.length + 1);
  let o = 0;
  for (const g of gs) {
    if (BLANK_START.test(g)) at.fill(1, o, o + g.length);
    at[o] = 1;
    o += g.length;
  }
  at[o] = 1;
  o = 0;
  for (const p of pieces()) {
    const end = o + p.text.length;
    if (p.kind === 'word') {
      if (!at[o] || !at[end]) return true;
    }
    o = end;
  }
  for (let k = 0; k + 1 < gs.length; k++) {
    if (cutsAt(gs[k]!, gs[k + 1]!)) return true;
  }
  return false;
}

/**
 * Whether the text alone keeps inline spans (§8.4): a right-to-left
 * character or an Arabic number, a cursive-joining script, or a span that
 * would end after a virama before a letter, start with a mark or cut a
 * grapheme. It depends on the text and `by` only, so split() keeps its
 * answer with the record: on 16,000 Devanagari characters, tested again,
 * the grapheme pass made a repeat split about 8.5 ms in Chromium 158 and
 * 50 ms in 115 (Fable), kept about 3 ms in both.
 */
function textKeepsInline(
  text: string,
  by: 'chars' | 'words',
  pieces: () => readonly Piece[]
): boolean {
  if (RTL.test(text) || CURSIVE.test(text)) return true;
  return splitsConjunct(text, by, pieces);
}

/**
 * The element a node's direction is inherited from: its parent, or a
 * shadow root's host.
 */
function parentOf(node: Element): Element | null {
  const parent = node.parentNode;
  if (parent === null) return null;
  if (parent.nodeType === 1) return parent as Element;
  return (parent as Partial<ShadowRoot>).host ?? null;
}

/**
 * The direction `dir` attributes give an element out of the document,
 * where it has no computed style: the nearest valid `dir` (`ltr` or `rtl`),
 * up through a shadow root to its host. An invalid one (`dir=""`,
 * `dir=foo`) is skipped, as HTML inherits past it. `dir=auto` counts as
 * `rtl` when its element's text has any right-to-left character: HTML's
 * rule (the first strong character, skipping `bdi`, `script`, `style`,
 * `textarea` and children with their own `dir`) is not followed, and
 * inline spans, which this gives, keep the order either way (Sol). CSS is
 * not seen (§8.4).
 */
function dirOf(el: Element): string {
  for (let node: Element | null = el; node; node = parentOf(node)) {
    const dir = node.getAttribute('dir')?.toLowerCase();
    if (dir === 'ltr' || dir === 'rtl') return dir;
    if (dir === 'auto') return RTL.test(node.textContent ?? '') ? 'rtl' : 'ltr';
  }
  return 'ltr';
}

/**
 * What textAround() found for an element where the inline walk stopped, and
 * the observer that tells when it no longer holds.
 */
interface Around {
  /** The shadow root whose text was tested with the element's, or null. */
  readonly root: ShadowRoot | null;
  readonly rtl: boolean;
  readonly observer: MutationObserver;
  /** Set when the observer saw a change (stale). */
  dirty: boolean;
}

const arounds = new WeakMap<Element, Around>();

/** Marks a kept answer as not to be trusted, and stops its observer. */
function stale(around: Around): void {
  around.dirty = true;
  around.observer.disconnect();
}

/** What changes an element's textContent, or a shadow root's. */
const TEXT_CHANGES: MutationObserverInit = {
  childList: true,
  characterData: true,
  subtree: true,
};

/**
 * Whether a record is of a change that can change text: any child added or
 * removed, or a Text or CDATA node's data, not a comment's or a processing
 * instruction's, which textContent leaves out (a comment changed before
 * each of 100 cached splits in a million characters made them 330 ms in
 * Chromium 115, not 1.5, Sol).
 */
const changesText = (r: MutationRecord): boolean =>
  r.type !== 'characterData' ||
  r.target.nodeType === 3 ||
  r.target.nodeType === 4;

/**
 * Whether the text of the element where the inline walk stopped, with
 * `root`'s, has a right-to-left character or an Arabic number. The answer
 * is kept until the text may have changed: a MutationObserver on the
 * element and `root` sees any child added or removed, or text data
 * changed, anywhere in them (changesText), and the answer is tested again
 * after one, read at once with takeRecords() so a change just made counts, or
 * when `root` is another one. The observer stops at the first change, so
 * text that keeps changing makes no records. Each split()'s own changes,
 * which keep its element's text, are dropped (quietly), so splitting many
 * elements in one block reads its text once. Read on every split, a million
 * characters made 100 repeat splits of an inline element in them 201 ms in
 * Chromium 158 and 284 ms in 115 (Sol).
 */
function textAround(
  node: Element,
  root: ShadowRoot | null,
  view: Window
): boolean {
  const kept = arounds.get(node);
  if (
    kept &&
    kept.root === root &&
    !kept.dirty &&
    !kept.observer.takeRecords().some(changesText)
  ) {
    return kept.rtl;
  }
  kept?.observer.disconnect();
  const rtl = RTL.test((node.textContent ?? '') + (root?.textContent ?? ''));
  const Observer = (view as { MutationObserver?: typeof MutationObserver })
    .MutationObserver;
  if (!Observer) return rtl;
  const observer = new Observer((records) => {
    if (records.some(changesText)) stale(around);
  });
  const around: Around = { root, rtl, observer, dirty: false };
  observer.observe(node, TEXT_CHANGES);
  if (root) observer.observe(root, TEXT_CHANGES);
  arounds.set(node, around);
  return rtl;
}

/**
 * Runs `change`, split()'s own change to `el`'s children, without it
 * counting as a change of text to the kept answers of textAround() for the
 * elements around `el`. Its records are dropped only when every one is in
 * `el` and `el`'s text is still `text`, as it is but for a restore of spans
 * changed since: a script the change runs (a `blur` handler on a span it
 * removes, a custom element's `disconnectedCallback`, a mutation event) may
 * change the text around, and then the answer is tested again. Records made
 * before it still count.
 */
function quietly(el: Element, text: string, change: () => void): void {
  const watching: Around[] = [];
  for (let node: Node | null = el; node;) {
    const around = node.nodeType === 1 ? arounds.get(node as Element) : null;
    if (around) {
      if (around.observer.takeRecords().some(changesText)) stale(around);
      watching.push(around);
    }
    node = node.parentNode ?? (node as Partial<ShadowRoot>).host ?? null;
  }
  change();
  if (watching.length === 0) return;
  const kept = el.textContent === text;
  for (const around of watching) {
    const records = around.observer.takeRecords();
    if (!kept || records.some((r) => changesText(r) && !el.contains(r.target)))
      stale(around);
  }
}

/** The `unicode-bidi` values that isolate an element's text. */
const ISOLATES = new Set(['isolate', 'isolate-override', 'plaintext']);

/**
 * For an inline element, whether the text around it decides its order: its
 * spans are ordered in the paragraph of its containing block, so `abc def`
 * in `<p>שלום <span>abc def</span> עולם</p>`, or in an `rtl` one, showed
 * `fedcba` (Fable). Walks up through inline (and `display: contents`)
 * elements to the containing block, or to an inline element that isolates
 * (as a `dir` attribute does), and tests that element's text, and the
 * direction of each element on the way. A `display: contents` element has
 * no box, so it isolates nothing and the walk goes past it (Sol, Fable).
 * The walk follows a slotted element to its slot (Fable), and the text
 * tested includes a shadow root's: the root it came up through, and the
 * stopping element's own open one (Sol). In the document only.
 */
function aroundInline(el: Element, view: Window): boolean {
  let crossed: ShadowRoot | null = null;
  for (let node: Element | null = el; node;) {
    const style = view.getComputedStyle(node);
    if (style.direction === 'rtl') return true;
    const contents = style.display === 'contents';
    const inline = style.display === 'inline' || contents;
    if (!inline || (!contents && ISOLATES.has(style.unicodeBidi))) {
      if (node === el) return false;
      // An element has one shadow root: the one the walk came up through,
      // closed or open, or its open one.
      return textAround(
        node,
        crossed?.host === node ? crossed : node.shadowRoot,
        view
      );
    }
    const slot: Element | null | undefined = (node as Partial<Element>)
      .assignedSlot;
    if (slot) {
      node = slot;
      continue;
    }
    const parent = node.parentNode;
    if (parent !== null && parent.nodeType === 11) {
      crossed = parent as ShadowRoot;
    }
    node = parentOf(node);
  }
  return false;
}

/**
 * Whether an unmasked split keeps inline spans, with no `inline-block` and
 * no wrappers but around a Myanmar stack across a soft hyphen (shyStacks;
 * §8.4): for text with a right-to-left character or an Arabic number, or a
 * cursive-joining script; for text where a span would end after a virama
 * before a letter or cut a grapheme; in an element whose direction is
 * `rtl`; and for an inline element, when the text or direction around it
 * would reorder it. An inline-block is neutral in bidi ordering and stops
 * shaping at its edge, so it would reverse right-to-left letters, words
 * and numbers, break the joining of cursive letters and break conjuncts,
 * which inline spans keep. Out of the document only `dir` attributes are
 * seen. `byText` is textKeepsInline's answer, which split() keeps with the
 * record; the tests of the element and its surroundings run on every call,
 * as an ancestor's direction or the text around an inline element can
 * change between renders while the element's own text stays the same, but
 * the text around is read again only when it may have changed
 * (textAround).
 */
function keepsInline(el: Element, byText: boolean): boolean {
  if (byText) return true;
  const view = el.ownerDocument.defaultView;
  const direction = view ? view.getComputedStyle(el).direction : '';
  // Out of the document, no computed style: the dir attributes.
  if (!view || !direction) return dirOf(el) === 'rtl';
  return direction === 'rtl' || aroundInline(el, view);
}

/**
 * Replaces a parent's children through a fragment: spread into
 * replaceChildren(), the 80,000 spans of a long text overflow the stack.
 */
function fill(parent: Element, children: readonly Node[]): void {
  const frag = parent.ownerDocument.createDocumentFragment();
  for (const c of children) frag.appendChild(c);
  parent.replaceChildren(frag);
}

/**
 * Myanmar's virama U+1039 and soft hyphens after it, before a character
 * that is not white space: a space or newline in the nowrap wrapper would
 * lose its break, or collapse under `pre-wrap` (Sol, Opus). U+FEFF, which
 * JavaScript's `\s` matches, is kept, as the stack joins across it.
 */
const SHY_STACK = /\u1039\u00AD+(?=[^\u00AD\s]|\uFEFF)/gu;

/**
 * The runs of inline spans, as the first and last index in `nodes`, that
 * hold a Myanmar stack across a soft hyphen with a span edge in it (§8.4).
 * The stack forms in inline spans, but Chromium sizes and breaks the line
 * as if it did not: at its max-content width, at 32px in Noto Sans
 * Myanmar, `ဒ္`, U+00AD and `ဓ` in inline spans are 30px wide in Chromium
 * 158, not 20, and wrap at the hyphen in 115, and `ဗုဒ္`, U+00AD and `ဓ`
 * wrap in both (Fable). In a `white-space: nowrap` span they are one line
 * at the unsplit width in both, and lines break as in inline spans but at
 * that hyphen. Other viramas do not join across a soft hyphen: Kannada,
 * Tamil, Devanagari, Khmer and Sinhala with a zero-width joiner are as wide
 * in inline spans as unsplit.
 */
function shyStacks(
  nodes: readonly Node[],
  text: string
): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let k = 0;
  let start = 0;
  /** The node with the character at offset `i`; offsets only grow. */
  const nodeAt = (i: number): number => {
    while (start + nodes[k]!.textContent!.length <= i) {
      start += nodes[k]!.textContent!.length;
      k++;
    }
    return k;
  };
  for (const m of text.matchAll(SHY_STACK)) {
    const a = nodeAt(m.index);
    const b = nodeAt(m.index + m[0].length);
    if (a === b) continue;
    const last = out.at(-1);
    if (last && a <= last[1]) last[1] = b;
    else out.push([a, b]);
  }
  return out;
}

/** Whether a split's elements are where split() put them. */
function intact(el: Element, rec: SplitRecord): boolean {
  const same = (parent: Node, children: readonly Node[]) =>
    parent.childNodes.length === children.length &&
    children.every((c, k) => parent.childNodes[k] === c);
  return (
    same(el, rec.nodes) && rec.containers.every((c) => same(c.el, c.children))
  );
}

/**
 * Splits an element's text into spans, one per grapheme or word; white space
 * stays text (a thin space, which does not collapse, is punctuation and gets
 * a span), and a word keeps the punctuation next to it, ending where
 * Chromium may break a line. The spans are `display: inline-block` inline,
 * so `x`, `y` and `rotate` move them with no stylesheet. By characters each
 * word's spans, and words joined by a no-break space, are wrapped in a
 * `white-space: nowrap` span (with a no-break space beside them, and by
 * words a span before a zero-width space), so lines break where the unsplit
 * text does (space-separated text; §8.4). A word never wraps: by words its
 * span is `white-space: nowrap` too. With `mask: true`, each span is wrapped
 * in a mask that clips it and is `display: inline-block`, in the span's
 * place, and the inner spans are returned; by words the mask, not the span,
 * is `white-space: nowrap`. Unmasked text with a right-to-left character,
 * an Arabic number or a cursive-joining script, text where a span would
 * end after a virama before a letter or cut a grapheme, text in an element
 * whose direction is `rtl`, and an inline element's text that the text
 * around it would reorder keep inline spans with no wrappers (but a
 * `white-space: nowrap` span around a Myanmar stack across a soft hyphen),
 * which keep its order, joining and conjuncts, and which `x`, `y` and
 * `rotate` do not move. Out of the document only `dir` attributes are
 * seen, so text whose direction comes from CSS is split once in the
 * document (§8.4).
 */
export function split(el: Element, options: SplitOptions = {}): HTMLElement[] {
  const by = options.by ?? 'chars';
  if (by !== 'chars' && by !== 'words') {
    throw new TempoError('state', `split: by must be 'chars' or 'words'`);
  }
  const className = classNameOf(
    options.className,
    'className',
    by === 'chars' ? 'char' : 'word'
  );
  const mask = maskOf(options);
  const text = el.textContent ?? '';
  const old = records.get(el);
  // The text's words, made once: by the text's tests or for the spans.
  let ws: Piece[] | undefined;
  const textWords = () => (ws ??= words(text));
  // The text's own triggers, from the record when the text and `by` are the
  // same; the element's are tested again in keepsInline.
  const byText = mask
    ? undefined
    : old && old.byText !== undefined && old.text === text && old.by === by
      ? old.byText
      : textKeepsInline(text, by, textWords);
  const inline = byText !== undefined && keepsInline(el, byText);
  const ours = new Set<Node>(old ? old.tops : []);
  for (const child of Array.from(el.children)) {
    if (!ours.has(child)) {
      throw new TempoError(
        'state',
        'split: the element has element children; split text only'
      );
    }
  }
  const same =
    old &&
    old.by === by &&
    old.className === className &&
    old.mask?.className === mask?.className &&
    old.mask?.margin === mask?.margin &&
    old.inline === inline &&
    old.text === text;
  if (same) {
    // The same text: the recorded spans, masks and wrappers, put back if a
    // render replaced any of them, so animations bound to them keep their
    // targets (§5.6).
    if (!intact(el, old)) {
      quietly(el, text, () => {
        for (const c of old.containers) fill(c.el, c.children);
        fill(el, old.nodes);
      });
    }
    return old.spans;
  }
  const doc = el.ownerDocument;
  const spans: HTMLElement[] = [];
  const tops: HTMLElement[] = [];
  const nodes: Node[] = [];
  const containers: Container[] = [];
  /** A span for `piece`, in its mask when masked; returns the outer one. */
  const make = (piece: string): HTMLElement => {
    const span = doc.createElement('span');
    span.className = className;
    span.textContent = piece;
    spans.push(span);
    if (inline) return span;
    // Inline, a span would not move by a percentage of its own height, and
    // x, y and rotate would not move it at all.
    span.style.setProperty('display', 'inline-block');
    if (!mask) {
      // A word does not wrap inside, as its mask does not when masked: a
      // word wider than the line overflows it on one line (§8.4).
      if (by === 'words') span.style.setProperty('white-space', 'nowrap');
      return span;
    }
    const m = doc.createElement('span');
    m.className = mask.className;
    m.style.setProperty('display', 'inline-block');
    m.style.setProperty('overflow', 'clip');
    m.style.setProperty('overflow-clip-margin', mask.margin);
    // A word's mask does not wrap inside either, as a word wrapper by
    // characters does not: a word wider than the line overflows it on one
    // line, so the mask stays one line tall (§8.4).
    if (by === 'words') m.style.setProperty('white-space', 'nowrap');
    m.append(span);
    masks.set(span, m);
    containers.push({ el: m, children: [span] });
    return m;
  };
  const push = (top: HTMLElement) => {
    tops.push(top);
    nodes.push(top);
  };
  const pieces = inline ? textWords() : edgeJoins(textWords());
  /**
   * What a joiner does: joins the words on both sides, or goes with the
   * word after it or before it (not with inline spans), or stays text. A
   * line breaks after a thin space, also before a no-break space.
   */
  const role = (j: number): 'inside' | 'lead' | 'trail' | 'text' => {
    const before = pieces[j - 1]?.kind === 'word' ? pieces[j - 1]! : null;
    const after = pieces[j + 1]?.kind === 'word';
    const joined = before !== null && !BA_SPACE.test(before.text.at(-1)!);
    if (joined && after) return 'inside';
    if (inline) return 'text';
    if (after) return 'lead';
    return joined ? 'trail' : 'text';
  };
  for (let k = 0; k < pieces.length; k++) {
    if (pieces[k]!.kind !== 'word') {
      // A no-break space before a word, after white space, a thin space or
      // at the start, goes with the word (below).
      if (pieces[k]!.kind !== 'join' || role(k) === 'text') {
        nodes.push(doc.createTextNode(pieces[k]!.text));
      }
      continue;
    }
    // A group: words joined by no-break spaces or joiners, and a no-break
    // space next to it that joins no other word.
    const group = [pieces[k]!];
    if (pieces[k - 1]?.kind === 'join' && role(k - 1) === 'lead') {
      group.unshift(pieces[k - 1]!);
    }
    while (pieces[k + 1]?.kind === 'join' && role(k + 1) === 'inside') {
      group.push(pieces[k + 1]!, pieces[k + 2]!);
      k += 2;
    }
    if (pieces[k + 1]?.kind === 'join' && role(k + 1) === 'trail') {
      group.push(pieces[++k]!);
    }
    /** The group's spans or masks, and its joiners as text. */
    const parts = (): Node[] => {
      const out: Node[] = [];
      for (const p of group) {
        if (p.kind !== 'word') {
          out.push(doc.createTextNode(p.text));
          continue;
        }
        for (const piece of by === 'words' ? [p.text] : graphemes(p.text)) {
          out.push(make(piece));
        }
      }
      return out;
    };
    if (inline) {
      // Inline spans with a no-break space between them do not wrap there.
      for (const n of parts()) {
        nodes.push(n);
        if (n.nodeType === 1) tops.push(n as HTMLElement);
      }
    } else if (
      by === 'words' &&
      group.length === 1 &&
      !pieces[k + 1]?.text.startsWith('\u200B')
    ) {
      push(make(group[0]!.text));
    } else {
      // A span or its mask is an atomic inline, which a line may break
      // around, even before a no-break space or a zero-width space: by
      // characters a word's spans, and a group with its no-break spaces, go
      // in a span that does not wrap, and by words a span before a
      // zero-width space.
      const wrap = doc.createElement('span');
      wrap.style.setProperty('white-space', 'nowrap');
      const children = parts();
      fill(wrap, children);
      containers.push({ el: wrap, children });
      push(wrap);
    }
  }
  if (inline && text.includes('\u1039\u00AD')) {
    for (const [a, b] of shyStacks(nodes, text).reverse()) {
      const wrap = doc.createElement('span');
      wrap.style.setProperty('white-space', 'nowrap');
      const children = nodes.splice(a, b - a + 1, wrap);
      fill(wrap, children);
      containers.push({ el: wrap, children });
    }
    tops.length = 0;
    for (const n of nodes) if (n.nodeType === 1) tops.push(n as HTMLElement);
  }
  quietly(el, text, () => fill(el, nodes));
  records.set(el, {
    by,
    className,
    mask,
    inline,
    byText,
    text,
    spans,
    tops,
    nodes,
    containers,
  });
  return spans;
}

/**
 * Groups spans into lines by layout (§8.4): a span starts a new line when its
 * `offsetTop` is at or below the previous span's `offsetTop` plus half its
 * `offsetHeight`. A span `split()` wrapped in a mask is measured by its mask,
 * which tempo never transforms. Transforms do not move `offsetTop`, so a
 * running entrance does not change the grouping. It reads layout, so it
 * belongs in `render()` or a hook, and depends on the renderer's fonts.
 */
export function lines(spans: readonly HTMLElement[]): HTMLElement[][] {
  const out: HTMLElement[][] = [];
  let parent: Element | null = null;
  let prev: { top: number; height: number } | null = null;
  for (const span of spans) {
    const wrapper = masks.get(span);
    const box = wrapper && span.parentNode === wrapper ? wrapper : span;
    const offsetParent = box.offsetParent;
    if (offsetParent === null) {
      throw new TempoError(
        'state',
        'lines: a span has no offset parent: it is position: fixed, display: none (or inside such an element), or not in the document'
      );
    }
    if (parent !== null && offsetParent !== parent) {
      throw new TempoError(
        'state',
        'lines: the spans must share an offset parent, as the children of one block do'
      );
    }
    parent = offsetParent;
    const top = box.offsetTop;
    if (prev === null || top >= prev.top + prev.height / 2) out.push([span]);
    else out[out.length - 1]!.push(span);
    prev = { top, height: box.offsetHeight };
  }
  return out;
}
