/**
 * Mounts a graphic the way OGraf DevTool does
 * (ograf-devtool/client/src/renderer/LayerHandler.js and ResourceProvider.js):
 * a layer filling the container, optionally a shadow root on it, the
 * element defined under a fresh tag and sized 100% by inline style, then
 * `load()`. Used by the harness and, through `testing.ts`, by tests of
 * built graphics.
 */

import type { OgrafElement, RenderType } from '@taktful/core';
import type { Resolution } from '@taktful/schema';

export type { RenderType, Resolution };
export type ShadowMode = 'none' | 'open' | 'closed';

export interface MountOptions {
  container: HTMLElement;
  shadowMode?: ShadowMode;
  renderType?: RenderType;
  resolution?: Resolution;
  data?: unknown;
  /**
   * A clock the renderer owns, handed to the graphic as
   * `renderCharacteristics.v_clock` (tempo graphics run on it).
   */
  clock?: unknown;
  /**
   * More `renderCharacteristics`: vendor keys a test hands the graphic,
   * such as tempo's `v_tempoCheckpoints` and `v_tempoProbe`.
   */
  characteristics?: Record<string, unknown>;
}

export interface Mounted {
  element: OgrafElement;
  loadResult: unknown;
  unmount(): Promise<void>;
}

let count = 0;

/**
 * Rejects when the graphic cannot be made or its `load()` fails; its layer is
 * then removed and the element disposed of.
 */
export async function mountGraphic(
  graphicClass: CustomElementConstructor,
  {
    container,
    shadowMode = 'none',
    renderType = 'realtime',
    resolution = { width: 1920, height: 1080 },
    data,
    clock,
    characteristics,
  }: MountOptions
): Promise<Mounted> {
  // A class can be defined once; a subclass per mount lets the harness mount
  // the same module again, as DevTool does by importing it again.
  const tag = `graphic-component${++count}`;
  customElements.define(tag, class extends graphicClass {});

  const layer = document.createElement('div');
  layer.setAttribute('drawable', '');
  Object.assign(layer.style, {
    position: 'absolute',
    top: '0px',
    left: '0px',
    width: '100%',
    height: '100%',
  });
  const root: ParentNode =
    shadowMode === 'none' ? layer : layer.attachShadow({ mode: shadowMode });
  container.append(layer);

  let element: OgrafElement | undefined;
  try {
    element = document.createElement(tag) as OgrafElement;
    element.setAttribute('drawable', '');
    Object.assign(element.style, {
      display: 'block',
      width: '100%',
      height: '100%',
    });
    root.append(element);

    const loadResult = await element.load({
      renderType,
      data,
      renderCharacteristics: {
        resolution: { ...resolution },
        v_environment: 'taktful',
        ...(clock !== undefined && { v_clock: clock }),
        ...characteristics,
      },
    });
    return mounted(layer, element, loadResult);
  } catch (error) {
    layer.remove();
    // Not waited for, and its own failure left out: the load's is the one to
    // know about.
    void (async () => element?.dispose({}))().catch(() => {});
    throw error;
  }
}

const mounted = (
  layer: HTMLElement,
  element: OgrafElement,
  loadResult: unknown
): Mounted => ({
  element,
  loadResult,
  // Removed first, then disposed: the spec's types say dispose() comes
  // after the renderer has unloaded the graphic from the DOM.
  async unmount() {
    layer.remove();
    await element.dispose({});
  },
});

/**
 * A clock a test moves by hand, in the shape of tempo's Clock: frames on a
 * grid of `frameMs` (default 20 ms, 50 fps), timers at their own times
 * (before a frame at the same time), the frame window ended right after
 * each frame, and the page's own tasks run between steps, so promise
 * continuations and `prepare` work happen while the clock stands still.
 * Frames are painted only on the grid: `advance(to)` to a time off it
 * paints none there. A grid time is rounded to the nanosecond (1e-6 ms), so
 * 60 fps (`1000 / 60`) has its third frame at 50, not a hair past it.
 */
export interface ManualClock {
  /** Not real time: a media target seeks each frame on it (tempo's `Clock.realTime`). */
  readonly realTime: false;
  now(): number;
  frame(cb: (now: number) => void): () => void;
  timeout(at: number, cb: () => void): () => void;
  afterFrame(cb: () => void): void;
  /**
   * Move to `to`; `painted(t)` runs after each frame, as it is painted,
   * before the `afterFrame` callbacks, which run also when it throws. A
   * promise it returns is awaited after them, before the next step; nothing
   * returned is not awaited, nor is anything else that is not a promise
   * (a thenable included: its `then` is never read).
   * Every `afterFrame` callback runs, the first throw kept. When the read
   * fails and a callback throws too,
   * `advance()` rejects with an `AggregateError` of both, the read's first.
   *
   * `holdFrame: true` stops before the frame at `to`, when `to` is on the
   * grid: the clock stands at `to`, its timers due there have run, and the
   * frame is painted first by the next `advance()`. A call made in between
   * is then drawn in that frame, as a call at a frame's time is in export
   * (`goToTime()` applies an action at its time) and in live play on a
   * real clock, where a frame drawn after a call has a later time.
   */
  advance(
    to: number,
    painted?: (time: number) => void | Promise<void>,
    options?: { holdFrame?: boolean }
  ): Promise<void>;
}

