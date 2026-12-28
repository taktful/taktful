import { defineGraphic, gdd } from '@taktful/schema';
import { afterEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import { UnsupportedError } from '@taktful/core';
import type { WaapiHooks, WaapiRestState } from '../src/waapi.ts';
import { chain, stagger } from '../src/waapi-sequence.ts';
import {
  cssName,
  waapiAnimator,
  waapiElement,
  waapiSetup,
} from '../src/waapi.ts';

type PlayState = 'idle' | 'running' | 'paused' | 'finished';

/**
 * The fakes' timers (their late events and pending rates), cleared after
 * each test. Left running, one test's events fire in the next, and the
 * last test's after the file's environment is gone, where `Event` is
 * Node's again and happy-dom's dispatchEvent() throws a TypeError.
 */
const timers = new Set<ReturnType<typeof setTimeout>>();
const later = (fn: () => void, ms = 0) => {
  const timer = setTimeout(() => {
    timers.delete(timer);
    fn();
  }, ms);
  timers.add(timer);
};

/**
 * Enough of a Web Animation to check the animator exactly, with what a
 * browser does that the animator depends on: events come a frame late (a
 * timer here), cancelling makes a new `finished` promise, an idle or paused
 * one finishes only once played, the browser can remove one (and played
 * again, it shows nothing unless persisted), an infinite one throws on
 * finish(), and the computed progress is null outside the fill. For non-real
 * time, its current time: play() starts an idle one at its start (its end,
 * at a negative rate) and rewinds one at its end, pause() holds it, setting
 * it pauses an idle one, and a paused one's progress follows it; and, as in
 * Chromium, reverse() (and updatePlaybackRate() on one running) leaves the
 * new rate pending until the time is set, it finishes or is cancelled, or a
 * frame later.
 */
class FakeAnimation extends EventTarget {
  readonly name: string;
  playState: PlayState;
  replaceState: 'active' | 'removed' | 'persisted' = 'active';
  cancels = 0;
  readonly effect: {
    target: Element | null;
    composite: CompositeOperation;
    getKeyframes(): Record<string, unknown>[];
    setKeyframes(keyframes: Record<string, unknown>[]): void;
    getTiming(): Timing;
    updateTiming(timing: Partial<Timing>): void;
    getComputedTiming(): { progress: number | null; endTime: number };
  };
  #currentTime: number | null;
  #rate: number;
  #pendingRate: number | null = null;
  #finished!: Promise<FakeAnimation>;
  #finishThrows: boolean;
  #resolve!: (a: FakeAnimation) => void;
  #reject!: (e: Error) => void;

  constructor(
    name: string,
    options: {
      fill?: FillMode;
      iterations?: number;
      duration?: number;
      delay?: number;
      endDelay?: number;
      state?: PlayState;
      /** Played backwards: it finishes at its start. */
      reversed?: boolean;
      /** finish() throws, as at a playback rate of 0. */
      finishThrows?: boolean;
      target?: Element;
      currentTime?: number;
      composite?: CompositeOperation;
      /** A keyframe's own composite, which the effect's does not show. */
      keyframeComposite?: CompositeOperationOrAuto;
    } = {}
  ) {
    super();
    this.name = name;
    this.#finishThrows = options.finishThrows ?? false;
    this.playState = options.state ?? 'running';
    this.#rate = options.reversed ? -1 : 1;
    this.#newPromise();
    let keyframes: Record<string, unknown>[] = [
      { composite: options.keyframeComposite ?? 'auto' },
    ];
    const timing: Timing = {
      fill: options.fill ?? ('auto' as FillMode),
      iterations: options.iterations ?? 1,
      duration: options.duration ?? 100,
      delay: options.delay ?? 0,
      endDelay: options.endDelay ?? 0,
    };
    const end = () =>
      timing.iterations === Infinity
        ? Infinity
        : timing.delay + timing.duration * timing.iterations + timing.endDelay;
    this.#end = end;
    this.#currentTime =
      options.currentTime ??
      (this.playState === 'idle'
        ? null
        : this.playState === 'finished'
          ? this.#rate < 0
            ? 0
            : end()
          : 0);
    const backwards = ['backwards', 'both'];
    const forwards = ['forwards', 'both'];
    const filled = options.reversed ? backwards : forwards;
    this.effect = {
      target: options.target ?? null,
      composite: options.composite ?? 'replace',
      getKeyframes: () => keyframes.map((k) => ({ ...k, computedOffset: 1 })),
      setKeyframes: (k) => (keyframes = k.map((each) => ({ ...each }))),
      getTiming: () => ({ ...timing }),
      updateTiming: (t) => Object.assign(timing, t),
      getComputedTiming: () => {
        if (this.playState === 'paused' && this.#currentTime !== null) {
          // As a browser has it: before the delay, in it, after it.
          const local = this.#currentTime - timing.delay;
          const active = timing.duration * timing.iterations;
          return {
            endTime: end(),
            progress:
              local < 0
                ? backwards.includes(timing.fill)
                  ? 0
                  : null
                : local >= active
                  ? forwards.includes(timing.fill)
                    ? 1
                    : null
                  : (local % timing.duration) / timing.duration,
          };
        }
        return {
          endTime: end(),
          progress:
            this.playState === 'running'
              ? 0.5
              : this.playState === 'finished' && filled.includes(timing.fill)
                ? options.reversed
                  ? 0
                  : 1
                : null,
        };
      },
    };
  }

  #end: () => number;

  get playbackRate() {
    return this.#rate;
  }

  set playbackRate(rate: number) {
    this.#rate = rate;
    this.#pendingRate = null;
  }

  /** The rate it plays at once what is pending applies. */
  get #effectiveRate() {
    return this.#pendingRate ?? this.#rate;
  }

  #applyPendingRate() {
    if (this.#pendingRate === null) return;
    this.#rate = this.#pendingRate;
    this.#pendingRate = null;
  }

  /** At once, unless running: then when it is ready, a frame later. */
  updatePlaybackRate(rate: number) {
    this.#pendingRate = rate;
    if (this.playState === 'running') {
      later(() => this.#applyPendingRate());
    } else this.#applyPendingRate();
  }

  get currentTime() {
    return this.#currentTime;
  }

  set currentTime(value: number | null) {
    this.#applyPendingRate();
    this.#currentTime = value;
    // Set on an idle one, it holds it there, paused.
    if (this.playState === 'idle' && value !== null) this.playState = 'paused';
  }

  get finished() {
    return this.#finished;
  }

  #newPromise() {
    this.#finished = new Promise((resolve, reject) => {
      this.#resolve = resolve;
      this.#reject = reject;
    });
    // As a browser's: a rejection nobody waits for is not an error.
    this.#finished.catch(() => {});
  }

  /** An event a frame later, as a browser fires it. */
  #later(type: string, ms = 0) {
    later(() => this.dispatchEvent(new Event(type)), ms);
  }

  play() {
    const rate = this.#effectiveRate;
    const end = this.#end();
    if (rate < 0 && end === Infinity) {
      throw new DOMException('Infinite', 'InvalidStateError');
    }
    // From its start (its end, backwards) when idle, finished, or at its
    // end, at the rate it is about to play at.
    const t = this.#currentTime;
    if (t === null || (rate > 0 && t >= end) || (rate < 0 && t <= 0)) {
      this.#currentTime = rate < 0 ? end : 0;
    }
    if (this.playState === 'running') return;
    if (this.playState === 'finished') this.#newPromise();
    this.playState = 'running';
  }

  pause() {
    if (this.#currentTime === null) {
      this.#currentTime = this.#effectiveRate < 0 ? this.#end() : 0;
    }
    this.playState = 'paused';
  }

  /** Its rate pending, whatever its state, until it is ready. */
  reverse() {
    this.#pendingRate = -this.#effectiveRate;
    later(() => this.#applyPendingRate());
    this.play();
  }

  finish() {
    if (this.#finishThrows || this.effect.getTiming().iterations === Infinity) {
      throw new DOMException('Infinite', 'InvalidStateError');
    }
    if (this.playState === 'finished') return;
    this.#applyPendingRate();
    this.#currentTime = this.#rate < 0 ? 0 : this.#end();
    this.playState = 'finished';
    this.#resolve(this);
    this.#later('finish');
  }

  cancel() {
    if (this.playState === 'idle') return;
    this.#applyPendingRate();
    this.cancels++;
    this.playState = 'idle';
    this.#currentTime = null;
    this.#reject(new DOMException('Cancelled', 'AbortError'));
    this.#newPromise();
    this.#later('cancel');
  }

  persist() {
    this.replaceState = 'persisted';
  }

  /** The browser removing it, replaced by a later animation. */
  remove(eventAfterMs = 0) {
    this.replaceState = 'removed';
    this.#later('remove', eventAfterMs);
  }
}

interface Timing {
  fill: FillMode;
  iterations: number;
  duration: number;
  delay: number;
  endDelay: number;
}

const fake = (a: FakeAnimation) => a as unknown as Animation;

/** A fake made by CSS, as getAnimations() lists one. */
const cssAnimationOf = (
  name: string,
  options?: ConstructorParameters<typeof FakeAnimation>[1]
) => Object.assign(new FakeAnimation(name, options), { animationName: name });

/** Until the late events have come. */
const frame = () => new Promise((resolve) => setTimeout(resolve, 5));

/** Every graphic made, disposed after its test. */
const graphics: { dispose(params: object): Promise<unknown> }[] = [];

function makeGraphic(
  hooks: (
    made: FakeAnimation[],
    box: HTMLElement,
    graphic: { data: { text: string } }
  ) => Partial<WaapiHooks<any>>,
  { connected = true, nonRealTime = false, stepCount = 1 } = {}
) {
  const descriptor = defineGraphic({
    id: 'waapi-test',
    name: 'WAAPI test',
    stepCount,
    supportsNonRealTime: nonRealTime,
    schema: gdd.object({
      text: gdd.singleLine({ default: 'Hello' }),
      share: gdd.number({ default: 0.2 }),
    }),
    customActions: [{ id: 'pulse', name: 'Pulse', schema: null }],
  });
  const made: FakeAnimation[] = [];
  const Element = waapiElement(descriptor, {
    url: 'https://renderer.example/waapi-test.mjs',
    setup(graphic) {
      const box = document.createElement('div');
      graphic.stage.append(box);
      // As a browser lists them: in composite order, which for animations
      // made by script is the order they were made.
      Object.assign(box, {
        getAnimations: () =>
          made
            .filter((a) => a.effect.target === box && a.playState !== 'idle')
            .map(fake),
      });
      const own = hooks(made, box, graphic) as WaapiHooks<typeof descriptor>;
      return { actions: { pulse: () => undefined }, ...own };
    },
  });
  const tag = `waapi-test-${Math.random().toString(36).slice(2)}`;
  customElements.define(
    tag,
    class extends (Element as unknown as CustomElementConstructor) {}
  );
  const element = document.createElement(tag) as InstanceType<typeof Element>;
  graphics.push(element);
  if (connected) document.body.append(element);
  return { element, made };
}

const animation =
  (
    made: FakeAnimation[],
    name: string,
    options?: ConstructorParameters<typeof FakeAnimation>[1]
  ) =>
  () => {
    const a = new FakeAnimation(name, options);
    made.push(a);
    return fake(a);
  };

const load = (element: { load(p: object): Promise<unknown> }) =>
  element.load({ renderType: 'realtime', renderCharacteristics: {} });

const skip = { skipAnimation: true };

