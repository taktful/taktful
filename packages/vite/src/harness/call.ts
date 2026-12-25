/** What became of a call to a graphic. */
export type CallOutcome =
  | { done: true; result: unknown }
  | {
      done: false;
      /**
       * `threw`: the method threw or its promise was rejected. `missing`: the
       * element has no such method. `not-mounted`: there was no graphic ready
       * for the call, or it was replaced before it was ready.
       */
      kind: 'threw' | 'missing' | 'not-mounted';
      error: unknown;
    };

/**
 * Whether the graphic did what it was asked: the call is done, and its
 * result has no `statusCode` or one below 300. A result of 400, 409 or 500 is
 * done but not a success; `undefined`, which an element not built on taktful
 * may give, is one.
 */
export function succeeded(outcome: CallOutcome): boolean {
  if (!outcome.done) return false;
  const status = (outcome.result as { statusCode?: number } | null | undefined)
    ?.statusCode;
  return status === undefined || status < 300;
}

/** The `statusMessage` of a result, when it has one with something in it. */
export function messageOf(outcome: CallOutcome): string | undefined {
  if (!outcome.done) return undefined;
  const message = (
    outcome.result as { statusMessage?: unknown } | null | undefined
  )?.statusMessage;
  return typeof message === 'string' && message !== '' ? message : undefined;
}

/** Calls `element[method](params)`. Never rejects. */
export async function callElement(
  element: object,
  method: string,
  params?: unknown
): Promise<CallOutcome> {
  try {
    const fn = (element as Record<string, unknown>)[method];
    if (typeof fn !== 'function') {
      const error = new Error(`The graphic has no ${method}()`);
      return { done: false, kind: 'missing', error };
    }
    return { done: true, result: await fn.call(element, params) };
  } catch (error) {
    return { done: false, kind: 'threw', error };
  }
}
