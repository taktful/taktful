import { nextUp } from './clock.ts';
import { warpInverse } from './ease.ts';
import type {
  BMarker,
  BNode,
  BRepeat,
  BWarp,
  Control,
  Placement,
} from './model.ts';

/**
 * Markers (§5.8): named points in an animation's time, mapped through the
 * combinators like zero-length tracks. Once per copy in a repeat, mirrored
 * in `reverse`, and in a `warp` at the earliest outer time that reaches it.
 */

export interface MarkerReport {
  readonly name: string;
  readonly data: unknown;
  /** The first crossing in the reported interval, in program time. */
  readonly time: number;
  /** How many times it was crossed in the interval (a loop after a stall). */
  readonly count: number;
  /** Jumped over by `finish()`. */
  readonly skipped: boolean;
}

type Up = (t: number) => number;

/**
 * The way up from a node to the root: each link maps the node's local time
 * to its parent's, and, under a `seq` or `par`, gives the node's rank among
 * its siblings at the parent's time.
 */
interface Link {
  readonly up: Up;
  readonly rank: ((parentT: number) => number) | null;
  readonly next: Link | null;
}

/** A child's position in its parent's stack at local time t, lowest first (§5.4.2). */
function rankAmong(starts: readonly number[], i: number, t: number): number {
  const me = starts[i]!;
  let below = 0;
  for (let j = 0; j < starts.length; j++) {
    if (j === i) continue;
    const s = starts[j]!;
    const lower =
      me <= t
        ? s > t || s < me || (s === me && j < i)
        : s > t && (s > me || (s === me && j > i));
    if (lower) below++;
  }
  return below;
}

/**
 * The ranks going up `chain` from local time t, innermost first, onto
 * `out`. Returns the time at the top of the chain.
 */
function ranksUp(chain: Link | null, t: number, out: number[]): number {
  for (let l = chain; l; l = l.next) {
    t = l.up(t);
    if (l.rank) out.push(l.rank(t));
  }
  return t;
}

/** Precedence at a crossing, from the root down (§5.4.2). */
function rankOf(chain: Link | null, t: number): number[] {
  const out: number[] = [];
  ranksUp(chain, t, out);
  return out.reverse();
}

function compareRank(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i]! - b[i]!;
  }
  return a.length - b.length;
}

/*
 * The walk below goes down the tree with a range of local times, and the
 * occurrences it finds are decided by their program time, computed going
 * up (`map`). So each range it passes down is rounded outward (§5.4.6's
 * three facts): it holds every child time whose time going up, in doubles,
 * falls in the parent's range. It may hold a few more, which the decision
 * in program time leaves out.
 */
const nextDown = (x: number): number => -nextUp(-x);

/** For a child at `fl(t + o)`: the least child time that can reach `lo`. */
function belowSum(lo: number, o: number): number {
  return o === 0 || lo === -Infinity ? lo : nextDown(nextDown(lo) - o);
}

/** For a child at `fl(t + o)`: the greatest child time that can reach `hi`. */
function aboveSum(hi: number, o: number): number {
  return o === 0 || hi === Infinity ? hi : nextUp(nextUp(hi) - o);
}

/** For a child at `fl(k - t)`: the least child time that can reach `hi` or less. */
function belowDiff(k: number, hi: number): number {
  return hi === Infinity ? -Infinity : nextDown(k - nextUp(hi));
}

/** For a child at `fl(k - t)`: the greatest child time that can reach `lo` or more. */
function aboveDiff(k: number, lo: number): number {
  return lo === -Infinity ? Infinity : nextUp(k - nextDown(lo));
}

/** For a child at `fl(t / f)`: the least child time that can reach `lo`. */
function belowQuot(lo: number, f: number): number {
  return f === 1 || lo === -Infinity ? lo : nextDown(nextDown(lo) * f);
}

/** For a child at `fl(t / f)`: the greatest child time that can reach `hi`. */
function aboveQuot(hi: number, f: number): number {
  return f === 1 || hi === Infinity ? hi : nextUp(nextUp(hi) * f);
}

/**
 * The index of a repeat's last copy, as the walk of every copy has it: a
 * double, which past 2^53 copies is one more than `lastIndex`.
 */
const lastOf = (node: BRepeat): number =>
  node.k === Infinity ? Infinity : Math.ceil(node.k) - 1;

/** The index of a finite repeat's last copy. */
const lastIndex = (node: BRepeat): bigint => BigInt(Math.ceil(node.k)) - 1n;

/** Where a repeat's last copy is cut, in its own time. */
const cutOf = (node: BRepeat): number =>
  (node.k - Math.ceil(node.k) + 1) * node.child.d;

/**
 * `node` and the nodes below it that `wants` holds of, a parent before its
 * children. Nothing below a node it does not hold of is listed. In place
 * of a recursion: a tree can be deeper than the stack.
 */
function below(node: BNode, wants: (n: BNode) => boolean): BNode[] {
  const out = [node];
  for (let i = 0; i < out.length; i++) {
    const n = out[i]!;
    if (n.kind === 'seq' || n.kind === 'par') {
      for (const c of n.children) if (wants(c)) out.push(c);
    } else if (
      n.kind === 'at' ||
      n.kind === 'repeat' ||
      n.kind === 'reverse' ||
      n.kind === 'speed' ||
      n.kind === 'warp'
    ) {
      if (wants(n.child)) out.push(n.child);
    }
  }
  return out;
}

const hasMarkersCache = new WeakMap<BNode, boolean>();

function hasMarkers(node: BNode): boolean {
  const known = hasMarkersCache.get(node);
  if (known !== undefined) return known;
  const todo = below(node, (n) => !hasMarkersCache.has(n));
  // Children first.
  for (let i = todo.length - 1; i >= 0; i--) {
    const n = todo[i]!;
    let v: boolean;
    switch (n.kind) {
      case 'marker':
        v = true;
        break;
      case 'track':
      case 'hold':
        v = false;
        break;
      case 'seq':
      case 'par':
        v = n.children.some((c) => hasMarkersCache.get(c));
        break;
      default:
        v = hasMarkersCache.get(n.child)!;
    }
    hasMarkersCache.set(n, v);
  }
  return hasMarkersCache.get(node)!;
}

const startsCache = new WeakMap<BNode, number[]>();

function startsOf(node: BNode & { kind: 'seq' | 'par' }): number[] {
  let s = startsCache.get(node);
  if (!s) {
    s = node.children.map(
      (c, i) => (node.kind === 'seq' ? node.offsets[i]! : 0) + c.lead
    );
    startsCache.set(node, s);
  }
  return s;
}

/*
 * One walk, `step`, two ways.
 *
 * The walk of every copy (`Run.every`) goes into every node that has a
 * marker and through a repeat's copies one by one. It defines what is
 * reported: an occurrence is a marker and one copy per repeat above it,
 * found when the range is not empty at any node on the way down and holds
 * the marker's time, in a copy between `first` and `end`.
 *
 * The counted walk reports the same without visiting every copy, by
 * shortcuts that are each an exact statement about what the walk of every
 * copy would find:
 *
 * - empty: a node whose range misses it (`Info.eLo`, `Info.eHi`) holds
 *   nothing.
 * - whole: a node whose range covers it (`Info.a`, `Info.b`) holds what it
 *   holds with the range (-Infinity, Infinity). The least and greatest
 *   local times of that (`Info.extent`), mapped up, bound every occurrence's
 *   program time, since each step up is monotone in doubles: both out on
 *   one side, the node holds nothing kept; both kept, everything below is
 *   kept and no time below is compared again (`KEEP`).
 * - groups: a copy of a repeat is walked through its start, its direction
 *   and its cut only, so copies that share them are walked once, times
 *   how many they are.
 * - lists: a repeat is the one node that comes to its child more than
 *   once in a walk. So it is at a repeat's child that the two times above
 *   are kept, and what the child holds by marker (a count, the least and
 *   greatest local times) where that saves coming to it again: whole, and
 *   covered from one side with the other end a constant of the tree (a
 *   cut), by that end (`listTaken`). A `warp` keeps the same of its
 *   child's occurrences, once that child has been walked.
 * - runs: in a repeat, which copies are whole, which are empty and which
 *   share a start is found by search over the copy index: the range a
 *   copy passes down and the times it maps up are monotone in its start.
 *   Copies hold the same occurrences where the range they all have in
 *   common and the range that holds all of theirs find as many (`runs`).
 *
 * What is left is walked: the copies an end of a range falls in, and
 * every node that is not under a repeat, which a walk comes to once.
 *
 * What a node needs before it is gone into (`Info`) is a few numbers from
 * its children's, built with the tree and with no walk.
 *
 * The walk keeps its own stack (`stack`): a node pushes its children and
 * returns, so a tree's depth costs no depth of calls, and work that
 * follows a node's children is a task pushed under them.
 */

/**
 * For reviews and tests. A repeat whose copies the walk of every copy
 * would visit number fewer than `blockMin` has them walked one by one,
 * and counted otherwise: 0 counts every repeat, `Infinity` none that the
 * walk of every copy can count (up to 2^53 copies). `everyCopy` uses that
 * walk for the whole tree. `ways`: a tally keeps the way up to its markers
 * (true), does not (false), or does in a placement whose markers have
 * tied in time before (null). `visits` counts the nodes a walk comes to,
 * of either kind, and the entries it reads of the lists kept (a repeat's
 * child's by marker, a warp's by occurrence, and its precedences asked
 * for), and `sums` the per-marker sums kept less those let go (`Lists`),
 * since they were last set. `checkCounts`: each count a run
 * of copies makes (`holding`, `countAt`) is made again with every run
 * walked, and a search's again with no lookup (`noLookups`), and each
 * must come out the same.
 *
 * @internal
 */
export const walkTuning = {
  blockMin: 16,
  everyCopy: false,
  ways: null as boolean | null,
  visits: 0,
  sums: 0,
  checkCounts: false,
};

/**
 * The entries of lists read, of all those in `visits`, never reset: the
 * walking that pays for runs' tests (`PAID`) is measured in nodes alone.
 */
let entriesRead = 0;

/** Reads `n` entries of a list kept, or a warp's occurrences. */
function entries(n: number): void {
  walkTuning.visits += n;
  entriesRead += n;
}

/** The nodes come to, as `visits` counts them less the entries read. */
const nodesCome = (): number => walkTuning.visits - entriesRead;

/** A count of crossings: a number while that is exact, a bigint past it. */
type Count = number | bigint;
const SAFE = Number.MAX_SAFE_INTEGER;
const SAFE_BIG = BigInt(SAFE);

function plus(a: Count, b: Count): Count {
  if (typeof a === 'number' && typeof b === 'number') {
    const s = a + b;
    if (s <= SAFE) return s;
  }
  return BigInt(a) + BigInt(b);
}

function times(a: Count, b: Count): Count {
  if (typeof a === 'number' && typeof b === 'number') {
    const s = a * b;
    if (s <= SAFE) return s;
  }
  return BigInt(a) * BigInt(b);
}

const toCount = (n: bigint): Count => (n <= SAFE_BIG ? Number(n) : n);

/** One marker's occurrences in a node, in the node's time. */
interface Sum {
  readonly marker: BMarker;
  readonly count: Count;
  readonly min: number;
  readonly max: number;
}

/** The least and greatest local time of a node's occurrences. */
interface Extent {
  min: number;
  max: number;
}

/** Occurrences by marker, with the extent of them all. */
interface Sums extends Extent {
  readonly list: readonly Sum[];
  /** The list by marker, once a count for a search has asked (`indexOf`). */
  index?: Map<BMarker, Sum>;
}

const EMPTY: Sums = { list: [], min: Infinity, max: -Infinity };

/** Takes two times into an extent. A NaN is no time, and widens nothing. */
function widen(e: Extent, t1: number, t2: number): void {
  if (t1 < e.min) e.min = t1;
  if (t2 < e.min) e.min = t2;
  if (t1 > e.max) e.max = t1;
  if (t2 > e.max) e.max = t2;
}

/**
 * In place of the way up from a node, where a tally does not keep it: below
 * a node taken from a list, among copies not walked in order, and in a
 * placement where no marker has tied in time.
 */
const NO_WAY: Link = { up: (t) => t, rank: null, next: null };

interface Tally {
  readonly marker: BMarker;
  count: Count;
  min: number;
  max: number;
  /**
   * The way up from the first occurrence at `min`, in walk order, or
   * `NO_WAY`: a search finds its precedence then. For an occurrence under
   * a `warp` it is the way up from the warp, and `inner` and `index` say
   * which of the warp's occurrences it is: the way below the warp comes
   * from one walk of its child for all that a report asks for (`waysIn`).
   */
  way: Link | null;
  inner: Inner | null;
  index: number;
  /** Its precedence, once a tie has asked for it. */
  rank: readonly number[] | null;
}

/**
 * Adds occurrences with times from `min` to `max`. Those tallied first
 * come first in walk order, so a `way` is replaced by an earlier time only.
 */
function tallyIn(
  tallies: Map<BMarker, Tally>,
  marker: BMarker,
  min: number,
  max: number,
  count: Count,
  way: Link | null = NO_WAY,
  inner: Inner | null = null,
  index = -1
): void {
  const t = tallies.get(marker);
  if (!t) {
    tallies.set(marker, {
      marker,
      count,
      min,
      max,
      way,
      inner,
      index,
      rank: null,
    });
  } else {
    t.count = plus(t.count, count);
    if (min < t.min) {
      t.min = min;
      t.way = way;
      t.inner = inner;
      t.index = index;
    }
    if (max > t.max) t.max = max;
  }
}