afterEach(async () => {
  // Disposed, so the animator stops waiting a frame at a time for
  // animations nothing will finish; then the fakes' events still to come,
  // the ones the dispose queued too, are dropped.
  for (const element of graphics.splice(0)) await element.dispose({});
  for (const timer of timers) clearTimeout(timer);
  timers.clear();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('waapiElement', () => {
  test('a hook that returns something else than a Web Animation fails, saying so', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { element } = makeGraphic(() => ({
      // A leftover handle from webAnimation(), in a JavaScript setup.
      take: () =>
        ({ finished: Promise.resolve(), finish() {} }) as unknown as Animation,
    }));
    await load(element);
    expect(await element.playAction({})).toMatchObject({
      statusCode: 500,
      statusMessage: expect.stringMatching(
        /"waapi-test": a hook returned an object \(Object\), not a Web Animation/
      ),
    });
  });

  test('an animation without a fill fills forwards; one with a fill keeps it', async () => {
    const { element, made } = makeGraphic((made) => ({
      take: animation(made, 'take'),
      actions: { pulse: animation(made, 'pulse', { fill: 'none' }) },
    }));
    await load(element);
    await element.playAction(skip);
    await element.customAction({ id: 'pulse', payload: null, ...skip });
    expect(made.map((a) => a.effect.getTiming().fill)).toEqual([
      'forwards',
      'none',
    ]);
  });

  test('an animation that adds to what is under it is kept from the browser, with what is under it', async () => {
    const { element, made } = makeGraphic((made, box) => ({
      take: animation(made, 'take', { target: box }),
      actions: {
        pulse: animation(made, 'pulse', { target: box, composite: 'add' }),
      },
      takeout: animation(made, 'takeout', { target: box }),
    }));
    await load(element);
    await element.playAction(skip);
    await element.customAction({ id: 'pulse', payload: null, ...skip });
    expect(made.map((a) => a.replaceState)).toEqual(['persisted', 'persisted']);
  });

  test('what is under an animation that adds is kept, whichever is held first', async () => {
    const { element, made } = makeGraphic((made, box) => ({
      take: () => {
        // The base made first, under the one that adds; returned after it.
        const base = animation(made, 'base', { target: box })();
        return [
          animation(made, 'add', { target: box, composite: 'add' })(),
          base,
        ];
      },
    }));
    await load(element);
    await element.playAction(skip);
    expect(made.map((a) => a.replaceState)).toEqual(['persisted', 'persisted']);
  });

  test('what is above an animation that adds is not kept', async () => {
    const { element, made } = makeGraphic((made, box) => ({
      take: animation(made, 'add', { target: box, composite: 'add' }),
      actions: { pulse: animation(made, 'step', { target: box }) },
    }));
    await load(element);
    await element.playAction(skip);
    for (let i = 0; i < 3; i++) {
      await element.customAction({ id: 'pulse', payload: null, ...skip });
    }
    expect(made.map((a) => a.replaceState)).toEqual([
      'persisted',
      'active',
      'active',
      'active',
    ]);
  });

  test('an animation that adds and fills backwards keeps what is under it', async () => {
    const { element, made } = makeGraphic((made, box) => ({
      take: animation(made, 'take', { target: box }),
      actions: {
        pulse: animation(made, 'back', {
          target: box,
          composite: 'add',
          fill: 'backwards',
          reversed: true,
        }),
      },
    }));
    await load(element);
    await element.playAction(skip);
    await element.customAction({ id: 'pulse', payload: null, ...skip });
    expect(made.map((a) => a.replaceState)).toEqual(['persisted', 'persisted']);
  });

  test('a finished animation given another rate plays again, before its finish event', async () => {
    const kept = new FakeAnimation('kept', { state: 'idle' });
    const { element } = makeGraphic(() => ({
      take: () => fake(kept),
      actions: { pulse: () => (kept.updatePlaybackRate(-1), fake(kept)) },
    }));
    await load(element);
    await element.playAction(skip);
    // No frame between: the take's finish event has not come yet.
    const pulse = element.customAction({ id: 'pulse', payload: null });
    await Promise.resolve();
    await Promise.resolve();
    expect(kept.playState).toBe('running');
    kept.finish();
    await pulse;
  });

  test('an animation that adds without a fill keeps nothing under it', async () => {
    const { element, made } = makeGraphic((made, box) => ({
      take: animation(made, 'take', { target: box }),
      actions: {
        pulse: animation(made, 'shake', {
          target: box,
          composite: 'add',
          fill: 'none',
        }),
      },
    }));
    await load(element);
    await element.playAction(skip);
    await element.customAction({ id: 'pulse', payload: null, ...skip });
    expect(made.map((a) => a.replaceState)).toEqual(['active', 'active']);
  });

  test('a hook that returns only a kept animation still showing its end warns once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const kept = new FakeAnimation('kept', { state: 'idle' });
    const { element } = makeGraphic(() => ({
      take: () => fake(kept),
      actions: { pulse: () => (kept.finish(), fake(kept)) },
    }));
    await load(element);
    await element.playAction(skip);
    await element.customAction({ id: 'pulse', payload: null });
    await element.customAction({ id: 'pulse', payload: null });
    expect(kept.playState).toBe('finished');
    expect(
      warn.mock.calls.filter(([m]) => String(m).includes('shows its end'))
    ).toEqual([[expect.stringMatching(/^"waapi-test": .*call play\(\)/)]]);
  });

  test('a kept animation still showing its end does not warn when played, or in an array', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const kept = new FakeAnimation('kept', { state: 'idle' });
    let pulses = 0;
    const { element, made } = makeGraphic((made) => ({
      take: () => fake(kept),
      actions: {
        // Played again; then left as it is beside a new one; then alone
        // in an array, as getAnimations() lists a finished take.
        pulse: () =>
          [
            () => (kept.play(), fake(kept)),
            () => [fake(kept), animation(made, 'pulse')()],
            () => [fake(kept)],
          ][pulses++]!(),
      },
    }));
    await load(element);
    await element.playAction(skip);
    for (let i = 0; i < 3; i++) {
      await element.customAction({ id: 'pulse', payload: null, ...skip });
    }
    expect(made.map((a) => a.playState)).toEqual(['finished']);
    expect(warn.mock.calls).toEqual([]);
  });

  test('a finished animation given another rate plays again', async () => {
    const kept = new FakeAnimation('kept', { state: 'idle' });
    const { element } = makeGraphic(() => ({
      take: () => fake(kept),
      actions: { pulse: () => (kept.updatePlaybackRate(-1), fake(kept)) },
    }));
    await load(element);
    const take = element.playAction({});
    await frame();
    kept.finish();
    await take;
    await frame();
    const pulse = element.customAction({ id: 'pulse', payload: null });
    await frame();
    expect(kept.playState).toBe('running');
    kept.finish();
    await pulse;
  });

  test('an animation with a keyframe that adds is kept from the browser too', async () => {
    const { element, made } = makeGraphic((made) => ({
      take: animation(made, 'take', { keyframeComposite: 'add' }),
    }));
    await load(element);
    await element.playAction(skip);
    expect(made[0]!.replaceState).toBe('persisted');
  });

  test('a takeout cancels what the take held, then applies the rest state', async () => {
    let box!: HTMLElement;
    const { element, made } = makeGraphic((made, stageBox) => {
      // In setup(): rest() is applied right after it, before render().
      box = stageBox;
      return {
        rest: () => [
          [
            box,
            {
              opacity: 0,
              backgroundColor: 'red',
              'border-top-width': '2px',
              '--slide': '40px',
            },
          ],
          [box.querySelectorAll('span'), { color: 'blue' }],
          [null, { opacity: 1 }],
        ],
        render() {
          box.innerHTML = '<span>a</span><span>b</span>';
        },
        take: animation(made, 'take'),
        takeout: animation(made, 'takeout'),
      };
    });
    await load(element);
    const style = (el: Element) => (el as HTMLElement).style;
    const styleOf = () => [
      style(box).opacity,
      style(box).backgroundColor,
      style(box).borderTopWidth,
      style(box).getPropertyValue('--slide'),
      ...[...box.querySelectorAll('span')].map((s) => style(s).color),
    ];
    // At load, after render(): the rest state.
    expect(styleOf()).toEqual(['0', 'red', '2px', '40px', 'blue', 'blue']);
    style(box).opacity = '1';
    await element.playAction(skip);
    expect(made[0]!.playState).toBe('finished');
    await element.stopAction(skip);
    expect(made.map((a) => a.playState)).toEqual(['idle', 'idle']);
    expect(style(box).opacity).toBe('0');
  });

  test.each([
    ['backgroundColor', 'background-color'],
    ['border-top-width', 'border-top-width'],
    ['--slide', '--slide'],
    ['--camelCase', '--camelCase'],
    ['webkitMaskImage', '-webkit-mask-image'],
    ['WebkitTextStroke', '-webkit-text-stroke'],
    ['msTransform', '-ms-transform'],
    ['MozAppearance', '-moz-appearance'],
    ['cssFloat', 'float'],
    ['opacity', 'opacity'],
  ])('rest() writes %s as %s', (name, property) => {
    expect(cssName(name)).toBe(property);
  });

  test('rest() reports a value CSS refuses, and an element without styles, once each', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let box!: HTMLElement;
    const { element } = makeGraphic((made, stageBox) => {
      box = stageBox;
      // Set already: a refused value must not leave this in place unnoticed.
      box.style.width = '20px';
      return {
        rest: () => [
          [box, { width: 10, opacity: 0 }],
          [document.createElementNS('urn:other', 'thing'), { opacity: 0 }],
        ],
        take: animation(made, 'take'),
      };
    });
    await load(element);
    await element.playAction(skip);
    await element.stopAction(skip);
    expect(warn.mock.calls.map(([message]) => message)).toEqual([
      '"waapi-test": rest() sets width: 10, and this browser\'s CSS refuses the property or the value; write both as in CSS, without !important',
      '"waapi-test": rest() names an element without inline styles',
    ]);
    expect([box.style.width, box.style.opacity]).toEqual(['20px', '0']);
  });

  test("the hooks' own reset() replaces rest(), after the animations are cancelled", async () => {
    const order: string[] = [];
    const { element, made } = makeGraphic((made) => ({
      rest: () => {
        order.push('rest');
        return [];
      },
      reset() {
        order.push(`reset with take ${made[0]?.playState ?? 'none'}`);
      },
      take: animation(made, 'take'),
    }));
    await load(element);
    await element.playAction(skip);
    await element.stopAction(skip);
    // Right after setup(), after the load's render, after the takeout.
    expect(order).toEqual([
      'reset with take none',
      'reset with take none',
      'reset with take idle',
    ]);
  });

  test('skipAnimation finishes an animation; an infinite one is cancelled', async () => {
    const { element, made } = makeGraphic((made) => ({
      take: () => [
        animation(made, 'box')(),
        animation(made, 'shine', { iterations: Infinity })(),
      ],
    }));
    await load(element);
    expect(await element.playAction(skip)).toMatchObject({ statusCode: 200 });
    expect(made.map((a) => a.playState)).toEqual(['finished', 'idle']);
  });

  test('several animations play together: the action ends when the last does', async () => {
    const { element, made } = makeGraphic((made) => ({
      take: () => [animation(made, 'a')(), animation(made, 'b')()],
    }));
    await load(element);
    let done = false;
    const played = element.playAction({}).then(() => (done = true));
    await frame();
    made[0]!.finish();
    await frame();
    expect(done).toBe(false);
    made[1]!.cancel();
    await played;
    expect(done).toBe(true);
  });

  test.each(['idle', 'paused'] as const)(
    'an animation returned %s is played',
    async (state) => {
      const { element, made } = makeGraphic((made) => ({
        take: animation(made, 'take', { state }),
      }));
      await load(element);
      const played = element.playAction({});
      await frame();
      expect(made[0]!.playState).toBe('running');
      made[0]!.finish();
      expect(await played).toMatchObject({ statusCode: 200 });
    }
  );

  test('an animation returned again right after a reset: the late cancel event does not let it go', async () => {
    const take = new FakeAnimation('take');
    const { element } = makeGraphic(() => ({
      take: () => {
        take.play();
        return fake(take);
      },
    }));
    await load(element);
    await element.playAction(skip);
    // The stop's reset cancels the take; the play returns it before the
    // cancel event comes.
    await Promise.all([element.stopAction(skip), element.playAction(skip)]);
    expect(take.cancels).toBe(1);
    await frame();
    await element.stopAction(skip);
    expect(take.cancels).toBe(2);
  });

  test('an animation the browser removed, returned again, is kept so it shows', async () => {
    const take = new FakeAnimation('take');
    const { element } = makeGraphic(() => ({
      take: () => {
        take.play();
        return fake(take);
      },
    }));
    await load(element);
    await element.playAction(skip);
    take.remove();
    await frame();
    await element.stopAction(skip);
    expect(take.cancels).toBe(0);
    await element.playAction(skip);
    expect(take.replaceState).toBe('persisted');
    await frame();
    await element.stopAction(skip);
    expect(take.cancels).toBe(1);
  });

  test('let go once it shows nothing: finished outside its fill, or removed', async () => {
    const { element, made } = makeGraphic((made) => ({
      take: animation(made, 'take'),
      update: () => ({ in: animation(made, 'in') }),
      actions: { pulse: animation(made, 'pulse', { fill: 'none' }) },
    }));
    await load(element);
    await element.playAction(skip);
    await element.customAction({ id: 'pulse', payload: null, ...skip });
    await element.updateAction({ data: { text: 'New' }, ...skip });
    made[0]!.remove();
    await frame();
    await element.stopAction(skip);
    // Only the update's in was still held; the take was removed, the pulse
    // let go when it ended.
    expect(made.map((a) => `${a.name} ${a.cancels}`)).toEqual([
      'take 0',
      'pulse 0',
      'in 1',
    ]);
  });

  test('a hook that finishes a new animation and returns it gets it played again', async () => {
    const { element, made } = makeGraphic((made) => ({
      take: () => {
        const a = animation(made, 'take')();
        a.finish();
        return a;
      },
    }));
    await load(element);
    const take = element.playAction({});
    await frame();
    expect(made[0]!.playState).toBe('running');
    made[0]!.finish();
    await take;
  });

  test('a reversed animation without a fill is given forwards, so it shows nothing once it ends', async () => {
    const { element, made } = makeGraphic((made) => ({
      take: animation(made, 'take'),
      actions: { pulse: animation(made, 'back', { reversed: true }) },
    }));
    await load(element);
    await element.playAction(skip);
    await element.customAction({ id: 'pulse', payload: null, ...skip });
    await frame();
    expect(made[1]!.effect.getTiming().fill).toBe('forwards');
    expect(made[1]!.effect.getComputedTiming().progress).toBeNull();
    await element.stopAction(skip);
    // Let go when it ended: the reset has nothing of it to cancel.
    expect(made.map((a) => `${a.name} ${a.cancels}`)).toEqual([
      'take 1',
      'back 0',
    ]);
  });

  test('a reversed animation filling backwards still shows when finished, so a reset cancels it', async () => {
    const { element, made } = makeGraphic((made) => ({
      take: animation(made, 'take'),
      actions: {
        pulse: animation(made, 'back', { fill: 'backwards', reversed: true }),
      },
    }));
    await load(element);
    await element.playAction(skip);
    await element.customAction({ id: 'pulse', payload: null, ...skip });
    await frame();
    await element.stopAction(skip);
    expect(made.map((a) => `${a.name} ${a.cancels}`)).toEqual([
      'take 1',
      'back 1',
    ]);
  });

  test('finished on an element render() threw away: let go and cancelled at the next animation', async () => {
    const { element, made } = makeGraphic((made, box) => ({
      render(data) {
        box.innerHTML = `<span>${(data as { text: string }).text}</span>`;
      },
      take: animation(made, 'take'),
      update: () => ({
        in: () => {
          const a = new FakeAnimation(`in ${made.length}`, {
            target: box.querySelector('span')!,
          });
          made.push(a);
          return fake(a);
        },
      }),
    }));
    await load(element);
    await element.playAction(skip);
    await element.updateAction({ data: { text: 'One' }, ...skip });
    await element.updateAction({ data: { text: 'Two' }, ...skip });
    // The first in's span is gone; the second's is shown.
    expect(made.map((a) => `${a.name} ${a.cancels}`)).toEqual([
      'take 0',
      'in 1 1',
      'in 2 0',
    ]);
  });

  test('a pulse kept and returned again after it ended plays again', async () => {
    const pulse = new FakeAnimation('pulse', { fill: 'none' });
    const { element } = makeGraphic(() => ({
      actions: { pulse: () => fake(pulse) },
    }));
    await load(element);
    await element.playAction(skip);
    for (let round = 0; round < 2; round++) {
      const custom = element.customAction({ id: 'pulse', payload: null });
      await frame();
      expect(pulse.playState).toBe('running');
      pulse.finish();
      expect(await custom).toMatchObject({ statusCode: 200 });
      await frame();
    }
  });

  test('a finished animation held that still shows its end is left as it is; played by the hook, it runs', async () => {
    let take!: FakeAnimation;
    const kept = new FakeAnimation('in');
    let playIt = false;
    const { element } = makeGraphic((made) => ({
      take: () => {
        take = new FakeAnimation('take');
        made.push(take);
        return fake(take);
      },
      // As getAnimations() would list them: the finished take with the new.
      actions: { pulse: () => [fake(take), animation(made, 'pulse')()] },
      update: () => ({
        in: () => {
          if (playIt) kept.play();
          return fake(kept);
        },
      }),
    }));
    await load(element);
    await element.playAction(skip);
    await element.customAction({ id: 'pulse', payload: null, ...skip });
    expect(take.playState).toBe('finished');
    await element.updateAction({ data: { text: 'One' }, ...skip });
    await frame();
    // Still showing its end: returned again, it ends at once.
    expect(await element.updateAction({ data: { text: 'Two' } })).toMatchObject(
      { statusCode: 200 }
    );
    expect(kept.playState).toBe('finished');
    playIt = true;
    const update = element.updateAction({ data: { text: 'Three' } });
    await frame();
    expect(kept.playState).toBe('running');
    kept.finish();
    expect(await update).toMatchObject({ statusCode: 200 });
  });

  test("a CSS animation is the CSS's: waited for, finished by a skip, never played or cancelled", async () => {
    const css = cssAnimationOf('in');
    const { element } = makeGraphic(() => ({
      take: () => fake(css),
    }));
    await load(element);
    const play = element.playAction({});
    await frame();
    // Waited for, its fill as the CSS gave it.
    expect(css.effect.getTiming().fill).toBe('auto');
    css.finish();
    expect(await play).toMatchObject({ statusCode: 200 });
    // A reset does not cancel it: cancelled, it would not run again until
    // its CSS changed.
    await element.stopAction(skip);
    expect(css.cancels).toBe(0);
    // Skipped: finished at once (a transition shows its end), not cancelled.
    const again = cssAnimationOf('again');
    const { element: other } = makeGraphic(() => ({ take: () => fake(again) }));
    await load(other);
    expect(await other.playAction(skip)).toMatchObject({ statusCode: 200 });
    expect([again.playState, again.cancels]).toEqual(['finished', 0]);
  });

  test('a paused or endless CSS animation is not waited for, played or touched', async () => {
    const paused = cssAnimationOf('held', { state: 'paused' });
    const endless = cssAnimationOf('blink', { iterations: Infinity });
    const { element } = makeGraphic(() => ({
      take: () => [fake(paused), fake(endless)],
    }));
    await load(element);
    expect(await element.playAction({})).toMatchObject({ statusCode: 200 });
    await element.stopAction(skip);
    expect([paused.playState, paused.cancels]).toEqual(['paused', 0]);
    expect([endless.playState, endless.cancels]).toEqual(['running', 0]);
  });

  test('an endless CSS animation in a list is not waited for', async () => {
    const endless = cssAnimationOf('blink', { iterations: Infinity });
    const { element, made } = makeGraphic((made) => ({
      take: () => [fake(endless), animation(made, 'take')()],
    }));
    await load(element);
    const play = element.playAction({});
    await frame();
    made[0]!.finish();
    expect(await play).toMatchObject({ statusCode: 200 });
  });

  test('the whileOnAir loop in a list is not waited for, nor ended by the action', async () => {
    const loop = new FakeAnimation('loop', { iterations: Infinity });
    const { element, made } = makeGraphic((made) => ({
      take: animation(made, 'take'),
      whileOnAir: () => fake(loop),
      // As getAnimations({ subtree: true }) would list them.
      actions: { pulse: () => [fake(loop), animation(made, 'pulse')()] },
    }));
    await load(element);
    await element.playAction(skip);
    await frame();
    expect(loop.playState).toBe('running');
    const custom = element.customAction({ id: 'pulse', payload: null });
    await frame();
    made[1]!.finish();
    expect(await custom).toMatchObject({ statusCode: 200 });
    // A newer action supersedes a pulse that lists the loop: still looping.
    const again = element.customAction({ id: 'pulse', payload: null });
    await frame();
    await element.customAction({ id: 'pulse', payload: null, ...skip });
    await again;
    expect([loop.playState, loop.cancels]).toEqual(['running', 0]);
    await element.stopAction(skip);
    expect(loop.playState).toBe('idle');
  });

  test('a CSS animation cancelled before it is returned is not waited for, and a skip leaves it cancelled', async () => {
    const gone = cssAnimationOf('gone', { state: 'idle' });
    const { element } = makeGraphic(() => ({ take: () => fake(gone) }));
    await load(element);
    expect(await element.playAction({})).toMatchObject({ statusCode: 200 });
    expect(await element.stopAction(skip)).toMatchObject({ statusCode: 200 });
    expect(gone.playState).toBe('idle');
  });

  test('a CSS animation that cannot finish (a rate of 0) does not fail a skip', async () => {
    const stuck = cssAnimationOf('stuck', { finishThrows: true });
    const { element, made } = makeGraphic((made) => ({
      take: () => [fake(stuck), animation(made, 'take')()],
    }));
    await load(element);
    expect(await element.playAction(skip)).toMatchObject({ statusCode: 200 });
    expect([stuck.playState, stuck.cancels]).toEqual(['running', 0]);
    expect(made[0]!.playState).toBe('finished');
  });

  test('a whileOnAir() that returns getAnimations() does not take the take from its action', async () => {
    let take!: FakeAnimation;
    const loop = new FakeAnimation('loop', { iterations: Infinity });
    const { element } = makeGraphic(() => ({
      take: () => {
        take = new FakeAnimation('take');
        return fake(take);
      },
      // As stage.getAnimations({ subtree: true }) would list them.
      whileOnAir: () => [fake(take), fake(loop)],
    }));
    await load(element);
    const play = element.playAction({});
    await frame();
    // The take is its action's: the play waits for it, the loop runs.
    let done = false;
    void play.then(() => (done = true));
    await frame();
    expect(done).toBe(false);
    take.finish();
    expect(await play).toMatchObject({ statusCode: 200 });
    expect(loop.playState).toBe('running');
    // Skipped, the take's action finishes it.
    await element.stopAction(skip);
    const again = element.playAction(skip);
    expect(await again).toMatchObject({ statusCode: 200 });
    expect(take.playState).toBe('finished');
  });

  test('a loop restarted by in-place updates does not take the finished take along', async () => {
    let take!: FakeAnimation;
    const { element } = makeGraphic((made) => ({
      take: () => {
        take = new FakeAnimation('take');
        return fake(take);
      },
      // As stage.getAnimations({ subtree: true }) would list them.
      whileOnAir: () => [
        fake(take),
        fake(new FakeAnimation('loop', { iterations: Infinity })),
      ],
      update: () => ({ in: animation(made, 'in') }),
    }));
    await load(element);
    await element.playAction(skip);
    await element.updateAction({ data: { text: 'One' }, ...skip });
    await element.updateAction({ data: { text: 'Two' }, ...skip });
    expect([take.playState, take.cancels]).toEqual(['finished', 0]);
    await element.stopAction(skip);
    expect(take.cancels).toBe(1);
  });

  test("a kept filling animation the hook plays is its action's, after a loop listed it", async () => {
    // Kept, as new Animation() makes it: idle until played.
    const pulse = new FakeAnimation('pulse', { state: 'idle' });
    const { element } = makeGraphic(() => ({
      // As getAnimations() would: not while idle.
      whileOnAir: () => [
        ...(pulse.playState === 'idle' ? [] : [fake(pulse)]),
        fake(new FakeAnimation('loop', { iterations: Infinity })),
      ],
      update: () => ({}),
      actions: {
        pulse: () => {
          pulse.play();
          return fake(pulse);
        },
      },
    }));
    await load(element);
    await element.playAction(skip);
    await element.customAction({ id: 'pulse', payload: null, ...skip });
    // The loop restarts in place and lists the finished pulse.
    await element.updateAction({ data: { text: 'One' }, ...skip });
    const custom = element.customAction({ id: 'pulse', payload: null });
    let done = false;
    void custom.then(() => (done = true));
    await frame();
    expect([pulse.playState, done]).toEqual(['running', false]);
    pulse.finish();
    expect(await custom).toMatchObject({ statusCode: 200 });
  });

  test("a loop's finished animation a newer action took over is not cancelled by the loop's restart", async () => {
    const bar = new FakeAnimation('bar', { state: 'idle' });
    let loops = 0;
    const { element } = makeGraphic(() => ({
      // The bar first; a new animation each time the loop restarts.
      whileOnAir: () =>
        fake(loops++ === 0 ? bar : new FakeAnimation(`bar ${loops}`)),
      update: () => ({}),
      actions: {
        pulse: () => {
          bar.play();
          return fake(bar);
        },
      },
    }));
    await load(element);
    await element.playAction(skip);
    await frame();
    bar.finish();
    await frame();
    // The loop's handle settled and gave the bar up; the action takes it.
    await element.customAction({ id: 'pulse', payload: null, ...skip });
    expect(bar.cancels).toBe(0);
    // The loop restarts in place: its old handle leaves the bar alone.
    await element.updateAction({ data: { text: 'One' }, ...skip });
    expect([bar.playState, bar.cancels]).toEqual(['finished', 0]);
  });

  test("a loop's finished animation nobody took over is cancelled by the loop's restart", async () => {
    const bars: FakeAnimation[] = [];
    const { element } = makeGraphic(() => ({
      whileOnAir: () => {
        const bar = new FakeAnimation(`bar ${bars.length}`);
        bars.push(bar);
        return fake(bar);
      },
      update: () => ({}),
    }));
    await load(element);
    await element.playAction(skip);
    await frame();
    bars[0]!.finish();
    await frame();
    await element.updateAction({ data: { text: 'One' }, ...skip });
    // The old bar, finished and filling, goes; the new one runs.
    expect(bars.map((b) => `${b.name} ${b.playState}`)).toEqual([
      'bar 0 idle',
      'bar 1 running',
    ]);
  });

  test('cancelling a handle stops waiting for a CSS animation and leaves it running', async () => {
    const animator = waapiAnimator({
      hooks: {},
      descriptor: { id: 'stub' },
      stage: document.createElement('div'),
    } as never);
    const css = cssAnimationOf('in');
    const handle = animator.toHandle(fake(css));
    handle.cancel!();
    await handle.finished;
    expect([css.playState, css.cancels]).toEqual(['running', 0]);
  });

  test('a whileOnAir() that throws cancels the take once, its one handle', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const take = new FakeAnimation('take');
    const { element } = makeGraphic(() => ({
      take: () => fake(take),
      whileOnAir: () => {
        throw new Error('no loop');
      },
    }));
    await load(element);
    const result = (await element.playAction({})) as { statusCode: number };
    expect(result.statusCode).not.toBe(200);
    expect(take.cancels).toBe(1);
    error.mockRestore();
  });

  test("a kept endless animation the hook plays itself is the action's, each time", async () => {
    const spin = new FakeAnimation('spin', { iterations: Infinity });
    const { element } = makeGraphic(() => ({
      actions: {
        pulse: () => {
          spin.play();
          return fake(spin);
        },
      },
    }));
    await load(element);
    await element.playAction(skip);
    const first = element.customAction({ id: 'pulse', payload: null });
    await frame();
    // The second supersedes the first (cancelled: it cannot finish), and
    // plays it again before the cancel event comes: still its own.
    const second = element.customAction({ id: 'pulse', payload: null });
    await first;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(spin.playState).toBe('running');
    // A newer action ends it, as it ends any action's animation.
    await element.customAction({ id: 'pulse', payload: null, ...skip });
    await second;
    // Endless, so ended by cancelling: the first by the second, the second
    // by the third, and the third (it plays it too) by its own skip.
    expect(spin.cancels).toBe(3);
  });

  test('a finite whileOnAir animation in a list is not waited for, nor finished by the action', async () => {
    const bar = new FakeAnimation('bar');
    const { element, made } = makeGraphic((made) => ({
      take: animation(made, 'take'),
      whileOnAir: () => fake(bar),
      actions: { pulse: () => [fake(bar), animation(made, 'pulse')()] },
    }));
    await load(element);
    await element.playAction(skip);
    await frame();
    expect(
      await element.customAction({ id: 'pulse', payload: null, ...skip })
    ).toMatchObject({ statusCode: 200 });
    expect([bar.playState, bar.cancels]).toEqual(['running', 0]);
  });

  test('removed by the browser, its event not come yet: returned again, it plays', async () => {
    let take!: FakeAnimation;
    const { element } = makeGraphic((made) => ({
      take: () => {
        take = new FakeAnimation('take');
        made.push(take);
        return fake(take);
      },
      actions: { pulse: () => fake(take) },
    }));
    await load(element);
    await element.playAction(skip);
    // Its remove event comes late: the action returns it before that,
    // while it is still held, finished, with a progress of 1.
    take.remove(100);
    const custom = element.customAction({ id: 'pulse', payload: null });
    await frame();
    expect([take.playState, take.replaceState]).toEqual([
      'running',
      'persisted',
    ]);
    take.finish();
    expect(await custom).toMatchObject({ statusCode: 200 });
  });

  test('finishing a handle leaves an animation cancelled since (by the hook) cancelled', () => {
    const animator = waapiAnimator({
      hooks: {},
      descriptor: { id: 'stub' },
      stage: document.createElement('div'),
    } as never);
    const a = new FakeAnimation('a');
    const b = new FakeAnimation('b');
    const handle = animator.toHandle([fake(a), fake(b)]);
    // Cancelled while b runs: its cancel event lets it go, so a finish()
    // that showed its end again would leave it there for good.
    a.cancel();
    handle.finish();
    expect([a.playState, b.playState]).toEqual(['idle', 'finished']);
  });

  test('a kept endless loop restarted by an in-place update runs again, its own once more', async () => {
    const crawl = new FakeAnimation('crawl', {
      iterations: Infinity,
      state: 'idle',
    });
    let plays = 0;
    const play = crawl.play.bind(crawl);
    crawl.play = () => {
      plays++;
      play();
    };
    const { element } = makeGraphic(() => ({
      whileOnAir: () => fake(crawl),
      update: () => ({}),
    }));
    await load(element);
    await element.playAction(skip);
    // The old loop's handle is cancelled and the new one made in the same
    // tick: the crawl must be free for the new handle by then.
    await element.updateAction({ data: { text: 'One' }, ...skip });
    expect([crawl.playState, crawl.cancels, plays]).toEqual(['running', 1, 2]);
  });

  test('an action that returns only CSS animations lets go of what render() threw away too', async () => {
    const { element, made } = makeGraphic((made, box) => ({
      render(data) {
        box.innerHTML = `<span>${(data as { text: string }).text}</span>`;
      },
      take: () => {
        const a = new FakeAnimation('take', {
          target: box.querySelector('span')!,
        });
        made.push(a);
        return fake(a);
      },
      update: () => ({ in: () => fake(cssAnimationOf('in')) }),
    }));
    await load(element);
    await element.playAction(skip);
    await element.updateAction({ data: { text: 'New' }, ...skip });
    expect(made[0]!.cancels).toBe(1);
  });

  test('finished inside a component render() threw away: let go too', async () => {
    const { element, made } = makeGraphic((made, box) => ({
      render(data) {
        const host = document.createElement('div');
        host.attachShadow({ mode: 'open' }).innerHTML =
          `<span>${(data as { text: string }).text}</span>`;
        box.replaceChildren(host);
      },
      take: animation(made, 'take'),
      update: () => ({
        in: () => {
          const host = box.firstElementChild!;
          const a = new FakeAnimation(`in ${made.length}`, {
            target: host.shadowRoot!.querySelector('span')!,
          });
          made.push(a);
          return fake(a);
        },
      }),
    }));
    await load(element);
    await element.playAction(skip);
    await element.updateAction({ data: { text: 'One' }, ...skip });
    await element.updateAction({ data: { text: 'Two' }, ...skip });
    expect(made.map((a) => `${a.name} ${a.cancels}`)).toEqual([
      'take 0',
      'in 1 1',
      'in 2 0',
    ]);
  });

  test('a graphic out of the document: its finished animations are kept', async () => {
    const { element, made } = makeGraphic(
      (made, box) => ({
        take: () => {
          const a = new FakeAnimation('take', { target: box });
          made.push(a);
          return fake(a);
        },
        update: () => ({ in: animation(made, 'in') }),
      }),
      { connected: false }
    );
    await load(element);
    await element.playAction(skip);
    await element.updateAction({ data: { text: 'New' }, ...skip });
    expect(made.map((a) => `${a.name} ${a.cancels}`)).toEqual([
      'take 0',
      'in 0',
    ]);
  });

  // A custom property set to a space is checked in a browser
  // (packages/vite/e2e/waapi.spec.ts): happy-dom refuses it.
  test('rest() skips a missing element in a list', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let box!: HTMLElement;
    const { element } = makeGraphic((_made, stageBox) => {
      box = stageBox;
      return {
        rest: () => [[[null as unknown as Element, box], { opacity: 0 }]],
      };
    });
    await load(element);
    expect(box.style.opacity).toBe('0');
    expect(warn.mock.calls).toEqual([]);
  });

  test('dispose() cancels what is held', async () => {
    const { element, made } = makeGraphic((made) => ({
      take: animation(made, 'take'),
    }));
    await load(element);
    await element.playAction(skip);
    await element.dispose({});
    expect(made[0]!.playState).toBe('idle');
  });

  test('rest() is a hook: setup() may return it, with any elements', () => {
    const descriptor = defineGraphic({
      id: 'typed',
      name: 'Typed',
      stepCount: 1,
      supportsNonRealTime: false,
      schema: gdd.object({}),
      customActions: [],
    });
    const setup = waapiSetup(descriptor, (graphic) => {
      const box = graphic.stage;
      return {
        rest: () => [
          [box, { opacity: 0 }],
          [box.querySelectorAll('.line'), { opacity: 0 }],
        ],
        take: () => box.animate([{ opacity: 1 }], 500),
        takeout: () => [box.animate([{ opacity: 0 }], 300)],
      };
    });
    expectTypeOf(setup).returns.toHaveProperty('rest');
    expectTypeOf<
      ReturnType<NonNullable<WaapiHooks<typeof descriptor>['rest']>>
    >().toEqualTypeOf<WaapiRestState>();
  });
});

