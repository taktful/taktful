import {
  absent,
  atNode,
  checkFlag,
  checkTime,
  fromNode,
  holdNode,
  parNode,
  repeatNode,
  trackNode,
  type Animation,
  type CapturedKeywords,
  type Compose,
  type EndSpec,
  type Fill,
  type MapFn,
  type Node,
  type RawValue,
  type TrackSpec,
} from './anim.ts';
import {
  resolveEase,
  springDurationOf,
  type Ease,
  type EaseFn,
} from './ease.ts';
import {
  arrayLength,
  buildError,
  checkKeyList,
  checkObject,
  enumerableDescribed,
  enumerableValue,
  isArray,
  isFunction,
  isOwnKey,
  isPlainObject,
  isRevokedProxy,
  notPlain,
  ownCopy,
  ownOptions,
  ownEntries,
  ownIndex,
  ownValue,
  shownValue as shown,
  withArticle,
} from './errors.ts';
import { hash } from './hash.ts';
import { morphSpecOf, type MorphSpec } from './model.ts';
import type { Morph } from './morph.ts';
import { DEFAULT_PRECISION, MAX_PRECISION, mapUnit } from './values.ts';

/** A number, or a function of the target's index and the target count. */
export type Timing = number | ((index: number, count: number) => number);

export type StaggerFrom =
  'start' | 'center' | 'end' | 'edges' | 'random' | number;

/**
 * Stagger options (§4.3). Some need another: `each` or `amount`, not both;
 * `from`, `grid` and `ease` only with one of them; `axis` only with `grid`;
 * `seed` only with `from`; `yoyo` and `gap` only with the stagger's own
 * `iterations`. The build checks these by the keys given and refuses the
 * rest with an error that names the key; this type does not, as a spread,
 * a conditional spread, a value that may be `undefined` or a key assigned
 * later makes the needed key optional, and a type that required it would
 * refuse code that builds.
 */
export interface StaggerOptions {
  each?: number;
  amount?: number;
  from?: StaggerFrom;
  grid?: readonly [rows: number, cols: number];
  axis?: 'x' | 'y';
  ease?: Ease;
  seed?: number;
  iterations?: number;
  yoyo?: boolean;
  gap?: number;
}

/** The keys stagger options take; another own enumerable key is refused (§4.3). */
const STAGGER_OPTION_KEYS = [
  'each',
  'amount',
  'from',
  'grid',
  'axis',
  'ease',
  'seed',
  'iterations',
  'yoyo',
  'gap',
] as const satisfies readonly (keyof StaggerOptions)[];
// Every key of StaggerOptions is in the list: a key added to the type and
// not here fails to compile, rather than being refused at run time.
const STAGGER_KEYS_EXHAUSTIVE: Record<
  Exclude<keyof StaggerOptions, (typeof STAGGER_OPTION_KEYS)[number]>,
  never
> = {};
void STAGGER_KEYS_EXHAUSTIVE;

export type Stagger =
  number | StaggerOptions | ((index: number, count: number) => number);

/**
 * A tween's options (§4.3). `yoyo` and `gap` act only on a repeat, so a
 * tween's own `yoyo` or `gap` needs `iterations`, its own or from a
 * timeline's defaults. The build checks this by the keys given; this type
 * does not, for the reasons given on {@link StaggerOptions}, and as in a
 * timeline the `iterations` may come from its defaults. These are the keys
 * a timeline's defaults may hold.
 */
export type TweenOptions = {
  duration?: Timing;
  delay?: Timing;
  ease?: Ease;
  iterations?: number;
  yoyo?: boolean;
  gap?: number;
  stagger?: Stagger;
  compose?: Compose;
  fill?: Fill;
  optional?: boolean;
  /**
   * How many decimals every number the tween writes is rounded to, in CSS
   * values, attributes and strings: a whole number from 0 to 10. The
   * default is 4, as in `20.31%` and `scale: 0 1`; no `-0` and no trailing
   * zeros are written. A property's own `precision` wins. A value map's
   * number is rounded after the map runs; a text counter's is written by
   * its `format`, a shader's uniforms are not text, and a plain object's
   * number property gets the number itself.
   */
  precision?: number;
};

/**
 * The tween options, the keys a timeline's defaults take; another own
 * enumerable key there is refused (§4.3).
 */
const TWEEN_OPTION_KEYS = [
  'duration',
  'delay',
  'ease',
  'iterations',
  'yoyo',
  'gap',
  'stagger',
  'compose',
  'fill',
  'optional',
  'precision',
] as const satisfies readonly (keyof TweenOptions)[];
// As for STAGGER_OPTION_KEYS: a key missing here fails to compile.
const TWEEN_KEYS_EXHAUSTIVE: Record<
  Exclude<keyof TweenOptions, (typeof TWEEN_OPTION_KEYS)[number]>,
  never
> = {};
void TWEEN_KEYS_EXHAUSTIVE;

/** One property with its own timing and options (§4.3). */
export interface PropertyOptions {
  to?: RawValue;
  from?: RawValue;
  duration?: Timing;
  delay?: Timing;
  ease?: Ease;
  /** Makes the value discrete, switching at this eased progress. */
  switch?: number;
  /** `'srgb'` interpolates colours in sRGB instead of OKLab. */
  space?: 'oklab' | 'srgb';
  /**
   * `'straight'` interpolates a colour's coordinates and its alpha each on
   * their own, so a transparent end keeps its colour; the default
   * `'premultiplied'` weights the colour by its alpha, as CSS does.
   */
  alpha?: 'premultiplied' | 'straight';
  /**
   * With `space: 'srgb'`, `'whole'` writes a mixed colour's red, green and
   * blue as whole numbers, rounded as Chrome 115 rounds them when it parses
   * them, and its alpha with the precision; `'8-bit'` writes them so too,
   * and its alpha as a whole number of 255ths, rounded as Chrome 115 rounds
   * it; the default `'fractional'` writes all four with the precision.
   */
  channels?: 'fractional' | 'whole' | '8-bit';
  /** How a `text` counter writes its number; default `Math.round`. */
  format?: (n: number) => unknown;
  /**
   * A value map (§4.3): the track interpolates a parameter from `from` to
   * `to`, and its value is `map(parameter, index, count)`. Pure; numbers only.
   */
  map?: MapFn;
  /**
   * The unit a value map's number is written with (§4.3). Without `map`,
   * the numbers `from` and `to` are written with it, as `map: (v) => v`
   * would, under a value map's rules.
   */
  unit?: string;
  /**
   * A morph from `tempo/path` (§5.12): any two paths interpolate, on
   * `attr:d`, CSS `d`, `clip-path` and `offset-path` with `path()`, or a
   * plain object's path data.
   */
  morph?: Morph;
  /**
   * What a `to()`'s captured start stands for where it is a keyword
   * (§4.3), such as `clip-path: none` or `letter-spacing: normal`: where
   * the captured value is exactly one of these keys, the track starts from
   * the value given for it. Checked against the end at bind, on every
   * placement.
   */
  captured?: Readonly<Record<string, string | number | boolean>>;
  compose?: Compose;
  fill?: Fill;
  /**
   * How many decimals this property's numbers are written with: a whole
   * number from 0 to 10, default 4. Wins over the tween's `precision`.
   */
  precision?: number;
}

export type PropertyValue = RawValue | readonly RawValue[] | PropertyOptions;

/** The keys property options take; another own enumerable key is refused (§4.3). */
const PROPERTY_OPTION_KEYS = [
  'to',
  'from',
  'duration',
  'delay',
  'ease',
  'switch',
  'space',
  'alpha',
  'channels',
  'format',
  'map',
  'unit',
  'morph',
  'captured',
  'compose',
  'fill',
  'precision',
] as const satisfies readonly (keyof PropertyOptions)[];
// As for STAGGER_OPTION_KEYS: a key missing here fails to compile.
const PROPERTY_KEYS_EXHAUSTIVE: Record<
  Exclude<keyof PropertyOptions, (typeof PROPERTY_OPTION_KEYS)[number]>,
  never
> = {};
void PROPERTY_KEYS_EXHAUSTIVE;

/**
 * An object keyframe (§4.3): one value per property, with an optional
 * duration and ease. Arrays and property options go on the tween's own
 * properties, not here.
 */
export interface Keyframe {
  duration?: number;
  ease?: Ease;
  /**
   * This and the seven fields after it are tween options, not properties: a
   * build error in a keyframe whatever the value (§4.3). The types refuse
   * `undefined` for them only under `exactOptionalPropertyTypes`; without
   * it an optional `never` field takes `undefined`, which the build still
   * refuses.
   */
  delay?: never;
  iterations?: never;
  yoyo?: never;
  stagger?: never;
  compose?: never;
  optional?: never;
  precision?: never;
  keyframes?: never;
  [property: string]: RawValue | Ease | undefined;
}

export type TweenVars = TweenOptions & {
  keyframes?: readonly Keyframe[];
  [property: string]: unknown;
};

export type Targets = unknown;

const OPTION_KEYS = new Set([...TWEEN_OPTION_KEYS, 'keyframes']);

/** Whether `key` is a tween option, never a property (§4.3). */
export function isTweenOption(key: string): boolean {
  return OPTION_KEYS.has(key);
}

/**
 * The tween options that are also CSS properties: in an object keyframe they
 * are properties; every other tween option there is a build error (§4.3).
 */
const KEYFRAME_PROPERTIES = new Set(['fill', 'gap']);

const OPTION_HINT = (prop: string): string =>
  `fill and gap are tween options: for the ${prop} property write `;

export type TweenMode = 'to' | 'from' | 'fromTo' | 'set';

/**
 * The transform declarations `absent` takes whole, by the components each
 * one stands for (§4.3, issue 1, item 75); `rotate` is its own component.
 */
const GROUP_COMPONENTS: ReadonlyMap<string, readonly string[]> = new Map([
  ['translate', ['x', 'y', 'z']],
  ['scale', ['scaleX', 'scaleY']],
]);

export function isRelative(raw: unknown): boolean {
  return typeof raw === 'string' && /^\s*[+-]=/.test(raw);
}

/**
 * The targets argument as a list (§4.1). An array, a Proxy of one too, is
 * read by `arrayTargets` (§4.3): its `length` once, then each index once as
 * an own index and a normal get, so a Proxy cannot grow or change it
 * between reads, and the target is what its `get` trap returns (a wrapping
 * Proxy's wrapper); a hole, or an index only the prototype has, is
 * undefined, refused at bind as a missing target. A NodeList or an
 * HTMLCollection is read with a normal get, its `length` once and each
 * index once: its indexes are own data properties, and a platform
 * collection cannot answer twice. Anything else is one target. A revoked
 * Proxy, as the targets or as one of them, is a build error (§4.3), not a
 * `TypeError`, and so are an array whose `length` or index throws as it is
 * read, targets whose prototype cannot be read when they are asked
 * whether they are a NodeList, and a target, among them or alone, whose
 * prototype cannot be read when it is asked whether it is an element.
 * Each target's answer is pushed to `elements`, in the order of the list:
 * the build carries it in its tracks (`TrackSpec.element`) to bind, place
 * and writes.
 */
export function toTargetList(
  targets: Targets,
  what: string,
  elements: boolean[] = []
): unknown[] {
  // Whether a target is an element reads its prototype chain, which a
  // Proxy (or an object inheriting from one) can observe or throw from:
  // asked here, once per build (a target given twice too), and carried
  // with the build's tracks (TrackSpec.element) to bind, and in the
  // channels it binds to writes, so nothing reads the chain again, no
  // build or program sees another build's answer, and a Proxy whose
  // getPrototypeOf trap throws is a build error, not the trap's error at
  // place. The constructor is read once per build (a global accessor
  // runs once).
  let E: typeof Element | undefined;
  let readE = false;
  const asked = new Map<unknown, boolean>();
  const ask = (target: unknown, i: number): void => {
    if (!readE) {
      E = (globalThis as { Element?: typeof Element }).Element;
      readE = true;
    }
    if (
      E === undefined ||
      (typeof target !== 'object' && typeof target !== 'function') ||
      target === null
    ) {
      elements.push(false);
      return;
    }
    let answer = asked.get(target);
    if (answer === undefined) {
      try {
        answer = target instanceof E;
      } catch (cause) {
        throw buildError(`${what}: target ${i}'s prototype could not be read`, {
          cause,
        });
      }
      asked.set(target, answer);
    }
    elements.push(answer);
  };
  const list = readTargetList(targets, what, undefined, ask);
  if (list) return list;
  // One target, an iterable too, asked as a target among them is.
  ask(targets, 0);
  return [targets];
}

