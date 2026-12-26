import {
  bindError,
  buildError,
  checkKeyList,
  isArray,
  notPlain,
  ownCopy,
  ownEntries,
  shownValue,
} from './errors.ts';
import {
  morphKey,
  type MorphBinding,
  type MorphCheck,
  type MorphChecked,
  type MorphPairing,
  type MorphSlot,
  type MorphSpec,
} from './model.ts';
import {
  cutSide,
  matchRow,
  measure,
  paramAt,
  reversed as reversedSegs,
  revCubic,
  rowMisfit,
  splitAt,
  tie,
  type Measured,
  type Row,
  type Seg,
} from './morph-match.ts';
import { closingSliver, normalisePath, type Cubic } from './path-geometry.ts';
import type { HeldSubpath, PathCss, PathValue, Value } from './values.ts';

/**
 * Morph (§5.12): makes any two paths match, by a function of the two end
 * values and the options alone. Step 1 normalises both ends; step 2 pairs
 * subpaths by area, or by segment count where a captured path has grown long;
 * step 4 chooses directions by units, so neither end's filled region changes;
 * step 5 collapses partner-less subpaths into their host's partner. Two
 * closed subpaths are then matched (step 6b, `morph-match.ts`): joined where
 * their outlines look alike, and both cut at every joint of either. The
 * other pairs are aligned: step 3 cuts the side with fewer segments to equal
 * counts and step 6a rotates starts. Both give a row of positions, which
 * cuts the pair; step 7 writes. Checking (steps 1 and 2, the rules, the pins,
 * the cap) and pairing (steps 3 to 6) are separate: the check is cheap and
 * runs at bind and at every capture, the pairing when a value between the
 * ends is first needed.
 *
 * Core reaches this module only through the `morph()` object a track
 * carries, so a program that never morphs loads no path geometry.
 *
 * Every comparison with a tolerance is one of ten rules: T (two values tie
 * within 1e-9 of the larger), Z (an area within 1e-9 of its box is 0), V (a
 * vote that cancels within 1e-9) and E (ends that meet within rounding); and
 * in Match P (places within 1e-9 of a turn), U (coordinates within 1e-12 of
 * a scaled box), A (directions in line within a sine of 1e-9), C (costs
 * within 1e-9 a sample), R (the nearest joint at 7/8 of the next one's
 * distance or less) and S (a box with no width, 1e-9 of its length). The
 * values compared use only `+ − × ÷` and `Math.sqrt`, in the orders given,
 * so without arcs every decision is the same on every engine.
 */

// --- Rules -------------------------------------------------------------------

const REL = 1e-9;
/** Normalised coordinates beyond this are refused, so every sum is finite. */
const COORD_MAX = 1e150;
const EPS = 2 ** -52;
/** The cap in segments: of an authored end, and of the path between two. */
const CAP = 1000;
/** The cap of a captured morph's value, and of the path from or to one. */
const CAP_HELD = 2000;
const capText = (n: number): string => (n === CAP ? '1,000' : '2,000');

/** The first index whose value ties with the exact greatest. */
function argmaxTie(vals: ArrayLike<number>): number {
  let m = -Infinity;
  for (let i = 0; i < vals.length; i++) if (vals[i]! > m) m = vals[i]!;
  for (let i = 0; i < vals.length; i++) if (tie(vals[i]!, m)) return i;
  return 0;
}

/** The first index whose value ties with the exact least. */
function argminTie(vals: ArrayLike<number>): number {
  let m = Infinity;
  for (let i = 0; i < vals.length; i++) if (vals[i]! < m) m = vals[i]!;
  for (let i = 0; i < vals.length; i++) if (tie(vals[i]!, m)) return i;
  return 0;
}

// --- Cubics ------------------------------------------------------------------

/**
 * `s` in `k` pieces of equal length (step 3), with the parameters the pieces
 * start at. The cut parameters are made ordered, each raised to the one
 * before when lower, a guard against rounding: two cuts within the
 * inversion's stop or `t`'s resolution of each other (beside a cusp) can come
 * out of order; a cut at the one before gives a piece of one point. A segment
 * that measures 0 is cut at `j/k`.
 */
function splitEqual(
  s: Seg,
  k: number,
  m: Measured
): { segs: Seg[]; ts: number[] } {
  const L = m.total;
  const segs: Seg[] = [];
  const ts = [0];
  let rest = s;
  let t0 = 0;
  for (let j = 1; j < k; j++) {
    const t = Math.min(1, L ? paramAt(s, m, (j * L) / k) : j / k);
    if (!(t > t0)) {
      const x = rest[0]!;
      const y = rest[1]!;
      segs.push([x, y, x, y, x, y, x, y]);
      ts.push(t0);
      continue;
    }
    const [a, b] = splitAt(rest, (t - t0) / (1 - t0));
    segs.push(a);
    ts.push(t);
    rest = b;
    t0 = t;
  }
  segs.push(rest);
  return { segs, ts };
}

/** A cubic's share of the signed area, `½∮(x dy − y dx)`, its points relative to `(ox, oy)`. */
function cubicArea(s: Seg, ox: number, oy: number): number {
  const x0 = s[0]! - ox;
  const y0 = s[1]! - oy;
  const x1 = s[2]! - ox;
  const y1 = s[3]! - oy;
  const x2 = s[4]! - ox;
  const y2 = s[5]! - oy;
  const x3 = s[6]! - ox;
  const y3 = s[7]! - oy;
  return (
    (3 *
      ((y3 - y0) * (x1 + x2) -
        (x3 - x0) * (y1 + y2) +
        y1 * (x0 - x2) -
        x1 * (y0 - y2) +
        y3 * (x2 + x0 / 3) -
        x3 * (y2 + y0 / 3))) /
    20
  );
}

// --- Subpaths ----------------------------------------------------------------

type Box = readonly [number, number, number, number];

/** A subpath after step 1, with what later steps read. */
interface Sub {
  readonly segs: readonly Seg[];
  readonly z: boolean;
  readonly closed: boolean;
  /** The control box and its centre, taken in step 1 and used by every later step. */
  readonly box: Box;
  readonly c: readonly [number, number];
  /** The signed area by rule Z, and whether it is exactly collinear. */
  area: number;
  straight: boolean;
}

function boxOf(segs: readonly Seg[]): Box {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const s of segs)
    for (let i = 0; i < 8; i += 2) {
      const x = s[i]!;
      const y = s[i + 1]!;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  return [x0, y0, x1, y1];
}

/** What the check computed, for tests: the subpaths whose area it took. */
const counts = { areas: 0 };

/** The signed area relative to the subpath's centre: its segments in order, then the closing line. */
function areaLocal(sp: Sub): number {
  const [ox, oy] = sp.c;
  let a = 0;
  for (const s of sp.segs) a += cubicArea(s, ox, oy);
  const f = sp.segs[0]!;
  const l = sp.segs[sp.segs.length - 1]!;
  a += ((l[6]! - ox) * (f[1]! - oy) - (f[0]! - ox) * (l[7]! - oy)) / 2;
  return a;
}

/** Rule Z and exact collinearity: step 2's and step 4's inputs. */
function measureSub(sp: Sub): void {
  counts.areas++;
  const raw = areaLocal(sp);
  const [x0, y0, x1, y1] = sp.box;
  sp.area = Math.abs(raw) <= REL * (x1 - x0) * (y1 - y0) ? 0 : raw;
  sp.straight = isCollinear(sp.segs);
}

const f64 = new Float64Array(1);
const u32 = new Uint32Array(f64.buffer);

/** A double as an exact integer multiple of 2⁻¹⁰⁷⁴. */
function exact(x: number): bigint {
  f64[0] = x;
  const hi = u32[1]!;
  const lo = u32[0]!;
  const e = (hi >>> 20) & 0x7ff;
  let m = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
  if (e) m |= 1n << 52n;
  const v = m << BigInt(e ? e - 1 : 0);
  return hi >>> 31 ? -v : v;
}

