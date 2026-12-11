export {
  absent,
  Animation,
  at,
  delay,
  duration,
  hold,
  loop,
  marker,
  par,
  repeat,
  reverse,
  seq,
  speed,
  warp,
  type Absent,
  type Compose,
  type Fill,
  type LoopOptions,
  type MapFn,
  type RawValue,
  type RepeatOptions,
} from './anim.ts';
export {
  back,
  cubicBezier,
  eases,
  elastic,
  spring,
  steps,
  type Ease,
  type EaseFn,
  type EaseKind,
  type EaseName,
  type SpringOptions,
  type StepPosition,
} from './ease.ts';
export { hash } from './hash.ts';
export {
  defaultClock,
  nextUp,
  quantize,
  type Clock,
  type Ms,
  type QuantizeOptions,
} from './clock.ts';
export { TempoError, type TempoErrorCode } from './errors.ts';
export {
  acceptsValue,
  discreteProps,
  drawEachWrite,
  drawFailure,
  drawTarget,
  drawVerdict,
  type AcceptsValue,
  type DiscreteProps,
  type DrawEachWrite,
  type DrawInfo,
  type DrawTarget,
} from './keys.ts';
export type { MarkerReport } from './markers.ts';
export {
  createPlayer,
  Player,
  Playback,
  type FrameEvent,
  type Outcome,
  type PlaybackState,
  type PlayerOptions,
} from './player.ts';
export {
  createProgram,
  Program,
  type Mark,
  type Placed,
  type ProgramOptions,
  type ResetHandle,
  type Sample,
  type UpdateResult,
} from './program.ts';
export {
  timeline,
  Timeline,
  type Position,
  type TimelineDefaults,
  type TimelineOptions,
} from './timeline.ts';
export {
  from,
  fromTo,
  set,
  to,
  type Keyframe,
  type PropertyOptions,
  type Stagger,
  type StaggerOptions,
  type Timing,
  type TweenOptions,
  type TweenVars,
} from './tween.ts';
export { formatValue, numberOf, type Value } from './values.ts';
export type { Violation } from './writer.ts';