/**
 * The targets as a list if they are one, read as `toTargetList` reads an
 * array, a NodeList or an HTMLCollection; otherwise undefined, unread. The
 * caller can name the list and its entries in the errors (`typewriter`'s
 * spans) and check each entry as it is read, so an entry's error comes
 * before any later index is read.
 */
export function readTargetList(
  targets: Targets,
  what: string,
  // list is a plural ending in s, used as `${names.list}'` in the
  // prototype-read error ("spans' prototype"); item is its singular.
  names: { list: string; item: string } = { list: 'targets', item: 'target' },
  each?: (target: unknown, i: number) => void
): unknown[] | undefined {
  if (isRevokedProxy(targets)) {
    throw buildError(`${what}: ${names.list} is a revoked Proxy`);
  }
  const check = (target: unknown, i: number): void => {
    if (isRevokedProxy(target)) {
      throw buildError(`${what}: ${names.item} ${i} is a revoked Proxy`);
    }
    each?.(target, i);
  };
  if (Array.isArray(targets)) return arrayTargets(targets, what, names, check);
  // NodeList and HTMLCollection, recognised without reading the target (R2).
  const g = globalThis as { NodeList?: unknown; HTMLCollection?: unknown };
  let collection: boolean;
  try {
    collection =
      (typeof g.NodeList === 'function' &&
        targets instanceof (g.NodeList as typeof NodeList)) ||
      (typeof g.HTMLCollection === 'function' &&
        targets instanceof (g.HTMLCollection as typeof HTMLCollection));
  } catch (cause) {
    // instanceof reads the prototype chain: a Proxy on it (the targets or
    // one they inherit from) can throw there, revoked or by its trap, and so
    // can an engine invariant or a stubbed NodeList with no prototype.
    throw buildError(`${what}: ${names.list}' prototype could not be read`, {
      cause,
    });
  }
  // One from another realm (an iframe's document) fails instanceof, so the
  // engine's brand check tells it.
  if (!collection && typeof targets === 'object' && targets !== null) {
    collection = isCollectionOfAnyRealm(targets);
  }
  if (collection) {
    const list = targets as unknown as readonly unknown[];
    const n = arrayLength(list);
    const out: unknown[] = [];
    for (let i = 0; i < n; i++) {
      const target = list[i];
      check(target, i);
      out.push(target);
    }
    return out;
  }
  return undefined;
}

/**
 * An array of targets, a Proxy of one too, read once (§4.3): its `length`
 * once, then each index once, as an own index and then with a normal get
 * (`list[i]`), so a Proxy's `get` trap runs and the target is the object it
 * returns, as `to(list[i], …)` would target. A hole, or an index only the
 * prototype has, is undefined and not read. Each entry goes to `check` as
 * it is read. A read that throws (a Proxy's trap, an accessor index) is a
 * build error with the thrown value as its cause; `check`'s own errors pass
 * through.
 */
function arrayTargets(
  list: readonly unknown[],
  what: string,
  names: { list: string; item: string },
  check: (target: unknown, i: number) => void
): unknown[] {
  let n: number;
  try {
    n = arrayLength(list);
  } catch (cause) {
    throw buildError(`${what}: ${names.list}' length could not be read`, {
      cause,
    });
  }
  const out: unknown[] = [];
  for (let i = 0; i < n; i++) {
    let target: unknown;
    try {
      target = Object.hasOwn(list, i) ? list[i] : undefined;
    } catch (cause) {
      throw buildError(`${what}: ${names.item} ${i} could not be read`, {
        cause,
      });
    }
    check(target, i);
    out.push(target);
  }
  return out;
}

/**
 * Whether `x` is a NodeList or an HTMLCollection of any realm, told by the
 * engine's brand check: this realm's built-in `length` getter, called with
 * `x` as `this`, returns for a list of either interface from any realm
 * (the check is on the object's internal slots, not its prototype) and
 * throws for anything else. It reads no property of `x` and runs none of
 * its code: a Proxy is refused without a trap running, and a prototype or
 * `Symbol.toStringTag` that only looks like a list's is not asked, so it
 * cannot be spoofed. The getters are the ones captured when this module
 * was evaluated (`COLLECTION_LENGTH_GETTERS`); without one, only
 * instanceof tells a list. An object's brand is fixed when it is made, so
 * the answer for an object is kept.
 */
function isCollectionOfAnyRealm(x: object): boolean {
  let answer = apply(weakGet, brandAnswers, [x]) as boolean | undefined;
  if (answer === undefined) {
    answer = false;
    for (let i = 0; i < COLLECTION_LENGTH_GETTERS.length; i++) {
      try {
        apply(
          COLLECTION_LENGTH_GETTERS[i] as (this: unknown) => unknown,
          x,
          []
        );
        answer = true;
        break;
      } catch {
        // Not of this interface.
      }
    }
    apply(weakSet, brandAnswers, [x, answer]);
  }
  return answer;
}

const brandAnswers = new WeakMap<object, boolean>();
/**
 * `WeakMap.prototype.get` and `set` at load, so a replacement after load is
 * never given a target (the cache would otherwise decide for the getters).
 */
const weakGet = WeakMap.prototype.get;
const weakSet = WeakMap.prototype.set;

/**
 * This realm's built-in `length` getter of `NodeList` or `HTMLCollection`,
 * read once, when this module is evaluated, or undefined where there is
 * none or it is written in JS (happy-dom, jsdom, a polyfill), which could
 * read the targets it is called on. Built in is told from its source text,
 * by the `Function.prototype.toString` of that moment; a bound function or
 * a Proxy also prints `[native code]`, but with no name. tempo trusts the
 * intrinsics it sees at load: a page that replaces them before tempo is
 * loaded is attacking itself. A replacement after load, of the global, of
 * `length` or of `Function.prototype.toString`, is never asked or called
 * here; readTargetList's instanceof is against the globals at each build.
 */
function nativeLengthGetter(
  name: 'NodeList' | 'HTMLCollection'
): ((this: unknown) => unknown) | undefined {
  try {
    const C = (globalThis as Record<string, unknown>)[name];
    if (typeof C !== 'function') return undefined;
    const proto: unknown = (C as { prototype?: unknown }).prototype;
    if (typeof proto !== 'object' || proto === null) return undefined;
    const get = Object.getOwnPropertyDescriptor(proto, 'length')?.get;
    if (get === undefined) return undefined;
    const source = Function.prototype.toString.call(get);
    return NATIVE_LENGTH_GETTER.test(source)
      ? (get as (this: unknown) => unknown)
      : undefined;
  } catch {
    return undefined;
  }
}

const NATIVE_LENGTH_GETTER =
  /^function (get )?length\(\) \{\s*\[native code\]\s*\}$/;

/**
 * `Reflect.apply` at load: a replacement is never given a target. Together
 * with the getters and the cache's methods, nothing the brand check calls
 * is looked up when a build runs.
 */
const apply = Reflect.apply;

/** The built-in getters, captured once at load (`nativeLengthGetter`). */
const COLLECTION_LENGTH_GETTERS: readonly ((this: unknown) => unknown)[] = (
  ['NodeList', 'HTMLCollection'] as const
)
  .map(nativeLengthGetter)
  .filter((get) => get !== undefined);

/**
 * An option's value, or `fallback` when it is unset. Only `undefined` (or a
 * missing key) is unset: `null` is a value, which the option's check refuses
 * (§4.3, R3), where `??` would take it as unset.
 */
function unset<T, F>(v: T | undefined, fallback: F): T | F {
  return v === undefined ? fallback : v;
}

function timingAt(
  t: Timing | undefined,
  i: number,
  n: number,
  what: string
): number | undefined {
  if (t === undefined) return undefined;
  const v = typeof t === 'function' ? t(i, n) : t;
  return checkTime(v, what);
}

/**
 * Property options are a plain object: of prototype `Object.prototype`, of
 * any realm, or none. Another object (a `Date`, a `Number`, one of a deeper
 * prototype chain) is a literal of the wrong type (§4.3).
 */
function isPropertyOptions(v: unknown): v is PropertyOptions {
  return isPlainObject(v);
}

/**
 * Each own enumerable key of `o` read at most once, when it is first asked
 * for, and every later ask answered from that read (§4.3). The value comes
 * from the descriptor that shows the key own and enumerable
 * (`enumerableDescribed`: a getter called once, a Proxy's `get` trap not
 * run), as `ownReader` reads, so it is never the prototype's: not for a key an
 * earlier getter deleted, which is undefined, nor where a Proxy deletes the
 * key as it gives its descriptor (#1). No `o` answers undefined.
 */
function readOnce(o: object | undefined): (key: string) => unknown {
  const read = new Map<string, unknown>();
  return (key) => {
    if (o === undefined) return undefined;
    if (!read.has(key)) {
      // The descriptor asked, then the cache's set looked up, then a getter
      // called, in that order, as before the shared helper (Sol).
      const d = Object.getOwnPropertyDescriptor(o, key);
      read.set(key, enumerableDescribed(o, d));
    }
    return read.get(key);
  };
}

function checkFill(fill: unknown, what: string): Fill {
  if (fill === undefined) return 'auto';
  if (
    !['auto', 'forwards', 'backwards', 'both', 'none'].includes(fill as string)
  ) {
    // fill is also a CSS and SVG property; say how to animate it.
    throw buildError(
      `${what}: unknown fill ${shown(fill)}` +
        (typeof fill === 'string'
          ? `; ${OPTION_HINT('fill')}attr:fill, or a --custom property the stylesheet reads`
          : '')
    );
  }
  return fill as Fill;
}

function checkCompose(c: unknown, what: string): Compose {
  if (c === undefined) return 'replace';
  if (c !== 'replace' && c !== 'add') {
    throw buildError(`${what}: unknown compose ${shown(c)}`);
  }
  return c;
}

/** Whether a start is captured: not authored, or relative (§5.4.3). */
export function startIsCaptured(start: EndSpec, compose: Compose): boolean {
  if (compose === 'add') return false;
  return (
    start.kind === 'capture' || (start.kind === 'raw' && isRelative(start.raw))
  );
}

/**
 * Build-time checks of a track's fill and compose (§5.1, §4.3), run once per
 * property and keyframe segment, whatever the targets: none of them depends
 * on the target. `chainCaptured`: a chained relative start known now to be
 * captured. A default fill's backward part acts only where `'auto'` fills
 * backwards, so it refuses no start (§4.3).
 */
function checkSpec(
  spec: Pick<
    TrackSpec,
    'start' | 'end' | 'chained' | 'compose' | 'fill' | 'defaultFill'
  >,
  what: string,
  chainCaptured: boolean
): void {
  const relative =
    (spec.start.kind === 'raw' && isRelative(spec.start.raw)) ||
    (spec.end.kind === 'raw' && isRelative(spec.end.raw));
  if (spec.compose === 'add' && relative) {
    throw buildError(
      `${what}: '+=' and '-=' values are not allowed on compose: 'add' tracks`
    );
  }
  const bwd =
    (spec.fill === 'backwards' || spec.fill === 'both') && !spec.defaultFill;
  const captured = spec.chained
    ? chainCaptured
    : startIsCaptured(spec.start, spec.compose);
  if (bwd && captured) {
    throw buildError(
      `${what}: fill: '${spec.fill}' needs an authored start; a captured start never fills backwards`
    );
  }
  if (bwd && spec.start.kind === 'none') {
    throw buildError(
      `${what}: fill: '${spec.fill}' on a set, which has no start value`
    );
  }
}

