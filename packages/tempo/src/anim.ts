import { resolveEase, warpInverse, type Ease, type EaseFn } from './ease.ts';
import { buildError, shownValue } from './errors.ts';
import { checkObject, ownReader } from './errors.ts';
import type { MorphSpec } from './model.ts';

/**
 * Animations are immutable trees (§5.1). Leaves are tracks and markers; the
 * inner nodes are the combinators of §4.4. Every node knows its duration
 * `d` (static, R9) and its leading shift `lead`, which decides its start for
 * precedence inside its parent (§5.4.2).
 */

/**
 * A set's value that makes a declaration or an attribute absent while the
 * set wins (§4.3, issue 1, item 75): removed from the element, even one the
 * page had, until the set is released, rewound past or reset. Accepted in
 * `set()` only, literal or from a function value; registered, so another
 * copy of tempo reads it.
 */
export const absent: unique symbol = Symbol.for('tempo.absent');
export type Absent = typeof absent;

/** A value as authored: a literal, or a function of the target resolved at bind. */
export type RawValue =
  | string
  | number
  | boolean
  | Absent
  | ((
      target: any,
      index: number,
      count: number
    ) => string | number | boolean | Absent);

/**
 * A captured keyword's stand-ins (§4.3), as authored: each keyword with
 * the value a captured start that is exactly that keyword starts from.
 */
export type CapturedKeywords = readonly (readonly [
  string,
  string | number | boolean,
])[];

export type Fill = 'auto' | 'forwards' | 'backwards' | 'both' | 'none';
export type Compose = 'replace' | 'add';

/** Where a track's start or end comes from. */
export type EndSpec =
  | { readonly kind: 'raw'; readonly raw: RawValue }
  | { readonly kind: 'capture' }
  | { readonly kind: 'none' };

/** An unbound track: the target and the property are resolved at bind. */
export interface TrackSpec {
  readonly target: unknown;
  /**
   * Whether the target is an element, as the build that made the track
   * asked it, once (§4.3): bind and the channels it binds go by this, not
   * by the target's prototype now.
   */
  readonly element: boolean;
  readonly index: number;
  readonly count: number;
  readonly prop: string;
  readonly start: EndSpec;
  /** The start is the previous array keyframe's end: a relative value there is captured, so it chains (§4.3). */
  readonly chained?: true;
  /** A later array keyframe follows: on an `add` track the chain gives one contribution at a time (§4.5). */
  readonly chainNext?: true;
  readonly end: EndSpec;
  readonly ease: EaseFn;
  readonly compose: Compose;
  /**
   * The compose is a timeline default `'add'`: it falls back to
   * `'replace'` where addition cannot apply, found at bind (§4.3).
   */
  readonly composeDefault?: true;
  /**
   * With `composeDefault`, an array keyframe chain's ends, in order, so bind
   * decides the compose once for the whole chain (§4.3).
   */
  readonly chainEnds?: readonly EndSpec[];
  readonly fill: Fill;
  /**
   * The fill is a timeline default (§4.3): its backward part acts only
   * where `'auto'` fills backwards, so a captured start or a set takes no
   * error from it.
   */
  readonly defaultFill?: true;
  readonly switchAt?: number;
  /**
   * How many decimals the track's numbers are written with (§4.3); absent
   * for the default, `DEFAULT_PRECISION`.
   */
  readonly precision?: number;
  readonly srgb?: boolean;
  /** Colours interpolate with straight alpha (§4.3), not premultiplied. */
  readonly straight?: true;
  /**
   * With `srgb`: a mixed colour's red, green and blue are written as whole
   * numbers (§4.3), its alpha with the track's precision.
   */
  readonly wholeChannels?: true;
  /** With `wholeChannels`: the alpha is written in 255ths (§4.3). */
  readonly byteAlpha?: true;
  readonly format?: (n: number) => unknown;
  /** A value map (§4.3): the track's value is `map(parameter, index, count)`. */
  readonly map?: MapFn;
  /**
   * A value map's unit, lower case (§4.3); without `map`, the track maps
   * by `(v) => v`.
   */
  readonly unit?: string;
  /** A morph (§5.12): any two paths interpolate. */
  readonly morph?: MorphSpec;
  /** A captured keyword's stand-ins (§4.3), on a `to()`'s captured start. */
  readonly captured?: CapturedKeywords;
  /**
   * From a `fromTo()`, where `captured` is refused (§4.3): a bind error on a
   * captured keyword hints at a `from` or a `to()`, not at `captured`.
   */
  readonly fromTo?: true;
  /** From an object keyframe: a bind error for an unknown property may hint at the keyframe's options (§4.3). */
  readonly keyframe?: true;
  /**
   * A set's `translate` or `scale` beside one of its own components in the
   * same set: `absent` on it is a bind error (§4.3, issue 1, item 75).
   */
  readonly withComponents?: true;
  readonly optional: boolean;
}