describe('waapiElement, non-real time', () => {
  type Entry = { timestamp: number; action: { type: string; params: object } };
  const play = (timestamp: number, params = {}): Entry => ({
    timestamp,
    action: { type: 'playAction', params },
  });
  const stop = (timestamp: number): Entry => ({
    timestamp,
    action: { type: 'stopAction', params: {} },
  });
  const pulse = (timestamp: number): Entry => ({
    timestamp,
    action: { type: 'customAction', params: { id: 'pulse', payload: null } },
  });

  /** A non-real-time graphic of `hooks`, loaded, on `schedule`. */
  async function scheduled(
    hooks: Parameters<typeof makeGraphic>[0],
    schedule: Entry[]
  ) {
    const graphic = makeGraphic(hooks, { nonRealTime: true });
    await graphic.element.load({
      renderType: 'non-realtime',
      renderCharacteristics: {},
    });
    await graphic.element.setActionsSchedule!({ schedule } as never);
    const at = async (timestamp: number) => {
      expect(await graphic.element.goToTime!({ timestamp })).toMatchObject({
        statusCode: 200,
      });
    };
    return { ...graphic, at };
  }

  /** The last animation made with `name`: the one on screen. */
  const last = (made: FakeAnimation[], name: string) =>
    made.filter((a) => a.name === name).at(-1)!;

  test('a take is paused and placed at the time in it, forwards and back', async () => {
    const { made, at } = await scheduled(
      (made) => ({ take: animation(made, 'take', { duration: 400 }) }),
      [play(1000)]
    );
    await at(1200);
    expect(last(made, 'take')).toMatchObject({
      playState: 'paused',
      currentTime: 200,
    });
    expect(last(made, 'take').effect.getTiming().fill).toBe('forwards');
    await at(1500);
    expect(last(made, 'take').currentTime).toBe(400);
    // Earlier: everything built is cancelled, and the take built anew.
    const before = last(made, 'take');
    await at(1100);
    expect(before.playState).toBe('idle');
    expect(last(made, 'take')).not.toBe(before);
    expect(last(made, 'take').currentTime).toBe(100);
  });

  test('a take is as long as its delay, its iterations and its end delay', async () => {
    const { made, at } = await scheduled(
      (made) => ({
        take: animation(made, 'take', {
          delay: 100,
          duration: 100,
          iterations: 2,
          endDelay: 50,
        }),
        actions: { pulse: animation(made, 'pulse') },
      }),
      [play(1000), pulse(1100)]
    );
    // The pulse waits for the take, 350 ms long.
    await at(1349);
    expect(last(made, 'take').currentTime).toBe(349);
    expect(
      made.filter((a) => a.name === 'pulse' && a.playState !== 'idle')
    ).toHaveLength(0);
    await at(1360);
    expect(last(made, 'take').currentTime).toBe(350);
    expect(last(made, 'pulse').currentTime).toBe(10);
  });

  test('a takeout ends with the rest state: what the hooks played is cancelled', async () => {
    let box!: HTMLElement;
    const { made, at } = await scheduled(
      (made, stageBox) => {
        box = stageBox;
        return {
          rest: () => [[box, { opacity: 0 }]],
          take: animation(made, 'take'),
          takeout: animation(made, 'takeout'),
        };
      },
      [play(1000), stop(2000)]
    );
    await at(2050);
    expect(last(made, 'take').currentTime).toBe(100);
    expect(last(made, 'takeout').currentTime).toBe(50);
    box.style.opacity = '';
    await at(2200);
    expect(last(made, 'take').playState).toBe('idle');
    expect(last(made, 'takeout').playState).toBe('idle');
    expect(box.style.opacity).toBe('0');
  });

  test('a kept animation plays from its start at every take, after any replay', async () => {
    const kept = new FakeAnimation('kept', { state: 'idle' });
    const { at } = await scheduled(
      () => ({ take: () => fake(kept) }),
      [play(1000), stop(2000), play(3000)]
    );
    for (const ms of [1050, 3020, 1050, 3020]) {
      await at(ms);
      expect(kept.currentTime).toBe(ms % 1000);
    }
  });

  /**
   * A kept animation made in setup() and paused part way, on the box, and
   * the stage's root listing it, as a browser's getAnimations() would.
   */
  const pausedInSetup = (box: HTMLElement) => {
    const kept = new FakeAnimation('kept', {
      state: 'paused',
      currentTime: 30,
      target: box,
    });
    Object.assign(box.getRootNode(), { getAnimations: () => [fake(kept)] });
    return kept;
  };

  test('a kept animation paused part way goes on from there, after any replay', async () => {
    let kept!: FakeAnimation;
    const { at } = await scheduled(
      (_made, box) => {
        kept = pausedInSetup(box);
        return { take: () => fake(kept) };
      },
      [play(1000)]
    );
    for (const ms of [1020, 1500, 1020]) {
      await at(ms);
      expect(kept.currentTime).toBe(Math.min(100, 30 + ms - 1000));
    }
  });

  test('a kept animation that ended and still shows its end is left as it is', async () => {
    const kept = new FakeAnimation('kept', { state: 'idle' });
    const { made, at } = await scheduled(
      (made) => ({
        take: () => fake(kept),
        actions: { pulse: () => fake(kept) },
        takeout: animation(made, 'takeout'),
      }),
      // The pulse plays nothing: the takeout after it waits for nothing.
      [play(1000), pulse(2000), stop(2000)]
    );
    await at(2050);
    expect(kept.currentTime).toBe(100);
    expect(last(made, 'takeout').currentTime).toBe(50);
  });

  test('a kept animation without a fill plays again from its start', async () => {
    const kept = new FakeAnimation('pulse', { state: 'idle', fill: 'none' });
    const { at } = await scheduled(
      () => ({ actions: { pulse: () => fake(kept) } }),
      [pulse(1000), pulse(2000)]
    );
    await at(2040);
    expect(kept.currentTime).toBe(40);
  });

  test('a takeout that reverses the take plays it back, and the next replay plays it forwards', async () => {
    const kept = new FakeAnimation('kept', { state: 'idle' });
    const { at } = await scheduled(
      () => ({
        take: () => fake(kept),
        takeout: () => {
          kept.reverse();
          return fake(kept);
        },
      }),
      [play(1000), stop(2000)]
    );
    await at(2030);
    expect(kept).toMatchObject({ currentTime: 70, playbackRate: -1 });
    await at(1030);
    expect(kept).toMatchObject({ currentTime: 30, playbackRate: 1 });
  });

  test('a timing a takeout gave a kept animation is not left on it for the next replay', async () => {
    const kept = new FakeAnimation('kept', { state: 'idle' });
    const { at } = await scheduled(
      (made) => ({
        take: () => fake(kept),
        takeout: () => {
          kept.effect.updateTiming({ duration: 400 });
          return animation(made, 'takeout')();
        },
      }),
      [play(1000), stop(2000)]
    );
    await at(2050);
    expect(kept.effect.getTiming().duration).toBe(400);
    await at(1050);
    expect(kept.effect.getTiming().duration).toBe(100);
    expect(kept.currentTime).toBe(50);
  });

  test('a rate set with updatePlaybackRate() counts', async () => {
    const { made, at } = await scheduled(
      (made) => ({
        take: () => {
          const a = animation(made, 'take')();
          a.updatePlaybackRate(2);
          return a;
        },
        actions: { pulse: animation(made, 'pulse') },
      }),
      [play(1000), pulse(1000)]
    );
    // Twice as fast: 50 ms long, so the pulse starts at 1050.
    await at(1020);
    expect(last(made, 'take').currentTime).toBe(40);
    await at(1060);
    expect(last(made, 'pulse').currentTime).toBe(10);
  });

  test('a kept animation that ended and is given a longer duration goes on', async () => {
    const kept = new FakeAnimation('kept', { state: 'idle' });
    const { at } = await scheduled(
      () => ({
        take: () => fake(kept),
        actions: {
          pulse: () => {
            kept.effect.updateTiming({ duration: 200 });
            return fake(kept);
          },
        },
      }),
      [play(1000), pulse(2000)]
    );
    await at(2050);
    expect(kept.currentTime).toBe(150);
  });

  test('a kept animation finished again by a hook at its end is left as it is', async () => {
    const kept = new FakeAnimation('kept', { state: 'idle' });
    const { made, at } = await scheduled(
      (made) => ({
        take: () => fake(kept),
        actions: { pulse: () => (kept.finish(), fake(kept)) },
        takeout: animation(made, 'takeout'),
      }),
      [play(1000), pulse(2000), stop(2000)]
    );
    await at(2050);
    expect(kept.currentTime).toBe(100);
    expect(last(made, 'takeout').currentTime).toBe(50);
  });

  test('a kept animation paused part way shows so before its first take, after any replay', async () => {
    let kept!: FakeAnimation;
    const { at } = await scheduled(
      (_made, box) => {
        kept = pausedInSetup(box);
        return { take: () => fake(kept) };
      },
      [play(1000)]
    );
    for (const ms of [500, 1020, 500]) {
      await at(ms);
      expect(kept).toMatchObject({
        playState: 'paused',
        currentTime: ms < 1000 ? 30 : 50,
      });
    }
  });

  test('a kept animation paused part way that a hook plays goes on from there, after any replay', async () => {
    let kept!: FakeAnimation;
    const { at } = await scheduled(
      (_made, box) => {
        kept = pausedInSetup(box);
        return { take: () => (kept.play(), fake(kept)) };
      },
      [play(1000)]
    );
    for (const ms of [1020, 1020]) {
      await at(ms);
      expect(kept.currentTime).toBe(50);
      await at(500);
    }
  });

  test('a kept animation paused part way in an open shadow root under the stage is found', async () => {
    let kept!: FakeAnimation;
    const { at } = await scheduled(
      (_made, box) => {
        const inner = box.attachShadow({ mode: 'open' });
        const dot = document.createElement('i');
        inner.append(dot);
        kept = new FakeAnimation('kept', {
          state: 'paused',
          currentTime: 30,
          target: dot,
        });
        Object.assign(inner, { getAnimations: () => [fake(kept)] });
        return { take: () => fake(kept) };
      },
      [play(1000)]
    );
    for (const ms of [500, 1020]) {
      await at(ms);
      expect(kept.currentTime).toBe(ms < 1000 ? 30 : 50);
    }
  });

  test('keyframes a later hook gave a kept animation are not left on it for the next replay', async () => {
    const kept = new FakeAnimation('kept', { state: 'idle' });
    const { at } = await scheduled(
      () => ({
        take: () => fake(kept),
        actions: {
          pulse: () => {
            kept.effect.setKeyframes([{ opacity: 0.5 }]);
            return fake(kept);
          },
        },
      }),
      [play(1000), pulse(2000)]
    );
    await at(1050);
    expect(kept.effect.getKeyframes()).toEqual([
      { composite: 'auto', computedOffset: 1 },
    ]);
  });

  test('a kept animation paused part way shows its own timing, keyframes and composite before a take that changes them', async () => {
    let kept!: FakeAnimation;
    const { at } = await scheduled(
      (_made, box) => {
        kept = pausedInSetup(box);
        return {
          take: () => {
            kept.effect.updateTiming({ duration: 200 });
            kept.effect.setKeyframes([{ opacity: 0.5 }]);
            kept.effect.composite = 'add';
            return fake(kept);
          },
        };
      },
      [play(1000)]
    );
    await at(500);
    expect(kept.effect.composite).toBe('replace');
    expect(kept.effect.getTiming().duration).toBe(100);
    expect(kept.effect.getKeyframes()).toEqual([
      { composite: 'auto', computedOffset: 1 },
    ]);
    expect(kept.currentTime).toBe(30);
  });

  test('an animation a hook makes and pauses is not put back by a replay', async () => {
    const { made, at } = await scheduled(
      (made) => ({
        take: () => {
          const a = animation(made, 'take')();
          a.pause();
          a.currentTime = 50;
          return a;
        },
      }),
      [play(1000)]
    );
    await at(1020);
    expect(last(made, 'take').currentTime).toBe(70);
    await at(500);
    expect(made.filter((a) => a.playState !== 'idle')).toHaveLength(0);
  });

  test('a kept animation a take first returns reversed is reversed at every replay', async () => {
    const kept = new FakeAnimation('kept', { state: 'idle' });
    const { at } = await scheduled(
      () => ({ take: () => (kept.reverse(), fake(kept)) }),
      [play(1000)]
    );
    for (const ms of [1030, 1030]) {
      await at(ms);
      expect(kept).toMatchObject({ currentTime: 70, playbackRate: -1 });
      await at(0);
    }
  });

  test('a hook that returns only a kept animation that ended warns once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const kept = new FakeAnimation('kept', { state: 'idle' });
    const { at } = await scheduled(
      () => ({
        take: () => fake(kept),
        actions: { pulse: () => (kept.finish(), fake(kept)) },
      }),
      [play(1000), pulse(2000), pulse(3000)]
    );
    await at(3050);
    await at(3050);
    expect(kept.currentTime).toBe(100);
    expect(
      warn.mock.calls.filter(([m]) => String(m).includes('shows its end'))
    ).toHaveLength(1);
  });

  test('a kept animation that ended does not warn in an array', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const kept = new FakeAnimation('kept', { state: 'idle' });
    const { made, at } = await scheduled(
      (made) => ({
        take: () => fake(kept),
        actions: { pulse: () => [fake(kept), animation(made, 'pulse')()] },
        takeout: () => [fake(kept)],
      }),
      [play(1000), pulse(2000), stop(3000)]
    );
    await at(2050);
    expect(last(made, 'pulse').currentTime).toBe(50);
    await at(3050);
    expect(warn.mock.calls).toEqual([]);
  });

  test('a kept animation that ended and is given a shorter duration is left as it is', async () => {
    const kept = new FakeAnimation('kept', { state: 'idle' });
    const { made, at } = await scheduled(
      (made) => ({
        take: () => fake(kept),
        actions: {
          pulse: () => {
            kept.effect.updateTiming({ duration: 50 });
            return fake(kept);
          },
        },
        takeout: animation(made, 'takeout'),
      }),
      [play(1000), pulse(2000), stop(2000)]
    );
    await at(2030);
    expect(kept.currentTime).toBe(100);
    expect(last(made, 'takeout').currentTime).toBe(30);
  });

  test('an animation that ended on an element thrown away is cancelled when another is returned', async () => {
    let box!: HTMLElement;
    const { made, at } = await scheduled(
      (made, stageBox) => {
        box = stageBox;
        return {
          take: animation(made, 'take', { target: box }),
          actions: {
            pulse: () => {
              box.remove();
              return animation(made, 'pulse')();
            },
          },
        };
      },
      [play(1000), pulse(2000)]
    );
    await at(1500);
    expect(last(made, 'take').playState).toBe('paused');
    await at(2050);
    expect(last(made, 'take').playState).toBe('idle');
  });

  test('an animation played backwards starts at its end', async () => {
    const { made, at } = await scheduled(
      (made) => ({
        take: animation(made, 'take', { state: 'idle', reversed: true }),
      }),
      [play(1000)]
    );
    await at(1030);
    expect(last(made, 'take').currentTime).toBe(70);
  });

  test('an endless animation goes on, and holds the schedule', async () => {
    const { made, at } = await scheduled(
      (made) => ({
        take: animation(made, 'take', { iterations: Infinity }),
        actions: { pulse: animation(made, 'pulse') },
      }),
      [play(1000), pulse(2000)]
    );
    await at(9000);
    expect(last(made, 'take').currentTime).toBe(8000);
    expect(
      made.filter((a) => a.name === 'pulse' && a.playState !== 'idle')
    ).toHaveLength(0);
  });

  test('a staggered take: each placed from its own start, and as long as the last', async () => {
    const { made, at } = await scheduled(
      (made) => ({
        take: () =>
          stagger(
            ['a', 'b', 'c'].map((name) =>
              animation(made, name, { duration: 200 })()
            ),
            100
          ),
        actions: { pulse: animation(made, 'pulse') },
      }),
      [play(1000), pulse(1100)]
    );
    const times = () =>
      ['a', 'b', 'c'].map((name) => last(made, name).currentTime);
    const progress = () =>
      ['a', 'b', 'c'].map(
        (name) => last(made, name).effect.getComputedTiming().progress
      );
    // b and c are still in their delays: they show what is under them.
    await at(1050);
    expect(times()).toEqual([50, 50, 50]);
    expect(progress()).toEqual([0.25, null, null]);
    await at(1250);
    expect(times()).toEqual([200, 250, 250]);
    expect(progress()).toEqual([1, 0.75, 0.25]);
    // The pulse waits for the last, 400 ms in.
    await at(1399);
    expect(
      made.filter((a) => a.name === 'pulse' && a.playState !== 'idle')
    ).toHaveLength(0);
    await at(1410);
    expect(times()).toEqual([200, 300, 400]);
    expect(last(made, 'pulse').currentTime).toBe(10);
    // Back, replayed: the same frame again.
    await at(1250);
    expect(times()).toEqual([200, 250, 250]);
    expect(progress()).toEqual([1, 0.75, 0.25]);
  });

  test('kept animations staggered at every take keep the same delays, after any replay', async () => {
    const kept = ['a', 'b'].map(
      (name) => new FakeAnimation(name, { state: 'idle', delay: 10 })
    );
    const { at } = await scheduled(
      () => ({ take: () => stagger(kept.map(fake), 100) }),
      [play(1000), stop(2000), play(3000)]
    );
    for (const ms of [1080, 3080, 1080, 3080]) {
      await at(ms);
      expect(kept.map((a) => a.effect.getTiming().delay)).toEqual([10, 110]);
      expect(kept.map((a) => a.currentTime)).toEqual([80, 80]);
      expect(kept.map((a) => a.effect.getComputedTiming().progress)).toEqual([
        0.7,
        null,
      ]);
    }
  });

  test('a chained take: each starts as the one before it ends', async () => {
    const { made, at } = await scheduled(
      (made) => ({
        take: () =>
          chain([
            animation(made, 'a', { duration: 100, endDelay: 50 })(),
            animation(made, 'b', { duration: 200 })(),
          ]),
        actions: { pulse: animation(made, 'pulse') },
      }),
      [play(1000), pulse(1100)]
    );
    await at(1200);
    expect(last(made, 'b').effect.getComputedTiming().progress).toBe(0.25);
    await at(1360);
    expect(last(made, 'b').currentTime).toBe(350);
    expect(last(made, 'pulse').currentTime).toBe(10);
  });

  test('a CSS animation in what a hook returns is left to the clock, said once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const css = cssAnimationOf('blink');
    const { made, at } = await scheduled(
      (made) => ({ take: () => [fake(css), animation(made, 'take')()] }),
      [play(1000)]
    );
    await at(1050);
    await at(1020);
    expect(css).toMatchObject({ playState: 'running', cancels: 0 });
    expect(last(made, 'take').currentTime).toBe(20);
    expect(
      warn.mock.calls.filter(([m]) => String(m).includes('CSS animation'))
    ).toHaveLength(1);
  });

  test('a hook that returns something else than a Web Animation fails the frame, saying so', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const graphic = makeGraphic(
      () => ({ take: () => ({}) as unknown as Animation }),
      { nonRealTime: true }
    );
    await graphic.element.load({
      renderType: 'non-realtime',
      renderCharacteristics: {},
    });
    await graphic.element.setActionsSchedule!({
      schedule: [play(1000)],
    } as never);
    const result = await graphic.element.goToTime!({ timestamp: 1000 });
    expect(result).toMatchObject({
      statusCode: 500,
      statusMessage: expect.stringMatching(/not a Web Animation/),
    });
  });

  // Issue 1, item 82: a seek at or after a scheduled action the graphic
  // refused answers the refusal, as live answers the action; one before it
  // answers 200.
  test.each([
    {
      what: 'a take that refuses',
      hooks: (made: FakeAnimation[]) => ({
        take: () => {
          throw new UnsupportedError('not now');
        },
        takeout: animation(made, 'takeout', { duration: 300 }),
      }),
      schedule: [play(1000)],
      refusedAt: 1000,
      answer: { statusCode: 400, statusMessage: 'not now' },
    },
    {
      what: 'an update update() refuses',
      hooks: (made: FakeAnimation[]) => ({
        take: animation(made, 'take', { duration: 400 }),
        update: () => {
          throw new UnsupportedError('no update', 422);
        },
      }),
      schedule: [
        play(0),
        {
          timestamp: 600,
          action: { type: 'updateAction', params: { data: { text: 'B' } } },
        },
      ],
      refusedAt: 600,
      answer: { statusCode: 422, statusMessage: 'no update' },
    },
    {
      what: 'a custom action that refuses',
      hooks: (made: FakeAnimation[]) => ({
        take: animation(made, 'take', { duration: 400 }),
        actions: {
          pulse: () => {
            throw new UnsupportedError('no pulse', 501);
          },
        },
      }),
      schedule: [play(0), pulse(700)],
      refusedAt: 700,
      answer: { statusCode: 501, statusMessage: 'no pulse' },
    },
  ])(
    'a seek past $what answers the refusal (item 82)',
    async ({ hooks, schedule, refusedAt, answer }) => {
      const graphic = makeGraphic(hooks, { nonRealTime: true });
      await graphic.element.load({
        renderType: 'non-realtime',
        renderCharacteristics: {},
      });
      await graphic.element.setActionsSchedule!({ schedule } as never);
      for (const timestamp of [
        refusedAt - 100,
        refusedAt,
        refusedAt + 1600,
        refusedAt - 100,
      ]) {
        expect(
          await graphic.element.goToTime!({ timestamp }),
          `goToTime(${timestamp})`
        ).toEqual(timestamp < refusedAt ? { statusCode: 200 } : answer);
      }
    }
  );

  // Issue 1, item 161: a step that fails as live fails its action (a hook
  // that throws) ends the plan there; a seek before it answers 200 with
  // live's frame, and one at or after it live's 500.
  test.each([
    {
      what: 'a take that throws',
      hooks: (made: FakeAnimation[]) => ({
        take: (_step: number, data: { text: string }) => {
          if (data.text === 'B') throw new Error('No take of B');
          return animation(made, 'take', { duration: 400 })();
        },
        takeout: animation(made, 'takeout', { duration: 300 }),
      }),
      schedule: [
        play(0),
        stop(500),
        {
          timestamp: 900,
          action: { type: 'updateAction', params: { data: { text: 'B' } } },
        },
        play(1000),
      ],
      failsAt: 1000,
      message: 'No take of B',
    },
    {
      what: 'an update() that throws',
      hooks: (made: FakeAnimation[]) => ({
        take: animation(made, 'take', { duration: 400 }),
        update: () => {
          throw new Error('No update');
        },
      }),
      schedule: [
        play(0),
        {
          timestamp: 600,
          action: { type: 'updateAction', params: { data: { text: 'B' } } },
        },
      ],
      failsAt: 600,
      message: 'No update',
    },
    {
      what: 'a custom action that throws',
      hooks: (made: FakeAnimation[]) => ({
        take: animation(made, 'take', { duration: 400 }),
        actions: {
          pulse: () => {
            throw new Error('No pulse');
          },
        },
      }),
      schedule: [play(0), pulse(700)],
      failsAt: 700,
      message: 'No pulse',
    },
  ])(
    'a seek before $what answers 200, one at or after it 500 (item 161)',
    async ({ hooks, schedule, failsAt, message }) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const graphic = makeGraphic(hooks, { nonRealTime: true });
      await graphic.element.load({
        renderType: 'non-realtime',
        renderCharacteristics: {},
      });
      await graphic.element.setActionsSchedule!({ schedule } as never);
      for (const timestamp of [300, failsAt, failsAt + 1600, 300]) {
        expect(
          await graphic.element.goToTime!({ timestamp }),
          `goToTime(${timestamp})`
        ).toEqual(
          timestamp < failsAt
            ? { statusCode: 200 }
            : { statusCode: 500, statusMessage: message }
        );
      }
      // Drawn as live is at 300: the first take part way.
      expect(last(graphic.made, 'take').currentTime).toBe(300);
    }
  );

  const change = (
    timestamp: number,
    text: string,
    skipAnimation = false
  ): Entry => ({
    timestamp,
    action: { type: 'updateAction', params: { data: { text }, skipAnimation } },
  });

  test.each([false, true])(
    'an update with onAir fails export from its second half (skipAnimation: %s, item 163)',
    async (skipAnimation) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const onAir = vi.fn(() => undefined);
      const into = vi.fn(() => undefined);
      const { element, made, at } = await scheduled(
        (made) => ({
          take: animation(made, 'take', { duration: 400 }),
          update: (_prev, next: { text: string }) => ({
            out: animation(made, 'out', { duration: 200 }),
            ...(next.text === 'B'
              ? { in: animation(made, 'in', { duration: 200 }) }
              : { onAir, in: into }),
          }),
        }),
        [play(0), change(1000, 'B'), change(2000, 'C', skipAnimation)]
      );
      const failsAt = skipAnimation ? 2000 : 2200;
      const failed = {
        statusCode: 500,
        statusMessage:
          '"waapi-test": this animator can\'t export update().onAir(). Export fails from the update\'s second half whenever onAir is given, without calling it: leave it out for export, or use tempo, whose export draws it.',
      };
      expect(await element.goToTime!({ timestamp: 3000 })).toEqual(failed);
      await at(failsAt - 1);
      expect(await element.goToTime!({ timestamp: failsAt })).toEqual(failed);
      await at(1300);
      expect(last(made, 'in').currentTime).toBe(100);
      expect(await element.goToTime!({ timestamp: 2300 })).toEqual(failed);
      if (!skipAnimation) {
        await at(2100);
        expect(last(made, 'out').currentTime).toBe(100);
      }
      expect(onAir).not.toHaveBeenCalled();
      expect(into).not.toHaveBeenCalled();
    }
  );

  test('an update whose onAir is undefined exports as one without it (item 163)', async () => {
    const { element, made, at } = await scheduled(
      (made) => ({
        take: animation(made, 'take', { duration: 400 }),
        update: () => ({
          out: animation(made, 'out', { duration: 200 }),
          onAir: undefined,
          in: animation(made, 'in', { duration: 200 }),
        }),
      }),
      [play(0), change(1000, 'B')]
    );
    await at(1300);
    expect(last(made, 'in').currentTime).toBe(100);
    expect(await element.goToTime!({ timestamp: 1250 })).toEqual({
      statusCode: 200,
    });
  });

  test('an inherited onAir fails export too (item 163)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const onAir = vi.fn(() => undefined);
    const { element, at } = await scheduled(
      (made) => ({
        take: animation(made, 'take', { duration: 400 }),
        update: () =>
          Object.assign(Object.create({ onAir }), {
            out: animation(made, 'out', { duration: 200 }),
          }),
      }),
      [play(0), change(1000, 'B')]
    );
    await at(1100);
    expect(await element.goToTime!({ timestamp: 1200 })).toMatchObject({
      statusCode: 500,
    });
    expect(onAir).not.toHaveBeenCalled();
  });

  test.each(['prepare', 'render'])(
    '%s refusing the update comes before its onAir (item 163)',
    async (hook) => {
      const onAir = vi.fn(() => undefined);
      const { element } = await scheduled(
        (made) => ({
          take: animation(made, 'take', { duration: 400 }),
          [hook](data: { text: string }) {
            if (data.text === 'B') throw new UnsupportedError('No B', 422);
          },
          update: () => ({
            out: animation(made, 'out', { duration: 200 }),
            onAir,
          }),
        }),
        [play(0), change(1000, 'B')]
      );
      expect(await element.goToTime!({ timestamp: 1200 })).toEqual({
        statusCode: 422,
        statusMessage: 'No B',
      });
      expect(onAir).not.toHaveBeenCalled();
    }
  );

  // Issue 1, item 173: data no entry gives, which only a planning pass
  // reaches (updates merged after a refused one), whose prepare() throws:
  // tied to the time of the update that shows it, as live fails it there.
  test('merged data whose prepare() throws fails seeks from its update on (item 173)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const descriptor = defineGraphic({
      id: 'waapi-merged',
      name: 'WAAPI merged',
      stepCount: 1,
      supportsNonRealTime: true,
      schema: gdd.object({
        text: gdd.singleLine({ default: 'Hello' }),
        n: gdd.number({ default: 0 }),
      }),
    });
    const made: FakeAnimation[] = [];
    const Element = waapiElement(descriptor, {
      url: 'https://renderer.example/waapi-merged.mjs',
      setup: () => ({
        take: animation(made, 'take', { duration: 400 }),
        prepare(data: { text: string; n: number }) {
          if (data.text !== 'X') return undefined;
          if (data.n === 0) throw new UnsupportedError('No X');
          throw new Error('No X with 1');
        },
      }),
    });
    const tag = `waapi-merged-${Math.random().toString(36).slice(2)}`;
    customElements.define(
      tag,
      class extends (Element as unknown as CustomElementConstructor) {}
    );
    const element = document.createElement(tag) as InstanceType<typeof Element>;
    graphics.push(element);
    document.body.append(element);
    await element.load({
      renderType: 'non-realtime',
      renderCharacteristics: {},
    });
    // Both during the take (0-400): merged into one update at 400, of data
    // no entry gives (X with 1).
    const update = (timestamp: number, data: object): Entry => ({
      timestamp,
      action: { type: 'updateAction', params: { data } },
    });
    await element.setActionsSchedule!({
      schedule: [play(0), update(100, { text: 'X' }), update(200, { n: 1 })],
    } as never);
    for (const timestamp of [300, 400, 2000, 300]) {
      expect(
        await element.goToTime!({ timestamp }),
        `goToTime(${timestamp})`
      ).toEqual(
        timestamp < 400
          ? { statusCode: 200 }
          : { statusCode: 500, statusMessage: 'No X with 1' }
      );
    }
    expect(last(made, 'take').currentTime).toBe(300);
  });
});