/** Whether a segment has a literal relative end (`'+='` or `'-='`). */
function hasRelative(seg: Pick<TrackSpec, 'start' | 'end'>): boolean {
  return (
    (seg.start.kind === 'raw' && isRelative(seg.start.raw)) ||
    (seg.end.kind === 'raw' && isRelative(seg.end.raw))
  );
}

/** A segment's ends, which do not depend on the target or the timing. */
interface SegmentShape {
  start: EndSpec;
  /** The start is the previous segment's end (array keyframes). */
  chained?: true;
  /** A later array keyframe follows. */
  chainNext?: true;
  /** A chained start that is captured: the chain of relative values goes back to a relative first keyframe. */
  chainCaptured?: true;
  end: EndSpec;
}

interface Segment extends SegmentShape {
  s: number;
  e: number;
  ease: EaseFn;
}

/** The longest grid array an error shows entry by entry. */
const GRID_SHOWN = 8;

/**
 * A stagger's options (§4.3, §4.5), checked whatever the number of targets,
 * so an invalid one is refused with none, and with `from: 'random'`. Its
 * keys are checked where it is copied, before any value is read
 * (`ownOptions` in `checkTweenOptions`), so `o` is that copy, or a number's
 * `{ each }`. Gives the `grid` checked, as a pair of numbers, for the copy
 * to hold in place of the caller's array.
 */
function checkStagger(
  o: StaggerOptions,
  what = 'stagger'
): readonly [rows: number, cols: number] | undefined {
  if (o.each !== undefined) checkTime(o.each, `${what}: each`);
  if (o.amount !== undefined) checkTime(o.amount, `${what}: amount`);
  if (o.ease !== undefined) resolveEase(o.ease, what);
  if (
    o.seed !== undefined &&
    (typeof o.seed !== 'number' || !Number.isFinite(o.seed))
  ) {
    throw buildError(
      `${what}: seed must be a finite number, got ${shown(o.seed)}`
    );
  }
  const from: unknown = unset(o.from, 'start');
  if (from === 'random') {
    if (o.seed === undefined) {
      throw buildError(`${what}: from: 'random' needs a seed`);
    }
  } else if (typeof from === 'number') {
    if (!Number.isInteger(from) || from < 0) {
      throw buildError(`${what}: from must be a target index, got ${from}`);
    }
  } else if (
    typeof from !== 'string' ||
    !['start', 'center', 'end', 'edges'].includes(from)
  ) {
    throw buildError(`${what}: unknown from ${shown(from)}`);
  }
  if (o.axis !== undefined && o.axis !== 'x' && o.axis !== 'y') {
    throw buildError(`${what}: unknown axis ${shown(o.axis)}`);
  }
  let grid: readonly [number, number] | undefined;
  if (o.grid !== undefined) {
    const g: unknown = o.grid;
    const whole = (v: unknown) => Number.isInteger(v) && (v as number) >= 1;
    // Its length read once and each entry once, as an own index (ownIndex:
    // a hole, or an index the prototype supplies, is undefined), so a Proxy
    // or a getter cannot answer the check and the layout differently.
    // A long array's entries are not read to show it: its length is (Sol).
    const n = isArray(g) ? arrayLength(g) : -1;
    const entries =
      n === -1 || n > GRID_SHOWN
        ? []
        : ownEntries(g as unknown[], undefined, n);
    const [rows, cols] = entries;
    if (n !== 2 || !whole(rows) || !whole(cols)) {
      const got =
        n === -1
          ? shown(g)
          : n > GRID_SHOWN
            ? `an array of length ${n}`
            : `[${entries.map(shown).join(', ')}]`;
      throw buildError(
        `${what}: grid must be [rows, cols] of whole numbers >= 1, got ${got}`
      );
    }
    grid = [rows as number, cols as number];
  }
  checkIterations(unset(o.iterations, 1), what);
  checkFlag(o.yoyo, `${what}: yoyo`);
  checkTime(unset(o.gap, 0), `${what}: gap`);
  // An option that can have no effect is refused (§4.3), by the keys given,
  // not by another option's value, so a computed from or iterations builds
  // with any value: distances() reads axis only on a grid and seed only for
  // from: 'random'; staggerOffsets() takes amount over each, and with
  // neither gives every target offset 0, whatever from, grid and ease say;
  // yoyo and gap act only on a repeat.
  if (o.each !== undefined && o.amount !== undefined) {
    throw buildError(`${what}: give each or amount, not both`);
  }
  if (o.axis !== undefined && o.grid === undefined) {
    throw buildError(`${what}: axis needs grid`);
  }
  if (o.seed !== undefined && o.from === undefined) {
    throw buildError(`${what}: seed needs from`);
  }
  for (const key of ['yoyo', 'gap'] as const) {
    if (o[key] !== undefined && o.iterations === undefined) {
      throw buildError(`${what}: ${key} needs the stagger's iterations`);
    }
  }
  // axis without grid and seed without from are refused above, so axis and
  // seed need each or amount through grid and from.
  if (o.each === undefined && o.amount === undefined) {
    for (const key of ['from', 'grid', 'ease'] as const) {
      if (o[key] !== undefined) {
        throw buildError(`${what}: ${key} needs each or amount`);
      }
    }
  }
  return grid;
}

/**
 * A `precision` (§4.3): a whole number of decimals from 0 to
 * `MAX_PRECISION`, or undefined for the default; the default itself is
 * kept as undefined, so values written with it carry none.
 */
function checkPrecision(v: unknown, what: string): number | undefined {
  if (v === undefined) return undefined;
  if (
    typeof v !== 'number' ||
    !Number.isInteger(v) ||
    v < 0 ||
    v > MAX_PRECISION
  ) {
    throw buildError(
      `${what}: precision must be a whole number from 0 to ${MAX_PRECISION}, got ${shown(v)}`
    );
  }
  return v === DEFAULT_PRECISION ? undefined : v;
}

/** Iterations are a number > 0, `Infinity` for endless (§4.3). */
function checkIterations(v: unknown, what: string): number {
  if (typeof v !== 'number' || !(v > 0)) {
    throw buildError(
      `${what}: iterations must be a number > 0, got ${shown(v)}`
    );
  }
  return v;
}

/** The stagger distance of every target (§4.5), of checked options. */
function distances(n: number, o: StaggerOptions): number[] {
  const from = unset(o.from, 'start');
  if (from === 'random') {
    // The seeded hash in sequence: hash(seed, 0), hash(seed, 1), …
    const seed = o.seed!;
    let k = 0;
    const rand = () => hash(seed, k++);
    const perm = Array.from({ length: n }, (_, i) => i);
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [perm[i], perm[j]] = [perm[j]!, perm[i]!];
    }
    const pos: number[] = [];
    perm.forEach((target, position) => (pos[target] = position));
    return pos;
  }
  if (o.grid !== undefined) {
    const [r, c] = o.grid;
    const cell = (i: number): [number, number] => [Math.floor(i / c), i % c];
    let origin: [number, number];
    if (from === 'start') origin = [0, 0];
    else if (from === 'end') origin = [r - 1, c - 1];
    else if (from === 'center') origin = [(r - 1) / 2, (c - 1) / 2];
    else if (typeof from === 'number') origin = cell(from);
    else origin = [0, 0];
    return Array.from({ length: n }, (_, i) => {
      const [row, col] = cell(i);
      if (from === 'edges') {
        if (o.axis === 'x') return Math.min(col, c - 1 - col);
        if (o.axis === 'y') return Math.min(row, r - 1 - row);
        return Math.min(row, r - 1 - row, col, c - 1 - col);
      }
      const dy = row - origin[0];
      const dx = col - origin[1];
      if (o.axis === 'x') return Math.abs(dx);
      if (o.axis === 'y') return Math.abs(dy);
      return Math.hypot(dx, dy);
    });
  }
  const mid = (n - 1) / 2;
  return Array.from({ length: n }, (_, i) => {
    if (from === 'start') return i;
    if (from === 'end') return n - 1 - i;
    if (from === 'center') return Math.abs(i - mid);
    if (from === 'edges') return mid - Math.abs(i - mid);
    return Math.abs(i - (from as number));
  });
}

/**
 * The start offset of every target, from the first target at 0 (§4.5). The
 * options' values are checked first, with no targets too; their keys are
 * the caller's to check (`checkTweenOptions` copies them with `ownOptions`).
 */
export function staggerOffsets(
  n: number,
  stagger: Stagger | undefined,
  what = 'stagger'
): number[] {
  if (stagger === undefined) return new Array<number>(n).fill(0);
  if (typeof stagger === 'function') {
    return Array.from({ length: n }, (_, i) => checkTime(stagger(i, n), what));
  }
  const o: StaggerOptions =
    typeof stagger === 'number' ? { each: stagger } : stagger;
  checkStagger(o);
  if (n === 0) return [];
  const d = distances(n, o);
  const min = Math.min(...d);
  const max = Math.max(...d);
  const span = max - min;
  if (o.ease !== undefined) {
    const ease = resolveEase(o.ease, 'stagger');
    const amount = o.amount ?? (o.each ?? 0) * span;
    return d.map((di) => (span === 0 ? 0 : amount * ease((di - min) / span)));
  }
  const each =
    o.amount !== undefined ? (span === 0 ? 0 : o.amount / span) : (o.each ?? 0);
  return d.map((di) => each * (di - min));
}

interface Defaults {
  duration?: Timing;
  ease?: Ease;
  [key: string]: unknown;
}

/** A tween's options, checked (§4.3). */
interface CheckedOptions {
  ease: Ease | undefined;
  compose: Compose;
  fill: Fill;
  optional: boolean;
  /** Undefined for the default (`DEFAULT_PRECISION`). */
  precision: number | undefined;
  iterations: number;
  yoyo: boolean;
  gap: number;
  stagger: Stagger | undefined;
  duration: Timing | undefined;
  delay: Timing | undefined;
}

const DEFAULTS = 'timeline defaults';
/** How an error names an option that came from a timeline's defaults (§4.3). */
export const FROM_DEFAULTS = 'from the timeline defaults';
const DEFAULTS_HOLD =
  'defaults hold tween options, not properties or keyframes';

/**
 * A tween's options (§4.3), read through `get`, checked whatever the
 * targets. The ease is resolved without the end check, so an invalid one is
 * refused even where every property and keyframe gives its own; the
 * defaults' ease serves only tracks, so it is end-checked here (§5.3.5).
 */
function checkTweenOptions(
  get: (key: string) => unknown,
  what: string
): CheckedOptions {
  const ease = get('ease') as Ease | undefined;
  if (ease !== undefined) resolveEase(ease, what, what === DEFAULTS);
  const timing = (key: 'duration' | 'delay'): Timing | undefined => {
    const t = get(key);
    if (t !== undefined && !isFunction(t)) {
      checkTime(t, `${what}: ${key}`);
    }
    return t as Timing | undefined;
  };
  const rawGap = unset(get('gap'), 0);
  // gap is also a CSS property; say how to animate it.
  if (typeof rawGap === 'string')
    throw buildError(
      `${what}: gap must be a finite number >= 0, got ${shown(rawGap)}; ${OPTION_HINT('gap')}rowGap and columnGap`
    );
  // A tween's stagger errors say "stagger: …"; the defaults' are named so.
  const staggerWhat = what === DEFAULTS ? `${DEFAULTS}: stagger` : 'stagger';
  // Stagger options are read from own enumerable keys, as the vars are,
  // the keys checked before any value is read.
  // Classified once, so an object (a Proxy) whose prototype reads one way
  // and then another can't skip the copy: what isn't a number, a function
  // or undefined is copied and checked, or refused (Sol).
  const rawStagger = get('stagger');
  let stagger: Stagger | undefined;
  if (typeof rawStagger === 'number') {
    stagger = rawStagger;
    checkStagger({ each: rawStagger }, staggerWhat);
  } else if (rawStagger === undefined || isFunction(rawStagger)) {
    stagger = rawStagger as Stagger | undefined;
  } else if (isPropertyOptions(rawStagger)) {
    // Stagger options are a plain object, as property options are.
    const copy = ownOptions(staggerWhat, rawStagger, STAGGER_OPTION_KEYS);
    const grid = checkStagger(copy as StaggerOptions, staggerWhat);
    // The copy holds the grid checked, so staggerOffsets() lays out these
    // numbers and never reads the caller's array again (#1).
    if (grid !== undefined) copy.grid = grid;
    stagger = copy as Stagger;
  } else {
    throw buildError(
      `${what}: stagger must be a number, a function or stagger options, got ${shown(rawStagger)}`
    );
  }
  return {
    ease,
    compose: checkCompose(get('compose'), what),
    fill: checkFill(get('fill'), what),
    optional: checkFlag(get('optional'), `${what}: optional`),
    precision: checkPrecision(get('precision'), what),
    iterations: checkIterations(unset(get('iterations'), 1), what),
    yoyo: checkFlag(get('yoyo'), `${what}: yoyo`),
    gap: checkTime(rawGap, `${what}: gap`),
    stagger,
    duration: timing('duration'),
    delay: timing('delay'),
  };
}