/** A tally as a list. `kept`: it is kept with the tree, and counted so. */
function sumsFrom(tallies: Map<BMarker, Tally>, kept = true): Sums {
  const list: Sum[] = [];
  let min = Infinity;
  let max = -Infinity;
  for (const [marker, t] of tallies) {
    list.push({ marker, count: t.count, min: t.min, max: t.max });
    if (t.min < min) min = t.min;
    if (t.max > max) max = t.max;
  }
  if (kept) walkTuning.sums += list.length;
  return { list, min, max };
}

/**
 * What the walk needs to know of a node before going into it. `occ(lo, hi)`
 * is what the walk of every copy finds in the node with that range, before
 * any decision by program time.
 */
interface Info {
  /** False when `occ` is empty for every range. */
  readonly has: boolean;
  /**
   * False with a loop inside, a repeat whose period is not finite, or a
   * time that may not be a number (`min` or `max` not finite): such a
   * node is never taken whole, and is walked as the walk of every copy
   * walks it.
   */
  readonly sum: boolean;
  /** A loop inside: with loops left out the node has another `Info`. */
  readonly loops: boolean;
  /**
   * cover: `occ(lo, hi)` is `occ(-Infinity, Infinity)` when `lo <= a`,
   * `hi >= b` and `lo <= hi`.
   */
  readonly a: number;
  readonly b: number;
  /** reach: `occ(lo, hi)` is empty when `hi < eLo` or `lo > eHi`. */
  readonly eLo: number;
  readonly eHi: number;
  /**
   * Every occurrence's local time is in [min, max]. A bound from the
   * tree alone, loose at a cut: `extent` has the times themselves.
   */
  readonly min: number;
  readonly max: number;
  /** How many markers the walk of every copy comes to in the whole node. */
  readonly size: number;
  /** How many markers the node has: `size` without the copies. */
  readonly markers: number;
  /*
   * Built when a range first covers the node, at a repeat's child and at
   * a `warp`. `extent`: the least and greatest local time of
   * `occ(-Infinity, Infinity)`. `sums`: that by marker, at a `warp`.
   * `upTo`: `occ(-Infinity, hi)` by `hi`, and `from`: `occ(lo, Infinity)`
   * by `lo`, at a repeat's child, for the ends that are constants of the
   * tree (the whole of it is `from` at -Infinity).
   */
  extent?: Extent;
  sums?: Sums;
  upTo?: Lists;
  from?: Lists;
  /**
   * A node below has tighter bounds now (a `warp` whose child has been
   * walked): this is still true, and is built again when next asked for.
   */
  stale?: boolean;
}

const NONE: Info = {
  has: false,
  sum: true,
  loops: false,
  a: Infinity,
  b: -Infinity,
  eLo: Infinity,
  eHi: -Infinity,
  min: Infinity,
  max: -Infinity,
  size: 0,
  markers: 0,
};

const infos = new WeakMap<BNode, Info>();
/** With loops left out, for the nodes with a loop inside. */
const finiteInfos = new WeakMap<BNode, Info>();
/**
 * From the tree alone: no warp's bounds tightened by a walk of its child.
 * What a report takes is decided from these where it depends on `sum`
 * (`visitRepeat`), so that it does not change once a warp has been walked.
 */
const treeInfos = new WeakMap<BNode, Info>();

/** Which `Info`: 0 the plain one, 1 with loops left out, 2 from the tree alone. */
type Family = 0 | 1 | 2;
const families = [infos, finiteInfos, treeInfos];
/** A node's parent, and its index among the children of a `seq` or `par`. */
const whereOf = new WeakMap<BNode, { parent: BNode; index: number }>();

function infoOf(node: BNode, finiteOnly: boolean): Info {
  let info = infos.get(node);
  if (!info || info.stale) info = made(node, 0);
  if (!finiteOnly || !info.loops) return info;
  const finite = finiteInfos.get(node);
  return !finite || finite.stale ? made(node, 1) : finite;
}

/** A node's `Info` from the tree alone (`treeInfos`), never stale. */
function treeInfo(node: BNode): Info {
  return treeInfos.get(node) ?? made(node, 2);
}

function familyInfo(node: BNode, family: Family): Info {
  return family === 2 ? treeInfo(node) : infoOf(node, family === 1);
}

/**
 * Builds the `Info` of `root` and of the nodes below it that have none, or
 * a stale one, children first. With loops left out the plain ones are
 * there.
 */
function made(root: BNode, family: Family): Info {
  const kept = families[family]!;
  const wants = (n: BNode): boolean => {
    if (n.kind === 'track' || n.kind === 'hold') return false;
    if (family === 1 && !infos.get(n)!.loops) return false;
    const i = kept.get(n);
    return !i || i.stale === true;
  };
  const todo = below(root, wants);
  for (let i = todo.length - 1; i >= 0; i--) {
    const node = todo[i]!;
    const old = kept.get(node);
    // A warp whose child has been walked keeps its occurrences' own times.
    const info =
      node.kind === 'warp' && old?.sums
        ? tightened(old, old.sums)
        : checked(build(node, family));
    if (old && info.has) {
      info.extent = old.extent;
      info.sums = old.sums;
      info.upTo = old.upTo;
      info.from = old.from;
    }
    kept.set(node, info);
  }
  return kept.get(root)!;
}

/**
 * A bound that is NaN (Infinity - Infinity, where a duration or a start
 * overflows) says nothing: it becomes the bound that never skips and never
 * covers. And a node whose times are not known to be finite is not summed:
 * a time below it may be NaN, which no order holds. A step up gives NaN
 * only from an infinite time, so with `min` and `max` finite, and those of
 * the nodes below, every time is a number.
 */
function checked(info: Info): Info {
  if (!info.has) return info;
  const { a, b, eLo, eHi, min, max } = info;
  const finite = Number.isFinite(min) && Number.isFinite(max);
  if (
    a === a &&
    b === b &&
    eLo === eLo &&
    eHi === eHi &&
    min === min &&
    max === max &&
    (finite || !info.sum)
  )
    return info;
  return {
    ...info,
    sum: info.sum && finite,
    a: a === a ? a : -Infinity,
    b: b === b ? b : Infinity,
    eLo: eLo === eLo ? eLo : -Infinity,
    eHi: eHi === eHi ? eHi : Infinity,
    min: min === min ? min : -Infinity,
    max: max === max ? max : Infinity,
  };
}

/**
 * A warp's `Info` once its child has been walked: each occurrence is
 * compared with the range itself at its warped time, so the least and the
 * greatest of those are its cover and its reach, with nothing loose.
 */
function tightened(old: Info, sums: Sums): Info {
  if (sums.min > sums.max) return { ...NONE, sums, extent: sums };
  return checked({
    has: true,
    sum: !old.loops,
    loops: old.loops,
    a: sums.min,
    b: sums.max,
    eLo: sums.min,
    eHi: sums.max,
    min: sums.min,
    max: sums.max,
    size: old.size,
    markers: old.markers,
    sums,
    extent: sums,
  });
}

/** The nodes above `node` have looser bounds than they could: see `stale`. */
function tightenAbove(node: BNode): void {
  for (let w = whereOf.get(node); w; w = whereOf.get(w.parent)) {
    const info = infos.get(w.parent);
    // Above a stale node every node is stale.
    if (!info || info.stale) break;
    info.stale = true;
    const finite = finiteInfos.get(w.parent);
    if (finite) finite.stale = true;
  }
}

/** A child's `Info`, and where it is, for the way down to a marker. */
function childInfo(
  parent: BNode,
  child: BNode,
  index: number,
  family: Family
): Info {
  const c = familyInfo(child, family);
  if (c.has) whereOf.set(child, { parent, index });
  return c;
}

const down2 = (x: number): number => nextDown(nextDown(x));
const up2 = (x: number): number => nextUp(nextUp(x));

/**
 * A child seen through `fl(t + o)`, as a `seq`, `par` or `at` passes its
 * range down: `belowSum` and `aboveSum`.
 *
 * cover: for `lo <= fl(a + o)`, `nextDown(lo) < a + o`, so
 * `belowSum(lo, o) < a`, and the same above. reach: for
 * `hi < nextDown(fl(down2(eLo) + o))`, `nextUp(hi) < down2(eLo) + o`, so
 * `aboveSum(hi, o) < eLo`, and the same above. At `o = 0` the range passes
 * down as it is.
 */
function shifted(c: Info, o: number): Info {
  return {
    has: true,
    sum: c.sum,
    loops: c.loops,
    a: c.a + o,
    b: c.b + o,
    eLo: o === 0 ? c.eLo : nextDown(down2(c.eLo) + o),
    eHi: o === 0 ? c.eHi : nextUp(up2(c.eHi) + o),
    min: c.min + o,
    max: c.max + o,
    size: c.size,
    markers: c.markers,
  };
}

/** A node's `Info` from its children's, which are there. */
function build(node: BNode, family: Family): Info {
  switch (node.kind) {
    case 'marker': {
      const t = node.t;
      return {
        has: true,
        sum: true,
        loops: false,
        a: t,
        b: t,
        eLo: t,
        eHi: t,
        min: t,
        max: t,
        size: 1,
        markers: 1,
      };
    }
    case 'track':
    case 'hold':
      return NONE;
    case 'seq':
    case 'par': {
      let has = false;
      let sum = true;
      let loops = false;
      let { a, b, eLo, eHi, min, max, size, markers } = NONE;
      const children = node.children;
      for (let i = 0; i < children.length; i++) {
        const child = children[i]!;
        if (child.kind === 'track' || child.kind === 'hold') continue;
        const c = childInfo(node, child, i, family);
        if (!c.has) continue;
        // As `shifted` has it, with no object made for each child.
        const o = node.kind === 'seq' ? node.offsets[i]! : 0;
        has = true;
        sum &&= c.sum;
        loops ||= c.loops;
        a = Math.min(a, c.a + o);
        b = Math.max(b, c.b + o);
        eLo = Math.min(eLo, o === 0 ? c.eLo : nextDown(down2(c.eLo) + o));
        eHi = Math.max(eHi, o === 0 ? c.eHi : nextUp(up2(c.eHi) + o));
        min = Math.min(min, c.min + o);
        max = Math.max(max, c.max + o);
        size += c.size;
        markers += c.markers;
      }
      return has
        ? { has, sum, loops, a, b, eLo, eHi, min, max, size, markers }
        : NONE;
    }
    case 'at': {
      const c = childInfo(node, node.child, -1, family);
      if (!c.has) return NONE;
      const o = node.offset;
      const through = shifted(c, o);
      if (!(o < 0)) return through;
      // A start cut: the child's range is [max(belowSum(lo, o), -o), ...],
      // which is [-o, ...] from `lo <= 0` down, and empty where
      // `aboveSum(hi, o) < -o`. Above 0, `a` holds only where the cut is
      // before the child's `a`, where both ranges cover the child's start.
      return {
        ...through,
        a: Math.max(0, through.a),
        b: Math.max(0, through.b),
        eLo: Math.max(through.eLo, nextDown(down2(-o) + o)),
      };
    }
    case 'reverse': {
      const c = childInfo(node, node.child, -1, family);
      if (!c.has) return NONE;
      // The child's range is [belowDiff(d, hi), aboveDiff(d, lo)].
      const d = node.d;
      return {
        has: true,
        sum: c.sum,
        loops: c.loops,
        a: d - c.b,
        b: d - c.a,
        eLo: nextDown(d - up2(c.eHi)),
        eHi: nextUp(d - down2(c.eLo)),
        min: d - c.max,
        max: d - c.min,
        size: c.size,
        markers: c.markers,
      };
    }
    case 'speed': {
      const c = childInfo(node, node.child, -1, family);
      if (!c.has) return NONE;
      // The child's range is [belowQuot(lo, f), aboveQuot(hi, f)].
      const f = node.f;
      return {
        has: true,
        sum: c.sum,
        loops: c.loops,
        a: c.a / f,
        b: c.b / f,
        eLo: f === 1 ? c.eLo : nextDown(down2(c.eLo) / f),
        eHi: f === 1 ? c.eHi : nextUp(up2(c.eHi) / f),
        min: c.min / f,
        max: c.max / f,
        size: c.size,
        markers: c.markers,
      };
    }
    case 'warp': {
      const c = childInfo(node, node.child, -1, family);
      if (!c.has) return NONE;
      // Each occurrence of the child is compared with the range itself, at
      // the time `warpInverse` gives it: a child time at or before 0 as it
      // is, one past the child's end as far past D, and one between within
      // [0, D]. So the range covers the warp from these two on, and misses
      // it outside them, with no walk of the child. They are loose where
      // the child has a cut, until the child is walked (`tightened`).
      const min = Math.min(c.min, 0);
      const max = Math.max(node.D, node.D + c.max - node.child.d);
      return {
        has: true,
        sum: !c.loops,
        loops: c.loops,
        a: min,
        b: max,
        eLo: min,
        eHi: max,
        min,
        max,
        size: c.size,
        markers: c.markers,
      };
    }
    case 'repeat':
      return buildRepeat(node, family);
  }
}