/** A value map (§4.3): a pure function from the parameter to the value. */
export type MapFn = (v: number, i: number, n: number) => number;

interface NodeBase {
  readonly d: number;
  readonly lead: number;
}

export interface TrackNode extends NodeBase {
  readonly kind: 'track';
  readonly spec: TrackSpec;
  readonly s: number;
  readonly e: number;
  /**
   * An object keyframe's segment: the property holds its end value from `e`
   * to here, the keyframes' end, whatever the fill, which acts only after
   * (§4.5). Later than `e` when given.
   */
  readonly hold?: number;
}

export interface MarkerNode extends NodeBase {
  readonly kind: 'marker';
  readonly name: string;
  readonly data: unknown;
  readonly t: number;
}

export interface HoldNode extends NodeBase {
  readonly kind: 'hold';
}

export interface SeqNode extends NodeBase {
  readonly kind: 'seq';
  readonly children: readonly Node[];
  /** Where each child starts: the durations before it. */
  readonly offsets: readonly number[];
}

export interface ParNode extends NodeBase {
  readonly kind: 'par';
  readonly children: readonly Node[];
}

export interface AtNode extends NodeBase {
  readonly kind: 'at';
  readonly offset: number;
  readonly child: Node;
}

export interface RepeatNode extends NodeBase {
  readonly kind: 'repeat';
  readonly child: Node;
  /** Total plays; `Infinity` for `loop`. */
  readonly k: number;
  readonly yoyo: boolean;
  readonly gap: number;
}

export interface ReverseNode extends NodeBase {
  readonly kind: 'reverse';
  readonly child: Node;
}

export interface SpeedNode extends NodeBase {
  readonly kind: 'speed';
  readonly child: Node;
  readonly f: number;
}

export interface WarpNode extends NodeBase {
  readonly kind: 'warp';
  readonly child: Node;
  readonly D: number;
  readonly ease: EaseFn;
}

export type Node =
  | TrackNode
  | MarkerNode
  | HoldNode
  | SeqNode
  | ParNode
  | AtNode
  | RepeatNode
  | ReverseNode
  | SpeedNode
  | WarpNode;

/**
 * Tells an animation that freezes when used (a timeline, §4) what used it,
 * for its error message, before its node is read.
 */
export const usedBy: unique symbol = Symbol('usedBy');

/** An animation value. Timelines are animations too (§4). */
export abstract class Animation {
  /**
   * The tree this animation is. Reading it uses the animation: a timeline
   * freezes (§4).
   */
  abstract get node(): Node;
  /** Static duration in ms, or `Infinity` (R9). */
  get duration(): number {
    return this.node.d;
  }
}

/**
 * `anim`'s tree, read by `what` (a combinator, `add()`, a placement). An
 * animation from another copy of the module has no `usedBy` of this one:
 * its node is read all the same, and a timeline freezes saying less.
 */
export function nodeOf(anim: Animation, what: string): Node {
  (anim as { [usedBy]?: (what: string) => void })[usedBy]?.(what);
  return anim.node;
}

/**
 * Gives an animation that freezes when used (a timeline, §4) its tree
 * without using it, for a combinator to check before it commits.
 */
export const peek: unique symbol = Symbol('peek');

/**
 * What `build` makes of the animations' trees, using (freezing) them only
 * once it has succeeded: a combinator that throws freezes no argument (§4).
 */
function using<T>(
  anims: readonly Animation[],
  what: string,
  build: (nodes: Node[]) => T
): T {
  const out = build(
    anims.map((a) => {
      const p = (a as { [peek]?: () => Node })[peek];
      return p ? p.call(a) : a.node;
    })
  );
  for (const a of anims) nodeOf(a, what);
  return out;
}

class NodeAnimation extends Animation {
  readonly #node: Node;
  constructor(node: Node) {
    super();
    this.#node = node;
    Object.freeze(this);
  }
  get node(): Node {
    return this.#node;
  }
}

export function fromNode(node: Node): Animation {
  return new NodeAnimation(Object.freeze(node));
}

/** The static duration of an animation (R9). */
export function duration(anim: Animation): number {
  return anim.duration;
}