/**
 * A timeline's defaults (§4.3): a plain object, of prototype
 * `Object.prototype` (of any realm) or none, as property options are, read
 * from its own enumerable keys into a copy of no prototype, which stays
 * one; another prototype, a deeper chain of none too, is refused, not read
 * around. Its keys are the tween options: `keyframes`, which a tween never
 * reads from its defaults, a property name or any other key is refused,
 * whatever its value. Its options are checked when the timeline is made,
 * by a tween's rules, whether or not a tween ever falls back to them.
 */
export function checkDefaults(defaults: unknown): Defaults {
  if (defaults === undefined) return Object.create(null) as Defaults;
  const got = notPlain(defaults);
  if (got !== undefined) {
    throw buildError(`timeline: defaults must be a plain object, got ${got}`);
  }
  // The own enumerable keys are checked before any value is read, so a
  // getter on an unknown key never runs (ownCopy).
  const d = ownCopy(defaults, (keys) => {
    // A tween reads keyframes from its own vars only, so a default one
    // would be ignored; refused whatever its value.
    if (keys.includes('keyframes')) {
      throw buildError(
        `${DEFAULTS}: keyframes is not a default; ${DEFAULTS_HOLD}; give keyframes on the tween`
      );
    }
    checkKeyList(DEFAULTS, keys, TWEEN_OPTION_KEYS, `; ${DEFAULTS_HOLD}`);
  }) as Defaults;
  const { stagger } = checkTweenOptions((key) => d[key], DEFAULTS);
  // Stagger options are kept as the copy checked here, so a tween copies
  // that and no getter of the caller's runs again.
  if (Object.hasOwn(d, 'stagger')) d.stagger = stagger;
  return d;
}

/**
 * A property's value, classified once, in `planProperty` (§4.3): array
 * keyframes, property options as their checked copy, or a value (a
 * primitive or a function; undefined is refused whatever the targets, one of
 * the wrong type for each target).
 * Every later step tests this, never the caller's object (apart from a
 * revocation check on array keyframes, which runs no trap), so one (a
 * Proxy) whose prototype reads one way and then another can't skip the
 * copy.
 */
type PropertyInput =
  | { kind: 'keyframes'; array: readonly unknown[] }
  | { kind: 'options'; po: PropertyOptions }
  | { kind: 'value'; value: unknown };

/** A property's options, checked once for every target (§4.3). */
interface PropertyPlan {
  prop: string;
  po: PropertyOptions | undefined;
  compose: Compose;
  /** The compose is a default 'add', decided again at bind (§4.3). */
  composeDefault: boolean;
  fill: Fill;
  /** The fill is a timeline default with a backward part (§4.3). */
  defaultFill: boolean;
  switchAt: number | undefined;
  /** The property's own precision, checked; undefined if not given. */
  precision: number | undefined;
  /** The property gave its own precision, the default's value too. */
  ownPrecision: boolean;
  unit: string | undefined;
  /** A morph (§5.12), from the options' `morph()`. */
  morph: MorphSpec | undefined;
  /** A captured keyword's stand-ins (§4.3), checked. */
  captured: CapturedKeywords | undefined;
  ease: EaseFn;
  /** The ease's spring duration, read once and checked (§5.3.5). */
  springDuration: number | undefined;
  /** The segments' ends. */
  shapes: SegmentShape[];
}

/**
 * Lowers a tween to tracks (§4.5): per target, its properties together,
 * repeated by the stagger's iterations and shifted by its offset; the group
 * repeated by the tween's iterations and shifted by its delay. The tween's,
 * properties', keyframes' and stagger's options are checked first, once,
 * so with no targets too.
 */
