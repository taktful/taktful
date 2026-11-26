/**
 * The longest delay setTimeout() keeps (longer ones fire at once): the
 * auto-out limit, in the planner and in real time. Here, not in plan.ts,
 * so real time does not import the planner.
 */
export const maxTimeout = 2 ** 31 - 1;

/** Parameters of `playAction()` that pick the target step. */
export interface StepParams {
  goto?: number;
  delta?: number;
}

/**
 * The step `playAction()` goes to, by the rules of the OGraf spec ("Step
 * model" and the `playAction()` table), or `undefined` for the end.
 *
 * - A non-negative integer `goto` wins.
 * - Otherwise `delta` (default 1) is added to the current step, which counts
 *   as -1 in the start state.
 * - The spec types both as numbers. A `goto` or `delta` that is not an
 *   integer number (`"2"`, `1.5`, a negative `goto`) counts as left out, so
 *   `delta: "-1"` moves on by one, as no params do. Unlike data fields,
 *   strings are not converted.
 * - The spec does not define a negative target; it is clamped to step 0,
 *   also from the start state, so a `delta` of 0 or below there takes the
 *   graphic on air at step 0, as `delta: 1` does.
 * - At or past `stepCount` is the end, unless `stepCount` is -1 (unknown).
 *   With `stepCount: 0` every target is the end: such a graphic plays once.
 */
export function resolveTargetStep(
  current: number | undefined,
  stepCount: number,
  { goto, delta }: StepParams = {}
): number | undefined {
  let target: number;
  if (goto !== undefined && Number.isInteger(goto) && goto >= 0) {
    target = goto;
  } else {
    const step = delta !== undefined && Number.isInteger(delta) ? delta : 1;
    target = (current ?? -1) + step;
  }
  target = Math.max(0, target);
  if (stepCount >= 0 && target >= stepCount) return undefined;
  return target;
}