/**
 * Exactly collinear (step 4): with `p₀` the first point and `q` the first
 * control point other than it, `(p − p₀) × (q − p₀)` is exactly 0 for every
 * control point `p`, in exact arithmetic, every double being a dyadic
 * rational. A subpath of one point is collinear. A rounded cross product
 * beyond its error bound answers most subpaths; the rest are decided in
 * integers.
 */
function isCollinear(segs: readonly Seg[]): boolean {
  const x0 = segs[0]![0]!;
  const y0 = segs[0]![1]!;
  let qx: number | null = null;
  let qy = 0;
  for (const s of segs) {
    for (let i = 0; i < 8; i += 2) {
      if (s[i] !== x0 || s[i + 1] !== y0) {
        qx = s[i]!;
        qy = s[i + 1]!;
        break;
      }
    }
    if (qx !== null) break;
  }
  if (qx === null) return true;
  const ux = qx - x0;
  const uy = qy - y0;
  const pending: number[] = [];
  for (const s of segs) {
    for (let i = 0; i < 8; i += 2) {
      const px = s[i]!;
      const py = s[i + 1]!;
      const vx = px - x0;
      const vy = py - y0;
      const cr = vx * uy - vy * ux;
      // Each difference rounds by ε of its size, each product and their
      // difference by ε more: 8ε of the terms bounds the error, and an
      // absolute term covers products that underflow.
      const bound =
        8 * EPS * (Math.abs(vx * uy) + Math.abs(vy * ux)) +
        8 *
          EPS *
          (Math.abs(x0) + Math.abs(px) + Math.abs(qx)) *
          (Math.abs(uy) + Math.abs(vy)) +
        8 *
          EPS *
          (Math.abs(y0) + Math.abs(py) + Math.abs(qy)) *
          (Math.abs(ux) + Math.abs(vx)) +
        64 * Number.MIN_VALUE;
      if (Math.abs(cr) > bound) return false;
      pending.push(px, py);
    }
  }
  const X0 = exact(x0);
  const Y0 = exact(y0);
  const UX = exact(qx) - X0;
  const UY = exact(qy) - Y0;
  for (let i = 0; i < pending.length; i += 2) {
    if (
      (exact(pending[i]!) - X0) * UY - (exact(pending[i + 1]!) - Y0) * UX !==
      0n
    )
      return false;
  }
  return true;
}

// --- Ends --------------------------------------------------------------------

const BOXES = new Set([
  'border-box',
  'padding-box',
  'content-box',
  'margin-box',
  'fill-box',
  'stroke-box',
  'view-box',
]);

/** One end, read: path data or a held value, and on CSS its `path()`. */
interface End {
  readonly d: string | null;
  readonly held: readonly HeldSubpath[] | null;
  /** The fill rule written in `path()`, lower case, or null. */
  readonly rule: string | null;
  /** The geometry box written, lower case, or null. */
  readonly box: string | null;
  readonly boxFirst: boolean;
  /** Read from a `path()`. */
  readonly css: boolean;
}

/**
 * A value's text as tempo holds it: its own text, or a structured value's
 * tokens with every number at full precision (a capture of a value between
 * two matching paths).
 */
function textOf(v: Value): string | null {
  if (v.text !== undefined) return v.text;
  switch (v.type) {
    case 'discrete':
      return typeof v.v === 'string' ? v.v : null;
    case 'struct': {
      let s = '';
      let lastNum = false;
      for (const t of v.tokens) {
        if (t.k === 'num') {
          // Two numbers side by side are kept apart, so `1e1` and `.5` stay two.
          s += `${lastNum ? ' ' : ''}${String(t.n)}${t.unit}`;
          lastNum = t.unit === '';
        } else {
          s += t.k === 'str' ? t.s : (t.text ?? '');
          lastNum = false;
        }
      }
      return s;
    }
    default:
      return null;
  }
}

const PATH_FN =
  /^(?:([a-z-]+)\s+)?path\(\s*(?:([a-z]+)\s*,\s*)?(?:"([^"]*)"|'([^']*)')\s*\)\s*([a-z-]+)?$/i;

/**
 * `[box] path([rule,] "data") [box]`, with either quote; null when it is not
 * one, or has a rule or a box the slot does not take.
 */
function parseCssPath(
  text: string,
  allowRule: boolean,
  allowBox: boolean
): End | null {
  const m = PATH_FN.exec(text.trim());
  if (!m) return null;
  const before = m[1]?.toLowerCase() ?? null;
  const rule = m[2]?.toLowerCase() ?? null;
  const after = m[5]?.toLowerCase() ?? null;
  if (
    rule !== null &&
    (!allowRule || (rule !== 'nonzero' && rule !== 'evenodd'))
  )
    return null;
  if (before !== null && after !== null) return null;
  const box = before ?? after;
  if (box !== null && (!allowBox || !BOXES.has(box))) return null;
  return {
    d: m[3] ?? m[4]!,
    held: null,
    rule,
    box,
    boxFirst: before !== null,
    css: true,
  };
}