describe('stagger() and chain()', () => {
  const timed = (options: ConstructorParameters<typeof FakeAnimation>[1]) =>
    new FakeAnimation('a', options);
  const delays = (animations: FakeAnimation[]) =>
    animations.map((a) => a.effect.getTiming().delay);

  test('stagger() adds i * step to the delay each was made with, and returns the same array', () => {
    const animations = [timed({}), timed({ delay: 30 }), timed({})];
    const list = animations.map(fake);
    expect(stagger(list, 80)).toBe(list);
    expect(delays(animations)).toEqual([0, 110, 160]);
    // The whole: the last ends at 160 + 100.
    expect(
      Math.max(...animations.map((a) => a.effect.getComputedTiming().endTime))
    ).toBe(260);
  });

  test('staggered again, an animation keeps its delay, and is not retimed', () => {
    const animations = [timed({}), timed({ delay: 30 })];
    stagger(animations.map(fake), 80);
    const retimed = animations.map((a) => vi.spyOn(a.effect, 'updateTiming'));
    stagger(animations.map(fake), 80);
    expect(delays(animations)).toEqual([0, 110]);
    for (const spy of retimed) expect(spy).not.toHaveBeenCalled();
    // Another step counts from the delay it was made with.
    stagger(animations.map(fake), 40);
    expect(delays(animations)).toEqual([0, 70]);
  });

  test('a negative step starts the later ones part way in', () => {
    const animations = [timed({}), timed({}), timed({})];
    stagger(animations.map(fake), -50);
    expect(delays(animations)).toEqual([0, -50, -100]);
  });

  test('chain() starts each at the end of the one before it, its iterations and end delay too, plus the gap', () => {
    const animations = [
      timed({ duration: 100, iterations: 2, endDelay: 20 }),
      timed({ delay: 10, duration: 50 }),
      timed({ duration: 100 }),
    ];
    const list = animations.map(fake);
    expect(chain(list)).toBe(list);
    // 220; then 220 + 10 + 50 = 280.
    expect(delays(animations)).toEqual([0, 230, 280]);
    chain(list, -30);
    expect(delays(animations)).toEqual([0, 200, 220]);
  });

  test('chain() takes an endless animation last, and throws on one before', () => {
    const endless = () => timed({ iterations: Infinity });
    const animations = [timed({}), endless()];
    chain(animations.map(fake));
    expect(delays(animations)).toEqual([0, 100]);
    expect(() => chain([endless(), timed({})].map(fake))).toThrow(
      /animation 0 never ends/
    );
  });

  test('a step or gap that is not a finite number throws', () => {
    expect(() => stagger([fake(timed({}))], Number.NaN)).toThrow(RangeError);
    expect(() => chain([fake(timed({}))], Infinity)).toThrow(RangeError);
  });

  test('a staggered take ends with the last animation; a skip finishes them all', async () => {
    const take = (made: FakeAnimation[]) => () =>
      stagger(
        ['a', 'b', 'c'].map((name) => animation(made, name)()),
        100
      );
    const { element, made } = makeGraphic((made) => ({ take: take(made) }));
    await load(element);
    let done = false;
    const played = element.playAction({}).then(() => (done = true));
    await frame();
    expect(delays(made)).toEqual([0, 100, 200]);
    made[0]!.finish();
    made[1]!.finish();
    await frame();
    expect(done).toBe(false);
    made[2]!.finish();
    await played;
    expect(done).toBe(true);

    const skipped = makeGraphic((made) => ({ take: take(made) }));
    await load(skipped.element);
    expect(await skipped.element.playAction(skip)).toMatchObject({
      statusCode: 200,
    });
    expect(skipped.made.map((a) => [a.playState, a.currentTime])).toEqual([
      ['finished', 100],
      ['finished', 200],
      ['finished', 300],
    ]);
  });
});

