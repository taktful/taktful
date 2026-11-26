import type { TempoError } from './errors.ts';

/**
 * The five registered keys a plain object may carry (§5.3.1). They change how
 * the object is bound and written, and nothing else: it stays a plain object
 * for binding, capture, precedence, ownership and restore. Registered
 * symbols, so a target made by code that imports another copy of the library,
 * or none, works with any copy; they hold no state (R10).
 */

/** A method the writer calls after each write that changed the object (§5.7). */
export const drawTarget: unique symbol = Symbol.for('tempo.draw');
/** A getter for the failure that keeps the object's canvas stale (§5.3.1). */
export const drawFailure: unique symbol = Symbol.for('tempo.drawFailure');
/**
 * A method that captures the object's last draw and gives a promise of its
 * verdict, for a draw whose errors come later (§5.3.1). Only hosts call it.
 */
export const drawVerdict: unique symbol = Symbol.for('tempo.drawVerdict');
/** The names of properties that never interpolate and stay as written. */
export const discreteProps: unique symbol = Symbol.for('tempo.discrete');
/** `(prop, value) => void`, called at bind; a throw is a bind error. */
export const acceptsValue: unique symbol = Symbol.for('tempo.accepts');

/** A plain object that draws itself after each write that changed it (§5.3.1, §5.7). */
export interface DrawTarget {
  [drawTarget](): void;
  /** The outstanding failure; while set, every write draws the target (§5.7). */
  readonly [drawFailure]?: Error | undefined;
  /**
   * For a target whose draw finds errors only after it returns (§5.3.1):
   * captures the last draw made and returns a promise that resolves, and
   * never rejects, with that draw's failure, or undefined when it succeeded.
   * Every call that captures the same draw returns the same promise; before
   * the first draw one promise, resolved with the failure outstanding when
   * the target was made; once disposed one promise, resolved with
   * undefined, while a draw still pending at the disposal resolves with a
   * failure. Calls draw nothing. A host takes it in the same turn as what
   * it checks, then awaits it (§7). A target whose draw finds every error
   * before it returns has none: `drawFailure`, read after the draw, is its
   * verdict.
   */
  [drawVerdict]?(): Promise<TempoError | undefined>;
}

/** A plain object whose named properties never interpolate and stay as written (§5.3.1). */
export interface DiscreteProps {
  readonly [discreteProps]: ReadonlySet<string>;
}

/** A plain object that checks authored values and baselines at bind; a throw is a bind error (§5.3.1). */
export interface AcceptsValue {
  [acceptsValue](prop: string, value: number | string | boolean): void;
}

export function drawsItself(t: object): t is DrawTarget {
  return typeof (t as Partial<DrawTarget>)[drawTarget] === 'function';
}

/** Whether `prop` is one of the object's discrete properties, read at bind. */
export function isDiscreteProp(t: object, prop: string): boolean {
  const set = (t as Partial<DiscreteProps>)[discreteProps];
  return !!set && typeof set.has === 'function' && set.has(prop);
}

/** The object's value check, or undefined. */
export function valueCheck(
  t: object
): ((prop: string, value: number | string | boolean) => void) | undefined {
  const f = (t as Partial<AcceptsValue>)[acceptsValue];
  return typeof f === 'function' ? f.bind(t) : undefined;
}
