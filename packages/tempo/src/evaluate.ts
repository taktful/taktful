import { isBoundedEase, isFiniteEase, warpForward } from './ease.ts';
import { componentDefault, type Channel } from './channels.ts';
import { nextUp } from './clock.ts';
import {
  BASELINE,
  type BEnd,
  type BNode,
  type BPar,
  type BPart,
  type BSeq,
  type Captured,
  type MorphChecked,
  type MorphPairing,
  type Period,
  type PathTimes,
  type Placement,
  type QuietIndex,
  type SteadyIndex,
  type Sampled,
  type StoredCapture,
  type WrapInfo,
} from './model.ts';
import {
  addsTo,
  addValue,
  compatible,
  fallbackOf,
  fmt,
  precisionOf,
  withPrecision,
  interpolate,
  isAbsent,
  isBeyond,
  isZeroNumber,
  mappedValue,
  markBeyond,
  num,
  offsetValue,
  type PathValue,
  type Value,
} from './values.ts';
import { PATH_NUMBER_MAX } from './shader-path.ts';
import { flattenFallback } from './writer.ts';

/**
 * The evaluator (§5.2 to §5.4). For one channel at one time, every node
 * gives an ordered stack of contributions, lowest first (§5.4.2); the
 * channel's value is the highest `replace` contribution, or the baseline,
 * plus every `add` above it.
 *
 * Values are lazy: a contribution's value is computed only when the
 * composition needs it, so a capture never evaluates what ranks above it.
 * Captures are stored on their placement with the moment they were taken at,
 * and dropped when an entry is appended at or before that moment (§5.7).
 */

export interface Item {
  readonly part: BPart | null;
  /** Marks where the node being captured for sits in the stack. */
  readonly sentinel: boolean;
  readonly compose: 'replace' | 'add';
  /**
   * Fills in the direction of the node whose stack holds it: its track's
   * own, swapped by every `reverse` and reversed yoyo copy on the way up
   * (§5.2, clipping).
   */
  readonly fwd: boolean;
  readonly bwd: boolean;
  /** Whether the value it shows needs its part's capture. */
  readonly needs: boolean;
  /**
   * A morph past ±1e150 that needs its capture (§5.12): whether it is left
   * out after all, which reads the capture, so it is asked only where the
   * composition reaches the item. A traversal that asks only what is
   * present counts the item present.
   */
  readonly out?: () => boolean;
  /**
   * In a stack listed at bind (`EvalContext.listing`): the item is inside
   * its interval with a value map, an ease that may give no finite number,
   * or, for a morph, an ease that may pass ±1e148, so it may be left out at
   * a time near this one (§5.3.5, §4.3, §5.12).
   */
  readonly mayOut?: true;
  readonly value: () => Sampled;
  /** For a folded stack: the kind its composite adds with, which a part would give. */
  readonly kind?: Value | null;
}

const SENTINEL: Item = {
  part: null,
  sentinel: true,
  compose: 'add',
  fwd: true,
  bwd: true,
  needs: false,
  value: () => BASELINE,
};

/** The value of an item in a stack listed at bind, which reads none. */
const NO_VALUE = (): Sampled => {
  throw new Error('tempo: a value was read from a listed stack');
};

/** A folded stack as one item, keeping the kind of its composite. */
export function baseItem(v: Sampled, kind?: Value | null): Item {
  return {
    ...(kind !== undefined && { kind }),
    part: null,
    sentinel: false,
    compose: 'replace',
    fwd: true,
    bwd: true,
    needs: false,
    value: () => v,
  };
}

/**
 * Why a track's captured value stopped fitting it (§5.3.3): its ends no
 * longer match, so it is discrete (`bound` where an end is a morph's held
 * value past the path grammar's bound), or a relative value no longer adds
 * to its base, so it shows the captured value.
 */
export type WarnReason =
  | 'discrete'
  | 'bound'
  | 'relative'
  | 'add'
  | 'ease'
  | 'map'
  | 'morph'
  | 'pins'
  | 'overflow'
  | 'absent'
  | 'missing';
/**
 * `detail`: for `morph` and `pins`, what the morph's check found (§5.12);
 * for `absent` and `missing`, what the track does instead
 * (`missingFallback`).
 */
export type Warn = (part: BPart, reason: WarnReason, detail?: string) => void;

/** An eased progress beyond this leaves a morph track out (§5.12, step 7). */
export const MORPH_PROGRESS_MAX = 1e150;

const pastBound = new WeakMap<PathValue, boolean>();

/**
 * Whether `v` is a morph's held value with a number written past the path
 * grammar's bound of 1e38 (§5.3.3): its text is no path data, so a track
 * without `morph` does not match it. Each number is tested as written,
 * with the value's precision, as the grammar would read it.
 */
export function heldPastBound(v: Value): boolean {
  if (v.type !== 'path') return false;
  let out = pastBound.get(v);
  if (out !== undefined) return out;
  const p = precisionOf(v);
  const past = (n: number | undefined) =>
    !(Math.abs(Number(fmt(n!, p))) <= PATH_NUMBER_MAX);
  out = v.subpaths.some(
    (sp) =>
      past(sp.segs[0]![0]) ||
      past(sp.segs[0]![1]) ||
      sp.segs.some((c) => c.slice(2, 8).some(past))
  );
  pastBound.set(v, out);
  return out;
}

/** Whether a track without `morph` interpolates between two ends (§5.3.3). */
function plainMatch(start: Value, end: Value): boolean {
  return compatible(start, end) && !heldPastBound(start) && !heldPastBound(end);
}

/** Why ends that do not match make a track discrete, for its warning. */
function discreteReason(start: Value, end: Value): WarnReason {
  return heldPastBound(start) || heldPastBound(end) ? 'bound' : 'discrete';
}

/**
 * A morph's pairing for these ends (§5.12): the latest, kept with the bound
 * track and keyed on both ends' exact values, or made now. `fresh` always
 * makes it, as the reference evaluator does.
 */
export function morphPairing(
  part: BPart,
  from: Value,
  to: Value,
  checked: MorphChecked,
  fresh = false
): MorphPairing {
  const m = part.morph!;
  const c = m.cache;
  if (!fresh && c && m.binding.same(c.from, from) && m.binding.same(c.to, to))
    return c.pairing;
  const pairing = m.binding.pair(checked);
  if (!fresh) m.cache = { from, to, pairing };
  return pairing;
}

export interface EvalContext {
  /** The node whose position in the stack a capture needs, or null. */
  readonly sentinel: BNode | null;
  /** The captured value of a part, with what it decides for the part. */
  readonly capture: (part: BPart) => Captured;
  /** Skip subtrees that do not write the channel. */
  readonly prune: boolean;
  /** Reports a track whose endpoints stopped matching (§5.3.3). */
  readonly warn?: Warn;
  /** Exact local times of the nodes on the way down to a capture (§5.4.3). */
  readonly along?: PathTimes;
  /** A stack listed at bind: items that may be left out say so (`mayOut`). */
  readonly listing?: true;
  /**
   * Counts the work of listing stacks at bind: one for each node visited
   * and one for each item a node's stack holds, so the items a seq or par
   * copies up from its children count at every level.
   */
  readonly work?: { n: number };
  /**
   * A capture's stack, of which only the items below the sentinel are read,
   * from the top down to the first `replace` that stays (issue 1, item 195):
   * a seq or par may leave out a child whose items are never read, where
   * listing them has no effect (`cutStack`). Set only where nothing between
   * the stack and its composition filters it but `below()`.
   */
  readonly cut?: true;
}

/**
 * The context without `cut`, for a stack that is filtered (§5.2, clipping):
 * a filter can drop the `replace` a cut stopped at. A guard: the way down
 * to a capture takes none of these branches today, since a capture moment
 * is never before a start cut, and a repeat or reverse above a track makes
 * its capture a wrapper's, whose outer stack stops at the wrapper.
 */
function uncut(ctx: EvalContext): EvalContext {
  if (!ctx.cut) return ctx;
  const { cut: _, ...rest } = ctx;
  return rest;
}

function once(fn: () => boolean): () => boolean {
  let v: boolean | undefined;
  return () => (v ??= fn());
}

function lazy(fn: () => Sampled): () => Sampled {
  let done = false;
  let v: Sampled = BASELINE;
  return () => {
    if (!done) {
      v = fn();
      done = true;
    }
    return v;
  };
}

/** The start value of a part, given its capture. */
function endValue(
  e: BEnd,
  C: () => Value | undefined,
  start: () => Value | undefined
): Value | undefined {
  switch (e.k) {
    case 'v':
      return e.v;
    case 'c':
      return C();
    case 'c+': {
      const c = C();
      return c === undefined
        ? undefined
        : (offsetValue(c, e.amount, e.sign) ?? c);
    }
    case 's+': {
      const st = start();
      return st === undefined
        ? undefined
        : (offsetValue(st, e.amount, e.sign) ?? st);
    }
    case 'none':
      return undefined;
  }
}

/**
 * A captured value as a part's stand-ins are keyed (§4.3): a keyword is a
 * discrete string value, matched whole, case-insensitively on CSS
 * properties, as CSS matches its keywords, and exactly on custom
 * properties, whose values CSS keeps as written, attributes, text and plain
 * objects. Null for anything else.
 */
export function keywordKey(kind: Channel['kind'], v: Value): string | null {
  if (v.type !== 'discrete' || typeof v.v !== 'string') return null;
  return kind === 'css' || kind === 'transform'
    ? v.v.trim().toLowerCase()
    : v.v;
}

/**
 * A part's capture with a captured keyword replaced by its stand-in (§4.3);
 * any other capture as it is.
 */
export function keywordStart(part: BPart, C: Value): Value {
  if (!part.keywords) return C;
  const key = keywordKey(part.chan.kind, C);
  return (key !== null && part.keywords.get(key)) || C;
}

export function capturedStart(part: BPart): boolean {
  return part.start.k === 'c' || part.start.k === 'c+';
}

/**
 * Whether the end needs the capture. A relative start makes the whole track
 * depend on it, since a base it cannot add to shows the captured value
 * throughout (§5.3.3).
 */
export function capturedEnd(part: BPart): boolean {
  return part.end.k === 'c' || part.end.k === 'c+' || part.start.k === 'c+';
}