/**
 * A finite repeat's whole copies, 0 to `last - 1`: how many are not
 * reversed (`even`) and the last of them (`topEven`), and the same for
 * the reversed ones of a yoyo.
 */
function wholeCopies(
  node: BRepeat,
  last: bigint
): { even: bigint; odd: bigint; topEven: bigint; topOdd: bigint } {
  const odd = node.yoyo ? last / 2n : 0n;
  const below = last - 1n;
  const belowOdd = (below & 1n) === 1n;
  return {
    even: last - odd,
    odd,
    topEven: !node.yoyo || !belowOdd ? below : below - 1n,
    topOdd: belowOdd ? below : below - 1n,
  };
}

/*
 * A repeat's copies. Copy i starts at `i * p` (`copyStart`). A copy that
 * is not reversed passes [belowSum(lo, start), min(aboveSum(hi, start), cut)]
 * down; a reversed one, with `k = fl(start + d)`,
 * [max(belowDiff(k, hi), d - cut), aboveDiff(k, lo)]. Only the last copy
 * has a cut.
 */
function buildRepeat(node: BRepeat, family: Family): Info {
  const child = node.child;
  const c = childInfo(node, child, -1, family);
  if (!c.has || (family === 1 && node.k === Infinity)) return NONE;
  const d = child.d;
  const p = d + node.gap;
  if (p === Infinity) {
    // The duration and the gap are finite and their sum is not. Copy 0
    // starts at `0 * p`, which is NaN, and so does its range, at both ends
    // or neither: a comparison with NaN fails at a marker, at a repeat's
    // `first` and `end`, and after a `warp`. Where both ends of the
    // repeat's own range are infinite, so that copy 0's would not be NaN,
    // `first` or `end` is NaN and no copy is walked. So one copy holds
    // nothing.
    if (lastOf(node) === 0) return NONE;
    // More copies make the duration infinite, so this is under no repeat,
    // `reverse` or `warp`. It is walked as it is, two copies at most.
    return {
      has: true,
      sum: false,
      loops: node.k === Infinity,
      a: -Infinity,
      b: Infinity,
      eLo: -Infinity,
      eHi: Infinity,
      min: -Infinity,
      max: Infinity,
      size: Infinity,
      markers: c.markers,
    };
  }
  // Copy 1 reversed is the first reversed copy.
  const k1 = p + d;
  if (node.k === Infinity) {
    return {
      has: true,
      sum: false,
      loops: true,
      a: Math.min(d, c.a, node.yoyo ? k1 - c.b : Infinity),
      b: Infinity,
      eLo: Math.min(
        down2(c.eLo),
        node.yoyo ? nextDown(k1 - up2(c.eHi)) : Infinity
      ),
      eHi: Infinity,
      min: node.yoyo ? Math.min(c.min, k1 - c.max) : c.min,
      max: Infinity,
      size: Infinity,
      markers: c.markers,
    };
  }
  const last = lastIndex(node);
  const cut = cutOf(node);
  const start = (i: bigint): number => Number(i) * p;
  const { even, odd, topEven, topOdd } = wholeCopies(node, last);
  const lastRev = node.yoyo && (last & 1n) === 1n;
  const startL = start(last);
  const kL = startL + d;
  // cover, from below: copy 0 passes `lo` down as it is, and later copies
  // less. From `d` down the walk starts at copy 0, and a cut copy past
  // copy 0 has a range that reaches its cut: it starts at `p >= d` or
  // later, so its range starts below 0, and a reversed one's ends past
  // `2d - d`. A cut copy 0 needs `lo` at or before its cut.
  let a = Math.min(d, c.a, last === 0n ? cut : Infinity);
  // From above: from the last copy's start up, the walk goes on to it.
  let b = startL;
  // reach: a copy past 0 passes at most `up2(hi)` down.
  let eLo = last === 0n || (node.yoyo && last === 1n) ? c.eLo : down2(c.eLo);
  let eHi = -Infinity;
  // The local times: copy 0 is not reversed.
  let min = c.min;
  let max = -Infinity;
  if (even > 0n) {
    // The whole copies that are not reversed: the one starting last
    // passes the least down.
    const s = start(topEven);
    b = Math.max(b, s + c.b);
    eHi = Math.max(eHi, topEven === 0n ? c.eHi : nextUp(up2(c.eHi) + s));
    max = Math.max(max, s + c.max);
  }
  if (odd > 0n) {
    // The whole reversed copies pass more down the later they start.
    const k = start(topOdd) + d;
    b = Math.max(b, k - c.a);
    eHi = Math.max(eHi, nextUp(k - down2(c.eLo)));
    max = Math.max(max, k - c.min);
  }
  if (node.yoyo && last >= 1n) {
    // Copy 1 is reversed, whole or cut.
    a = Math.min(a, k1 - c.b);
    eLo = Math.min(eLo, nextDown(k1 - up2(c.eHi)));
    min = Math.min(min, k1 - c.max);
  }
  // The cut copy's range ends at its cut. So it is the same from where
  // the range reaches the cut, or the child's `b` before it, and holds
  // nothing where the range starts past the cut.
  if (lastRev) {
    const from = d - cut;
    b = Math.max(b, kL - Math.max(from, c.a));
    eHi = Math.max(eHi, nextUp(kL - down2(Math.max(from, c.eLo))));
    max = Math.max(max, kL - c.min);
  } else {
    const to = Math.min(cut, c.eHi);
    b = Math.max(b, startL + Math.min(cut, c.b));
    eHi = Math.max(eHi, last === 0n ? to : nextUp(up2(to) + startL));
    max = Math.max(max, startL + c.max);
  }
  const size = c.size * Math.ceil(node.k);
  const markers = c.markers;
  return {
    has: true,
    // A child that is not summed is walked in every copy.
    sum: c.sum,
    loops: false,
    a,
    b,
    eLo,
    eHi,
    min,
    max,
    size,
    markers,
  };
}

/**
 * The roots of the placements in which two markers have tied in time, and
 * a search was made for their precedence. It is the tree that puts markers
 * at one time, so they tie again: from then on a tally of the placement
 * keeps the way up to its markers, as the walk of every copy does, and
 * needs no search where it has the way.
 */
const tied = new WeakSet<BNode>();

/**
 * Where a tally keeps the way up, a small node is walked where a list
 * could be read or copies counted, as the walk of every copy walks it:
 * from a list a marker's precedence would take a search. Small: the walk
 * comes to 128 markers or fewer, or to each of the node's markers four
 * times or fewer, so that it costs no more than a few times what the list
 * and the search would.
 */
const small = (info: Info): boolean =>
  info.size <= 128 || info.size <= 4 * info.markers;

/** What a search is after: the precedence of markers' first occurrences. */
interface Find {
  /** The markers sought: those of a report that tie at one time. */
  readonly sought: readonly BMarker[];
  /**
   * By node on the way down to a marker sought: how many of its children
   * on such a way have a marker below them that is not found yet (1 for
   * such a marker itself).
   */
  readonly pending: Map<BNode, number>;
  /** By `seq` and `par` on the way: the children to go into, in order. */
  readonly kids: Map<BNode, number[]>;
  /** The nodes on the ways, whether or not their markers are found. */
  readonly on: ReadonlySet<BNode>;
  readonly soughtSet: ReadonlySet<BMarker>;
  /** The report's tallies, which take the precedences found. */
  readonly tallies: Map<BMarker, Tally>;
  /**
   * By node on the ways, as asked for (a warp's child, a repeat's child
   * whose list is read): the markers sought below it, or the most looks a
   * walk for them came to its bound at (`soughtIn`).
   */
  readonly below: Map<BNode, BMarker[] | number>;
  /** By list a count has read, as asked for: its entries of those sought. */
  readonly inList: WeakMap<Sums, Sums>;
}

/** In `below`: looked at once, by `FEW_LOOKS` or fewer looks, no walk. */
const LOOKED = -1;

/** Looks that are taken as they are the first time (`soughtIn`). */
const FEW_LOOKS = 8;

/**
 * Set while `checkCounts` makes a count again with no lookup: no markers
 * sought below a node are taken from `Find.below` or a walk, no list's
 * entries from `Find.inList` or its index (`Sums.index`), so every list is
 * read whole; a warp looks at the markers sought or its own in its
 * occurrences (`inner.where`), whichever are fewer.
 */
let noLookups = false;

/**
 * The markers a search or its count looks at in a list or a warp below
 * `node` (a warp's child, a repeat's child): the markers sought below it,
 * found on their ways, where that walk and the looks at what it finds come
 * to `fewer` or less; else (null) those sought or the list's own,
 * whichever are fewer (`fewer` of them), each tested. So a list or a warp
 * costs the least of the three, about: one among many with a marker sought
 * below each looks at its own, and one of a few at few. The walk stops
 * where the nodes it has come to and queued and the looks at the markers
 * found would pass `fewer` (a marker sought is both), so one that finds
 * them costs no more than the looks it replaces, and one that stops at
 * most as many again. One that stops is made again only for more looks
 * than it stopped at (a longer list at the node), so each walk costs at
 * most the looks of the lookup it is made for. Where those are
 * `FEW_LOOKS` or fewer it could save little, and is made the second time
 * the node is looked at in a search, not the first: a node's markers sit
 * a node or two below it (an `at`, a `par`), which the walk comes to as
 * well, so one look saves nothing, and the walk is paid back where the
 * node is looked at again (in another copy, at another end).
 */
function soughtIn(find: Find, node: BNode, fewer: number): BMarker[] | null {
  if (noLookups) return null;
  const was = find.below.get(node);
  if (typeof was === 'object') return was;
  // No looks (an empty list) need no walk.
  if (was === undefined ? fewer <= FEW_LOOKS : fewer === 0 || fewer <= was) {
    if (was === undefined) find.below.set(node, LOOKED);
    return null;
  }
  const got: BMarker[] = [];
  const todo: BNode[] = [node];
  // The nodes come to and queued, each a visit when it is queued: the
  // children a node would queue are counted before they are made.
  let queued = 1;
  walkTuning.visits++;
  while (todo.length > 0) {
    const n = todo.pop()!;
    const on = find.on.has(n);
    const one = on && n.kind === 'marker' && find.soughtSet.has(n);
    // Its children on the ways: a seq's or par's, in order, or its child.
    const order =
      on && (n.kind === 'seq' || n.kind === 'par') ? find.kids.get(n) : null;
    const child = on && 'child' in n && find.on.has(n.child) ? n.child : null;
    const more = order ? order.length : child ? 1 : 0;
    if (queued + more + got.length + (one ? 1 : 0) > fewer) {
      find.below.set(node, fewer);
      return null;
    }
    if (one) got.push(n as BMarker);
    queued += more;
    walkTuning.visits += more;
    if (child) todo.push(child);
    else if (order)
      for (let i = order.length - 1; i >= 0; i--)
        todo.push((n as BNode & { kind: 'seq' }).children[order[i]!]!);
  }
  find.below.set(node, got);
  return got;
}

/**
 * Of a list kept (`kept`: with the tree, so it can keep an index), the
 * entries of the markers sought below `node`, each given to `take`. They
 * are found by marker (`soughtIn`, through the list's index) where fewer
 * looks than the list's entries find them; else the list is read whole.
 * The markers found below the node are kept for the search, so a shorter
 * list at the node (another end's) can have fewer entries than they are.
 * Every look and every entry read is a visit.
 */
function eachSought(
  find: Find,
  node: BNode,
  sums: Sums,
  kept: boolean,
  take: (m: Sum) => void
): void {
  const list = sums.list;
  const mine = list.length <= find.sought.length;
  const looks = kept
    ? soughtIn(find, node, mine ? list.length : find.sought.length)
    : null;
  if (looks ? list.length <= looks.length : mine || !kept || noLookups) {
    entries(list.length);
    for (const m of list) if (find.soughtSet.has(m.marker)) take(m);
    return;
  }
  // A guard: the node is on the ways, so a marker sought is below it.
  if (looks?.length === 0) return;
  const index = indexOf(sums);
  for (const marker of looks ?? find.sought) {
    entries(1);
    const m = index.get(marker);
    if (m) take(m);
  }
}

/**
 * A list's index by marker: made the first time it is asked for, each
 * entry read a visit, and kept with the list, counted with the sums.
 */
function indexOf(sums: Sums): Map<BMarker, Sum> {
  let index = sums.index;
  if (!index) {
    entries(sums.list.length);
    index = sums.index = new Map(sums.list.map((m) => [m.marker, m]));
    walkTuning.sums += sums.list.length;
  }
  return index;
}

type Sink = (marker: BMarker, T: number, chain: Link | null) => void;

/**
 * The occurrences in a `warp`'s child, in walk order: each one's marker
 * and its warped time. No way up is kept for them: `wanted` lists those
 * whose precedence a report asks for, by place, and `waysIn` walks the
 * child once more for them all.
 */
interface Inner {
  readonly markers: BMarker[];
  readonly times: number[];
  /** Each marker's places in the list, once a search has asked. */
  where: Map<BMarker, number[]> | null;
  wanted: Map<number, { tally: Tally; chain: Link | null }[]> | null;
}

