import type { Compose, MapFn, TrackSpec } from './anim.ts';
import type { Channel, Decl } from './channels.ts';
import type { EaseFn } from './ease.ts';
import type { Heap } from './heap.ts';
import type { Value } from './values.ts';

/**
 * The bound tree: an animation after binding (§5.4.1), with targets and
 * properties resolved to channels and values parsed. It has the shape of the
 * animation tree; every node also knows the channels it writes, so the
 * evaluator can skip subtrees.
 */

/** "No contribution": the channel shows its baseline. */
export const BASELINE: unique symbol = Symbol('baseline');
export type Sampled = Value | typeof BASELINE;

/** Where a bound track's start or end comes from. */
export type BEnd =
  | { readonly k: 'v'; readonly v: Value }
  /** The captured value. */
  | { readonly k: 'c' }
  /** The captured value plus or minus an amount. */
  | { readonly k: 'c+'; readonly amount: Value; readonly sign: 1 | -1 }
  /** The start value plus or minus an amount (a relative `to` in `fromTo`). */
  | { readonly k: 's+'; readonly amount: Value; readonly sign: 1 | -1 }
  /** No start (a `set`). */
  | { readonly k: 'none' };

/**
 * The exact local times of the nodes on a path down the tree, kept as one
 * flat `[node, time, node, time, …]` list: a path is a few nodes long, and a
 * list costs less memory per bound part than a Map.
 */
export class PathTimes {
  readonly #flat: readonly (BNode | number)[];
  constructor(flat: readonly (BNode | number)[]) {
    this.#flat = flat;
  }
  get(node: BNode): number | undefined {
    const f = this.#flat;
    for (let i = 0; i < f.length; i += 2)
      if (f[i] === node) return f[i + 1] as number;
    return undefined;
  }
  /** What `of` gives for the first node on the path it gives a value for. */
  first<T>(of: (node: BNode) => T | undefined): T | undefined {
    const f = this.#flat;
    for (let i = 0; i < f.length; i += 2) {
      const v = of(f[i] as BNode);
      if (v !== undefined) return v;
    }
    return undefined;
  }
}

/**
 * The outermost `repeat`, `loop` or `reverse` around captured tracks: all
 * their captures share one moment W (§5.4.3).
 */
export interface WrapInfo {
  /** W in placement-local time. */
  readonly wLocal: number;
  /** W in the wrapper's own time; before it, resolved starts do not fill backwards. */
  readonly wIn: number;
  /** The wrapper node. */
  readonly node: BRepeat | BReverse;
  /** The exact local time at W of every node from the root down to the wrapper. */
  readonly along: PathTimes;
}

/**
 * Where and when a part captures. `along` holds the exact local time of every
 * node on the way down to the part's track at its capture moment, computed
 * from the track's start at bind, so descending never loses the track's
 * start to rounding (a track one ulp before its start has not started).
 */
export type CaptureSlot =
  | {
      readonly kind: 'direct';
      readonly mLocal: number;
      readonly along: PathTimes;
    }
  | {
      readonly kind: 'wrapper';
      readonly wrap: WrapInfo;
      /** The inner start, in the wrapper's child's time. */
      readonly uInner: number;
      /** From the wrapper's child down to the track, at uInner. */
      readonly along: PathTimes;
    };

/**
 * A bound value map (§4.3): inside its interval the track's value is
 * `fn(from + (to - from) · eased, i, n)`, written with `unit` (null: a bare
 * number).
 */
export interface BMap {
  readonly fn: MapFn;
  readonly i: number;
  readonly n: number;
  readonly from: number;
  readonly to: number;
  readonly unit: string | null;
}

/**
 * Where a morph's ends come from (§5.12): path data (`attr:d`, a plain
 * object's string property), or a CSS `path()` on `d`, `clip-path` or
 * `offset-path`.
 */
export type MorphSlot = 'data' | 'd' | 'clip-path' | 'offset-path';

/** A morph's ends checked (steps 1 and 2, the rules, the pins, the cap); opaque to core. */
export interface MorphChecked {
  readonly morphChecked: true;
}

/** A morph's pairing (steps 3 to 6); opaque to core. */
export interface MorphPairing {
  readonly morphPairing: true;
}

/**
 * The outcome of a morph's check (§5.12), decided from both ends: on the
 * part when both are authored, else stored with the capture. `dropped` names
 * the geometry misfit that dropped the pins. `limit` says which segment cap
 * a failed check passed, if any: an end's own, or the written path's.
 */
