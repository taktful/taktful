import type { OgrafGraphic } from '@taktful/core';
import { gsap } from 'gsap';
import { afterEach, describe, expect, test } from 'vitest';
import type { GsapHooks } from '../src/gsap.ts';
import { element } from './failed-load.ts';

/**
 * taktful#148 items 379, 382 and 390. While the page has GSAP's root stopped
 * (paused, or at `timeScale(0)`), GSAP holds a `gsap.set()` in the graphic's
 * own reset() back until the root runs again, live and in export, and writes
 * it over what was drawn since. The adapter writes rest() at once, live and in
 * export, whatever its timing vars. The GSAP page says so, and what else writes
 * at once.
 */

const root = gsap.globalTimeline;
// Drawn by the tests only: a frame of the ticker's would move its time too.
gsap.ticker.remove(gsap.updateRoot);
/** GSAP draws its root, a second on from where it stands, unless stopped. */
const draw = (seconds = 1) =>
  gsap.updateRoot(root.startTime() + root.time() + seconds);
/** The ways the page can stop GSAP's root. */
const stops = {
  paused: () => root.pause(),
  'at timeScale(0)': () => root.timeScale(0),
};
/** Those, and leaving it running. */
const states = { ...stops, running: () => root };
type State = keyof typeof states;
const run = () => root.timeScale(1).resume();

const initialDefaults = { ...gsap.defaults() };
const resetDefaults = () => {
  const defaults = gsap.defaults();
  for (const key of Object.keys(defaults)) delete defaults[key];
  gsap.defaults(initialDefaults);
};
afterEach(() => {
  resetDefaults();
  run();
  root.clear();
  document.body.replaceChildren();
});

const own = (vars: gsap.TweenVars) => (box: HTMLElement) => ({
  reset: () => void gsap.set(box, vars),
});
const rest = (vars: gsap.TweenVars) => (box: HTMLElement) => ({
  rest: () => [[box, vars]] as [HTMLElement, gsap.TweenVars][],
});
const atOnce = { opacity: 0.2, immediateRender: true };

interface Case {
  hooks: (box: HTMLElement) => GsapHooks<any, any>;
  /** The render types in which the value waits for the root. */
  held: string[];
}
const cases: Record<string, Case> = {
  'gsap.set() in its own reset()': {
    hooks: own({ opacity: 0.2 }),
    held: ['realtime', 'non-realtime'],
  },
  'the same with immediateRender: true': { hooks: own(atOnce), held: [] },
  'its own reset() writing the style': {
    hooks: (box) => ({ reset: () => void (box.style.opacity = '0.2') }),
    held: [],
  },
  'rest()': { hooks: rest({ opacity: 0.2 }), held: [] },
  'rest() with immediateRender: true': { hooks: rest(atOnce), held: [] },
};