/** Whether a relative value no longer adds to its captured base (§5.3.3). */
export function brokenRelative(part: BPart, C: Value): boolean {
  if (part.start.k === 'c+') {
    const st = offsetValue(C, part.start.amount, part.start.sign);
    if (!st) return true;
    if (part.end.k === 's+' && !offsetValue(st, part.end.amount, part.end.sign))
      return true;
  }
  return part.end.k === 'c+' && !offsetValue(C, part.end.amount, part.end.sign);
}

/** Whether the value a part shows inside its interval at t needs its capture. */
export function showsCapture(part: BPart, t: number): boolean {
  const { s, e } = part.track;
  // Before its start even a zero-length track shows its start (§5.1).
  if (t < s) return capturedStart(part);
  if (t >= e) return capturedEnd(part);
  if (t <= s) return capturedStart(part);
  return part.needsCapture;
}

/** Both ends of a part, given its capture. */
export function endsOf(
  part: BPart,
  C: Value | undefined
): { start: Value | undefined; end: Value } {
  return endsFrom(part.start, part.end, C);
}

/** Both ends, from where they come from and the capture. */
export function endsFrom(
  startE: BEnd,
  endE: BEnd,
  C: Value | undefined
): { start: Value | undefined; end: Value } {
  const start = endValue(
    startE,
    () => C,
    () => undefined
  );
  const end = endValue(
    endE,
    () => C,
    () => start
  )!;
  return { start, end };
}

/**
 * A value map's value at eased progress `ep` (§4.3), or null where the map
 * throws or gives anything but a finite number, so the track is left out
 * there. On a CSS channel a mapped value can lie anywhere, so it goes down
 * the write chain (§5.3.4), with the nearer end of its track as the last
 * step; an `add` delta is never written, only the sum.
 */
export function mapAt(part: BPart, ep: number): Value | null {
  const m = part.map!;
  let r: unknown;
  try {
    r = m.fn(m.from + (m.to - m.from) * ep, m.i, m.n);
  } catch {
    return null;
  }
  if (typeof r !== 'number' || !Number.isFinite(r)) return null;
  // Rounded to the track's precision after the map runs (§4.3).
  const v = mappedValue(r, m.unit, part.spec.precision);
  if (part.chan.kind !== 'css' || part.compose === 'add') return v;
  const near = ep < 0.5 ? part.start : part.end;
  return markBeyond(v, true, near.k === 'v' ? near.v : undefined);
}

/**
 * The value of one part at its local time t (§5.1). The capture is taken
 * only when the value shown needs it, so an authored start shown before the
 * capture moment never reads the capture (§5.4.3). What the capture decides
 * (rounding, the write chain) applies only to values derived from it: an
 * authored end shown after the track never carries it.
 *
 * A capture that decides its part's values may be refused is read marked
 * beyond, so every value derived from it goes down the write chain
 * (§5.3.4): the captured end, a relative end, whose last step is its base,
 * and a value between the ends, whose last step is the nearer end, itself
 * written by the chain.
 */
export function evalPart(
  part: BPart,
  t: number,
  capture: (p: BPart) => Captured,
  warn?: Warn,
  eased?: number,
  mapped?: Value,
  fresh = false
): Value {
  const { s, e } = part.track;
  let rec: Captured | undefined;
  let C: Value | undefined;
  let taken = false;
  const getC = () => {
    if (!taken) {
      rec = part.needsCapture ? capture(part) : undefined;
      C = rec?.beyond ? markBeyond(rec.value, true) : rec?.value;
      taken = true;
    }
    return C;
  };
  // A counter writes every number through its format, a captured endpoint
  // included (§4.3). Every value is written with the track's precision
  // (§5.3.1), a captured or relative end's too.
  const fmt = part.format;
  const prec = part.spec.precision;
  const pr = (v: Value): Value => withPrecision(v, prec);
  const out = (v: Value): Value =>
    pr(
      fmt && v.type === 'number' && v.format !== fmt
        ? { type: 'number', n: v.n, format: fmt }
        : v
    );
  if (part.start.k === 'c+' || part.end.k === 'c+') {
    const c = getC()!;
    if (brokenRelative(part, c)) {
      warn?.(part, 'relative');
      return out(c);
    }
  }
  const startOf = () => {
    const v = endValue(part.start, getC, () => undefined);
    return v && pr(v);
  };
  const endOf = () => pr(endValue(part.end, getC, startOf)!);
  if (s === e) {
    if (t >= s || part.start.k === 'none') return out(endOf());
    return out(startOf() ?? endOf());
  }
  if (t <= s) return out(startOf() ?? endOf());
  if (t >= e || part.start.k === 'none') return out(endOf());
  const start = startOf()!;
  const end = endOf();
  // Inside the interval a capturing part has read its capture.
  const round = part.needsCapture ? rec?.round : part.round;
  const ep = eased ?? part.ease((t - s) / (e - s));
  // A value map's ends were mapped at bind; between them the map gives the
  // value (§4.3). The stack left the track out where the map fails.
  if (part.map) return mapped ?? mapAt(part, ep) ?? end;
  // A morph pairs its ends at the first value between them (§5.12). Its
  // check was made at bind, or with the capture; one that failed after bind
  // makes the track discrete. Its values are written as is, never down the
  // write chain.
  if (part.morph) {
    const m = part.needsCapture ? rec?.morph : part.morph.check;
    if (!m || !m.ok) {
      warn?.(part, 'morph', m?.why);
      return (ep < 0 ? 0 : ep > 1 ? 1 : ep) >= 0.5 ? end : start;
    }
    if (ep === 0) return start;
    if (ep === 1) return end;
    return pr(
      part.morph.binding.at(
        morphPairing(part, start, end, m.checked, fresh),
        ep
      )
    );
  }
  const matched =
    part.switchAt !== undefined ||
    (start.type === 'discrete' && end.type === 'discrete') ||
    plainMatch(start, end);
  if (!matched) warn?.(part, discreteReason(start, end));
  // A held value past the path grammar's bound may match by its tokens all
  // the same; it switches as a value that does not match does.
  const switchAt = matched ? part.switchAt : 0.5;
  const v = interpolate(start, end, ep, {
    ...(switchAt !== undefined && { switchAt }),
    ...(part.srgb && { srgb: true }),
    ...(part.straight && { straight: true }),
    ...(part.wholeChannels && { wholeChannels: true }),
    ...(part.byteAlpha && { byteAlpha: true }),
    ...(part.format && { format: part.format }),
    ...(prec !== undefined && { precision: prec }),
  });
  // The ease or a switch can pick an endpoint, a captured one included,
  // which still goes through the format. A rounded value can be one the page
  // refuses (grid-row-start's 0), so it goes down the write chain, with the
  // nearer end as its last step (§5.3.4); an add delta is not written.
  // checkEnds sets round only on CSS channels, where the hints are read;
  // the test says so.
  if (round && v.type === 'number') {
    return out(
      markBeyond(
        num(Math.round(v.n)),
        isBeyond(v) || (part.chan.kind === 'css' && part.compose !== 'add'),
        fallbackOf(v) ?? (ep < 0.5 ? start : end)
      )
    );
  }
  return out(v);
}

interface Kid {
  readonly start: number;
  /** Declaration order; defaults to the position in the list. */
  readonly decl?: number;
  readonly items: Item[];
}

const childIndex = new WeakMap<BNode, Map<Channel, number | number[]>>();
const NONE: readonly number[] = [];

/**
 * The indices of the children of a seq or par that write a channel, a
 * single index as a number. A small node is scanned, a large one indexed
 * once, with no array for a channel only one child writes (memory per bound
 * part).
 */
function childrenFor(
  node: BSeq | BPar,
  chan: Channel
): number | readonly number[] {
  if (node.children.length <= 8) {
    let one = -1;
    let many: number[] | null = null;
    node.children.forEach((c, i) => {
      if (!c.chans.has(chan)) return;
      if (many) many.push(i);
      else if (one < 0) one = i;
      else many = [one, i];
    });
    return many ?? (one < 0 ? NONE : one);
  }
  let m = childIndex.get(node);
  if (!m) {
    const idx = new Map<Channel, number | number[]>();
    node.children.forEach((c, i) => {
      for (const ch of c.chans) {
        const l = idx.get(ch);
        if (l === undefined) idx.set(ch, i);
        else if (typeof l === 'number') idx.set(ch, [l, i]);
        else l.push(i);
      }
    });
    childIndex.set(node, (m = idx));
  }
  return m.get(chan) ?? NONE;
}

/** Orders children's stacks at local time t (§5.4.2). */
export function order(kids: Kid[], t: number): Item[] {
  if (kids.length === 1) return kids[0]!.items;
  const idx = kids.map((k, i) => ({ k, i: k.decl ?? i }));
  const started = idx
    .filter(({ k }) => k.start <= t)
    .sort((a, b) => a.k.start - b.k.start || a.i - b.i);
  const waiting = idx
    .filter(({ k }) => k.start > t)
    .sort((a, b) => b.k.start - a.k.start || b.i - a.i);
  const out: Item[] = [];
  for (const { k } of waiting) out.push(...k.items);
  for (const { k } of started) out.push(...k.items);
  return out;
}

/**
 * Per seq or par and channel, the positions of the children that write the
 * channel (in `childrenFor` order) sorted by start, then declaration: the
 * order `order()` sorts them in, made once, since neither changes.
 */
const sortedIndex = new WeakMap<BNode, Map<Channel, readonly number[]>>();

function sortedKids(
  node: BSeq | BPar,
  chan: Channel,
  kids: readonly Kid[]
): readonly number[] {
  let m = sortedIndex.get(node);
  if (!m) sortedIndex.set(node, (m = new Map()));
  let sorted = m.get(chan);
  if (!sorted) {
    sorted = kids
      .map((_, j) => j)
      .sort(
        (a, b) =>
          kids[a]!.start - kids[b]!.start || kids[a]!.decl! - kids[b]!.decl!
      );
    m.set(chan, sorted);
  }
  return sorted;
}

/**
 * `order()` with the children already sorted by start, then declaration:
 * those started by t in that order, above those waiting in the reverse.
 */