/** An end of a morph on a slot, or the reason it is not path data there. */
function readEnd(v: Value | string, slot: MorphSlot | 'plan'): End | string {
  if (typeof v !== 'string' && v.type === 'path') {
    const css = v.css;
    return {
      d: null,
      held: v.subpaths,
      rule: css?.rule ?? null,
      box: css?.box ?? null,
      boxFirst: css?.boxFirst ?? false,
      css: css !== null,
    };
  }
  const text = typeof v === 'string' ? v : textOf(v);
  const shown =
    text === null
      ? 'a value that is not path data'
      : JSON.stringify(text.length > 60 ? text.slice(0, 57) + '...' : text);
  if (text === null) return shown;
  const isFn = /^\s*(?:[a-z-]+\s+)?path\(/i.test(text);
  if (slot === 'data' || (slot === 'plan' && !isFn)) {
    return {
      d: text,
      held: null,
      rule: null,
      box: null,
      boxFirst: false,
      css: false,
    };
  }
  const end = parseCssPath(
    text,
    slot === 'clip-path' || slot === 'plan',
    slot !== 'd'
  );
  if (end?.box === 'margin-box' && slot === 'offset-path')
    return `${shown} has margin-box, which offset-path's <coord-box> does not take`;
  if (end) return end;
  return `${shown} is not a path() value${slot === 'clip-path' ? ' (polygon(), shape() and none do not morph)' : ''}`;
}

class Misfit extends Error {
  /**
   * A misfit that drops the pins, with a warning (§5.12): `'count'` where the
   * subpaths then pair by segment count.
   */
  readonly geometry: boolean | 'count';
  /** The segment cap that is passed: an end's, or the written path's. */
  readonly limit: 'from' | 'to' | 'written' | undefined;
  /** Where one end alone passes its cap: its count and the cap, for people. */
  readonly over: string | undefined;
  constructor(
    message: string,
    geometry: boolean | 'count' = false,
    limit?: 'from' | 'to' | 'written',
    over?: string
  ) {
    super(message);
    this.geometry = geometry;
    this.limit = limit;
    this.over = over;
  }
}

/**
 * Step 1 on one end, up to rule E: normalised (or taken as held), a lone `M`
 * dropped, `M x y Z` one zero-length segment, a coordinate outside ±1e150 or
 * not a number refused before rule E.
 */
function stepOne(end: End, name: string): Sub[] {
  const guard = (segs: readonly Seg[]) => {
    for (const s of segs)
      for (const v of s)
        if (!(Math.abs(v) <= COORD_MAX))
          throw new Misfit(
            `${name} has a coordinate outside ±1e150 once normalised, or one that is not a number`
          );
  };
  const out: Sub[] = [];
  if (end.held) {
    // A capture of a morph between its ends: already normalised, with the
    // segments and closure of the pairing that wrote it.
    for (const h of end.held) {
      const segs = h.segs.map((s) => [...s]);
      guard(segs);
      const box = boxOf(segs);
      out.push({
        segs,
        z: h.z,
        closed: h.closed,
        box,
        c: [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2],
        area: 0,
        straight: false,
      });
    }
    return out;
  }
  // A signed arc radius is taken, drawn by its absolute value (§5.12).
  const all = normalisePath(end.d!, { signedRadii: true });
  if (!all) throw new Misfit(`${name} is not path data (SVG 2, §9.3.9)`);
  for (const sp of all) {
    let segs: Seg[] = sp.segs.map((s) => [...s]);
    if (segs.length === 0) {
      if (!sp.z) continue;
      const [x, y] = sp.start;
      segs = [[x, y, x, y, x, y, x, y]];
    }
    guard(segs);
    let box = boxOf(segs);
    // Rule E: near the first point within rounding.
    const { near, sliver } = closingSliver(segs, sp.start, sp.z);
    if (sliver) {
      segs.pop();
      box = boxOf(segs);
    }
    const e = segs[segs.length - 1]!;
    out.push({
      segs,
      z: sp.z,
      closed: sp.z || near(e[6]!, e[7]!),
      box,
      c: [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2],
      area: 0,
      straight: false,
    });
  }
  return out;
}

/** Step 2's ranking: the first in order tying with the greatest `|area|`, repeatedly. */
function rankByArea(subs: readonly Sub[]): number[] {
  const left = subs.map((_, i) => i);
  const out: number[] = [];
  const a = new Float64Array(subs.length);
  while (left.length) {
    for (let j = 0; j < left.length; j++) a[j] = Math.abs(subs[left[j]!]!.area);
    const r = argmaxTie(a.subarray(0, left.length));
    out.push(left[r]!);
    left.splice(r, 1);
  }
  return out;
}

/**
 * The other pairing of step 2: by the rank of the subpaths' segment counts,
 * greatest first, equal counts in the order by area. `least` is the count the
 * written path then has, which no other pairing goes below.
 */
function rankByCount(
  F: readonly Sub[],
  T: readonly Sub[],
  rf: readonly number[],
  rt: readonly number[]
): { partner: (number | null)[]; least: number } {
  const ranked = (subs: readonly Sub[], order: readonly number[]) =>
    [...order].sort((i, j) => subs[j]!.segs.length - subs[i]!.segs.length);
  const f = ranked(F, rf);
  const t = ranked(T, rt);
  const partner = F.map((): number | null => null);
  let least = 0;
  for (let r = 0; r < Math.max(f.length, t.length); r++) {
    least += Math.max(
      r < f.length ? F[f[r]!]!.segs.length : 0,
      r < t.length ? T[t[r]!]!.segs.length : 0
    );
    if (r < f.length && r < t.length) partner[f[r]!] = t[r]!;
  }
  return { partner, least };
}

const meets = (a: Box, b: Box): boolean =>
  a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
const within = (a: Box, b: Box): boolean =>
  b[0] <= a[0] && b[1] <= a[1] && a[2] <= b[2] && a[3] <= b[3];

/**
 * Step 4's units of one end, each named by its first subpath: under
 * `nonzero`, boxes that meet, joined transitively, an exactly collinear
 * subpath alone; under `evenodd` and `none`, each subpath alone.
 */
function unitsOf(subs: readonly Sub[], fillRule: FillRule): number[] {
  const n = subs.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (i: number): number =>
    parent[i] === i ? i : (parent[i] = find(parent[i]!));
  if (fillRule === 'nonzero')
    for (let i = 0; i < n; i++)
      for (let j = i + 1; j < n; j++)
        if (
          !subs[i]!.straight &&
          !subs[j]!.straight &&
          meets(subs[i]!.box, subs[j]!.box)
        )
          parent[find(i)] = find(j);
  const first = new Map<number, number>();
  return subs.map((_, i) => {
    const r = find(i);
    if (!first.has(r)) first.set(r, i);
    return first.get(r)!;
  });
}

// --- Options -----------------------------------------------------------------

export type FillRule = 'nonzero' | 'evenodd' | 'none';
export type Orient = 'auto' | 'keep';

/** Every decision of a morph (§5.12), as `morphPlan` returns it. */
export interface MorphPlan {
  orient: Orient;
  fillRule: FillRule;
  /** Per `from` subpath: its `to` partner, or null. */
  order: (number | null)[];
  /** Per subpath of each end: reversed. */
  reverse: { from: boolean[]; to: boolean[] };
  /**
   * Per `from` subpath: which point of `from` meets which of `to`, as
   * `[from position, to position]` in drawing order, or null without a
   * partner. A position `i + t` is the point at `t` of segment `i`, counted
   * after `reverse`, so an integer is a segment's start. Both paths are cut
   * at every entry, and each entry starts one written segment.
   */
  match: ([number, number][] | null)[];
  /** Per subpath of each end: a partner-less subpath's host at that end, or null. */
  host: { from: (number | null)[]; to: (number | null)[] };
  /** Each end's segment counts after step 1. */
  segments: { from: number[]; to: number[] };
  /** Whether step 1 found each subpath closed. */
  closed: { from: boolean[]; to: boolean[] };
}

/** `morph`'s options: any of a plan's fields, which pin those decisions. */
export interface MorphOptions {
  orient?: Orient;
  fillRule?: FillRule;
  order?: readonly (number | null)[];
  reverse?: {
    readonly from: readonly boolean[];
    readonly to: readonly boolean[];
  };
  /** Null searches; a row names every segment start of both subpaths. */
  match?: readonly (readonly (readonly [number, number])[] | null)[];
  host?: {
    readonly from: readonly (number | null)[];
    readonly to: readonly (number | null)[];
  };
  segments?: {
    readonly from: readonly number[];
    readonly to: readonly number[];
  };
  closed?: {
    readonly from: readonly boolean[];
    readonly to: readonly boolean[];
  };
}

/** Checked options, copied: nothing an author changes later reaches them. */
interface Opts {
  readonly orient: Orient | undefined;
  readonly fillRule: FillRule | undefined;
  readonly order: readonly (number | null)[] | undefined;
  readonly reverse:
    | { readonly from: readonly boolean[]; readonly to: readonly boolean[] }
    | undefined;
  readonly match: readonly (Readonly<Row> | null)[] | undefined;
  readonly host:
    | {
        readonly from: readonly (number | null)[];
        readonly to: readonly (number | null)[];
      }
    | undefined;
  readonly segments:
    | { readonly from: readonly number[]; readonly to: readonly number[] }
    | undefined;
  readonly closed:
    | { readonly from: readonly boolean[]; readonly to: readonly boolean[] }
    | undefined;
}

const OPTION_KEYS = [
  'orient',
  'fillRule',
  'order',
  'reverse',
  'match',
  'host',
  'segments',
  'closed',
];

const isIndex = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0;

/**
 * The options' types (§5.12), a build error otherwise: entries of `order`
 * and `host` non-negative integers or null, of `match` arrays of
 * `[from position, to position]` or null, of `segments` non-negative
 * integers, of `reverse` and `closed` booleans; `host` only with `order`;
 * under `orient: 'keep'` no `reverse` but falses.
 */
function checkOptions(fn: string, options: unknown): Opts {
  const fail = (why: string): never => {
    throw buildError(`${fn}: ${why}`);
  };
  if (options === undefined) options = {};
  // A plain object of any realm (§5.12); a revoked Proxy, or one whose
  // getPrototypeOf throws, is refused as a value of the wrong type.
  const notOptions = notPlain(options);
  if (notOptions !== undefined)
    return fail(`options must be a plain object, got ${notOptions}`);
  // The keys are checked before any value is read (§4.3).
  const o = ownCopy(options, (keys) => {
    for (const k of ['start', 'pieces'])
      if (keys.includes(k))
        fail(
          `${k} is no longer an option; pin with match, from a new morphPlan()`
        );
    checkKeyList(fn, keys, OPTION_KEYS);
  });
  const list = <T>(
    name: string,
    v: unknown,
    ok: (x: unknown) => boolean,
    what: string
  ): T[] => {
    if (!isArray(v))
      return fail(`${name} must be an array, got ${shownValue(v)}`);
    return ownEntries(v, (x, i) => {
      if (!ok(x)) fail(`${name}[${i}] must be ${what}, got ${shownValue(x)}`);
    }) as T[];
  };
  const ends = <T>(
    name: string,
    v: unknown,
    ok: (x: unknown) => boolean,
    what: string
  ): { from: T[]; to: T[] } => {
    const not = notPlain(v);
    if (not !== undefined)
      return fail(`${name} must be { from, to }, got ${not}`);
    // The keys are checked before any value is read.
    const e = ownCopy(v, (keys) => {
      for (const k of keys)
        if (k !== 'from' && k !== 'to')
          fail(`${name} takes from and to, not ${JSON.stringify(k)}`);
    });
    return {
      from: list<T>(`${name}.from`, e.from, ok, what),
      to: list<T>(`${name}.to`, e.to, ok, what),
    };
  };
  const indexOrNull = (x: unknown) => x === null || isIndex(x);
  const orient = o.orient;
  if (orient !== undefined && orient !== 'auto' && orient !== 'keep')
    fail(`orient must be 'auto' or 'keep', got ${shownValue(orient)}`);
  const fillRule = o.fillRule;
  if (
    fillRule !== undefined &&
    fillRule !== 'nonzero' &&
    fillRule !== 'evenodd' &&
    fillRule !== 'none'
  )
    fail(
      `fillRule must be 'nonzero', 'evenodd' or 'none', got ${shownValue(fillRule)}`
    );
  const has = (k: string) => o[k] !== undefined;
  const out: Opts = {
    orient: orient as Orient | undefined,
    fillRule: fillRule as FillRule | undefined,
    order: has('order')
      ? list<number | null>(
          'order',
          o.order,
          indexOrNull,
          'a non-negative integer or null'
        )
      : undefined,
    reverse: has('reverse')
      ? ends<boolean>(
          'reverse',
          o.reverse,
          (x) => typeof x === 'boolean',
          'a boolean'
        )
      : undefined,
    match: has('match')
      ? list<unknown>('match', o.match, () => true, '').map((row, i) => {
          // Each row and entry is read once into a copy, which is checked
          // and kept, so a getter can't answer the two differently.
          if (row === null) return null;
          if (!isArray(row))
            return fail(
              `match[${i}] must be an array of [from position, to position] or null, got ${shownValue(row)}`
            );
          return ownEntries(row).map((e, k): [number, number] => {
            const bad = (v: unknown): never =>
              fail(
                `match[${i}][${k}] must be [from position, to position], two finite numbers of at least 0, got ${shownValue(v)}`
              );
            if (!isArray(e)) return bad(e);
            const at = ownEntries(e, (x) => {
              if (!(typeof x === 'number' && Number.isFinite(x) && x >= 0))
                bad(x);
            }) as number[];
            if (at.length !== 2) return bad(e);
            // -0 is 0, and a plan that has passed through JSON says so.
            return [at[0]! + 0, at[1]! + 0];
          });
        })
      : undefined,
    host: has('host')
      ? ends<number | null>(
          'host',
          o.host,
          indexOrNull,
          'a non-negative integer or null'
        )
      : undefined,
    segments: has('segments')
      ? ends<number>('segments', o.segments, isIndex, 'a non-negative integer')
      : undefined,
    closed: has('closed')
      ? ends<boolean>(
          'closed',
          o.closed,
          (x) => typeof x === 'boolean',
          'a boolean'
        )
      : undefined,
  };
  if (out.host && !out.order)
    fail('host needs order: a plan pins its hosts for its pairing');
  if (out.orient === 'keep') {
    if (out.reverse && [...out.reverse.from, ...out.reverse.to].some(Boolean))
      fail(
        "reverse with orient: 'keep', which reverses nothing; give false for each subpath"
      );
  }
  return Object.freeze(out);
}

const NO_PINS = {
  order: undefined,
  reverse: undefined,
  match: undefined,
  host: undefined,
  segments: undefined,
  closed: undefined,
};

// --- The check ---------------------------------------------------------------

interface Checked extends MorphChecked {
  readonly F: readonly Sub[];
  readonly T: readonly Sub[];
  readonly unitF: readonly number[];
  readonly unitT: readonly number[];
  /** Per `from` subpath, its partner: pinned, by area or by segment count. */
  readonly partner: readonly (number | null)[];
  /** The options the fit gives: the pins, or none after a drop. */
  readonly opts: Opts;
  readonly fillRule: FillRule;
  readonly keep: boolean;
  /** The `path()` the written value goes in: the `to` end's. */
  readonly css: PathCss | null;
  /** An end is a held value, whose short joints Match drops where it can. */
  readonly held: boolean;
  /** Match's samples per outline, or 0 where every pair is aligned. */
  readonly samples: number;
  /** The estimate of the pairing's time, in ms, for idle work. */
  readonly ms: number;
}

/**
 * Match's samples per outline, by the path's number of pairs to match, so
 * that the whole search is at most 262,144 squared distances; 0 for more
 * pairs than are matched.
 */
const samplesFor = (pairs: number): number =>
  pairs <= 16 ? 128 : pairs <= 64 ? 64 : 0;

/**
 * The pairing's time, estimated from counts: ms per segment that measuring,
 * joining and cutting may write, and ms per squared distance of the offset
 * search. The two are set from the cases of `morph-cost.test.ts`: at or over
 * each one there, and at the limits within one idle period of 50 ms. It is
 * not a bound on the time: curves whose handles are hundreds of times the
 * size of the shape can take two to three times their estimate, as they did
 * before outlines were matched. Constants that covered them would leave no
 * large morph for idle work.
 */
const MATCH_MS_PER_SEGMENT = 0.04;
const MATCH_MS_PER_DISTANCE = 0.00002;
/** An aligned path's time: ms per written segment, and the most it asks for. */
const ALIGN_MS_PER_SEGMENT = 0.025;
const ALIGN_MS_MAX = 45;

/** Whether a pair is matched, if its directions agree: both closed, neither of no area. */
const matchable = (f: Sub, t: Sub, keep: boolean): boolean =>
  !keep && f.closed && t.closed && f.area !== 0 && t.area !== 0;

/** The written path's count, from the check's counts alone. */
interface Counts {
  /** With every pair aligned that has no row: the least it can be. */
  readonly min: number;
  /** With every pair matched that may be: the most it can be. */
  readonly bound: number;
  /** The pairs that may be matched. */
  readonly pairs: number;
}

function countWritten(
  F: readonly Sub[],
  T: readonly Sub[],
  partner: readonly (number | null)[],
  rows: Opts['match'],
  keep: boolean
): Counts {
  let min = 0;
  let bound = 0;
  let pairs = 0;
  const taken = new Set(partner);
  F.forEach((f, i) => {
    const j = partner[i] ?? null;
    const n = f.segs.length;
    const m = j === null ? 0 : T[j]!.segs.length;
    const row = rows?.[i];
    if (row) {
      min += row.length;
      bound += row.length;
      return;
    }
    const may = j !== null && matchable(f, T[j]!, keep);
    if (may) pairs++;
    min += Math.max(n, m);
    bound += may ? n + m : Math.max(n, m);
  });
  T.forEach((t, j) => {
    if (taken.has(j)) return;
    min += t.segs.length;
    bound += t.segs.length;
  });
  return { min, bound, pairs };
}

/**
 * The check (§5.12): steps 1 and 2 on both ends, refusing a coordinate
 * outside ±1e150 and an end over the cap before any area; the fill rules and
 * geometry boxes; the pins, the geometry misfits first; then the written
 * count against the cap, on the pairing the fit gives, and whether its pairs
 * are matched. A geometry misfit drops every pin and checks again; anything
 * else that fails is a `Misfit`.
 */
function check(
  from: End,
  to: End,
  options: Opts,
  slot: MorphSlot | 'plan'
): { checked: Checked; dropped: string | null } {
  try {
    return { checked: checkOnce(from, to, options, slot), dropped: null };
  } catch (e) {
    if (!(e instanceof Misfit) || !e.geometry) throw e;
    // orient and fillRule are the author's, and stay.
    const free = { ...options, ...NO_PINS };
    const checked = checkOnce(from, to, free, slot, e.geometry === 'count');
    return { checked, dropped: e.message };
  }
}

const sameList = <T>(a: readonly T[], b: readonly T[]): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i]);