describe('waapiElement, the rest state at load', () => {
  test.each([false, true])(
    'build() and prepare() see the elements at rest (non-real time: %s)',
    async (nonRealTime) => {
      const seen: string[] = [];
      const { element } = makeGraphic(
        (made, box) => {
          // Shown, as the stylesheet would show it, until rest() applies.
          box.style.opacity = '1';
          return {
            rest: () => [[box, { opacity: 0 }]],
            build: () => void seen.push(`build ${box.style.opacity}`),
            prepare: () => void seen.push(`prepare ${box.style.opacity}`),
            take: animation(made, 'take'),
          };
        },
        { nonRealTime }
      );
      await element.load({
        renderType: nonRealTime ? 'non-realtime' : 'realtime',
        renderCharacteristics: {},
      });
      expect(seen).toEqual(['build 0', 'prepare 0']);
    }
  );
});

describe('waapiElement, the rest state after an update off air', () => {
  test.each([false, true])(
    'an element render() makes anew gets its rest styles (non-real time: %s)',
    async (nonRealTime) => {
      let span!: () => HTMLElement;
      const { element } = makeGraphic(
        (made, box) => {
          span = () => box.querySelector('span')!;
          return {
            rest: () => [[box.querySelector('span'), { opacity: 0 }]],
            // A new element for every render.
            render(data: { text: string }) {
              box.innerHTML = `<span>${data.text}</span>`;
            },
            take: animation(made, 'take'),
          };
        },
        { nonRealTime }
      );
      await element.load({
        renderType: nonRealTime ? 'non-realtime' : 'realtime',
        renderCharacteristics: {},
      });
      if (nonRealTime) {
        await element.setActionsSchedule!({
          schedule: [
            {
              timestamp: 1000,
              action: { type: 'updateAction', params: { data: { text: 'B' } } },
            },
          ],
        });
        await element.goToTime!({ timestamp: 1500 });
      } else {
        await element.updateAction({ data: { text: 'B' } });
      }
      expect(span().textContent).toBe('B');
      expect(span().style.opacity).toBe('0');
    }
  );

  test('it does not cancel what a custom action left filling off air', async () => {
    let pulse!: FakeAnimation;
    let span!: () => HTMLElement;
    const { element } = makeGraphic((made, box) => {
      span = () => box.querySelector('span')!;
      return {
        rest: () => [[box.querySelector('span'), { opacity: 0 }]],
        render(data: { text: string }) {
          box.innerHTML = `<span>${data.text}</span>`;
        },
        actions: {
          pulse: () => {
            pulse = new FakeAnimation('pulse', { target: box });
            made.push(pulse);
            return fake(pulse);
          },
        },
      };
    });
    await load(element);
    await element.customAction({ id: 'pulse', payload: null, ...skip });
    expect(pulse.playState).toBe('finished');
    await element.updateAction({ data: { text: 'B' } });
    expect(pulse.cancels).toBe(0);
    expect(pulse.playState).toBe('finished');
    expect(span().style.opacity).toBe('0');
  });
});