function orderSorted(
  kids: readonly Kid[],
  sorted: readonly number[],
  t: number
): Item[] {
  let k = 0;
  while (k < sorted.length && kids[sorted[k]!]!.start <= t) k++;
  const out: Item[] = [];
  for (let j = sorted.length - 1; j >= k; j--)
    for (const it of kids[sorted[j]!]!.items) out.push(it);
  for (let j = 0; j < k; j++)
    for (const it of kids[sorted[j]!]!.items) out.push(it);
  return out;
}

/**
 * @internal For the equivalence tests only: a capture's stack can list
 * every child of a seq or par, as it did before `cutStack` (issue 1, item
 * 195), and the cut can start at fewer children. On in the library, from
 * 8 children that write the channel: below that, making `cutIndex` costs
 * more than listing them (1 to 5% of a typical graphic's bind).
 */
export const captureCut = { on: true, min: 8 };

/**
 * Per seq or par and channel, what `cutStack` needs, made once from the
 * children that write the channel (`childrenFor` positions j): the
 * positions sorted as `sortedKids` sorts them, their starts in that order,
 * each position's rank in it, the rank of a child node, and the positions
 * whose stack may have an effect, in declaration order. Null where the
 * starts do not rise (a NaN), or a child is there twice: `cutStack` leaves
 * such a node to `orderSorted`.
 */
interface CutIndex {
  readonly sorted: readonly number[];
  readonly starts: readonly number[];
  readonly rankOf: readonly number[];
  readonly rank: ReadonlyMap<BNode, number>;
  readonly loud: readonly number[];
}

const cutIndexes = new WeakMap<BNode, Map<Channel, CutIndex | null>>();

function cutIndex(
  node: BSeq | BPar,
  chan: Channel,
  idx: readonly number[]
): CutIndex | null {
  let m = cutIndexes.get(node);
  if (!m) cutIndexes.set(node, (m = new Map()));
  const known = m.get(chan);
  if (known !== undefined) return known;
  const kids: Kid[] = idx.map((i) => ({
    start:
      (node.kind === 'seq' ? node.offsets[i]! : 0) + node.children[i]!.lead,
    decl: i,
    items: [],
  }));
  const sorted = sortedKids(node, chan, kids);
  const starts = sorted.map((j) => kids[j]!.start);
  const rankOf = new Array<number>(idx.length);
  const rank = new Map<BNode, number>();
  let ci: CutIndex | null = null;
  let ok = true;
  for (let r = 0; r < sorted.length && ok; r++) {
    if (r > 0 && !(starts[r - 1]! <= starts[r]!)) ok = false;
    const c = node.children[idx[sorted[r]!]!]!;
    if (rank.has(c)) ok = false;
    rank.set(c, r);
    rankOf[sorted[r]!] = r;
  }
  if (ok) {
    const loud: number[] = [];
    idx.forEach((i, j) => {
      if (!quietBuild(node.children[i]!, chan)) loud.push(j);
    });
    ci = { sorted, starts, rankOf, rank, loud };
  }
  m.set(chan, ci);
  return ci;
}

const quietBuilds = new WeakMap<BNode, Map<Channel, boolean>>();

/**
 * Whether listing `node`'s stack for `chan` at any time, in a context that
 * is not listing at bind, has no effect: it gives no warning and runs no
 * code a user wrote. Only `stackOf` on a track inside its interval can: an
 * ease that may give no finite number (or one of the user's), a value map,
 * a morph; and a warp's ease. Such a child is always listed.
 */
function quietBuild(node: BNode, chan: Channel): boolean {
  if (!node.chans.has(chan)) return true;
  let m = quietBuilds.get(node);
  if (!m) quietBuilds.set(node, (m = new Map()));
  let q = m.get(chan);
  if (q !== undefined) return q;
  switch (node.kind) {
    case 'track': {
      const part = node.parts.find((p) => p.chan === chan);
      q =
        !part ||
        (!part.map &&
          !part.morph &&
          (part.start.k === 'none' || isFiniteEase(part.ease)));
      break;
    }
    case 'marker':
    case 'hold':
      q = true;
      break;
    case 'seq':
    case 'par': {
      const idx = childrenFor(node, chan);
      q = (typeof idx === 'number' ? [idx] : idx).every((i) =>
        quietBuild(node.children[i]!, chan)
      );
      break;
    }
    case 'warp':
      q = isFiniteEase(node.ease) && quietBuild(node.child, chan);
      break;
    default:
      q = quietBuild(node.child, chan);
  }
  m.set(chan, q);
  return q;
}

/** Whether an item below `end` is a `replace` that stays: none below it is read. */
function staysBelow(items: readonly Item[], end: number): boolean {
  for (let i = end - 1; i >= 0; i--) {
    const it = items[i]!;
    if (!it.sentinel && it.compose === 'replace' && it.out === undefined)
      return true;
  }
  return false;
}

/**
 * A seq or par's stack in a capture's stack (`EvalContext.cut`, issue 1,
 * item 195), the children ordered as `orderSorted` orders them, with the
 * children left out whose items are never read and whose listing has no
 * effect (`quietBuild`): those above the child on the way down to the
 * sentinel, and those below the first `replace` that stays below the
 * sentinel. Every other child is listed as before, those that may have an
 * effect in declaration order, so the warnings come in the same order.
 * The composition reads the same items, in the same order, so the capture
 * is the same. Null where it cannot tell (`cutIndex`, or no child on the
 * way down to the sentinel): the caller lists every child.
 */
function cutStack(
  node: BSeq | BPar,
  idx: readonly number[],
  t: number,
  chan: Channel,
  ctx: EvalContext,
  noResolved: boolean,
  fz: number | undefined
): Item[] | null {
  const ci = cutIndex(node, chan, idx);
  if (!ci) return null;
  const path = ctx.along!.first((n) => ci.rank.get(n));
  if (path === undefined) return null;
  const len = ci.sorted.length;
  // Those started by t, as orderSorted counts them: the starts rise.
  let k = 0;
  for (let hi = len; k < hi;) {
    const mid = (k + hi) >> 1;
    if (ci.starts[mid]! <= t) k = mid + 1;
    else hi = mid;
  }
  // A rank's place in orderSorted's order: the waiting children, latest
  // first, then those started, earliest first.
  const waiting = len - k;
  const placeOf = (r: number) => (r >= k ? len - 1 - r : waiting + r);
  const rankAt = (o: number) => (o < waiting ? len - 1 - o : o - waiting);
  const built = new Map<number, Item[]>();
  const list = (r: number): Item[] => {
    const i = idx[ci.sorted[r]!]!;
    const c = node.children[i]!;
    const off = node.kind === 'seq' ? node.offsets[i]! : 0;
    const items = stack(
      c,
      ctx.along!.get(c) ?? t - off,
      chan,
      ctx,
      noResolved,
      fz === undefined ? undefined : fz - off
    );
    built.set(r, items);
    return items;
  };
  // The child on the way down, and those that may have an effect, in
  // declaration order.
  const pathJ = ci.sorted[path]!;
  let pathDone = false;
  for (const j of ci.loud) {
    if (!pathDone && pathJ <= j) {
      list(path);
      pathDone = true;
      if (pathJ === j) continue;
    }
    list(ci.rankOf[j]!);
  }
  if (!pathDone) list(path);
  const own = built.get(path)!;
  const s = own.findIndex((it) => it.sentinel);
  let low = placeOf(path);
  if (s < 0) {
    // No sentinel (not expected): every child, as orderSorted lists them.
    low = 0;
    for (let r = 0; r < len; r++) if (!built.has(r)) list(r);
  } else {
    // Down from the sentinel to the first `replace` that stays.
    let stays = staysBelow(own, s);
    while (!stays && low > 0) {
      const r = rankAt(--low);
      const items = built.get(r) ?? list(r);
      stays = staysBelow(items, items.length);
    }
  }
  const places = [...built.keys()].map(placeOf).sort((a, b) => a - b);
  const out: Item[] = [];
  for (const o of places) for (const it of built.get(rankAt(o))!) out.push(it);
  return out;
}

/** Repeat copy index and local time (§5.2). */
export function copyAt(
  t: number,
  p: number,
  k: number
): { i: number; u: number } {
  if (k === Infinity) {
    if (t < 0) return { i: 0, u: t };
    let i = Math.floor(t / p);
    let u = t - i * p;
    if (u < 0) {
      i -= 1;
      u += p;
    } else if (u >= p) {
      i += 1;
      u -= p;
    }
    return { i, u };
  }
  const last = Math.ceil(k) - 1;
  let i = Math.min(Math.max(Math.floor(t / p), 0), last);
  let u = t - i * p;
  if (u >= p && i < last) {
    i += 1;
    u -= p;
  }
  return { i, u };
}

/** A reversed stack: forward and backward fills swap (§5.2). */
function swapped(items: Item[]): Item[] {
  return items.map((it) =>
    it.fwd === it.bwd ? it : { ...it, fwd: it.bwd, bwd: it.fwd }
  );
}

/**
 * The stack of `node` for `chan` at local time t. Its items' fills are in
 * the node's own direction, so a clip filters on the clipped animation's
 * direction (§5.2). `noResolved` turns off the backward fill of resolved
 * starts before their W. `fz`, in a finish's
 * virtual run, is the finish time in the node's time: a loop started by then
 * is frozen there, and one not started stays out (§5.4.3).
 */
export function stack(
  node: BNode,
  t: number,
  chan: Channel,
  ctx: EvalContext,
  noResolved = false,
  fz?: number
): Item[] {
  const items = stackOf(node, t, chan, ctx, noResolved, fz);
  if (ctx.work) ctx.work.n += 1 + items.length;
  return items;
}