/** One walk: what it keeps of the times going up, and where they go. */
interface Run {
  readonly finiteOnly: boolean;
  /** Kept: times after `from`, or at it with `fromIn`, up to `top`. */
  readonly from: number;
  readonly fromIn: boolean;
  readonly top: number;
  /** How many copies the part being walked stands for. */
  mult: Count;
  /** By marker: how many kept, and the least and greatest of their times. */
  readonly tallies: Map<BMarker, Tally> | null;
  /** Instead: the least and greatest time kept, and nothing by marker. */
  readonly extent: Extent | null;
  /** A search instead: see `Find`. */
  readonly find: Find | null;
  /**
   * A count for a search's runs of copies (`runs`): only the occurrences of
   * the markers it is after are counted, and only the ways to them gone
   * down, so that it costs what those ways cost and not the whole node. Of
   * a list it covers (a warp's, a repeat's child's) it reads the entries of
   * the markers sought alone (`eachSought`), so not every marker below.
   */
  readonly only: Find | null;
  /**
   * A count (`holding`, `countAt`), whose tallies are read for how many
   * occurrences they hold and nothing else: a run of copies found by
   * `runs` adds its occurrences here, with no walk.
   */
  readonly n: { n: bigint } | null;
  /**
   * The walk of every copy instead: each occurrence found goes here,
   * whatever its time.
   */
  readonly every: Sink | null;
  /** Each warp's occurrences, kept while a report is made. */
  readonly held: Map<BWarp, Inner>;
  /** How many lists for another node's cut this walk has asked for. */
  asked: number;
  /**
   * A walk of every copy that has found all it was after: `ended` is set
   * for it and for the walks of warps' children inside it, which share
   * the one cell.
   */
  readonly halt: { ended: boolean } | null;
}

const NOT_HELD = new Map<BWarp, Inner>();

function everyRun(
  finiteOnly: boolean,
  every: Sink,
  halt: { ended: boolean } | null = null
): Run {
  return {
    finiteOnly,
    from: -Infinity,
    fromIn: true,
    top: Infinity,
    mult: 1,
    tallies: null,
    extent: null,
    find: null,
    only: null,
    n: null,
    every,
    held: NOT_HELD,
    asked: 0,
    halt,
  };
}

/**
 * A run that keeps every time, in a node's own time, within a report: by
 * marker into `tallies`, or the least and greatest into `extent`.
 */
function sumRun(
  from: Run,
  tallies: Map<BMarker, Tally> | null,
  extent: Extent | null = null
): Run {
  return {
    finiteOnly: from.finiteOnly,
    from: -Infinity,
    fromIn: true,
    top: Infinity,
    mult: 1,
    tallies,
    extent,
    find: null,
    only: null,
    n: null,
    every: null,
    held: from.held,
    asked: 0,
    halt: null,
  };
}

/** -1 at or before what is kept, 0 kept, 1 after it. A NaN is not kept. */
function side(run: Run, T: number): number {
  if (!(run.fromIn ? T >= run.from : T > run.from)) return -1;
  return T <= run.top ? 0 : 1;
}

/**
 * For two times with every occurrence's between them: 0 when all are
 * kept, -1 or 1 when none is, and 2 when the two differ. A NaN bounds
 * nothing: 2 then too, and the node is walked.
 */
function sides(run: Run, t1: number, t2: number): number {
  if (t1 !== t1 || t2 !== t2) return 2;
  const s = side(run, t1);
  return s === side(run, t2) ? s : 2;
}

/** A marker a search was after: its precedence, where it is known now. */
function found(
  find: Find,
  marker: BMarker,
  rank: readonly number[] | null
): void {
  if (rank) find.tallies.get(marker)!.rank = rank;
  // Up to the first node with more left to find below it.
  for (let n: BNode | undefined = marker; n; n = whereOf.get(n)?.parent) {
    const left = find.pending.get(n)! - 1;
    find.pending.set(n, left);
    if (left > 0) break;
  }
}

/** A search has nothing left to find below `node`. */
const settled = (run: Run, node: BNode): boolean =>
  run.find !== null && !run.find.pending.get(node);

/*
 * What goes down the walk with a range. `LO`, `HI`: that end is a constant
 * of the tree (a cut, or infinite). `RISING`: the time going up does not
 * decrease with the local time (it does not increase otherwise). `KEEP`:
 * every time below is kept, and none is compared. `FORCE`: the node is
 * gone into as it is, past what could settle it first. `CHILD`: the node
 * is a repeat's child, in one of its copies.
 */
const LO = 1;
const HI = 2;
const RISING = 4;
const KEEP = 8;
const FORCE = 16;
const CHILD = 32;
const TASK = 64;

type Task = () => void;

/**
 * The walk's stack: nodes to come to, each with its run, its range, its
 * time going up, its way up, its flags and how many copies it stands for,
 * and between them tasks, which follow all that was pushed after them.
 */
const stack = {
  n: 0,
  high: 0,
  run: [] as (Run | null)[],
  node: [] as (BNode | Task | null)[],
  lo: [] as number[],
  hi: [] as number[],
  map: [] as (Up | null)[],
  chain: [] as (Link | null)[],
  flags: [] as number[],
  mult: [] as Count[],
};

function push(
  run: Run,
  node: BNode,
  lo: number,
  hi: number,
  map: Up,
  chain: Link | null,
  flags: number,
  mult: Count
): void {
  const i = stack.n++;
  stack.run[i] = run;
  stack.node[i] = node;
  stack.lo[i] = lo;
  stack.hi[i] = hi;
  stack.map[i] = map;
  stack.chain[i] = chain;
  stack.flags[i] = flags;
  stack.mult[i] = mult;
}

/** `task` runs when all that is pushed after it is done. */
function later(task: Task): void {
  const i = stack.n++;
  stack.node[i] = task;
  stack.flags[i] = TASK;
}

/** Does what is on the stack above `base`, and what that pushes. */
function drive(base: number): void {
  while (stack.n > base) {
    if (stack.n > stack.high) stack.high = stack.n;
    const i = --stack.n;
    const flags = stack.flags[i]!;
    if (flags & TASK) {
      (stack.node[i] as Task)();
      continue;
    }
    const run = stack.run[i]!;
    run.mult = stack.mult[i]!;
    step(
      run,
      stack.node[i] as BNode,
      stack.lo[i]!,
      stack.hi[i]!,
      stack.map[i]!,
      stack.chain[i]!,
      flags
    );
  }
}

/** Walks `node` now, to the end. */
function walk(
  run: Run,
  node: BNode,
  lo: number,
  hi: number,
  map: Up,
  chain: Link | null,
  flags: number
): void {
  const base = stack.n;
  push(run, node, lo, hi, map, chain, flags, 1);
  drive(base);
}

/** Lets go of what a report left on the stack above `base`. */
function clear(base: number): void {
  for (let i = base; i < stack.high; i++) {
    stack.run[i] = null;
    stack.node[i] = null;
    stack.map[i] = null;
    stack.chain[i] = null;
  }
  stack.n = base;
  stack.high = base;
}

const same: Up = (t) => t;

/**
 * The occurrences in [lo, hi] of this node's local time, and possibly a
 * few just outside it (the ranges are rounded outward), each with its time
 * going up (`map`). With `finiteOnly`, loops are skipped (what `finish()`
 * jumps over).
 */
function step(
  run: Run,
  node: BNode,
  lo: number,
  hi: number,
  map: Up,
  chain: Link | null,
  flags: number
): void {
  walkTuning.visits++;
  if (hi < lo) return;
  if (node.kind === 'track' || node.kind === 'hold') return;
  if (node.kind === 'marker') {
    if (node.t >= lo && node.t <= hi)
      mark(run, node, map(node.t), chain, flags);
    return;
  }
  if (run.every) {
    if (!hasMarkers(node)) return;
  } else {
    const info = infoOf(node, run.finiteOnly);
    if (!info.has || hi < info.eLo || lo > info.eHi) return;
    if (run.find && !run.find.pending.get(node)) return;
    if (run.only && !run.only.on.has(node)) return;
    if (info.sum && !(flags & FORCE)) {
      const below = lo <= info.a;
      const above = hi >= info.b;
      const warp = node.kind === 'warp';
      if (below && above) {
        // What the node holds whole is told by its least and greatest
        // times where those are kept: at a repeat's child and at a warp.
        // Any other node is gone into.
        if (flags & CHILD || warp) {
          const x = warp ? warpSums(run, node) : info.extent;
          if (!x) {
            // Not there yet: they are found first, and then the node is
            // come to again.
            push(run, node, lo, hi, map, chain, flags, run.mult);
            findExtent(run, node);
            return;
          }
          if (x.min > x.max) return;
          if (run.extent) {
            widen(run.extent, map(x.min), map(x.max));
            return;
          }
          if (!(flags & KEEP)) {
            const s = sides(run, map(x.min), map(x.max));
            if (s === 1 || s === -1) return;
            if (s === 0) flags |= KEEP;
          }
          // All of it is kept. A list has it by marker: a warp's, or that
          // of a repeat's child that comes whole more than once. A count
          // for a search reads of either the entries of the markers it is
          // after alone (`tallySought`, `soughtOf`).
          const only = run.only;
          if (flags & KEEP && run.tallies) {
            if (warp) {
              const sums = warpSums(run, node);
              if (only) {
                tallySought(run, only, node, sums, map);
                return;
              }
              if (!walked(run, info, sums, map, chain)) {
                tallyList(run, sums, map);
                return;
              }
            } else if (listed(node, info)) {
              const all = -Infinity;
              listTaken(run, node, info, false, all, lo, hi, map, chain, flags);
              return;
            }
          }
        }
      } else if (flags & CHILD && (below ? flags & HI : above && flags & LO)) {
        const end = below ? hi : lo;
        listTaken(run, node, info, below, end, lo, hi, map, chain, flags);
        return;
      }
    }
  }
  enter(run, node, lo, hi, map, chain, flags & ~(FORCE | CHILD));
}

/** A marker in its range, at time T going up, with its way up. */
function mark(
  run: Run,
  node: BMarker,
  T: number,
  chain: Link | null,
  flags: number
): void {
  if (run.every) run.every(node, T, chain);
  else if (!(flags & KEEP) && side(run, T) !== 0) return;
  else if (run.tallies) tallyIn(run.tallies, node, T, T, run.mult, chain);
  else if (run.extent) widen(run.extent, T, T);
  else if (run.find!.pending.get(node))
    found(run.find!, node, rankOf(chain, node.t));
}

/** Pushes a node's children, last first, so that they come in order. */
function enter(
  run: Run,
  node: BNode,
  lo: number,
  hi: number,
  map: Up,
  chain: Link | null,
  flags: number
): void {
  // The way up is kept where a precedence can be asked for: in the walk
  // of every copy, in a search, and in a tally of a placement whose
  // markers have tied before.
  const links = chain !== NO_WAY;
  const mult = run.mult;
  switch (node.kind) {
    case 'seq':
    case 'par': {
      const starts = links ? startsOf(node) : null;
      // A search goes only where a marker it is after is, and so does a
      // count for it.
      const find = run.find ?? run.only;
      const kids = find ? find.kids.get(node)! : null;
      const seq = node.kind === 'seq';
      const way = (i: number, off: number): Link | null =>
        starts
          ? {
              up: (t) => t + off,
              rank: (pt) => rankAmong(starts, i, pt),
              next: chain,
            }
          : NO_WAY;
      // The markers before the first child to go into are taken here.
      const halt = run.halt;
      let first = 0;
      for (; !kids && first < node.children.length; first++) {
        if (halt?.ended) return;
        const c = node.children[first]!;
        if (c.kind === 'track' || c.kind === 'hold') continue;
        if (c.kind !== 'marker') break;
        walkTuning.visits++;
        const off = seq ? node.offsets[first]! : 0;
        if (c.t >= belowSum(lo, off) && c.t <= aboveSum(hi, off))
          mark(run, c, map(c.t + off), way(first, off), flags);
      }
      // A walk of every copy that has been ended goes no further.
      if (halt?.ended) return;
      for (let j = (kids ?? node.children).length - 1; j >= first; j--) {
        const i = kids ? kids[j]! : j;
        const c = node.children[i]!;
        if (c.kind === 'track' || c.kind === 'hold') continue;
        const off = seq ? node.offsets[i]! : 0;
        const cLo = belowSum(lo, off);
        const cHi = aboveSum(hi, off);
        push(run, c, cLo, cHi, (t) => map(t + off), way(i, off), flags, mult);
      }
      return;
    }
    case 'at': {
      const o = node.offset;
      // A start cut drops what comes before it.
      const cLo = belowSum(lo, o);
      push(
        run,
        node.child,
        o < 0 ? Math.max(cLo, -o) : cLo,
        aboveSum(hi, o),
        (t) => map(t + o),
        links ? { up: (t) => t + o, rank: null, next: chain } : NO_WAY,
        o < 0 && cLo <= -o ? flags | LO : flags,
        mult
      );
      return;
    }
    case 'repeat':
      visitRepeat(run, node, lo, hi, map, chain, flags);
      return;
    case 'reverse': {
      const d = node.d;
      push(
        run,
        node.child,
        belowDiff(d, hi),
        aboveDiff(d, lo),
        (t) => map(d - t),
        links ? { up: (t) => d - t, rank: null, next: chain } : NO_WAY,
        (flags & KEEP) |
          (flags & LO ? HI : 0) |
          (flags & HI ? LO : 0) |
          (flags & RISING ? 0 : RISING),
        mult
      );
      return;
    }
    case 'speed': {
      const f = node.f;
      // The child at t reaches fl(t / f).
      push(
        run,
        node.child,
        belowQuot(lo, f),
        aboveQuot(hi, f),
        (t) => map(t / f),
        links ? { up: (t) => t / f, rank: null, next: chain } : NO_WAY,
        flags,
        mult
      );
      return;
    }
    case 'warp':
      visitWarp(run, node, lo, hi, map, chain, flags);
      return;
  }
}

