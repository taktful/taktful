import {
  COLOR_FUNCTIONS,
  asciiLower,
  isNamedColor,
  mixOklab,
  mixSrgb,
  oklabToRgb,
  parseColor,
  rgbToOklab,
  type Oklab,
  type Rgba,
} from './color.ts';
import {
  parsePathData,
  PATH_NUMBER_MAX,
  type PathCommand,
} from './shader-path.ts';

/**
 * A parsed value (§5.3.3). `text` is the value as it was given, written as
 * is at the endpoints of a track ("endpoints are written as given").
 */
export type Value =
  | NumberValue
  | LengthValue
  | AngleValue
  | ColorValue
  | StructValue
  | DiscreteValue
  | PathValue;

/**
 * How many decimals the numbers of a value are written with (§5.3.1): the
 * `precision` of the track that gave it, or `DEFAULT_PRECISION` when it has
 * none. Text a value keeps as given is written as is.
 */
interface Precise {
  readonly precision?: number;
}

/**
 * A value that can lie outside the range a track's ends span: from eased
 * progress outside [0, 1], from such a value (a capture, an end), an `add`
 * sum, or a `calc()` end or baseline. A CSS property the page refuses it
 * for gets it in the first form of the write chain the page accepts
 * (§5.3.4).
 */
interface MaybeBeyond extends Precise {
  readonly beyond?: true;
  /**
   * The last step of the write chain: the nearer end of its track at the
   * progress it was taken at (for an `add` sum, the value below it), which
   * depends only on the time.
   */
  readonly fallback?: Value;
}

export interface NumberValue extends MaybeBeyond {
  readonly type: 'number';
  readonly n: number;
  readonly text?: string;
  /** For `text` counters: how the number is written. */
  readonly format?: (n: number) => unknown;
}

/**
 * A sum of per-unit terms; `{}` is a unitless zero. `terms` is keyed by the
 * author's unit, so `Object.prototype` is not in its chain (every record
 * built here is a `Terms`): a unit named `constructor`, or a key added to
 * `Object.prototype`, is not read or written as a term.
 */
export interface LengthValue extends MaybeBeyond {
  readonly type: 'length';
  readonly terms: Readonly<Record<string, number>>;
  readonly text?: string;
}

export interface AngleValue extends MaybeBeyond {
  readonly type: 'angle';
  readonly deg: number;
  readonly text?: string;
}

export interface ColorValue extends Precise {
  readonly type: 'color';
  readonly c: Rgba;
  /** The OKLab coordinates of a mixed colour, written as `oklab()`. */
  readonly oklab?: Oklab;
  readonly text?: string;
  /** Interpolate in sRGB instead of OKLab, and write `rgb()`. */
  readonly srgb?: boolean;
  /**
   * With `srgb`, a mixed colour: red, green and blue are written as whole
   * numbers, the alpha with the precision (§4.3).
   */
  readonly wholeChannels?: true;
  /**
   * With `wholeChannels`, the alpha is written as a whole number of 255ths
   * instead (§4.3).
   */
  readonly byteAlpha?: true;
}

export type Token =
  | {
      readonly k: 'num';
      readonly n: number;
      readonly unit: string;
      /** A path arc's large-arc or sweep flag: 0 or 1, never between. */
      readonly flag?: true;
      /**
       * A number in path data (§5.3.3), which matches only another: `M0,0`
       * is path data and `M0 1px`, `M0 1e39` and `M0 8.` are not, and their
       * tokens are otherwise alike. A value between path data's ends keeps
       * it (`mix`). An own key only: a token is a plain object.
       */
      readonly path?: true;
      /**
       * Read right after a name character or an escape, outside path
       * data, by a leading `.` or `+`, which ends the name in CSS
       * (`inset.5px` is `inset` and `.5px`, `col2a.5fr` is `col2a` and
       * `.5fr`, `1em.5` is `1em` and `.5`). It is always written apart
       * from a word or a number before it, as tempo writes a number with
       * a digit, `-` or `calc(` first, which would continue the name
       * (§5.3.3).
       */
      readonly glued?: true;
    }
  | { readonly k: 'color'; readonly c: Rgba; readonly text?: string }
  | {
      readonly k: 'str';
      readonly s: string;
      /**
       * What a `url()`, quoted string or comment token matches by: the URL
       * it names, the string it holds, however it is spelt, or one key for
       * every comment, which CSS ignores (`COMMENT`, §5.3.3). Absent for
       * other tokens, and for one whose key is its spelling, which match
       * by `s`.
       */
      readonly key?: string;
      /**
       * A colour function with a comment in it, one opaque token that
       * matches only the same text (§5.3.3). A value holding one is
       * structured, not discrete, so two that differ are a bind error, not
       * a switch, as on main, where the comment and the numbers were
       * tokens.
       */
      readonly commented?: true;
    };

export interface StructValue extends MaybeBeyond {
  readonly type: 'struct';
  readonly tokens: readonly Token[];
  readonly text?: string;
}

export interface DiscreteValue extends Precise {
  readonly type: 'discrete';
  readonly v: string | number | boolean;
  readonly text?: string;
  /** `absent` (`ABSENT_VALUE`): the declaration or attribute is removed. */
  readonly absent?: true;
}

/**
 * `absent` as a set's value (§4.3, issue 1, item 75): the writer removes
 * the declaration or attribute while it wins. Told by `isAbsent`, which a
 * copy with its precision still passes.
 */
export const ABSENT_VALUE: DiscreteValue = Object.freeze({
  type: 'discrete',
  v: '',
  text: '',
  absent: true,
});

/** Whether a value, or a sample, is `absent` (`ABSENT_VALUE`). */
export function isAbsent(v: unknown): v is DiscreteValue {
  return (
    typeof v === 'object' &&
    v !== null &&
    (v as DiscreteValue).type === 'discrete' &&
    (v as DiscreteValue).absent === true
  );
}

/** One subpath of a morph's value: absolute cubics `x0 y0 … x3 y3`. */
export interface HeldSubpath {
  readonly segs: readonly (readonly number[])[];
  /** Written with `Z`: both partners end in `Z`. */
  readonly z: boolean;
  /** Closed: both partners were (§5.12, step 1). */
  readonly closed: boolean;
}

/**
 * A morph's value between its ends (§5.12): the paired numbers at that
 * progress, unrounded, in the written structure, with each subpath's `Z` and
 * closure. A capture of it is taken as already normalised. Written with its
 * precision's decimals, inside `path()` on CSS, with the `to` value's fill rule and
 * geometry box. Never outside its range for §5.3.4.
 */
export interface PathValue extends Precise {
  readonly type: 'path';
  readonly subpaths: readonly HeldSubpath[];
  /** On CSS: the `path()` around the data; null for path data alone. */
  readonly css: PathCss | null;
  readonly text?: string;
}

/** How a morph's value is written on CSS: `path(rule, "…")` and its box. */
export interface PathCss {
  /** The fill rule written in `path()`, or null for none. */
  readonly rule: string | null;
  /** The geometry box written, or null for none. */
  readonly box: string | null;
  /** The box is written before `path()`. */
  readonly boxFirst: boolean;
}

/**
 * A morph's value as path data: `M`, then one `C` per segment, `Z` (§5.12),
 * its numbers written with `p` decimals.
 */
export function formatPathData(
  subpaths: readonly HeldSubpath[],
  p = DEFAULT_PRECISION
): string {
  let s = '';
  const w = (n: number) => fmt(n, p);
  for (const sp of subpaths) {
    const f = sp.segs[0]!;
    s += `M${w(f[0]!)} ${w(f[1]!)}`;
    for (const c of sp.segs) {
      s += `C${w(c[2]!)} ${w(c[3]!)} ${w(c[4]!)} ${w(c[5]!)} ${w(c[6]!)} ${w(c[7]!)}`;
    }
    if (sp.z) s += 'Z';
  }
  return s;
}

function formatPath(v: PathValue, p = precisionOf(v)): string {
  const data = formatPathData(v.subpaths, p);
  const css = v.css;
  if (!css) return data;
  const fn = `path(${css.rule ? `${css.rule}, ` : ''}"${data}")`;
  if (!css.box) return fn;
  return css.boxFirst ? `${css.box} ${fn}` : `${fn} ${css.box}`;
}

const ANGLE_UNITS: Record<string, number> = {
  deg: 1,
  rad: 180 / Math.PI,
  grad: 0.9,
  turn: 360,
};

/** CSS Values 4's length units, lower case (`Q` is `q`). */
const LENGTH_UNITS = new Set(
  (
    'px cm mm q in pt pc em rem ex rex cap rcap ch rch ic ric lh rlh ' +
    'vw svw lvw dvw vh svh lvh dvh vi svi lvi dvi vb svb lvb dvb ' +
    'vmin svmin lvmin dvmin vmax svmax lvmax dvmax'
  ).split(' ')
);

/**
 * A value map's `unit` (§4.3): `'%'` or a CSS length or angle unit, matched
 * ASCII case-insensitively and given back in lower case; null for anything
 * else.
 */
export function mapUnit(unit: unknown): string | null {
  if (typeof unit !== 'string') return null;
  const u = unit.replace(/[A-Z]/g, (c) => c.toLowerCase());
  return u === '%' || LENGTH_UNITS.has(u) || isAngleUnit(u) ? u : null;
}

/** Whether a value map's unit (lower case) is an angle unit. */
export function isAngleUnit(unit: string): boolean {
  return Object.hasOwn(ANGLE_UNITS, unit);
}

/**
 * What a value map's number is written as (§4.3): a bare number when
 * `unit` is null, else the number as the writer writes one followed by the
 * unit (`12.5%`), with `precision` decimals, its track's. An angle keeps its
 * degrees for interpolation after it.
 */
export function mappedValue(
  n: number,
  unit: string | null,
  precision?: number
): Value {
  const v = mappedText(n, unit, precision);
  return precision === undefined ? v : { ...v, precision };
}

function mappedText(
  n: number,
  unit: string | null,
  precision: number | undefined
): Value {
  if (unit === null) return num(n);
  const text = `${fmt(n, precision)}${unit}`;
  if (isAngleUnit(unit)) return angle(n * ANGLE_UNITS[unit]!, text);
  return unitLength(unit, n, text);
}

/**
 * The index after the white space and comments at `at` in `s`, where CSS
 * allows either between tokens (CSS Syntax 3, §4.3.2). White space is CSS's
 * (`CSS_SPACE`), not `\s`: Chromium 158 and Chrome 115 refuse a `path()`
 * with a U+00A0 or U+000B between its `(` and its string. A comment left
 * open runs to the value's end, as CSS closes it there. Each character is
 * passed once.
 */
function gapEnd(s: string, at: number): number {
  let i = at;
  for (;;) {
    if (CSS_SPACE.test(s[i] ?? '')) i++;
    else if (s[i] === '/' && s[i + 1] === '*') {
      const close = s.indexOf('*/', i + 2);
      if (close === -1) return s.length;
      i = close + 2;
    } else return i;
  }
}

/** A `path()` function's fill rule. */
const FILL_RULE_RE = /nonzero|evenodd/iy;

/**
 * Where a `path()` function whose `(` is at `at` in `s` has its string and
 * its close, as CSS reads it: white space and comments (`gapEnd`) around a
 * fill rule and its comma, the string, then its `)`, or the value's end,
 * where CSS closes the function. `[open, close, end]`: the string's quotes
 * and where the function ends, its `)` or `s.length`. Null for another
 * shape. One pass over the function.
 */