function checkOnce(
  from: End,
  to: End,
  opts: Opts,
  slot: MorphSlot | 'plan',
  byCount = false
): Checked {
  const held = from.held !== null || to.held !== null;
  // Steps 1 and 2: each end refused before anything is summed.
  const ends: Sub[][] = [];
  for (const [name, end] of [
    ['from', from],
    ['to', to],
  ] as const) {
    const sps = stepOne(end, name);
    if (sps.length === 0)
      throw new Misfit(`${name} has no subpath that draws anything`);
    let n = 0;
    for (const sp of sps) n += sp.segs.length;
    const cap = end.held === null ? CAP : CAP_HELD;
    if (n > cap)
      throw new Misfit(
        `${name} has ${n} segments, over the cap of ${capText(cap)}`,
        false,
        name,
        `${n} segments, over the ${capText(cap)} a morph can take`
      );
    ends.push(sps);
  }
  const [F, T] = ends as [Sub[], Sub[]];
  for (const sp of F) measureSub(sp);
  for (const sp of T) measureSub(sp);
  const rf = rankByArea(F);
  const rt = rankByArea(T);

  // The rules and the boxes.
  let fillRule: FillRule = opts.fillRule ?? 'nonzero';
  if (slot === 'plan' && from.css !== to.css)
    throw new Misfit(
      `one end is a path() and the other path data, so their fill rules cannot be compared; give both as path() or both as path data`
    );
  if (from.css && to.css && (slot === 'clip-path' || slot === 'plan')) {
    const a = from.rule ?? 'nonzero';
    const b = to.rule ?? 'nonzero';
    if (a !== b)
      throw new Misfit(
        `the ends' fill rules differ (${a} and ${b}), so the region would jump`
      );
    if (opts.fillRule !== undefined && opts.fillRule !== a)
      throw new Misfit(
        `fillRule '${opts.fillRule}' disagrees with the path()'s rule ${a}; a clip fills with its own rule`
      );
    fillRule = a as FillRule;
  }
  if ((from.box ?? 'border-box') !== (to.box ?? 'border-box'))
    throw new Misfit(
      `the ends' geometry boxes differ (${from.box ?? 'border-box'} and ${to.box ?? 'border-box'}), so the coordinates would change meaning`
    );
  let keep = opts.orient === 'keep';
  if (slot === 'offset-path') {
    if (opts.orient === 'auto')
      throw new Misfit(
        "orient: 'auto' on offset-path, whose motion reads the path's length; it morphs with 'keep'"
      );
    keep = true;
    for (const [name, sps] of [
      ['from', F],
      ['to', T],
    ] as const)
      if (sps.length !== 1)
        throw new Misfit(
          `offset-path takes one subpath, and ${name} has ${sps.length}`
        );
    if (
      opts.reverse &&
      [...opts.reverse.from, ...opts.reverse.to].some(Boolean)
    )
      throw new Misfit(
        "reverse on offset-path, which morphs with orient: 'keep'"
      );
  }

  // The pins' geometry misfits, in this order: segments, closure, a
  // reverse that splits a unit.
  const segF = F.map((s) => s.segs.length);
  const segT = T.map((s) => s.segs.length);
  if (
    opts.segments &&
    (!sameList(opts.segments.from, segF) || !sameList(opts.segments.to, segT))
  )
    throw new Misfit(
      'the plan does not fit: the normalised segment counts differ',
      true
    );
  if (
    opts.closed &&
    (!sameList(
      opts.closed.from,
      F.map((s) => s.closed)
    ) ||
      !sameList(
        opts.closed.to,
        T.map((s) => s.closed)
      ))
  )
    throw new Misfit(
      "the plan does not fit: a subpath's closure differs",
      true
    );
  const unitF = unitsOf(F, fillRule);
  const unitT = unitsOf(T, fillRule);
  // The pins' lengths are checked under every orient; under 'keep' their
  // entries reverse and rotate nothing, so nothing more is.
  if (opts.reverse) {
    for (const [side, U, sps] of [
      ['from', unitF, F],
      ['to', unitT, T],
    ] as const) {
      const pin = opts.reverse[side];
      if (pin.length !== sps.length)
        throw new Misfit(
          `the pins do not fit: reverse.${side} has ${pin.length} entries for ${sps.length} subpaths`
        );
      if (keep) continue;
      for (let i = 0; i < sps.length; i++)
        if (pin[i] !== pin[U[i]!])
          throw new Misfit(
            `the plan does not fit: reverse splits a unit of ${side} under fillRule '${fillRule}'`,
            true
          );
    }
  }

  // Step 2's pairing, or the pinned order.
  let partner: (number | null)[];
  if (opts.order) {
    const o = opts.order;
    const named = o.filter((v): v is number => v !== null);
    if (o.length !== F.length)
      throw new Misfit(
        `the pins do not fit: order has ${o.length} entries for ${F.length} subpaths of from`
      );
    if (named.some((v) => v >= T.length))
      throw new Misfit(
        `the pins do not fit: order names a subpath of to past its ${T.length}`
      );
    if (new Set(named).size !== named.length)
      throw new Misfit(
        'the pins do not fit: order names a subpath of to twice'
      );
    partner = [...o];
  } else if (byCount) partner = rankByCount(F, T, rf, rt).partner;
  else {
    partner = F.map(() => null);
    for (let r = 0; r < Math.min(rf.length, rt.length); r++)
      partner[rf[r]!] = rt[r]!;
  }
  const taken = new Set(partner.filter((p): p is number => p !== null));

  // The other pins, from steps 1 and 2 alone, so the pairing cannot fail.
  if (opts.match) {
    // The counts and closures of a held end are not the author's, so a row
    // that does not fit one is stale, not wrong.
    if (opts.match.length !== F.length)
      throw new Misfit(
        `match has ${opts.match.length} entries for ${F.length} subpaths of from`,
        held
      );
    opts.match.forEach((row, i) => {
      if (!row) return;
      const j = partner[i] ?? null;
      const why =
        j === null
          ? 'it is on a subpath without a partner'
          : rowMisfit(
              row,
              segF[i]!,
              segT[j]!,
              F[i]!.closed && !keep,
              T[j]!.closed && !keep
            );
      if (why !== null) throw new Misfit(`match[${i}]: ${why}`, held);
    });
  }
  if (opts.host) {
    for (const [side, sps] of [
      ['from', F],
      ['to', T],
    ] as const) {
      const pin = opts.host[side];
      if (pin.length !== sps.length)
        throw new Misfit(
          `the pins do not fit: host.${side} has ${pin.length} entries for ${sps.length} subpaths`
        );
      const partnered = (i: number) =>
        side === 'from' ? partner[i] !== null : taken.has(i);
      pin.forEach((h, i) => {
        if (h === null) return;
        if (partnered(i))
          throw new Misfit(
            `the pins do not fit: host.${side}[${i}] is on a subpath with a partner`
          );
        if (h >= sps.length || !partnered(h))
          throw new Misfit(
            `the pins do not fit: host.${side}[${i}] names a subpath with no partner`
          );
      });
    }
  }

  // The cap, from counts alone. A path from or to a held value that would
  // pass an authored one's cap is paired by segment count where that writes
  // less: pins drop for it.
  let count = countWritten(F, T, partner, opts.match, keep);
  if (held && count.min > CAP) {
    const least = rankByCount(F, T, rf, rt);
    if (count.min > least.least) {
      if (Object.keys(NO_PINS).some((k) => opts[k as keyof Opts] !== undefined))
        throw new Misfit(
          `the pins would write ${count.min} segments, and pairing by segment count ${least.least}`,
          'count'
        );
      partner = least.partner;
      count = countWritten(F, T, partner, undefined, keep);
    }
  }
  const cap = held ? CAP_HELD : CAP;
  if (count.min > cap) {
    const free = countWritten(F, T, partner, undefined, keep);
    throw new Misfit(
      `${opts.match && free.min <= cap ? 'match: ' : ''}the written path would have ${count.min} segments, over the cap of ${capText(cap)}`,
      false,
      'written'
    );
  }
  // Matched only where every pair could write all of both sides' segments
  // and stay in an authored path's cap, held or not.
  const samples = count.bound <= CAP ? samplesFor(count.pairs) : 0;

  return {
    morphChecked: true,
    F,
    T,
    unitF,
    unitT,
    partner,
    opts,
    fillRule,
    keep,
    held,
    samples,
    ms:
      samples > 0 && count.pairs > 0
        ? MATCH_MS_PER_SEGMENT * count.bound +
          MATCH_MS_PER_DISTANCE * samples * samples * count.pairs
        : Math.min(ALIGN_MS_MAX, ALIGN_MS_PER_SEGMENT * count.min),
    css: to.css ? { rule: to.rule, box: to.box, boxFirst: to.boxFirst } : null,
  };
}