/** stack()'s work, uncounted. */
function stackOf(
  node: BNode,
  t: number,
  chan: Channel,
  ctx: EvalContext,
  noResolved: boolean,
  fz: number | undefined
): Item[] {
  if (ctx.sentinel === node) return [SENTINEL];
  if (ctx.prune && !node.chans.has(chan)) return [];
  // On the way down to a capture, the exact times decide what has started.
  const along = ctx.along;
  const timeOf = (c: BNode, u: number): number => along?.get(c) ?? u;
  switch (node.kind) {
    case 'track': {
      const part = node.parts.find((p) => p.chan === chan);
      if (!part) return [];
      // Before a capture's moment (before W, or before a start cut), a
      // contribution whose value needs the capture is left out (R4).
      const bwd = part.bwd && !(noResolved && capturedStart(part));
      const fwd = part.fwd && !(noResolved && capturedEnd(part));
      // An object keyframe's segment holds its end value until the
      // keyframes' end whatever its fill (§4.5), as a forward fill does.
      const held =
        node.hold !== undefined &&
        t <= node.hold &&
        !(noResolved && capturedEnd(part));
      const present =
        (t >= node.s && (t < node.e || (t === node.e && !part.openEnd))) ||
        (t > node.e && (fwd || held) && !part.openEnd) ||
        (t < node.s && bwd && !part.openStart);
      if (!present) return [];
      // Inside its interval the track shows its eased progress; where the
      // ease gives no finite number the track is left out (§5.3.5).
      let eased: number | undefined;
      // In a stack listed at bind a track that is left out here is kept,
      // marked `mayOut`, so an add left out at a listed time is still
      // checked at the times near it where it is not (issue 1, item 133).
      let left = false;
      if (t > node.s && t < node.e && part.start.k !== 'none') {
        eased = part.ease((t - node.s) / (node.e - node.s));
        if (!Number.isFinite(eased)) {
          if (!ctx.listing) {
            ctx.warn?.(part, 'ease');
            return [];
          }
          left = true;
        }
      }
      // So does a morph beyond ±1e150, where a number written could
      // overflow (§5.12), but only one whose check passed: one whose check
      // failed is discrete there as everywhere, and warns its failure, not
      // this. A morph with authored ends passed its check at bind, which
      // refuses one that fails, so it is left out here. One that needs its
      // capture is never decided here, so building a stack, or asking only
      // what is present (quiet bounds), takes no capture: its item's `out`
      // reads the capture where the composition reaches it, and leaves it
      // out, with the overflow warning, if the check passed. Before the
      // capture's moment (noResolved) the item is left out below, unread.
      // Quiet bounds count such an item as present, which loosens the bound
      // and can keep its placement from being dropped (a fractional repeat
      // frozen in the spike); that costs memory and speed, never values
      // (Opus).
      let out: (() => boolean) | undefined;
      if (
        !left &&
        part.morph &&
        eased !== undefined &&
        !(Math.abs(eased) <= MORPH_PROGRESS_MAX)
      ) {
        if (ctx.listing) left = true;
        else if (!part.needsCapture) {
          ctx.warn?.(part, 'overflow');
          return [];
        } else {
          out = once(() => {
            const passed = ctx.capture(part).morph?.ok === true;
            if (passed) ctx.warn?.(part, 'overflow');
            return passed;
          });
        }
      }
      // A value map that fails there leaves the track out too (§4.3).
      let mapped: Value | undefined;
      if (!left && part.map && eased !== undefined) {
        const v = mapAt(part, eased);
        if (v === null) {
          if (!ctx.listing) {
            ctx.warn?.(part, 'map');
            return [];
          }
          left = true;
        } else mapped = v;
      }
      const needs = part.needsCapture && showsCapture(part, t);
      if (noResolved && t >= node.s && t <= node.e && needs) return [];
      const item: { -readonly [K in keyof Item]: Item[K] } = {
        part,
        sentinel: false,
        compose: part.compose,
        fwd,
        bwd,
        needs,
        // A listed stack reads no value.
        value: ctx.listing
          ? NO_VALUE
          : lazy(() => evalPart(part, t, ctx.capture, ctx.warn, eased, mapped)),
      };
      if (out) item.out = out;
      if (
        ctx.listing &&
        eased !== undefined &&
        (left ||
          part.map !== undefined ||
          !(part.morph ? isBoundedEase(part.ease) : isFiniteEase(part.ease)))
      )
        item.mayOut = true;
      return [item];
    }
    case 'marker':
    case 'hold':
      return [];
    case 'seq':
    case 'par': {
      // Only the children that write the channel, in declaration order.
      let idx = ctx.prune
        ? childrenFor(node, chan)
        : node.children.map((_, i) => i);
      if (typeof idx !== 'number' && idx.length === 1) idx = idx[0]!;
      if (typeof idx === 'number') {
        // One child writes the channel: its stack, in its own order.
        const i = idx;
        const c = node.children[i]!;
        const off = node.kind === 'seq' ? node.offsets[i]! : 0;
        return stack(
          c,
          timeOf(c, t - off),
          chan,
          ctx,
          noResolved,
          fz === undefined ? undefined : fz - off
        );
      }
      if (
        ctx.cut &&
        ctx.prune &&
        along &&
        captureCut.on &&
        idx.length >= captureCut.min
      ) {
        const items = cutStack(node, idx, t, chan, ctx, noResolved, fz);
        if (items) return items;
      }
      const kids: Kid[] = [];
      for (const i of idx) {
        const c = node.children[i]!;
        const off = node.kind === 'seq' ? node.offsets[i]! : 0;
        kids.push({
          start: off + c.lead,
          decl: i,
          items: stack(
            c,
            timeOf(c, t - off),
            chan,
            ctx,
            noResolved,
            fz === undefined ? undefined : fz - off
          ),
        });
      }
      if (!ctx.prune) return order(kids, t);
      return orderSorted(kids, sortedKids(node, chan, kids), t);
    }
    case 'at': {
      const u = timeOf(node.child, t - node.offset);
      // Before a start cut nothing endless has started, so a finish there
      // leaves every loop inside out (§5.4.4).
      const fzc =
        fz === undefined
          ? undefined
          : node.offset < 0 && fz - node.offset < -node.offset
            ? -Infinity
            : fz - node.offset;
      if (node.offset >= 0)
        return stack(node.child, u, chan, ctx, noResolved, fzc);
      const cut = -node.offset;
      if (u >= cut) return stack(node.child, u, chan, ctx, noResolved, fzc);
      // Before a start cut: the stack at the cut, frozen, backward fills
      // only, without values that need a capture (their moments are at or
      // after the cut).
      return stack(node.child, cut, chan, uncut(ctx), true, fzc).filter(
        (it) => it.sentinel || it.bwd
      );
    }
    case 'repeat': {
      if (fz !== undefined && node.k === Infinity) {
        // A loop starts at its child's start (§5.4.2).
        return fz >= node.lead ? stack(node, fz, chan, ctx, noResolved) : [];
      }
      const d = node.child.d;
      const p = d + node.gap;
      const nr = noResolved || (node.wrap !== null && t < node.wrap.wIn);
      const exact = along?.get(node.child);
      const { i, u } =
        exact !== undefined ? { i: 0, u: exact } : copyAt(t, p, node.k);
      const reversed = node.yoyo && i % 2 === 1;
      const last = node.k !== Infinity && i === Math.ceil(node.k) - 1;
      const end = last ? (node.k - Math.ceil(node.k) + 1) * d : d;
      if (reversed) {
        // Past a reversed copy's end (its gap, or past the last copy's
        // cut): what the copy ended on, the child's stack where the copy
        // stopped, frozen, held as after any end by the tracks whose fill
        // holds after an end, their own forward fills, not swapped: the
        // start values after a whole copy, as the forward copy before it
        // started from.
        if (u > end) {
          return stack(node.child, d - end, chan, uncut(ctx), nr).filter(
            (it) => it.sentinel || it.fwd
          );
        }
        return swapped(stack(node.child, d - u, chan, ctx, nr));
      }
      // Beyond an end cut: the stack at the cut, frozen, forward fills only.
      if (last && u > end) {
        return stack(node.child, end, chan, uncut(ctx), nr).filter(
          (it) => it.sentinel || it.fwd
        );
      }
      return stack(node.child, u, chan, ctx, nr);
    }
    case 'reverse': {
      const nr = noResolved || (node.wrap !== null && t < node.wrap.wIn);
      return swapped(
        stack(node.child, timeOf(node.child, node.d - t), chan, ctx, nr)
      );
    }
    case 'speed':
      return stack(
        node.child,
        timeOf(node.child, t * node.f),
        chan,
        ctx,
        noResolved,
        fz === undefined ? undefined : fz * node.f
      );
    case 'warp':
      return stack(
        node.child,
        timeOf(node.child, warpForward(t, node.D, node.ease, node.child.d)),
        chan,
        ctx,
        noResolved
      );
  }
}

/**
 * The after-end state of `node` when finished at local time c (§5.4.4):
 * finite nodes go past every end; loops freeze at c if started, else stay
 * out; containers and `speed` pass the finish on.
 */
export function finishStack(
  node: BNode,
  c: number,
  chan: Channel,
  ctx: EvalContext
): Item[] {
  const items = finishStackOf(node, c, chan, ctx);
  if (ctx.work) ctx.work.n += 1 + items.length;
  return items;
}

/** finishStack()'s work, uncounted. */
function finishStackOf(
  node: BNode,
  c: number,
  chan: Channel,
  ctx: EvalContext
): Item[] {
  if (ctx.sentinel === node) return [SENTINEL];
  if (node.d !== Infinity) return stack(node, Infinity, chan, ctx);
  if (ctx.prune && !node.chans.has(chan)) return [];
  switch (node.kind) {
    case 'repeat':
      // Frozen at c if it has started by then, measured from its own start.
      return c >= node.lead ? stack(node, c, chan, ctx) : [];
    case 'seq':
      return order(
        node.children.map((ch, i) => ({
          start: node.offsets[i]! + ch.lead,
          items: finishStack(ch, c - node.offsets[i]!, chan, ctx),
        })),
        Infinity
      );
    case 'par':
      return order(
        node.children.map((ch) => ({
          start: ch.lead,
          items: finishStack(ch, c, chan, ctx),
        })),
        Infinity
      );
    case 'at': {
      // The finite parts go past their ends whatever the cut; before the cut
      // no loop inside has started (§5.4.4).
      const u = c - node.offset;
      const before = node.offset < 0 && u < -node.offset;
      return finishStack(node.child, before ? -Infinity : u, chan, ctx);
    }
    case 'speed':
      return finishStack(node.child, c * node.f, chan, ctx);
    default:
      return [];
  }
}

/**
 * The value that decides what a track's value at one moment adds with: a
 * unitless zero belongs to its track's kind, read from the track's authored
 * ends and relative amounts. A zero of a length track takes only a length,
 * as the track's other values do. A zero with nothing else to go by, such as
 * a baseline or a capture, takes any kind it adds to.
 */
