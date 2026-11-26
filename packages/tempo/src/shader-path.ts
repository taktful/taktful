/**
 * SVG path data against its grammar (SVG 2, §9.3.9). `new Path2D()` does not
 * check its string: it accepts `'nonsense'`, and draws a valid path followed
 * by garbage up to the error (measured), so a path texture checks the source
 * first (§5.11).
 */

// A Map, so a letter Object.prototype holds (`x` set on it) is not a
// command (#1).
const ARGS = new Map<string, number>([
  ['m', 2],
  ['l', 2],
  ['t', 2],
  ['h', 1],
  ['v', 1],
  ['c', 6],
  ['s', 4],
  ['q', 4],
  ['a', 7],
  ['z', 0],
]);

/**
 * The largest magnitude of a number in path data (§5.11): Chromium stops
 * parsing a path at a number past float32's range.
 */
export const PATH_NUMBER_MAX = 1e38;

const WSP = new Set([' ', '\t', '\n', '\r', '\f']);

class Cursor {
  i = 0;
  readonly s: string;
  constructor(s: string) {
    this.s = s;
  }
  get done(): boolean {
    return this.i >= this.s.length;
  }
  wsp(): void {
    while (!this.done && WSP.has(this.s[this.i]!)) this.i++;
  }
  /** `comma_wsp?`: white space, an optional comma, white space. */
  commaWsp(): void {
    this.wsp();
    if (this.s[this.i] === ',') {
      this.i++;
      this.wsp();
    }
  }
  /**
   * A finite number, or null (the cursor unmoved). A point needs a digit
   * after it (`40.` is refused), as Chromium's parser does (measured), and
   * its magnitude is at most 1e38: Chromium stops parsing a path at a
   * number past float32's range (1e39 and a 39-digit 3.4…e38 did not
   * parse, 3.4e38 did; measured), so the bound sits safely under it.
   */
  number(nonNegative = false): number | null {
    const re = nonNegative
      ? /\+?(?:\d*\.\d+|\d+)(?:[eE][+-]?\d+)?/y
      : /[+-]?(?:\d*\.\d+|\d+)(?:[eE][+-]?\d+)?/y;
    re.lastIndex = this.i;
    const m = re.exec(this.s);
    if (!m) return null;
    const n = Number(m[0]);
    if (!Number.isFinite(n) || Math.abs(n) > PATH_NUMBER_MAX) return null;
    this.i = re.lastIndex;
    return n;
  }
  flag(): number | null {
    const c = this.s[this.i];
    if (c === '0' || c === '1') {
      this.i++;
      return c === '1' ? 1 : 0;
    }
    return null;
  }
}

/** One argument group of a command, or null. */
function group(c: Cursor, cmd: string, signedRadii: boolean): number[] | null {
  const n = ARGS.get(cmd)!;
  const out: number[] = [];
  for (let k = 0; k < n; k++) {
    if (k > 0) c.commaWsp();
    let v: number | null;
    if (cmd === 'a' && (k === 3 || k === 4)) v = c.flag();
    else if (cmd === 'a' && (k === 0 || k === 1)) v = c.number(!signedRadii);
    else v = c.number();
    if (v === null) return null;
    out.push(v);
  }
  return out;
}

/**
 * One command of path data with one argument group, as written: its letter
 * (upper case absolute, lower case relative) and its numbers. A command
 * written with several groups is several of these; `Z` has none.
 */
export interface PathCommand {
  readonly cmd: string;
  readonly args: readonly number[];
  /**
   * A group after the command's first, written without its letter. Always
   * written, false on a first group, so a destructured `repeat` never reads
   * `Object.prototype` (Fable).
   */
  readonly repeat: boolean;
}

/** How far the grammar is widened. */
export interface PathGrammarOptions {
  /**
   * Accept a signed arc radius (`A-5 5 0 0 1 10 10`), as Chromium does,
   * drawing it with its absolute value (SVG 2, §9.5.1). SVG 2's grammar
   * writes the radii as an unsigned `number` and refuses it, and so do
   * shader textures and `customEase` (§5.11, §5.3.5); the path-data test
   * and morph accept it (§5.3.3, §5.12). The radius is returned as
   * written.
   */
  readonly signedRadii?: boolean;
}

/**
 * Path data read by SVG 2's grammar, one entry per argument group, or null
 * when `d` is not path data; the empty source is not.
 */
export function parsePathData(
  d: string,
  options: PathGrammarOptions = {}
): PathCommand[] | null {
  // Own only: the default `{}` would read Object.prototype's (#1).
  const signed =
    Object.hasOwn(options, 'signedRadii') && options.signedRadii === true;
  const c = new Cursor(d);
  c.wsp();
  if (c.done) return null;
  const out: PathCommand[] = [];
  let first = true;
  while (!c.done) {
    const ch = c.s[c.i]!;
    const cmd = ch.toLowerCase();
    if (!ARGS.has(cmd) || (first && cmd !== 'm')) return null;
    first = false;
    c.i++;
    c.wsp();
    if (cmd === 'z') {
      out.push({ cmd: ch, args: [], repeat: false });
      continue;
    }
    // One or more argument groups, separated by comma_wsp.
    let args = group(c, cmd, signed);
    if (!args) return null;
    out.push({ cmd: ch, args, repeat: false });
    for (;;) {
      const save = c.i;
      c.commaWsp();
      if (c.done || /[a-zA-Z]/.test(c.s[c.i]!)) {
        // A trailing comma is not allowed before a command or the end.
        if (c.s.slice(save, c.i).includes(',')) return null;
        break;
      }
      args = group(c, cmd, signed);
      if (!args) return null;
      out.push({ cmd: ch, args, repeat: true });
    }
    c.wsp();
  }
  return out;
}

/** Whether `d` is path data by SVG 2's grammar; the empty source is not. */
export function isPathData(
  d: string,
  options: PathGrammarOptions = {}
): boolean {
  return parsePathData(d, options) !== null;
}
