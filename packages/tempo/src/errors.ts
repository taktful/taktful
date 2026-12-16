import type { Placed, ResetHandle } from './program.ts';

/**
 * Errors thrown by the library. Every error is a `TempoError` with a `code`,
 * so a host can tell a build error from a bind error without parsing the
 * message.
 *
 * - `build`: invalid timing or an invalid combination, thrown when an
 *   animation is built (§5.2).
 * - `bind`: a target, property or value the page cannot take, thrown when an
 *   animation is placed (§2 R3).
 * - `time`: an entry or command at a time the program does not allow.
 * - `window`: a call that is not allowed inside a player's frame window; use
 *   `player.outside()` (§5.7).
 * - `state`: a call on a disposed player, or a program used wrongly.
 * - `draw`: an error thrown by a target that draws itself or by the host's
 *   `draw(time)`, with the thrown error as `cause` (§5.7). Never a refusal.
 */
export type TempoErrorCode =
  'build' | 'bind' | 'time' | 'window' | 'state' | 'draw';

export class TempoError extends Error {
  declare readonly code: TempoErrorCode;
  /** The value thrown by the code this error wraps. */
  declare readonly cause?: unknown;
  /**
   * On a draw error from `place()`: the committed placement, which the
   * caller can finish, cancel or release (§5.7).
   */
  declare placed?: Placed;
  /** On a draw error from `program.reset()`: the appended reset (§5.7). */
  declare reset?: ResetHandle;
  constructor(
    code: TempoErrorCode,
    message: string,
    options?: { cause?: unknown }
  ) {
    super(message, options);
    // Defined, not assigned, code and then name, as the class field and the
    // assignment made them: an assignment goes through the prototypes, where
    // page code may have put a getter alone (which throws) or a setter (which
    // runs). The descriptors have no prototype, so a get, set, value or
    // writable on Object.prototype is not read as one of their fields.
    Object.defineProperty(this, 'code', {
      __proto__: null,
      value: code,
      writable: true,
      enumerable: true,
      configurable: true,
    } as PropertyDescriptor);
    Object.defineProperty(this, 'name', {
      __proto__: null,
      value: code === 'window' ? 'TempoWindowError' : 'TempoError',
      writable: true,
      enumerable: true,
      configurable: true,
    } as PropertyDescriptor);
  }
}

const TEMPO_ABSENT = Symbol.for('tempo.absent');

/**
 * A value for a build error's message. Never throws, as `JSON.stringify`
 * does on a bigint: a string is quoted, a bigint keeps its `n`, and an
 * object, array, function or symbol is named by its kind. It reads no
 * property and runs no code of the value's.
 */
export function shownValue(v: unknown): string {
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v === null || v === undefined) return String(v);
  if (typeof v === 'bigint') return `${v}n`;
  // tempo's absent (anim.ts), by its registered key.
  if (v === TEMPO_ABSENT) return 'absent';
  if (isRevokedProxy(v)) return 'a revoked Proxy';
  if (Array.isArray(v)) return 'an array';
  return typeof v === 'object' ? 'an object' : `a ${typeof v}`;
}

/** The most of a value's text an error shows. */
export const SHOWN_TEXT = 240;

/**
 * A value's text for an error, quoted: cut to `SHOWN_TEXT` characters with
 * an ellipsis, so a long path does not fill the message. Anything else is
 * shown as `shownValue` shows it, short and never throwing; a held path
 * value is formatted by the caller, as a string.
 */
export function shownText(v: unknown): string {
  if (typeof v !== 'string') return shownValue(v);
  return JSON.stringify(cutText(v));
}

/** Text for an error, unquoted, cut as `shownText` cuts it. */
export function cutText(v: string): string {
  return v.length > SHOWN_TEXT ? `${v.slice(0, SHOWN_TEXT)}…` : v;
}

/**
 * Whether `v` is a revoked Proxy, of an object or a function: the one value
 * on which `Array.isArray` throws. It runs no trap.
 */
export function isRevokedProxy(v: unknown): boolean {
  if (typeof v !== 'function' && (typeof v !== 'object' || v === null)) {
    return false;
  }
  try {
    Array.isArray(v);
    return false;
  } catch {
    return true;
  }
}