function kindOf(part: BPart | null, v: Value): Value {
  if (!part || !isZeroNumber(v)) return v;
  for (const e of [part.start, part.end]) {
    const w =
      e.k === 'v' ? e.v : e.k === 'c+' || e.k === 's+' ? e.amount : undefined;
    if (w && !isZeroNumber(w)) return w;
  }
  return v;
}

/**
 * The channel's value from a stack, lowest first (§5.4.2). An `add`
 * contribution that cannot add to the value below it is left out, and
 * reported once.
 */
export function compose(
  items: readonly Item[],
  chan: Channel,
  warn?: Warn
): Sampled {
  return composeKind(items, chan, warn).v;
}

/** The composite and the kind it adds with, to fold it into one item. */
export interface Composite {
  readonly v: Sampled;
  readonly kind: Value | null;
}

export function composeKind(
  items: readonly Item[],
  chan: Channel,
  warn?: Warn
): Composite {
  // An item left out after all (a morph past ±1e150, `out`) is asked from
  // the top down, only as far as the highest `replace` that stays.
  let top = -1;
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!;
    if (!it.sentinel && it.compose === 'replace' && !it.out?.()) {
      top = i;
      break;
    }
  }
  let base: Sampled = top >= 0 ? items[top]!.value() : BASELINE;
  const topKind = top >= 0 ? items[top]!.kind : undefined;
  let kind: Value | null =
    base === BASELINE
      ? chan.base
      : topKind !== undefined
        ? topKind
        : kindOf(items[top]!.part, base);
  for (let i = top + 1; i < items.length; i++) {
    const it = items[i]!;
    if (it.sentinel || it.compose !== 'add' || it.out?.()) continue;
    const delta = it.value();
    if (delta === BASELINE) continue;
    const b: Value | null = base === BASELINE ? chan.base : base;
    // Over absent there is nothing to add to; bind refuses such a track
    // (§4.3, issue 1, item 75).
    if (b === null || kind === null || isAbsent(b)) continue;
    const dKind = kindOf(it.part, delta);
    if (!addsTo(kind, dKind, chan.isScale)) {
      if (it.part) warn?.(it.part, 'add');
      continue;
    }
    // A sum is written with the precision of the track that adds (§5.3.1).
    base = withPrecision(addValue(b, delta, chan.isScale), delta.precision);
    if (isZeroNumber(kind)) kind = dKind;
  }
  return { v: base, kind: base === BASELINE ? chan.base : kind };
}

/** The items below the sentinel. */
export function below(items: readonly Item[]): Item[] {
  const i = items.findIndex((it) => it.sentinel);
  return i < 0 ? [...items] : items.slice(0, i);
}

/** The placement-local moment of a part's capture, ignoring finishes. */
export function momentLocal(part: BPart): number {
  return part.slot.kind === 'direct' ? part.slot.mLocal : part.slot.wrap.wLocal;
}

/**
 * The library's evaluator for a program: sampling and captures, with stored
 * captures and the early stop at the highest `replace`.
 */
export class Evaluator {
  readonly #periodAt: (T: number) => Period | null;
  readonly #inProgress = new Set<BPart>();
  /** Reports a track whose captured start stopped matching its end. */
  warn: Warn | undefined;
  /** Reports a capture that needs itself; it falls back to the baseline. */
  onCycle: ((part: BPart) => void) | undefined;
  /** Called with every capture stored. */
  onStore:
    ((P: Placement, part: BPart, rec: StoredCapture) => void) | undefined;
  /**
   * What a capture decides for the part that reads it (§5.3.3), each time
   * it is resolved; stored with it.
   */
  decide: ((part: BPart, value: Value) => Omit<Captured, 'value'>) | undefined;
  /**
   * @internal For the tests: counts the work of the stacks evaluated in
   * this evaluator's contexts, as `EvalContext.work` counts it (issue 1,
   * item 195).
   */
  work: { n: number } | undefined;

  constructor(periodAt: (T: number) => Period | null) {
    this.#periodAt = periodAt;
  }

  /**
   * The context for evaluating a placement's own tree. `prune: false` visits
   * subtrees that do not write the channel, so a sentinel there is found.
   */
  ctx(
    P: Placement,
    sentinel: BNode | null = null,
    along?: PathTimes,
    prune = true,
    cut = false
  ): EvalContext {
    return {
      sentinel,
      capture: (part) => this.captured(P, part),
      prune,
      ...(this.warn && { warn: this.warn }),
      ...(along && { along }),
      ...(cut && { cut: true as const }),
      ...(this.work && { work: this.work }),
    };
  }

  /**
   * A placement's stack for a channel at absolute T, under its control.
   * `quiet`: asked only for what is present, so no warning is given, and an
   * item's `out()` reads its capture quietly (#quietCapture).
   */
  placementItems(
    P: Placement,
    chan: Channel,
    T: number,
    quiet = false
  ): Item[] {
    if (!P.chans.has(chan)) return [];
    const control = P.control && P.control.at <= T ? P.control : null;
    const ctx: EvalContext = quiet
      ? {
          sentinel: null,
          capture: (part) => this.#quietCapture(P, part),
          prune: true,
        }
      : this.ctx(P);
    if (!control) return stack(P.root, T - P.at, chan, ctx);
    switch (control.kind) {
      case 'release':
        return [];
      case 'cancel':
        return stack(P.root, control.at - P.at, chan, ctx);
      case 'finish':
        return finishStack(P.root, control.at - P.at, chan, ctx);
    }
  }

  /**
   * The composite value of a channel at T over the placements of T's period
   * with `at <= T`, below `before` when given. Stops at the highest
   * `replace` contribution.
   */
  composite(chan: Channel, T: number, before?: Placement): Sampled {
    return this.compositeKind(chan, T, before).v;
  }

  /** `composite`, with the kind the value adds with. */
  compositeKind(chan: Channel, T: number, before?: Placement): Composite {
    const period = before ? before.period : this.#periodAt(T);
    if (!period) return { v: BASELINE, kind: chan.base };
    // Only the placements that bind the channel, from the top.
    const list = period.byChan.get(chan) ?? [];
    const adds: Item[] = [];
    // A placement quiet at T is left out unbuilt, by its effective quiet
    // time; a block of 32 whose latest is before T, as a whole (§5.4.6).
    const qi =
      letGoSwitches.skip && list.length > 0
        ? quietIndex(period, chan, list)
        : undefined;
    const q = qi?.q;
    const max = letGoSwitches.index ? qi?.max : undefined;
    // The list rises in program order. If it rises in time too, the
    // placements from `before` on and those that start after T are at its
    // end, and halving finds the first of them; if not (`unordered`), the
    // walk steps over each.
    let top = list.length;
    if (!period.unordered.has(chan)) {
      let lo = 0;
      while (lo < top) {
        const mid = (lo + top) >> 1;
        const P = list[mid]!;
        if (P.at > T || (before && P.index >= before.index)) top = mid;
        else lo = mid + 1;
      }
    }
    for (let i = top - 1; i >= 0; i--) {
      const P = list[i]!;
      if (before && P.index >= before.index) continue;
      if (max !== undefined && (i & 31) === 31 && max[i >> 5]! < T) {
        i -= 31;
        continue;
      }
      if (P.at > T) continue;
      if (q !== undefined && q[i]! < T) continue;
      const items = this.placementItems(P, chan, T);
      for (let j = items.length - 1; j >= 0; j--) {
        const it = items[j]!;
        if (it.out?.()) continue;
        if (it.compose === 'replace') {
          return composeKind([it, ...adds.reverse()], chan, this.warn);
        }
        adds.push(it);
      }
    }
    return composeKind(adds.reverse(), chan, this.warn);
  }