describe.each(['realtime', 'non-realtime'] as const)('%s', (renderType) => {
  /** Resets the graphic again, off air: an update, or a seek before a play. */
  const again = async (graphic: OgrafGraphic<any>) => {
    if (renderType === 'realtime') {
      return graphic.updateAction({ data: { text: 'B' } });
    }
    await graphic.setActionsSchedule!({
      schedule: [
        { timestamp: 1000, action: { type: 'playAction', params: {} } },
      ],
    });
    return graphic.goToTime!({ timestamp: 500 });
  };

  test.each(
    Object.entries(cases).flatMap(([name, some]) =>
      Object.entries(stops).map(([state, stop]) => ({
        name,
        state,
        stop,
        ...some,
      }))
    )
  )("$name, with GSAP's root $state", async ({ stop, hooks, held }) => {
    const box = document.body.appendChild(document.createElement('div'));
    const graphic = element(() => ({
      takeout: () => gsap.timeline(),
      ...hooks(box),
    }));
    const drawn = held.includes(renderType) ? '0.9' : '0.2';
    stop();
    box.style.opacity = '0.9';
    expect(
      await graphic.load({ renderType, renderCharacteristics: {} })
    ).toEqual({ statusCode: 200 });
    expect(box.style.opacity).toBe(drawn);
    box.style.opacity = '0.9';
    expect(await again(graphic)).toMatchObject({ statusCode: 200 });
    expect(box.style.opacity).toBe(drawn);
    draw();
    expect(box.style.opacity).toBe(drawn);
    run();
    draw();
    expect(box.style.opacity).toBe('0.2');
    await graphic.dispose({});
  });

  const play = { type: 'playAction', params: {} } as const;
  /** On air at the play's end: a skipped play, or a seek past its end. */
  const onAir = async (graphic: OgrafGraphic<any>) => {
    if (renderType === 'realtime') {
      return graphic.playAction({ skipAnimation: true });
    }
    await graphic.setActionsSchedule!({
      schedule: [{ timestamp: 1000, action: play }],
    });
    return graphic.goToTime!({ timestamp: 3000 });
  };
  /** Off air again, at rest: a skipped stop, or a seek before the play. */
  const offAir = (graphic: OgrafGraphic<any>) =>
    renderType === 'realtime'
      ? graphic.stopAction({ skipAnimation: true })
      : graphic.goToTime!({ timestamp: 500 });

  // What waited for the root is written over the graphic on air.
  test.each(
    Object.entries(cases).flatMap(([name, { hooks, held }]) =>
      Object.entries(states).map(([state, set]) => ({
        name,
        state,
        set,
        hooks,
        ends: state !== 'running' && held.includes(renderType) ? '0.2' : '1',
      }))
    )
  )(
    "$name, on air with GSAP's root $state: $ends once it runs",
    async ({ set, hooks, ends }) => {
      const box = document.body.appendChild(document.createElement('div'));
      const graphic = element(() => ({
        take: () => gsap.timeline().to(box, { opacity: 1, duration: 1 }),
        takeout: () => gsap.timeline(),
        ...hooks(box),
      }));
      const ok = { statusCode: 200 };
      set();
      expect(
        await graphic.load({ renderType, renderCharacteristics: {} })
      ).toEqual(ok);
      for (let round = 0; round < 2; round++) {
        set();
        expect(await onAir(graphic)).toMatchObject(ok);
        expect(box.style.opacity).toBe('1');
        draw();
        expect(box.style.opacity).toBe('1');
        run();
        for (let i = 0; i < 3; i++) {
          draw();
          expect(box.style.opacity).toBe(ends);
        }
        set();
        expect(await offAir(graphic)).toMatchObject(ok);
      }
      await graphic.dispose({});
    }
  );
});