export function lowerTween(
  mode: TweenMode,
  targets: Targets,
  vars: TweenVars,
  fromVars: Record<string, unknown> | undefined,
  defaults?: TweenOptions
): Node {
  const what = mode === 'fromTo' ? 'fromTo' : mode;
  if (mode === 'fromTo') checkObject(fromVars, 'fromTo: fromVars');
  checkObject(vars, `${what}: vars`);
  // Each target's answer to whether it is an element, asked once by this
  // build and carried in its tracks (§4.3).
  const elements: boolean[] = [];
  const list = toTargetList(targets, what, elements);
  const n = list.length;
  // Options are own keys; an own key that is undefined is unset too, so the
  // default fills it. Each is read from the descriptor that shows it own
  // and enumerable (readOnce), never the prototype's, even where a Proxy
  // deletes the key as it gives its descriptor (#1).
  const own = readOnce(vars);
  // Each option is read once, and whether the tween gave it is kept, so
  // the decisions below go by the values checked, not by a second read of
  // a getter (§4.3).
  const read = new Map<string, unknown>();
  const given = new Set<string>();
  // A default applies only where it can act (§4.3): a set takes no
  // duration and never calls its ease, so it reads neither default.
  const opt = (key: string): unknown => {
    if (read.has(key)) return read.get(key);
    const v = own(key);
    if (v !== undefined) given.add(key);
    const value = unset(
      v,
      mode === 'set' && (key === 'duration' || key === 'ease')
        ? undefined
        : ownValue(defaults, key)
    );
    read.set(key, value);
    return value;
  };
  // duration is read first, as before the options are checked, and its
  // value is the one checked there (§4.3).
  opt('duration');
  const o = checkTweenOptions(opt, what);
  const ownDuration = given.has('duration') ? o.duration : undefined;
  // A tween's own yoyo and gap act only on a repeat (§4.3): refused by the
  // keys given, so a computed iterations builds with any value, and an
  // iterations from the defaults counts (where it is applied, below). A
  // default yoyo or gap with no iterations anywhere is taken and does
  // nothing: a default applies only where it can act.
  const refuseOwnYoyoGap = (): void => {
    for (const key of ['yoyo', 'gap'] as const) {
      if (given.has(key)) {
        throw buildError(`${what}: ${key} needs iterations`);
      }
    }
  };
  if (opt('iterations') === undefined) refuseOwnYoyoGap();
  // A set is zero-length and calls no ease, so its own duration and ease
  // could not act (§4.3).
  if (mode === 'set')
    refuseSetTiming(given.has('duration'), given.has('ease'), what);
  const tweenEase = o.ease;
  // Each ease's springDuration read once per tween and checked (§5.3.5),
  // named for where the ease that first reads it was given: a property or
  // keyframe, or, for undefined, the tween's ease, its own or the timeline
  // defaults'.
  const tweenEaseWhere = given.has('ease') ? what : DEFAULTS;
  const springs = new Map<EaseFn, number | undefined>();
  const springOf: SpringOf = (ease, where) => {
    if (!springs.has(ease)) {
      springs.set(ease, springDurationOf(ease, where ?? tweenEaseWhere));
    }
    return springs.get(ease);
  };
  // A default fill with a backward part acts backwards only where 'auto'
  // would (§4.3); the tracks that take it carry the mark to bind.
  const defaultFill =
    !given.has('fill') && (o.fill === 'both' || o.fill === 'backwards');
  // An object keyframe segment's fill, own or default: only its forward part
  // after the property's first segment (§4.5).
  const kfFill = (first: boolean): Fill => keyframeFill(o.fill, first);
  // A default compose: 'add' falls back to 'replace' where addition cannot
  // apply (§4.3): at build on a literal relative end, at bind on the rest
  // (the tracks that keep it carry the mark).
  const composeDefault = !given.has('compose') && o.compose === 'add';
  const kfCompose = (seg: Pick<TrackSpec, 'start' | 'end'>): Compose =>
    composeDefault && hasRelative(seg) ? 'replace' : o.compose;
  const rawKeyframes = own('keyframes');
  if (rawKeyframes !== undefined && !isArray(rawKeyframes)) {
    throw buildError(`${what}: keyframes must be an array`);
  }
  if (mode === 'set' && rawKeyframes !== undefined)
    throw buildError('set: keyframes are not allowed');

  const props = Object.keys(vars).filter((k) => !OPTION_KEYS.has(k));
  // A set's translate or scale beside one of its own components: absent on
  // it is refused at bind (§4.3, issue 1, item 75), which the track marks.
  const withComponents = new Set(
    mode === 'set'
      ? props.filter((p) =>
          GROUP_COMPONENTS.get(p)?.some((c) => props.includes(c))
        )
      : []
  );
  // The from values' keys, read once; their values are read only once the
  // keys are checked, each at most once (fromValue below). With keyframes
  // they are read after the keyframes are resolved, as before, so a
  // keyframe getter that changes them is seen (Opus).
  const readFromKeys = () => (fromVars ? Object.keys(fromVars) : []);
  let fromKeys = rawKeyframes === undefined ? readFromKeys() : [];
  if (rawKeyframes === undefined) {
    for (const k of fromKeys) {
      if (!props.includes(k)) {
        throw buildError(
          `fromTo: property ${k} has a from value but no to value`
        );
      }
    }
  }
  if (props.length === 0 && rawKeyframes === undefined) {
    throw buildError(`${what}: no properties to animate`);
  }

  // Keyframe options, and their durations where the tween's is a number.
  const resolved =
    rawKeyframes &&
    resolveKeyframes(
      rawKeyframes,
      tweenEase,
      !given.has('ease'),
      // With no targets a function duration is not given (§4.5), so it
      // sets no budget a default spring gives way to.
      given.has('duration') && !(n === 0 && typeof o.duration === 'function'),
      springOf,
      what
    );
  // With keyframes, a from value is the first start of a property a keyframe
  // or the tween animates; any other is refused by its key before any from
  // value is read (§4.3). A keyframe's duration and ease are not properties.
  if (resolved) {
    fromKeys = readFromKeys();
    for (const k of fromKeys) {
      if (props.includes(k)) continue;
      if (
        k !== 'duration' &&
        k !== 'ease' &&
        resolved.some(({ kf }) => isOwnKey(kf, k))
      ) {
        continue;
      }
      const which =
        props.length > 0 ? 'no property or keyframe' : 'no keyframe';
      throw buildError(`fromTo: from has ${k}, which ${which} animates`);
    }
    // Keyframes that set no property animate nothing, as vars with none do.
    const sets = ({ kf }: ResolvedKeyframe): boolean =>
      Object.keys(kf).some((k) => k !== 'duration' && k !== 'ease');
    if (props.length === 0 && !resolved.some(sets)) {
      throw buildError(
        `${what}: no properties to animate; the keyframes set none`
      );
    }
  }
  // Every from key now has a to value or a keyframe. Each from value is read
  // once, when it is first needed, so the checks before it come first as
  // they did, and every later read, per property, per target and with
  // keyframes, is of that first read (§4.3).
  const fromValue = readOnce(fromVars);
  const durationIsFn = typeof o.duration === 'function';
  const fixedDuration = durationIsFn ? 0 : unset(o.duration as number, 500);
  // An error names where a timing came from: the tween, the timeline's
  // defaults or the built-in duration (§4.3).
  const timingWhat = (key: 'duration' | 'delay'): string =>
    given.has(key) ? `${what}: ${key}` : `${what}: ${key} ${FROM_DEFAULTS}`;
  const durationOrigin: DurationOrigin = given.has('duration')
    ? 'own'
    : o.duration !== undefined
      ? 'defaults'
      : 'built-in';
  const fixedLayout =
    resolved && !durationIsFn
      ? keyframeDurations(
          resolved,
          fixedDuration,
          ownDuration === undefined ? undefined : fixedDuration,
          durationOrigin,
          what
        )
      : undefined;
  // The keyframes' fill and compose, once: their segments' ends do not
  // depend on the target or the durations.
  if (resolved) {
    emitKeyframes(
      resolved,
      resolved.map(() => 0),
      fromValue,
      (prop, seg, first) =>
        checkSpec(
          {
            ...seg,
            compose: kfCompose(seg),
            fill: kfFill(first),
            ...(defaultFill && { defaultFill: true }),
          },
          `${what} ${prop}`,
          false
        )
    );
  }

  const plans = props.map((prop) =>
    planProperty(
      mode,
      prop,
      own,
      o,
      fromValue,
      ownDuration,
      !given.has('ease'),
      defaultFill,
      composeDefault,
      resolved?.map(({ kf }) => kf),
      springOf,
      n === 0,
      what
    )
  );
  // Every value that does not depend on the target, checked once, after the
  // last read of the caller's objects and before any timing function runs
  // (§4.3), so the answer does not depend on the number of targets.
  checkValues(resolved, plans, fromValue, mode, what);
  // A tween's own ease is a track's ease, end-checked where every property
  // and keyframe gives its own too (§5.3.5); one a track takes was checked
  // there, naming it. A set calls no ease.
  if (given.has('ease') && mode !== 'set') resolveEase(tweenEase, what, true);

  // With no targets, one target's offset (§4.5); a function stagger is not
  // called, and its offset is 0.
  const offsets =
    n === 0 && typeof o.stagger === 'function'
      ? [0]
      : staggerOffsets(
          Math.max(n, 1),
          o.stagger,
          given.has('stagger') ? 'stagger' : `stagger ${FROM_DEFAULTS}`
        );
  // A repeat of an endless animation, or of a zero-length one with no gap,
  // is a build error (repeatNode). A default iterations, the defaults'
  // stagger's too, cannot act there, so it is not applied (§4.3); an own
  // one is still refused.
  const repeatable = (node: Node, gap: number): boolean =>
    node.d !== Infinity && node.d + gap > 0;
  const defaultStagger = !given.has('stagger');
  const defaultIterations = !given.has('iterations');
  const staggerOpts = typeof o.stagger === 'object' ? o.stagger : undefined;
  const sIter = unset(staggerOpts?.iterations, 1);
  // Checked with the stagger's other options (checkStagger).
  const sYoyo = staggerOpts?.yoyo === true;
  const sGap = unset(staggerOpts?.gap, 0);

  const delayIsFn = typeof o.delay === 'function';
  const groupDelay = delayIsFn
    ? 0
    : (timingAt(o.delay, 0, n, timingWhat('delay')) ?? 0);

  // Target i of count's timing, used for each target and, with no targets,
  // as count 0 (below), where no timing function is called (§4.5): a
  // function duration counts as not given, so the next number applies (the
  // defaults', then 500), and a function delay is 0. A function is told by
  // typeof, as timingAt tells it, so one a getter revoked after its check
  // is not called either.
  const timing = (
    t: Timing | undefined,
    i: number,
    count: number,
    where: string
  ): number | undefined =>
    count === 0 && typeof t === 'function'
      ? undefined
      : timingAt(t, i, count, where);
  const defaultDuration = ownValue(defaults, 'duration');
  const fallbackDuration =
    mode !== 'set' && typeof defaultDuration === 'number'
      ? defaultDuration
      : 500;
  const tweenDurationAt = (i: number, count: number): number =>
    durationIsFn
      ? (timing(o.duration, i, count, timingWhat('duration')) ??
        fallbackDuration)
      : fixedDuration;
  // With no targets a function duration is not given, so it sets no budget
  // the keyframe durations must add up to, and keyframes without one take
  // what the fallback leaves, 0 at least.
  const layoutFor = (tweenDuration: number, count: number): number[] =>
    fixedLayout ??
    keyframeDurations(
      resolved!,
      tweenDuration,
      ownDuration === undefined || count === 0 ? undefined : tweenDuration,
      durationOrigin,
      what,
      count === 0
    );
  const propertyTiming = (
    plan: PropertyPlan,
    i: number,
    count: number,
    tweenDuration: number
  ): { dur: number; delay: number } => {
    const { prop, po, springDuration } = plan;
    let dur =
      springDuration ??
      timing(po?.duration, i, count, `${what} ${prop}: duration`) ??
      tweenDuration;
    if (mode === 'set') dur = 0;
    const delay = timing(po?.delay, i, count, `${what} ${prop}: delay`) ?? 0;
    return { dur, delay };
  };
  const shifts: number[] = [];
  // A target's node, repeated by the stagger and shifted by its offset and
  // a function delay.
  const place = (
    node: Node,
    i: number,
    count: number,
    offset: number
  ): Node => {
    if (sIter !== 1 && (!defaultStagger || repeatable(node, sGap))) {
      node = repeatNode(node, sIter, sYoyo, sGap, 'stagger');
    }
    const shift =
      offset +
      (delayIsFn ? (timing(o.delay, i, count, timingWhat('delay')) ?? 0) : 0);
    if (shift !== 0) node = atNode(shift, node);
    shifts.push(shift);
    return node;
  };
  const perTarget: Node[] = list.map((target, i) => {
    const element = elements[i]!;
    const tweenDuration = tweenDurationAt(i, n);
    const tracks: Node[] = [];
    // A property's own precision wins, the default included; else the
    // tween's, its own or the defaults' (§4.3).
    const precisionOf = (plan: PropertyPlan | undefined): number | undefined =>
      plan?.ownPrecision ? plan.precision : o.precision;
    const makeSpec = (
      prop: string,
      seg: Segment,
      plan: PropertyPlan | undefined,
      fill: Fill = o.fill,
      chainEnds?: readonly EndSpec[]
    ): TrackSpec => {
      const po = plan?.po;
      const compose = plan ? plan.compose : kfCompose(seg);
      const spec: TrackSpec = {
        target,
        element,
        index: i,
        count: n,
        prop,
        start: seg.start,
        ...(seg.chained && { chained: true }),
        ...(seg.chainNext && { chainNext: true }),
        end: seg.end,
        ease: seg.ease,
        compose,
        ...(composeDefault &&
          compose === 'add' &&
          (plan === undefined || plan.composeDefault) && {
            composeDefault: true,
          }),
        ...(chainEnds && { chainEnds }),
        fill: plan ? plan.fill : fill,
        ...((plan ? plan.defaultFill : defaultFill) && { defaultFill: true }),
        optional: o.optional,
        ...(plan?.switchAt !== undefined && { switchAt: plan.switchAt }),
        ...(precisionOf(plan) !== undefined && {
          precision: precisionOf(plan),
        }),
        ...(po?.space === 'srgb' && { srgb: true }),
        ...(po?.alpha === 'straight' && { straight: true as const }),
        ...((po?.channels === 'whole' || po?.channels === '8-bit') && {
          wholeChannels: true as const,
        }),
        ...(po?.channels === '8-bit' && { byteAlpha: true as const }),
        ...(po?.format !== undefined && { format: po.format }),
        ...(po?.map !== undefined && { map: po.map }),
        ...(plan?.unit !== undefined && { unit: plan.unit }),
        ...(plan?.morph !== undefined && { morph: plan.morph }),
        ...(plan?.captured !== undefined && { captured: plan.captured }),
        ...(mode === 'fromTo' && { fromTo: true }),
        ...(plan === undefined && { keyframe: true }),
        ...(plan !== undefined &&
          withComponents.has(prop) && { withComponents: true as const }),
      };
      return Object.freeze(spec);
    };

    if (resolved) {
      const layout = layoutFor(tweenDuration, n);
      // A property holds from its first segment to the keyframes' end,
      // through segments that omit it; the fill acts only before and after
      // (§4.5).
      const hold = layout.reduce((sum, d) => sum + d, 0);
      const end = emitKeyframes(
        resolved,
        layout,
        fromValue,
        (prop, seg, first) => {
          const spec = makeSpec(prop, seg, undefined, kfFill(first));
          tracks.push(trackNode(spec, seg.s, seg.e, hold));
        }
      );
      // Properties hold through trailing segments that set none.
      tracks.push(holdNode(end));
    }

    for (const plan of plans) {
      const { prop, ease } = plan;
      checkMapTarget(prop, plan, target, element, what);
      const { dur, delay: pDelay } = propertyTiming(plan, i, n, tweenDuration);
      const segs = propertySegments(plan.shapes, pDelay, dur, ease);
      // A default compose: 'add' is decided at bind for an array keyframe
      // chain as a whole, so each segment carries the chain's ends (§4.3).
      const chainEnds =
        plan.composeDefault && segs.length > 1
          ? Object.freeze([segs[0]!.start, ...segs.map((seg) => seg.end)])
          : undefined;
      for (const seg of segs) {
        const spec = makeSpec(prop, seg, plan, plan.fill, chainEnds);
        tracks.push(trackNode(spec, seg.s, seg.e));
      }
    }

    return place(parNode(tracks), i, n, offsets[i]!);
  });
  // With no targets the group lasts what one target's would, animating
  // nothing (§4.5), so a tween's length, and with it its repeat and the
  // positions after it, does not depend on whether its selector matched.
  // No timing function is called (count 0 above): a function duration
  // takes the next number, a function delay is 0.
  if (n === 0) {
    const tweenDuration = tweenDurationAt(0, 0);
    // The keyframes' end, where one target's last keyframe track or hold
    // ends: their durations are never negative (keyframeDurations, a
    // spring's checked by springDurationOf), so no track ends later.
    let groupEnd = resolved
      ? emitKeyframes(
          resolved,
          layoutFor(tweenDuration, 0),
          fromValue,
          () => {}
        )
      : 0;
    for (const plan of plans) {
      const { dur, delay } = propertyTiming(plan, 0, 0, tweenDuration);
      // Each segment's end, as propertySegments times it, so an overflowing
      // one makes the group endless here too.
      const count = plan.shapes.length;
      for (let j = 0; j < count; j++) {
        groupEnd = Math.max(groupEnd, segmentEnd(delay, dur, j, count));
      }
    }
    perTarget.push(place(holdNode(groupEnd), 0, 0, offsets[0]!));
  }

  // A function delay starts the tween at its smallest per-target shift (§5.4.2).
  const lead = delayIsFn && shifts.length ? Math.min(...shifts) : 0;
  let group: Node = parNode(perTarget, lead);
  if (o.iterations !== 1 && defaultIterations && !repeatable(group, o.gap)) {
    // The default iterations is not applied, so the tween's own yoyo or gap
    // has none to act on, as without the default (§4.3).
    refuseOwnYoyoGap();
  } else if (o.iterations !== 1) {
    group = repeatNode(
      group,
      o.iterations,
      o.yoyo,
      o.gap,
      o.iterations === Infinity ? 'loop' : 'repeat'
    );
  }
  if (groupDelay !== 0) group = atNode(groupDelay, group);
  return group;
}

/**
 * A property's options (§4.3), checked once, whatever the targets: compose,
 * fill, format, space, switch, a value map's rules but those that depend on
 * the target, its ease, and a duration and delay that are numbers.
 */