export type MorphCheck =
  | {
      readonly ok: true;
      readonly checked: MorphChecked;
      readonly dropped: string | null;
    }
  | {
      readonly ok: false;
      readonly why: string;
      readonly limit?: 'from' | 'to' | 'written';
      /**
       * With `limit` 'from' or 'to', that end's count and its cap, for a
       * message that names the end itself: `1001 segments, over the 1,000 a
       * morph can take`.
       */
      readonly over?: string;
    };

/** What core calls to morph (§5.12); made by `tempo/path`'s `morph()`. */
export interface MorphBinding {
  /** The check of two ends; never throws. */
  check(from: Value, to: Value): MorphCheck;
  /** Steps 3 to 6 on ends that passed the check; never fails. */
  pair(checked: MorphChecked): MorphPairing;
  /** The value at an eased progress other than 0 and 1, within ±1e150. */
  at(pairing: MorphPairing, p: number): Value;
  /** Whether two ends are the same exact value, for the pairing's cache. */
  same(a: Value, b: Value): boolean;
  /** The pairing's estimated time in ms, for idle work. */
  idleMs(checked: MorphChecked): number;
}

/** What a track spec carries for `morph` (§5.12): binds it to a property. */
export interface MorphSpec {
  bind(slot: MorphSlot): MorphBinding;
}

/**
 * The key a `morph()` object keeps its spec under: registered, so a morph
 * made by another copy of the library works, and holding no state (R10).
 */
export const morphKey: unique symbol = Symbol.for('tempo.morph');

/** The spec of a `morph()` object, or null for anything else. Reads no getter. */
export function morphSpecOf(v: unknown): MorphSpec | null {
  if (v === null || typeof v !== 'object') return null;
  let spec: unknown;
  try {
    spec = Object.getOwnPropertyDescriptor(v, morphKey)?.value;
  } catch {
    return null; // a revoked Proxy
  }
  return spec !== null &&
    typeof spec === 'object' &&
    typeof (spec as MorphSpec).bind === 'function'
    ? (spec as MorphSpec)
    : null;
}

/** A bound morph (§5.12). */
export interface BMorph {
  readonly binding: MorphBinding;
  /** The check of both ends when both are authored; null when one is captured. */
  readonly check: MorphCheck | null;
  /** The latest pairing, kept with the bound track, keyed on both ends' exact values. */
  cache: {
    readonly from: Value;
    readonly to: Value;
    readonly pairing: MorphPairing;
  } | null;
}

/** One channel of a bound track. */
export interface BPart {
  /** Declaration order inside the placement. */
  readonly id: number;
  readonly chan: Channel;
  readonly start: BEnd;
  readonly end: BEnd;
  readonly needsCapture: boolean;
  readonly ease: EaseFn;
  readonly compose: Compose;
  readonly fwd: boolean;
  readonly bwd: boolean;
  /**
   * An `add` segment of array keyframes that a later segment follows: it
   * is not present at its end or after, so the chain gives one delta at a
   * time (§4.5). `fwd` still tells a cut whether its value holds on.
   */
  readonly openEnd?: true;
  /** An `add` segment of array keyframes after another: not present before its start. */
  readonly openStart?: true;
  readonly switchAt?: number;
  readonly srgb?: boolean;
  /** Colours interpolate with straight alpha (§4.3). */
  readonly straight?: true;
  /** A mixed sRGB colour's channels are written whole (§4.3). */
  readonly wholeChannels?: true;
  /** With `wholeChannels`, the alpha is written in 255ths (§4.3). */
  readonly byteAlpha?: true;
  readonly format?: (n: number) => unknown;
  /** A value map (§4.3); its ends are `start` and `end`, mapped at bind. */
  readonly map?: BMap;
  /** A morph (§5.12): any two paths interpolate. */
  readonly morph?: BMorph;
  /**
   * An integer CSS property between integer ends: values round (§5.3.3).
   * Set at bind for a part whose ends are both known then; a part that
   * captures reads it from its capture (`Captured`).
   */
  readonly round?: boolean;
  /**
   * A captured keyword's stand-ins (§4.3), parsed for this channel and
   * checked against the end at bind: keyed as `keywordKey` keys a capture.
   */
  readonly keywords?: ReadonlyMap<string, Value>;
  /** Set after the tree is bound. */
  slot: CaptureSlot;
  readonly spec: TrackSpec;
  /**
   * The target and property for messages, described at bind: a warning
   * found while sampling reads nothing from the page (R6).
   */
  readonly where: string;
  /** The track node this part belongs to, set once it is built. */
  track: BTrack;
  /**
   * The keys this part has in its period's queue of unstored captures: its
   * moment, a finish's time, or both (§5.7). Queuing checks them, so a part
   * is queued at most once per key; taking an entry off removes its key.
   */
  queued: number[] | null;
}