// Item 286. Only the update's own refusal can be replaced, even when
// another action refuses at the same time.
test.each([true, false])(
  'off air, the recovery refusal answers the update (update first %s)',
  async (first) => {
    const { element } = makeGraphic(
      () => ({
        take() {
          throw new UnsupportedError('no take');
        },
        prepare: () => true,
        render(data: { text: string }, made) {
          if (data.text === 'X') throw new UnsupportedError('no X', 409);
          if (made === undefined)
            throw new UnsupportedError('need preparation', 422, {
              retry: true,
            });
        },
      }),
      { nonRealTime: true }
    );
    await element.load({
      renderType: 'non-realtime',
      renderCharacteristics: {},
    });
    const update = {
      timestamp: 100,
      action: {
        type: 'updateAction' as const,
        params: { data: { text: 'X' } },
      },
    };
    const play = {
      timestamp: 100,
      action: { type: 'playAction' as const, params: {} },
    };
    await element.setActionsSchedule!({
      schedule: first ? [update, play] : [play, update],
    });
    for (const timestamp of [99, 100, 200, 99, 100]) {
      expect(await element.goToTime!({ timestamp })).toEqual(
        timestamp < 100
          ? { statusCode: 200 }
          : first
            ? {
                statusCode: 422,
                statusMessage: 'need preparation',
                result: { retry: true },
              }
            : { statusCode: 400, statusMessage: 'no take' }
      );
    }
  }
);