/**
 * `Array.isArray` that never throws: a revoked Proxy is not an array, so
 * the check that follows refuses it with `shownValue`'s name for it.
 */
export function isArray(v: unknown): v is readonly unknown[] {
  return !isRevokedProxy(v) && Array.isArray(v);
}

/**
 * Whether `v` is a function that can be called: a revoked Proxy of one is
 * callable by `typeof` but throws when called, so it is refused at build.
 */
export function isFunction(v: unknown): v is (...args: never[]) => unknown {
  return typeof v === 'function' && !isRevokedProxy(v);
}

/**
 * A noun with its indefinite article, by its sound: "a Date", "an
 * Int8Array", "a Uint8Array".
 */
export function withArticle(noun: string): string {
  return `${/^(?!uin|us)[aeiou]/i.test(noun) ? 'an' : 'a'} ${noun}`;
}

/** A draw failure's name for comparing errors. Even its prototype may throw. */
export function thrownName(e: unknown): string {
  try {
    return e instanceof Error ? String(e.name) : typeof e;
  } catch {
    return typeof e;
  }
}

/**
 * A thrown value's message that never throws (§5.11.3, A thrown value's
 * message): an `Error`'s `message`, converted (`5` gives `"5"`), and
 * otherwise the value's string form; a value with neither (no string form,
 * a `message` getter that throws, a `Proxy` whose traps throw) gives `a
 * thrown <typeof> whose message cannot be read`. It reads the value, which
 * may run author code. With 'withName', an Error keeps its name too.
 * With 'string', use the value's string form even for an Error.
 */
export function thrownMessage(
  e: unknown,
  format?: 'withName' | 'string'
): string {
  try {
    if (format === 'string' || !(e instanceof Error)) return String(e);
    return format === 'withName'
      ? `${e.name}: ${e.message}`
      : String(e.message);
  } catch {
    return `a thrown ${typeof e} whose message cannot be read`;
  }
}

/**
 * A draw error (§5.7): the thrown error as `cause`, its message in this
 * one's, so a host that shows only the message shows the cause's.
 */
export function drawError(
  cause: unknown,
  message = thrownMessage(cause)
): TempoError {
  return new TempoError('draw', `draw: ${message}`, { cause });
}

export function buildError(
  message: string,
  options?: { cause?: unknown }
): TempoError {
  return new TempoError('build', message, options);
}

export function bindError(
  message: string,
  options?: { cause?: unknown }
): TempoError {
  return new TempoError('bind', message, options);
}

/**
 * Reports an error thrown by user code the library calls for its own
 * reasons (a listener, a warning handler), which must not break the write
 * or command that called it: to `reportError`, or the console without it.
 */
export function report(error: unknown): void {
  const r = (globalThis as { reportError?: (e: unknown) => void }).reportError;
  if (r) r(error);
  else console.error(error);
}

/**
 * Throws the first of the errors user code threw while a loop went on past
 * them; the others are reported, as an error with no caller is.
 */
export function throwFirst(failed: unknown[]): void {
  if (failed.length === 0) return;
  for (const e of failed.slice(1)) report(e);
  throw failed[0];
}

/**
 * A short description of a target for error messages. `element` is the
 * answer of the build that gave the target (`toTargetList`), so the
 * prototype is not read here; an object that answered as an element but
 * has no tag name (an object given an element's prototype) is described as
 * an object.
 */
export function describeTarget(target: unknown, element: boolean): string {
  if (target === null) return 'null';
  if (target === undefined) return 'undefined';
  if (element) {
    try {
      const el = target as Element;
      const tag: unknown = el.tagName;
      if (typeof tag === 'string') {
        let s = tag.toLowerCase();
        const id: unknown = el.id;
        if (typeof id === 'string' && id) s += `#${id}`;
        const cls = el.getAttribute('class');
        if (cls) s += '.' + cls.trim().split(/\s+/).join('.');
        return `<${s}>`;
      }
    } catch {
      // Not an element after all: described as an object below.
    }
  }
  if (typeof target === 'object') return 'object';
  return String(target);
}