interface BBase {
  readonly d: number;
  readonly lead: number;
  readonly chans: ReadonlySet<Channel>;
}

export interface BTrack extends BBase {
  readonly kind: 'track';
  readonly s: number;
  readonly e: number;
  /** An object keyframe's segment holds its end value until here (§4.5). */
  readonly hold?: number;
  readonly parts: readonly BPart[];
}

export interface BMarker extends BBase {
  readonly kind: 'marker';
  readonly name: string;
  readonly data: unknown;
  readonly t: number;
  /** Declaration order of markers inside the placement. */
  readonly id: number;
}

export interface BHold extends BBase {
  readonly kind: 'hold';
}

export interface BSeq extends BBase {
  readonly kind: 'seq';
  readonly children: readonly BNode[];
  readonly offsets: readonly number[];
}

export interface BPar extends BBase {
  readonly kind: 'par';
  readonly children: readonly BNode[];
}

export interface BAt extends BBase {
  readonly kind: 'at';
  readonly offset: number;
  readonly child: BNode;
}

export interface BRepeat extends BBase {
  readonly kind: 'repeat';
  readonly child: BNode;
  readonly k: number;
  readonly yoyo: boolean;
  readonly gap: number;
  /** Set after the tree is bound, when captures inside share this W. */
  wrap: WrapInfo | null;
}

export interface BReverse extends BBase {
  readonly kind: 'reverse';
  readonly child: BNode;
  /** Set after the tree is bound, when captures inside share this W. */
  wrap: WrapInfo | null;
}

export interface BSpeed extends BBase {
  readonly kind: 'speed';
  readonly child: BNode;
  readonly f: number;
}

export interface BWarp extends BBase {
  readonly kind: 'warp';
  readonly child: BNode;
  readonly D: number;
  readonly ease: EaseFn;
}

export type BNode =
  | BTrack
  | BMarker
  | BHold
  | BSeq
  | BPar
  | BAt
  | BRepeat
  | BReverse
  | BSpeed
  | BWarp;

/** A period's channels and declarations for one target (§5.5). */
export interface TargetRecord {
  readonly chans: Map<string, Channel>;
  readonly decls: Map<string, Decl>;
}

/** A period: from the start of a program, or a reset, to the next reset. */
/** A capture not stored, by the moment it would be taken at (§5.7). */
export interface Unstored {
  readonly P: Placement;
  readonly part: BPart;
  readonly key: number;
}

/**
 * A captured value, with what §5.3.3 decides from it for the part that
 * reads it: whether its values round, and whether values the page may
 * refuse go down the write chain (§5.3.4). Decided again whenever the
 * capture is resolved, so it belongs to the capture, not the part: only a
 * value derived from the capture carries it.
 */
export interface Captured {
  /** The value the part reads: a captured keyword's stand-in where it has one (§4.3). */
  readonly value: Value;
  /** The keyword captured, kept for diagnostics, where a stand-in replaced it. */
  readonly keyword?: Value;
  readonly round?: true;
  readonly beyond?: true;
  /** The lenient check refused a value: the bind check throws (§5.3.3). */
  readonly refused?: true;
  /** A morph's check on the ends this capture gives, the pins' fit included (§5.12). */
  readonly morph?: MorphCheck;
}

/** A stored capture, for dropping it when an entry comes at or before its moment. */
export interface StoredCapture extends Captured {
  readonly m: number;
  readonly missing?: boolean;
}