/**
 * A frame's read and an `afterFrame` callback that both failed: the read's
 * failure (a draw, the one a host needs) first, the callback's second, and
 * both in the message, which reading cannot throw.
 */
function bothFailed(drawError: unknown, callbackError: unknown) {
  const messageOf = (error: unknown) => {
    try {
      return error instanceof Error ? String(error.message) : String(error);
    } catch {
      return `a thrown ${typeof error} whose message cannot be read`;
    }
  };
  return new AggregateError(
    [drawError, callbackError],
    `${messageOf(drawError)} (an afterFrame callback threw as well: ${messageOf(callbackError)})`
  );
}

/** Taken at import: observing painted's promise reads no then of its own. */
const promiseThen = Promise.prototype.then;

export function manualClock(frameMs = 20): ManualClock {
  if (!(
    typeof frameMs === 'number' &&
    frameMs > 0 &&
    Number.isFinite(frameMs)
  )) {
    throw new Error(
      `manualClock: frameMs ${String(frameMs)} is not a positive number of ms`
    );
  }
  /** Frame `k`'s time on the grid, rounded to the nanosecond. */
  const gridTime = (k: number) => Math.round(k * frameMs * 1e6) / 1e6;
  /** The first grid time after `t`. */
  const frameAfter = (t: number) => {
    let k = Math.floor(t / frameMs) + 1;
    while (k > 1 && gridTime(k - 1) > t) k--;
    while (gridTime(k) <= t) k++;
    return gridTime(k);
  };
  let now = 0;
  /** The frame advance() held back with `holdFrame`, painted next. */
  let held: number | undefined;
  const frames = new Set<(now: number) => void>();
  let timers: { at: number; cb: () => void }[] = [];
  let afterFrame: (() => void)[] = [];
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  return {
    realTime: false,
    now: () => now,
    frame(cb) {
      frames.add(cb);
      return () => frames.delete(cb);
    },
    timeout(at, cb) {
      const timer = { at, cb };
      timers.push(timer);
      return () => {
        timers = timers.filter((t) => t !== timer);
      };
    },
    afterFrame(cb) {
      afterFrame.push(cb);
    },
    async advance(to, painted, { holdFrame = false } = {}) {
      // What was called before runs at the time it was called.
      await settle();
      for (;;) {
        const frame = held ?? frameAfter(now);
        const timer = Math.max(now, Math.min(...timers.map((t) => t.at)));
        const next = Math.min(frame, timer);
        if (next > to) break;
        now = next;
        const due = timers
          .filter((t) => t.at <= now)
          .sort((a, b) => a.at - b.at);
        timers = timers.filter((t) => t.at > now);
        for (const t of due) {
          t.cb();
          await settle();
        }
        if (now === frame) {
          if (holdFrame && now === to) {
            held = now;
            break;
          }
          held = undefined;
          for (const cb of [...frames]) cb(now);
          // The frame window closes at the boundary whatever the read does,
          // and a read's wait (a verdict, §7) runs after it. A read that
          // returns nothing is not awaited: an await would move this step's
          // own timer (settle) past the page's microtasks.
          let returned: unknown;
          let drawFailure: { error: unknown } | undefined;
          try {
            returned = painted?.(now);
          } catch (error) {
            drawFailure = { error };
          }
          const ends = afterFrame;
          afterFrame = [];
          // Every callback runs, the first throw kept: a later one may be
          // what settles the read's promise.
          let callbackFailure: { error: unknown } | undefined;
          for (const cb of ends) {
            try {
              cb();
            } catch (error) {
              callbackFailure ??= { error };
            }
          }
          // Only a promise is awaited, and what painted returned is looked
          // at only now, after the callbacks have closed the frame window.
          // painted is the host's own callback (frame()'s read gives nothing
          // or a promise); a callback typed as returning void may return
          // anything else (a push() gives a number), which, like a thenable
          // that is not a promise, is not awaited. The language's own
          // promise machinery is trusted. A check that throws (a proxy's
          // trap) is the read's failure.
          let read: Promise<unknown> | undefined;
          try {
            if (returned instanceof Promise) {
              const promise = returned;
              // An ordinary promise (frame()'s) is awaited as it is, which
              // reads no then and adds no microtask; any other, a subclass,
              // or one with a then of its own, through Promise.prototype.then,
              // taken at import, so that then is never read.
              read =
                Object.getPrototypeOf(promise) === Promise.prototype &&
                !Object.hasOwn(promise, 'constructor') &&
                !Object.hasOwn(promise, 'then')
                  ? promise
                  : new Promise((resolve, reject) => {
                      Reflect.apply(promiseThen, promise, [resolve, reject]);
                    });
            }
          } catch (error) {
            drawFailure ??= { error };
          }
          let readFailure: { error: unknown } | undefined;
          if (read) {
            try {
              await read;
            } catch (error) {
              readFailure = { error };
            }
          }
          drawFailure ??= readFailure;
          if (callbackFailure) {
            if (!drawFailure) throw callbackFailure.error;
            throw bothFailed(drawFailure.error, callbackFailure.error);
          }
          if (drawFailure) throw drawFailure.error;
        }
        await settle();
      }
      now = to;
      await settle();
    },
  };
}