/**
 * A `warp`: its child's every occurrence, each at the earliest outer time
 * that reaches it, compared with the range itself.
 */
function visitWarp(
  run: Run,
  node: BWarp,
  lo: number,
  hi: number,
  map: Up,
  chain: Link | null,
  flags: number
): void {
  const every = run.every;
  if (every) {
    // The child's walk goes on in a run of its own, whose occurrences
    // come back here one by one.
    const { D, ease } = node;
    const dc = node.child.d;
    push(
      everyRun(
        run.finiteOnly,
        (marker, u, way) => {
          const t = warpInverse(u, D, ease, dc);
          if (t >= lo && t <= hi) every(marker, map(t), way);
        },
        run.halt
      ),
      node.child,
      -Infinity,
      Infinity,
      same,
      chain === NO_WAY
        ? NO_WAY
        : { up: (t) => warpInverse(t, D, ease, dc), rank: null, next: chain },
      RISING,
      1
    );
    return;
  }
  // The child is walked once for a report, and its occurrences' times are
  // then the warp's bounds (`warpSums`).
  const inner = innerOf(run, node);
  warpSums(run, node);
  const { markers, times } = inner;
  const keep = (flags & KEEP) !== 0;
  const find = run.find;
  const only = find ?? run.only;
  if (only) {
    // A search: the first occurrence of each marker sought, by its place
    // in walk order. Its way up is asked for, and comes when the report's
    // searches are done. A count for one: the occurrences of the markers
    // sought. The markers looked at are those sought below this warp, or
    // those sought or its own, whichever cost least (`soughtIn`): a search
    // for many tied markers comes to many warps. Each look and each
    // occurrence read is a visit.
    const where = (inner.where ??= placesIn(inner));
    const mine = where.size < only.sought.length;
    const looks =
      soughtIn(only, node.child, mine ? where.size : only.sought.length) ??
      (mine ? where.keys() : only.sought);
    for (const marker of looks) {
      entries(1);
      if (find ? !find.pending.get(marker) : !only.soughtSet.has(marker))
        continue;
      const places = where.get(marker);
      if (!places) continue;
      for (const i of places) {
        entries(1);
        const t = times[i]!;
        if (!(t >= lo && t <= hi)) continue;
        const T = map(t);
        if (!keep && side(run, T) !== 0) continue;
        if (!find) {
          tallyIn(run.tallies!, marker, T, T, run.mult);
          continue;
        }
        want(inner, i, find.tallies.get(marker)!, chain);
        found(find, marker, null);
        break;
      }
    }
    return;
  }
  const ways = chain !== NO_WAY;
  entries(times.length);
  for (let i = 0; i < times.length; i++) {
    const t = times[i]!;
    if (!(t >= lo && t <= hi)) continue;
    const T = map(t);
    if (!keep && side(run, T) !== 0) continue;
    if (run.extent) widen(run.extent, T, T);
    else if (ways)
      tallyIn(run.tallies!, markers[i]!, T, T, run.mult, chain, inner, i);
    else tallyIn(run.tallies!, markers[i]!, T, T, run.mult);
  }
}

function placesIn(inner: Inner): Map<BMarker, number[]> {
  const where = new Map<BMarker, number[]>();
  entries(inner.markers.length);
  inner.markers.forEach((marker, i) => {
    const at = where.get(marker);
    if (at) at.push(i);
    else where.set(marker, [i]);
  });
  return where;
}

/** Asks for the precedence of a warp's occurrence `i`, for `tally`. */
function want(inner: Inner, i: number, tally: Tally, chain: Link | null): void {
  const wanted = (inner.wanted ??= new Map());
  const at = wanted.get(i);
  if (at) at.push({ tally, chain });
  else wanted.set(i, [{ tally, chain }]);
}

/**
 * A warp's occurrences: its child is walked copy by copy, once for a
 * report, whose tallies and searches all read the one list.
 */
function innerOf(run: Run, node: BWarp): Inner {
  let inner = run.held.get(node);
  if (!inner) {
    const { D, ease } = node;
    const dc = node.child.d;
    const markers: BMarker[] = [];
    const times: number[] = [];
    walk(
      everyRun(run.finiteOnly, (marker, u) => {
        markers.push(marker);
        times.push(warpInverse(u, D, ease, dc));
      }),
      node.child,
      -Infinity,
      Infinity,
      same,
      NO_WAY,
      RISING
    );
    inner = { markers, times, where: null, wanted: null };
    run.held.set(node, inner);
  }
  return inner;
}

/**
 * A warp's occurrences by marker, kept: a range that covers them all
 * walks nothing. Their times are numbers (`warpInverse` has a child time
 * that is NaN at the warp's end), and with them the warp's bounds are its
 * least and greatest time.
 */
function warpSums(run: Run, node: BWarp): Sums {
  const info = infoOf(node, run.finiteOnly);
  if (info.sums) return info.sums;
  const { markers, times } = innerOf(run, node);
  const tallies = new Map<BMarker, Tally>();
  entries(times.length);
  for (let i = 0; i < times.length; i++)
    tallyIn(tallies, markers[i]!, times[i]!, times[i]!, 1);
  const sums = sumsFrom(tallies);
  // A warp has no loop inside, so the one `Info`.
  infos.set(node, tightened(info, sums));
  tightenAbove(node);
  return sums;
}

/**
 * The precedences a report asked for under its warps: each warp's child
 * is walked once more, with the way up this time, as far as the last
 * occurrence wanted. The way goes up to the warp's child, through the
 * warp to the occurrence's warped time, and on up the way kept with the
 * request.
 */
function waysIn(run: Run): void {
  for (const [node, inner] of run.held) {
    const wanted = inner.wanted;
    if (!wanted) continue;
    inner.wanted = null;
    let end = -1;
    for (const i of wanted.keys()) if (i > end) end = i;
    let i = 0;
    const base = stack.n;
    const halt = { ended: false };
    const every = everyRun(
      run.finiteOnly,
      (marker, _u, way) => {
        const wants = wanted.get(i);
        if (wants) {
          const inside: number[] = [];
          ranksUp(way, marker.t, inside);
          for (const w of wants) {
            entries(1);
            const rank = inside.slice();
            ranksUp(w.chain, inner.times[i]!, rank);
            w.tally.rank = rank.reverse();
          }
          // The last one: the walk ends here, and so do the walks of the
          // warps' children it is in.
          if (i === end) {
            if (stack.n > stack.high) stack.high = stack.n;
            stack.n = base;
            halt.ended = true;
          }
        }
        i++;
      },
      halt
    );
    walk(every, node.child, -Infinity, Infinity, same, null, RISING);
  }
}

/** One copy of a repeat, starting at `start`; `cut`: Infinity but in the last. */
function pushCopy(
  run: Run,
  node: BRepeat,
  start: number,
  reversed: boolean,
  cut: number,
  lo: number,
  hi: number,
  map: Up,
  chain: Link | null,
  flags: number,
  mult: Count
): void {
  const child = node.child;
  const d = child.d;
  const k = start + d;
  // The copy's range of its child, and which of its ends are constants.
  let cLo: number;
  let cHi: number;
  let ends: number;
  if (reversed) {
    const below = belowDiff(k, hi);
    // The last copy is cut, in its own time.
    const from = d - cut;
    cLo = Math.max(below, from);
    cHi = aboveDiff(k, lo);
    ends =
      (flags & HI || below <= from ? LO : 0) |
      (flags & LO ? HI : 0) |
      (flags & RISING ? 0 : RISING);
  } else {
    const above = aboveSum(hi, start);
    cLo = belowSum(lo, start);
    cHi = Math.min(above, cut);
    ends = (flags & (LO | RISING)) | (flags & HI || above >= cut ? HI : 0);
  }
  if (!run.every) {
    // Most of the copies a frame comes to are out of their child's reach:
    // they are left here, as the child would leave them.
    const c = infoOf(child, run.finiteOnly);
    if (!c.has || cHi < c.eLo || cLo > c.eHi) {
      walkTuning.visits++;
      return;
    }
  }
  const up: Up = reversed ? (t) => k - t : (t) => start + t;
  push(
    run,
    child,
    cLo,
    cHi,
    reversed ? (t) => map(k - t) : (t) => map(start + t),
    chain !== NO_WAY ? { up, rank: null, next: chain } : NO_WAY,
    (flags & KEEP) | CHILD | ends,
    mult
  );
}

function visitRepeat(
  run: Run,
  node: BRepeat,
  lo: number,
  hi: number,
  map: Up,
  chain: Link | null,
  flags: number
): void {
  const k = node.k;
  if (run.finiteOnly && k === Infinity) return;
  const d = node.child.d;
  const p = d + node.gap;
  const last = lastOf(node);
  // The copies the walk of every copy visits: one more on each side, and
  // the copies' own ranges decide.
  const first = Math.max(0, Math.floor((lo - d) / p) - 1);
  const end = Math.min(last, Math.floor(hi / p) + 1);
  // That walk's loop from `first` to `end` does not run when either is
  // NaN: an infinite period, or an infinite end of the range over one.
  if (!(first <= end)) return;
  const mult = run.mult;
  const counted = run.every === null;
  // Up to 2^53 it counts from `first` to `end`. Past it its index stops
  // counting and it never ends: there every copy is taken, each decided
  // by its own range. An infinite period has two copies at most, with
  // starts that are NaN and Infinity, and is walked as it is.
  const window = end < 2 ** 53;
  let loop = !counted || p === Infinity;
  if (!loop && window) {
    // Few copies are walked. So are those of a small repeat where a tally
    // keeps the way up.
    loop =
      end - first < walkTuning.blockMin ||
      (run.tallies !== null &&
        chain !== NO_WAY &&
        small(infoOf(node, run.finiteOnly)));
  }
  if (!loop) {
    // The copies are found by the child's least and greatest times: where
    // those are not there yet they are found first, and then the repeat
    // is come to again.
    const c = infoOf(node.child, run.finiteOnly);
    if (c.sum && !c.extent && node.child.kind !== 'warp') {
      push(run, node, lo, hi, map, chain, flags | FORCE, mult);
      findExtent(run, node.child);
      return;
    }
    const lastI = k === Infinity ? null : lastIndex(node);
    // Every copy, past 2^53: but a child that is not summed tells nothing
    // of which copies a range can reach, and has the window's there too.
    // Which of the two is decided by the tree alone: a warp's bounds are
    // tightened once its child is walked, which can make the child summed
    // in a later report, and that is not to change what is reported.
    const all = !window && c.sum && treeInfo(node.child).sum;
    let from = 0n;
    let to = lastI;
    if (window) {
      from = BigInt(first);
      to = BigInt(end);
    } else if (!all) {
      // Past 2^53 the window is found by the copies' starts, not by the
      // quotients: those round, so that a copy starting at `hi` can be
      // left out, and overflow where the time does not. It holds the
      // copies that start in [lo - d, hi], and one copy more on each side
      // with those that start where it starts. (The walk of every copy's
      // `end`, floor(hi / p) + 1, is one copy past the last starting at
      // `hi` or before; its `first`, floor((lo - d) / p) - 1, is two
      // before the first starting at `lo - d` or after where the quotient
      // is not whole. Past 2^53 that walk does not end, so this is a
      // definition.)
      if (!(lo < Infinity)) return;
      const at = (j: bigint): number => copyStart(j, p);
      const low = lo - d;
      from = firstTrue(at, (s) => s >= low, lastI, toIndex(low, p));
      if (from > 0n) {
        const s = at(from - 1n);
        from = firstTrue(at, (q) => q >= s, from - 1n, from - 1n);
      }
      if (hi < Infinity) {
        to = firstTrue(at, (s) => s > hi, lastI, toIndex(hi, p)) - 1n;
        if (lastI === null || to < lastI) {
          // Where the next copy starts at Infinity, so does every copy
          // after it. In a repeat all of them are taken: such a copy's
          // range reaches markers far before its start, whose times go up
          // to Infinity and then to the placement's end, which can be
          // finite. In a loop none is, and its copies would not end there:
          // no repeat, reverse or warp takes a child with no end, so a
          // placement with a loop has none, and such a copy's times are at
          // Infinity or NaN, in no finite interval.
          const s = at(to + 1n);
          if (s < Infinity)
            to = firstTrue(at, (q) => q > s, lastI, to + 1n) - 1n;
          else if (lastI !== null) to = lastI;
        }
      }
      if (to !== null && from > to) return;
    }
    const copies = copiesOf(
      run,
      node,
      from,
      to,
      lastI,
      lo,
      hi,
      map,
      chain,
      flags
    );
    // Each copy it gives is walked before the next is asked for.
    const next = (): void => {
      run.mult = mult;
      const c = copies.next();
      if (c.done) return;
      later(next);
      const g = c.value;
      pushCopy(
        run,
        node,
        g.start,
        g.reversed,
        g.cut,
        lo,
        hi,
        map,
        g.way,
        g.keep ? flags | KEEP : flags,
        times(mult, g.size)
      );
    };
    next();
    return;
  }
  const one = (i: number): void =>
    pushCopy(
      run,
      node,
      i * p,
      node.yoyo && i % 2 === 1,
      // The last copy is cut, in its own time.
      i === last ? cutOf(node) : Infinity,
      lo,
      hi,
      map,
      chain,
      flags,
      mult
    );
  if (counted && end - first < 64) {
    // Each one finds for itself whether a search is done below it.
    for (let i = end; i >= first; i--) one(i);
    return;
  }
  // The walk of every copy's loop, a copy at a time.
  let i = first;
  const next = (): void => {
    if (!(i <= end) || settled(run, node)) return;
    later(next);
    one(i++);
  };
  next();
}

