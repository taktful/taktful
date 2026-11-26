import {
  ActionQueue,
  attachStage,
  collectRefs,
  createPlayer,
  createProgram,
  failure,
  GraphicData,
  html,
  ok,
  played,
  resolveTargetStep,
  tempoHandle,
  timeline,
  UnsupportedError,
  type ActionContext,
  type AnimationHandle,
  type Clock,
  type CustomParams,
  type GoToTimeParams,
  type LoadParams,
  type OgrafGraphic,
  type PlayActionResult,
  type Playback,
  type Player,
  type PlayParams,
  type Program,
  type RenderType,
  type ReturnPayload,
  type ScheduledAction,
  type ScheduleParams,
  type StopParams,
  type UpdateParams,
} from 'taktful';
import type { planSchedule } from 'taktful/plan';
import offAir from '../shared/off-air.css?inline';
import styles from '../shared/text-box.css?inline';
import descriptor, { type Data } from './manifest.ts';

const TAKE_MS = 500;
const TAKEOUT_MS = 400;

/**
 * The text box, with the OGraf protocol written out by hand from the
 * toolkit, without a controller. Every decision is in this file:
 *
 * - the stage, from `attachStage()`;
 * - the data, merged and checked by `GraphicData`;
 * - one action at a time, with a newer one skipping an older ahead, by
 *   `ActionQueue`; the step, from `resolveTargetStep()`;
 * - the results, from `ok()`, `played()` and `failure()`;
 * - real time on a tempo player, what follows an animation placed at its
 *   end with `player.after()`; non-real time from `planSchedule()`, as the
 *   live queue plays, on a manual tempo program, so each frame is the one
 *   real time showed. The planner is imported by a non-real-time `load()`
 *   (`taktful/plan`), so real time does not load it.
 *
 * The stylesheet is the state off air; a reset puts back what tempo wrote.
 * The tempo adapter, which `taktful` re-exports, does all of this for a
 * controller; of it, this uses `tempoHandle()`, the handle the queue waits
 * for and cuts short.
 */