// --- The pairing -------------------------------------------------------------

/** One pair of the written structure; a partner-less one has its copy as the other side. */
interface Pair {
  fi: number | null;
  ti: number | null;
  f: Sub;
  t: Sub;
  /** A partner-less subpath, from `from` or `to`. */
  lone: 'from' | 'to' | null;
  /** The two sides reversed apart. */
  rel: boolean;
}

interface Pairing extends MorphPairing {
  readonly pairs: readonly Pair[];
  readonly plan: MorphPlan;
  readonly css: PathCss | null;
}

const reversed = (sp: Sub): Sub => ({ ...sp, segs: reversedSegs(sp.segs) });

/** The segment starts relative to the subpath's centre; with `end`, the last end too. */
function pointsOf(sp: Sub, end: boolean): [Float64Array, Float64Array] {
  const n = sp.segs.length;
  const m = end ? n + 1 : n;
  const x = new Float64Array(m);
  const y = new Float64Array(m);
  for (let i = 0; i < n; i++) {
    x[i] = sp.segs[i]![0]! - sp.c[0];
    y[i] = sp.segs[i]![1]! - sp.c[1];
  }
  if (end) {
    x[n] = sp.segs[n - 1]![6]! - sp.c[0];
    y[n] = sp.segs[n - 1]![7]! - sp.c[1];
  }
  return [x, y];
}