function pathArgs(
  s: string,
  at: number
): readonly [number, number, number] | null {
  let i = gapEnd(s, at + 1);
  FILL_RULE_RE.lastIndex = i;
  if (FILL_RULE_RE.test(s)) {
    const comma = gapEnd(s, FILL_RULE_RE.lastIndex);
    if (s[comma] === ',') i = gapEnd(s, comma + 1);
  }
  const quote = s[i];
  if (quote !== '"' && quote !== "'") return null;
  const close = stringEnd(s, i) - 1;
  if (close === i || s[close] !== quote) return null;
  const end = gapEnd(s, close + 1);
  return end === s.length || s[end] === ')' ? [i, close, end] : null;
}

/**
 * What a `path()` string holds, `[open, close)` in `s` without its quotes:
 * as written, or with a backslash in it read as CSS reads a string (CSS
 * Syntax 3, §3.3, §4.3.5 to §4.3.7), escapes read and a backslash and the
 * newline after it dropped, so `path("\4d 0 0L10 10")` holds
 * `M 0 0L10 10`, as Chromium reads it. Null for one CSS does not close
 * there: a raw newline (LF, CR or FF) in it, where CSS ends a string, with
 * no backslash before it.
 */
function pathString(s: string, open: number, close: number): string | null {
  const body = s.slice(open + 1, close);
  if (!/[\\\n\r\f]/.test(body)) return body;
  const text = preprocess(s.slice(open, close + 1));
  const r = readString(text, 0);
  return r && r[1] === text.length ? r[0] : null;
}

/** The path-data test takes a signed arc radius, as Chromium draws it. */
const SIGNED = { signedRadii: true } as const;

/**
 * Path data in a value: `[start, end)` in it, its commands as parsed, and
 * which top-level `path()` holds it, counted from 0 over every one written
 * (0 for a whole value).
 */
type PathRange = readonly [number, number, readonly PathCommand[], number];

/**
 * Where a value holds path data (§5.3.3), as ranges of `s`: the whole value
 * when it parses completely as SVG path data, else the string of each
 * `path()` function at the value's top level (outside quotes and outside
 * other functions' arguments) whose string parses so. Nothing else is path
 * data, whatever it starts with. With `written`, every top-level `path()`
 * instead, its string parsed or not (no commands where it does not parse).
 */
function pathDataRanges(s: string, written = false): PathRange[] {
  if (!written && /^[Mm]/.test(s)) {
    const whole = parsePathData(s, SIGNED);
    if (whole) return [[0, s.length, whole, 0]];
  }
  const out: PathRange[] = [];
  if (!/path\(/i.test(s)) return out;
  let depth = 0;
  let quote = '';
  let nth = 0;
  // The `(` after the last function name read, and that name.
  let named = -1;
  let name = '';
  // One pass: a word is read whole, as `tokenize` reads one, and its name
  // kept for a `(` right after it (`functionName`); a comment is skipped
  // whole (a quote or a parenthesis in it is not syntax), one left open
  // ends the scan, and a `path()` read by `pathArgs` is resumed at its
  // `)`, so no character is passed twice by the scan, nor more than twice
  // in all.
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
      continue;
    }
    const word = identEnd(s, i);
    if (word > i) {
      const f = functionName(s, i, word);
      if (f !== null) [named, name] = [word, f];
      i = word - 1;
    } else if (ch === '\\') i++;
    else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '/' && s[i + 1] === '*') {
      const close = s.indexOf('*/', i + 2);
      if (close === -1) break;
      i = close + 1;
    } else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === '(' && named === i && name === 'url') {
      // A `url()` is one token, as `tokenize` reads it: a `/*` in
      // `url(a/*)` is part of the URL, no comment.
      i = functionEnd(s, i, false) - 1;
    } else if (ch === '(') {
      depth++;
      if (depth === 1 && named === i && name === 'path') {
        const args = pathArgs(s, i);
        const data = args && pathString(s, args[0], args[1]);
        const commands = data !== null && parsePathData(data, SIGNED);
        if (args && commands) out.push([args[0] + 1, args[1], commands, nth]);
        else if (written) out.push([i + 1, i + 1, [], nth]);
        nth++;
        if (args) i = args[2] - 1;
      }
    }
  }
  return out;
}

/**
 * The command a path data segment draws (§5.3.3): its letter, with an
 * implicit repeat written out as Chromium writes it (a group after `M`'s
 * first is `L`, after `m`'s `l`, any other repeats its command), and `z` as
 * `Z`, the same command, which Chromium writes so.
 */
function segmentCommand({ cmd, repeat }: PathCommand): string {
  if (cmd === 'z') return 'Z';
  if (!repeat) return cmd;
  return cmd === 'M' ? 'L' : cmd === 'm' ? 'l' : cmd;
}

/** The single space between two numbers of a path data segment. */
const PATH_SPACE: Token = { k: 'str', s: ' ' };

/**
 * Path data's tokens, however it is spelt (§5.3.3): each segment's command
 * as a word (`segmentCommand`), then its numbers with a single space
 * between them, an arc's large-arc and sweep flags marked. So two spellings
 * of one structure have the same tokens, separators, commas, compact
 * decimals and signs aside, and the values between them are written in one
 * form, a morph's: `M0 0L10 10`.
 */
function pushPathTokens(out: Token[], commands: readonly PathCommand[]): void {
  for (const c of commands) {
    out.push({ k: 'str', s: segmentCommand(c) });
    const arc = c.cmd === 'a' || c.cmd === 'A';
    c.args.forEach((n, k) => {
      if (k > 0) out.push(PATH_SPACE);
      out.push(
        arc && (k === 3 || k === 4)
          ? { k: 'num', n, unit: '', flag: true, path: true }
          : { k: 'num', n, unit: '', path: true }
      );
    });
  }
}

/**
 * A number and its unit. A point is part of a number only with a digit
 * after it, as in CSS (CSS Syntax 3, §4.3.12): `1.gray50` is `1`, a `.`
 * and the word `gray50`, and `1.e3px` is `1`, a `.` and `e3px`, not 1000px.
 * The digits are `\d+(?:\.\d+)?`, not `\d*\.?\d+`: a run of digits matches
 * only one way, so a failed match backtracks over it once, where a split of
 * a run of n digits n ways took quadratic time on a long run followed by
 * anything else (32,000 digits and `!`: 4.9 s). The unit is letters or a
 * `%` alone: a percentage ends at its `%` (CSS Syntax 3, §4.3.3), so
 * `20%gray50` is `20%` and the word `gray50`.
 */
const NUMBER_RE = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?)(%|[a-z]*)$/i;

/** A CSS name character (CSS Syntax 3, §4.2): a letter, digit, `-`, `_`. */
const NAME_ASCII_RE = /[\w-]/;

/** Whether `s[at]` is preceded by an odd run of backslashes: escaped. */
function escaped(s: string, at: number): boolean {
  let j = at - 1;
  while (j >= 0 && s.charCodeAt(j) === 0x5c) j--;
  return (at - 1 - j) % 2 === 1;
}

/**
 * Whether the text before `at` in `s` ends with a CSS name character or a
 * valid escape, so that a name character at `at` would continue an ident
 * (or a unit, or a hash) that started before it: a letter, digit, `-`,
 * `_` or non-ASCII character; an escaped character (`\.`), an escaped
 * space (`\ `) included; or a hex escape and the one whitespace it takes
 * (`\31 `).
 */
function nameBefore(s: string, at: number): boolean {
  const c = s.charCodeAt(at - 1);
  if (Number.isNaN(c)) return false;
  if (c >= 0x80 || NAME_ASCII_RE.test(s[at - 1]!)) return true;
  if (c === 0x0a || c === 0x0c || c === 0x0d || c === 0x20 || c === 0x09) {
    // A hex escape takes one whitespace after it, CRLF as one.
    let j = at - 1;
    if (c === 0x0a && s.charCodeAt(j - 1) === 0x0d) j--;
    let k = j - 1;
    while (k >= 0 && j - k <= 7 && /[0-9a-f]/i.test(s[k]!)) k--;
    if (j - k >= 2 && j - k <= 7 && s[k] === '\\' && !escaped(s, k)) {
      return true;
    }
    // An escaped space or tab is a name character (`a\ red`; Sol). A
    // newline cannot be escaped.
    return (
      (c === 0x20 || c === 0x09) &&
      s.charCodeAt(at - 2) === 0x5c &&
      !escaped(s, at - 2)
    );
  }
  // Any other character but a newline, escaped.
  return s.charCodeAt(at - 2) === 0x5c && !escaped(s, at - 2);
}

/**
 * Whether a word that starts at `at` in `s` starts there, as `tokenize`
 * reads one: no name character or escape before it continues an ident
 * that started earlier (`nameBefore`), no backslash before it escapes its
 * first letter, and no `#` or `@` before it makes it a hash or an
 * at-keyword (CSS Syntax 3, §4.3.1): a name's first letter after an
 * unescaped `#` or `@` always continues one, so `#url(` and `@path(` open
 * plain blocks, not functions.
 */
function wordStart(s: string, at: number): boolean {
  if (nameBefore(s, at)) return false;
  const c = s[at - 1];
  return !((c === '\\' || c === '#' || c === '@') && !escaped(s, at - 1));
}

/**
 * The name of the function whose name is the word `[at, end)` in `s`, as
 * `tokenize` reads a word (`identEnd`), in ASCII lower case; null if no
 * `(` follows it or it does not start a word (`wordStart`: `#abcurl(` is a
 * hash, and `#url(` and `@path(` are a hash and an at-keyword). `url` and
 * `src` are known with escapes read (`\75 rl(` and `\url(` are `url(`),
 * any other name as written (`\70 ath(` is no `path(`). A word is read
 * whole, so `éurl(`, `xurl(` and `a\ url(` name other functions, which CSS
 * reads as ordinary ones whose arguments are not at the top level.
 * `tokenize`'s `url()` and `src()`, and the `url()` and `path()` of
 * `pathDataRanges`' scan and of `opaqueSpans`, all use this one rule.
 */
function functionName(s: string, at: number, end: number): string | null {
  if (s[end] !== '(' || !wordStart(s, at)) return null;
  const w = s.slice(at, end);
  const read = asciiLower(identName(w));
  return URL_FUNCTIONS.has(read) ? read : asciiLower(w);
}

/** A name-start code point (CSS Syntax 3, §4.2): a letter, `_`, non-ASCII. */
function nameStart(s: string, at: number): boolean {
  const c = s.charCodeAt(at);
  return (
    c >= 0x80 ||
    c === 0x5f ||
    (c >= 0x41 && c <= 0x5a) ||
    (c >= 0x61 && c <= 0x7a)
  );
}

/** Whether `s[at]` and the character after it are a valid escape. */
function validEscape(s: string, at: number): boolean {
  return s.charCodeAt(at) === 0x5c && !/[\n\r\f]/.test(s[at + 1] ?? '');
}

/**
 * The index after the ident that starts at `at` in `s`, or -1 if none
 * does, as CSS reads one (CSS Syntax 3, §4.3.9, §4.3.11; escapes §4.3.7,
 * §4.3.8): a name-start code point, a valid escape, or a `-` followed by
 * either or by another `-`; then name code points (letters, digits, `-`,
 * `_`, non-ASCII) and valid escapes, a hex escape with the one whitespace
 * it takes (CRLF as one). So digits after a name are part of it: `gray50`,
 * `--size-00`, `tan1e3` and `x2` in `x2.5px` are idents, and `-5`, `.5`
 * and `+1` start no ident. One pass over the ident.
 */