export interface Period {
  /** The reset that began it; -Infinity for the first period. */
  readonly at: number;
  targets: WeakMap<object, TargetRecord>;
  /** Placements in the period, in program order. */
  readonly placements: Placement[];
  /** Per channel, the placements that bind it, in program order. */
  readonly byChan: Map<Channel, Placement[]>;
  /**
   * The channels whose list in `byChan` may not rise in time: one of its
   * placements starts before the one ahead of it. A host's `draw` that
   * places during the write of another `place()` makes such a list.
   */
  readonly unordered: Set<Channel>;
  /** Per channel, the earliest `at` of a placement that bound it. */
  readonly firstAt: Map<Channel, number>;
  /** The channels of `firstAt`, by target, so a write can skip a detached one. */
  readonly byTarget: Map<object, Channel[]>;
  /**
   * The channels of `firstAt` that a placement live compaction dropped had
   * bound: they stay bound in the period whatever leaves `byChan` later, so
   * a failed bind does not unbind them (§5.7).
   */
  readonly keptBound: Set<Channel>;
  /**
   * The targets of `byTarget` that writes visit. A write that finds one
   * detached moves it to `dormant`, so frame cost follows the targets in
   * the page, not every target the period bound (§5.5 rule 4).
   */
  readonly awake: Set<object>;
  /** Targets a write found detached; woken where they can come back. */
  readonly dormant: Set<object>;
  /** Placements with markers, in program order. */
  readonly withMarkers: Placement[];
  /** Captures that were dropped and not taken again, earliest moment first. */
  unstored: Heap<Unstored>;
  /**
   * The entries of `unstored` that refer to placements no longer in the
   * program, counted exactly; the queue is filtered once they are more than
   * 64 and at least half of it (§5.7).
   */
  unstoredStale: number;
  /** Per channel, the quiet index beside its list in `byChan` (§5.4.6). */
  readonly quiet: Map<Channel, QuietIndex>;
  /** Per channel, the steady index beside its list in `byChan` (issue 1, item 196). */
  readonly steady: Map<Channel, SteadyIndex>;
  /**
   * The targets of `byTarget` that draw themselves (§5.3.1), in the order
   * first bound: a write draws each one whose `drawFailure` gives an error
   * (§5.7).
   */
  readonly drawers: Set<object>;
}

/**
 * The effective quiet times of a channel's list of placements, in the same
 * order, and the latest of each block of 32 (§5.4.6). Extended at next use;
 * shorter than the list until then.
 */
export interface QuietIndex {
  readonly q: number[];
  readonly max: number[];
}

/**
 * Where a channel's placements, in its list's order, have started and stop
 * changing (issue 1, item 196): a binary tree whose level 0 holds, per
 * placement, its steady time on the channel (`steadyAt`, NaN as -Infinity)
 * and its `at` in both `lo` and `hi`. Node j of level k covers the list's
 * positions from `j * 2^k` to `(j + 1) * 2^k - 1`, as many as there are,
 * and holds the latest steady time and the earliest and latest `at` among
 * them; the last level has one node. Extended at next use; shorter than the
 * list until then.
 */
export interface SteadyIndex {
  readonly s: number[][];
  readonly lo: number[][];
  readonly hi: number[][];
}

export interface Placement {
  readonly kind: 'place';
  readonly at: number;
  readonly root: BNode;
  readonly duration: number;
  readonly period: Period;
  /** Position in the program's entries. */
  index: number;
  /** The first control appended for it; later ones are ignored. */
  control: Control | null;
  /** Channels it binds, and the channels and declarations it read first. */
  readonly chans: ReadonlySet<Channel>;
  readonly created: { readonly chans: Channel[]; readonly decls: Decl[] };
  /** Stored captures, with the moment each was taken at (§5.7). */
  readonly captures: Map<BPart, StoredCapture>;
  /** Every part with a captured start or end. */
  readonly captureParts: readonly BPart[];
  /** Every part with a morph (§5.12), for idle work. */
  readonly morphParts: readonly BPart[];
  /**
   * The channels a set of it makes absent (§4.3, issue 1, item 75), where
   * a later `compose: 'add'` track looks for one below it (item 133).
   */
  readonly absent?: ReadonlySet<Channel>;
  readonly hasMarkers: boolean;
  /**
   * Per channel, the absolute quiet time with no control, `S + q` rounded
   * outward (§5.4.6), filled at first use: one number when every channel
   * has the same.
   */
  quiet: number | Map<Channel, number> | null;
  /**
   * Whether some channel's `q` is finite but `S + q` rounded to Infinity,
   * set with `quiet`. Only then does a finish need `q` itself (§5.4.6).
   */
  quietOverflow: boolean;
  /**
   * What the period's `firstAt` and `unordered` had before this placement,
   * per channel it can have changed them for: one already bound, whose last
   * placement in `byChan` starts after this one (or, with none left there,
   * whose `firstAt` is after it). Null when there is none, as in time order.
   * `unindex` puts them back.
   */
  timesBefore: Map<
    Channel,
    { readonly firstAt: number; readonly unordered: boolean }
  > | null;
}

export interface Control {
  readonly kind: 'finish' | 'cancel' | 'release';
  readonly at: number;
  readonly placement: Placement;
  index: number;
}

export interface Reset {
  readonly kind: 'reset';
  readonly at: number;
  readonly period: Period;
  index: number;
}

export type Entry = Placement | Control | Reset;