function checkAnim(a: unknown, what: string): Animation {
  if (!(a instanceof Animation)) {
    throw buildError(`${what}: expected an animation, got ${shownValue(a)}`);
  }
  return a;
}

export function checkTime(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
    throw buildError(
      `${what} must be a finite number >= 0, got ${shownValue(v)}`
    );
  }
  return v;
}

/**
 * A flag (`yoyo`, `optional`, a stagger's `yoyo`): `true` or `false`, or
 * `false` when unset. Anything else, `null` included, is a build error
 * (§4.3), never read through its truthiness.
 */
export function checkFlag(v: unknown, what: string): boolean {
  if (v === undefined) return false;
  if (typeof v !== 'boolean') {
    throw buildError(`${what} must be true or false, got ${shownValue(v)}`);
  }
  return v;
}

// Node constructors. They check validity (§5.2) and compute d and lead.

export function trackNode(
  spec: TrackSpec,
  s: number,
  e: number,
  hold?: number
): TrackNode {
  return hold !== undefined && hold > e
    ? { kind: 'track', spec, s, e, hold, d: e, lead: s }
    : { kind: 'track', spec, s, e, d: e, lead: s };
}

export function markerNode(name: string, data: unknown, t = 0): MarkerNode {
  return { kind: 'marker', name, data, t, d: t, lead: t };
}

export function holdNode(ms: number): HoldNode {
  return { kind: 'hold', d: ms, lead: 0 };
}

export function seqNode(children: readonly Node[]): SeqNode {
  const offsets: number[] = [];
  let t = 0;
  children.forEach((c, i) => {
    if (c.d === Infinity && i < children.length - 1) {
      throw buildError('seq: an endless animation is only allowed last');
    }
    offsets.push(t);
    t += c.d;
  });
  return { kind: 'seq', children, offsets, d: t, lead: 0 };
}

/** `lead` is 0, except for a tween with a function delay (§5.4.2). */
export function parNode(children: readonly Node[], lead = 0): ParNode {
  const d = children.reduce((m, c) => Math.max(m, c.d), 0);
  return { kind: 'par', children, d, lead };
}

export function atNode(offset: number, child: Node): AtNode {
  if (typeof offset !== 'number' || !Number.isFinite(offset)) {
    throw buildError(
      `at: offset must be a finite number, got ${shownValue(offset)}`
    );
  }
  const d = offset >= 0 ? offset + child.d : Math.max(0, child.d + offset);
  // A start cut never moves the start before 0 (§5.4.2).
  return {
    kind: 'at',
    offset,
    child,
    d,
    lead: Math.max(0, offset + child.lead),
  };
}

export function repeatNode(
  child: Node,
  k: number,
  yoyo: boolean,
  gap: number,
  what = 'repeat'
): RepeatNode {
  if (!(k > 0) || Number.isNaN(k)) {
    throw buildError(`${what}: iterations must be > 0, got ${k}`);
  }
  checkTime(gap, `${what}: gap`);
  if (child.d === Infinity) {
    throw buildError(`${what}: needs a finite animation`);
  }
  if (!(child.d + gap > 0)) {
    throw buildError(
      `${what}: the animation is zero-length, so it needs a gap > 0`
    );
  }
  const d = k === Infinity ? Infinity : k * child.d + (Math.ceil(k) - 1) * gap;
  return { kind: 'repeat', child, k, yoyo, gap, d, lead: child.lead };
}

export function reverseNode(child: Node): ReverseNode {
  if (child.d === Infinity) {
    throw buildError('reverse: needs a finite animation');
  }
  return { kind: 'reverse', child, d: child.d, lead: 0 };
}

export function speedNode(child: Node, f: number): SpeedNode {
  if (typeof f !== 'number' || !Number.isFinite(f) || f <= 0) {
    throw buildError(`speed: factor must be a finite number > 0, got ${f}`);
  }
  return { kind: 'speed', child, f, d: child.d / f, lead: child.lead / f };
}

