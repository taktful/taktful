import type { DataOf, GraphicDescriptor } from '@taktful/schema';
import type { EmptyParams, EmptyPayload } from 'ograf';
import type {
  CustomParams,
  GoToTimeParams,
  LoadParams,
  PlayActionResult,
  PlayParams,
  ScheduleParams,
  StopParams,
  UpdateParams,
  ReturnPayload,
} from './protocol.ts';

/**
 * The data a call may carry: any, or part of `D` when it is known. Objects
 * may be given in part at every depth, as the defaults fill in what they
 * leave out; a list is given whole.
 */
type Patch<D> = unknown extends D ? unknown : { [K in keyof D]?: Part<D[K]> };
type Part<T> = T extends readonly unknown[]
  ? T
  : T extends object
    ? { [K in keyof T]?: Part<T[K]> }
    : T;

/**
 * The web component an OGraf renderer loads: what the default export of a
 * graphic's module constructs. The functions of the spec ("Web Component
 * Interface"), with their signatures from it:
 *
 * - every graphic implements `load`, `dispose` and the four actions;
 * - only a graphic with `supportsNonRealTime` must implement `goToTime` and
 *   `setActionsSchedule` (DevTool checks them only then);
 * - the actions and `load` may resolve to `undefined`, which the renderer
 *   treats as `{ statusCode: 200 }`;
 * - `dispose` resolves to a ReturnPayload, as the spec text has it (the
 *   upstream and `ograf` 1.2.1 types also allow `undefined`), so a
 *   hand-written element returns one to implement this interface.
 *
 * Results may carry `result` on the four actions, as the spec text has it
 * (see ReturnPayload). `setActionsSchedule` resolves to the spec's empty
 * payload: `undefined`, or vendor keys only.
 *
 * A play result always has `currentStep`, `undefined` at the end and for
 * `stepCount: 0`, as the spec and its upstream types have it (the
 * installed `ograf` 1.2.1 types it as a required number). DevTool's
 * verifier flags the key in its step tests, where it lags the spec.
 *
 * OgrafGraphic<typeof descriptor> is the element of one graphic;
 * OgrafElement is any graphic's, what a renderer sees.
 */
export interface OgrafElementOf<Data> extends HTMLElement {
  load(params: LoadParams<Patch<Data>>): Promise<ReturnPayload | undefined>;
  dispose(params: EmptyParams): Promise<ReturnPayload>;
  playAction(params: PlayParams): Promise<PlayActionResult>;
  stopAction(params: StopParams): Promise<ReturnPayload | undefined>;
  updateAction(
    params: UpdateParams<Patch<Data>>
  ): Promise<ReturnPayload | undefined>;
  customAction(params: CustomParams): Promise<ReturnPayload | undefined>;
  /** Non-real-time graphics only. */
  goToTime?(params: GoToTimeParams): Promise<ReturnPayload | undefined>;
  /** Non-real-time graphics only. */
  setActionsSchedule?(
    params: ScheduleParams
  ): Promise<EmptyPayload | undefined>;
}

/** The functions only a non-real-time graphic implements, required. */
interface NonRealTime {
  goToTime(params: GoToTimeParams): Promise<ReturnPayload | undefined>;
  setActionsSchedule(params: ScheduleParams): Promise<EmptyPayload | undefined>;
}

/**
 * The element of the graphic `D` describes: its data typed from the schema,
 * and `goToTime` and `setActionsSchedule` required when the descriptor says
 * `supportsNonRealTime: true`.
 *
 *   class LowerThird extends HTMLElement implements OgrafGraphic<typeof descriptor> {}
 */
export type OgrafGraphic<D extends GraphicDescriptor = GraphicDescriptor> =
  OgrafElementOf<DataOf<D>> &
    (D['supportsNonRealTime'] extends true ? NonRealTime : unknown);

/** A graphic's element, whatever its data: what a renderer sees. */
export type OgrafElement = OgrafElementOf<unknown>;

/** The constructor a graphic's module exports by default. */
export type OgrafElementConstructor<
  D extends GraphicDescriptor = GraphicDescriptor,
> = new () => OgrafGraphic<D>;
