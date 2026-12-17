// For animator authors: what an adapter for an animation library needs that
// the package's entry does not export. The GSAP, Web Animations and tempo
// adapters import core through `@taktful/core` and this entry only.
//
// An adapter in short, as `gsapAnimator` (packages/gsap-adapter/src/gsap.ts)
// and `waapiAnimator` (packages/waapi-adapter/src/waapi.ts) do it:
//
//   import { GraphicController, type Animator, type AnimatorHost }
//     from '@taktful/core';
//   import { replay, type ReplayParts } from '@taktful/core/animator';
//   import type { GraphicDescriptor } from '@taktful/schema';
//
//   // The controller calls the factory with an AnimatorHost: the graphic's
//   // stage, its hooks once load() ran them, and the frame state.
//   function myAnimator<D extends GraphicDescriptor>(
//     graphic: AnimatorHost<D, MyAnimation>
//   ): Animator<MyAnimation> {
//     const parts: ReplayParts<MyAnimation, MyPart> = {
//       build, length, place, toEnd, revert,
//     };
//     // toHandle plays real time; replay() gives seek() and teardown()
//     // for non-real time, drawing each part with `parts`.
//     return { toHandle, ...replay(graphic, parts) };
//   }
//
//   // Code only one render type needs can load in load(), before
//   // setup(): `beforeSetup()` returns a promise the load waits for, or
//   // undefined to go on at once. Tempo imports its export walk so, on a
//   // non-real-time load only (docs/pages/tempo-graphics.html,
//   // "What loads when"). It keeps the module and makes the walk at its first
//   // use, in non-real time only: the walk reads `graphic.planning`,
//   // which exists only once the controller's own import of the planner
//   // has settled too, from setup() on.
//   //   let mod: typeof import('./export.ts') | undefined;
//   //   let walk: Walk | undefined;
//   //   const exp = () => (walk ??= mod!.nonRealTime(graphic, hooks));
//   //   beforeSetup: () => graphic.renderType === 'non-realtime'
//   //     ? import('./export.ts').then((m) => { mod = m; })
//   //     : undefined,
//
//   // A graphic's controller takes the factory as its animator:
//   new GraphicController(host, descriptor, {
//     ...options,
//     animator: myAnimator,
//   });

// Replay: a non-real-time frame built by replaying every hook from the
// start, with the library drawing each part. The GSAP and Web Animations
// adapters pass their library's ReplayParts to replay().
export { replay, type ReplayParts } from './replay.ts';

// An in-place update's `whileOnAir`, checked: an export walk that asks
// `update()` itself reads it as the controller does.
export { whileOnAirOf } from './protocol.ts';

// A hook can throw anything. Classify and describe it as the controller does.
export { isErrorOf, thrownMessage } from './protocol.ts';

// Planning in stretches (plan.ts): the planner a walk gets from the host's
// stretch planning, a frame state, and the refusals the planning's check
// reports. The tempo adapter walks the schedule with them; `statesFrom()`,
// the frame states a stretch added, is a value of the planner's and comes
// from `@taktful/core/plan`.
// This half is tempo's own and may change before a release.
export type { Planner } from './plan.ts';
export type { FrameState, Refused } from './schedule.ts';

// trialStyles()'s bridge to a stage watch: the registry a watch adds itself
// to while it observes, shared through the window by every copy of core.
export { trialWatches, type TrialWatch } from './trial.ts';
