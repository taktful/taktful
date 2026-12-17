// The harness the on-air checkpoint tests share: a clock the test moves, and a
// graphic of a box and a label made with the counting createTempoGraphic of
// ./onair.ts. A test file that imports it disposes every graphic that
// createTempoGraphic made, and removes the hosts listed in `hosts`, after each
// test.
import { type DataOf, defineGraphic, gdd, Type } from '@taktful/schema';
import { timeline, to, fromTo, type Clock } from '@taktful/tempo';
import { afterEach } from 'vitest';
import {
  type Graphic,
  type GraphicController,
  UnsupportedError,
} from '@taktful/core';
import { type TempoHooks } from '../../src/tempo.ts';
import { createTempoGraphic, onGraphicMade } from './onair.ts';

/** Lets promise continuations and posted work run. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * A clock the test moves: frames on a 20 ms grid, timers at their own
 * times (before a frame at the same time), the window ended right after
 * each frame, and promise continuations run between.
 *
 * With `lateTimers`, a timer runs as setTimeout may: after the frame that
 * covers its time, not at it. `advance(to, painted, { holdWindow: true })`
 * leaves the window of the last frame open (as a page whose task after the
 * paint has not run yet), so an action can be delivered inside it;
 * `endWindow()` ends it.
 */
function manualClock({ lateTimers = false, realTime = true } = {}) {
  let now = 0;
  const frames = new Set<(t: number) => void>();
  let timers: { at: number; cb: () => void }[] = [];
  let afterFrame: (() => void)[] = [];
  const clock: Clock = {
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
    ...(!realTime && { realTime }),
  };
  const endWindow = () => {
    const ends = afterFrame;
    afterFrame = [];
    for (const cb of ends) cb();
  };
  const runTimers = async () => {
    const due = timers.filter((t) => t.at <= now).sort((a, b) => a.at - b.at);
    timers = timers.filter((t) => t.at > now);
    for (const t of due) {
      t.cb();
      await flush();
    }
  };
  return {
    clock,
    get now() {
      return now;
    },
    endWindow,
    /** Move to `to`, calling `painted(t)` after each frame, as it is painted. */
    async advance(
      to: number,
      painted?: (t: number) => void,
      { holdWindow = false } = {}
    ) {
      // What was called before runs at the time it was called.
      await flush();
      let held = false;
      for (;;) {
        const frame = Math.floor(now / 20) * 20 + 20;
        const timer = Math.min(...timers.map((t) => t.at));
        const next = lateTimers ? frame : Math.min(frame, Math.max(timer, now));
        if (next > to) break;
        now = next;
        if (!lateTimers) await runTimers();
        if (now === frame) {
          for (const cb of [...frames]) cb(now);
          painted?.(now);
          const last = Math.floor(now / 20) * 20 + 20 > to;
          if (holdWindow && last) held = true;
          else endWindow();
        }
        await flush();
        if (lateTimers && !held) await runTimers();
      }
      now = to;
      await flush();
    },
    /**
     * Move to `to` at once: timers and frames run in order, with no promise
     * continuation between, so nothing queued before runs meanwhile. It
     * does not support `lateTimers` and throws when it is set.
     */
    tick(to: number) {
      if (lateTimers) throw new Error('tick() does not support lateTimers');
      for (;;) {
        const frame = Math.floor(now / 20) * 20 + 20;
        const timer = Math.min(...timers.map((t) => t.at));
        const next = Math.min(frame, Math.max(timer, now));
        if (next > to) break;
        now = next;
        const due = timers.filter((t) => t.at <= now);
        timers = timers.filter((t) => t.at > now);
        for (const t of due.sort((a, b) => a.at - b.at)) t.cb();
        if (now === frame) {
          for (const cb of [...frames]) cb(now);
          endWindow();
        }
      }
      now = to;
    },
  };
}