  /**
   * The capture of a part for a quiet stack: the stored one, or one
   * resolved with no warning, no cycle report, and nothing kept. Every
   * capture the resolution stored (its own, those below it) is dropped
   * again, so the composition that reaches it later resolves it as before
   * and gives its warnings then.
   */
  #quietCapture(P: Placement, part: BPart): Captured {
    const stored = P.captures.get(part);
    if (stored) return stored;
    const { warn, onCycle, onStore } = this;
    const kept: [Placement, BPart][] = [];
    this.warn = undefined;
    this.onCycle = undefined;
    this.onStore = (Q, q) => kept.push([Q, q]);
    try {
      return this.captured(P, part);
    } finally {
      this.warn = warn;
      this.onCycle = onCycle;
      this.onStore = onStore;
      for (const [Q, q] of kept) Q.captures.delete(q);
    }
  }

  /** The captured value of a part (§5.4.3), stored once computed. */
  capture(P: Placement, part: BPart): Value {
    return this.captured(P, part).value;
  }

  /** The captured value of a part with what it decides, stored once computed. */
  captured(P: Placement, part: BPart): Captured {
    const stored = P.captures.get(part);
    if (stored) return stored;
    if (this.#inProgress.has(part)) {
      // Captures cannot form cycles (§5.4.3); if one does, say so.
      this.onCycle?.(part);
      return { value: part.chan.base ?? fallbackValue(part) };
    }
    this.#inProgress.add(part);
    try {
      const mAbs = P.at + momentLocal(part);
      const finish =
        P.control?.kind === 'finish' && P.control.at <= mAbs
          ? P.control.at
          : null;
      const lowerTime = finish ?? mAbs;
      // A finish resolves the capture in a virtual run from its state at
      // the finish: loops frozen there, the channels below frozen too.
      const fz = finish === null ? undefined : finish - P.at;
      // Folded into one item, the stack below keeps its kind.
      const lower = (chan: Channel, time: number): Item => {
        const c = this.compositeKind(chan, finish ?? time, P);
        return baseItem(c.v, c.kind);
      };
      const slot = part.slot;
      // A channel's value below this track at its moment: its own, or a
      // sibling component's, whose stack is not pruned, so the sentinel is
      // found where the sibling has no track (prune).
      const lowerOf = (chan: Channel, prune = true): Sampled => {
        if (slot.kind !== 'direct')
          return this.#wrapperCapture(
            P,
            part,
            slot.wrap,
            lower,
            fz,
            chan,
            prune
          );
        const own = below(
          stack(
            P.root,
            slot.mLocal,
            chan,
            this.ctx(P, part.track, slot.along, prune, true),
            false,
            fz
          )
        );
        return compose([lower(chan, mAbs), ...own], chan, this.warn);
      };
      let v: Sampled = lowerOf(part.chan);
      // Absent below: no value to capture (§4.3, issue 1, item 75). A
      // transform component under a declaration a sibling component has a
      // value in captures what the writer writes for it; any other capture
      // is missing: refused at bind, and after bind the track shows the end
      // a missing capture shows, never the baseline, with a warning.
      let absentBelow = false;
      if (isAbsent(v)) {
        const chan = part.chan;
        const written =
          chan.kind === 'transform' &&
          (P.period.byTarget.get(chan.target) ?? []).some((sib) => {
            if (sib === chan || sib.decl !== chan.decl) return false;
            const sv = lowerOf(sib, false);
            return sv !== BASELINE && !isAbsent(sv);
          });
        if (written) v = componentDefault(chan.decl, chan.name, chan);
        else absentBelow = true;
      }
      // The capture is kept as this track writes it, with its precision
      // (§5.3.1), so what accepts it and what reads it again go by that.
      const prec = part.spec.precision;
      const taken = flattenFallback(
        part.chan,
        withPrecision(
          absentBelow
            ? fallbackValue(part)
            : v === BASELINE
              ? (part.chan.base ?? fallbackValue(part))
              : v,
          prec
        )
      );
      // A captured keyword's stand-in replaces it here, before anything
      // reads the capture: the checks, rounding, a morph, writes and fills
      // all see the stand-in (§4.3).
      const stand = keywordStart(part, taken);
      const value = stand === taken ? taken : withPrecision(stand, prec);
      const missing =
        absentBelow || (v === BASELINE && part.chan.base === null);
      const rec: StoredCapture = {
        value,
        ...(value !== taken && { keyword: taken }),
        m: lowerTime,
        ...(missing && { missing: true }),
        ...this.decide?.(part, value),
      };
      P.captures.set(part, rec);
      this.onStore?.(P, part, rec);
      if (missing) {
        // At bind the missing capture is refused, and the warning, held
        // for the new placement, goes with it. After bind (a release, say,
        // leaves nothing below) the track shows what fallbackValue gives.
        this.warn?.(
          part,
          absentBelow ? 'absent' : 'missing',
          missingFallback(part)
        );
      } else if (this.warn && part.morph) {
        // A morph warns from its check: a failure after bind makes the
        // track discrete, a geometry misfit drops the pins (§5.12).
        const m = rec.morph;
        if (m && !m.ok) this.warn(part, 'morph', m.why);
        else if (m?.dropped) this.warn(part, 'pins', m.dropped);
      } else if (this.warn && !matches(part, value)) {
        if (brokenRelative(part, value)) this.warn(part, 'relative');
        else {
          // Not relative and not matching: both ends are there.
          const { start, end } = endsOf(part, value);
          this.warn(part, discreteReason(start!, end));
        }
      }
      return rec;
    } finally {
      this.#inProgress.delete(part);
    }
  }

  #wrapperCapture(
    P: Placement,
    part: BPart,
    wrap: WrapInfo,
    lower: (chan: Channel, time: number) => Item,
    fz: number | undefined,
    chan: Channel = part.chan,
    prune = true
  ): Sampled {
    const slot = part.slot as Extract<BPart['slot'], { kind: 'wrapper' }>;
    const W = P.at + wrap.wLocal;
    const outside = below(
      stack(
        P.root,
        wrap.wLocal,
        chan,
        this.ctx(P, wrap.node, wrap.along, prune, true),
        false,
        fz
      )
    );
    const base = composeKind([lower(chan, W), ...outside], chan, this.warn);
    // The inner animation alone, forwards in its own time. It reads every
    // contribution below the track except values that need a capture not
    // yet resolved: a later inner start, or the same and later declared.
    const inner = below(
      stack(
        wrap.node.child,
        slot.uInner,
        chan,
        this.ctx(P, part.track, slot.along, prune)
      )
    ).filter((it) => !it.part || !it.needs || earlier(it.part, part));
    return compose([baseItem(base.v, base.kind), ...inner], chan, this.warn);
  }

  /** The sample at T on the channels of some targets, as `sample` gives them. */
  sampleTargets(
    T: number,
    targets: Iterable<object>,
    keep: (target: object) => boolean
  ): Map<Channel, Sampled> {
    const out = new Map<Channel, Sampled>();
    const period = this.#periodAt(T);
    if (!period) return out;
    for (const target of targets) {
      const chans = period.byTarget.get(target);
      if (!chans || !keep(target)) continue;
      for (const chan of chans) {
        if (period.firstAt.get(chan)! <= T)
          out.set(chan, this.composite(chan, T));
      }
    }
    return out;
  }

  /**
   * The sample at T: every channel bound in T's period by entries with
   * at <= T (§5.4.5). Pure; the write path samples only the targets it
   * visits, with `sampleTargets`.
   */
  sample(T: number): Map<Channel, Sampled> {
    const out = new Map<Channel, Sampled>();
    const period = this.#periodAt(T);
    if (!period) return out;
    for (const chans of period.byTarget.values()) {
      for (const chan of chans) {
        if (period.firstAt.get(chan)! <= T)
          out.set(chan, this.composite(chan, T));
      }
    }
    return out;
  }
}

/**
 * Whether a part's ends still match, given its capture (§5.3.3). A morph's
 * part warns from its stored check instead, so it never comes here.
 */
export function matches(part: BPart, C: Value): boolean {
  if (brokenRelative(part, C)) return false;
  if (part.switchAt !== undefined) return true;
  const { start, end } = endsOf(part, C);
  if (start === undefined) return true;
  if (start.type === 'discrete' && end.type === 'discrete') return true;
  return plainMatch(start, end);
}

function earlier(a: BPart, b: BPart): boolean {
  const ua = a.slot.kind === 'wrapper' ? a.slot.uInner : -Infinity;
  const ub = b.slot.kind === 'wrapper' ? b.slot.uInner : -Infinity;
  return ua < ub || (ua === ub && a.id < b.id);
}

/**
 * What a track does where its capture finds no value after bind, `absent`
 * (§4.3, issue 1, item 75) or nothing at all (item 130), as `fallbackValue`
 * decides it, and which value to give instead: a `from` where it captures
 * its start, a `to` where it captures its end (a `from()`).
 */
export function missingFallback(part: BPart): string {
  const give = part.end.k === 'c' ? 'give a to value' : 'give a from value';
  const relative = part.start.k === 'c+' || part.end.k === 'c+';
  const taken =
    part.end.k === 'v' ? 'its end' : part.start.k === 'v' ? 'its start' : '0';
  if (relative)
    return `the track takes ${taken} as the captured value, which its relative value counts from; ${give}`;
  return `the track shows ${taken}; ${give}`;
}

/** What a capture shows when there is nothing to capture: the end, unmoved. */
function fallbackValue(part: BPart): Value {
  if (part.end.k === 'v') return part.end.v;
  if (part.start.k === 'v') return part.start.v;
  return { type: 'number', n: 0 };
}

// Quiet times (§5.4.6): where a placement's stack on a channel is empty by a
// time comparison, so evaluation leaves it out unbuilt.

/**
 * @internal For the equivalence tests only: the skip, its block index and the
 * player's drop of spent placements (§5.7) can each be turned off, to compare
 * with them on. On in the library.
 */
export const letGoSwitches = { skip: true, index: true, drop: true };

/** Evaluates a tree only to see which contributions are present. */
const QUIET_CTX: EvalContext = {
  sentinel: null,
  capture: () => {
    throw new Error('a quiet bound read a capture');
  },
  prune: true,
};

const nextDown = (x: number): number => -nextUp(-x);

/**
 * For a child that runs at `fl(t - o)`: every double past the result gives a
 * child time past `a`, and every double before the other gives one before
 * `b`. An offset of 0 is exact.
 */
function afterSub(o: number, a: number): number {
  return o === 0 || !Number.isFinite(a) ? a : nextUp(o + nextUp(a));
}

function beforeSub(o: number, b: number): number {
  return o === 0 || !Number.isFinite(b) ? b : nextDown(o + nextDown(b));
}

/**
 * Local times that bound where `stack(node, t, chan)` can be non-empty: it
 * is empty at every double `t > after` and every double `t < before`,
 * `±Infinity` included (§5.4.6).
 */
export interface QuietBounds {
  readonly after: number;
  readonly before: number;
}

const NEVER: QuietBounds = { after: -Infinity, before: Infinity };
const ALWAYS: QuietBounds = { after: Infinity, before: -Infinity };

/**
 * The quiet bounds of a node on a channel, by the rules of §5.4.6. Each rule
 * bounds the time the evaluator computes for the child, rounding outward at
 * that operation, so it holds in doubles with no assumption on magnitude,
 * count of operations or depth. They read the bound tree only.
 */