export function warpNode(child: Node, D: number, ease: EaseFn): WarpNode {
  if (child.d === Infinity) throw buildError('warp: needs a finite animation');
  if (typeof D !== 'number' || !Number.isFinite(D) || D <= 0) {
    throw buildError(`warp: duration must be a finite number > 0, got ${D}`);
  }
  if (!ease.warpable) {
    // A function with no mark at all: the author's own, or one that wraps
    // a marked ease, which loses the mark (issue 1, item 162).
    const unmarked =
      ease.warpable === undefined
        ? '. A function of your own has no mark, even one that only calls a warpable ease: if it keeps to those rules, mark it with Object.assign(fn, { warpable: true })'
        : '';
    throw buildError(
      `warp: the ease must be non-decreasing with ease(0) = 0 and ease(1) = 1, and marked warpable: a named ease that qualifies, cubicBezier with 0 <= y1 <= y2 <= 1, easeFromCss or customEase of such a curve, or a function with warpable: true${unmarked}`
    );
  }
  // It starts at the earliest outer time that reaches its child's start.
  const lead = warpInverse(child.lead, D, ease, child.d);
  return { kind: 'warp', child, D, ease, d: D, lead };
}

// The public combinators (§4.4).

export function seq(...anims: Animation[]): Animation {
  for (const a of anims) checkAnim(a, 'seq');
  return using(anims, 'seq()', (nodes) => fromNode(seqNode(nodes)));
}

export function par(...anims: Animation[]): Animation {
  for (const a of anims) checkAnim(a, 'par');
  return using(anims, 'par()', (nodes) => fromNode(parNode(nodes)));
}

export function at(offset: number, anim: Animation): Animation {
  checkAnim(anim, 'at');
  return using([anim], 'at()', ([n]) => fromNode(atNode(offset, n!)));
}

/** A leading shift: `anim` starts at `ms`, also for precedence (§4.4). */
export function delay(anim: Animation, ms: number): Animation {
  checkTime(ms, 'delay');
  checkAnim(anim, 'delay');
  return using([anim], 'delay()', ([n]) => fromNode(atNode(ms, n!)));
}

export function hold(ms: number): Animation {
  return fromNode(holdNode(checkTime(ms, 'hold')));
}

export interface RepeatOptions {
  iterations: number;
  yoyo?: boolean;
  gap?: number;
}

export function repeat(anim: Animation, options: RepeatOptions): Animation {
  checkAnim(anim, 'repeat');
  checkObject(options, 'repeat: options');
  const o = ownReader('repeat', options, ['iterations', 'yoyo', 'gap']);
  const iterations = o('iterations');
  const yoyo = checkFlag(o('yoyo'), 'repeat: yoyo');
  const ownGap = o('gap');
  const gap = checkTime(ownGap === undefined ? 0 : ownGap, 'repeat: gap');
  if (typeof iterations !== 'number' || !(iterations > 0)) {
    throw buildError(
      `repeat: iterations must be a number > 0, got ${shownValue(iterations)}`
    );
  }
  if (iterations === Infinity) {
    throw buildError('repeat: iterations must be finite; use loop()');
  }
  if (iterations === 1) {
    // One iteration adds no wrapper (§4.5), but the options are still checked.
    using([anim], 'repeat()', ([n]) => repeatNode(n!, 1, yoyo, gap));
    return anim;
  }
  return using([anim], 'repeat()', ([n]) =>
    fromNode(repeatNode(n!, iterations, yoyo, gap))
  );
}

export interface LoopOptions {
  yoyo?: boolean;
  gap?: number;
}

export function loop(anim: Animation, options: LoopOptions = {}): Animation {
  checkAnim(anim, 'loop');
  checkObject(options, 'loop: options');
  const o = ownReader('loop', options, ['yoyo', 'gap']);
  const yoyo = checkFlag(o('yoyo'), 'loop: yoyo');
  const ownGap = o('gap');
  const gap = checkTime(ownGap === undefined ? 0 : ownGap, 'loop: gap');
  return using([anim], 'loop()', ([n]) =>
    fromNode(repeatNode(n!, Infinity, yoyo, gap, 'loop'))
  );
}

export function reverse(anim: Animation): Animation {
  checkAnim(anim, 'reverse');
  return using([anim], 'reverse()', ([n]) => fromNode(reverseNode(n!)));
}

export function speed(anim: Animation, factor: number): Animation {
  checkAnim(anim, 'speed');
  return using([anim], 'speed()', ([n]) => fromNode(speedNode(n!, factor)));
}

export function warp(anim: Animation, D: number, ease: Ease): Animation {
  checkAnim(anim, 'warp');
  const fn = resolveEase(ease, 'warp');
  return using([anim], 'warp()', ([n]) => fromNode(warpNode(n!, D, fn)));
}

/** A marker on its own, a zero-length animation (§5.8). */
export function marker(name: string, data?: unknown): Animation {
  if (typeof name !== 'string')
    throw buildError('marker: name must be a string');
  return fromNode(markerNode(name, data));
}