const descriptorOf = (stepCount: number) =>
  defineGraphic({
    id: 'tempo-test',
    name: 'tempo test',
    stepCount,
    supportsNonRealTime: true,
    schema: gdd.object({
      text: gdd.singleLine({ default: 'Hello' }),
      mode: gdd.singleLine({ default: 'a' }),
      hold: gdd.durationMs({ default: 1000 }),
      epoch: Type.Optional(gdd.integer()),
    }),
    customActions: [
      { id: 'flash', name: 'Flash', schema: null },
      { id: 'nothing', name: 'Nothing', schema: null },
    ],
  });

/**
 * A graphic of a box and a label: the take fades the box in over 500 ms,
 * the takeout out over 400 ms (from wherever it is), a new text swaps the
 * label in place (out 200, in 300), a new mode retakes, and `flash` scales.
 */
function makeGraphic(
  options: {
    whileAnimating?: 'wait' | 'supersede';
    stepCount?: number;
    loop?: boolean;
    renderType?: 'realtime' | 'non-realtime';
    lateTimers?: boolean;
    realTime?: boolean;
    data?: Partial<DataOf<ReturnType<typeof descriptorOf>>>;
    /** More render characteristics (`v_tempoCheckpoints`, `v_tempoProbe`). */
    characteristics?: Record<string, unknown>;
    hooks?: (
      box: HTMLDivElement,
      graphic: Graphic<ReturnType<typeof descriptorOf>>,
      /** The hooks object setup() returns. */
      own?: TempoHooks<ReturnType<typeof descriptorOf>>
    ) => Partial<TempoHooks<ReturnType<typeof descriptorOf>>>;
  } = {}
) {
  const host = document.createElement('div');
  document.body.append(host);
  const clock = manualClock(options);
  let box!: HTMLDivElement;
  let label!: HTMLSpanElement;
  const markers: string[] = [];
  const graphic: GraphicController<
    ReturnType<typeof descriptorOf>,
    any
  > = createTempoGraphic(host, descriptorOf(options.stepCount ?? 1), {
    ...{ whileAnimating: options.whileAnimating },
    url: 'https://renderer.example/tempo-test.mjs',
    setup(g) {
      box = document.createElement('div');
      label = document.createElement('span');
      box.append(label);
      g.stage.append(box);
      const own = {} as TempoHooks<ReturnType<typeof descriptorOf>>;
      const hooks: TempoHooks<ReturnType<typeof descriptorOf>> = {
        render(data) {
          label.textContent = data.text;
        },
        take(_step, data) {
          if (!data.text) throw new UnsupportedError('No text to show');
          return timeline()
            .fromTo(
              box,
              { opacity: 0 },
              { opacity: 1, duration: 500, ease: 'linear' }
            )
            .marker('in');
        },
        takeout: () =>
          timeline().to(box, { opacity: 0, duration: 400, ease: 'linear' }),
        update: (prev, next) =>
          prev.mode === next.mode
            ? {
                // From values given: happy-dom computes no opacity in
                // a shadow root, so there is nothing to capture.
                out: () =>
                  fromTo(
                    label,
                    { opacity: 1 },
                    { opacity: 0, duration: 200, ease: 'linear' }
                  ),
                in: () =>
                  fromTo(
                    label,
                    { opacity: 0 },
                    { opacity: 1, duration: 300, ease: 'linear' }
                  ),
              }
            : undefined,
        hold: (data) => data.hold,
        whileOnAir: options.loop
          ? () =>
              to(box, {
                x: 100,
                duration: 1000,
                ease: 'linear',
                iterations: Infinity,
              })
          : undefined,
        marker: (m) => void markers.push(`${m.name}@${m.time}`),
        actions: {
          flash: () => to(box, { scale: 2, duration: 100, ease: 'linear' }),
          nothing: () => undefined,
        },
        ...options.hooks?.(box, g, own),
      };
      // The object setup() returns, which a hook may add keys to later.
      return Object.assign(own, hooks);
    },
  });
  const loaded = graphic.load({
    renderType: options.renderType ?? 'realtime',
    ...(options.data !== undefined && { data: options.data }),
    renderCharacteristics: {
      v_clock: clock.clock,
      ...options.characteristics,
    } as never,
  });
  // Every element on the stage: its attributes, inline declarations as a
  // sorted set (their order follows the write history), and text.
  const styles = () =>
    [...graphic.stage.querySelectorAll('*')]
      .map((el) => {
        const attributes = [...el.attributes]
          .filter((a) => a.name !== 'style')
          .map((a) => `${a.name}=${a.value}`)
          .sort()
          .join(' ');
        const style = el.hasAttribute('style')
          ? (el.getAttribute('style') ?? '')
              .split(';')
              .map((d) => d.trim())
              .filter(Boolean)
              .sort()
              .join('; ')
          : '-';
        const text = el.children.length ? '' : el.textContent;
        return `${el.tagName.toLowerCase()}[${attributes}]{${style}}${text}`;
      })
      .join('|') + ancestors();
  // The stage's ancestors' inline styles (the host element, crossing from a
  // shadow root to its host): a bound ancestor's animated value is part of
  // the frame (round 4, finding 3: Sol, Astra).
  const ancestors = () => {
    const up: string[] = [];
    let n: Node | null = graphic.stage;
    for (let i = 0; n; i++) {
      if (i > 0 && n instanceof Element && n.hasAttribute('style'))
        up.push(
          `^${i}{${(n.getAttribute('style') ?? '')
            .split(';')
            .map((d) => d.trim())
            .filter(Boolean)
            .sort()
            .join('; ')}}`
        );
      const p: Node | null = n.parentNode;
      n = p && p.nodeType === 11 ? ((p as ShadowRoot).host ?? null) : p;
    }
    return up.length ? ` ${up.join(' ')}` : '';
  };
  return {
    graphic,
    clock,
    loaded,
    markers,
    styles,
    get box() {
      return box;
    },
    get label() {
      return label;
    },
    host,
  };
}