export function identEnd(s: string, at: number): number {
  let i = at;
  if (s[i] === '-') {
    if (!(s[i + 1] === '-' || nameStart(s, i + 1) || validEscape(s, i + 1)))
      return -1;
    i++;
  } else if (!nameStart(s, i) && !validEscape(s, i)) return -1;
  while (i < s.length) {
    if (s.charCodeAt(i) === 0x5c) {
      if (!validEscape(s, i)) break;
      i++;
      const first = i;
      while (i - first < 6 && i < s.length && HEX_DIGIT.test(s[i]!)) i++;
      if (i === first) {
        // Any other character, a surrogate pair as one.
        i += s.codePointAt(i)! > 0xffff ? 2 : 1;
      } else if (s[i] === '\r' && s[i + 1] === '\n') i += 2;
      else if (CSS_SPACE.test(s[i] ?? '')) i++;
    } else if (NAME_ASCII_RE.test(s[i]!) || s.charCodeAt(i) >= 0x80) i++;
    else break;
  }
  // An escape at the very end reads as U+FFFD; `\` alone is past the end.
  return Math.min(i, s.length);
}

/**
 * An ident's name as CSS reads it, its escapes read (CSS Syntax 3,
 * §4.3.7, §4.3.11): `\url` and `\75 rl` are `url`, `r\65 d` is `red`.
 * An escape at the end is U+FFFD.
 */
function identName(w: string): string {
  if (!w.includes('\\')) return w;
  const s = preprocess(w);
  let out = '';
  for (let i = 0; i < s.length;) {
    if (s[i] !== '\\') out += s[i++];
    else if (i + 1 < s.length) {
      const [c, next] = readEscape(s, i);
      out += c;
      i = next;
    } else {
      out += '\ufffd';
      i++;
    }
  }
  return out;
}

/** A number and its unit at the start of a string, as in `NUMBER_RE`. */
const NUMBER_START_RE =
  /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?(?:%|[a-z]*)/i;

/**
 * How many decimals tempo writes a number with where its track gives no
 * `precision` (§5.3.1).
 */
export const DEFAULT_PRECISION = 4;

/** The most decimals a `precision` takes (§4.3). */
export const MAX_PRECISION = 10;

/**
 * The decimals an alpha written in 255ths takes (`channels: '8-bit'`,
 * §4.3): with 4, Chromium 158 draws some 255ths in a gradient a step apart
 * from Chrome 115; with 6, none.
 */
const BYTE_ALPHA_DECIMALS = 6;

const SCALES = Array.from({ length: MAX_PRECISION + 1 }, (_, i) => 10 ** i);

/**
 * Formats a number for CSS: rounded to `p` decimals (`DEFAULT_PRECISION`
 * unless given), no `-0`, no trailing zeros. A number too large to scale
 * has no decimals to round and is written as it is.
 */
export function fmt(n: number, p = DEFAULT_PRECISION): string {
  const k = SCALES[p] ?? 10 ** p;
  const x = n * k;
  const r = Number.isFinite(x) ? Math.round(x) / k : n;
  if (Object.is(r, -0) || r === 0) return '0';
  return String(r);
}

/** The decimals a value's numbers are written with (§5.3.1). */
export function precisionOf(v: Value): number {
  return v.precision ?? DEFAULT_PRECISION;
}

/**
 * `v` written with `p` decimals, its track's `precision` (undefined for
 * the default): `v` itself when it already is, else a copy.
 */
export function withPrecision<V extends Value>(v: V, p: number | undefined): V {
  if (v.precision === p) return v;
  if (p === undefined) {
    const { precision: _, ...rest } = v;
    return rest as V;
  }
  return { ...v, precision: p };
}

export function num(n: number, text?: string): NumberValue {
  return text === undefined
    ? { type: 'number', n }
    : { type: 'number', n, text };
}

/**
 * A record of terms. Its prototype is empty and frozen and has none, so
 * `Object.prototype` is not in the chain: a unit is never an inherited key,
 * and writing one never meets an inherited setter or read-only key. Unlike
 * an `Object.create(null)` record, which V8 keeps as a slow dictionary, a
 * `Terms` is a fast object, as a plain record is.
 */
const Terms = function Terms() {} as unknown as new () => Record<
  string,
  number
>;
Terms.prototype = Object.freeze(Object.create(null) as object);

/**
 * `terms`' own enumerable entries in a new `Terms`, in their order.
 * `Object.assign` copies own enumerable keys only and makes no entries
 * array (Sol: an `Object.entries` loop made length addition 37–45%
 * slower); its writes meet no inherited setter, as `Object.prototype` is not
 * in a `Terms`' chain.
 */
function ownTerms(
  terms: Readonly<Record<string, number>>
): Record<string, number> {
  return Object.assign(new Terms(), terms);
}

export function length(
  terms: Readonly<Record<string, number>>,
  text?: string
): LengthValue {
  return ofTerms(terms instanceof Terms ? terms : ownTerms(terms), text);
}

/** A length of `terms`, which is a `Terms`. */
function ofTerms(
  terms: Readonly<Record<string, number>>,
  text?: string
): LengthValue {
  return text === undefined
    ? { type: 'length', terms }
    : { type: 'length', terms, text };
}

/** A length of one term, `n` of `unit`. */
function unitLength(unit: string, n: number, text?: string): LengthValue {
  const terms = new Terms();
  terms[unit] = n;
  return ofTerms(terms, text);
}

export function px(n: number): LengthValue {
  return unitLength('px', n);
}

export function angle(deg: number, text?: string): AngleValue {
  return text === undefined
    ? { type: 'angle', deg }
    : { type: 'angle', deg, text };
}

export function discrete(v: string | number | boolean): DiscreteValue {
  return { type: 'discrete', v };
}

/** Parses one number with an optional unit, e.g. `10px`, `-0.5turn`. */
function parseUnitNumber(s: string): Value | null {
  const m = NUMBER_RE.exec(s);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2]!.toLowerCase();
  if (unit === '') return num(n, s);
  if (Object.hasOwn(ANGLE_UNITS, unit)) return angle(n * ANGLE_UNITS[unit]!, s);
  return unitLength(unit, n, s);
}

/**
 * Parses `calc(a + b - c)` where every term is a number with a unit. The
 * page accepts it out of the property's range, so it is marked beyond: the
 * values taken from it are written as such values are (§5.3.4).
 */
function parseCalcSum(s: string): LengthValue | null {
  const m = /^calc\((.*)\)$/is.exec(s);
  if (!m) return null;
  const parts = m[1]!.trim().split(/\s+/);
  const terms = new Terms();
  let sign = 1;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    if (i % 2 === 1) {
      if (p === '+') sign = 1;
      else if (p === '-') sign = -1;
      else return null;
      continue;
    }
    const v = NUMBER_RE.exec(p);
    if (!v) return null;
    const unit = v[2]!.toLowerCase();
    if (unit === '' || Object.hasOwn(ANGLE_UNITS, unit)) return null;
    terms[unit] = (terms[unit] ?? 0) + sign * Number(v[1]);
  }
  if (parts.length % 2 === 0) return null;
  return { type: 'length', terms, text: s, beyond: true };
}

/**
 * The key every comment token matches by (§5.3.3): CSS ignores a comment,
 * so one matches any other, and a value between the ends writes the
 * start's as spelt.
 */
const COMMENT = '/**/';

/** Functions whose argument is a URL: each is one opaque token (§5.3.3). */
const URL_FUNCTIONS = new Set(['url', 'src']);

/** The index after the string whose quote is at `at`, escapes skipped. */
function stringEnd(s: string, at: number): number {
  const q = s[at];
  for (let i = at + 1; i < s.length; i++) {
    if (s[i] === '\\') i++;
    else if (s[i] === q) return i + 1;
  }
  return s.length;
}

/** CSS whitespace (CSS Syntax 3, §4.2): not `\s`, which takes U+00A0. */
const CSS_SPACE = /[ \t\n\r\f]/;

/** A code point a URL may not hold unescaped (CSS Syntax 3, §4.2). */
const NON_PRINTABLE = /[\0-\x08\x0b\x0e-\x1f\x7f]/;

const HEX_DIGIT = /[0-9a-f]/i;

/**
 * Reads the escape whose `\` is at `at` in `s`, newlines normalised, as CSS
 * does (CSS Syntax 3, §4.3.7): one to six hex digits and one optional
 * whitespace, or any other character. The caller has checked that a
 * character follows. Returns what it names and the index after it.
 */
function readEscape(s: string, at: number): [string, number] {
  let i = at + 1;
  const first = i;
  while (i - first < 6 && i < s.length && HEX_DIGIT.test(s[i]!)) i++;
  if (i === first) {
    const cp = s.codePointAt(i)!;
    return [String.fromCodePoint(cp), i + (cp > 0xffff ? 2 : 1)];
  }
  const n = parseInt(s.slice(first, i), 16);
  if (CSS_SPACE.test(s[i] ?? '')) i++;
  const ch =
    n === 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)
      ? '\ufffd'
      : String.fromCodePoint(n);
  return [ch, i];
}

const LONE_SURROGATE =
  /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/**
 * CSS's preprocessing (CSS Syntax 3, §3.3): CRLF, CR and FF are LF, and
 * NUL and a lone surrogate are U+FFFD (a valid pair is kept).
 */
function preprocess(text: string): string {
  return text
    .replace(/\r\n?|\f/g, '\n')
    .replace(LONE_SURROGATE, '\ufffd')
    .replace(/\0/g, '\ufffd');
}

/**
 * Reads the string whose quote is at `at` in the preprocessed `s`, as CSS
 * does (CSS Syntax 3, §4.3.5): escapes read, and a backslash and the
 * newline after it dropped. Returns what the string holds and the index
 * after its closing quote, or null for one left open (which CSS closes at
 * the value's end, but which matches only as spelt here) or holding a raw
 * newline. One pass over the string.
 */
function readString(s: string, at: number): [string, number] | null {
  const quote = s[at];
  let out = '';
  for (let i = at + 1; ;) {
    const ch = s[i];
    if (ch === undefined || ch === '\n') return null;
    if (ch === quote) return [out, i + 1];
    if (ch === '\\') {
      if (i + 1 >= s.length) return null;
      if (s[i + 1] === '\n') {
        i += 2;
        continue;
      }
      const [c, next] = readEscape(s, i);
      out += c;
      i = next;
      continue;
    }
    out += ch;
    i++;
  }
}

/**
 * What a quoted string token matches by (§5.3.3): the string it holds, as
 * CSS reads it, so `"wght"`, `'wght'` and `"\77ght"` match. Null for a
 * string left open or holding a raw newline, which matches only as spelt. `text` runs from
 * the opening quote to the end of the token.
 */
function stringKey(text: string): string | null {
  const s = preprocess(text);
  const r = readString(s, 0);
  return r && r[1] === s.length ? JSON.stringify(r[0]) : null;
}

/**
 * The URL a `url()` names, as CSS reads it: without its quotes and the
 * spaces around it, with escapes read and, in a quoted URL, a backslash
 * and the newline after it dropped (CSS Syntax 3, §3.3, §4.3.5 to
 * §4.3.7). So
 * `url(#a)`, `url("#a")` and `url( '\23 a' )` name one URL, and a page's
 * spelling of a capture matches the author's. Null for a `url()` with
 * modifiers or one CSS would not read, which matches only as spelt. One
 * pass over `text`, which runs from `url(` to the `)` that ends it.
 */