/**
 * Whether `key` is an own enumerable key of `o`, as `Object.keys` lists:
 * options, properties and from values are read from these only (§4.3).
 */
export function isOwnKey(o: object, key: PropertyKey): boolean {
  return Object.prototype.propertyIsEnumerable.call(o, key);
}

/** `ownCopy`'s mark for a key it leaves out; no caller can give it. */
const ABSENT = Symbol('absent');

/**
 * An object's own enumerable keys, each read once into a record of no
 * prototype (§4.3): a key on `Object.prototype` is absent, a getter gives
 * one answer, and a later change to the object changes nothing. Object.keys
 * is taken once, before any value is read, and passed to `check`, which can
 * refuse a key so that no getter runs first (`ownOptions`). Each value then
 * comes from the descriptor that shows its key own and enumerable
 * (`enumerableValue`: a getter called once, a Proxy's `get` trap not run),
 * not from a check and a separate read: a key whose descriptor is gone or
 * not enumerable when it is read (a getter deleted it) is left out, and a
 * value is never read from the prototype, even where a Proxy deletes the
 * key as it gives its descriptor, which then gives the value (#1). String
 * keys only, so not `Object.assign`, which reads enumerable symbols too.
 * Anything but an object gives an empty record.
 */
export function ownCopy(
  v: unknown,
  check?: (keys: readonly string[]) => void
): Record<string, unknown> {
  const copy = Object.create(null) as Record<string, unknown>;
  if (v === null || (typeof v !== 'object' && typeof v !== 'function')) {
    return copy;
  }
  const keys = Object.keys(v);
  check?.(keys);
  for (const k of keys) {
    const value = enumerableValue(v, k, ABSENT);
    if (value !== ABSENT) copy[k] = value;
  }
  return copy;
}

/**
 * `ownCopy` of an options object whose own enumerable keys are checked
 * against `allowed` first (`checkKeyList`), so a getter on an unknown key
 * never runs: the unknown-key error comes instead (§4.3).
 */
export function ownOptions(
  fn: string,
  v: unknown,
  allowed: readonly string[]
): Record<string, unknown> {
  return ownCopy(v, (keys) => checkKeyList(fn, keys, allowed));
}

/**
 * `ownOptions` for a site that reads its values one at a time, between its
 * checks: the own enumerable keys are taken once and checked against
 * `allowed` before any value is read (`checkKeyList`), and the function
 * returned gives a key's value from its own descriptor (`enumerableValue`)
 * when the site asks for it, read once, and only for a key in that checked
 * list; undefined for any other key, or one whose descriptor is gone or not
 * enumerable by then. So the site's values are read, and its errors come,
 * in the order it asks for them (`repeat()`, `loop()`, `spring()`, §4.3).
 */
export function ownReader(
  fn: string,
  v: unknown,
  allowed: readonly string[]
): (key: string) => unknown {
  const o = v as object;
  const keys =
    v === null || (typeof v !== 'object' && typeof v !== 'function')
      ? []
      : Object.keys(o);
  checkKeyList(fn, keys, allowed);
  const read = new Map<string, unknown>();
  return (key) => {
    if (read.has(key)) return read.get(key);
    if (!keys.includes(key)) return undefined;
    const value = enumerableValue(o, key);
    read.set(key, value);
    return value;
  };
}

/**
 * An object's value at an own enumerable key, or undefined: options and from
 * values are read from these, never inherited or non-enumerable ones (§4.3).
 */
export function ownValue(o: object | undefined, key: string): unknown {
  return o !== undefined && isOwnKey(o, key)
    ? (o as Record<string, unknown>)[key]
    : undefined;
}

/**
 * Whether `f` throws on `v`: a brand check. Each check in `SLOTTED` throws
 * on an object without the slot before reading anything, and on one with
 * it reads the slot alone, so no property of `v` is read and none of its
 * code runs.
 */
function throwsOn(f: (v: object) => unknown, v: object): boolean {
  try {
    f(v);
    return false;
  } catch {
    return true;
  }
}

