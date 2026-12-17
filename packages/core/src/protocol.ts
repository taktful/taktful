import type { GraphicsAPI, ReturnPayload as OgrafReturnPayload } from 'ograf';

/**
 * The parameter and result types of the OGraf protocol, and the helpers to
 * build results. Shared by every way of writing a graphic, including one that
 * implements the protocol entirely by hand.
 */

type Graphic = GraphicsAPI.Graphic;
/** `load()`'s parameters; `D` types the data, as the manifest's schema does. */
export type LoadParams<D = unknown> = Parameters<Graphic['load']>[0] & {
  data?: D;
};
export type PlayParams = Parameters<Graphic['playAction']>[0];
export type StopParams = Parameters<Graphic['stopAction']>[0];
/** `updateAction()`'s parameters; the data may be partial. */
export type UpdateParams<D = unknown> = Parameters<
  Graphic['updateAction']
>[0] & {
  data: D;
};
export type CustomParams = Parameters<Graphic['customAction']>[0];
export type GoToTimeParams = Parameters<Graphic['goToTime']>[0];
export type ScheduleParams = Parameters<Graphic['setActionsSchedule']>[0];
export type ScheduledAction = ScheduleParams['schedule'][number];
export type RenderType = LoadParams['renderType'];
/**
 * What an action resolves to: `statusCode`, `statusMessage`, and `result`,
 * "an optional Graphics-specific response object". The spec has `result`
 * on all four actions; the official TypeScript types leave it out, which
 * the Working Group calls unintentional (ebu/ograf#82).
 */
export type ReturnPayload = OgrafReturnPayload & { result?: unknown };

/**
 * What `playAction()` resolves to: a return payload with `currentStep`, the
 * step after the play ran, `undefined` at the end and for `stepCount: 0`.
 * The key is always there, as the spec's types have it.
 */
export type PlayActionResult = ReturnPayload & {
  currentStep: number | undefined;
};

/**
 * Thrown by a hook: the caller asked for something the graphic lacks. A
 * `result` goes into the refused action's return payload, to say more
 * than the message can (the values it would accept).
 */
export class UnsupportedError extends Error {
  readonly statusCode: number;
  readonly result: unknown;

  constructor(message: string, statusCode = 400, result?: unknown) {
    super(message);
    this.statusCode = statusCode;
    this.result = result;
  }
}

/**
 * The handler for custom action `id` in `actions`: an own function only, so
 * an action named like an Object method ("toString") needs its own handler.
 * Bound to `actions`, so a handler written as a method can call another as
 * `this.other()`. TypeScript does not resolve that `this` in a setup's
 * returned hooks; there, keep the actions in a const and call it by name.
 */
export function handlerOf<F extends (...args: never[]) => unknown>(
  actions: object | undefined,
  id: string
): F | undefined {
  if (!actions || !Object.hasOwn(actions, id)) return undefined;
  const handler = (actions as Record<string, unknown>)[id];
  return typeof handler === 'function'
    ? ((handler as F).bind(actions) as F)
    : undefined;
}

/**
 * Hooks are synchronous: async work goes in `build` or `prepare`, which
 * the controller awaits. A hook that returns a Promise is a mistake that
 * would otherwise fail obscurely (as a handle without `finish()`, or a
 * timeline that counts as done at once).
 */
export function assertNotPromise(value: unknown, where: string): void {
  if (value instanceof Promise) {
    // Its rejection, if any, is part of this error, not unhandled.
    value.catch(() => undefined);
    throw new Error(
      `${where} returned a Promise: hooks are synchronous; do async work in build() or prepare(), and set a result before returning`
    );
  }
}

/** `payload` with `result`, or without the key when `result` is undefined. */
export const withResult = <T extends ReturnPayload>(
  payload: T,
  result: unknown
): T => (result === undefined ? payload : { ...payload, result });

/** Success, with any problems with the data in `statusMessage`. */
export const ok = (problems: string[] = []): ReturnPayload =>
  problems.length > 0
    ? { statusCode: 200, statusMessage: problems.join('; ') }
    : { statusCode: 200 };

/** A successful play, at `currentStep`. */
export const played = (currentStep: number | undefined): PlayActionResult => ({
  statusCode: 200,
  currentStep,
});

// A hook can throw a Proxy whose prototype cannot be read. Even checking
// for a refusal must not replace the thrown value with the trap's error.
export function isErrorOf<T extends Error>(
  error: unknown,
  type: new (...args: never[]) => T
): error is T {
  try {
    return error instanceof type;
  } catch {
    return false;
  }
}

/** As in tempo, guard the prototype, message getter and string conversion. */
export function thrownMessage(error: unknown): string {
  try {
    return String(error instanceof Error ? error.message : error);
  } catch {
    return `a thrown ${typeof error} whose message cannot be read`;
  }
}

/** A refusal (UnsupportedError: its status) or a failure (500). */
export const failure = (error: unknown): ReturnPayload => {
  if (isErrorOf(error, UnsupportedError)) {
    let statusCode: number;
    try {
      statusCode = error.statusCode;
    } catch {
      // A refusal even if its code cannot be read. Use the default.
      statusCode = 400;
    }
    return { statusCode, statusMessage: thrownMessage(error) };
  }
  console.error(error);
  return {
    statusCode: 500,
    statusMessage: thrownMessage(error),
  };
};

/** A refused action keeps its answer even if the optional result throws. */
export function refusedAction(error: UnsupportedError): ReturnPayload {
  const answer = failure(error);
  try {
    return withResult(answer, error.result);
  } catch {
    return answer;
  }
}

/**
 * New data shown in place, without a takeout and a take: `out` animates the
 * old data away, then the new data is rendered, then `in` animates it in.
 * Either may be left out; `{}` renders without animating.
 */
export interface InPlaceUpdate<R> {
  out?: () => R | undefined;
  in?: () => R | undefined;
  /**
   * What the `whileOnAir()` hook built: `'restart'` (the default) lets it
   * go at the render and builds `whileOnAir(next)`, starting with `in`;
   * `'keep'` leaves it running as it is (where and when it was placed,
   * what it captured, what it fills). `'stop'` lets it go at the render.
   * Neither calls the hook. A stopped loop stays stopped through `'keep'`
   * and `'stop'` until a restart or the next take. Any other value fails
   * the update.
   */
  whileOnAir?: 'restart' | 'keep' | 'stop';
  /**
   * The update's own animation, built at the render, after the loop and
   * before `in`, all starting at one time. Not waited for: the update
   * answers when `in` ends. No later in-place update cuts it, even one
   * that stops the loop. It runs through the takeout and is let go of at the
   * takeout's end, with the rest of what plays on air (and at a retake,
   * going off air, a failure, and dispose). skipAnimation draws it at its
   * end when it ends by itself (its handle's `ends()`), and leaves one that
   * repeats for ever running.
   */
  onAir?: () => R | undefined;
}

/**
 * The `whileOnAir` of an in-place update's result, `'restart'` when left
 * out. Any other value throws a TypeError: read where the result is
 * (live, in the plan and in export), before `out` runs.
 */
export const whileOnAirOf = (
  update: InPlaceUpdate<unknown>,
  where: string
): 'restart' | 'keep' | 'stop' => {
  const mode: unknown = update.whileOnAir;
  if (mode === undefined || mode === 'restart') return 'restart';
  if (mode === 'keep' || mode === 'stop') return mode;
  throw new TypeError(
    `${where} returned whileOnAir: ${typeof mode === 'string' ? `'${mode}'` : String(mode)}; it is 'restart', 'keep', 'stop' or left out`
  );
};