function urlKey(text: string): string | null {
  const s = preprocess(text);
  let i = 4;
  const skipSpace = () => {
    while (i < s.length && CSS_SPACE.test(s[i]!)) i++;
  };
  skipSpace();
  let url = '';
  const quote = s[i];
  if (quote === '"' || quote === "'") {
    const r = readString(s, i);
    if (!r) return null;
    [url, i] = r;
  } else {
    for (;;) {
      const ch = s[i];
      if (ch === undefined) return null;
      if (ch === ')' || CSS_SPACE.test(ch)) break;
      if (ch === '"' || ch === "'" || ch === '(' || NON_PRINTABLE.test(ch))
        return null;
      if (ch === '\\') {
        if (i + 1 >= s.length || s[i + 1] === '\n') return null;
        const [c, next] = readEscape(s, i);
        url += c;
        i = next;
        continue;
      }
      url += ch;
      i++;
    }
  }
  skipSpace();
  return i === s.length - 1 && s[i] === ')'
    ? `url(${JSON.stringify(url)})`
    : null;
}

/**
 * The index after the `)` that closes the function whose `(` is at `open`.
 * An unquoted `url(` runs to the first unescaped `)`, as CSS reads it (CSS
 * Syntax 3, §4.3.6); a quoted argument may be followed by modifiers, which
 * can hold parentheses (`url("a.png" crossorigin(anonymous))`), and
 * `src()`, an ordinary function in CSS, is always read so: strings
 * skipped, parentheses nested. A function left open runs to the end, as at
 * the end of a CSS value.
 */
function functionEnd(s: string, open: number, ordinary: boolean): number {
  let i = open + 1;
  while (i < s.length && CSS_SPACE.test(s[i]!)) i++;
  const balanced = ordinary || s[i] === '"' || s[i] === "'";
  let depth = 0;
  for (; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === '\\') i++;
    else if (balanced && (ch === '"' || ch === "'")) i = stringEnd(s, i) - 1;
    else if (balanced && ch === '(') depth++;
    else if (ch === ')') {
      if (depth === 0) return i + 1;
      depth--;
    }
  }
  return s.length;
}

/**
 * The index of the first `ch` in `s` at or after a position, or -1. For
 * positions that do not go back, the calls together scan `s` once; a
 * position before the last one starts a new scan.
 */
function forwardFind(s: string, ch: string): (from: number) => number {
  let last = 0;
  let found = -2;
  return (from) => {
    if (from < last || (found !== -1 && found < from))
      found = s.indexOf(ch, from);
    last = from;
    return found;
  };
}

/** What `opaqueSpans` finds: a comment, closed or left open, or text. */
type OpaqueKind = 'comment' | 'open' | 'text';

/**
 * The comments, quoted strings and unquoted `url()` arguments in `s`,
 * `[start, end)` each, as `tokenize` reads them: an escape opens nothing,
 * a comment runs to its close or the value's end (`'open'`), a string to
 * its closing quote (`stringEnd`), and an unquoted `url()` argument to the
 * `)` that ends it (`functionEnd`), its name read by `functionName` (a
 * `/*` in `url(a/*)` is part of the URL). A quoted `url()` and `src()` are
 * scanned into, their strings and comments found. One pass.
 */
export function opaqueSpans(
  s: string
): (readonly [number, number, OpaqueKind])[] {
  const out: (readonly [number, number, OpaqueKind])[] = [];
  let named = -1;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    const word = identEnd(s, i);
    if (word > i) {
      if (functionName(s, i, word) === 'url') named = word;
      i = word - 1;
    } else if (ch === '\\') i++;
    else if (ch === '"' || ch === "'") {
      const end = stringEnd(s, i);
      out.push([i, end, 'text']);
      i = end - 1;
    } else if (ch === '/' && s[i + 1] === '*') {
      const close = s.indexOf('*/', i + 2);
      if (close === -1) {
        out.push([i, s.length, 'open']);
        break;
      }
      out.push([i, close + 2, 'comment']);
      i = close + 1;
    } else if (ch === '(' && named === i) {
      let j = i + 1;
      while (j < s.length && CSS_SPACE.test(s[j]!)) j++;
      if (s[j] === '"' || s[j] === "'") continue;
      const end = functionEnd(s, i, false);
      out.push([i + 1, s[end - 1] === ')' ? end - 1 : end, 'text']);
      i = end - 1;
    }
  }
  return out;
}

/**
 * Where each function opened in `s` ends, by the index of its `(`: after
 * its `)`, or `s.length` for one left open, as CSS closes it at the end. An
 * escape opens and closes nothing, and the `(` and `)` in `spans`
 * (`opaqueSpans`: comments, quoted strings, unquoted `url()` arguments) are
 * not the value's. One pass, each character passed once.
 */
function functionEnds(
  s: string,
  spans: readonly (readonly [number, number, OpaqueKind])[]
): Map<number, number> {
  const ends = new Map<number, number>();
  const open: number[] = [];
  let k = 0;
  for (let i = 0; i < s.length; i++) {
    while (k < spans.length && spans[k]![0] < i) k++;
    if (k < spans.length && spans[k]![0] === i) {
      i = spans[k++]![1] - 1;
      continue;
    }
    const ch = s[i];
    if (ch === '\\') i++;
    else if (ch === '(') open.push(i);
    else if (ch === ')' && open.length) ends.set(open.pop()!, i + 1);
  }
  for (const at of open) ends.set(at, s.length);
  return ends;
}

/**
 * A value without the white space around it, as `trim()` gives it, except
 * the white space at its end inside a comment it ends inside, which CSS
 * closes there (`1px/* start  ` keeps its comment as given), and a
 * character that an unescaped backslash at its end escapes (CSS Syntax 3,
 * §4.3.7): `1s fade2\ ` ends in the ident `fade2 `, its escaped space kept,
 * where `fade2\` would end in an escape at the end, which CSS reads as
 * U+FFFD. A newline cannot be escaped, and is trimmed.
 */
export function trimValue(input: string): string {
  const s = input.trim();
  const lead = input.length - input.trimStart().length;
  const end = lead + s.length;
  if (end === input.length) return s;
  if (s.includes('/*') && opaqueSpans(s).at(-1)?.[2] === 'open')
    return input.slice(lead);
  if (!s.endsWith('\\') || escaped(s, s.length - 1)) return s;
  const next = input[end]!;
  return /[\n\r\f]/.test(next) ? s : s + next;
}

/**
 * Splits a structured value into tokens: numbers with units, colours, and
 * the rest (words, punctuation, single spaces between words). A URL is
 * never a number to tween: a `url()` or `src()` function, from its name to
 * its `)`, and a quoted string are each one token, kept exactly as written,
 * except a `path()` string that is path data (§5.3.3). A `url()` and a
 * quoted string carry a key, what they match by. Path data, a whole value
 * or a `path()` string, is read by the path grammar and given as its
 * segments (`pushPathTokens`), its quotes as `"`, so its spelling does not
 * matter. `starts`, if given, gets where each number starts in `input`, -1
 * for path data's.
 */