export function quietBounds(node: BNode, chan: Channel): QuietBounds {
  if (!node.chans.has(chan)) return NEVER;
  switch (node.kind) {
    case 'track': {
      // Present at s <= t <= e, or by a fill outside: exact comparisons.
      const part = node.parts.find((p) => p.chan === chan);
      if (!part) return NEVER;
      return {
        after: part.fwd && !part.openEnd ? Infinity : (node.hold ?? node.e),
        before: part.bwd && !part.openStart ? -Infinity : node.s,
      };
    }
    case 'marker':
    case 'hold':
      return NEVER;
    case 'seq':
    case 'par': {
      // A child runs at fl(t - offset); a par's offset is 0.
      let after = -Infinity;
      let before = Infinity;
      const idx = childrenFor(node, chan);
      for (const i of typeof idx === 'number' ? [idx] : idx) {
        const off = node.kind === 'seq' ? node.offsets[i]! : 0;
        const b = quietBounds(node.children[i]!, chan);
        after = Math.max(after, afterSub(off, b.after));
        before = Math.min(before, beforeSub(off, b.before));
      }
      return { after, before };
    }
    case 'at': {
      // The child runs at fl(t - offset). Before a start cut the node shows
      // the child's stack at the cut, frozen, backward fills only, as the
      // evaluator computes it. If that shows, the child shows at the cut, so
      // its `after` is at or past the cut already.
      const b = quietBounds(node.child, chan);
      const cutShows =
        node.offset < 0 &&
        stack(node.child, -node.offset, chan, QUIET_CTX, true).some(
          (it) => it.sentinel || it.bwd
        );
      return {
        after: afterSub(node.offset, b.after),
        before: cutShows ? -Infinity : beforeSub(node.offset, b.before),
      };
    }
    case 'speed': {
      // The child runs at fl(t * f), f > 0.
      const b = quietBounds(node.child, chan);
      const f = node.f;
      return {
        after:
          f === 1 || !Number.isFinite(b.after)
            ? b.after
            : nextUp(nextUp(b.after) / f),
        before:
          f === 1 || !Number.isFinite(b.before)
            ? b.before
            : nextDown(nextDown(b.before) / f),
      };
    }
    case 'reverse': {
      // The child runs at fl(d - t): past the end, before its own start.
      const b = quietBounds(node.child, chan);
      const d = node.d;
      if (!Number.isFinite(d)) return ALWAYS;
      return {
        after: Number.isFinite(b.before)
          ? nextUp(d - nextDown(b.before))
          : -b.before,
        before: Number.isFinite(b.after)
          ? nextDown(d - nextUp(b.after))
          : -b.after,
      };
    }
    case 'warp': {
      // Before 0 the child runs at t; inside [0, D] at an eased time that
      // can be anywhere in it; past D at fl(fl(dc + t) - D).
      const b = quietBounds(node.child, chan);
      const before = Math.min(b.before, 0);
      const dc = node.child.d;
      if (!Number.isFinite(b.after) || !Number.isFinite(dc))
        return { after: Infinity, before };
      const D = node.D;
      return {
        after: Math.max(D, nextUp(nextUp(D + nextUp(b.after)) - dc)),
        before,
      };
    }
    case 'repeat': {
      // Before 0, copy 0 runs at t itself.
      const b = quietBounds(node.child, chan);
      const before = Math.min(b.before, 0);
      const d = node.child.d;
      if (node.k === Infinity || !Number.isFinite(d))
        return { after: Infinity, before };
      // Past the last copy's cut it shows that copy frozen at the cut,
      // forward fills only, the same at every such time and at Infinity.
      if (stack(node, Infinity, chan, QUIET_CTX).length > 0)
        return { after: Infinity, before };
      // The evaluator reaches it once the copy is the last, at
      // t >= last * p exactly, and fl(t - fl(last * p)) > cutEnd. The
      // expressions are copyAt's and stack's own.
      const p = d + node.gap;
      const last = Math.ceil(node.k) - 1;
      const start = last * p;
      const cutEnd = (node.k - Math.ceil(node.k) + 1) * d;
      return { after: nextUp(start + nextUp(cutEnd)), before };
    }
  }
}

const STEADY: QuietBounds = { after: -Infinity, before: Infinity };
const UNSTEADY: QuietBounds = { after: Infinity, before: -Infinity };

/**
 * Local times that bound where `stack(node, t, chan)` can change (issue 1,
 * item 183): it is the same stack, with the same values, at every double
 * `t > after`, and at every double `t < before`. As `quietBounds`, with a
 * fill counted as a value that holds rather than as presence: a track holds
 * past its end (or its hold) and before its start, and a node whose own
 * choice changes with t (which children have started, a start cut, the
 * last copy of a repeat, a wrapper's capture time) bounds it by that too.
 * It reads the bound tree only.
 */
export function steadyBounds(node: BNode, chan: Channel): QuietBounds {
  if (!node.chans.has(chan)) return STEADY;
  switch (node.kind) {
    case 'track': {
      // Past e (and past a hold) a track shows its end value or nothing,
      // before s its start value or nothing: exact comparisons.
      if (!node.parts.some((p) => p.chan === chan)) return STEADY;
      return {
        after: Math.max(node.e, node.hold ?? -Infinity),
        before: node.s,
      };
    }
    case 'marker':
    case 'hold':
      return STEADY;
    case 'seq':
    case 'par': {
      // A child runs at fl(t - offset), and the children are ordered by
      // whether they have started at t.
      let after = -Infinity;
      let before = Infinity;
      const idx = childrenFor(node, chan);
      for (const i of typeof idx === 'number' ? [idx] : idx) {
        const c = node.children[i]!;
        const off = node.kind === 'seq' ? node.offsets[i]! : 0;
        const b = steadyBounds(c, chan);
        const start = off + c.lead;
        after = Math.max(after, afterSub(off, b.after), start);
        before = Math.min(before, beforeSub(off, b.before), start);
      }
      return { after, before };
    }
    case 'at': {
      // The child runs at fl(t - offset); before a start cut the node shows
      // the child's stack at the cut, frozen.
      const b = steadyBounds(node.child, chan);
      if (node.offset >= 0)
        return {
          after: afterSub(node.offset, b.after),
          before: beforeSub(node.offset, b.before),
        };
      const cut = -node.offset;
      return {
        after: afterSub(node.offset, Math.max(b.after, cut)),
        before: beforeSub(node.offset, cut),
      };
    }
    case 'speed': {
      const b = steadyBounds(node.child, chan);
      const f = node.f;
      return {
        after:
          f === 1 || !Number.isFinite(b.after)
            ? b.after
            : nextUp(nextUp(b.after) / f),
        before:
          f === 1 || !Number.isFinite(b.before)
            ? b.before
            : nextDown(nextDown(b.before) / f),
      };
    }
    case 'reverse': {
      const b = steadyBounds(node.child, chan);
      const d = node.d;
      if (!Number.isFinite(d)) return UNSTEADY;
      let after = Number.isFinite(b.before)
        ? nextUp(d - nextDown(b.before))
        : -b.before;
      let before = Number.isFinite(b.after)
        ? nextDown(d - nextUp(b.after))
        : -b.after;
      // Before its capture time the stack leaves out what needs a capture.
      if (node.wrap) {
        after = Math.max(after, node.wrap.wIn);
        before = Math.min(before, node.wrap.wIn);
      }
      return { after, before };
    }
    case 'warp': {
      const b = steadyBounds(node.child, chan);
      const before = Math.min(b.before, 0);
      const dc = node.child.d;
      if (!Number.isFinite(b.after) || !Number.isFinite(dc))
        return { after: Infinity, before };
      const D = node.D;
      return {
        after: Math.max(D, nextUp(nextUp(D + nextUp(b.after)) - dc)),
        before,
      };
    }
    case 'repeat': {
      // Before 0, copy 0 runs at t itself; past the last copy's cut the
      // node shows that copy frozen at the cut (quietBounds' expressions).
      const b = steadyBounds(node.child, chan);
      const wIn = node.wrap?.wIn;
      let before = Math.min(b.before, 0);
      if (wIn !== undefined) before = Math.min(before, wIn);
      const d = node.child.d;
      if (node.k === Infinity || !Number.isFinite(d))
        return { after: Infinity, before };
      const p = d + node.gap;
      const last = Math.ceil(node.k) - 1;
      const start = last * p;
      const cutEnd = (node.k - Math.ceil(node.k) + 1) * d;
      let after = nextUp(start + nextUp(cutEnd));
      if (wIn !== undefined) after = Math.max(after, wIn);
      return { after, before };
    }
  }
}

const steadyTimes = new WeakMap<Placement, number | Map<Channel, number>>();

/**
 * The absolute time after which a placement's stack on a channel, under its
 * control, no longer changes (issue 1, item 183): a control's time, since a
 * controlled stack is read at it, or else `S + after`, rounded outward as
 * `uncontrolledQuiet` rounds. Computed once for every channel the
 * placement binds, at first use.
 */
export function steadyAt(P: Placement, chan: Channel): number {
  if (P.control) return P.control.at;
  let m = steadyTimes.get(P);
  if (m === undefined) {
    const each = new Map<Channel, number>();
    let all: number | undefined;
    let same = true;
    for (const c of P.chans) {
      const a = steadyBounds(P.root, c).after;
      const S =
        P.at === 0 || !Number.isFinite(a) ? a : nextUp(P.at + nextUp(a));
      each.set(c, S);
      if (all === undefined) all = S;
      else if (S !== all) same = false;
    }
    m = same && all !== undefined ? all : each;
    steadyTimes.set(P, m);
  }
  return typeof m === 'number' ? m : (m.get(chan) ?? Infinity);
}

/**
 * The absolute quiet time of a placement on a channel with no control:
 * `S + q`, rounded outward, or `q` itself at `S = 0`, since the placement
 * runs at `fl(T - S)` (§5.4.6). Computed once for every channel the
 * placement binds, at first use, and kept as one number when they agree (a
 * timeline over many targets usually does), else per channel.
 */
export function uncontrolledQuiet(P: Placement, chan: Channel): number {
  let m = P.quiet;
  if (m === null) {
    const each = new Map<Channel, number>();
    let all: number | undefined;
    let same = true;
    for (const c of P.chans) {
      const q = quietBounds(P.root, c).after;
      const Q =
        P.at === 0 || !Number.isFinite(q) ? q : nextUp(P.at + nextUp(q));
      if (Q === Infinity && Number.isFinite(q)) P.quietOverflow = true;
      each.set(c, Q);
      if (all === undefined) all = Q;
      else if (Q !== all) same = false;
    }
    P.quiet = m = same && all !== undefined ? all : each;
  }
  return typeof m === 'number' ? m : m.get(chan)!;
}

/**
 * The effective quiet time `Q(P, c)`, absolute: the placement's stack on
 * the channel, under its control, is empty at every `T > Q` (§5.4.6). A
 * cancel compares absolute times with the same `S + q`.
 */
export function effectiveQuiet(P: Placement, chan: Channel): number {
  const Q = uncontrolledQuiet(P, chan);
  const c = P.control;
  if (c === null) return Q;
  switch (c.kind) {
    case 'release':
      return Math.min(Q, c.at);
    case 'cancel':
      return c.at > Q ? Q : Infinity;
    case 'finish':
      // §5.4.6 asks whether q is finite. A finite q can still give an
      // infinite S + q once rounded (q near the largest double): only then,
      // noted when the quiet times were computed, look at q itself.
      if (Q < Infinity) return Math.min(Q, c.at);
      return P.quietOverflow && Number.isFinite(quietBounds(P.root, chan).after)
        ? c.at
        : Infinity;
  }
}