/**
 * Past every copy that starts at a finite time: 2^1024 over the least
 * period, one denormal.
 */
const CAP = 1n << 2100n;

/**
 * In `runs`: a run of copies is searched for its end where it reaches this
 * many copies past its first; after tests that find none, copies are walked
 * until they have come to `PAID` times the nodes the tests came to (nodes
 * alone, not the entries of lists read: `nodesCome`).
 */
const REACH = 32n;
const PAID = 8;
const WIDE = 1n << 1960n;

/**
 * Where copy i of a repeat with period p starts: `Number(i) * p`, the
 * walk of every copy's `i * p` with the index as the double nearest to
 * it. That walk's index is a double and stops counting at 2^53, so past
 * it this is a definition, not what it would reach. Past 2^1024, where
 * `Number(i)` is Infinity and the product may not be (a period of a few
 * denormals), it is the same product with the index's exponent kept
 * apart: the index rounded to 53 bits as `Number` rounds it, times p,
 * rounded once. So the copies go on at every time a double can hold,
 * and a start does not decrease with the index.
 */
function copyStart(i: bigint, p: number): number {
  const n = Number(i);
  if (n !== Infinity) return n * p;
  if (i >= CAP) return Infinity;
  // The index over 2^s is at least 2^83 and below 2^1024. A bit shifted
  // out leaves the lowest one set, far below the 53 kept, so that the
  // rounding sees it; times p it is well above the denormals, so that
  // product is rounded as the whole one is, and 2^s scales it exactly.
  const s = i < WIDE ? 940n : 1100n;
  const high = i >> s;
  const m = Number(high << s === i ? high : high | 1n);
  const half = 2 ** (Number(s) / 2);
  return m * p * half * half;
}

/** About t / p as an index, to start a search from. */
function toIndex(t: number, p: number): bigint {
  if (!(t > 0)) return 0n;
  if (t === Infinity) return CAP;
  // A quotient no double holds is taken in steps of 2^600.
  let shift = 0n;
  let x = t / p;
  while (x >= 2 ** 1023) {
    t *= 2 ** -600;
    shift += 600n;
    x = t / p;
  }
  return BigInt(Math.floor(x)) << shift;
}

/**
 * The least j in [0, max] where `test` holds of `start(j)`, or `max + 1`
 * (`max` null: no limit, and `test` must hold somewhere). `start` does not
 * decrease, and `test` is false, then true, along it. Past 2^53 many j
 * share a start, so the last start tested each way is kept.
 */
function firstTrue(
  start: (j: bigint) => number,
  test: (s: number) => boolean,
  max: bigint | null,
  guess: bigint
): bigint {
  let no = NaN;
  let yes = NaN;
  const holds = (j: bigint): boolean => {
    const s = start(j);
    if (s === yes) return true;
    if (s === no) return false;
    if (test(s)) {
      yes = s;
      return true;
    }
    no = s;
    return false;
  };
  let at = max !== null && guess > max ? max : guess;
  let lo: bigint;
  let hi: bigint;
  if (holds(at)) {
    hi = at;
    lo = 0n;
    for (let stride = 1n; hi > 0n; stride <<= 1n) {
      at = hi > stride ? hi - stride : 0n;
      if (holds(at)) hi = at;
      else {
        lo = at + 1n;
        break;
      }
    }
  } else {
    lo = at + 1n;
    for (let stride = 1n; ; stride <<= 1n) {
      if (max !== null && lo > max) return max + 1n;
      at = lo - 1n + stride;
      if (max !== null && at > max) at = max;
      if (holds(at)) {
        hi = at;
        break;
      }
      lo = at + 1n;
    }
  }
  while (lo < hi) {
    const mid = (lo + hi) >> 1n;
    if (holds(mid)) hi = mid;
    else lo = mid + 1n;
  }
  return lo;
}

/**
 * A copy of a repeat to walk, or `size` copies that share its start:
 * `i` is the first one's index. `keep`: all its times are kept.
 */
interface Copy {
  readonly i: bigint;
  readonly start: number;
  readonly reversed: boolean;
  readonly cut: number;
  readonly size: Count;
  readonly way: Link | null;
  readonly keep: boolean;
}

/**
 * The copies `first` to `end` of a repeat, counted (`end` null: without
 * end, in a loop): gives the copies to walk, in order, and takes the rest
 * without a walk. `last` is the cut copy, null in a loop.
 */