describe('rest() live', () => {
  const live = { renderType: 'realtime', renderCharacteristics: {} } as const;
  const make = () => {
    const box = document.body.appendChild(document.createElement('div'));
    box.style.opacity = '0.9';
    return box;
  };

  /** What GSAP would put off, or leave unwritten, in a `gsap.set()`. */
  const timed: Record<string, () => gsap.TweenVars> = {
    'no timing vars': () => ({}),
    'a delay': () => ({ delay: 1.5 }),
    'a delay function': () => ({ delay: () => 1.5 }),
    'a delay function that returns 0': () => ({ delay: () => 0 }),
    'a stagger': () => ({ stagger: 0.7 }),
    'a stagger and a delay': () => ({ stagger: 0.7, delay: 1.5 }),
    'a stagger with a repeat': () => ({ stagger: { each: 0.7, repeat: 1 } }),
    'a repeat': () => ({ repeat: 2, repeatDelay: 0.5 }),
    'paused: true': () => ({ paused: true }),
    'paused: true and a stagger': () => ({ paused: true, stagger: 0.7 }),
    'reversed: true': () => ({ reversed: true }),
    'immediateRender: false': () => ({ immediateRender: false }),
  };
  type Row = [
    name: string,
    vars: () => gsap.TweenVars,
    defaults?: gsap.TweenVars,
  ];
  const rows: Row[] = [
    ...Object.entries(timed),
    ...Object.entries(timed).flatMap(([name, vars]): Row[] => [
      [`${name}, from gsap.defaults()`, () => ({}), vars()],
      [`inherit: false, past ${name}`, () => ({ inherit: false }), vars()],
    ]),
    ['the root itself as its parent', () => ({ parent: root })],
    ['a parent of null', () => ({ parent: null })],
    ['a parent', () => ({ parent: gsap.timeline() })],
    [
      'a paused parent, and a delay',
      () => ({ parent: gsap.timeline({ paused: true }), delay: 1.5 }),
    ],
    [
      'a parent that has a default delay',
      () => ({ parent: gsap.timeline({ defaults: { delay: 1.5 } }) }),
    ],
  ];
  const each = rows.flatMap(([name, vars, defaults = {}]) =>
    (Object.keys(states) as State[]).map((state) => ({
      name,
      state,
      vars,
      defaults,
    }))
  );
  /** Three boxes at 0.9, `rest()` 0.2, and a take to 1. */
  const three = (vars: gsap.TweenVars) => {
    const boxes = [make(), make(), make()];
    return {
      opacities: () => boxes.map((box) => box.style.opacity),
      graphic: element(() => ({
        rest: () => [[boxes, { opacity: 0.2, ...vars }]],
        take: () => gsap.timeline().to(boxes, { opacity: 1, duration: 1 }),
        takeout: () => gsap.timeline(),
      })),
    };
  };
  const [resting, onAir] = ['0.2', '1'].map((value) => [value, value, value]);
  const ok = { statusCode: 200 };

  // Item 390: what waited was written over the graphic on air.
  test.each(each)(
    "GSAP's root $state, with $name: written at once, and not over a skipped play",
    async ({ state, vars, defaults }) => {
      const { graphic, opacities } = three(vars());
      const left = root.getChildren().length;
      gsap.defaults(defaults);
      states[state]();
      expect(await graphic.load(live)).toEqual(ok);
      resetDefaults();
      expect(opacities()).toEqual(resting);
      // Of the set() itself: nothing.
      expect(root.getChildren().length).toBe(left);
      const skip = { skipAnimation: true };
      for (let round = 0; round < 2; round++) {
        expect(await graphic.playAction(skip)).toMatchObject(ok);
        run();
        for (let i = 0; i < 4; i++) {
          draw();
          expect(opacities()).toEqual(onAir);
        }
        // The takeout's reset, and at once the next play.
        gsap.defaults(defaults);
        states[state]();
        expect(await graphic.stopAction(skip)).toMatchObject(ok);
        resetDefaults();
        expect(opacities()).toEqual(resting);
      }
      await graphic.dispose({});
    }
  );

  test.each(Object.entries(timed))(
    'with %s: not written over a play that has ended',
    async (_name, vars) => {
      const { graphic, opacities } = three(vars());
      expect(await graphic.load(live)).toEqual(ok);
      let answer: unknown;
      void graphic.playAction({}).then((result) => (answer = result));
      while (!answer) {
        draw(0.1);
        await new Promise((resolve) => setTimeout(resolve));
      }
      expect(answer).toMatchObject(ok);
      for (let i = 0; i < 20; i++) {
        draw(0.1);
        expect(opacities()).toEqual(onAir);
      }
      await graphic.dispose({});
    }
  );

  // As in export. GSAP would play them, and what is beside them, over a play.
  test.each(
    (Object.keys(states) as State[]).flatMap((state) =>
      [
        [],
        [
          { opacity: 0.6, duration: 0 },
          { opacity: 0.4, duration: 2 },
        ],
      ].map((keyframes) => ({ state, keyframes, count: keyframes.length }))
    )
  )(
    "GSAP's root $state, with $count keyframes: left out, and the value beside them written at once",
    async ({ state, keyframes }) => {
      const { graphic, opacities } = three({ keyframes });
      const left = root.getChildren().length;
      const skip = { skipAnimation: true };
      states[state]();
      expect(await graphic.load(live)).toEqual(ok);
      expect(opacities()).toEqual(resting);
      expect(root.getChildren().length).toBe(left);
      expect(await graphic.playAction(skip)).toMatchObject(ok);
      run();
      for (let i = 0; i < 4; i++) {
        draw();
        expect(opacities()).toEqual(onAir);
      }
      expect(await graphic.stopAction(skip)).toMatchObject(ok);
      expect(opacities()).toEqual(resting);
      await graphic.dispose({});
    }
  );

  test('GSAP writes into a copy of the vars, and the root stays paused', async () => {
    const box = make();
    const vars = Object.freeze({ opacity: 0.2 });
    const graphic = element(() => ({
      rest: () => [[box, vars]],
      takeout: () => gsap.timeline(),
    }));
    root.pause();
    expect(await graphic.load(live)).toEqual({ statusCode: 200 });
    expect(box.style.opacity).toBe('0.2');
    expect(vars).toEqual({ opacity: 0.2 });
    expect(root.paused()).toBe(true);
    expect(root.getChildren()).toEqual([]);
    await graphic.dispose({});
  });
});