/**
 * `Reflect.apply` as the module found it: the brand checks call through
 * it, so a later change to `Function.prototype.call` or `Reflect.apply`
 * runs nothing during them.
 */
const apply = Reflect.apply;
/** A built-in method, taken when the module loads, called on `v`. */
const method = (proto: object, key: PropertyKey, ...args: unknown[]) => {
  const f = Object.getOwnPropertyDescriptor(proto, key)!.value as (
    ...a: unknown[]
  ) => unknown;
  return (v: object): unknown => apply(f, v, args);
};
/** A built-in getter, taken when the module loads, called on `v`. */
const getter = (proto: object, key: PropertyKey) => {
  const get = Object.getOwnPropertyDescriptor(proto, key)!.get!;
  return (v: object): unknown => apply(get, v, []);
};
/** A typed array's name, from its internal slot; undefined for a DataView. */
const typedArrayName = getter(
  Object.getPrototypeOf(Int8Array.prototype) as object,
  Symbol.toStringTag
);
/**
 * The built-ins whose data lives in internal slots, by brand checks that read
 * neither `Symbol.toStringTag` nor any other property and run none of the
 * object's code, so they hold across realms and whatever the object's
 * prototype or tag. Not a `Promise`: its one brand check, `then`, reads the
 * promise's `constructor` and `Symbol.species` and can run a subclass's
 * constructor, so a promise is an ordinary object here (§4.3). Each check
 * is a built-in taken when the module loads, so a later change to a
 * prototype runs nothing during the checks (issue 1, item 103).
 */
const SLOTTED: [string, (v: object) => unknown][] = [
  ['Date', method(Date.prototype, 'getTime')],
  ['Map', getter(Map.prototype, 'size')],
  ['Set', getter(Set.prototype, 'size')],
  ['WeakMap', method(WeakMap.prototype, 'has', {})],
  ['WeakSet', method(WeakSet.prototype, 'has', {})],
  ['RegExp', getter(RegExp.prototype, 'source')],
  ['ArrayBuffer', getter(ArrayBuffer.prototype, 'byteLength')],
  ...(typeof SharedArrayBuffer === 'function'
    ? [
        [
          'SharedArrayBuffer',
          getter(SharedArrayBuffer.prototype, 'byteLength'),
        ] as [string, (v: object) => unknown],
      ]
    : []),
];

/**
 * What an object is when it is not an ordinary one, with its article ("a
 * Date", "an Int8Array"), or undefined for an ordinary object (§4.3).
 */
export function notOrdinary(v: object): string | undefined {
  try {
    if (Array.isArray(v)) return shownValue(v);
  } catch {
    // Array.isArray throws on a revoked Proxy, and so does every read of one.
    return 'a revoked Proxy';
  }
  if (ArrayBuffer.isView(v)) {
    return withArticle((typedArrayName(v) as string | undefined) ?? 'DataView');
  }
  // An index loop, not find() or for…of: nothing a script can change on
  // Array.prototype runs while the limit is 0.
  const name = withoutStacks(() => {
    for (let i = 0; i < SLOTTED.length; i++) {
      const slotted = SLOTTED[i]!;
      if (!throwsOn(slotted[1], v)) return slotted[0];
    }
    return undefined;
  });
  return name === undefined ? undefined : withArticle(name);
}

/**
 * `Error` (V8's `stackTraceLimit` is not in the DOM's types) and the
 * functions that read its descriptor, as the module found them: a script
 * that later replaces the global `Error` or `Object.getOwnPropertyDescriptor`
 * runs nothing while the limit is 0.
 */
const ERROR = Error as ErrorConstructor & { stackTraceLimit: number };
const describedOwn = Object.getOwnPropertyDescriptor;
const hasOwn = Object.hasOwn;