function* copiesOf(
  run: Run,
  node: BRepeat,
  first: bigint,
  end: bigint | null,
  last: bigint | null,
  lo: number,
  hi: number,
  map: Up,
  chain: Link | null,
  flags: number
): Generator<Copy, void, undefined> {
  const child = node.child;
  const rising = (flags & RISING) !== 0;
  const kept = (flags & KEEP) !== 0;
  let c = infoOf(child, run.finiteOnly);
  // The child's least and greatest local times: nothing in any copy
  // without them. A child that is not summed has none to go by, and its
  // copies are walked, each one that its range can reach.
  const x = !c.sum
    ? null
    : child.kind === 'warp'
      ? warpSums(run, child)
      : c.extent!;
  if (x) {
    if (x.min > x.max) return;
    // Its bounds may be tighter for that.
    c = infoOf(child, run.finiteOnly);
  }
  const d = child.d;
  const p = d + node.gap;
  // A tally takes a yoyo's copies that are not reversed, then those that
  // are: out of walk order, so with no way up. A search merges the two.
  const between = run.tallies !== null && node.yoyo ? NO_WAY : chain;
  // Copy 0 starts at 0, where a range passes down as it is. Past it a
  // copy's range moves one way as its start grows.
  if (first === 0n && !(lo > c.eHi) && !(hi < c.eLo)) {
    yield {
      i: 0n,
      start: 0,
      reversed: false,
      cut: last === 0n ? cutOf(node) : Infinity,
      size: 1,
      way: chain,
      keep: false,
    };
    if (settled(run, node)) return;
  }
  // The whole copies past copy 0: from `bottom` to `top`.
  const bottom = first > 1n ? first : 1n;
  // A loop with no upper limit (`markersBetween(t, Infinity)`) stops at a
  // count no double holds.
  let top = end === null && hi === Infinity ? CAP : end;
  if (top !== null && last !== null && top >= last) top = last - 1n;
  // In a search, the copies to try, in index order.
  const trials: Iterator<Copy>[] = [];
  const kinds: [bigint, bigint, boolean][] = node.yoyo
    ? [
        [2n, 2n, false],
        [1n, 2n, true],
      ]
    : [[1n, 1n, false]];
  for (const [from, stride, reversed] of kinds) {
    // The copies `origin + stride * j`, for j from 0 to jMax.
    const origin =
      bottom > from
        ? from + stride * ((bottom - from + stride - 1n) / stride)
        : from;
    if (top !== null && top < origin) continue;
    const jMax = top === null ? null : (top - origin) / stride;
    const index = (j: bigint): bigint => origin + stride * j;
    const start = (j: bigint): number => copyStart(index(j), p);
    // The range a copy starting at `s` passes down, without a cut. It
    // moves down as `s` grows, and up in a reversed copy.
    const rangeLo = (s: number): number =>
      reversed ? belowDiff(s + d, hi) : belowSum(lo, s);
    const rangeHi = (s: number): number =>
      reversed ? aboveDiff(s + d, lo) : aboveSum(hi, s);
    // The time going up of the child's local time t in the copy at s. It
    // moves the way `rising` says as `s` grows.
    const at = (s: number, t: number): number =>
      map(reversed ? s + d - t : s + t);
    // The times of the child's least and greatest local times bound the
    // copy's. They are compared where they are numbers at the first and
    // the last of the copies, and so at every one between (each step up
    // is monotone, and gives NaN only from an infinite time, which a
    // copy at one end then has too). Under `KEEP` none is compared.
    const sB = jMax === null ? Infinity : start(jMax);
    const timed =
      x !== null &&
      !kept &&
      !Number.isNaN(at(start(0n), x.min)) &&
      !Number.isNaN(at(start(0n), x.max)) &&
      !Number.isNaN(at(sB, x.min)) &&
      !Number.isNaN(at(sB, x.max));
    /** A copy can be taken without a walk. */
    const sums = x !== null && (kept || timed);
    const a = (s: number): number => side(run, at(s, x!.min));
    const b = (s: number): number => side(run, at(s, x!.max));
    // Each test below is false, then true, along the copies.
    // Not out of reach nor all before what is kept.
    const reached = (s: number): boolean =>
      !(reversed ? rangeHi(s) < c.eLo : rangeLo(s) > c.eHi) &&
      (!timed || (rising ? a(s) >= 0 || b(s) >= 0 : a(s) <= 0 || b(s) <= 0));
    // Out of reach or all after what is kept.
    const passed = (s: number): boolean =>
      (reversed ? rangeLo(s) > c.eHi : rangeHi(s) < c.eLo) ||
      (timed && (rising ? a(s) > 0 && b(s) > 0 : a(s) < 0 && b(s) < 0));
    // Covered and kept whole, on the side of the early copies.
    const wholeFrom = (s: number): boolean =>
      !(reversed ? rangeHi(s) < c.b : rangeLo(s) > c.a) &&
      (!timed || (rising ? a(s) >= 0 && b(s) >= 0 : a(s) <= 0 && b(s) <= 0));
    // No longer covered and kept whole, on the side of the late ones.
    const wholeEnded = (s: number): boolean =>
      (reversed ? rangeLo(s) > c.a : rangeHi(s) < c.b) ||
      (timed && (rising ? a(s) > 0 || b(s) > 0 : a(s) < 0 || b(s) < 0));
    const guess = (t: number): bigint => {
      const j = toIndex(t, p) - origin;
      return j > 0n ? j / stride : 0n;
    };
    /** The least j in [ja, jb] where `test` holds, or `jb + 1`. */
    const within = (
      ja: bigint,
      jb: bigint,
      test: (s: number) => boolean
    ): bigint => ja + firstTrue((q) => start(ja + q), test, jb - ja, 0n);
    const j0 = firstTrue(start, reached, jMax, guess(lo - d));
    const j1 = firstTrue(start, passed, jMax, guess(hi)) - 1n;
    if (j0 > j1) continue;
    // The copies j0 to j1 can hold something. Of them r0 to r1 are whole.
    let r0 = j1 + 1n;
    let r1 = j1;
    if (sums && j1 - j0 >= 4n) {
      const w0 = firstTrue(start, wholeFrom, j1, j0);
      const w1 = firstTrue(start, wholeEnded, j1, j1) - 1n;
      if (w0 <= w1) {
        r0 = w0 > j0 ? w0 : j0;
        r1 = w1;
      }
    }
    /** Copy j, or `size` copies from it on that are walked as one. */
    const copy = (
      j: bigint,
      size: Count,
      way: Link | null,
      keep = false
    ): Copy => ({
      i: index(j),
      start: start(j),
      reversed,
      cut: Infinity,
      size,
      way,
      keep,
    });
    /** The copies ja to jb to walk, by start. */
    function* groups(
      ja: bigint,
      jb: bigint,
      way: Link | null
    ): Generator<Copy, void, undefined> {
      for (let j = ja; j <= jb;) {
        const s = start(j);
        const next = firstTrue(start, (q) => q > s, jb, j + 1n);
        yield copy(j, toCount(next - j), way);
        j = next;
      }
    }
    /**
     * A search's counts take the occurrences of its markers only (`only`):
     * what holds of all occurrences holds of those of a set of markers.
     */
    const only = run.find ?? run.only;
    /**
     * How many occurrences a walk finds, done now: `start` pushes it with
     * the run `sub` gives, a count (`Run.n`) or, to check one, a tally.
     */
    const countOf = (
      make: (tallies: Map<BMarker, Tally>, n: { n: bigint } | null) => Run,
      start: (sub: Run) => void
    ): bigint => {
      const once = (n: { n: bigint } | null): bigint => {
        const tallies = new Map<BMarker, Tally>();
        const sub = make(tallies, n);
        const base = stack.n;
        start(sub);
        drive(base);
        let got = n ? n.n : 0n;
        for (const t of tallies.values())
          if (!only || only.soughtSet.has(t.marker)) got += BigInt(t.count);
        return got;
      };
      const got = once({ n: 0n });
      if (!walkTuning.checkCounts) return got;
      if (once(null) !== got)
        throw new Error('tempo: a count of runs differs from their walk');
      // A search's count again with no lookup (`noLookups`), every list
      // read whole: the markers it found below a node and the lists'
      // indexes change what a count costs, never what it counts.
      if (!only || noLookups) return got;
      noLookups = true;
      try {
        if (once({ n: 0n }) !== got)
          throw new Error('tempo: a count differs with no lookup');
      } finally {
        noLookups = false;
      }
      return got;
    };
    /**
     * How many of the occurrences in the copy at `s` have a time in a
     * window: a walk of that copy, which tallies nothing of the report's.
     */
    const countAt = (
      s: number,
      from: number,
      fromIn: boolean,
      top: number
    ): bigint =>
      countOf(
        (tallies, n) => ({
          ...sumRun(run, tallies),
          from,
          fromIn,
          top,
          only,
          n,
        }),
        (sub) =>
          pushCopy(
            sub,
            node,
            s,
            reversed,
            Infinity,
            lo,
            hi,
            map,
            NO_WAY,
            flags,
            1
          )
      );
    /**
     * How many occurrences the child holds with the range [l, h], whatever
     * their times: `occ(l, h)`, by a walk that keeps every time.
     */
    const holding = (l: number, h: number, ends: number): bigint =>
      countOf(
        (tallies, n) => ({ ...sumRun(run, tallies), only, n }),
        (sub) =>
          push(sub, child, l, h, same, NO_WAY, RISING | KEEP | CHILD | ends, 1)
      );
    /**
     * Which ends of the range the copy at `s` passes down are constants
     * of the tree, as `pushCopy` has them: a list is kept by such an end.
     */
    const constants = (s: number): number =>
      reversed
        ? (flags & HI || rangeLo(s) === -Infinity ? LO : 0) |
          (flags & LO ? HI : 0)
        : (flags & LO) | (flags & HI || rangeHi(s) === Infinity ? HI : 0);
    /**
     * The copies ja to jb, none of them in the run of whole copies, by
     * runs of copies that hold the same occurrences with a time kept.
     *
     * The ranges of copies j to e lie between the range they all have in
     * common and the range that holds all of theirs: in a copy that is not
     * reversed both ends move down as the start grows, so those are
     * [rangeLo(j), rangeHi(e)] and [rangeLo(e), rangeHi(j)], and the other
     * way round in a reversed one. What a range finds only grows with it
     * (§3.2), so where the two find as many occurrences every copy from j
     * to e holds the same ones, whichever side each is covered from, or
     * neither. Then each one's time moves one way along the copies, so the
     * occurrences with a time kept or after it (`from`), and those with a
     * time after what is kept (`top`), only grow or only shrink: where
     * both counts are the same at j and at e, so are both sets at every
     * copy between, and what each keeps. The run is tallied by walking j
     * for all its copies but one, and e for one, which have the least and
     * greatest times; a count adds it with no walk. Each test is false,
     * then true, along the copies. In a search the occurrences are those
     * of the markers it is after (`only`): all of this holds of them.
     *
     * A run is searched for only where it is one with the rest of the
     * piece, or reaches `REACH` copies, so the search costs less than
     * walking it; otherwise the copies are walked for a while, paid for by
     * the tests (`PAID`). Which are walked changes nothing reported.
     */
    function* runs(ja: bigint, jb: bigint): Generator<Copy, void, undefined> {
      if (!sums || jb - ja < 7n) {
        yield* groups(ja, jb, between);
        return;
      }
      const counts = new Map<number, readonly [bigint, bigint]>();
      const count = (s: number): readonly [bigint, bigint] => {
        let got = counts.get(s);
        if (!got) {
          if (counts.size > 32) counts.clear();
          got = kept
            ? [countAt(s, -Infinity, true, Infinity), 0n]
            : [
                countAt(s, run.from, run.fromIn, Infinity),
                countAt(s, run.top, false, Infinity),
              ];
          counts.set(s, got);
        }
        return got;
      };
      for (let j = ja; j <= jb;) {
        if (jb - j < 7n) {
          yield* groups(j, jb, between);
          return;
        }
        // What the tests from j cost, in nodes come to.
        const spent = nodesCome();
        const sj = start(j);
        const lj = rangeLo(sj);
        const hj = rangeHi(sj);
        const ej = constants(sj);
        // By start: how many occurrences copies j to that one all hold,
        // or -1 where they do not all hold the same ones.
        const held = new Map<number, bigint>();
        let mine: readonly [bigint, bigint] | null = null;
        const differs = (s: number): boolean => {
          let all = held.get(s);
          if (all === undefined) {
            const ls = rangeLo(s);
            const hs = rangeHi(s);
            // The ends that are constants in both copies: a list for such
            // an end is the one the count of that copy reads.
            const ends = ej & constants(s);
            const inner = reversed
              ? holding(ls, hj, ends)
              : holding(lj, hs, ends);
            const outer = reversed
              ? holding(lj, hs, ends)
              : holding(ls, hj, ends);
            all = inner === outer ? inner : -1n;
            held.set(s, all);
          }
          if (all < 0n) return true;
          // Under `KEEP` every time is kept: copies that hold the same
          // occurrences keep them all, and the counts are theirs and 0.
          if (kept) {
            mine = [all, 0n];
            return false;
          }
          mine ??= count(sj);
          const c = count(s);
          return c[0] !== mine[0] || c[1] !== mine[1];
        };
        // The rest is one run, or the run from j reaches `REACH` copies on
        // and its end is searched for from there.
        let e = -1n;
        if (!differs(start(jb))) e = jb;
        else if (jb - j > REACH && !differs(start(j + REACH)))
          e = within(j + REACH + 1n, jb, differs) - 1n;
        if (e >= j) {
          const [n1, n2] = mine!;
          if (n1 > n2 && run.n) {
            // A count: every copy of the run keeps as many.
            run.n.n += BigInt(run.mult) * (e - j + 1n) * (n1 - n2);
          } else if (n1 > n2) {
            if (run.find) {
              // The run's first copy holds all it keeps, first in walk
              // order.
              yield copy(j, 1, chain);
            } else if (rising || between === NO_WAY || e - 1n <= j) {
              // Where times rise, j has the least ones, and is first.
              if (e > j) yield copy(j, toCount(e - j), between);
              yield copy(e, 1, between);
            } else {
              // Where they fall, e has the least ones, but a copy before
              // it may round to the same: the first of those in walk
              // order is found by a search. Copy e - 1 is tallied with no
              // way: a marker whose least time in e is below its least in
              // e - 1, and so below its times in every copy before, keeps
              // e's way; one whose times are the same in both has none.
              yield copy(j, toCount(e - 1n - j), between);
              yield copy(e - 1n, 1, NO_WAY);
              yield copy(e, 1, between);
            }
          }
          j = e + 1n;
          continue;
        }
        // No long run from j: what follows is walked, copy by copy (by
        // start), until those walks have come to `PAID` times the nodes
        // the tests did, and then runs are looked for again. So the tests
        // cost a share of the walking at most where copies each hold
        // something else, and a change in what copies hold costs a few
        // tests and the walks they pay for.
        const begin = nodesCome();
        const budget = PAID * (begin - spent);
        do {
          const s = start(j);
          const next = firstTrue(start, (q) => q > s, jb, j + 1n);
          yield copy(j, toCount(next - j), between);
          j = next;
        } while (j <= jb && nodesCome() - begin < budget);
      }
    }
    /**
     * The copies ja to jb, none of them in the run of whole copies, cut
     * where the side they are covered from changes, which takes tests of
     * their ranges only: what a copy holds often changes there and nowhere
     * else, so each piece is often one run. A copy that is not reversed has
     * its range move down as it starts later: covered from above early,
     * from below late, and from both or neither between.
     */
    function* partial(
      ja: bigint,
      jb: bigint
    ): Generator<Copy, void, undefined> {
      if (!sums || jb - ja < 7n) {
        yield* groups(ja, jb, between);
        return;
      }
      const early = (s: number): boolean =>
        reversed ? rangeLo(s) > c.a : rangeHi(s) < c.b;
      const late = (s: number): boolean =>
        reversed ? rangeHi(s) >= c.b : rangeLo(s) <= c.a;
      // The last copy covered on the early side, the first on the late.
      const e = within(ja, jb, early) - 1n;
      const l = within(ja, jb, late);
      const ea = e < l ? e : l - 1n;
      const la = l > e ? l : e + 1n;
      if (ja <= ea) yield* runs(ja, ea);
      if (ea + 1n <= la - 1n) yield* runs(ea + 1n, la - 1n);
      if (la <= jb) yield* runs(la, jb);
    }
    if (run.find) {
      // The first whole copy holds every marker: none after it is needed.
      trials.push(
        (function* () {
          yield* partial(j0, r0 - 1n);
          if (r0 <= r1) yield copy(r0, 1, chain);
        })()
      );
      continue;
    }
    if (j0 < r0) yield* partial(j0, r0 - 1n);
    if (r0 <= r1) {
      // Every time of the run is between those of its two end copies.
      if (run.extent) {
        for (const s of [start(r0), start(r1)])
          widen(run.extent, at(s, x!.min), at(s, x!.max));
      } else {
        // So all but one are counted with the first one's times, and one
        // with the last one's; for a count, all with the first one's.
        if (run.n) yield copy(r0, toCount(r1 - r0 + 1n), NO_WAY, true);
        else {
          if (r1 > r0) yield copy(r0, toCount(r1 - r0), NO_WAY, true);
          yield copy(r1, 1, NO_WAY, true);
        }
      }
    }
    if (r1 < j1) yield* partial(r1 + 1n, j1);
  }
  if (run.find) {
    const heads = trials.map((t) => t.next());
    for (;;) {
      let pick = -1;
      for (let n = 0; n < heads.length; n++) {
        const h = heads[n]!;
        if (h.done) continue;
        if (pick < 0 || h.value.i < (heads[pick]!.value as Copy).i) pick = n;
      }
      if (pick < 0) break;
      yield heads[pick]!.value as Copy;
      if (settled(run, node)) return;
      heads[pick] = trials[pick]!.next();
    }
  }
  // The cut copy, when it is past copy 0 and among the copies taken.
  if (
    last !== null &&
    last > 0n &&
    end !== null &&
    end >= last &&
    last >= first
  ) {
    yield {
      i: last,
      start: Number(last) * p,
      reversed: node.yoyo && (last & 1n) === 1n,
      cut: cutOf(node),
      size: 1,
      way: chain,
      keep: false,
    };
  }
}

/**
 * A repeat comes to its child more than once with something to find, so
 * that the whole child is worth keeping by marker: in two whole copies or
 * more, or in one and in a cut copy that holds the whole of it too, or
 * some of it (which is known once that copy's list is there).
 */
function listed(node: BNode, info: Info): boolean {
  const r = whereOf.get(node)!.parent as BRepeat;
  if (r.k > 2) return true;
  if (!(r.k > 1)) return false;
  // Two copies: the second is cut, and reversed in a yoyo.
  const cut = cutOf(r);
  const from = r.child.d - cut;
  if (r.yoyo ? from <= info.a : cut >= info.b) return true;
  const part = r.yoyo ? info.from?.own.get(from) : info.upTo?.own.get(cut);
  return part !== undefined && part.list.length > 0;
}

/** In place of a list that has been asked for once, and not kept. */
const ONCE: Sums = { ...EMPTY };

/** How many reports have been made: lists are let go by their age (`Lists`). */
let reportsMade = 0;

/**
 * How many lists for other nodes' cuts a node keeps past those the last
 * two reports that asked it asked for.
 */
const LISTS_KEPT = 16;

/**
 * A repeat's child's lists by one end. Its own (the whole of it, what its
 * repeat's cut copy holds) are kept with the tree. Those for another node's
 * cut passed down are kept while they are used: such an end goes down
 * through a copy's start, so a loop has one for each copy a report's end
 * falls in, without number. Those the last two reports that asked this
 * node asked for are kept, and of the others the `LISTS_KEPT` used last.
 */
interface Lists {
  readonly own: Map<number, Sums>;
  /** By end, the one used longest ago first, with the report that used it. */
  readonly others: Map<number, { list: Sums; at: number }>;
  /** The last report that asked. */
  at: number;
}

function listsOf(info: Info, below: boolean): Lists {
  let l = below ? info.upTo : info.from;
  if (!l) {
    l = { own: new Map(), others: new Map(), at: reportsMade };
    if (below) info.upTo = l;
    else info.from = l;
  } else if (l.at !== reportsMade) {
    // A new report: what the report before the last one used last goes,
    // past the number kept.
    const before = l.at;
    for (const [end, part] of l.others) {
      if (l.others.size <= LISTS_KEPT || part.at >= before) break;
      l.others.delete(end);
      if (part.list !== ONCE)
        walkTuning.sums -= part.list.list.length * (part.list.index ? 2 : 1);
    }
    l.at = reportsMade;
  }
  return l;
}

/** A list for another node's cut, if kept, used now. */
function otherList(l: Lists, end: number): Sums | undefined {
  const part = l.others.get(end);
  if (part === undefined) return undefined;
  l.others.delete(end);
  part.at = reportsMade;
  l.others.set(end, part);
  return part.list;
}

/**
 * Where a tally keeps the way up, a small node is walked where its list
 * could be read, if a marker has its first time so far in it: read from
 * the list, that marker's precedence would take a search. A list with no
 * first time changes no way, and is read.
 */