function planProperty(
  mode: TweenMode,
  prop: string,
  own: (key: string) => unknown,
  o: CheckedOptions,
  fromValue: (prop: string) => unknown,
  ownDuration: unknown,
  tweenEaseDefault: boolean,
  tweenDefaultFill: boolean,
  tweenComposeDefault: boolean,
  keyframes: readonly Keyframe[] | undefined,
  springOf: SpringOf,
  noTargets: boolean,
  what: string
): PropertyPlan {
  const where = `${what} ${prop}`;
  // Property options are read from own enumerable keys, as the vars are,
  // through the vars' reader (readOnce): a property an earlier getter
  // deleted is undefined, not the prototype's.
  const raw = own(prop);
  // Classified once (PropertyInput); property options' keys are checked
  // before any value is read (§4.3).
  const input: PropertyInput = isArray(raw)
    ? { kind: 'keyframes', array: raw }
    : isPropertyOptions(raw)
      ? {
          kind: 'options',
          po: ownOptions(where, raw, PROPERTY_OPTION_KEYS) as PropertyOptions,
        }
      : { kind: 'value', value: raw };
  const po = input.kind === 'options' ? input.po : undefined;
  let compose =
    po?.compose !== undefined ? checkCompose(po.compose, where) : o.compose;
  let composeDefault = po?.compose === undefined && tweenComposeDefault;
  const fill = po?.fill !== undefined ? checkFill(po.fill, where) : o.fill;
  const defaultFill = po?.fill === undefined && tweenDefaultFill;
  if (po?.format !== undefined && !isFunction(po.format)) {
    throw buildError(
      `${where}: format must be a function, got ${shown(po.format)}`
    );
  }
  if (po?.space !== undefined && po.space !== 'oklab' && po.space !== 'srgb') {
    throw buildError(
      `${where}: unknown space ${shown(po.space)}; give 'oklab' or 'srgb'`
    );
  }
  if (
    po?.alpha !== undefined &&
    po.alpha !== 'premultiplied' &&
    po.alpha !== 'straight'
  ) {
    throw buildError(
      `${where}: unknown alpha ${shown(po.alpha)}; give 'premultiplied' or 'straight'`
    );
  }
  if (
    po?.channels !== undefined &&
    po.channels !== 'fractional' &&
    po.channels !== 'whole' &&
    po.channels !== '8-bit'
  ) {
    throw buildError(
      `${where}: unknown channels ${shown(po.channels)}; give 'fractional', 'whole' or '8-bit'`
    );
  }
  if (
    (po?.channels === 'whole' || po?.channels === '8-bit') &&
    po.space !== 'srgb'
  ) {
    throw buildError(
      `${where}: channels: '${po.channels}' needs space: 'srgb'; a colour mixed in OKLab is written as oklab(), which has no sRGB channels`
    );
  }
  const switchAt =
    po?.switch !== undefined ? checkSwitch(po.switch, where) : undefined;
  const ownPrecision = po?.precision !== undefined;
  const precision = checkPrecision(po?.precision, where);
  // Before the morph and map checks, so a stand-in with map is named as
  // such, not as a map's missing from (§4.3).
  const captured = checkCaptured(
    mode,
    prop,
    po,
    keyframes?.some((kf) => isOwnKey(kf, prop)) ?? false,
    compose === 'add' && !composeDefault,
    what
  );
  const morph = checkMorph(
    mode,
    prop,
    po,
    keyframes?.some((kf) => isOwnKey(kf, prop)) ?? false,
    what
  );
  const unit = checkMap(
    mode,
    prop,
    po,
    // Read here first, after the compose, fill, format, space, switch and
    // morph checks, as before (§4.3).
    fromValue(prop),
    keyframes?.some((kf) => isOwnKey(kf, prop)) ?? false,
    what
  );
  // A set never calls its ease, so it is not end-checked (§5.3.5); its own
  // is refused below, once its value is checked.
  let ease = resolveEase(unset(po?.ease, o.ease), where, mode !== 'set');
  // Read once per tween and checked (§5.3.5), so each target and the
  // length with no targets take the same one; a set's too, though it lasts
  // 0. Named for where the ease was given: the property, or the tween.
  let springDuration = springOf(
    ease,
    po?.ease !== undefined ? where : undefined
  );
  if (
    mode !== 'set' &&
    springDuration !== undefined &&
    (po?.duration !== undefined || ownDuration !== undefined)
  ) {
    // An own duration beats a default spring: the track takes the built-in
    // ease (§4.3). With no targets a function duration is not given (§4.5),
    // so the default spring stays. An own spring keeps its rule.
    const counts = (d: unknown): boolean =>
      d !== undefined && !(noTargets && typeof d === 'function');
    if (po?.ease === undefined && tweenEaseDefault) {
      if (counts(po?.duration) || counts(ownDuration)) {
        ease = resolveEase(undefined);
        springDuration = undefined;
      }
    } else {
      throw buildError(
        `${where}: a spring ease sets the duration; remove the duration from the tween or property`
      );
    }
  }
  for (const key of ['duration', 'delay'] as const) {
    const t = po?.[key];
    if (t !== undefined && !isFunction(t)) {
      checkTime(t, `${where}: ${key}`);
    }
  }
  if (mode === 'set') {
    refuseSetTiming(po?.duration !== undefined, po?.ease !== undefined, where);
  }
  const shapes = propertyShapes(mode, prop, input, fromValue(prop), what);
  // A default compose: 'add' falls back to 'replace' on a literal relative
  // end, on a morph and on a captured keyword's stand-ins, for the whole
  // property, so an array keyframe chain stays one compose (§4.3).
  if (
    composeDefault &&
    (morph !== undefined || captured !== undefined || shapes?.some(hasRelative))
  ) {
    compose = 'replace';
    composeDefault = false;
  }
  shapes?.forEach((shape) =>
    checkSpec(
      { ...shape, compose, fill, ...(defaultFill && { defaultFill: true }) },
      where,
      Boolean(shape.chainCaptured)
    )
  );
  return {
    prop,
    po,
    compose,
    composeDefault,
    fill,
    defaultFill,
    switchAt,
    precision,
    ownPrecision,
    unit,
    morph,
    captured,
    ease,
    springDuration,
    shapes,
  };
}

/** A keyword's place in a message: `captured.none`, or `captured["a b"]`. */
export function capturedKey(key: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(key)
    ? `captured.${key}`
    : `captured[${JSON.stringify(key)}]`;
}

/**
 * A captured keyword's stand-ins (§4.3), checked once, whatever the
 * targets. They go only on a `to()`'s captured start that a track tweens
 * from: not on a `from()`, whose end is the capture, which the default fill
 * would hold at rest; not on a `fromTo()` or a written `from`, which give
 * the start; not on a set, a value map or an add track, which capture no
 * start; not with a switch, which starts from the keyword as it is; not with
 * keyframes. Each stand-in is a literal, neither relative nor the keyword
 * itself; it is checked against the end at bind (`bindKeywords`).
 */
function checkCaptured(
  mode: TweenMode,
  prop: string,
  po: PropertyOptions | undefined,
  inKeyframes: boolean,
  add: boolean,
  what: string
): CapturedKeywords | undefined {
  if (po?.captured === undefined) return undefined;
  const where = `${what} ${prop}`;
  const c: unknown = po.captured;
  if (!isPlainObject(c)) {
    throw buildError(
      `${where}: captured must be an object of keywords and the values to start from, got ${shown(c)}`
    );
  }
  const refuse = (why: string): never => {
    throw buildError(`${where}: captured ${why}`);
  };
  if (mode === 'from')
    refuse('on a from(), whose end is the capture; write it as fromTo()');
  if (mode === 'fromTo')
    refuse('on a fromTo(); write it as to(), whose start is captured');
  if (mode === 'set') refuse('on a set, which has no start');
  if (po.from !== undefined)
    refuse('with from; a written start is never captured');
  if (po.map !== undefined) refuse('with map; a value map never captures');
  if (po.unit !== undefined) {
    refuse('with unit; numbers with a unit are never captured');
  }
  if (add) refuse("with compose: 'add'; an add track captures nothing");
  if (po.switch !== undefined)
    refuse('with switch; a discrete track starts from the keyword as it is');
  if (inKeyframes)
    refuse(
      `with object keyframes that set ${prop}; give ${prop} a to() of its own`
    );
  const copy = ownCopy(c);
  const entries: [string, string | number | boolean][] = [];
  for (const key of Object.keys(copy)) {
    const v = copy[key];
    const name = capturedKey(key);
    if (key.trim() === '') {
      throw buildError(`${where}: captured has an empty keyword`);
    }
    if (isFunction(v)) {
      throw buildError(
        `${where}: ${name} is a function; give the value to start from`
      );
    }
    if (
      typeof v !== 'string' &&
      typeof v !== 'boolean' &&
      (typeof v !== 'number' || !Number.isFinite(v))
    ) {
      throw buildError(
        `${where}: ${name} ${shown(v)} is not a value; give a string, number or boolean`
      );
    }
    if (isRelative(v)) {
      throw buildError(
        `${where}: ${name} ${shown(v)} is relative; give the value to start from`
      );
    }
    // Exactly here; on a CSS property, where keywords match in any case,
    // bind refuses it in another case too (`bindKeywords`).
    if (v === key) {
      throw buildError(
        `${where}: ${name} ${shown(v)} is the keyword itself; give the value to start from`
      );
    }
    entries.push([key, v]);
  }
  if (entries.length === 0) {
    throw buildError(`${where}: captured has no keywords`);
  }
  return Object.freeze(entries.map((e) => Object.freeze(e)));
}

/**
 * A set's own `duration` or `ease`, on the tween or a property, is a build
 * error (§4.3): a set is zero-length and calls no ease. A property `delay`
 * acts, and stays.
 */
function refuseSetTiming(
  duration: boolean,
  ease: boolean,
  where: string
): void {
  if (duration) {
    throw buildError(`${where}: duration on a set, which is zero-length`);
  }
  if (ease) {
    throw buildError(`${where}: ease on a set, which calls no ease`);
  }
}

/**
 * A morph's build-time rules (§5.12): it is made by `morph()` from
 * `tempo/path`, and does not go with `map`, `switch`, `format`, keyframes
 * or a set.
 * Keyframes take values, not property options, so a morph through several
 * shapes is consecutive tweens, each with its own `morph`.
 */
function checkMorph(
  mode: TweenMode,
  prop: string,
  po: PropertyOptions | undefined,
  inKeyframes: boolean,
  what: string
): MorphSpec | undefined {
  if (po?.morph === undefined) return undefined;
  const where = `${what} ${prop}`;
  const spec = morphSpecOf(po.morph);
  if (spec === null) {
    throw buildError(
      `${where}: morph must be made by morph() from tempo/path, got ${shown(po.morph)}`
    );
  }
  if (mode === 'set') {
    throw buildError(
      `${where}: morph on a set, which has no frames between its ends`
    );
  }
  if (po.map !== undefined) {
    throw buildError(
      `${where}: morph with map; a value map gives numbers, a morph paths`
    );
  }
  if (po.unit !== undefined) {
    throw buildError(
      `${where}: morph with unit; a unit goes with numbers, a morph with paths`
    );
  }
  if (po.switch !== undefined) {
    throw buildError(
      `${where}: morph with switch; a morph interpolates any two paths`
    );
  }
  if (po.format !== undefined) {
    throw buildError(
      `${where}: morph with format; format writes a text counter's number, a morph writes paths`
    );
  }
  if (po.space !== undefined) {
    throw buildError(
      `${where}: morph with space; space mixes colours, a morph has none`
    );
  }
  if (po.alpha !== undefined) {
    throw buildError(
      `${where}: morph with alpha; alpha mixes colours, a morph has none`
    );
  }
  if (po.channels !== undefined) {
    throw buildError(
      `${where}: morph with channels; channels writes mixed colours, a morph has none`
    );
  }
  const shape =
    'use consecutive tweens, each with its own morph: seq(fromTo(el, { d: A }, { d: { to: B, morph: morph() } }), to(el, { d: { to: C, morph: morph() } }))';
  if (inKeyframes) {
    throw buildError(
      `${where}: morph with object keyframes that set ${prop}; ${shape}`
    );
  }
  return spec;
}

/**
 * A literal value must be a string, a finite number, a boolean, or a
 * function that gives one at bind (§4.3). Checked once per tween, whatever
 * the targets, and named by the property, and for an object keyframe's
 * value by the keyframe.
 */