/**
 * `f()` with `Error.stackTraceLimit` at 0, where it is a writable data
 * property of `Error` (V8: Chromium, Node), and put back after; elsewhere
 * `f()` as it is. An ordinary object fails every check in `SLOTTED`, and
 * the error each check throws spends most of its time capturing a stack no
 * one reads (issue 1, item 103). The checks are built-ins taken when the
 * module loads (`SLOTTED`), called through the module's own
 * `Reflect.apply`, and the limit is set and put back on the `Error` the
 * module found, so no script runs while it is 0, even after one changes a
 * prototype or a global. The descriptor's own fields only: an accessor's
 * has no `writable`, and Object.prototype's isn't it.
 */
function withoutStacks<T>(f: () => T): T {
  const limit = describedOwn(ERROR, 'stackTraceLimit');
  if (!(limit && hasOwn(limit, 'writable') && limit.writable)) return f();
  const before = limit.value as number;
  ERROR.stackTraceLimit = 0;
  try {
    return f();
  } finally {
    ERROR.stackTraceLimit = before;
  }
}

/** `Function.prototype.toString` of a realm's `Object`, and only of it. */
const OBJECT_SOURCE =
  /^function\s+Object\s*\(\s*\)\s*\{\s*\[\s*native\s+code\s*\]\s*\}$/;

/**
 * Whether `proto` is `Object.prototype` of some realm: this one's, or one
 * whose own `constructor` is a realm's `Object` (told by its source text,
 * which no script can give a function) with `proto` as its `prototype`. It
 * reads descriptors only, so it runs no getter; a prototype with no
 * prototype of its own that is not one (`Object.create(null)`) is refused.
 */
function isObjectPrototype(proto: object): boolean {
  if (proto === Object.prototype) return true;
  if (Object.getPrototypeOf(proto) !== null) return false;
  const ctor: unknown = Object.getOwnPropertyDescriptor(
    proto,
    'constructor'
  )?.value;
  return (
    typeof ctor === 'function' &&
    OBJECT_SOURCE.test(Function.prototype.toString.call(ctor)) &&
    Object.getOwnPropertyDescriptor(ctor, 'prototype')?.value === proto
  );
}

/**
 * A plain object: of prototype `Object.prototype`, of any realm (an iframe,
 * a `vm` context), or none. Property and stagger options, `timeline()`'s
 * defaults (§4.3) and the options of `morph` and `morphPlan` (§5.12) are
 * one. Never throws: a revoked Proxy, or a Proxy whose trap throws, is not
 * one.
 */
export function isPlainObject(v: unknown): v is object {
  if (v === null || typeof v !== 'object') return false;
  try {
    if (Array.isArray(v)) return false;
    const proto = Object.getPrototypeOf(v) as object | null;
    return proto === null || isObjectPrototype(proto);
  } catch {
    return false;
  }
}

/**
 * What `v` is when it is not a plain object, for a build error's "got …"
 * ("a Date", "an array", "a revoked Proxy", "an object of another
 * prototype" for a class instance or a deeper chain), or undefined for a
 * plain object. One prototype read: a caller tests the result rather than
 * calling `isPlainObject` first, so a Proxy whose prototype trap answers two
 * reads differently cannot pass one and be described by the other (Sol).
 */
export function notPlain(v: unknown): string | undefined {
  if (isPlainObject(v)) return undefined;
  return v !== null && typeof v === 'object'
    ? (notOrdinary(v) ?? 'an object of another prototype')
    : shownValue(v);
}

/**
 * An array's entry at index `i` when it is an own one, undefined for a hole
 * or an index only the prototype has: one read, through the descriptor, so
 * a Proxy's `getOwnPropertyDescriptor` trap runs once and its `get` trap not
 * at all, and an accessor index runs its getter once. A caller reads an
 * array option's `length` once and each index once with this, so a Proxy
 * cannot answer two reads differently (§5.12).
 */
export function ownIndex(a: readonly unknown[], i: number): unknown {
  const d = Object.getOwnPropertyDescriptor(a, i);
  return d === undefined ? undefined : describedValue(a, d);
}

/**
 * `o`'s value at `key` when its own descriptor shows the key enumerable,
 * else `absent` (undefined unless given). The descriptor is asked once and
 * the value read from it (`describedValue`: a getter called once, a Proxy's
 * `get` trap not run), not by a check and a separate read, so it is never
 * the prototype's, even where a Proxy deletes the key as it gives its
 * descriptor (#1). `absent` lets a caller tell a missing or non-enumerable
 * key from an undefined value (`ownCopy`).
 */