export function tokenize(input: string, starts?: number[]): Token[] {
  const s = trimValue(input);
  const lead = input.length - input.trimStart().length;
  const out: Token[] = [];
  let i = 0;
  const pushPath = (commands: readonly PathCommand[]) => {
    const from = out.length;
    pushPathTokens(out, commands);
    if (starts)
      for (let k = from; k < out.length; k++)
        if (out[k]!.k === 'num') starts.push(-1);
  };
  // Where the text is path data: the whole value, or top-level `path()`
  // strings (§5.3.3), in order and apart.
  const paths = pathDataRanges(s);
  if (paths.length === 1 && paths[0]![0] === 0) {
    pushPath(paths[0]![2]);
    return out;
  }
  // The next `path()` string that is path data. The scan only moves
  // forward, so each range is passed once.
  let next = 0;
  // The scan only moves forward, so the next `(` and `)` are found by
  // scans that never pass a character twice, not one scan per colour
  // function (`rgb(` 50,000 times took 9.7 s).
  const nextOpen = forwardFind(s, '(');
  const nextClose = forwardFind(s, ')');
  // The comments in `s` and where its functions end, found once, the first
  // time a colour function is read in a value that holds a comment.
  let comments: number[] | undefined;
  let ends: Map<number, number> | undefined;
  let nextComment = 0;
  // Where the colour function whose `(` is at `open` ends, if a comment is
  // in it, from its name to its `)`, or else -1.
  const commentedEnd = (open: number): number => {
    if (!comments) {
      const spans = s.includes('/*') ? opaqueSpans(s) : [];
      comments = spans.filter((x) => x[2] !== 'text').map((x) => x[0]);
      ends = comments.length ? functionEnds(s, spans) : new Map();
    }
    while (nextComment < comments.length && comments[nextComment]! < open)
      nextComment++;
    const end = ends!.get(open);
    return end !== undefined && (comments[nextComment] ?? Infinity) < end
      ? end
      : -1;
  };
  // The space token is the one this pushes, `' '`: a word that is a lone
  // U+00A0, U+3000 or U+FEFF is no space, so the space after it is kept
  // (`[a U+00A0 b] 10px` wrote `[a U+00A0b] 20px` half way, three line
  // names read as two; Opus, Fable, Sol, Astra).
  const pushSpace = () => {
    const last = out[out.length - 1];
    if (last && !(last.k === 'str' && /^[ (,/]$/.test(last.s))) {
      out.push({ k: 'str', s: ' ' });
    }
  };
  // A comment whose `/*` is at `at`, to its `*/` or the value's end, as CSS
  // closes it, with the white space from `from` before it and the CSS white
  // space (`CSS_SPACE`, not `\s`) after it: one opaque token, nothing in it
  // read, which matches any comment (its key) and is written as spelt. So
  // white space beside a comment, which CSS may need (`calc(2px /*a*/ +
  // 3px)`) or not, never adds a token where the other end has none (`10px
  // /*a*/ 20px` matches `30px/*a*/40px`), and the `from` end's is written.
  // Returns the index after it.
  const pushComment = (from: number, at: number): number => {
    const close = s.indexOf('*/', at + 2);
    let end = close === -1 ? s.length : close + 2;
    while (end < s.length && CSS_SPACE.test(s[end]!)) end++;
    const text = s.slice(from, end);
    out.push(
      text === COMMENT
        ? { k: 'str', s: text }
        : { k: 'str', s: text, key: COMMENT }
    );
    return end;
  };
  while (i < s.length) {
    const ch = s[i]!;
    while (next < paths.length && paths[next]![0] - 1 < i) next++;
    if (next < paths.length && paths[next]![0] - 1 === i) {
      // A `path()` string that is path data, its quotes written `"`.
      const [, end, commands] = paths[next]!;
      out.push({ k: 'str', s: '"' });
      pushPath(commands);
      out.push({ k: 'str', s: '"' });
      i = end + 1;
      continue;
    }
    // White space is CSS's (`CSS_SPACE`): U+00A0 and the other non-ASCII
    // spaces of `\s` are name characters in CSS, read into a word below,
    // and U+000B is a character of its own, so `/**/`, U+00A0 and `50` is
    // a comment and the ident U+00A050, which does not tween (Sol).
    if (CSS_SPACE.test(ch)) {
      let j = i + 1;
      while (j < s.length && CSS_SPACE.test(s[j]!)) j++;
      // White space before a comment is the comment's (below).
      if (s[j] === '/' && s[j + 1] === '*') i = pushComment(i, j);
      else {
        i = j;
        pushSpace();
      }
      continue;
    }
    if (ch === '/' && s[i + 1] === '*' && !escaped(s, i)) {
      i = pushComment(i, i);
      continue;
    }
    if (ch === ',' || ch === ')' || ch === '/' || ch === '(') {
      // No space before punctuation.
      const last = out[out.length - 1];
      if (last && last.k === 'str' && last.s === ' ') out.pop();
      out.push({ k: 'str', s: ch });
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const end = stringEnd(s, i);
      const text = s.slice(i, end);
      const key = stringKey(text);
      out.push(
        key === null || key === text
          ? { k: 'str', s: text }
          : { k: 'str', s: text, key }
      );
      i = end;
      continue;
    }
    if (ch === '#') {
      const m = /^#[0-9a-f]+/i.exec(s.slice(i));
      const c = m && parseColor(m[0]);
      if (m && c) {
        out.push({ k: 'color', c, text: m[0] });
        i += m[0].length;
        continue;
      }
    }
    const numMatch = NUMBER_START_RE.exec(s.slice(i));
    if (numMatch) {
      const m = NUMBER_RE.exec(numMatch[0])!;
      const n = Number(m[1]);
      starts?.push(lead + i);
      // A number CSS reads apart from the name before it only by its
      // leading `.` or `+`: the ident `inset` and `.5px`, `col2a` and
      // `.5fr`, the dimension `1em` and `.5`. A digit after a name is part
      // of the word (below), so a number is never read there.
      out.push(
        (ch === '.' || ch === '+') && nameBefore(s, i)
          ? { k: 'num', n, unit: m[2]!, glued: true }
          : { k: 'num', n, unit: m[2]! }
      );
      i += numMatch[0].length;
      continue;
    }
    // A word is a whole CSS ident, digits and escapes included (`gray50`,
    // `--size-00`, `x2` in `x2.5px`), so its digits are never a number to
    // tween. Path data never reaches here: its tokens are pushed whole.
    const wordEnd = identEnd(s, i);
    if (wordEnd > i) {
      const w = s.slice(i, wordEnd);
      // A `url()` or `src()` is known by its name as CSS reads it, escapes
      // read and ASCII case ignored (`\url(` is `url(`); its text is kept
      // as written.
      const name = functionName(s, i, wordEnd);
      if (name !== null && URL_FUNCTIONS.has(name)) {
        const isUrl = name === 'url';
        const end = functionEnd(s, i + w.length, !isUrl);
        const text = s.slice(i, end);
        const key = isUrl ? urlKey(`url${text.slice(w.length)}`) : null;
        out.push(
          key === null ? { k: 'str', s: text } : { k: 'str', s: text, key }
        );
        i = end;
        continue;
      }
      const after = i + w.length;
      if (s[after] === '(' && COLOR_FUNCTIONS.has(asciiLower(w))) {
        // A colour function with a comment in it, from its name to its `)`,
        // is one opaque token, as a `url()` is: not a colour, and nothing in
        // it tweened, so it matches only the same text. tempo does not read
        // a colour around comments: read as numbers and comments, a pair
        // with differing comments matched and tweened channel by channel
        // (Astra, Sol). Only a function by the one name rule (`wordStart`):
        // `@rgb(` is an at-keyword and a block, `åRGB(` another function
        // (Astra).
        const commented = wordStart(s, i) ? commentedEnd(after) : -1;
        if (commented !== -1) {
          out.push({ k: 'str', s: s.slice(i, commented), commented: true });
          i = commented;
          continue;
        }
        const close = nextClose(after);
        // A colour function whose arguments hold a `(` is no colour
        // (parseColor reads each argument as a number, a hue, a percentage
        // or a colour space), so it is not tried: in `rgb(rgb(rgb(…)))`
        // each try would read to the one `)`.
        const open = nextOpen(after + 1);
        if (close > 0 && (open === -1 || open > close)) {
          const text = s.slice(i, close + 1);
          const c = parseColor(text);
          if (c) {
            out.push({ k: 'color', c, text });
            i = close + 1;
            continue;
          }
        }
      }
      // A colour name is a colour only as a whole ident. The word is one
      // (`gray50`, `red500`, `tan2`, `red\31`, `blåtan`, `a\red` are words;
      // `.`, `+`, `%`, `/` and the like end it, as in `red.5px`), but a
      // `#` before it makes it a hash (`#red`), and a hex colour's digits
      // before it are a hash in CSS too (`#fffred`).
      if (
        s[after] !== '(' &&
        isNamedColor(w) &&
        s[i - 1] !== '#' &&
        !nameBefore(s, i)
      ) {
        out.push({ k: 'color', c: parseColor(w)!, text: w });
      } else {
        out.push({ k: 'str', s: w });
      }
      i = after;
      continue;
    }
    out.push({ k: 'str', s: ch });
    i++;
  }
  return out;
}

/**
 * Parses a string value: a number with a unit, an angle, a `calc()` sum of
 * lengths, a colour, a structured value (with numbers or colours inside), or
 * a discrete value.
 */
export function parseString(input: string, srgb = false): Value {
  const s = trimValue(input);
  const single = parseUnitNumber(s);
  if (single) return single;
  const calc = parseCalcSum(s);
  if (calc) return calc;
  const c = parseColor(s);
  if (c)
    return srgb
      ? { type: 'color', c, text: s, srgb }
      : { type: 'color', c, text: s };
  const tokens = tokenize(s);
  if (tokens.some((t) => t.k !== 'str' || t.commented))
    return { type: 'struct', tokens, text: s };
  return { type: 'discrete', v: s, text: s };
}

/** The kind of value a channel holds, which decides how bare numbers parse. */
export type ParseKind = 'length' | 'angle' | 'number' | 'text' | 'generic';

export function parseValue(
  raw: string | number | boolean,
  kind: ParseKind,
  srgb = false
): Value {
  if (typeof raw === 'boolean') return discrete(raw);
  if (typeof raw === 'number') {
    if (kind === 'length') return px(raw);
    if (kind === 'angle') return angle(raw);
    return num(raw);
  }
  if (kind === 'text') return { type: 'discrete', v: raw, text: raw };
  const v = parseString(raw, srgb);
  if (kind === 'angle' && v.type === 'number' && v.n === 0)
    return angle(0, raw);
  if (kind === 'length' && v.type === 'number' && v.n === 0)
    return ofTerms(new Terms(), raw);
  return v;
}

export function isZeroNumber(v: Value): boolean {
  return v.type === 'number' && v.n === 0;
}

/**
 * `v` as a length whose terms are a `Terms`, whose every key is its own, so
 * `terms[u] ?? 0` reads only the length's own term for `u`. A length built
 * elsewhere with a plain record is copied; the copy keeps the terms only,
 * not the value's `text` or `beyond`, which `mix` and `sum`, the callers,
 * don't use (Opus).
 */
function asLength(v: Value): LengthValue | null {
  if (v.type === 'length')
    return v.terms instanceof Terms ? v : length(v.terms);
  if (isZeroNumber(v)) return ofTerms(new Terms());
  return null;
}

/** Whether `asLength(v)` is a length. */
function isLengthLike(v: Value): boolean {
  return v.type === 'length' || isZeroNumber(v);
}

function asAngle(v: Value): AngleValue | null {
  if (v.type === 'angle') return v;
  if (isZeroNumber(v)) return angle(0);
  return null;
}

/** Whether a structured value holds path data: a marked number. */
function holdsPath(v: StructValue): boolean {
  return v.tokens.some((t) => t.k === 'num' && Object.hasOwn(t, 'path'));
}

const readAgainCache = new WeakMap<StructValue, StructValue>();

const pairCache = new WeakMap<
  StructValue,
  WeakMap<StructValue, readonly [StructValue, StructValue]>
>();

/**
 * Two structured values read alike (§5.3.3), as interpolation and the bind
 * checks pair their numbers. Where one holds path data and the other none,
 * the other's tokens are read again from its text, so a value whose text is
 * path data but whose tokens are its ends' (`M0 0` between `M0 2e39` and
 * `M0 -2e39`, or `M0,0` between `M0,2e39` and `M0,-2e39`, captured)
 * matches path data, and one whose text is not (`M0 1px`) does not. Where
 * neither does and their tokens do not match, a value without text (a
 * capture) is read again from its text as well, its arc flags kept: a
 * capture between path data's ends past ±1e38 holds the command `L` where
 * `M0 5e+38L50 50` reads a number with the unit `L`, and `M0 5e+38L50 50`
 * matches its own text; one at `M0 5e+38` holds a command and a number
 * where its text reads the word `M0`. The pair read again is used where
 * it matches with its flags aside, so flags that differ are named
 * (`arcFlagsDiffer`). Cached per pair.
 */
export function withPathRead(
  a: StructValue,
  b: StructValue
): readonly [StructValue, StructValue] {
  let byB = pairCache.get(a);
  const hit = byB?.get(b);
  if (hit) return hit;
  let out: readonly [StructValue, StructValue];
  const pa = holdsPath(a);
  if (pa !== holdsPath(b)) out = pa ? [a, readAgain(b)] : [readAgain(a), b];
  else if (!tokensMatch(a.tokens, b.tokens)) {
    const x = a.text === undefined ? readAgain(a) : a;
    const y = b.text === undefined ? readAgain(b) : b;
    out = tokensMatch(x.tokens, y.tokens, false) ? [x, y] : [a, b];
  } else out = [a, b];
  if (!byB) pairCache.set(a, (byB = new WeakMap()));
  byB.set(b, out);
  return out;
}

/**
 * Whether two readings of a value have the same tokens, numbers rounded as
 * written (`p` decimals) and path data marks included.
 */
function sameReading(
  a: readonly Token[],
  b: readonly Token[],
  p: number
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x.k !== y.k) return false;
    if (x.k === 'num') {
      const z = y as typeof x;
      if (
        Number(fmt(x.n, p)) !== z.n ||
        x.unit !== z.unit ||
        Object.hasOwn(x, 'path') !== Object.hasOwn(z, 'path') ||
        x.flag !== z.flag ||
        x.glued !== z.glued
      )
        return false;
    } else if (x.k === 'str' && x.s !== (y as typeof x).s) return false;
  }
  return true;
}

/**
 * A structured value's tokens read again from its text (§5.3.3), with its
 * own unrounded numbers: the text is written with its precision's
 * decimals, so a value without text is read again from a spelling with its
 * numbers in full,
 * where that spelling gives the same tokens, path data and all, as the
 * written text (as `heldStruct` keeps a morph's numbers). A value without
 * text keeps its arc flags (`readWritten`).
 */
function readAgain(v: StructValue): StructValue {
  let out = readAgainCache.get(v);
  if (!out) {
    if (v.text === undefined) {
      const p = precisionOf(v);
      const read: StructValue = {
        ...v,
        tokens: readWritten(v.tokens, p, (n) => fmt(n, p)),
      };
      const full: StructValue = {
        ...v,
        tokens: readWritten(v.tokens, p, (n) => `${n}`),
      };
      out = sameReading(full.tokens, read.tokens, p) ? full : read;
    } else out = { ...v, tokens: tokenize(v.text) };
    readAgainCache.set(v, out);
  }
  return out;
}

/**
 * Tokens written with their numbers as `num` gives them, and read again,
 * each arc flag's mark on the number read where the flag was written. Its
 * text need not be path data (an overshoot past ±1e38), where the flags
 * would read as plain numbers, which interpolate. A flag is written `0` or
 * `1` with a space before and after it, so the number read there is it.
 */
function readWritten(
  tokens: readonly Token[],
  p: number,
  num: (n: number) => string
): Token[] {
  const flags = new Set<number>();
  const text = joinTokens(
    tokens,
    (t) =>
      t.k === 'str'
        ? t.s
        : t.k === 'num'
          ? `${num(t.n)}${t.unit}`
          : formatColor(t, p),
    (t, at) => {
      if (t.k === 'num' && t.flag) flags.add(at);
    }
  );
  if (flags.size === 0) return tokenize(text);
  const starts: number[] = [];
  const out = tokenize(text, starts);
  let j = 0;
  return out.map((t) => {
    if (t.k !== 'num') return t;
    const at = starts[j++]!;
    return !t.flag && flags.has(at) ? { ...t, flag: true } : t;
  });
}