/** Every graphic a test made, disposed after it. */
const graphics: { graphic: GraphicController<any, any>; quiet: () => void }[] =
  [];
onGraphicMade((graphic, quiet) => graphics.push({ graphic, quiet }));

/** `promise`, or nothing after a second, with a warning: it hangs. */
const orLetGo = (promise: Promise<unknown>, what: string) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<void>(
      (resolve) =>
        (timer = setTimeout(() => {
          console.warn(`${what} did not settle within a second; let go`);
          resolve();
        }, 1000))
    ),
  ]).finally(() => clearTimeout(timer));
};

/** Hosts removed after each test. */
const hosts: HTMLElement[] = [];
// The hook takes 60 ms at most alone, yet it ran past the default 10 s in a
// full run at a load average of 10 to 20, when a worker can stall for
// seconds: a limit of its own, with room. A dispose that hangs is let go
// after a second anyway.
afterEach(async () => {
  // Disposed, so the stage watch's MutationObserver is disconnected:
  // happy-dom keeps every connected observer on its window, and with it the
  // graphic. A dispose that waits on a clock no one moves is let go. One
  // that fails or hangs is reported, not failed: the test has passed.
  await Promise.all(
    graphics.splice(0).map(({ graphic, quiet }) => {
      quiet();
      const what = `The harness's dispose() of "${graphic.descriptor.id}"`;
      return orLetGo(
        graphic.dispose().catch((error: unknown) => {
          console.warn(`${what} failed:`, error);
        }),
        what
      );
    })
  );
  for (const host of hosts.splice(0)) host.remove();
  // A task of its own: V8 keeps the target of every WeakRef made or
  // dereferenced until the task ends (happy-dom's query caches, at each
  // styles(), and its computed styles), and a non-real-time test may run
  // on promises alone, keeping every stage it made (as tempo.test.ts,
  // 34d0f98).
  await new Promise((resolve) => setTimeout(resolve, 0));
}, 60_000);

export { descriptorOf, flush, hosts, makeGraphic, manualClock };