export function enumerableValue(
  o: object,
  key: PropertyKey,
  absent?: unknown
): unknown {
  return enumerableDescribed(
    o,
    Object.getOwnPropertyDescriptor(o, key),
    absent
  );
}

/**
 * The value a descriptor `d` of `o`'s own gives when it shows the key
 * enumerable, else `absent`: `enumerableValue` with the descriptor asked
 * by the caller, for one that does something between the ask and the read
 * (`readOnce` looks up its cache's `set` there, as it always has).
 */
export function enumerableDescribed(
  o: object,
  d: PropertyDescriptor | undefined,
  absent?: unknown
): unknown {
  return d?.enumerable === true ? describedValue(o, d) : absent;
}

/**
 * The value a descriptor of `o`'s own gives: its `value`, or its getter
 * called on `o`, once (ownIndex, enumerableValue).
 */
export function describedValue(o: object, d: PropertyDescriptor): unknown {
  // Own keys of the descriptor, so an Object.prototype.get is not a getter.
  if (Object.hasOwn(d, 'value')) return d.value as unknown;
  // Reflect.apply, not d.get.call: a getter's own `call` property, or a
  // callable Proxy's, is not read (Sol).
  return Object.hasOwn(d, 'get') && d.get !== undefined
    ? (Reflect.apply(d.get, o, []) as unknown)
    : undefined;
}

/**
 * An array's `length`, read once. Only a Proxy can give one that is not a
 * non-negative integer; that is read as 0, so a comparison with it runs no
 * `valueOf` of the Proxy's.
 */
export function arrayLength(a: readonly unknown[]): number {
  const n: unknown = a.length;
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : 0;
}

/**
 * An array option read once into a copy (§5.12): its `length` once (or `n`,
 * when the caller has read it), then each index once and only as an own
 * entry (`ownIndex`), a hole as undefined. Each entry is passed to `check`
 * as it is read, so a bad entry fails before the rest of a long sparse
 * array is read. A Proxy cannot answer two reads of the length, or of an
 * entry, differently.
 */
export function ownEntries(
  a: readonly unknown[],
  check?: (x: unknown, i: number) => void,
  n: number = arrayLength(a)
): unknown[] {
  const out: unknown[] = [];
  for (let i = 0; i < n; i++) {
    const x = ownIndex(a, i);
    check?.(x, i);
    out.push(x);
  }
  return out;
}

/**
 * An ordinary object (§4.3): any non-null object, of any realm and any
 * prototype, a class instance too, that is not an array, not callable and
 * not a built-in whose data lives in internal slots (a `Date`, `Map`, `Set`,
 * `WeakMap`, `WeakSet`, `RegExp`, typed array, `DataView` or array
 * buffer). The vars, a `fromTo`'s from values, an object keyframe,
 * `timeline()`'s options, `repeat()`'s, `loop()`'s and `spring()`'s
 * options are one;
 * anything else is a build error.
 */
export function checkObject(v: unknown, what: string): void {
  const not =
    v !== null && typeof v === 'object' ? notOrdinary(v) : shownValue(v);
  if (not !== undefined) {
    throw buildError(`${what} must be an object, got ${not}`);
  }
}

/**
 * Refuses any of `keys`, an options object's own enumerable keys read once,
 * that is not in `allowed`: a build error naming `fn` and the key, and
 * listing the keys it takes. Run before any value is read (`ownOptions`,
 * `ownReader`, `ownCopy`'s `check` for a timeline's defaults), so a getter
 * on an unknown key never runs (§4.3). A typo (`yoyos`) is the common case.
 * `note` ends the message.
 */
export function checkKeyList(
  fn: string,
  keys: readonly string[],
  allowed: readonly string[],
  note = ''
): void {
  for (const k of keys) {
    if (!allowed.includes(k)) {
      throw buildError(
        `${fn}: unknown option ${JSON.stringify(k)}; it takes ${allowed.join(', ')}${note}`
      );
    }
  }
}