/**
 * @internal When `P` can show nothing more (§5.7, memory): the later of its
 * effective end and each channel's effective quiet time. Infinity while it
 * can still show something: a forward fill, a loop, a value a cancel froze.
 */
export function spentAt(P: Placement): number {
  const c = P.control;
  let E = P.at + P.duration;
  if (c !== null && c.at < E) E = c.at;
  for (const chan of P.chans) E = Math.max(E, effectiveQuiet(P, chan));
  return E;
}

/** A channel's quiet index in its period, extended to the list's length. */
function quietIndex(
  period: Period,
  chan: Channel,
  list: readonly Placement[]
): QuietIndex {
  let qi = period.quiet.get(chan);
  if (!qi) period.quiet.set(chan, (qi = { q: [], max: [] }));
  for (let i = qi.q.length; i < list.length; i++) {
    const Q = effectiveQuiet(list[i]!, chan);
    qi.q.push(Q);
    const b = i >> 5;
    qi.max[b] = (i & 31) === 0 ? Q : Math.max(qi.max[b]!, Q);
  }
  return qi;
}

/** P's position in a channel's list, by `index`, which rises along it. */
function positionOf(list: readonly Placement[], P: Placement): number {
  let lo = 0;
  let hi = list.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const x = list[mid]!;
    if (x === P) return mid;
    if (x.index < P.index) lo = mid + 1;
    else hi = mid - 1;
  }
  return list.lastIndexOf(P);
}

/**
 * A control appended to P, or removed by a truncate: each channel's index
 * updates P's entry and its block's latest, and nothing else
 * (`O(log n + 32)`).
 */
export function quietControlled(P: Placement): void {
  for (const chan of P.chans) {
    const qi = P.period.quiet.get(chan);
    const list = P.period.byChan.get(chan);
    if (!qi || !list) continue;
    const i = positionOf(list, P);
    if (i < 0 || i >= qi.q.length) continue;
    qi.q[i] = effectiveQuiet(P, chan);
    const b = i >> 5;
    let m = -Infinity;
    for (let j = b << 5, end = Math.min(qi.q.length, j + 32); j < end; j++)
      m = Math.max(m, qi.q[j]!);
    qi.max[b] = m;
  }
}

/**
 * P is about to leave its lists (a drop, or a failed bind): each index is
 * cut back to the start of P's block, to be extended again at next use.
 */
export function quietRemoved(P: Placement): void {
  for (const chan of P.chans) {
    const qi = P.period.quiet.get(chan);
    const list = P.period.byChan.get(chan);
    if (!qi || !list) continue;
    const i = positionOf(list, P);
    if (i < 0) continue;
    const b = i >> 5;
    if (qi.q.length > b << 5) qi.q.length = b << 5;
    if (qi.max.length > b) qi.max.length = b;
  }
}

/**
 * @internal For the equivalence tests only: off, a write that composes a
 * channel finds where its value holds by visiting every placement on the
 * channel, as before the steady index (issue 1, item 196). On in the
 * library, from 16 placements on the channel: below that, visiting them
 * costs less than keeping the index.
 */
export const steadyIndexSwitch = { on: true, min: 16 };

/**
 * Where a channel's value at T holds over, from its placements in T's
 * period (`list`, its list in `byChan`) and `end`, the period's end: the
 * latest steady time of those that have started by T (`at <= T`), or
 * -Infinity, and the earliest `at` of those that have not, or `end`
 * (issue 1, items 183 and 196). From 16 placements, read from the
 * channel's steady index, which skips each part of the list whose
 * placements have all started or none has. `work`, when given, counts the
 * placements and index nodes visited (for the tests).
 */
export function steadySpan(
  period: Period,
  chan: Channel,
  list: readonly Placement[],
  T: number,
  end: number,
  work?: { n: number }
): { lo: number; hi: number } {
  const out = { lo: -Infinity, hi: end };
  if (!steadyIndexSwitch.on || list.length < steadyIndexSwitch.min) {
    if (work) work.n += list.length;
    for (const P of list) {
      if (P.at > T) {
        if (P.at < out.hi) out.hi = P.at;
        continue;
      }
      const S = steadyAt(P, chan);
      if (S > out.lo) out.lo = S;
    }
    return out;
  }
  const ix = steadyIndex(period, chan, list);
  steadyScan(ix, ix.s.length - 1, 0, T, out, work);
  return out;
}

/** Folds index node j of level k into `out`, its children where it must. */
function steadyScan(
  ix: SteadyIndex,
  k: number,
  j: number,
  T: number,
  out: { lo: number; hi: number },
  work: { n: number } | undefined
): void {
  if (work) work.n++;
  // Every placement here has started: the latest steady time counts.
  if (ix.hi[k]![j]! <= T) {
    if (ix.s[k]![j]! > out.lo) out.lo = ix.s[k]![j]!;
    return;
  }
  // None has: the earliest start counts. A leaf is always one or the other.
  if (ix.lo[k]![j]! > T) {
    if (ix.lo[k]![j]! < out.hi) out.hi = ix.lo[k]![j]!;
    return;
  }
  const a = 2 * j;
  steadyScan(ix, k - 1, a, T, out, work);
  if (a + 1 < ix.s[k - 1]!.length) steadyScan(ix, k - 1, a + 1, T, out, work);
}

/**
 * A placement's steady time on a channel as the index keeps it. A guard:
 * `steadyAt` gives no NaN today (starts are finite and bounds only overflow
 * to ±Infinity), but a NaN in a node would hide its sibling's value, so one
 * is kept as -Infinity, which never counts.
 */
function steadyLeaf(P: Placement, chan: Channel): number {
  const S = steadyAt(P, chan);
  return S === S ? S : -Infinity;
}

/** A channel's steady index in its period, extended to the list's length. */
function steadyIndex(
  period: Period,
  chan: Channel,
  list: readonly Placement[]
): SteadyIndex {
  let ix = period.steady.get(chan);
  if (!ix) period.steady.set(chan, (ix = { s: [[]], lo: [[]], hi: [[]] }));
  const from = ix.s[0]!.length;
  for (let i = from; i < list.length; i++) {
    const P = list[i]!;
    ix.s[0]!.push(steadyLeaf(P, chan));
    ix.lo[0]!.push(P.at);
    ix.hi[0]!.push(P.at);
  }
  steadyBuild(ix, from);
  return ix;
}

/**
 * Fills the nodes above leaves from `from` on, level by level, each from
 * its one or two children: after a cut near the front the new leaves cost
 * one pass per level, not a walk to the top for each (`O(n)`, where one
 * `steadyUp` per leaf is `O(n log n)`).
 */
function steadyBuild(ix: SteadyIndex, from: number): void {
  const n = ix.s[0]!.length;
  if (from >= n) return;
  let first = from;
  for (let k = 1; (n - 1) >> (k - 1) > 0; k++) {
    first >>= 1;
    if (k === ix.s.length) {
      ix.s.push([]);
      ix.lo.push([]);
      ix.hi.push([]);
    }
    const S = ix.s[k - 1]!;
    const L = ix.lo[k - 1]!;
    const H = ix.hi[k - 1]!;
    const len = ((n - 1) >> k) + 1;
    for (let j = first; j < len; j++) {
      const a = 2 * j;
      let s = S[a]!;
      let lo = L[a]!;
      let hi = H[a]!;
      if (a + 1 < S.length) {
        if (S[a + 1]! > s) s = S[a + 1]!;
        if (L[a + 1]! < lo) lo = L[a + 1]!;
        if (H[a + 1]! > hi) hi = H[a + 1]!;
      }
      ix.s[k]![j] = s;
      ix.lo[k]![j] = lo;
      ix.hi[k]![j] = hi;
    }
  }
}

/**
 * Recomputes the nodes above leaf i, up to the one node that covers every
 * leaf: each from its one or two children.
 */
function steadyUp(ix: SteadyIndex, i: number): void {
  const n = ix.s[0]!.length;
  for (let k = 1; (n - 1) >> (k - 1) > 0; k++) {
    const S = ix.s[k - 1]!;
    const L = ix.lo[k - 1]!;
    const H = ix.hi[k - 1]!;
    const j = i >> k;
    const a = 2 * j;
    let s = S[a]!;
    let lo = L[a]!;
    let hi = H[a]!;
    if (a + 1 < S.length) {
      if (S[a + 1]! > s) s = S[a + 1]!;
      if (L[a + 1]! < lo) lo = L[a + 1]!;
      if (H[a + 1]! > hi) hi = H[a + 1]!;
    }
    if (k === ix.s.length) {
      ix.s.push([]);
      ix.lo.push([]);
      ix.hi.push([]);
    }
    ix.s[k]![j] = s;
    ix.lo[k]![j] = lo;
    ix.hi[k]![j] = hi;
  }
}

/** Cuts a steady index back to its first n leaves. */
function steadyCut(ix: SteadyIndex, n: number): void {
  if (n >= ix.s[0]!.length) return;
  let levels = 1;
  while (n > 0 && (n - 1) >> (levels - 1) > 0) levels++;
  ix.s.length = ix.lo.length = ix.hi.length = levels;
  for (let k = 0; k < levels; k++) {
    const len = n === 0 ? 0 : ((n - 1) >> k) + 1;
    ix.s[k]!.length = ix.lo[k]!.length = ix.hi[k]!.length = len;
  }
  if (n > 0) steadyUp(ix, n - 1);
}

/**
 * A control appended to P, or removed by a truncate: each channel's steady
 * index updates P's leaf and the nodes above it (`O(log n)`).
 */
export function steadyControlled(P: Placement): void {
  for (const chan of P.chans) {
    const ix = P.period.steady.get(chan);
    const list = P.period.byChan.get(chan);
    if (!ix || !list) continue;
    const i = positionOf(list, P);
    if (i < 0 || i >= ix.s[0]!.length) continue;
    ix.s[0]![i] = steadyLeaf(P, chan);
    steadyUp(ix, i);
  }
}

/**
 * P is about to leave its lists (a drop, or a failed bind): each steady
 * index is cut back to P's position, to be extended again at next use.
 */
export function steadyRemoved(P: Placement): void {
  for (const chan of P.chans) {
    const ix = P.period.steady.get(chan);
    const list = P.period.byChan.get(chan);
    if (!ix || !list) continue;
    const i = positionOf(list, P);
    if (i >= 0) steadyCut(ix, i);
  }
}