// Item 288. The recovery that refuses still puts back the rest state, also on
// a seek straight past it, so the take reads it and is planned as long as it
// is drawn. A frame doesn't depend on the ones drawn before.
describe('waapiElement, the take after a refusal off air, whatever the seek order', () => {
  const entry = (timestamp: number, type: string, params: object = {}) => ({
    timestamp,
    action: { type, params },
  });
  const play = entry(3000, 'playAction');
  // Between the end of the take over the rest state (500 ms) and that of the
  // take over anything else (1000 ms).
  const stop = entry(3700, 'stopAction');
  const update = (text: string) =>
    entry(2000, 'updateAction', { data: { text } });

  /**
   * Off air, the box rests at opacity 0. The custom action writes 0.7 there,
   * which its animation doesn't hold. render() reads the opacity: when it
   * read 0, the take lasts 500 ms, not 1000, and the custom action 200 ms,
   * not 400. With `countFromSeen` the take always lasts 500 ms, and the
   * graphic has two steps when render() read 0, one otherwise. render()
   * refuses the text R, and with `refuseRecovery` any data without what
   * prepare() made. in() refuses X. With `refuseShown`, render() refuses a
   * text A over the opacity an update's out() left and once the custom action
   * has played ('any'), with what prepare() made when it last read that
   * opacity ('prepared'), or with it once X was rendered, until the load
   * data is or a take is built ('flag'). With `hold`, the graphic has no
   * steps. With `restFromText`, the box rests at opacity 0.3 for the text B.
   */
  async function graphic({
    refuseRecovery = true,
    countFromSeen = false,
    nonRealTime = true,
    prepare = true,
    refuseShown = undefined as 'any' | 'prepared' | 'flag' | undefined,
    hold = false,
    restFromText = false,
  } = {}) {
    let seen = '';
    let drawn = '';
    let shownBox!: HTMLElement;
    let renders = 0;
    const log: string[] = [];
    const { element, made } = makeGraphic(
      (made, box, g) => ({
        ...(prepare && { prepare: (data: { text: string }) => data.text }),
        ...(hold && { hold: () => 5000 }),
        rest: () => {
          log.push('rest');
          const opacity = restFromText && g.data.text === 'B' ? 0.3 : 0;
          return [[box, { opacity }]];
        },
        render(data: { text: string; share: number }, prepared: unknown) {
          // A planning pass that starts over for ever never gives the
          // test's timeout a turn.
          if (++renders > 1000) throw new Error('rendered for ever');
          if (
            data.text === 'A' &&
            (refuseShown === 'any'
              ? box.style.opacity === '0.5' ||
                made.some((a) => a.name === 'pulse' && a.playState !== 'idle')
              : prepared !== undefined &&
                (refuseShown === 'flag'
                  ? box.dataset.flag
                  : refuseShown && seen === '0.5'))
          ) {
            log.push('refused');
            throw new UnsupportedError('shown already');
          }
          if (refuseRecovery && prepared === undefined) {
            log.push('refused');
            throw new UnsupportedError('need preparation');
          }
          if (data.text === 'R') throw new UnsupportedError('No R');
          log.push('render');
          if (data.text === 'X') box.dataset.flag = 'X';
          if (data.text === 'Hello') delete box.dataset.flag;
          seen = box.style.opacity;
          drawn = `${data.text} ${data.share}`;
          shownBox = box;
        },
        stepCount: () => (seen === '0' ? 2 : 1),
        take: () => {
          log.push('take');
          delete box.dataset.flag;
          const duration = countFromSeen || seen === '0' ? 500 : 1000;
          return animation(made, 'take', { duration })();
        },
        takeout: animation(made, 'takeout', { duration: 400 }),
        update: () => ({
          out: () => {
            box.style.opacity = '0.5';
            return animation(made, 'out', { duration: 200 })();
          },
          in: () => {
            throw new UnsupportedError('No X');
          },
        }),
        actions: {
          pulse: () => {
            const duration = seen === '0' ? 200 : 400;
            box.style.opacity = '0.7';
            return animation(made, 'pulse', { duration })();
          },
        },
      }),
      { nonRealTime, stepCount: countFromSeen ? -1 : hold ? 0 : 1 }
    );
    await element.load({
      renderType: nonRealTime ? 'non-realtime' : 'realtime',
      renderCharacteristics: {},
    });
    /** The last one made of each name, if it is still shown: length, time. */
    const shown = (names: string[]) =>
      names.map((name) => {
        const last = made
          .filter((a) => a.name === name && a.playState !== 'idle')
          .at(-1);
        return last && [last.effect.getTiming().duration, last.currentTime];
      });
    /** The text and share rendered last, and the opacity on the page. */
    const page = () => [drawn, shownBox.style.opacity];
    return { element, log, shown, seen: () => seen, page };
  }

  const pulseAt = (timestamp: number) =>
    entry(timestamp, 'customAction', { id: 'pulse', payload: null });
  const pulse = pulseAt(1000);
  type Shown = [duration: number, time: number] | undefined;
  /** Each frame's take and takeout. */
  const take: [number, Shown[]][] = [
    [3250, [[500, 250], undefined]],
    [3600, [[500, 500], undefined]],
    // The takeout starts at the stop, not at a longer take's end.
    [
      3900,
      [
        [500, 500],
        [400, 200],
      ],
    ],
  ];
  // Item 345. render() refuses the data shown again, at the cut, after the
  // refused update off air or prepared again before the take. Live plays the
  // take over what is on the page, and so does export.
  const cut = [
    entry(0, 'updateAction', { data: { text: 'A' } }),
    entry(1000, 'playAction'),
    update('X'),
    play,
    stop,
  ];
  const offAir = [cut[0]!, pulse, update('R'), play, stop];
  /** B and A off air leave and return to the same JSON value. */
  const returns = [
    ...cut.slice(0, 4),
    entry(4300, 'stopAction'),
    entry(5050, 'updateAction', { data: { text: 'B' } }),
    entry(5500, 'updateAction', { data: { text: 'A' } }),
    entry(6000, 'playAction'),
  ];
  /** The take over what out() left, which the stop waits for. */
  const long: [number, Shown[]][] = [
    [1250, [[500, 250], undefined]],
    [2500, [undefined, undefined]],
    [3250, [[1000, 250], undefined]],
    [3900, [[1000, 900], undefined]],
    [
      4200,
      [
        [1000, 1000],
        [400, 200],
      ],
    ],
  ];
  type Case = {
    name: string;
    options?: Parameters<typeof graphic>[0];
    schedule: object[];
    statusMessage?: string;
    names?: string[];
    frames?: [number, Shown[], seen?: string][];
    /** What render() read last, in the frames after the refusal. */
    lastSeen?: string;
    /** The text and share render() wrote last, in every frame. */
    drawn?: string;
    /** When live refuses. */
    from?: number;
  };
  const cases: Case[] = [
    ...[false, true].flatMap((hold): Case[] => [
      {
        name: `the data prepared again refuses, hold: ${hold}`,
        options: { refuseRecovery: false, refuseShown: 'prepared', hold },
        schedule: cut,
        statusMessage: 'No X',
        frames: long,
        lastSeen: '0.5',
        from: 2200,
      },
      {
        name: `the cut's render refuses without prepare(), hold: ${hold}`,
        options: {
          refuseRecovery: false,
          prepare: false,
          refuseShown: 'any',
          hold,
        },
        schedule: cut,
        statusMessage: 'shown already',
        frames: long,
        lastSeen: '0.5',
        from: 2200,
      },
    ]),
    {
      // The cut's render succeeds, over what the render of X left.
      name: 'the data prepared again refuses for what X left',
      options: { refuseRecovery: false, refuseShown: 'flag' },
      schedule: cut,
      statusMessage: 'No X',
      frames: long,
      lastSeen: '0.5',
      from: 2200,
    },
    {
      // A is then new: rendered at rest, and the last take is the short one.
      name: "the cut's render refuses, then the same data from later updates",
      options: { refuseRecovery: false, prepare: false, refuseShown: 'any' },
      schedule: returns,
      statusMessage: 'shown already',
      frames: [
        [3250, [[1000, 250], undefined], '0.5'],
        [3900, [[1000, 900], undefined], '0.5'],
        [6250, [[500, 250], undefined]],
        [6600, [[500, 500], undefined]],
      ],
      from: 2200,
    },
    ...[false, true].map((prepare): Case => ({
      name: `the data after a refused update off air refuses, prepare: ${prepare}`,
      options: { refuseRecovery: false, prepare, refuseShown: 'any' },
      schedule: offAir,
      statusMessage: 'shown already',
      frames: [[2500, [undefined, undefined]], ...take],
    })),
    {
      name: 'both renders refuse',
      schedule: [pulse, update('R'), play, stop],
    },
    {
      // 200 ms from 3000, so the play at 3300 starts at once.
      name: 'the custom action after both renders refuse',
      schedule: [pulse, update('R'), pulseAt(3000), entry(3300, 'playAction')],
      names: ['pulse', 'take'],
      frames: [
        [3100, [[200, 100], undefined]],
        [
          3350,
          [
            [200, 200],
            [500, 50],
          ],
        ],
        [
          3900,
          [
            [200, 200],
            [500, 500],
          ],
        ],
      ],
    },
    {
      // Two steps over the rest state, so the play goes to the second one.
      name: 'a step count that depends on what was rendered',
      options: { countFromSeen: true },
      schedule: [
        pulse,
        update('R'),
        entry(3000, 'playAction', { goto: 1 }),
        stop,
      ],
    },
    {
      name: 'control: one render refuses',
      options: { refuseRecovery: false },
      schedule: [pulse, update('R'), play, stop],
      statusMessage: 'No R',
    },
    // Item 348. Live renders B, with the rest state after it, before C
    // replaces it: C reads the rest state.
    ...[{}, { prepare: false }, { hold: true }].map((options): Case => ({
      name: `an update off air a later one replaces, ${JSON.stringify(options)}`,
      options: { refuseRecovery: false, ...options },
      schedule: [
        pulse,
        update('B'),
        entry(2500, 'updateAction', { data: { text: 'C' } }),
        play,
        stop,
      ],
      from: Infinity,
    })),
    {
      name: 'an update off air a later one replaces, and a step count',
      options: { refuseRecovery: false, countFromSeen: true },
      schedule: [
        pulse,
        update('B'),
        entry(2500, 'updateAction', { data: { text: 'C' } }),
        entry(3000, 'playAction', { goto: 1 }),
        stop,
      ],
      from: Infinity,
    },
    {
      name: 'an update off air a later one replaces, after a refused one',
      options: { hold: true },
      schedule: [
        entry(500, 'updateAction', { data: { text: 'R' } }),
        pulse,
        update('B'),
        entry(2500, 'updateAction', { data: { text: 'C' } }),
        play,
        stop,
      ],
      from: 500,
    },
    // No custom action after the stop: B and C are off air all the same. C
    // reads the rest state B left, so the stop waits for the long take. Item
    // 351: also during the takeout (1200 to 1600).
    ...[
      [2000, 2500],
      [1300, 1400],
    ].map(([b, c]): Case => ({
      name: `an update off air a later one replaces, after a take and a stop, ${b} and ${c}`,
      options: { refuseRecovery: false, restFromText: true },
      schedule: [
        entry(500, 'playAction'),
        entry(1200, 'stopAction'),
        entry(b!, 'updateAction', { data: { text: 'B' } }),
        entry(c!, 'updateAction', { data: { text: 'C' } }),
        play,
        stop,
      ],
      frames: long.slice(2).map(([t, shown]) => [t, shown, '0.3']),
      from: Infinity,
    })),
    // Item 351. Updates off air at one time, or during a custom action (from
    // 1000 to 1200): each rendered, with the rest state after it, and
    // answered on its own.
    ...[{}, { prepare: false }, { hold: true }].flatMap((options) =>
      (
        [
          ['at one time', 2000, 2000, 2000],
          ['during a custom action', 1050, 1100, 1200],
        ] as const
      ).flatMap(([when, first, second, start]): Case[] =>
        (
          [
            ['one replaced', { text: 'B' }, { text: 'C' }, 'C 0.2'],
            ['back', { text: 'B' }, { text: 'Hello' }, 'Hello 0.2'],
            ['a refused one last', { share: 0.9 }, { text: 'R' }, 'Hello 0.9'],
            [
              'a refused one first',
              { text: 'R', share: 0.9 },
              { text: 'C' },
              'C 0.2',
            ],
          ] as const
        ).map(([what, one, other, drawn]) => ({
          name: `two updates off air ${when}, ${what}, ${JSON.stringify(options)}`,
          options: { refuseRecovery: false, ...options },
          schedule: [
            pulse,
            entry(first, 'updateAction', { data: one }),
            entry(second, 'updateAction', { data: other }),
            play,
            stop,
          ],
          statusMessage: 'No R',
          drawn,
          from: what.startsWith('a refused') ? start : Infinity,
        }))
      )
    ),
    {
      name: 'control: a cut whose render refuses',
      schedule: [entry(0, 'playAction'), update('X'), play, stop],
      from: 2200,
    },
  ];
  /** The seeks up to a frame at `t`. */
  const routes: [string, (t: number) => number[]][] = [
    ['straight past', () => []],
    [
      'stepped',
      (t) => [...Array(Math.ceil(t / 100)).keys()].map((i) => i * 100),
    ],
    ['by way of the refusal', () => [2000, 2500, 2600]],
    ['backward', () => [9000]],
    ['backward to the refusal, then on', () => [9000, 2500]],
    ['by way of a later update', () => [5100]],
    ['repeated', (t) => [t, t]],
  ];
  for (const {
    name,
    options,
    schedule,
    statusMessage = 'need preparation',
    names = ['take', 'takeout'],
    frames = take,
    lastSeen = '0',
    drawn: text,
    from = 2000,
  } of cases) {
    test.each(routes)(`${name}: %s`, async (_route, before) => {
      const seek = async (t: number) => {
        const { element, shown, seen, page } = await graphic(options);
        await element.setActionsSchedule!({ schedule } as never);
        for (const timestamp of [...before(t), t])
          expect(
            await element.goToTime!({ timestamp }),
            `answer at ${timestamp}`
          ).toEqual(
            timestamp < from
              ? { statusCode: 200 }
              : { statusCode: 400, statusMessage }
          );
        return { shown, seen, page };
      };
      for (const t of [from - 1, from, 3000].filter(Number.isFinite))
        await seek(t);
      for (const [t, expected, read = t < from ? '0' : lastSeen] of frames) {
        const { shown, seen, page } = await seek(t);
        expect(shown(names), `frame at ${t}`).toEqual(expected);
        expect(seen(), `read at ${t}`).toBe(read);
        // The custom action left 0.7; the rest state is put back over it.
        if (text) expect(page(), `page at ${t}`).toEqual([text, '0']);
      }
    });

    if (text) {
      test(`${name}: as live`, async () => {
        const live = await graphic({ ...options, nonRealTime: false });
        const answers: object[] = [];
        for (const { action } of schedule as ReturnType<typeof entry>[]) {
          answers.push(
            await (
              live.element as unknown as Record<
                string,
                (p: object) => Promise<object>
              >
            )[action.type]!({ ...action.params, ...skip })
          );
        }
        expect(
          answers.filter(
            (answer) => (answer as { statusCode: number }).statusCode !== 200
          )
        ).toEqual(from < Infinity ? [{ statusCode: 400, statusMessage }] : []);
        expect(live.page()).toEqual([text, '0']);
        expect(live.seen()).toBe(lastSeen);
      });
    }

    if (!options || !('refuseShown' in options)) continue;
    test(`${name}: as live, and rendered no more often`, async () => {
      const live = await graphic({ ...options, nonRealTime: false });
      const refused: object[] = [];
      for (const { action } of schedule as ReturnType<typeof entry>[]) {
        const result = await (
          live.element as unknown as Record<
            string,
            (p: object) => Promise<{ statusCode: number }>
          >
        )[action.type]!({ ...action.params, ...skip });
        if (result.statusCode !== 200) refused.push(result);
      }
      expect(refused).toEqual([{ statusCode: 400, statusMessage }]);
      const nrt = await graphic(options);
      await nrt.element.setActionsSchedule!({ schedule } as never);
      await nrt.element.goToTime!({ timestamp: 9000 });
      expect(nrt.seen()).toBe(live.seen());
      // Up to the next take: a seek renders less of what comes later.
      const since = (log: string[]) =>
        log
          .slice(log.lastIndexOf('refused'))
          .join()
          .replace(/take.*/, 'take');
      expect(since(nrt.log)).toEqual(since(live.log));
    });
  }

  // Item 345. No revert undoes the opacity the custom action writes itself:
  // back at the start, the load data renders over the rest state, as at load.
  test('a seek back renders the load data at rest', async () => {
    const { element, shown, seen } = await graphic();
    await element.setActionsSchedule!({ schedule: [pulse, stop] } as never);
    for (const timestamp of [1500, 500]) {
      await element.goToTime!({ timestamp });
      expect(seen(), `frame at ${timestamp}`).toBe('0');
    }
    expect(shown(['pulse'])).toEqual([undefined]);
  });

  // Item 345. Planning and every replay start as load() does: the rest state
  // is the load data's, not that of the data the last pass or frame left.
  test('the rest state at the start is of the load data', async () => {
    const make = async (nonRealTime: boolean) => {
      let seen = '';
      const { element, made } = makeGraphic(
        (made, box, g) => ({
          rest: () => [
            [box, { opacity: 0, left: g.data.text === 'B' ? '8px' : '0px' }],
          ],
          render: () => {
            seen = box.style.left;
          },
          take: () =>
            animation(made, 'take', {
              duration: seen === '0px' ? 500 : 1000,
            })(),
          takeout: animation(made, 'takeout', { duration: 400 }),
          update: () => ({
            out: animation(made, 'out', { duration: 200 }),
            in: animation(made, 'in', { duration: 300 }),
          }),
        }),
        { nonRealTime }
      );
      await element.load({
        renderType: nonRealTime ? 'non-realtime' : 'realtime',
        renderCharacteristics: {},
      });
      return { element, made };
    };
    const live = await make(false);
    await live.element.playAction(skip);
    expect(live.made.at(-1)!.effect.getTiming().duration).toBe(500);

    const { element, made } = await make(true);
    const shownAt = async (timestamp: number) => {
      expect(await element.goToTime!({ timestamp })).toEqual({
        statusCode: 200,
      });
      return made
        .filter((a) => a.playState !== 'idle')
        .map((a) => [a.name, a.effect.getTiming().duration, a.currentTime]);
    };
    const start = entry(1000, 'playAction');
    await element.setActionsSchedule!({
      schedule: [start, update('B')],
    } as never);
    for (const _ of [1, 2]) {
      expect(await shownAt(1250)).toEqual([['take', 500, 250]]);
      await shownAt(2600);
    }
    // Planned anew while B is shown. The stop comes after the short take.
    await element.setActionsSchedule!({
      schedule: [start, entry(1700, 'stopAction')],
    } as never);
    expect(await shownAt(1250)).toEqual([['take', 500, 250]]);
    expect(await shownAt(1900)).toEqual([
      ['take', 500, 500],
      ['takeout', 400, 200],
    ]);
  });

  // Item 345. Between a retake's takeout and its new data, live applies the
  // new data's rest state, and so does export, in planning and in every
  // replay. `left` rests at 8px for the text B, at 0 otherwise. render()
  // reads it: B sets the margin by it, any other text keeps the margin as
  // the indent, so both are 0 when B was rendered at its own rest state. A
  // take lasts 500 ms then, 1000 ms otherwise.
  describe("a retake's rest state is of the new data", () => {
    const makeRetake = async (
      nonRealTime: boolean,
      refuse?: 'take' | 'render'
    ) => {
      let box!: HTMLElement;
      let seen = '';
      const refuseB = (by: typeof refuse, text: string) => {
        if (by === refuse && text === 'B') throw new UnsupportedError('No B');
      };
      const { element, made } = makeGraphic(
        (made, root, g) => {
          box = root;
          return {
            rest: () => [
              [
                box,
                {
                  opacity: 0,
                  left: g.data.text === 'B' ? '8px' : '0px',
                  marginLeft: '0px',
                },
              ],
            ],
            render({ text }: { text: string }) {
              refuseB('render', text);
              box.textContent = text;
              seen = box.style.left;
              if (text === 'B')
                box.style.marginLeft = `${parseFloat(seen) - 8}px`;
              else box.style.textIndent = box.style.marginLeft;
            },
            take() {
              refuseB('take', g.data.text);
              const { marginLeft, textIndent } = box.style;
              const atRest = marginLeft === '0px' && textIndent === '0px';
              return animation(made, 'take', {
                duration: atRest ? 500 : 1000,
              })();
            },
            takeout: animation(made, 'takeout', { duration: 400 }),
          };
        },
        { nonRealTime }
      );
      await element.load({
        renderType: nonRealTime ? 'non-realtime' : 'realtime',
        renderCharacteristics: {},
      });
      const page = () => {
        const { left, marginLeft, textIndent } = box.style;
        return { text: box.textContent, left, marginLeft, textIndent, seen };
      };
      return { element, made, page };
    };

    const start = entry(1000, 'playAction');
    const refused = [start, update('B'), play, stop];
    const still = { marginLeft: '0px', textIndent: '0px', seen: '8px' };
    // What the old data's render reads at the cut is the new data's rest state.
    const kept = { text: 'Hello', left: '0px', ...still };
    const cases: {
      name: string;
      refuse?: 'take' | 'render';
      schedule: ReturnType<typeof entry>[];
      /** Halfway through the take, and through the stop's takeout. */
      frames: [number, number];
      shown: object;
    }[] = [
      {
        name: 'accepted',
        schedule: [start, update('B'), entry(3100, 'stopAction')],
        frames: [2650, 3300],
        shown: { text: 'B', left: '8px', ...still },
      },
      {
        name: 'its take refused',
        refuse: 'take',
        schedule: refused,
        frames: [3250, 3900],
        shown: kept,
      },
      {
        name: 'its render refused',
        refuse: 'render',
        schedule: refused,
        frames: [3250, 3900],
        shown: kept,
      },
    ];
    const seeks = [
      ...routes,
      ["across the takeout's end", () => [2399, 2400, 3000]],
    ] as typeof routes;

    for (const { name, refuse, schedule, frames, shown } of cases) {
      const answer = refuse
        ? { statusCode: 400, statusMessage: 'No B' }
        : { statusCode: 200 };
      test.each(seeks)(`${name}: %s`, async (_route, before) => {
        for (const t of frames) {
          const { element, made, page } = await makeRetake(true, refuse);
          await element.setActionsSchedule!({ schedule } as never);
          for (const timestamp of [...before(t), t])
            expect(
              await element.goToTime!({ timestamp }),
              `answer at ${timestamp}`
            ).toEqual(timestamp < 2400 ? { statusCode: 200 } : answer);
          expect(page(), `frame at ${t}`).toEqual(shown);
          const last = made.filter((a) => a.playState !== 'idle').at(-1)!;
          expect(
            [last.name, last.effect.getTiming().duration, last.currentTime],
            `animation at ${t}`
          ).toEqual(
            t === frames[0] ? ['take', 500, 250] : ['takeout', 400, 200]
          );
        }
      });

      test(`${name}: as live`, async () => {
        const { element, made, page } = await makeRetake(false, refuse);
        await element.playAction(skip);
        expect(
          await element.updateAction({ data: { text: 'B' }, ...skip })
        ).toEqual(answer);
        if (refuse) await element.playAction(skip);
        expect(page()).toEqual(shown);
        const last = made.at(-1)!;
        expect([last.name, last.effect.getTiming().duration]).toEqual([
          'take',
          500,
        ]);
      });
    }
  });

  test('the rest state once at the refused recovery, as live', async () => {
    const live = await graphic({ nonRealTime: false });
    await live.element.customAction({ id: 'pulse', payload: null, ...skip });
    expect(
      await live.element.updateAction({ data: { text: 'R' }, ...skip })
    ).toEqual({ statusCode: 400, statusMessage: 'need preparation' });
    await live.element.playAction(skip);
    const since = (log: string[]) => log.slice(log.lastIndexOf('refused'));
    expect(since(live.log)).toEqual([
      'refused',
      'rest',
      'render',
      'rest',
      'take',
    ]);
    const nrt = await graphic();
    await nrt.element.setActionsSchedule!({
      schedule: [pulse, update('R'), play],
    } as never);
    await nrt.element.goToTime!({ timestamp: 4000 });
    expect(since(nrt.log)).toEqual(since(live.log));
    expect(nrt.seen()).toBe(live.seen());
  });
});

