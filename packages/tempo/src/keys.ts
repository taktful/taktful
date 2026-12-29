import type { TempoError } from './errors.ts';

/**
 * The six registered keys a plain object may carry (§5.3.1). They change how
 * the object is bound and written, and nothing else: it stays a plain object
 * for binding, capture, precedence, ownership and restore. Registered
 * symbols, so a target made by code that imports another copy of the library,
 * or none, works with any copy; they hold no state (R10).
 */

/**
 * A method the writer calls after each write that changed the object
 * (§5.7), with the write's `DrawInfo`.
 */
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
/**
 * `true` on a target that draws itself after every write, changed or not,
 * while it is bound in the current period (§5.7): a target that follows
 * the writes themselves, such as a media target, which tells a hold from
 * the values it is given. A write draws these last, in the order first
 * bound. A player's reset draws it once more, at the next draw pass, with
 * `DrawInfo.unbound`, when it was bound in the period the reset closed,
 * that pass draws it no other way and it isn't bound again.
 * Each reset draws it once, a reset from inside a draw included. If the
 * player has written anything, dispose draws it once, unbound, at the last
 * time written if still bound or waiting for that extra draw.
 */
export const drawEachWrite: unique symbol = Symbol.for('tempo.drawEachWrite');

/** What a draw is told about the write that made it (§5.7). */
export interface DrawInfo {
  /** The write's time: the player's frame or timer time, the program's time. */
  readonly time: number;
  /**
   * Whether the writes follow a real clock: a player on a clock whose
   * `realTime` is not `false`. A program's writes, a manual clock's and a
   * quantized manual clock's are not.
   */
  readonly realTime: boolean;
  /**
   * Reads the player's clock now, on the same base as `time`, so
   * `now() - time` is how late the draw is running. The same function at
   * every draw of a player on a real clock; absent when `realTime` is
   * `false`, and in a program.
   */
  readonly now?: () => number;
  /**
   * `true` on a player's draw of a target that has no binding in the
   * player's current period, the one its last reset began, whatever the
   * time written: the reset's write and the draws after it, until the
   * target is bound again, and in a frame window the put-back of the
   * painted frame. It also marks the final draws at dispose. Every player
   * sets it, whatever its clock. A program never does. A target that follows
   * the writes (a media target) reads it as the end of the play (§5.7).
   */
  readonly unbound?: boolean;
}

/** A plain object that draws itself after each write that changed it (§5.3.1, §5.7). */
export interface DrawTarget {
  [drawTarget](info?: DrawInfo): void;
  /** The outstanding failure; while set, every write draws the target (§5.7). */
  readonly [drawFailure]?: Error | undefined;
  /**
   * For a target whose draw finds errors only after it returns (§5.3.1):
   * captures the last draw made and returns a promise that resolves, and
   * never rejects, with that draw's failure, or undefined when it succeeded.
   * A verdict belongs to the work a draw starts, not to the draw: a draw
   * that starts no work (its result already shows) gives the standing
   * promise, the last work's, so a host that captures at every frame sees
   * no new promise while nothing new is drawn. A draw whose work is queued
   * behind other work, and is replaced before it starts, settles with the
   * work of the draw that replaced it. Every call that captures the same
   * draw returns the same promise, except that a media target's own work can
   * change it with no draw between: a seek it makes when its source changes,
   * its frame is lost or data comes after a failed wait, and a later seek
   * that shows its frame after a failed one. A promise already taken keeps
   * its result. Before the first draw one promise, resolved with the failure
   * outstanding when the target was made, or, for a target that starts work
   * of its own before any draw (a media target's initial seek), that work's;
   * once disposed one promise,
   * resolved with undefined, while a draw still pending at the disposal
   * resolves with a failure. Calls draw nothing and start no work. A host
   * takes it in the same turn as what it checks, then awaits it (§7). A
   * target whose draw finds every error before it returns has none:
   * `drawFailure`, read after the draw, is its verdict.
   *
   * On a `<video>` or `<audio>` the key is reserved for media targets: a
   * taktful export refuses a graphic whose stage holds one with it.
   */
  [drawVerdict]?(): Promise<TempoError | undefined>;
}

/** A target drawn after every write while bound (§5.7). */
export interface DrawEachWrite {
  readonly [drawEachWrite]: true;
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

/** Whether the target asks to be drawn after every write (§5.7). */
export function drawsEachWrite(t: object): boolean {
  return (t as Partial<DrawEachWrite>)[drawEachWrite] === true;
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