function checkLiteral(end: EndSpec, where: string): void {
  if (end.kind !== 'raw') return;
  const v: unknown = end.raw;
  const t = typeof v;
  if (t === 'number' && !Number.isFinite(v)) {
    throw buildError(`${where}: ${String(v)} is not a finite number`);
  }
  if (t === 'string' || t === 'number' || t === 'boolean' || isFunction(v))
    return;
  // Where it may go is decided at bind, with a function value's (§4.3).
  if (v === absent) return;
  if (v === undefined) return; // reported at bind, as a missing value
  throw buildError(
    `${where}: ${shown(v)} is not a value; give a string, number, boolean or function`
  );
}

/** Properties whose value is a factor, which takes no unit. */
const FACTORS = new Set(['scale', 'scaleX', 'scaleY']);

/**
 * The build-time rules of a value map (§4.3) that do not depend on the
 * target, and its unit, lower case. `unit` without `map` is a value map of
 * `(v) => v` (issue 1, item 171), named `unit` in what it refuses. A
 * mapped property's ends are finite numbers, authored or from function
 * values (checked at bind), never captured or relative; `map` does not go
 * with keyframes or `switch`. `checkMapTarget` has the rest.
 */
function checkMap(
  mode: TweenMode,
  prop: string,
  po: PropertyOptions | undefined,
  fromValue: unknown,
  inKeyframes: boolean,
  what: string
): string | undefined {
  const where = `${what} ${prop}`;
  if (po === undefined || (po.map === undefined && po.unit === undefined)) {
    return undefined;
  }
  const mapped = po.map !== undefined;
  if (mapped && !isFunction(po.map)) {
    throw buildError(`${where}: map must be a function, got ${shown(po.map)}`);
  }
  const named = mapped ? 'map' : 'unit';
  const shape = mapped
    ? 'put the shape into the map (map: (v) => …) or into consecutive mapped tweens'
    : "write each value with its unit ('-50%') and leave out unit";
  if (inKeyframes) {
    throw buildError(
      `${where}: ${named} with object keyframes that set ${prop}; ${shape}`
    );
  }
  if (po.switch !== undefined) {
    throw buildError(
      mapped
        ? `${where}: map with switch; a value map gives numbers, which interpolate`
        : `${where}: unit with switch; numbers with a unit interpolate`
    );
  }
  const ends: [string, unknown][] =
    mode === 'set'
      ? [['to', po.to]]
      : [
          ['from', unset(po.from, fromValue)],
          ['to', po.to],
        ];
  for (const [name, v] of ends) {
    if (isArray(v)) {
      throw buildError(`${where}: ${named} with array keyframes; ${shape}`);
    }
    if (v === undefined) {
      throw buildError(
        mapped
          ? `${where}: a value map needs ${name}: both ends are numbers, never captured, since the parameter is never on the page`
          : mode === 'set'
            ? `${where}: unit needs to: the number written with unit`
            : `${where}: unit needs ${name}: both ends are numbers, never captured; to ${name === 'from' ? 'start from' : 'end at'} the page, write ${name === 'from' ? 'to' : 'from'} with its unit ('-50%') and leave out unit`
      );
    }
    if (isFunction(v)) continue;
    if (isRelative(v)) {
      throw buildError(
        mapped
          ? `${where}: a value map's ${name} ${shown(v)} is relative; both ends are numbers, since the parameter is never on the page`
          : `${where}: with unit, ${name} ${shown(v)} is relative; both ends are numbers, never captured; write a relative value with its unit ('+=10%') and leave out unit`
      );
    }
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw buildError(
        mapped
          ? `${where}: a value map's ${name} must be a finite number, got ${shown(v)}`
          : `${where}: with unit, ${name} must be a finite number, got ${shown(v)}`
      );
    }
  }
  if (po.unit === undefined) return undefined;
  const unit = mapUnit(po.unit);
  if (unit === null) {
    throw buildError(
      `${where}: unknown unit ${shown(po.unit)}; give '%' or a CSS length or angle unit`
    );
  }
  return unit;
}

/**
 * A value map's rules that depend on the target (§4.3): `map` (or `unit`
 * without it) does not go with an element's `text`, and `unit` not on a
 * factor or a plain object's property. `element` is the build's answer for
 * the target.
 */
function checkMapTarget(
  prop: string,
  plan: PropertyPlan,
  target: unknown,
  element: boolean,
  what: string
): void {
  if (plan.po?.map === undefined && plan.unit === undefined) return;
  const where = `${what} ${prop}`;
  if (prop === 'text' && element) {
    throw buildError(
      `${where}: ${plan.po?.map === undefined ? 'unit' : 'map'} on text, which writes its number through format`
    );
  }
  if (
    plan.unit !== undefined &&
    (element
      ? FACTORS.has(prop)
      : typeof target === 'object' && target !== null)
  ) {
    throw buildError(
      `${where}: unit on a ${element ? 'factor' : "plain object's property"}, which is a bare number`
    );
  }
}

function checkSwitch(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw buildError(`${what}: switch must be a number, got ${shown(v)}`);
  }
  return v;
}

/**
 * A property's segment ends (§4.3), from its value alone, checked once,
 * whatever the targets: array keyframes need two values, are not for a set
 * and give their own start; a value is not undefined; property options
 * give `to` or `from`, and a set's `to`. The ends are checked as values
 * later, by `checkValues`.
 */
function propertyShapes(
  mode: TweenMode,
  prop: string,
  input: PropertyInput,
  fromValue: unknown,
  what: string
): SegmentShape[] {
  const raw = (v: unknown): EndSpec => ({ kind: 'raw', raw: v as RawValue });
  // The keyframes are read here, after the from value's getter ran, where
  // they were read before the value was classified in planProperty: a getter
  // that revoked a Proxy of the array leaves a value of the wrong type,
  // refused for each target, not read.
  if (input.kind === 'keyframes' && !isRevokedProxy(input.array)) {
    const value = input.array;
    // Read once into a copy (§4.3): the length once, each own index once,
    // so a Proxy cannot grow or change the keyframes between reads; every
    // later step reads `values`.
    const length = arrayLength(value);
    if (length < 2) {
      throw buildError(`${what} ${prop}: keyframes need at least two values`);
    }
    if (mode === 'set')
      throw buildError(`set ${prop}: keyframes are not allowed`);
    // A hole (`[, 1]`) or an undefined value is a missing keyframe. An index
    // the prototype supplies is a hole too. Checked as each is read, so a
    // long sparse array fails at its first hole.
    const values = ownEntries(
      value,
      (v, j) => {
        if (v === undefined) {
          throw buildError(`${what} ${prop}: keyframe ${j} is missing`);
        }
      },
      length
    );
    if (fromValue !== undefined) {
      throw buildError(
        `${what} ${prop}: array keyframes give their own start; remove ${prop} from the from values`
      );
    }
    const count = values.length - 1;
    // Adjacent segments share an end, so bind resolves a function value
    // once per target (§4.3).
    const ends = values.map(raw);
    // A relative middle keyframe starts from a known value when the chain
    // of relative values before it begins at an authored one; a function
    // is known only at bind.
    const captured = (j: number): boolean => {
      for (let k = j; k >= 0; k--) {
        const v = values[k];
        if (!isRelative(v)) return false;
        if (k === 0) return true;
      }
      return false;
    };
    return Array.from({ length: count }, (_, j) => ({
      start: ends[j]!,
      ...(j > 0 && { chained: true as const }),
      ...(j < count - 1 && { chainNext: true as const }),
      ...(j > 0 && captured(j) && { chainCaptured: true as const }),
      end: ends[j + 1]!,
    }));
  }
  if (input.kind === 'options') {
    // Read from the checked copy only.
    const { po } = input;
    // An array is not a value whatever the target, so this names none.
    for (const end of ['to', 'from'] as const) {
      if (isArray(po[end])) {
        throw buildError(
          `${what} ${prop}: ${end}: an array is not a value; give a string, number, boolean or function, or give the array as ${prop}'s value for keyframes`
        );
      }
    }
    // A set shows its to; a from alone leaves it nothing to show.
    if (mode === 'set' && po.to === undefined) {
      throw buildError(`set ${prop}: a set needs to`);
    }
    if (po.to === undefined && po.from === undefined) {
      throw buildError(`${what} ${prop}: give to, from or both`);
    }
    const start: EndSpec =
      mode === 'set'
        ? { kind: 'none' }
        : po.from !== undefined
          ? raw(po.from)
          : fromValue !== undefined
            ? raw(fromValue)
            : { kind: 'capture' };
    const end: EndSpec = po.to !== undefined ? raw(po.to) : { kind: 'capture' };
    return [{ start, end }];
  }
  const value = input.kind === 'keyframes' ? input.array : input.value;
  if (value === undefined) {
    throw buildError(`${what} ${prop}: value is undefined`);
  }
  const capture: EndSpec = { kind: 'capture' };
  switch (mode) {
    case 'to':
      return [{ start: capture, end: raw(value) }];
    case 'from':
      return [{ start: raw(value), end: capture }];
    case 'fromTo':
      return [
        {
          start: fromValue !== undefined ? raw(fromValue) : capture,
          end: raw(value),
        },
      ];
    case 'set':
      return [{ start: { kind: 'none' }, end: raw(value) }];
  }
}

/**
 * A property's segments for one target: its shapes, timed. Array keyframes
 * split the duration evenly; a set takes none.
 */
function propertySegments(
  shapes: SegmentShape[],
  delay: number,
  dur: number,
  ease: EaseFn
): Segment[] {
  const count = shapes.length;
  // Bind calls a function value once per end and target (§4.3), so each
  // target gets its own copy of a function end, shared, as the shape is,
  // between adjacent array segments: a target listed twice is called twice.
  const own = new Map<EndSpec, EndSpec>();
  const fresh = (e: EndSpec): EndSpec => {
    if (e.kind !== 'raw' || typeof e.raw !== 'function') return e;
    let copy = own.get(e);
    if (copy === undefined) {
      own.set(e, (copy = { ...e }));
      // The origin is frozen before a copy links to it: endOrigin takes the
      // link only while the origin's raw is the copy's, so changing it would
      // split the track. Nothing in tempo writes to an end after this; the
      // origin is reached only through the link.
      Object.freeze(e);
      // A descriptor with no prototype: a get or an enumerable on
      // Object.prototype would otherwise be read as its fields.
      Object.defineProperty(copy, endOriginKey, {
        __proto__: null,
        value: e,
        enumerable: false,
        writable: false,
        configurable: false,
      } as PropertyDescriptor);
    }
    return copy;
  };
  return shapes.map((shape, j) => ({
    ...shape,
    start: fresh(shape.start),
    end: fresh(shape.end),
    s: delay + (dur * j) / count,
    e: segmentEnd(delay, dur, j, count),
    ease,
  }));
}

/**
 * Where segment j of count ends: array keyframes split the duration evenly,
 * and the last segment ends exactly at delay + dur.
 */
function segmentEnd(
  delay: number,
  dur: number,
  j: number,
  count: number
): number {
  return j === count - 1 ? delay + dur : delay + (dur * (j + 1)) / count;
}

/**
 * The key a function end's per-target copy keeps the end it was copied from
 * under, which every target of one tween's track shares (propertySegments).
 * Registered, so a copy of tempo placing a tween that another copy built
 * reads it, and probes the track for its first CSS target only (§5.3.3).
 * Non-enumerable, so JSON, Object.keys and a spread leave it out, and
 * Program.sample() gives values, not ends; Reflect.ownKeys and
 * Object.getOwnPropertySymbols show it on the Animation.node tree, and
 * structuredClone refuses the tree anyway, for the function end. It holds no
 * state (R10); the link goes with the copy.
 */
const endOriginKey: unique symbol = Symbol.for('tempo.endOrigin');

/** An own data property's value: never a getter's, nor one through a prototype. */
function ownData(o: object, k: PropertyKey): unknown {
  const d = Object.getOwnPropertyDescriptor(o, k);
  return d !== undefined && Object.hasOwn(d, 'value') ? d.value : undefined;
}

