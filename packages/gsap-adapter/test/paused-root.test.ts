import type { OgrafGraphic } from '@taktful/core';
import { gsap } from 'gsap';
import { afterEach, describe, expect, test } from 'vitest';
import type { GsapHooks } from '../src/gsap.ts';
import { element } from './failed-load.ts';

/**
 * taktful#148 items 379 and 382. While the page has GSAP's root stopped
 * (paused, or at `timeScale(0)`), GSAP holds a `gsap.set()` in the graphic's
 * own reset() back until the root runs again, live and in export, and writes
 * it over what was drawn since. The adapter writes rest() at once, live and in
 * export. The GSAP page says so, and what else writes at once.
 */

const root = gsap.globalTimeline;
// Drawn by the tests only: a frame of the ticker's would move its time too.
gsap.ticker.remove(gsap.updateRoot);
/** GSAP draws its root, a second on from where it stands, unless stopped. */
const draw = () => gsap.updateRoot(root.startTime() + root.time() + 1);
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

  /** The first at once, if GSAP draws them; `drawn` is at 1, 2 and 3 s. */
  const keyframes = [
    { opacity: 0.6, duration: 0 },
    { opacity: 0.2, duration: 2, ease: 'none' },
  ];
  const timed: [
    name: string,
    vars: gsap.TweenVars,
    drawn: string[],
    defaults?: gsap.TweenVars,
  ][] = [
    ['a delay', { opacity: 0.2, delay: 1.5 }, ['0.9', '0.2', '0.2']],
    ['keyframes', { keyframes }, ['0.4', '0.2', '0.2']],
    [
      'immediateRender: false',
      { opacity: 0.2, immediateRender: false },
      ['0.2', '0.2', '0.2'],
    ],
    ['paused: true', { opacity: 0.2, paused: true }, ['0.9', '0.9', '0.9']],
    [
      'a delay from gsap.defaults()',
      { opacity: 0.2 },
      ['0.9', '0.2', '0.2'],
      { delay: 1.5 },
    ],
    [
      'paused: true from gsap.defaults()',
      { opacity: 0.2 },
      ['0.9', '0.9', '0.9'],
      { paused: true },
    ],
    [
      'immediateRender: false from gsap.defaults()',
      { opacity: 0.2 },
      ['0.2', '0.2', '0.2'],
      { immediateRender: false },
    ],
  ];
  test.each(
    timed.flatMap(([name, vars, drawn, defaults]) =>
      (Object.keys(states) as State[]).map((state) => ({
        state,
        name,
        vars,
        drawn,
        defaults,
      }))
    )
  )(
    "GSAP's root $state, with $name: keeps GSAP's timing",
    async ({ state, vars, drawn, defaults }) => {
      const box = make();
      const graphic = element(() => ({
        rest: () => [[box, vars]],
        takeout: () => gsap.timeline(),
      }));
      if (defaults) gsap.defaults(defaults);
      states[state]();
      expect(await graphic.load(live)).toEqual({ statusCode: 200 });
      expect(box.style.opacity).toBe('0.9');
      if (state !== 'running') {
        draw();
        expect(box.style.opacity).toBe('0.9');
        run();
      }
      const seen = drawn.map(() => {
        draw();
        return box.style.opacity;
      });
      expect(seen).toEqual(drawn);
      await graphic.dispose({});
    }
  );

  // Its defaults, its clock and where the value lands in it are its own.
  test.each(
    [{}, { delay: 1.5 }, { paused: true }, { immediateRender: false }].flatMap(
      (defaults) =>
        (Object.keys(states) as State[]).map((state) => ({ defaults, state }))
    )
  )(
    "GSAP's root $state, in a parent timeline with defaults $defaults: drawn as a gsap.set() is",
    async ({ defaults, state }) => {
      states[state]();
      const [box, plain] = [make(), make()];
      const vars = () => ({
        opacity: 0.2,
        parent: gsap.timeline({ defaults }),
      });
      const given = vars();
      const graphic = element(() => ({
        rest: () => [[box, given]],
        takeout: () => gsap.timeline(),
      }));
      gsap.set(plain, vars());
      expect(await graphic.load(live)).toEqual({ statusCode: 200 });
      if (state !== 'running') expect(plain.style.opacity).toBe('0.9');
      expect(box.style.opacity).toBe(plain.style.opacity);
      run();
      for (let i = 0; i < 3; i++) {
        draw();
        expect(box.style.opacity).toBe(plain.style.opacity);
      }
      await graphic.dispose({});
    }
  );

  const ordinary: [
    name: string,
    vars: gsap.TweenVars,
    defaults: gsap.TweenVars,
  ][] = [
    [
      'inherit: false, past a default delay',
      { inherit: false },
      { delay: 1.5 },
    ],
    [
      'inherit: false, past a default paused: true',
      { inherit: false },
      { paused: true },
    ],
    [
      'inherit: false, past a default immediateRender: false',
      { inherit: false },
      { immediateRender: false },
    ],
    ['the root itself as its parent', { parent: root }, {}],
    ['a parent of null, which GSAP reads as the root', { parent: null }, {}],
  ];
  test.each(
    ordinary.flatMap((row) =>
      Object.entries(stops).map(
        ([state, stop]) => [state, ...row, stop] as const
      )
    )
  )(
    "GSAP's root %s, with %s: written at once",
    async (_state, _name, vars, defaults, stop) => {
      const box = make();
      const graphic = element(() => ({
        rest: () => [[box, { opacity: 0.2, ...vars }]],
        take: () => gsap.timeline().to(box, { opacity: 1, duration: 1 }),
        takeout: () => gsap.timeline(),
      }));
      gsap.defaults(defaults);
      stop();
      expect(await graphic.load(live)).toEqual({ statusCode: 200 });
      expect(box.style.opacity).toBe('0.2');
      resetDefaults();
      expect(await graphic.playAction({ skipAnimation: true })).toMatchObject({
        statusCode: 200,
      });
      run();
      for (let i = 0; i < 3; i++) {
        draw();
        expect(box.style.opacity).toBe('1');
      }
      await graphic.dispose({});
    }
  );

  test("a delay function that returns 0 waits while GSAP's root is paused", async () => {
    const box = make();
    const graphic = element(() => ({
      rest: () => [[box, { opacity: 0.2, delay: () => 0 }]],
      takeout: () => gsap.timeline(),
    }));
    root.pause();
    expect(await graphic.load(live)).toEqual({ statusCode: 200 });
    expect(box.style.opacity).toBe('0.9');
    run();
    draw();
    expect(box.style.opacity).toBe('0.2');
    await graphic.dispose({});
  });

  test("a stagger is written at once while GSAP's root is paused", async () => {
    const boxes = [make(), make(), make()];
    const opacities = () => boxes.map((box) => box.style.opacity);
    const graphic = element(() => ({
      rest: () => [[boxes, { opacity: 0.2, stagger: 0.7 }]],
      take: () => gsap.timeline().to(boxes, { opacity: 1, duration: 1 }),
      takeout: () => gsap.timeline(),
    }));
    root.pause();
    expect(await graphic.load(live)).toEqual({ statusCode: 200 });
    expect(opacities()).toEqual(['0.2', '0.2', '0.2']);
    expect(await graphic.playAction({ skipAnimation: true })).toMatchObject({
      statusCode: 200,
    });
    run();
    for (let i = 0; i < 3; i++) {
      draw();
      expect(opacities()).toEqual(['1', '1', '1']);
    }
    await graphic.dispose({});
  });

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