function walked(
  run: Run,
  info: Info,
  sums: Sums,
  map: Up,
  chain: Link | null
): boolean {
  if (chain === NO_WAY || !small(info)) return false;
  const tallies = run.tallies!;
  for (const m of sums.list) {
    entries(1);
    const t = tallies.get(m.marker);
    if (!t || Math.min(map(m.min), map(m.max)) < t.min) return true;
  }
  return false;
}

/**
 * Tallies a list, each marker's least and greatest time going up `map`.
 * Each entry read is a visit.
 */
function tallyList(run: Run, sums: Sums, map: Up): void {
  entries(sums.list.length);
  for (const m of sums.list) tallySum(run, m, map);
}

function tallySum(run: Run, m: Sum, map: Up): void {
  const t1 = map(m.min);
  const t2 = map(m.max);
  tallyIn(
    run.tallies!,
    m.marker,
    Math.min(t1, t2),
    Math.max(t1, t2),
    times(m.count, run.mult)
  );
}

/**
 * A count for a search that keeps the whole of a `warp`: of its list, the
 * entries of the markers sought below it, found by marker. Each one has
 * all its occurrences kept, so its total is what a scan of its places in
 * the warp's occurrences would add.
 */
function tallySought(
  run: Run,
  find: Find,
  node: BWarp,
  sums: Sums,
  map: Up
): void {
  eachSought(find, node.child, sums, true, (m) => tallySum(run, m, map));
}

/**
 * A repeat's child, covered from below (`lo <= a`) or from above
 * (`hi >= b`), with `end` the other end of the range. By (L) and (H) the
 * walk of every copy finds in it what it finds with an infinite range on
 * the covered side, which depends on `end` alone: a list by marker, in
 * the child's own time. The whole child is the one from above with `end`
 * at -Infinity. The list settles the node where none of its times is
 * kept, or all are and they are tallied; otherwise the node is walked.
 */
function listTaken(
  run: Run,
  node: BNode,
  info: Info,
  below: boolean,
  end: number,
  lo: number,
  hi: number,
  map: Up,
  chain: Link | null,
  flags: number
): void {
  // The whole child and its repeat's cut copy are the child's own lists.
  // Any other end is another node's cut, passed down to here.
  const r = whereOf.get(node)!.parent as BRepeat;
  const cut = cutOf(r);
  const own = end === -Infinity || end === (below ? cut : r.child.d - cut);
  const lists = listsOf(info, below);
  const part = own ? lists.own.get(end) : otherList(lists, end);
  const mult = run.mult;
  const use = (whole: Sums, kept: boolean): void => {
    // A count for a search counts the markers sought alone, so what of the
    // list is kept is decided by their entries, not by others' times.
    const list =
      run.only && !run.extent ? soughtOf(run.only, node, whole, kept) : whole;
    if (list.min > list.max) return;
    const t1 = map(list.min);
    const t2 = map(list.max);
    if (run.extent) {
      widen(run.extent, t1, t2);
      return;
    }
    if (!(flags & KEEP)) {
      const s = sides(run, t1, t2);
      if (s === 1 || s === -1) return;
      if (s === 2) {
        // Some are kept: the node is walked.
        push(run, node, lo, hi, map, chain, flags | FORCE, mult);
        return;
      }
    }
    // All are kept. A search goes on down for the ways, and so does a
    // tally that keeps the way up, where the list has a first time.
    if (!run.tallies || walked(run, info, list, map, chain)) {
      push(run, node, lo, hi, map, chain, flags | KEEP | FORCE, mult);
      return;
    }
    run.mult = mult;
    tallyList(run, list, map);
  };
  if (!own) run.asked++;
  if (part && part !== ONCE) {
    use(part, true);
    return;
  }
  // Walked in the node's own time, and used when that is done. Its own
  // lists are kept. One for another node's cut is kept the second time
  // it is asked for, or at once where its walk asked for two such lists
  // or more below: a walk that asks for one goes down one way and costs
  // the depth, where one that asks for two at each level would double
  // with the depth.
  const tallies = new Map<BMarker, Tally>();
  const sub = sumRun(run, tallies);
  later(() => {
    const keep = own || part === ONCE || sub.asked > 1;
    const list = sumsFrom(tallies, keep);
    if (own) lists.own.set(end, list);
    else lists.others.set(end, { list: keep ? list : ONCE, at: reportsMade });
    use(list, keep);
  });
  push(
    sub,
    node,
    below ? -Infinity : end,
    below ? end : Infinity,
    same,
    NO_WAY,
    RISING | KEEP | FORCE | LO | HI,
    1
  );
}

/**
 * A list's entries of the markers sought below `node`, with their least
 * and greatest times: made once a search (`eachSought`).
 */
function soughtOf(find: Find, node: BNode, whole: Sums, kept: boolean): Sums {
  let got = noLookups ? undefined : find.inList.get(whole);
  if (got) return got;
  const tallies = new Map<BMarker, Tally>();
  eachSought(find, node, whole, kept, (m) =>
    tallyIn(tallies, m.marker, m.min, m.max, m.count)
  );
  got = sumsFrom(tallies, false);
  if (!noLookups) find.inList.set(whole, got);
  return got;
}

/**
 * Finds the least and greatest local time in `occ(-Infinity, Infinity)`
 * of a repeat's child, before what is on the stack goes on: two numbers,
 * kept, from a walk of the child that keeps the two and nothing by
 * marker. It is asked for when a range first covers the child, or when
 * the repeat's copies are first counted, and not before: what a report
 * does not reach is not walked.
 */
function findExtent(run: Run, node: BNode): void {
  const e: Extent = { min: Infinity, max: -Infinity };
  later(() => {
    // A warp below may have been walked, and the `Info` built again.
    const info = infoOf(node, run.finiteOnly);
    if (info.has) info.extent = e;
  });
  const flags = RISING | KEEP | FORCE | LO | HI;
  push(sumRun(run, null, e), node, -Infinity, Infinity, same, NO_WAY, flags, 1);
}

type Ordered = MarkerReport & {
  readonly order: {
    readonly index: number;
    readonly rank: readonly number[];
    readonly id: number;
  };
};

/**
 * The markers of a placement's tree whose time is kept, one report each:
 * its count, its first time, and the precedence of the first occurrence
 * at that time in walk order.
 */
function collect(
  P: Placement,
  index: number,
  lo: number,
  hi: number,
  finiteOnly: boolean,
  from: number,
  fromIn: boolean,
  top: number,
  skipped: boolean
): Ordered[] {
  const S = P.at;
  const end = S + P.duration;
  // A marker's time is its local time mapped up, in doubles, and never
  // after the placement's end. Each one is decided by that time, the one
  // reported, so the writes' intervals report it exactly once, and the
  // write that reaches the end has reported them all (§5.8).
  const up = (t: number): number => Math.min(t + S, end);
  const base = stack.n;
  reportsMade++;
  try {
    if (walkTuning.everyCopy) {
      // Of each marker's occurrences only the first keeps its way up.
      const firsts = new Map<
        BMarker,
        { t: number; chain: Link | null; count: number }
      >();
      const every = everyRun(finiteOnly, (marker, T, chain) => {
        if (!(fromIn ? T >= from : T > from) || !(T <= top)) return;
        const g = firsts.get(marker);
        if (!g) firsts.set(marker, { t: T, chain, count: 1 });
        else {
          g.count++;
          if (T < g.t) {
            g.t = T;
            g.chain = chain;
          }
        }
      });
      walk(every, P.root, lo, hi, up, null, RISING);
      return [...firsts].map(([m, g]) => ({
        name: m.name,
        data: m.data,
        time: g.t,
        count: g.count,
        skipped,
        order: { index, rank: rankOf(g.chain, m.t), id: m.id },
      }));
    }
    const tallies = new Map<BMarker, Tally>();
    const run: Run = {
      finiteOnly,
      from,
      fromIn,
      top,
      mult: 1,
      tallies,
      extent: null,
      find: null,
      only: null,
      n: null,
      every: null,
      held: new Map(),
      asked: 0,
      halt: null,
    };
    const ways = walkTuning.ways ?? tied.has(P.root);
    walk(run, P.root, lo, hi, up, ways ? null : NO_WAY, RISING);
    // Only a tie in time between two markers of a placement asks for a
    // precedence: of those markers' first occurrences at that time.
    if (tallies.size > 1) {
      // By first time: a marker's tally, or those of the markers that tie.
      const byTime = new Map<number, Tally | Tally[]>();
      let ties = false;
      for (const t of tallies.values()) {
        const at = byTime.get(t.min);
        if (at === undefined) byTime.set(t.min, t);
        else if (Array.isArray(at)) at.push(t);
        else {
          byTime.set(t.min, [at, t]);
          ties = true;
        }
      }
      if (ties) {
        for (const [T, group] of byTime) {
          if (!Array.isArray(group)) continue;
          // One search for those the tally kept no way up to.
          const sought: BMarker[] = [];
          for (const t of group) {
            if (t.way === NO_WAY) sought.push(t.marker);
            else if (t.inner) want(t.inner, t.index, t, t.way);
            else t.rank = rankOf(t.way, t.marker.t);
          }
          if (sought.length === 0) continue;
          search(run, P.root, lo, hi, up, T, sought, tallies);
          tied.add(P.root);
        }
        // And one walk of each warp's child, for all the times at once.
        waysIn(run);
      }
    }
    return [...tallies.values()].map((t) => ({
      name: t.marker.name,
      data: t.marker.data,
      time: t.min,
      count: Number(t.count),
      skipped,
      order: { index, rank: t.rank ?? NO_RANK, id: t.marker.id },
    }));
  } finally {
    clear(base);
  }
}

const NO_RANK: readonly number[] = [];

/**
 * The precedence of each of `sought` at its first occurrence at time T,
 * in walk order, into its tally: the walk of `from`, keeping T only, down
 * the ways to the markers and no further once each is found.
 */
function search(
  from: Run,
  root: BNode,
  lo: number,
  hi: number,
  up: Up,
  T: number,
  sought: readonly BMarker[],
  tallies: Map<BMarker, Tally>
): void {
  const pending = new Map<BNode, number>();
  const kids = new Map<BNode, number[]>();
  for (const m of sought) {
    pending.set(m, 1);
    // Up to the first node another marker's way has reached.
    for (let n: BNode = m; ;) {
      const w = whereOf.get(n);
      if (!w) break;
      const before = pending.get(w.parent);
      pending.set(w.parent, (before ?? 0) + 1);
      if (w.index >= 0) {
        const list = kids.get(w.parent);
        if (list) list.push(w.index);
        else kids.set(w.parent, [w.index]);
      }
      if (before !== undefined) break;
      n = w.parent;
    }
  }
  for (const list of kids.values()) list.sort((a, b) => a - b);
  const run: Run = {
    finiteOnly: from.finiteOnly,
    from: T,
    fromIn: true,
    top: T,
    mult: 1,
    tallies: null,
    extent: null,
    find: {
      sought,
      pending,
      kids,
      tallies,
      on: new Set(pending.keys()),
      soughtSet: new Set(sought),
      below: new Map(),
      inList: new WeakMap(),
    },
    only: null,
    n: null,
    every: null,
    held: from.held,
    asked: 0,
    halt: null,
  };
  walk(run, root, lo, hi, up, null, RISING);
  if (pending.get(root))
    throw new Error('tempo: a counted marker has no first crossing');
}

/**
 * The markers of one placement in a program-time interval, with `lo`
 * included or not, under its control and cut-off (§5.8).
 */
export function placementMarkers(
  P: Placement,
  index: number,
  lo: number,
  loIncluded: boolean,
  hi: number,
  resetAt: number | null,
  finishDue?: (c: Control) => boolean
): Ordered[] {
  let top = hi;
  let finishAt: number | null = null;
  const c = P.control;
  if (c) {
    if (c.kind === 'finish') finishAt = c.at;
    top = Math.min(top, c.at);
  }
  if (resetAt !== null) top = Math.min(top, resetAt);
  const from = Math.max(lo, P.at);
  const fromIncluded = lo < P.at ? true : loIncluded;
  const S = P.at;
  const end = S + P.duration;
  const reports = collect(
    P,
    index,
    belowSum(from, S),
    // From the end on, every marker is in: one mapped past it is at it.
    top >= end ? Infinity : aboveSum(top, S),
    false,
    from,
    fromIncluded,
    top,
    false
  );
  // A finish reports what it jumps over, in the write that reaches it. Live
  // decides per control (`finishDue`), since a finish can come at the time
  // of the last write; export by its time.
  const due =
    finishAt !== null &&
    (resetAt === null || finishAt <= resetAt) &&
    (finishDue
      ? finishDue(c!)
      : (loIncluded ? finishAt >= lo : finishAt > lo) && finishAt <= hi);
  if (due && finishAt !== null) {
    reports.push(
      ...collect(
        P,
        index,
        belowSum(finishAt, S),
        Infinity,
        true,
        finishAt,
        false,
        Infinity,
        true
      )
    );
  }
  return reports;
}

/** In time order, then in precedence order, lowest first (§5.8). */
export function sortReports(reports: Ordered[]): MarkerReport[] {
  reports.sort(
    (a, b) =>
      a.time - b.time ||
      a.order.index - b.order.index ||
      compareRank(a.order.rank, b.order.rank) ||
      a.order.id - b.order.id
  );
  return reports.map(({ order: _order, ...r }) => r);
}