export default class TextBox
  extends HTMLElement
  implements OgrafGraphic<typeof descriptor>
{
  readonly #stage = attachStage(this, descriptor.resolution, styles + offAir);
  readonly #store = new GraphicData(descriptor.schema);
  readonly #queue = new ActionQueue();
  readonly #refs = collectRefs(
    html`<div data-ref="box" class="box"><span data-ref="text"></span></div>`,
    { box: HTMLDivElement, text: HTMLSpanElement }
  );
  #data: Data = this.#store.defaults;
  /** 0 on air, undefined off air: a text box has one step. */
  #step: number | undefined;
  /** `loading`: a load() waits for the planner; a second one is refused. */
  #state: 'new' | 'loading' | 'loaded' | 'disposed' = 'new';
  #loading: Promise<unknown> = Promise.resolve();
  #disposing: Promise<ReturnPayload> | undefined;
  #renderType: RenderType = 'realtime';
  #schedule: ScheduledAction[] = [];
  #lastSeek: number | undefined;
  /** Real time. */
  #player: Player | undefined;
  /** Non-real time. */
  #program: Program | undefined;
  /** Non-real time: the planner, imported by load(). */
  #planSchedule: typeof planSchedule | undefined;

  // ------------------------------------------------------------- drawing

  #render(data: Data) {
    this.#refs.text.textContent = data.text;
    this.#refs.box.style.setProperty('--accent', data.color);
  }

  #take() {
    return timeline().to(this.#refs.box, {
      opacity: 1,
      x: 0,
      duration: TAKE_MS,
      ease: 'outQuart',
    });
  }

  #takeout() {
    return timeline().to(this.#refs.box, {
      opacity: 0,
      x: 40,
      duration: TAKEOUT_MS,
      ease: 'inQuart',
    });
  }

  // ----------------------------------------------------------- real time

  /**
   * A command to the player. Through `outside()`, which runs it at once,
   * or after the frame being painted when called from inside one (a
   * promise continuation can be).
   */
  async #live<R>(command: (player: Player) => R): Promise<R> {
    const player = this.#player!;
    const result = await player.outside(() => command(player));
    // Dropped: disposed meanwhile.
    if (result === undefined && this.#state === 'disposed') {
      throw new UnsupportedError('Disposed', 409);
    }
    return result as R;
  }

  /**
   * What the queue waits for and cuts short: finished at the time of the
   * newer action that cuts it short.
   */
  #handle(playback: Playback): AnimationHandle {
    return tempoHandle(this.#player!, playback);
  }

  /** Off air, with the data in place. */
  #offAir(player: Player) {
    player.reset();
    player.update(() => this.#render(this.#data));
  }

  // ------------------------------------------------------------ protocol

  // docs:start load
  load(params: LoadParams<Partial<Data>>): Promise<ReturnPayload> {
    if (this.#state !== 'new') {
      return Promise.resolve({ statusCode: 409, statusMessage: 'Not new' });
    }
    // Before the import a non-real-time load waits for: a second load()
    // meanwhile is refused, as after.
    this.#state = 'loading';
    // Kept, so dispose() can wait for it.
    const loading = this.#load(params);
    this.#loading = loading;
    return loading;
  }

  async #load(params: LoadParams<Partial<Data>>): Promise<ReturnPayload> {
    // Refused, the element stays new (unless disposed meanwhile).
    const refuse = (error: unknown) => {
      if (this.#state === 'loading') this.#state = 'new';
      return failure(error);
    };
    // A renderer always passes params; anything else is refused, not thrown.
    const { data, renderType, renderCharacteristics } = params ?? {};
    if (renderType !== 'realtime' && renderType !== 'non-realtime') {
      return refuse(new UnsupportedError(`Unknown renderType ${renderType}`));
    }
    if (renderType === 'realtime' && !descriptor.supportsRealTime) {
      return refuse(new UnsupportedError('Real-time not supported'));
    }
    if (renderType === 'non-realtime' && !descriptor.supportsNonRealTime) {
      return refuse(new UnsupportedError('Non-real-time not supported'));
    }
    if (renderType === 'non-realtime') {
      // Before anything is written: the data, the render type, the stage.
      try {
        ({ planSchedule: this.#planSchedule } = await import('taktful/plan'));
      } catch (error) {
        return refuse(error);
      }
      // dispose() was called meanwhile: it tears down once this returns.
      if (this.#state === 'disposed') {
        return { statusCode: 409, statusMessage: 'Disposed during load()' };
      }
    }
    const merged = this.#store.merge(this.#store.defaults, data);
    this.#data = merged.data;
    this.#renderType = renderType;
    this.#stage.observe(renderCharacteristics?.resolution);
    this.#stage.element.append(this.#refs.box);
    this.#render(this.#data);
    if (renderType === 'realtime') {
      // A renderer that owns a clock (the station's, or a test's) may pass
      // it as a vendor key; tempo's own clock otherwise.
      const clock = (renderCharacteristics as { v_clock?: Clock } | undefined)
        ?.v_clock;
      this.#player = createPlayer({ clock });
    }
    // dispose() was called meanwhile: it tears down once this returns.
    if (this.#state === 'disposed') {
      return { statusCode: 409, statusMessage: 'Disposed during load()' };
    }
    this.#state = 'loaded';
    return ok(merged.problems);
  }
  // docs:end load

  /** A second call resolves with the first, once everything is torn down. */
  dispose(): Promise<ReturnPayload> {
    this.#disposing ??= this.#dispose();
    return this.#disposing;
  }

  async #dispose(): Promise<ReturnPayload> {
    this.#state = 'disposed';
    this.#queue.supersedeAll();
    await this.#loading;
    await this.#queue.idle();
    this.#player?.dispose();
    this.#program?.restore();
    this.#stage.disconnect();
    this.#stage.element.replaceChildren();
    return ok();
  }

  /** Run an action in the queue, refusing it when it cannot run. */
  #act<T extends ReturnPayload>(
    skipAnimation: boolean | undefined,
    action: (ctx: ActionContext) => Promise<T>
  ): Promise<T | ReturnPayload> {
    if (this.#state !== 'loaded') {
      return Promise.resolve({ statusCode: 409, statusMessage: 'Not loaded' });
    }
    if (this.#renderType !== 'realtime') {
      return Promise.resolve({
        statusCode: 409,
        statusMessage: 'Rendering non-real-time: use setActionsSchedule()',
      });
    }
    return this.#queue.run(Boolean(skipAnimation), async (ctx) => {
      try {
        return await action(ctx);
      } catch (error) {
        // Whatever happened, start again from off air.
        this.#step = undefined;
        await this.#live((p) => this.#offAir(p)).catch(() => {});
        return failure(error);
      }
    });
  }

  async #out(ctx: ActionContext) {
    if (this.#step === undefined) return;
    // Off air exactly at the takeout's end, where non-real time puts it.
    const [takeout, rested] = await this.#live((p) => {
      const takeout = p.play(this.#takeout());
      return [takeout, p.after(takeout, () => p.reset())] as const;
    });
    await ctx.animate(this.#handle(takeout));
    await rested;
    this.#step = undefined;
  }

  playAction(params: PlayParams = {}): Promise<PlayActionResult> {
    params ??= {};
    return this.#act(params.skipAnimation, async (ctx) => {
      const target = resolveTargetStep(
        this.#step,
        descriptor.stepCount,
        params
      );
      if (target === undefined) {
        await this.#out(ctx);
        return played(undefined);
      }
      if (this.#step === undefined) {
        const take = await this.#live((p) => p.play(this.#take()));
        await ctx.animate(this.#handle(take));
        this.#step = target;
      }
      return played(target);
    }).then((payload) =>
      // Refused or failed too, a play says where it left the graphic.
      'currentStep' in payload
        ? (payload as PlayActionResult)
        : { ...payload, currentStep: this.#step }
    );
  }

  stopAction(params: StopParams = {}): Promise<ReturnPayload> {
    return this.#act(params?.skipAnimation, async (ctx) => {
      await this.#out(ctx);
      return ok();
    });
  }

  updateAction(params: UpdateParams<Partial<Data>> = { data: {} }) {
    const { data, skipAnimation } = params ?? { data: {} };
    return this.#act(skipAnimation, async (ctx) => {
      const prev = this.#data;
      const merged = this.#store.merge(prev, data);
      // Nothing changed (or only invalid fields): nothing to animate.
      if (JSON.stringify(merged.data) === JSON.stringify(prev)) {
        return ok(merged.problems);
      }
      this.#data = merged.data;
      try {
        if (this.#step === undefined) {
          await this.#live((p) => p.update(() => this.#render(this.#data)));
        } else {
          // On air: out with the old text, and at the takeout's end, off
          // air, the new text, and in again.
          const [takeout, next] = await this.#live((p) => {
            const takeout = p.play(this.#takeout());
            const next = p.after(takeout, () => {
              this.#offAir(p);
              return p.play(this.#take());
            });
            return [takeout, next] as const;
          });
          await ctx.animate(this.#handle(takeout));
          const take = await next;
          if (take) await ctx.animate(this.#handle(take));
        }
      } catch (error) {
        // Back to the data last shown without failing; #act() goes off air.
        this.#data = prev;
        throw error;
      }
      return ok(merged.problems);
    });
  }

  /**
   * A text box declares no custom action: each is refused before it is
   * queued, so it cuts nothing short, as a controller refuses one it does
   * not declare.
   */
  async customAction(params?: CustomParams): Promise<ReturnPayload> {
    return failure(
      new UnsupportedError(`No custom action "${String(params?.id)}"`)
    );
  }

  // ------------------------------------------------------- non-real time

  /** Resolves to the spec's empty payload; rejects in real time. */
  async setActionsSchedule(params?: ScheduleParams): Promise<undefined> {
    if (this.#state !== 'loaded') {
      throw new UnsupportedError('Not loaded', 409);
    }
    if (this.#renderType !== 'non-realtime') {
      throw new UnsupportedError('Rendering real-time', 409);
    }
    // As given: planSchedule() sorts it and leaves out what it cannot use.
    this.#schedule = Array.isArray(params?.schedule)
      ? [...params.schedule]
      : [];
    // A renderer need not seek to the same time again; draw it now.
    if (this.#lastSeek !== undefined) this.#frame(this.#lastSeek);
    return undefined;
  }

  // docs:start goToTime
  async goToTime(params?: GoToTimeParams): Promise<ReturnPayload> {
    if (this.#state !== 'loaded') {
      return { statusCode: 409, statusMessage: 'Not loaded' };
    }
    if (this.#renderType !== 'non-realtime') {
      return { statusCode: 409, statusMessage: 'Rendering real-time' };
    }
    const timestamp = params?.timestamp;
    if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) {
      return { statusCode: 400, statusMessage: 'goToTime() needs a timestamp' };
    }
    this.#lastSeek = timestamp;
    this.#frame(timestamp);
    return ok();
  }

  /**
   * The frame at `ms`. The plan says when each animation starts and where
   * a newer action cuts one short, as the live queue plays; a manual
   * program, built again for each frame, places them there.
   */
  #frame(ms: number) {
    const plan = this.#planSchedule!({
      // Custom actions left out, as customAction() refuses them before the
      // queue (and as a controller's schedule leaves out undeclared ones):
      // in the plan, every entry cuts short what runs.
      entries: this.#schedule.filter(
        (entry) => entry?.action?.type !== 'customAction'
      ),
      initial: this.#data,
      stepCount: descriptor.stepCount,
      merge: (data, patch) => this.#store.merge(data, patch).data,
      hold: () => 0,
      // An update on air takes out and in again, as updateAction() does.
      update: () => 'retake',
      supersede: true,
      duration: (segment) =>
        segment.kind === 'take'
          ? TAKE_MS
          : segment.kind === 'takeout'
            ? TAKEOUT_MS
            : undefined,
    });
    const program = (this.#program ??= createProgram());
    program.restore();
    program.truncate();
    for (const segment of plan.segments) {
      if (segment.start > ms) break;
      const anim =
        segment.kind === 'take'
          ? this.#take()
          : segment.kind === 'takeout'
            ? this.#takeout()
            : undefined;
      if (!anim) continue;
      const end = segment.start + segment.duration;
      const placed = program.place(anim, { at: segment.start });
      // Skipped, or cut short by a newer action: at its end there.
      if (segment.skip || segment.superseded) {
        program.finish(placed, { at: end });
      }
      // Off air at the end of every takeout, a retake's too.
      if (segment.kind === 'takeout' && end <= ms) program.reset({ at: end });
    }
    program.write(ms);
    this.#render(plan.dataAt(ms));
  }
  // docs:end goToTime
}