interface Search {
  readonly cost: number;
  readonly k: number | null;
}

/** Closed against closed: rotation k of b costs Σ |a_i − b_(i+k mod n)|², in order of i. */
function closedSearch(a: Sub, b: Sub): Search {
  const n = a.segs.length;
  const [ax, ay] = pointsOf(a, false);
  const [bx, by] = pointsOf(b, false);
  const costs = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    let c = 0;
    for (let i = 0, j = k; i < n; i++, j = j + 1 === n ? 0 : j + 1) {
      const dx = ax[i]! - bx[j]!;
      const dy = ay[i]! - by[j]!;
      c += dx * dx + dy * dy;
    }
    costs[k] = c;
  }
  const k = argminTie(costs);
  return { k, cost: costs[k]! };
}

/** Open o against closed c: rotation k of c costs Σ_{i ≤ n} |o_i − c_(i+k mod n)|². */
function mixedSearch(o: Sub, c: Sub): Search {
  const n = o.segs.length;
  const [ox, oy] = pointsOf(o, true);
  const [cx, cy] = pointsOf(c, false);
  const costs = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    let s = 0;
    for (let i = 0, j = k; i <= n; i++, j = j + 1 === n ? 0 : j + 1) {
      const dx = ox[i]! - cx[j]!;
      const dy = oy[i]! - cy[j]!;
      s += dx * dx + dy * dy;
    }
    costs[k] = s;
  }
  const k = argminTie(costs);
  return { k, cost: costs[k]! };
}

/** Open against open: starts with starts, ends with ends, centred. */
function openCost(f: Sub, t: Sub): number {
  const a = f.segs[0]!;
  const b = f.segs[f.segs.length - 1]!;
  const c = t.segs[0]!;
  const d = t.segs[t.segs.length - 1]!;
  const sq = (x: number, y: number) => x * x + y * y;
  return (
    sq(a[0]! - f.c[0] - (c[0]! - t.c[0]), a[1]! - f.c[1] - (c[1]! - t.c[1])) +
    sq(b[6]! - f.c[0] - (d[6]! - t.c[0]), b[7]! - f.c[1] - (d[7]! - t.c[1]))
  );
}

/** A pair's search with `to` as given: its cost, and the rotation where one is searched. */
function search(f: Sub, t: Sub): Search {
  if (!f.closed && !t.closed) return { cost: openCost(f, t), k: null };
  if (f.closed && t.closed) return closedSearch(f, t);
  return f.closed ? mixedSearch(t, f) : mixedSearch(f, t);
}

/** Step 3's counts: each segment's count, one more at a time to the longest per piece. */
function pieceCounts(lengths: readonly number[], want: number): number[] {
  const c = lengths.map(() => 1);
  const per = new Float64Array(lengths.length);
  for (let e = lengths.length; e < want; e++) {
    for (let i = 0; i < lengths.length; i++) per[i] = lengths[i]! / c[i]!;
    c[argmaxTie(per)]!++;
  }
  return c;
}

/** One side of an aligned pair: cut to the pair's count, and per segment where its pieces start. */
interface AlignedSide {
  readonly sp: Sub;
  readonly ts: readonly (readonly number[])[];
}

/** Step 3 on one side: `want` pieces, the segments' counts by their lengths. */
function cutTo(sp: Sub, want: number): AlignedSide {
  if (sp.segs.length === want) return { sp, ts: sp.segs.map(() => [0]) };
  const meas = sp.segs.map(measure);
  const counts = pieceCounts(
    meas.map((m) => m.total),
    want
  );
  const cut = sp.segs.map((s, i) => splitEqual(s, counts[i]!, meas[i]!));
  return {
    sp: { ...sp, segs: cut.flatMap((c) => c.segs) },
    ts: cut.map((c) => c.ts),
  };
}

/** An aligned side's piece starts as positions on the directed side, from start `k`. */
function positionsOf(
  { ts }: AlignedSide,
  reverse: boolean,
  k: number
): number[] {
  const n = ts.length;
  const at = reverse
    ? ts
        .flatMap((cuts, i) =>
          cuts.map((t) => n - 1 - i + (t === 0 ? 0 : 1 - t))
        )
        .sort((a, b) => a - b)
    : ts.flatMap((cuts, i) => cuts.map((t) => i + t));
  return [...at.slice(k), ...at.slice(0, k)];
}

