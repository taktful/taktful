// What an export seek answers past an action live refused (issue 1, item
// 82), for the tests that compare live with export.
import type { ScheduledAction } from '@taktful/core';

/**
 * What an export seek may answer, from live's results for the schedule's
 * actions (in its order): 200 before the first action live refused; at or
 * after it, 200 (an update refused once its first half has played is
 * refused where it goes off air, later than it was called) or that refusal,
 * its status and message, as live answered it (issue 1, item 82), or
 * `differs`, where the test says export answers otherwise. The returned
 * function gives the answer wanted at `t`, given the one the seek gave.
 * Taking 200 at or after the call covers the time between the call and
 * the action's start. With the refusal time known (`refusedAt`), require
 * 200 strictly before it and the refusal from that time on.
 */
export function seekAnswers(
  results: unknown[],
  schedule: readonly ScheduledAction[],
  differs?: { statusCode: number; statusMessage: string },
  refusedAt?: number
): (t: number, answer: unknown) => object {
  const i = results.findIndex((result) => {
    const code = (result as { statusCode?: number } | undefined)?.statusCode;
    return code !== 200 && code !== 500;
  });
  const refused =
    i < 0
      ? undefined
      : (results[i] as { statusCode: number; statusMessage?: string });
  const at = refusedAt ?? schedule[i]?.timestamp ?? Infinity;
  return (t, answer) =>
    t < at ||
    !refused ||
    (refusedAt === undefined &&
      (answer as { statusCode?: number } | undefined)?.statusCode === 200)
      ? { statusCode: 200 }
      : (differs ?? {
          statusCode: refused.statusCode,
          statusMessage: refused.statusMessage,
        });
}
