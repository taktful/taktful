// The web component interface of the spec, typed by the graphic's data.
export type {
  OgrafElement,
  OgrafElementConstructor,
  OgrafElementOf,
  OgrafGraphic,
} from './element.ts';

// The protocol's types and results.
export {
  failure,
  handlerOf,
  ok,
  played,
  UnsupportedError,
  withResult,
  assertNotPromise,
  type CustomParams,
  type GoToTimeParams,
  type InPlaceUpdate,
  type LoadParams,
  type PlayActionResult,
  type PlayParams,
  type RenderType,
  type ReturnPayload,
  type ScheduledAction,
  type ScheduleParams,
  type StopParams,
  type UpdateParams,
} from './protocol.ts';

// The protocol as an object an element owns.
export {
  GraphicController,
  type Animator,
  type AnimatorHost,
  type ControllerOptions,
  type Graphic,
  type GraphicHooks,
} from './controller.ts';
export type { Measure, PlanningPass } from './schedule.ts';

// A graphic from one setup(): the element written for you, or the
// controller for an element of your own.
export {
  createGraphic,
  elementOf,
  forwardOgrafMethods,
  ografElement,
  ografSetup,
  type GraphicOptions,
  type NoExtraHooks,
  type OgrafMethod,
  type OgrafMethods,
  type SetupOptions,
  type SetupResult,
} from './create.ts';

// The toolkit, for writing the protocol by hand.
export { attachStage, type Stage } from './stage.ts';
export { ActionContext, ActionQueue, type AnimationHandle } from './queue.ts';
export { resolveTargetStep, type StepParams } from './steps.ts';
export { GraphicData, PayloadChecker, type MergeResult } from './data.ts';
// The planner's types; planSchedule() itself is in `@taktful/core/plan`,
// so real time does not load the planner.
export type {
  DataChange,
  Plan,
  PlannedSegment,
  PlanOptions,
  Refusal,
  ScheduleState,
  Segment,
  SegmentLengths,
  UpdateMode,
} from './plan.ts';

// Animations without GSAP.
export {
  cssTransition,
  runningAnimations,
  timedAnimation,
  webAnimation,
} from './animation.ts';

// GSAP's eases as CSS, for Web Animations and CSS.
export {
  cssEase,
  cssLinear,
  cssLinearEase,
  type CssEaseName,
  type CssLinearEaseName,
  type CssLinearOptions,
} from './css-ease.ts';

// DOM.
export {
  collectRefs,
  html,
  unsafeHTML,
  within,
  type Within,
} from '@taktful/html';
export {
  loadBudget,
  loadFont,
  loadMedia,
  loadWithin,
  preloadImage,
  type FontSource,
  type LoadBudget,
  type LoadBudgetControl,
  type LoadMediaOptions,
  type LoadWithinResult,
} from './dom.ts';
// A hook's measurement under a style the page doesn't have yet.
export { trialStyles, type TrialStyle } from './trial.ts';