function tokensMatch(
  a: readonly Token[],
  b: readonly Token[],
  flags = true
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x.k !== y.k) return false;
    if (
      x.k === 'str' &&
      (x.key ?? x.s) !== ((y as typeof x).key ?? (y as typeof x).s)
    )
      return false;
    if (x.k === 'num') {
      // A path data number matches only another (§5.3.3).
      if (Object.hasOwn(x, 'path') !== Object.hasOwn(y, 'path')) return false;
      // Arc flags do not interpolate: 0.5 is no flag (§5.3.3).
      if (
        flags &&
        (x.flag || (y as typeof x).flag) &&
        x.n !== (y as typeof x).n
      )
        return false;
      const yu = (y as typeof x).unit;
      if (
        x.unit !== yu &&
        !(x.unit === '' && x.n === 0) &&
        !(yu === '' && (y as typeof x).n === 0)
      ) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Whether two values interpolate (§5.3.3). Discrete values always "match"
 * each other, since they switch.
 */
export function compatible(a: Value, b: Value): boolean {
  if (a.type === 'discrete' && b.type === 'discrete') return true;
  if (a.type === 'number' && b.type === 'number') return true;
  if (
    isLengthLike(a) &&
    isLengthLike(b) &&
    (a.type === 'length' || b.type === 'length')
  )
    return true;
  if (asAngle(a) && asAngle(b) && (a.type === 'angle' || b.type === 'angle'))
    return true;
  if (a.type === 'color' && b.type === 'color') return true;
  const sa = asStruct(a);
  const sb = asStruct(b);
  if (!sa || !sb) return false;
  const [x, y] = withPathRead(sa, sb);
  return tokensMatch(x.tokens, y.tokens);
}

const heldTokens = new WeakMap<PathValue, StructValue | null>();

/**
 * A morph's held value as a structured value (§5.3.3, §5.12): the tokens of
 * its written form, `path()` and box included on CSS, with its unrounded
 * numbers. So a plain tween interpolates from or to it when the other end
 * has the written structure. Null if its numbers do not come back from it.
 */
function heldStruct(v: PathValue): StructValue | null {
  let out = heldTokens.get(v);
  if (out !== undefined) return out;
  const nums: number[] = [];
  for (const sp of v.subpaths) {
    const f = sp.segs[0]!;
    nums.push(f[0]!, f[1]!);
    for (const c of sp.segs) for (let k = 2; k < 8; k++) nums.push(c[k]!);
  }
  let i = 0;
  let ok = true;
  const p = precisionOf(v);
  const tokens = tokenize(formatPath(v, p)).map((t): Token => {
    if (t.k !== 'num') return t;
    const x = nums[i++];
    const shown = x === undefined ? NaN : Number(fmt(x, p));
    if (t.n === shown) return { ...t, n: x! };
    ok = false;
    return t;
  });
  out =
    ok && i === nums.length
      ? {
          type: 'struct',
          tokens,
          ...(v.precision !== undefined && { precision: v.precision }),
        }
      : null;
  heldTokens.set(v, out);
  return out;
}

/**
 * Whether a value reads as a path, for a hint: a morph's held value, or a
 * value that holds path data by the same test as the tokenizer's (§5.3.3).
 * A value without text, a plain tween's capture, is tested as written.
 */
export function pathLike(v: Value): boolean {
  if (v.type === 'path') return true;
  if (v.type !== 'struct') return false;
  return pathDataRanges(formatValue(v).trim()).length > 0;
}

/**
 * A value written like path data, for a bind error's reason (§5.3.3): a
 * moveto and a whole number first, then its end, a sign or point and a
 * digit (another number), a command letter followed by a separator or a
 * number, or separators followed by the end, a number, or a command letter
 * followed so. A sign or point starts a number only with a digit after it,
 * and a command letter at the end does not count. `M0`, `M0 1px`,
 * `m-1-1a`, `M0L1`, `M0L+1` and `M0 L 1px` are written so; `m-auto`,
 * `m2widget`, `m2cat`, `m2c-theme`, `m2s`, `m2 auto`, `m2.3px`, `M1z` and
 * `M0L` are not. The first number is read whole, as an atomic group (the
 * lookahead and `\1`), so a failed match does not back up into it and read
 * `2.3` as `2` and `.3`. Its digits are `\d+(?:\.\d*)?`, which takes a
 * point with no digit after it, as the number tokens no longer do, on
 * purpose: `M0 4.` is written like path data that does not parse, as
 * tempo's path grammar and Chromium's refuse `4.`. A long run matches one
 * way.
 */
const WRITTEN_LIKE_PATH_RE =
  /^[Mm]\s*(?=([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?))\1(?:$|(?:[-+]\.?|\.)\d|[MmZzLlHhVvCcSsQqTtAa](?:[\s,]|[-+]?\.?\d)|[\s,]+(?:$|[-+]?\.?\d|[MmZzLlHhVvCcSsQqTtAa](?:[\s,]|[-+]?\.?\d)))/;

/**
 * Whether a value holds one path for `morph()` to take: a morph's value,
 * whole path data, or path data in the one top-level `path()` written.
 */
function onePath(v: Value): boolean {
  if (v.type === 'path') return true;
  return pathLike(v) && pathDataRanges(formatValue(v).trim(), true).length <= 1;
}

/** The hint of a mismatch: `morph()` as well as `switch` between paths. */
export function mismatchHint(a: Value, b: Value): string {
  return onePath(a) && onePath(b)
    ? 'give it morph() from tempo/path to morph any two paths, or set switch to make it discrete'
    : 'set switch to make it discrete';
}

function asStruct(v: Value): StructValue | null {
  if (v.type === 'struct') return v;
  if (v.type === 'path') return heldStruct(v);
  return null;
}

/** A segment's command for a message: an implicit repeat says so. */
function shownCommand(c: PathCommand): string {
  const shown = segmentCommand(c);
  if (!c.repeat) return shown;
  return shown === c.cmd
    ? `${shown} (a repeat)`
    : `${shown} (a repeat of ${c.cmd})`;
}

/** `1st`, `2nd`, `3rd`, `4th`, … `11th`, `21st`. */
function ordinal(n: number): string {
  const teen = n % 100 >= 11 && n % 100 <= 13;
  const last = n % 10;
  const suffix =
    !teen && last === 1
      ? 'st'
      : !teen && last === 2
        ? 'nd'
        : !teen && last === 3
          ? 'rd'
          : 'th';
  return `${n}${suffix}`;
}

/**
 * Why two values that do not match differ in their path data, for a bind
 * error (§5.3.3): the first segment whose command differs, counted from 1
 * and named as `segmentCommand` gives it (an implicit repeat says so), or
 * the two counts of segments where one path is the start of the other;
 * where a value holds several `path()`s, which one. Null when either value
 * cannot hold path data, when the values hold different counts of path
 * data, or when their paths' commands are the same.
 */
export function pathCommandsDiffer(a: Value, b: Value): string | null {
  // Only a structured value or a morph's can hold path data; another is
  // not written here, which would call a number formatter (§4.3).
  const pa = pathLike(a);
  const pb = pathLike(b);
  // Several `path()`s written at both ends, one parsing at one end only:
  // that one is named, whether or not another parses at both, and where
  // an end without numbers is a string.
  const texty = (v: Value) =>
    v.type === 'struct' || (v.type === 'discrete' && typeof v.v === 'string');
  if ((pa || pb) && texty(a) && texty(b)) {
    const wa = pathDataRanges(formatValue(a).trim(), true);
    const wb = pathDataRanges(formatValue(b).trim(), true);
    if (wa.length > 1 && wa.length === wb.length) {
      for (let k = 0; k < wa.length; k++) {
        const x = wa[k]![2].length > 0;
        if (x !== wb[k]![2].length > 0)
          return `the ${x ? 'second' : 'first'}'s ${ordinal(k + 1)} path() is written like path data but does not parse as it`;
      }
    }
  }
  // One end holds path data and the other is written like it
  // (WRITTEN_LIKE_PATH_RE) or holds a top-level `path()`, but does not
  // parse so.
  const other = pa ? b : a;
  if (pa !== pb && texty(other)) {
    const text = formatValue(other).trim();
    if (
      WRITTEN_LIKE_PATH_RE.test(text) ||
      pathDataRanges(text, true).length > 0
    )
      return `the ${pa ? 'second' : 'first'} is written like path data but does not parse as it`;
  }
  if (!pa || !pb) return null;
  const ta = formatValue(a).trim();
  const tb = formatValue(b).trim();
  const wa = pathDataRanges(ta, true);
  const wb = pathDataRanges(tb, true);
  const ra = pathDataRanges(ta);
  const rb = pathDataRanges(tb);
  if (ra.length === 0 || ra.length !== rb.length) return null;
  // Path data in different places at the two ends: the rest differs.
  if (ra.some((r, k) => r[3] !== rb[k]![3])) return null;
  const several = wa.length > 1 || wb.length > 1;
  for (let k = 0; k < ra.length; k++) {
    const x = ra[k]![2];
    const y = rb[k]![2];
    const whose = several
      ? `their ${ordinal(ra[k]![3] + 1)} path()'s data`
      : 'their path data';
    const n = Math.min(x.length, y.length);
    for (let j = 0; j < n; j++) {
      if (segmentCommand(x[j]!) !== segmentCommand(y[j]!))
        return `segment ${j + 1} of ${whose} is ${shownCommand(x[j]!)} at one end and ${shownCommand(y[j]!)} at the other`;
    }
    if (x.length !== y.length)
      return `${whose} has ${x.length} and ${y.length} segments`;
  }
  return null;
}

/** Whether two structured values differ only in a path arc's flags. */
export function arcFlagsDiffer(a: Value, b: Value): boolean {
  if (a.type !== 'struct' || b.type !== 'struct') return false;
  const [x, y] = withPathRead(a, b);
  return (
    !tokensMatch(x.tokens, y.tokens) && tokensMatch(x.tokens, y.tokens, false)
  );
}

/**
 * Whose arc flags differ, for a bind error (§5.3.3): `their`, or in values
 * of several `path()`s the first whose path data's flags differ, counting
 * every `path()` written (`their 2nd path()'s`), as `pathCommandsDiffer`
 * names one.
 */
export function arcFlagsWhose(a: Value, b: Value): string {
  if (!pathLike(a) || !pathLike(b)) return 'their';
  const ta = formatValue(a).trim();
  const tb = formatValue(b).trim();
  if (
    pathDataRanges(ta, true).length <= 1 &&
    pathDataRanges(tb, true).length <= 1
  )
    return 'their';
  const ra = pathDataRanges(ta);
  const rb = pathDataRanges(tb);
  if (ra.length !== rb.length) return 'their';
  for (let k = 0; k < ra.length; k++) {
    const x = ra[k]![2];
    const y = rb[k]![2];
    if (ra[k]![3] !== rb[k]![3] || x.length !== y.length) return 'their';
    for (let j = 0; j < x.length; j++) {
      const p = x[j]!;
      const q = y[j]!;
      if (
        (p.cmd === 'a' || p.cmd === 'A') &&
        (p.args[3] !== q.args[3] || p.args[4] !== q.args[4])
      )
        return `their ${ordinal(ra[k]![3] + 1)} path()'s`;
    }
  }
  return 'their';
}

const lerp = (a: number, b: number, p: number) => a + (b - a) * p;
const clamp01 = (p: number) => (p < 0 ? 0 : p > 1 ? 1 : p);

/** Whether a value can lie outside the range its track's ends span. */
export function isBeyond(v: Value): boolean {
  return 'beyond' in v && v.beyond === true;
}

/**
 * `v`, marked as possibly outside its track's range when `beyond`, with the
 * value written when the page accepts no form of it.
 */
export function markBeyond<T extends Value>(
  v: T,
  beyond: boolean,
  fallback?: Value
): T {
  if (
    !beyond ||
    v.type === 'color' ||
    v.type === 'discrete' ||
    v.type === 'path'
  )
    return v;
  return fallback ? { ...v, beyond: true, fallback } : { ...v, beyond: true };
}

/** The value written when the page accepts no form of `v` (§5.3.4). */
export function fallbackOf(v: Value): Value | undefined {
  return 'fallback' in v ? v.fallback : undefined;
}

/** `v` with no fallback. */
export function withoutFallback(v: Value): Value {
  if (!('fallback' in v)) return v;
  const { fallback: _, ...rest } = v;
  return rest as Value;
}

/** `v` with its own text dropped: its numbers as the writer formats them. */
export function withoutText(v: Value): Value {
  if (v.text === undefined) return v;
  const { text: _, ...rest } = v;
  return rest as Value;
}

/**
 * `v` with every negative number made 0, for slots like `fr` that refuse
 * negatives even inside `calc()`; `v` itself when none is negative. The
 * replacement keeps `v`'s precision (§5.3.1).
 */
export function clampNegative(v: Value): Value {
  const r = clampedNegative(v);
  return r === v ? v : withPrecision(r, v.precision);
}

function clampedNegative(v: Value): Value {
  switch (v.type) {
    case 'number':
      return v.n < 0 ? num(0) : v;
    case 'length': {
      if (!Object.values(v.terms).some((n) => n < 0)) return v;
      const terms = new Terms();
      for (const [u, n] of Object.entries(v.terms)) terms[u] = Math.max(0, n);
      return ofTerms(terms);
    }
    case 'angle':
      return v.deg < 0 ? angle(0) : v;
    case 'struct':
      if (!v.tokens.some((t) => t.k === 'num' && t.n < 0)) return v;
      return {
        type: 'struct',
        tokens: v.tokens.map((t) =>
          t.k === 'num' && t.n < 0 ? { ...t, n: 0 } : t
        ),
      };
    default:
      return v;
  }
}

function colorFromMix(
  a: Rgba,
  b: Rgba,
  p: number,
  srgb: boolean,
  straight: boolean,
  wholeChannels: boolean,
  byteAlpha: boolean
): ColorValue {
  if (srgb) {
    const c = mixSrgb(a, b, p, straight);
    if (!wholeChannels) return { type: 'color', c, srgb: true };
    return byteAlpha
      ? { type: 'color', c, srgb: true, wholeChannels: true, byteAlpha: true }
      : { type: 'color', c, srgb: true, wholeChannels: true };
  }
  // Keep sRGB for further mixing, and the OKLab coordinates for writing.
  const oklab = mixOklab(a, b, p, straight);
  return { type: 'color', c: oklabToRgb(oklab), oklab };
}

export interface InterpolateOptions {
  /** Makes the value discrete, switching when eased progress reaches it. */
  switchAt?: number;
  /** Interpolate colours in sRGB. */
  srgb?: boolean;
  /** Interpolate colours with straight alpha, not premultiplied. */
  straight?: boolean;
  /**
   * Write an sRGB mix's red, green and blue as whole numbers, the alpha
   * with the precision.
   */
  wholeChannels?: boolean;
  /** With `wholeChannels`, write the alpha as a whole number of 255ths. */
  byteAlpha?: boolean;
  /** Format of a `text` counter, carried to the result. */
  format?: (n: number) => unknown;
  /**
   * The decimals a colour inside a structured value is written with, its
   * track's precision (§5.3.1); the start's when not given.
   */
  precision?: number;
}

/**
 * The value at eased progress `ep` between `a` and `b`. Values that do not
 * interpolate, and values with `switchAt`, are discrete. Eased progress is
 * clamped to [0, 1] for colours and discrete values (§5.3.4).
 */
export function interpolate(
  a: Value,
  b: Value,
  ep: number,
  options: InterpolateOptions = {}
): Value {
  if (options.switchAt !== undefined) {
    return clamp01(ep) >= options.switchAt ? b : a;
  }
  if (!compatible(a, b) || a.type === 'discrete') {
    return clamp01(ep) >= 0.5 ? b : a;
  }
  if (ep === 0) return a;
  if (ep === 1) return b;
  return markBeyond(
    mix(a, b, ep, options),
    ep < 0 || ep > 1 || isBeyond(a) || isBeyond(b),
    ep < 0.5 ? a : b
  );
}

function mix(
  a: Value,
  b: Value,
  ep: number,
  options: InterpolateOptions
): Value {
  if (a.type === 'number' && b.type === 'number') {
    const n = lerp(a.n, b.n, ep);
    const format = options.format ?? b.format ?? a.format;
    return format ? { type: 'number', n, format } : num(n);
  }
  if (a.type === 'color' && b.type === 'color') {
    const p = clamp01(ep);
    if (p === 0) return a;
    if (p === 1) return b;
    return colorFromMix(
      a.c,
      b.c,
      p,
      options.srgb ?? !!(a.srgb || b.srgb),
      !!options.straight,
      !!options.wholeChannels,
      !!options.byteAlpha
    );
  }
  const s0 = asStruct(a);
  const s1 = asStruct(b);
  if (s0 && s1) {
    const precision = options.precision ?? precisionOf(a);
    const [sa, sb] = withPathRead(s0, s1);
    let over = false;
    const tokens = sa.tokens.map((x, i): Token => {
      const y = sb.tokens[i]!;
      if (x.k === 'num' && y.k === 'num') {
        // Matching arc flags are equal, and stay marked, whichever end
        // holds the mark: a capture read again holds it where an end
        // written past ±1e38 does not (a from() to a capture).
        if (x.flag) return x;
        if (y.flag) return y;
        const unit = x.unit || y.unit;
        const n = lerp(x.n, y.n, ep);
        // Path data stays path data between its ends (§5.3.3), within the
        // path grammar's bound: an overshoot past ±1e38 is no path data.
        if (Object.hasOwn(x, 'path')) {
          if (Math.abs(n) > PATH_NUMBER_MAX) over = true;
          return { k: 'num', n, unit, path: true };
        }
        // Kept apart from the word before when either end was.
        return x.glued || y.glued
          ? { k: 'num', n, unit, glued: true }
          : { k: 'num', n, unit };
      }
      if (x.k === 'color' && y.k === 'color') {
        const c = colorFromMix(
          x.c,
          y.c,
          clamp01(ep),
          !!options.srgb,
          !!options.straight,
          !!options.wholeChannels,
          !!options.byteAlpha
        );
        return { k: 'color', c: c.c, text: formatColor(c, precision) };
      }
      return x;
    });
    // A number past the bound: the whole value is no path data, and none
    // of its numbers is marked (it matches as `aa9dd97` matched it).
    if (over)
      return {
        type: 'struct',
        tokens: tokens.map((t): Token => {
          if (t.k !== 'num' || !Object.hasOwn(t, 'path')) return t;
          return t.flag
            ? { k: 'num', n: t.n, unit: t.unit, flag: true }
            : { k: 'num', n: t.n, unit: t.unit };
        }),
      };
    return { type: 'struct', tokens };
  }
  const la = asLength(a);
  const lb = asLength(b);
  if (la && lb) {
    const terms = new Terms();
    for (const u of new Set([
      ...Object.keys(la.terms),
      ...Object.keys(lb.terms),
    ])) {
      terms[u] = lerp(la.terms[u] ?? 0, lb.terms[u] ?? 0, ep);
    }
    return ofTerms(terms);
  }
  const aa = asAngle(a);
  const ab = asAngle(b);
  if (aa && ab) return angle(lerp(aa.deg, ab.deg, ep));
  return clamp01(ep) >= 0.5 ? b : a;
}

/** The neutral value an `add` track starts and ends at (§5.4.2). */
export function neutral(like: Value, isScale: boolean): Value {
  if (isScale) return num(1);
  if (like.type === 'length') return ofTerms(new Terms());
  if (like.type === 'angle') return angle(0);
  return num(0);
}

/** Whether `add` is allowed for a value (numbers, lengths, angles). */
export function addable(v: Value): boolean {
  return v.type === 'number' || v.type === 'length' || v.type === 'angle';
}

/** Whether an `add` contribution `delta` can compose over `base`. */
export function addsTo(base: Value, delta: Value, isScale: boolean): boolean {
  if (isScale) return base.type === 'number' && delta.type === 'number';
  if (base.type === 'number' && delta.type === 'number') return true;
  if (isLengthLike(base) && isLengthLike(delta)) return true;
  return asAngle(base) !== null && asAngle(delta) !== null;
}

/** `base` plus an `add` contribution; for scale, a factor. */
export function addValue(base: Value, delta: Value, isScale: boolean): Value {
  // A sum can leave the property's range even when both terms are in it.
  const r = sum(base, delta, isScale);
  return r === base ? base : markBeyond(r, true, base);
}

function sum(base: Value, delta: Value, isScale: boolean): Value {
  if (isScale) {
    if (base.type === 'number' && delta.type === 'number')
      return num(base.n * delta.n);
    return base;
  }
  if (base.type === 'number' && delta.type === 'number') {
    // A counter's delta over the baseline, which has no format, brings its
    // own (§4.3).
    const format = base.format ?? delta.format;
    return format
      ? { type: 'number', n: base.n + delta.n, format }
      : num(base.n + delta.n);
  }
  const la = asLength(base);
  const lb = asLength(delta);
  if (la && lb) {
    const terms = ownTerms(la.terms);
    for (const [u, n] of Object.entries(lb.terms))
      terms[u] = (terms[u] ?? 0) + n;
    return ofTerms(terms);
  }
  const aa = asAngle(base);
  const ab = asAngle(delta);
  if (aa && ab) return angle(aa.deg + ab.deg);
  return base;
}

/** A length with each term negated, in its order. */
function negated(v: LengthValue): LengthValue {
  const terms = new Terms();
  for (const [u, n] of Object.entries(v.terms)) terms[u] = -n;
  return ofTerms(terms);
}

/** `base` plus or minus `amount`, for relative values (`'+=100'`). */
export function offsetValue(
  base: Value,
  amount: Value,
  sign: 1 | -1
): Value | null {
  const neg = (v: Value): Value =>
    v.type === 'number'
      ? num(-v.n)
      : v.type === 'length'
        ? negated(v)
        : v.type === 'angle'
          ? angle(-v.deg)
          : v;
  const d = sign === 1 ? amount : neg(amount);
  if (!compatible(base, d) || !addable(base) || !addable(d)) return null;
  // A relative end is checked against the page at bind, as a written one
  // is; it lies beyond the range only when its base does.
  // It is written as its base is, with the base's precision (§5.3.1).
  const r = withPrecision(
    markBeyond(sum(base, d, false), isBeyond(base), base),
    base.precision
  );
  return base.type === 'number' && base.format
    ? ({ ...r, format: base.format } as Value)
    : r;
}

function formatColor(
  v: {
    c: Rgba;
    text?: string;
    srgb?: boolean;
    wholeChannels?: true;
    byteAlpha?: true;
    oklab?: Oklab;
  },
  p: number
): string {
  if (v.text !== undefined) return v.text;
  const f = (n: number) => fmt(n, p);
  if (v.srgb) {
    const { r, g, b, alpha } = v.c;
    // Whole: the channel as written with the precision, then rounded, as
    // Chrome 115 rounds it when it parses it, so it draws as there (issue
    // 1, item 128).
    const ch = v.wholeChannels
      ? (x: number) => fmt(Number(f(Math.min(255, Math.max(0, x * 255)))), 0)
      : (x: number) => f(Math.min(255, Math.max(0, x * 255)));
    // In 255ths: the alpha as written with the precision, then rounded to
    // a 255th, as Chrome 115 rounds it when it parses it, and written with
    // the BYTE_ALPHA_DECIMALS that make newer Chromium draw that 255th
    // too (issue 1, item 153).
    const a = v.byteAlpha ? Math.round(Number(f(alpha)) * 255) / 255 : alpha;
    if (a === 1) return `rgb(${ch(r)} ${ch(g)} ${ch(b)})`;
    const at = v.byteAlpha ? fmt(a, BYTE_ALPHA_DECIMALS) : f(alpha);
    return `rgb(${ch(r)} ${ch(g)} ${ch(b)} / ${at})`;
  }
  const ok = v.oklab ?? rgbToOklab(v.c);
  return ok.alpha === 1
    ? `oklab(${f(ok.L)} ${f(ok.a)} ${f(ok.b)})`
    : `oklab(${f(ok.L)} ${f(ok.a)} ${f(ok.b)} / ${f(ok.alpha)})`;
}

function formatLength(v: LengthValue, p: number): string {
  if (v.text !== undefined) return v.text;
  const entries = Object.entries(v.terms).filter(([, n]) => n !== 0);
  if (entries.length === 0) return '0px';
  if (entries.length === 1) {
    const [u, n] = entries[0]!;
    return `${fmt(n, p)}${u}`;
  }
  let s = '';
  entries.forEach(([u, n], i) => {
    if (i === 0) s = `${fmt(n, p)}${u}`;
    else s += n < 0 ? ` - ${fmt(-n, p)}${u}` : ` + ${fmt(n, p)}${u}`;
  });
  return `calc(${s})`;
}

/**
 * Whether a space goes between two adjacent tokens, written `last` and `w`,
 * so they are not read as one (§5.3.3). Two numbers written without a
 * separator, where the second's sign stood in for one (`10-5`, `.5.5`), are
 * kept apart: when the first is written ending in a digit or `.` and the
 * second starts with a digit, `.` or `calc(`, so `10` and `0` are not
 * written `100`. After a unit nothing is added. Path data has a space
 * token between every two numbers of a segment (`pushPathTokens`), so
 * none meet here. A number and a colour are kept apart in
 * either order unless the first is written ending in `)`: `15px` and
 * `oklab(…)` are not `15pxoklab(…)`, nor `red` and `0.5px` `red0.5px`, nor
 * `#fff` and `5px` `#fff5px`. A `#` ends a number, so `10px#fff` stays.
 * A word before a colour written without `#` gets one too, when it ends
 * in a name character or an escape: `inset`, `café` or `a\31 ` and
 * `oklab(…)` are not `insetoklab(…)`, `caféoklab(…)` or `a\31 oklab(…)`
 * (a word ending in a bare hex escape, `a\31`, gets two: `joinTokens`).
 * A number the tokenizer read apart
 * from a name before it by its leading `.` or `+` (`inset.5px`,
 * `col2a.5fr`, `1em.5`) is always kept apart from the token before, as
 * tempo writes it with a digit, `-` or `calc(` first: `inset` and `0.7px`
 * are not `inset0.7px`, the ident `inset0` and `.7px`, nor `1em` and
 * `0.7` `1em0.7`, unit `em0`. Digits right after a name (`--s2`) are part
 * of its word and are written as given. A literal `.` before a number
 * written with a digit first gets one, as the point would start the
 * number: `1`, `.` and `3` are `1. 3`, not the number `1.3`, and `x`, `.`
 * and `7` are `x. 7`, not `x` and `.7`.
 */
function apart(prev: Token, last: string, t: Token, w: string): boolean {
  if (prev.k === 'num' && t.k === 'num')
    return t.glued === true || (/[\d.]$/.test(last) && /^[\d.a-z]/i.test(w));
  if (prev.k === 'num' && t.k === 'color')
    return !last.endsWith(')') && !w.startsWith('#');
  if (prev.k === 'color' && t.k === 'num') return !last.endsWith(')');
  if (prev.k === 'str' && t.k === 'num')
    return t.glued === true || (last.endsWith('.') && /^\d/.test(w));
  if (prev.k === 'str' && t.k === 'color')
    return nameBefore(last, last.length) && !w.startsWith('#');
  return false;
}

/** Whether `s` ends in an unescaped `\` and 1 to 6 hex digits. */
function endsInHexEscape(s: string): boolean {
  const m = /\\[0-9a-f]{1,6}$/i.exec(s);
  return m !== null && !escaped(s, m.index);
}

/**
 * A structured value's tokens written one after another, kept apart; `at`
 * is told where each token's text starts.
 */
function joinTokens(
  tokens: readonly Token[],
  write: (t: Token) => string,
  at?: (t: Token, start: number) => void
): string {
  let s = '';
  let prev: Token | undefined;
  // The previous token's written text, not the output so far, so the test
  // costs one token, not the length written (a minified path is all glued
  // numbers).
  let last = '';
  // How many backslashes the text ends with, and ended with before `last`,
  // counted as tokens are written: whether a `/` is escaped is read from
  // them, not from the text, which V8 flattens on each read (`1/ *` 40,000
  // times took 1.7 s to write; Opus, Fable, Sol, Astra).
  let run = 0;
  let runBefore = 0;
  for (const t of tokens) {
    const w = write(t);
    // A word ending in a hex escape takes the one space after it as part
    // of the escape, so it gets two: `a\31` and `0.7s` are `a\31  0.7s`,
    // not `a\31 0.7s`, the ident `a10` and `.7s`. A `/` token and a token
    // written with a `*` first would open a comment: `/` and `*` are written
    // `/ *`, not `/*`, which a fresh read of the text, and CSS, take for a
    // comment (`1px / * 2px`). An escaped `/` opens none.
    if (prev && apart(prev, last, t, w)) {
      s += prev.k === 'str' && endsInHexEscape(last) ? '  ' : ' ';
      run = 0;
    } else if (
      prev &&
      last === '/' &&
      w.startsWith('*') &&
      runBefore % 2 === 0
    ) {
      s += ' ';
      run = 0;
    }
    at?.(t, s.length);
    s += w;
    runBefore = run;
    let k = w.length;
    while (k > 0 && w.charCodeAt(k - 1) === 0x5c) k--;
    run = k === 0 ? run + w.length : w.length - k;
    prev = t;
    last = w;
  }
  return s;
}

/**
 * Writes a value as a CSS or attribute string, its numbers with its
 * precision's decimals (§5.3.1). Text a value keeps as given (an authored
 * end, a capture) is written as is.
 */
export function formatValue(v: Value): string {
  const p = precisionOf(v);
  switch (v.type) {
    case 'number':
      if (v.format) return String(v.format(v.n));
      return v.text ?? fmt(v.n, p);
    case 'length':
      return formatLength(v, p);
    case 'angle':
      return v.text ?? `${fmt(v.deg, p)}deg`;
    case 'color':
      return formatColor(v, p);
    case 'struct':
      return (
        v.text ??
        joinTokens(v.tokens, (t) =>
          t.k === 'str'
            ? t.s
            : t.k === 'num'
              ? `${fmt(t.n, p)}${t.unit}`
              : formatColor(t, p)
        )
      );
    case 'discrete':
      return v.text ?? String(v.v);
    case 'path':
      return v.text ?? formatPath(v, p);
  }
}

/**
 * A value as it shows, for comparing two values of one channel: its own
 * spelling dropped, each number rounded with the value's precision as
 * formatValue() writes it, a colour as its OKLab coordinates and alpha
 * (as a mixed colour is written) whatever space it is written in, a length
 * without its zero terms.
 */
function shownForm(v: Value): string {
  const p = precisionOf(v);
  const f = (n: number) => fmt(n, p);
  const color = (c: { c: Rgba; oklab?: Oklab }) => {
    const ok = c.oklab ?? rgbToOklab(c.c);
    return `${f(ok.L)} ${f(ok.a)} ${f(ok.b)} ${f(ok.alpha)}`;
  };
  switch (v.type) {
    case 'number':
      return v.format ? String(v.format(v.n)) : f(v.n);
    case 'length':
      return Object.entries(v.terms)
        .filter(([, n]) => f(n) !== '0' && f(n) !== '-0')
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([u, n]) => `${f(n)}${u}`)
        .join(' ');
    case 'angle':
      return f(v.deg);
    case 'color':
      return color(v);
    case 'struct':
      return v.tokens
        .map((t) =>
          t.k === 'str'
            ? t.s
            : t.k === 'num'
              ? `${f(t.n)}${t.unit}`
              : `color(${color(t)})`
        )
        .join('\u0000');
    case 'discrete':
      return String(v.v);
    case 'path':
      return formatPath(withoutText(v) as PathValue, p);
  }
}

/**
 * Whether two values of one channel show the same (§4.3, a check's
 * comparison, not the writer's): compared as values, not as spelled, so
 * `red`, `#f00` and a constant red tween's `rgb(255 0 0)` or `oklab()` are
 * the same. `absent` and null (nothing there: a missing attribute, a
 * baseline not read) are the same as each other and differ from any value,
 * the empty string included. Undefined when they can't be compared: values
 * of different kinds (a baseline read as a keyword or kept as written, as
 * an unparseable one is, under a number, a length or a colour).
 */
export function sameShown(
  a: Value | null,
  b: Value | null
): boolean | undefined {
  const none = (v: Value | null) => v === null || isAbsent(v);
  if (none(a) || none(b)) return none(a) && none(b);
  if (a!.type !== b!.type) return undefined;
  return shownForm(withoutFallback(a!)) === shownForm(withoutFallback(b!));
}

/**
 * A number, length, angle or structured value written with each number
 * inside `calc()`, which a CSS property accepts out of its range and clamps
 * (§5.3.4); null for a value that has no such form or already is one. In a
 * structured value a unitless 0 stays plain: it is a length there only as
 * written (`0 0 calc(-1px) red`).
 */
export function formatInCalc(v: Value): string | null {
  switch (v.type) {
    case 'number':
      return v.format ? null : `calc(${formatValue(v)})`;
    case 'angle':
      return `calc(${formatValue(v)})`;
    case 'length': {
      const s = formatValue(v);
      return s.startsWith('calc(') ? null : `calc(${s})`;
    }
    case 'struct': {
      const p = precisionOf(v);
      return joinTokens(v.tokens, (t) =>
        t.k === 'str'
          ? t.s
          : t.k === 'num'
            ? t.unit === '' && fmt(t.n, p) === '0'
              ? '0'
              : `calc(${fmt(t.n, p)}${t.unit})`
            : formatColor(t, p)
      );
    }
    default:
      return null;
  }
}

/** The plain number of a value, for tests and for `draw` targets. */
export function numberOf(v: Value): number {
  switch (v.type) {
    case 'number':
      return v.n;
    case 'length': {
      const entries = Object.entries(v.terms).filter(([, n]) => n !== 0);
      if (entries.length === 0) return 0;
      if (entries.length === 1) return entries[0]![1];
      return NaN;
    }
    case 'angle':
      return v.deg;
    default:
      return NaN;
  }
}

/** Whether every number in a value is finite (§5.3.3). */
export function finiteValue(v: Value): boolean {
  switch (v.type) {
    case 'number':
      return Number.isFinite(v.n);
    case 'length':
      return Object.values(v.terms).every(Number.isFinite);
    case 'angle':
      return Number.isFinite(v.deg);
    case 'struct':
      return v.tokens.every((t) => t.k !== 'num' || Number.isFinite(t.n));
    case 'path':
      return v.subpaths.every((sp) =>
        sp.segs.every((s) => s.every(Number.isFinite))
      );
    default:
      return true;
  }
}