describe('waapiElement, the cut after a refused retake', () => {
  /**
   * The `reset()` calls after the retake's takeout is built, in real time
   * after an update whose take (or render) refuses `B`, in non-real time
   * in a frame after it.
   */
  async function resetsAfterTakeout(
    nonRealTime: boolean,
    refuse: 'take' | 'render'
  ) {
    let resets = 0;
    let span!: () => HTMLElement;
    const { element } = makeGraphic(
      (made, box) => {
        span = () => box.querySelector('span')!;
        return {
          render(data: { text: string }) {
            if (refuse === 'render' && data.text === 'B')
              throw new UnsupportedError('No B');
            box.innerHTML = `<span>${data.text}</span>`;
          },
          reset() {
            resets++;
          },
          take: (_step: number, data: { text: string }) => {
            if (refuse === 'take' && data.text === 'B')
              throw new UnsupportedError('No B');
            return animation(made, 'take', { duration: 500 })();
          },
          takeout: () => {
            // Counted from the last takeout built: the replay's own.
            resets = 0;
            return animation(made, 'takeout', { duration: 400 })();
          },
        };
      },
      { nonRealTime }
    );
    await element.load({
      renderType: nonRealTime ? 'non-realtime' : 'realtime',
      renderCharacteristics: {},
    });
    const entry = (timestamp: number, type: string, params: object) => ({
      timestamp,
      action: { type, params },
    });
    if (nonRealTime) {
      await element.setActionsSchedule!({
        schedule: [
          entry(0, 'playAction', {}),
          entry(1000, 'updateAction', { data: { text: 'B' } }),
        ],
      } as never);
      // Past the refused update, which the seek answers (item 82).
      expect(await element.goToTime!({ timestamp: 3000 })).toEqual({
        statusCode: 400,
        statusMessage: 'No B',
      });
    } else {
      await element.playAction(skip);
      // Without update(): a retake.
      expect(
        await element.updateAction({ data: { text: 'B' }, ...skip })
      ).toMatchObject({ statusCode: 400 });
    }
    expect(span().textContent).toBe('Hello');
    return resets;
  }

  test.each(['take', 'render'] as const)(
    'resets before it renders the old data, as real time (%s refused)',
    async (refuse) => {
      // The retake's reset before the refused take's render, then the
      // cut's own.
      const live = await resetsAfterTakeout(false, refuse);
      expect(live).toBe(2);
      expect(await resetsAfterTakeout(true, refuse)).toBe(live);
    }
  );
});

describe("waapiElement, an update's onAir() and a kept loop (item 43)", () => {
  test('several onAir() animations at once: none waited for or cut by a later update, an endless one not finished by a skip; let go of with the kept loop at the takeout’s end', async () => {
    const loop = new FakeAnimation('loop', { iterations: Infinity });
    let loops = 0;
    const own: FakeAnimation[] = [];
    const { element, made } = makeGraphic((made) => ({
      take: animation(made, 'take'),
      whileOnAir: () => {
        loops++;
        return fake(loop);
      },
      update: (_prev, next: { text: string }) => ({
        in: animation(made, `in ${next.text}`),
        whileOnAir: 'keep',
        onAir: () => {
          // Three's, skipped, never ends: a skip leaves it running (item
          // 149).
          const a = new FakeAnimation(`own ${next.text}`, {
            duration: 1000,
            ...(next.text === 'Three' && { iterations: Infinity }),
          });
          own.push(a);
          return fake(a);
        },
      }),
    }));
    await load(element);
    await element.playAction(skip);
    for (const text of ['One', 'Two']) {
      const updating = element.updateAction({ data: { text } });
      await frame();
      // Answered once its in() ends, not its onAir().
      made.find((a) => a.name === `in ${text}`)!.finish();
      expect(await updating).toMatchObject({ statusCode: 200 });
    }
    expect(
      await element.updateAction({ data: { text: 'Three' }, ...skip })
    ).toMatchObject({ statusCode: 200 });
    expect(loops).toBe(1);
    expect([loop, ...own].map((a) => [a.name, a.playState, a.cancels])).toEqual(
      [
        ['loop', 'running', 0],
        ['own One', 'running', 0],
        ['own Two', 'running', 0],
        ['own Three', 'running', 0],
      ]
    );
    // One ends: the others run on.
    own[0]!.finish();
    await frame();
    expect(own.map((a) => a.playState)).toEqual([
      'finished',
      'running',
      'running',
    ]);
    expect(await element.stopAction(skip)).toMatchObject({ statusCode: 200 });
    expect([loop, ...own].map((a) => a.playState)).toEqual([
      'idle',
      'idle',
      'idle',
      'idle',
    ]);
  });

  // Issue 1, item 149: a skip finishes an onAir() that ends, as it does
  // in().
  test('skipAnimation finishes an onAir() of 500 ms by the time the update answers', async () => {
    let own!: FakeAnimation;
    const { element } = makeGraphic((made) => ({
      update: () => ({
        in: animation(made, 'in'),
        onAir: () => {
          own = new FakeAnimation('own', { duration: 500 });
          return fake(own);
        },
      }),
    }));
    await load(element);
    await element.playAction(skip);
    expect(
      await element.updateAction({ data: { text: 'B' }, ...skip })
    ).toMatchObject({ statusCode: 200 });
    expect(own.playState).toBe('finished');
    expect(own.currentTime).toBe(500);
  });

  // Sol, round 2: an onAir() held at a playback rate of 0 doesn't end by
  // itself; a skip leaves it held, as an update that doesn't skip.
  test('skipAnimation leaves an onAir() held at a playback rate of 0 as it is', async () => {
    let own!: FakeAnimation;
    const { element } = makeGraphic((made) => ({
      update: () => ({
        in: animation(made, 'in'),
        onAir: () => {
          own = new FakeAnimation('own', { duration: 500 });
          own.playbackRate = 0;
          return fake(own);
        },
      }),
    }));
    await load(element);
    await element.playAction(skip);
    expect(
      await element.updateAction({ data: { text: 'B' }, ...skip })
    ).toMatchObject({ statusCode: 200 });
    expect(own.playState).not.toBe('finished');
    expect(own.playState).not.toBe('idle');
    expect(own.cancels).toBe(0);
  });

  // Opus, round 3: one whose finish() throws though ends() said it ends (a
  // rate of 0 updatePlaybackRate() left pending, in Chromium) is left as it
  // is under a skip, not cancelled.
  test('skipAnimation leaves an onAir() whose finish() throws as it is', async () => {
    let own!: FakeAnimation;
    const { element } = makeGraphic((made) => ({
      update: () => ({
        in: animation(made, 'in'),
        onAir: () => {
          own = new FakeAnimation('own', { duration: 500, finishThrows: true });
          return fake(own);
        },
      }),
    }));
    await load(element);
    await element.playAction(skip);
    expect(
      await element.updateAction({ data: { text: 'B' }, ...skip })
    ).toMatchObject({ statusCode: 200 });
    expect(own.cancels).toBe(0);
    expect(own.playState).toBe('running');
  });

  // Sol, round 4: left as it is, it stays the onAir() handle's: a later
  // update that returns it doesn't take it, so that update's skip doesn't
  // cancel it, with or without a skip at the first update.
  test.each([false, true])(
    'an onAir() whose finish() threw stays its own: a later skipped update that returns it leaves it as it is (first skipped: %s)',
    async (firstSkip) => {
      let own!: FakeAnimation;
      const { element } = makeGraphic(() => ({
        update: (_prev, next: { text: string }) =>
          next.text === 'B'
            ? {
                onAir: () => {
                  own = new FakeAnimation('own', {
                    duration: 500,
                    finishThrows: true,
                  });
                  return fake(own);
                },
                in: () => [],
              }
            : { in: () => [fake(own)] },
      }));
      await load(element);
      await element.playAction(skip);
      expect(
        await element.updateAction({
          data: { text: 'B' },
          skipAnimation: firstSkip,
        })
      ).toMatchObject({ statusCode: 200 });
      own.playbackRate = 0;
      const before = own.playState;
      expect(
        await element.updateAction({ data: { text: 'C' }, ...skip })
      ).toMatchObject({ statusCode: 200 });
      expect(own.playState).toBe(before);
      expect(own.cancels).toBe(0);
    }
  );

  test('an onAir() that ended outside its fill is kept, and cancelled at the takeout’s end though a later update played it again without returning it', async () => {
    let pulse!: FakeAnimation;
    const { element } = makeGraphic(() => ({
      update: (_prev, next: { text: string }) => ({
        whileOnAir: 'keep',
        onAir: () => {
          if (next.text !== 'pulse') {
            // Played again, not returned.
            pulse.play();
            return undefined;
          }
          pulse = new FakeAnimation('pulse', { fill: 'none' });
          return fake(pulse);
        },
      }),
    }));
    await load(element);
    await element.playAction(skip);
    await element.updateAction({ data: { text: 'pulse' } });
    pulse.finish();
    await frame();
    await element.updateAction({ data: { text: 'again' } });
    expect(pulse.playState).toBe('running');
    await element.stopAction(skip);
    expect([pulse.playState, pulse.cancels]).toEqual(['idle', 1]);
  });
  test.each(['in', 'out'] as const)(
    'an onAir() a later update’s %s() took and let go of, then played again without being returned, is cancelled at the takeout’s end',
    async (part) => {
      let pulse!: FakeAnimation;
      const { element } = makeGraphic(() => ({
        update: (_prev, next: { text: string }) => ({
          whileOnAir: 'keep',
          ...(next.text === 'second' ? { [part]: () => fake(pulse) } : {}),
          onAir: () => {
            if (next.text === 'first') {
              pulse = new FakeAnimation('pulse', { fill: 'none' });
              return fake(pulse);
            }
            if (next.text === 'third') pulse.play();
            return undefined;
          },
        }),
      }));
      await load(element);
      await element.playAction(skip);
      await element.updateAction({ data: { text: 'first' } });
      pulse.finish();
      await frame();
      await element.updateAction({ data: { text: 'second' }, ...skip });
      await frame();
      await element.updateAction({ data: { text: 'third' } });
      expect(pulse.playState).toBe('running');
      expect(await element.stopAction(skip)).toMatchObject({ statusCode: 200 });
      expect([pulse.playState, pulse.cancels]).toEqual(['idle', 1]);
    }
  );

  test('an onAir() handle’s cancel leaves alone what a newer handle plays now, and ends it once that one has let go', async () => {
    const animator = waapiAnimator({
      hooks: {},
      descriptor: { id: 'stub' },
      stage: document.createElement('div'),
    } as never);
    const pulse = new FakeAnimation('pulse', { fill: 'none' });
    const own = animator.toHandle(fake(pulse), 'onAir');
    pulse.finish();
    await own.finished;
    // A newer action takes it, and plays it now.
    const newer = animator.toHandle(fake(pulse));
    expect(pulse.playState).toBe('running');
    own.cancel!();
    expect([pulse.playState, pulse.cancels]).toEqual(['running', 0]);
    // Done with it: the onAir() handle's cancel ends it, as the newer
    // action's own late cancel would not (it took it last, though).
    pulse.finish();
    await newer.finished;
    pulse.play();
    own.cancel!();
    expect([pulse.playState, pulse.cancels]).toEqual(['idle', 1]);
  });

  test('a loop’s late cancel still leaves alone what a newer action took since', async () => {
    const animator = waapiAnimator({
      hooks: {},
      descriptor: { id: 'stub' },
      stage: document.createElement('div'),
    } as never);
    const pulse = new FakeAnimation('pulse', { fill: 'none' });
    const loop = animator.toHandle(fake(pulse), 'loop');
    pulse.finish();
    await loop.finished;
    const newer = animator.toHandle(fake(pulse));
    pulse.finish();
    await newer.finished;
    pulse.play();
    loop.cancel!();
    expect([pulse.playState, pulse.cancels]).toEqual(['running', 0]);
  });
  test('a retake lets go of the onAir()s before its take is built, so the take may return the same animation and keeps it', async () => {
    let pulse: FakeAnimation | undefined;
    const { element } = makeGraphic(() => ({
      take: () => (pulse ? (pulse.play(), fake(pulse)) : undefined),
      update: (_prev, next: { text: string }) =>
        next.text === 'retake'
          ? undefined
          : {
              whileOnAir: 'keep',
              onAir: () => {
                pulse = new FakeAnimation('pulse', { fill: 'none' });
                return fake(pulse);
              },
            },
    }));
    await load(element);
    await element.playAction(skip);
    await element.updateAction({ data: { text: 'first' } });
    const retake = element.updateAction({ data: { text: 'retake' } });
    await frame();
    // Cancelled at the takeout's end, then played by the take: running.
    expect([pulse!.playState, pulse!.cancels]).toEqual(['running', 1]);
    pulse!.finish();
    expect(await retake).toMatchObject({ statusCode: 200 });
  });
});

// GSAP's case is in packages/gsap-adapter/test/nrt-updates.test.ts.
test.each(['planning', 'a seek back'])(
  "a revert that fails after %s leaves no other action's animation on the page",
  async (when) => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    let broken = when === 'planning';
    const { element, made } = makeGraphic(
      (made) => ({
        take: animation(made, 'take', { duration: 100 }),
        actions: {
          pulse: () => {
            // Its fill is what the replay needs: only a revert writes it.
            const pulse = animation(made, 'pulse', {
              duration: 100,
              fill: 'both',
            })();
            const { updateTiming } = pulse.effect as AnimationEffect;
            (pulse.effect as AnimationEffect).updateTiming = (timing) => {
              if (broken) throw new Error('stuck');
              updateTiming(timing);
            };
            return pulse;
          },
        },
      }),
      { nonRealTime: true }
    );
    await element.load({
      renderType: 'non-realtime',
      renderCharacteristics: {},
    });
    await element.setActionsSchedule!({
      schedule: [
        { timestamp: 0, action: { type: 'playAction', params: {} } },
        {
          timestamp: 1000,
          action: {
            type: 'customAction',
            params: { id: 'pulse', payload: null },
          },
        },
      ],
    } as never);
    const seek = (timestamp: number) => element.goToTime!({ timestamp });
    if (!broken) {
      expect(await seek(1500)).toEqual({ statusCode: 200 });
      broken = true;
    }
    expect(await seek(0)).toMatchObject({
      statusCode: 500,
      statusMessage: 'stuck',
    });
    const takes = made.filter(({ name }) => name === 'take');
    expect(takes.length).toBeGreaterThan(0);
    expect(takes.map(({ playState }) => playState)).toEqual(
      takes.map(() => 'idle')
    );
    broken = false;
    errors.mockRestore();
  }
);