/**
 * The end every target of a track shares: a function end's per-target copy
 * by the end it was copied from, else the end itself. Every field is read as
 * an own data property, the copy's kind and raw as well as the link and the
 * origin's, so nothing on Object.prototype stands in for one. The link is
 * taken only as a copy's: a raw end with its own function, linked to a raw
 * end with the same function; any other end, or one linked to another
 * object, keys nothing but itself.
 *
 * The link is trusted only to say that ends holding one function are one
 * track, so the track's map is probed for its first CSS target (§5.3.3). A
 * second copy of tempo has to read it, so there is no mark tempo alone can
 * make: code that builds a tree by hand can give ends sharing one function a
 * link to one valid-looking origin, and so skip the probe for its other
 * targets. That opts its own tree out of a page check; it is the case of
 * hand-built ends reusing one function that resolves differently per target,
 * which skips the probe on main too (#1).
 *
 * A descriptor read that throws (a Proxy's getOwnPropertyDescriptor trap, on
 * the end or on the origin) is no usable link: the end keys itself, and is
 * probed and placed as it would be with no link at all.
 */
export function endOrigin(e: EndSpec): unknown {
  try {
    const raw = ownData(e, 'raw');
    if (ownData(e, 'kind') !== 'raw' || typeof raw !== 'function') return e;
    const o = ownData(e, endOriginKey);
    return typeof o === 'object' &&
      o !== null &&
      ownData(o, 'kind') === 'raw' &&
      ownData(o, 'raw') === raw
      ? o
      : e;
  } catch {
    return e;
  }
}

/**
 * An object keyframe, with its ease and its own duration, if any. `kf` is a
 * copy of its own enumerable keys, each read once, with no prototype: every
 * later read is of the copy, so a getter cannot make two reads disagree.
 */
interface ResolvedKeyframe {
  kf: Keyframe;
  ease: EaseFn;
  d: number | undefined;
}

/**
 * An ease's springDuration, read once per tween and checked (§5.3.5); the
 * error names `where` the ease was given, undefined for the tween's ease.
 */
type SpringOf = (ease: EaseFn, where: string | undefined) => number | undefined;

/**
 * Each object keyframe's ease and duration, given or a spring's (§4.3,
 * §5.3.5), checked once, whatever the targets.
 */
function resolveKeyframes(
  keyframes: readonly unknown[],
  tweenEase: Ease | undefined,
  tweenEaseDefault: boolean,
  tweenOwnDuration: boolean,
  springOf: SpringOf,
  what: string
): ResolvedKeyframe[] {
  // Read once (§4.3): the length once, then each own index once, through its
  // descriptor, so a Proxy cannot grow the keyframes between reads. Each
  // keyframe is checked and copied before the next is read, so the first
  // error is the first keyframe's, and a long sparse array fails at its
  // first hole.
  const n = arrayLength(keyframes);
  // No keyframe is no tween, as array keyframes of fewer than two values
  // are none; refused with properties and from values too, before either
  // is checked against the keyframes.
  if (n === 0) throw buildError(`${what}: keyframes is empty`);
  const resolved: ResolvedKeyframe[] = [];
  for (let j = 0; j < n; j++) {
    const given = ownIndex(keyframes, j);
    checkObject(given, `${what}: keyframe ${j}`);
    // Each own enumerable key read once, in Object.keys order, its value
    // from the descriptor that shows it own and enumerable (enumerableValue:
    // a getter called once, a Proxy's get trap not run), so a Proxy that
    // deletes the key as it gives its descriptor has that descriptor's
    // value, never the prototype's (§4.3). One whose descriptor an earlier
    // getter removed, or made not enumerable, is kept as undefined, unlike
    // ownCopy, which leaves it out: a property's is a build error below, a
    // duration or ease is unset.
    const kf = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(given as object)) {
      kf[key] = enumerableValue(given as object, key);
    }
    const ownEase = kf.ease as Ease | undefined;
    const ownDuration = kf.duration;
    let ease = resolveEase(unset(ownEase, tweenEase), `${what} keyframe`, true);
    let d =
      ownDuration !== undefined
        ? checkTime(ownDuration, `${what}: keyframe duration`)
        : undefined;
    // Named for where the ease was given: the keyframe, or the tween.
    const springDuration = springOf(
      ease,
      ownEase !== undefined ? `${what} keyframe ${j}` : undefined
    );
    if (springDuration !== undefined) {
      if (
        ownEase === undefined &&
        tweenEaseDefault &&
        (ownDuration !== undefined || tweenOwnDuration)
      ) {
        // An own duration, the keyframe's or the tween's budget, beats a
        // default spring: the keyframe takes the built-in ease (§4.3).
        ease = resolveEase(undefined);
      } else if (ownDuration !== undefined) {
        throw buildError(
          `${what}: a keyframe with a spring ease takes the spring's duration; remove the keyframe's duration`
        );
      } else {
        d = springDuration;
      }
    }
    for (const prop of Object.keys(kf)) {
      if (prop === 'duration' || prop === 'ease') continue;
      if (isTweenOption(prop) && !KEYFRAME_PROPERTIES.has(prop)) {
        throw buildError(
          `${what}: a keyframe's ${prop} is a tween option; give it on the tween`
        );
      }
      const v = kf[prop];
      if (v === undefined) {
        throw buildError(
          `${what} ${prop}: value is undefined in keyframe ${j}`
        );
      }
      if (isPropertyOptions(v) && isOwnKey(v, 'map')) {
        throw buildError(
          `${what} ${prop}: map in an object keyframe; put map on the property, with the shape inside the map or in consecutive mapped tweens`
        );
      }
      if (isPropertyOptions(v) && isOwnKey(v, 'morph')) {
        throw buildError(
          `${what} ${prop}: morph in an object keyframe; use consecutive tweens, each a segment with its own morph`
        );
      }
      // Its value is checked as a value once every value is read
      // (checkValues).
    }
    resolved.push({ kf: kf as Keyframe, ease, d });
  }
  return resolved;
}

/**
 * The values of a tween that do not depend on the target (§4.3), checked
 * once, after every value the build reads has been read (the keyframes, the
 * from values, the tween's own properties, the stagger's options), and
 * before any timing function is called: object keyframes' values and the
 * from values they start from, each property's ends, and a set's `from`,
 * which it never reads. Named by the property and keyframe, never a target,
 * so a tween on no targets refuses what one on a target does. Each value is
 * checked once. A value a timing function revokes later is not checked
 * again; bind, calling it, throws the engine's TypeError.
 * A stagger grid's entries are read once, at its check, never again by the
 * layout.
 */
function checkValues(
  resolved: readonly ResolvedKeyframe[] | undefined,
  plans: readonly PropertyPlan[],
  fromValue: (prop: string) => unknown,
  mode: TweenMode,
  what: string
): void {
  const raw = (v: unknown): EndSpec => ({ kind: 'raw', raw: v as RawValue });
  // Each value once: array keyframes' adjacent segments share an end, and
  // a from value can start a keyframe property and the tween's own.
  const checked = new Set<EndSpec>();
  const check = (end: EndSpec, where: string): void => {
    if (checked.has(end)) return;
    checked.add(end);
    checkLiteral(end, where);
  };
  const froms = new Set<string>();
  resolved?.forEach(({ kf }, j) => {
    for (const prop of Object.keys(kf)) {
      if (prop === 'duration' || prop === 'ease') continue;
      // A from value starts the property's first keyframe segment.
      if (!froms.has(prop)) {
        froms.add(prop);
        checkLiteral(raw(fromValue(prop)), `${what} ${prop}`);
      }
      check(raw(kf[prop]), `${what} ${prop} in keyframe ${j}`);
    }
  });
  for (const { prop, po, shapes } of plans) {
    const where = `${what} ${prop}`;
    if (mode === 'set' && po?.from !== undefined) {
      check(raw(po.from), where);
    }
    for (const { start, end } of shapes) {
      const fromChecked =
        froms.has(prop) &&
        start.kind === 'raw' &&
        start.raw === fromValue(prop);
      if (!fromChecked) check(start, where);
      check(end, where);
    }
  }
}

/** Where a tween's duration came from, for the errors that name it (§4.3). */
type DurationOrigin = 'own' | 'defaults' | 'built-in';

/**
 * Each keyframe's duration (§4.5): its own, or an even share of what the
 * tween's duration leaves. With every keyframe's duration given, a duration
 * on the tween itself must be their sum. `floor`: with no targets, where a
 * function duration is not called, the share is 0 at least, so given
 * durations past the fallback make the keyframes their sum.
 */
function keyframeDurations(
  resolved: readonly ResolvedKeyframe[],
  tweenDuration: number,
  ownDuration: number | undefined,
  origin: DurationOrigin,
  what: string,
  floor = false
): number[] {
  let given = 0;
  let without = 0;
  for (const r of resolved) {
    if (r.d !== undefined) given += r.d;
    else without++;
  }
  if (
    without === 0 &&
    ownDuration !== undefined &&
    Math.abs(given - ownDuration) > 1e-9 * Math.max(1, ownDuration)
  ) {
    throw buildError(
      `${what}: the keyframe durations add up to ${given}, not the tween's duration ${ownDuration}`
    );
  }
  let share = without > 0 ? (tweenDuration - given) / without : 0;
  if (share < 0 && floor) share = 0;
  if (share < 0) {
    throw buildError(
      `${what}: keyframe durations exceed ${
        origin === 'own'
          ? "the tween's duration"
          : origin === 'defaults'
            ? `the tween's duration, ${tweenDuration} ${FROM_DEFAULTS}`
            : 'the default 500 ms'
      }`
    );
  }
  return resolved.map((r) => r.d ?? share);
}

/**
 * Lowers object keyframes to tracks (§4.5) and returns where the last one
 * ends: a keyframe with no properties still takes its segment. `first`: the
 * segment is its property's first.
 */
function emitKeyframes(
  resolved: readonly ResolvedKeyframe[],
  durations: readonly number[],
  fromValue: (prop: string) => unknown,
  emit: (prop: string, seg: Segment, first: boolean) => void
): number {
  const seen = new Set<string>();
  let t = 0;
  resolved.forEach(({ kf, ease }, k) => {
    const d = durations[k]!;
    for (const prop of Object.keys(kf)) {
      if (prop === 'duration' || prop === 'ease') continue;
      const first = !seen.has(prop);
      seen.add(prop);
      const from = first ? fromValue(prop) : undefined;
      const start: EndSpec =
        from !== undefined
          ? { kind: 'raw', raw: from as RawValue }
          : { kind: 'capture' };
      emit(
        prop,
        {
          s: t,
          e: t + d,
          start,
          end: { kind: 'raw', raw: kf[prop] as RawValue },
          ease,
        },
        first
      );
    }
    t += d;
  });
  return t;
}

/**
 * An object keyframe segment's fill (§4.5): the fill acts backwards only
 * before its property's first segment, so a later one keeps the forward
 * part alone; `'auto'` stays, as it fills backwards by its start.
 */
function keyframeFill(fill: Fill, first: boolean): Fill {
  if (first) return fill;
  if (fill === 'both') return 'forwards';
  if (fill === 'backwards') return 'none';
  return fill;
}

function tween(
  mode: TweenMode,
  targets: Targets,
  vars: TweenVars,
  fromVars?: Record<string, unknown>
): Animation {
  return fromNode(lowerTween(mode, targets, vars, fromVars));
}

/** A tween to the values in `vars`; starts are captured (R4). */
export function to(targets: Targets, vars: TweenVars): Animation {
  return tween('to', targets, vars);
}

/** A tween from the values in `vars` to the captured value. */
export function from(targets: Targets, vars: TweenVars): Animation {
  return tween('from', targets, vars);
}

/** A tween with both ends given; options go in `toVars`. */
export function fromTo(
  targets: Targets,
  fromVars: Record<string, unknown>,
  toVars: TweenVars
): Animation {
  return tween('fromTo', targets, toVars, fromVars);
}

/** A zero-length tween: from its start on, its values show. */
export function set(targets: Targets, vars: TweenVars): Animation {
  return tween('set', targets, vars);
}