/** Steps 3 to 6 (§5.12) on ends that passed the check. */
function pair(ck: Checked): Pairing {
  const { F, T, unitF, unitT, partner, opts, fillRule, keep } = ck;
  const taken = new Set(partner.filter((p): p is number => p !== null));
  const pairs: Pair[] = [];
  F.forEach((f, i) => {
    const j = partner[i]!;
    pairs.push({
      fi: i,
      ti: j,
      f,
      t: j === null ? f : T[j]!,
      lone: j === null ? 'from' : null,
      rel: false,
    });
  });
  T.forEach((t, j) => {
    if (!taken.has(j))
      pairs.push({ fi: null, ti: j, f: t, t, lone: 'to', rel: false });
  });

  // Step 3, for the pairs that are aligned and for step 4's search, on the
  // sides as they are before step 4 reverses any.
  const cuts = new Map<Pair, { f: AlignedSide; t: AlignedSide }>();
  const aligned = (p: Pair) => {
    let c = cuts.get(p);
    if (!c) {
      const f = F[p.fi!]!;
      const t = T[p.ti!]!;
      const want = Math.max(f.segs.length, t.segs.length);
      c = { f: cutTo(f, want), t: cutTo(t, want) };
      cuts.set(p, c);
    }
    return c;
  };

  // Step 4.
  const reverse = { from: F.map(() => false), to: T.map(() => false) };
  const searches = new Map<Pair, [Search, Search]>();
  if (!keep) {
    if (opts.reverse) {
      reverse.from = [...opts.reverse.from];
      reverse.to = [...opts.reverse.to];
    } else {
      interface Edge {
        u: number;
        v: number;
        ps: Pair[];
        want: boolean;
        weight: number;
      }
      const edges = new Map<string, Edge>();
      for (const p of pairs) {
        if (p.lone) continue;
        const key = `${unitF[p.fi!]},${unitT[p.ti!]}`;
        let e = edges.get(key);
        if (!e) {
          e = {
            u: unitF[p.fi!]!,
            v: unitT[p.ti!]!,
            ps: [],
            want: false,
            weight: 0,
          };
          edges.set(key, e);
        }
        e.ps.push(p);
      }
      const vote: Edge[] = [];
      const ls: Edge[] = [];
      for (const e of edges.values()) {
        let S = 0;
        let W = 0;
        for (const p of e.ps) {
          if (!p.f.closed || !p.t.closed) continue;
          const af = p.f.area;
          const at = p.t.area;
          const w = Math.min(Math.abs(af), Math.abs(at));
          S += Math.sign(af) * Math.sign(at) * w;
          W += w;
        }
        // Rule V: the vote counts unless it cancels.
        if (Math.abs(S) > REL * W) {
          e.want = S < 0;
          e.weight = Math.abs(S);
          vote.push(e);
        } else {
          let c0 = 0;
          let c1 = 0;
          for (const p of e.ps) {
            const { f, t } = aligned(p);
            const s0 = search(f.sp, t.sp);
            const s1 = search(f.sp, reversed(t.sp));
            searches.set(p, [s0, s1]);
            c0 += s0.cost;
            c1 += s1.cost;
          }
          e.want = c1 < c0 && !tie(c0, c1);
          ls.push(e);
        }
      }
      // The voting unit pairs by weight, largest first, then the rest.
      const ordered: Edge[] = [];
      while (vote.length) {
        const i = argmaxTie(vote.map((e) => e.weight));
        ordered.push(vote.splice(i, 1)[0]!);
      }
      ordered.push(...ls);
      // Union-find over units, each node with its parity to its root.
      const parent = new Map<string, string>();
      const par = new Map<string, boolean>();
      const find = (x: string): string => {
        if (!parent.has(x)) {
          parent.set(x, x);
          par.set(x, false);
        }
        const p = parent.get(x)!;
        if (p === x) return x;
        const r = find(p);
        par.set(x, par.get(x)! !== par.get(p)!);
        parent.set(x, r);
        return r;
      };
      for (const e of ordered) {
        const a = `f${e.u}`;
        const b = `t${e.v}`;
        const ra = find(a);
        const rb = find(b);
        if (ra === rb) continue;
        parent.set(rb, ra);
        par.set(rb, (par.get(a)! !== par.get(b)!) !== e.want);
      }
      // In each group the unit holding the earliest from subpath keeps its
      // direction.
      const flip = new Map<string, boolean>();
      for (let i = 0; i < F.length; i++) {
        const x = `f${unitF[i]}`;
        if (!parent.has(x)) continue;
        const r = find(x);
        if (!flip.has(r)) flip.set(r, par.get(x)!);
      }
      const rev = (x: string): boolean => {
        if (!parent.has(x)) return false;
        const r = find(x);
        return par.get(x)! !== (flip.get(r) ?? false);
      };
      F.forEach((_, i) => (reverse.from[i] = rev(`f${unitF[i]}`)));
      T.forEach((_, j) => (reverse.to[j] = rev(`t${unitT[j]}`)));
    }
    for (const p of pairs) {
      if (p.lone === 'to') {
        if (reverse.to[p.ti!]) p.f = p.t = reversed(p.t);
        continue;
      }
      if (reverse.from[p.fi!]) p.f = reversed(p.f);
      if (p.lone === 'from') {
        p.t = p.f;
        continue;
      }
      if (reverse.to[p.ti!]) p.t = reversed(p.t);
      p.rel = reverse.from[p.fi!] !== reverse.to[p.ti!];
    }
  }

  // Step 5: each partner-less subpath against a copy of itself at P, its
  // host's partner's box mapped from the host's, clamped, or its centre.
  const host = {
    from: F.map((): number | null => null),
    to: T.map((): number | null => null),
  };
  for (const p of pairs) {
    if (!p.lone) continue;
    const fromSide = p.lone === 'from';
    const me = fromSide ? p.f : p.t;
    const idx = fromSide ? p.fi! : p.ti!;
    let X = (me.box[0] + me.box[2]) / 2;
    let Y = (me.box[1] + me.box[3]) / 2;
    let hostPair: Pair | null = null;
    const pin = opts.host?.[p.lone];
    if (pin) {
      const h = pin[idx];
      if (h !== null && h !== undefined) {
        hostPair =
          pairs.find((q) => !q.lone && (fromSide ? q.fi : q.ti) === h) ?? null;
      }
    } else {
      const cands = pairs.filter(
        (q) => !q.lone && within(me.box, (fromSide ? q.f : q.t).box)
      );
      const areas = cands.map((q) => {
        const hb = (fromSide ? q.f : q.t).box;
        return (hb[2] - hb[0]) * (hb[3] - hb[1]);
      });
      hostPair = cands.length ? cands[argminTie(areas)]! : null;
    }
    host[p.lone][idx] = hostPair
      ? fromSide
        ? hostPair.fi
        : hostPair.ti
      : null;
    if (hostPair) {
      const hb = (fromSide ? hostPair.f : hostPair.t).box;
      const ob = (fromSide ? hostPair.t : hostPair.f).box;
      const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
      const u = hb[2] > hb[0] ? clamp01((X - hb[0]) / (hb[2] - hb[0])) : 0.5;
      const v = hb[3] > hb[1] ? clamp01((Y - hb[1]) / (hb[3] - hb[1])) : 0.5;
      X = ob[0] + u * (ob[2] - ob[0]);
      Y = ob[1] + v * (ob[3] - ob[1]);
    }
    const copy: Sub = {
      ...me,
      segs: me.segs.map(() => [X, Y, X, Y, X, Y, X, Y]),
    };
    if (fromSide) p.t = copy;
    else p.f = copy;
  }

  // Step 6: a row per pair, given, matched (6b) or aligned (6a), and both
  // sides cut at its positions.
  const match = F.map((): Row | null => null);
  for (const p of pairs) {
    if (p.lone) continue;
    const i = p.fi!;
    const f = F[i]!;
    const t = T[p.ti!]!;
    const revF = reverse.from[i]!;
    const revT = reverse.to[p.ti!]!;
    const given = opts.match?.[i];
    let row: Row | null = given ? given.map(([a, b]) => [a, b]) : null;
    // Matched only where both sides now run the same way round.
    if (
      !row &&
      ck.samples > 0 &&
      matchable(f, t, keep) &&
      (f.area < 0 !== revF) === (t.area < 0 !== revT)
    )
      row = matchRow(p.f.segs, p.t.segs, ck.held, ck.samples);
    if (!row) {
      const c = aligned(p);
      let k = 0;
      if (!keep && (f.closed || t.closed)) {
        const cached = !revF && searches.get(p);
        k = (
          cached
            ? cached[p.rel ? 1 : 0]
            : search(
                revF ? reversed(c.f.sp) : c.f.sp,
                revT ? reversed(c.t.sp) : c.t.sp
              )
        ).k!;
      }
      const onFrom = f.closed && !t.closed;
      const a = positionsOf(c.f, revF, onFrom ? k : 0);
      const b = positionsOf(c.t, revT, onFrom ? 0 : k);
      row = a.map((v, e) => [v, b[e]!]);
    }
    match[i] = row;
    const side = (sp: Sub, s: 0 | 1): Sub => ({
      ...sp,
      segs: cutSide(
        sp.segs,
        row.map((e) => e[s]),
        sp.closed && !keep
      ),
    });
    p.f = side(p.f, 0);
    p.t = side(p.t, 1);
  }

  return {
    morphPairing: true,
    pairs,
    css: ck.css,
    plan: {
      orient: keep ? 'keep' : 'auto',
      fillRule,
      order: [...partner],
      reverse,
      match,
      host,
      segments: {
        from: F.map((s) => s.segs.length),
        to: T.map((s) => s.segs.length),
      },
      closed: { from: F.map((s) => s.closed), to: T.map((s) => s.closed) },
    },
  };
}

