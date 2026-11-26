/**
 * `@taktful/core/plan`: the values only non-real time needs, in an entry of
 * its own so the planner stays out of what every graphic loads.
 *
 * - `planSchedule()`, for a graphic that writes the protocol itself and
 *   draws its non-real-time frames from the plan
 *   (examples/own-element/src/text-box-by-hand). Import it where it is
 *   needed, as that graphic does in its non-real-time `load()`. Its types
 *   (`Plan`, `PlanOptions`, …) are in `@taktful/core`.
 * - `statesFrom()`, the frame states a stretch of planning added, for an
 *   adapter that walks the schedule in stretches (tempo's export walk;
 *   packages/core/PLANNING.md). Its types are in `@taktful/core/animator`.
 *
 * The controller imports `schedule.ts` itself on a non-real-time load, so
 * a project builds this entry, schedule.ts and plan.ts into one chunk,
 * `runtime-export`, which real time never fetches.
 */
export { planSchedule } from './plan.ts';
export { statesFrom } from './schedule.ts';