/**
 * The value at eased progress `p` (step 7): the numbers interpolated one by
 * one, unrounded, each segment starting where the one before ends, as the
 * writer writes it; a partner-less subpath left out at and past its point
 * end. `Z` when both partners end in `Z`, closed when both were.
 */
function heldAt(pg: Pairing, p: number): HeldSubpath[] {
  const out: HeldSubpath[] = [];
  for (const pr of pg.pairs) {
    if ((pr.lone === 'from' && p >= 1) || (pr.lone === 'to' && p <= 0))
      continue;
    const { f, t } = pr;
    const segs: number[][] = [];
    for (let i = 0; i < f.segs.length; i++) {
      const a = f.segs[i]!;
      const b = t.segs[i]!;
      const s = new Array<number>(8);
      for (let j = 0; j < 8; j++) s[j] = a[j]! + (b[j]! - a[j]!) * p;
      if (i > 0) {
        s[0] = segs[i - 1]![6]!;
        s[1] = segs[i - 1]![7]!;
      }
      segs.push(s);
    }
    out.push({ segs, z: f.z && t.z, closed: f.closed && t.closed });
  }
  return out;
}

// --- Public entry ------------------------------------------------------------

/** A morph for a path property (§5.12): `{ to, morph: morph(options) }`. */
export interface Morph {
  readonly [morphKey]: MorphSpec;
}

/** Two held structures, number for number. */
function sameHeld(
  a: readonly HeldSubpath[],
  b: readonly HeldSubpath[]
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x.z !== y.z || x.closed !== y.closed || x.segs.length !== y.segs.length)
      return false;
    for (let j = 0; j < x.segs.length; j++) {
      const s = x.segs[j]!;
      const r = y.segs[j]!;
      for (let k = 0; k < 8; k++) if (!Object.is(s[k], r[k])) return false;
    }
  }
  return true;
}

/** Two ends as the same exact value: a held capture number for number, else the text. */
function sameEnd(a: Value, b: Value): boolean {
  if (a === b) return true;
  if (a.type === 'path' || b.type === 'path') {
    if (a.type !== 'path' || b.type !== 'path') return false;
    const ca = a.css;
    const cb = b.css;
    if (
      (ca === null) !== (cb === null) ||
      (ca &&
        cb &&
        (ca.rule !== cb.rule ||
          ca.box !== cb.box ||
          ca.boxFirst !== cb.boxFirst))
    )
      return false;
    return sameHeld(a.subpaths, b.subpaths);
  }
  const ta = textOf(a);
  return ta !== null && ta === textOf(b);
}

function binding(opts: Opts, slot: MorphSlot): MorphBinding {
  return {
    check(from: Value, to: Value): MorphCheck {
      const f = readEnd(from, slot);
      if (typeof f === 'string') return { ok: false, why: `from: ${f}` };
      const t = readEnd(to, slot);
      if (typeof t === 'string') return { ok: false, why: `to: ${t}` };
      try {
        const { checked, dropped } = check(f, t, opts, slot);
        return { ok: true, checked, dropped };
      } catch (e) {
        if (e instanceof Misfit)
          return {
            ok: false,
            why: e.message,
            ...(e.limit ? { limit: e.limit } : {}),
            ...(e.over ? { over: e.over } : {}),
          };
        throw e;
      }
    },
    pair: (checked) => pair(checked as Checked),
    at(pairing, p): PathValue {
      const pg = pairing as Pairing;
      return { type: 'path', subpaths: heldAt(pg, p), css: pg.css };
    },
    same: sameEnd,
    idleMs: (checked) => (checked as Checked).ms,
  };
}

/**
 * A morph for a path property (§5.12): `{ to, morph: morph(options) }` on
 * `attr:d`, CSS `d`, `clip-path` or `offset-path` with `path()`, or a plain
 * object's string property holding path data. Any two paths then
 * interpolate. `options` pin decisions: `morphPlan`'s result passed back
 * pins them all. An unknown option, or one of the wrong type, is a build
 * error here.
 */
export function morph(options?: MorphOptions): Morph {
  const opts = checkOptions('morph', options);
  const spec: MorphSpec = { bind: (slot) => binding(opts, slot) };
  return Object.freeze({ [morphKey]: spec });
}

/**
 * Every decision a morph between `from` and `to` makes (§5.12): path data,
 * or a `path()` value with an optional fill rule. Passed back as options
 * (`morph({ ...plan })`) it pins them. On ends that fail the check it throws
 * what the bind would; given pins that drop, it returns the automatic plan.
 * It never warns.
 */
export function morphPlan(
  from: string,
  to: string,
  options?: MorphOptions
): MorphPlan {
  const opts = checkOptions('morphPlan', options);
  const ends = [from, to].map((v, i) => {
    const name = i === 0 ? 'from' : 'to';
    if (typeof v !== 'string')
      throw buildError(
        `morphPlan: ${name} must be a string, got ${shownValue(v)}`
      );
    const e = readEnd(v, 'plan');
    if (typeof e === 'string') throw bindError(`morphPlan: ${name}: ${e}`);
    return e;
  });
  let checked: Checked;
  try {
    checked = check(ends[0]!, ends[1]!, opts, 'plan').checked;
  } catch (e) {
    if (e instanceof Misfit) throw bindError(`morphPlan: ${e.message}`);
    throw e;
  }
  return structuredClone(pair(checked).plan);
}

/**
 * @internal For tests: the steps alone, to compare with the reference
 * prototype and to count what the check computes.
 */
export const morphInternals = {
  counts,
  readEnd,
  checkOptions,
  check,
  pair,
  heldAt,
};
