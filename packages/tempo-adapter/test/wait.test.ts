// Item 38. Ends fall between paints. The late clock crosses the end
// before the timer fires, so a promise-turn handover would start late.
import { fromTo, to } from '@taktful/tempo';
import { UnsupportedError } from '@taktful/core';
import { describe, expect, test, vi } from 'vitest';
import { hosts, makeGraphic } from './support/harness.ts';
import { liveEqualsExport, type Action } from './support/probes.ts';

vi.setConfig({ testTimeout: 300_000 });

const play = (t: number, params: { skipAnimation?: boolean } = {}): Action => [
  t,
  (g) => g.playAction(params),
];
const stop = (t: number, params: { skipAnimation?: boolean } = {}): Action => [
  t,
  (g) => g.stopAction(params),
];
const upd = (
  t: number,
  data: Record<string, unknown>,
  params: { skipAnimation?: boolean } = {}
): Action => [t, (g) => g.updateAction({ data, ...params })];
const flash = (t: number): Action => [
  t,
  (g) => g.customAction({ id: 'flash', payload: undefined }),
];

const noX = (next: { text: string }) => {
  if (next.text === 'X') throw new UnsupportedError('No X');
};

const noXOut = (box: HTMLDivElement) => ({
  takeout: (data: { text: string }) => {
    if (data.text === 'X') throw new UnsupportedError('No X');
    return fromTo(
      box,
      { opacity: 1 },
      { opacity: 0, duration: 400, ease: 'linear' }
    );
  },
});

const takeout = (box: HTMLElement) => () =>
  fromTo(box, { opacity: 1 }, { opacity: 0, duration: 400, ease: 'linear' });
const spin = (box: HTMLElement) =>
  fromTo(
    box,
    { rotate: 0 },
    { rotate: 90, duration: 1000, ease: 'linear', iterations: Infinity }
  );
// Update to B: out 200, then an in() that never ends. X is refused by
// update(). Any other update: out 100.
const endlessIn = (box: HTMLElement) => ({
  update: (_prev: { text?: string }, next: { text?: string }) => {
    if (next.text === 'X') throw new UnsupportedError('No X');
    if (next.text === 'B')
      return {
        out: () =>
          fromTo(box, { y: 0 }, { y: 20, duration: 200, ease: 'linear' }),
        in: () => spin(box),
      };
    return {
      out: () =>
        fromTo(box, { y: 20 }, { y: 0, duration: 100, ease: 'linear' }),
    };
  },
  takeout: takeout(box),
});
// Every take never ends.
const endlessTake = (box: HTMLElement) => ({
  update: (_prev: { text?: string }, next: { text?: string }) => {
    if (next.text === 'X') throw new UnsupportedError('No X');
    return {
      out: () =>
        fromTo(box, { y: 20 }, { y: 0, duration: 100, ease: 'linear' }),
    };
  },
  take: () => spin(box),
  takeout: takeout(box),
});

// The take: 10 to 510. B: out 610 to 810, the endless in() from 810.
const B = upd(610, { text: 'B' });
type Schedule = [
  Action[],
  number,
  Parameters<typeof liveEqualsExport>[2]?,
  boolean?,
];
const cases: Record<string, Schedule> = {
  'update, stop': [[play(10), upd(310, { text: 'B' }), stop(400)], 2400],
  'stop, update': [[play(10), stop(310), upd(400, { text: 'B' })], 2400],
  'update, update, stop': [
    [play(10), upd(310, { text: 'B' }), upd(350, { text: 'C' }), stop(400)],
    2400,
  ],
  'update, update, stop, with a loop': [
    [play(10), upd(310, { text: 'B' }), upd(350, { text: 'C' }), stop(400)],
    2400,
    { loop: true },
  ],
  'update during an update': [
    [play(10), upd(705, { text: 'B' }), upd(815, { text: 'C' }), stop(1900)],
    2600,
    { loop: true },
  ],
  'retake waits': [[play(10), upd(310, { mode: 'b' }), stop(1700)], 2400],
  'custom during the take, update during the custom': [
    [play(10), flash(215), upd(560, { text: 'B' })],
    1800,
  ],
  'plays during a take (steps)': [
    [play(10), play(215), play(330), play(345)],
    2400,
    {
      stepCount: 4,
      hooks: (box) => ({
        step: () => to(box, { y: 10, duration: 150, ease: 'linear' }),
      }),
    },
  ],
  'play again during the take (no steps)': [
    [play(10), play(310)],
    3400,
    { stepCount: 0 },
  ],
  'the hold ends inside a wait': [
    [play(10), upd(1405, { text: 'B' }), upd(1450, { text: 'C' })],
    3400,
    { stepCount: 0 },
  ],
  'a stop waits past the hold': [
    [play(10), upd(1405, { text: 'B' }), stop(1450)],
    3400,
    { stepCount: 0 },
  ],
  'an update after the hold, during a wait': [
    [play(10), upd(1405, { text: 'B' }), upd(1560, { text: 'C' })],
    3400,
    { stepCount: 0 },
  ],
  'stop, play, update while taking': [
    [play(10), stop(210), play(230), upd(250, { text: 'B' })],
    3000,
  ],
  'a refused update, then a stop': [
    [play(10), upd(310, { text: 'X' }), stop(400)],
    2000,
    {
      statuses: [200, 400, 200],
      hooks: () => ({
        update: (_prev, next) => {
          if (next.text === 'X') throw new UnsupportedError('No X');
          return undefined;
        },
      }),
    },
  ],
  'an update with no out()': [
    [play(10), upd(310, { text: 'B' }), stop(1505)],
    2400,
    {
      hooks: (box) => ({
        update: () => ({
          in: () =>
            fromTo(box, { y: 20 }, { y: 0, duration: 300, ease: 'linear' }),
        }),
      }),
    },
  ],
  'no out(), nothing overlapping': [
    [play(10), upd(610, { text: 'B' }), stop(1505)],
    2400,
    {
      hooks: (box) => ({
        update: () => ({
          in: () =>
            fromTo(box, { y: 20 }, { y: 0, duration: 300, ease: 'linear' }),
        }),
      }),
    },
  ],
  'a take that never ends, an update, a stop': [
    [play(10), upd(310, { text: 'B' }), stop(350)],
    1800,
    {
      hooks: (box) => ({
        take: () =>
          to(box, {
            x: 100,
            duration: 1000,
            ease: 'linear',
            iterations: Infinity,
          }),
        takeout: () =>
          fromTo(
            box,
            { opacity: 1 },
            { opacity: 0, duration: 400, ease: 'linear' }
          ),
      }),
    },
  ],
  'prepare() and out(): an update waits': [
    [play(10), upd(310, { text: 'B' }), stop(1505)],
    2400,
    { hooks: () => ({ prepare: async (data) => data.text }) },
  ],

  'stop, update, play while taking': [
    [play(10), stop(210), upd(230, { text: 'B' }), play(250)],
    3000,
  ],
  'hold 0 and an update that waits': [
    [upd(5, { hold: 0 }), play(15), upd(310, { text: 'B' })],
    2400,
    { stepCount: 0 },
  ],
  'a skipped update alone cuts': [
    [play(10), upd(315, { text: 'B' }, { skipAnimation: true }), stop(905)],
    1800,
  ],
  'a skipped play cuts what waits (steps)': [
    [
      play(10),
      upd(215, { text: 'B' }),
      play(330, { skipAnimation: true }),
      upd(345, { text: 'C' }),
    ],
    2000,
    { stepCount: 3 },
  ],
  'play and update in one task': [
    [
      [
        10,
        (g) =>
          Promise.all([
            g.playAction({}),
            g.updateAction({ data: { text: 'B' } }),
          ]),
      ],
      stop(1505),
    ],
    2400,
  ],
  'an update at the time a waiting one starts': [
    [play(10), upd(310, { text: 'B' }), upd(510, { text: 'C' }), stop(1805)],
    2600,
    { loop: true },
  ],
  'two updates in one task, waiting': [
    [
      play(10),
      [
        310,
        (g) =>
          Promise.all([
            g.updateAction({ data: { text: 'B' } }),
            g.updateAction({ data: { mode: 'b' } }),
          ]),
      ],
    ],
    2400,
  ],
  'a skipped stop cuts': [
    [play(10), upd(310, { text: 'B' }), stop(450, { skipAnimation: true })],
    1600,
  ],
  'a skipped stop cuts an update that waited': [
    [play(10), upd(310, { text: 'B' }), stop(615, { skipAnimation: true })],
    1600,
  ],
  'a skipped update cuts, an update waits behind it': [
    [
      play(10),
      upd(310, { text: 'B' }),
      upd(425, { text: 'C' }, { skipAnimation: true }),
      upd(435, { text: 'D' }),
    ],
    1600,
  ],
  // Merged updates and refusals.
  'merged: prepare() would refuse the first alone': [
    [play(10), upd(310, { text: 'X' }), upd(350, { text: 'C' }), stop(1505)],
    2400,
    {
      hooks: () => ({
        prepare: async (data) => {
          noX(data);
          return data.text;
        },
      }),
    },
  ],
  'merged: update() would refuse the first alone': [
    [play(10), upd(310, { text: 'X' }), upd(350, { text: 'C' }), stop(1505)],
    2400,
    {
      hooks: () => ({
        update: (_prev, next) => {
          noX(next);
          return undefined;
        },
      }),
    },
  ],
  'merged: update() refuses the merge, a stop waits': [
    [play(10), upd(310, { text: 'B' }), upd(350, { text: 'X' }), stop(400)],
    2000,
    {
      statuses: [200, 400, 400, 200],
      hooks: () => ({
        update: (_prev, next) => {
          noX(next);
          return undefined;
        },
      }),
    },
  ],
  'merged: prepare() refuses the merge after out(), a stop waits': [
    [play(10), upd(310, { text: 'B' }), upd(350, { text: 'X' }), stop(400)],
    2000,
    {
      statuses: [200, 400, 400, 200],
      hooks: () => ({
        prepare: async (data) => {
          noX(data);
          return data.text;
        },
      }),
    },
  ],

  'render() refuses a waiting update, a stop and a play wait': [
    [play(10), upd(310, { text: 'X' }), stop(330), play(350)],
    3000,
    {
      statuses: [200, 400, 200, 200],
      hooks: (box) => ({
        render: (data) => {
          noX(data);
          box.firstElementChild!.textContent = data.text;
        },
      }),
    },
  ],
  // Skips over a merged group.
  'a skipped stop cuts a merged group that waits': [
    [
      play(10),
      upd(310, { text: 'B' }),
      upd(350, { text: 'C' }),
      stop(450, { skipAnimation: true }),
    ],
    1600,
  ],
  'a skipped update cuts a merged group that waits': [
    [
      play(10),
      upd(310, { text: 'B' }),
      upd(350, { text: 'C' }),
      upd(450, { text: 'D' }, { skipAnimation: true }),
      stop(1505),
    ],
    2400,
  ],
  'a skipped stop cuts a merged group in its out()': [
    [
      play(10),
      upd(310, { text: 'B' }),
      upd(350, { text: 'C' }),
      stop(615, { skipAnimation: true }),
    ],
    1600,
  ],
  // What never ends.
  'a take that never ends, a refused update, a stop': [
    [play(10), upd(310, { text: 'X' }), stop(905)],
    1800,
    {
      statuses: [200, 400, 200],
      hooks: (box) => ({
        take: () =>
          to(box, {
            x: 100,
            duration: 1000,
            ease: 'linear',
            iterations: Infinity,
          }),
        takeout: () =>
          fromTo(
            box,
            { opacity: 1 },
            { opacity: 0, duration: 400, ease: 'linear' }
          ),
        update: (_prev, next) => {
          noX(next);
          return undefined;
        },
      }),
    },
  ],
  'an in() that never ends, a stop waits in its out()': [
    [play(10), upd(610, { text: 'B' }), stop(700)],
    2000,
    {
      hooks: (box) => ({
        update: () => ({
          out: () =>
            fromTo(box, { y: 0 }, { y: 20, duration: 200, ease: 'linear' }),
          in: () =>
            to(box, {
              x: 100,
              duration: 1000,
              ease: 'linear',
              iterations: Infinity,
            }),
        }),
        takeout: () =>
          fromTo(
            box,
            { opacity: 1 },
            { opacity: 0, duration: 400, ease: 'linear' }
          ),
      }),
    },
  ],
  // The hold's deadline with a play or stop waiting at it.
  'hold: a play waits at the deadline, updates on both sides': [
    [
      play(10),
      upd(1405, { text: 'B' }),
      play(1450),
      upd(1460, { text: 'C' }),
      upd(1600, { text: 'D' }),
    ],
    5200,
    { stepCount: 0 },
  ],
  'hold: a refused stop waits at the deadline, updates on both sides': [
    [
      play(10),
      upd(1405, { text: 'X' }),
      stop(1450),
      upd(1460, { text: 'C' }),
      upd(1600, { text: 'D' }),
    ],
    4200,
    {
      stepCount: 0,
      statuses: [200, 200, 400, 200, 200],
      hooks: (box) => ({
        takeout: (data: { text: string }) => {
          noX(data);
          return fromTo(
            box,
            { opacity: 1 },
            { opacity: 0, duration: 400, ease: 'linear' }
          );
        },
      }),
    },
  ],
  'hold: a refused stop waits at the deadline, an update before it': [
    [play(10), upd(1405, { text: 'X' }), stop(1450), upd(1460, { text: 'C' })],
    4200,
    {
      stepCount: 0,
      statuses: [200, 200, 400, 200],
      hooks: (box) => ({
        takeout: (data: { text: string }) => {
          noX(data);
          return fromTo(
            box,
            { opacity: 1 },
            { opacity: 0, duration: 400, ease: 'linear' }
          );
        },
      }),
    },
  ],
  'hold: a refused stop waits at the deadline, an update after it': [
    [play(10), upd(1405, { text: 'X' }), stop(1450), upd(1600, { text: 'D' })],
    4200,
    {
      stepCount: 0,
      statuses: [200, 200, 400, 200],
      hooks: (box) => ({
        takeout: (data: { text: string }) => {
          noX(data);
          return fromTo(
            box,
            { opacity: 1 },
            { opacity: 0, duration: 400, ease: 'linear' }
          );
        },
      }),
    },
  ],
  'hold: a call at the deadline itself, during a wait': [
    [play(10), upd(1405, { text: 'B' }), upd(1510, { text: 'C' })],
    3400,
    { stepCount: 0 },
  ],
  // The first half never ends, with a stop waiting when it is built.
  'an out() that never ends, a stop waits when it is built': [
    [play(10), upd(310, { text: 'B' }), stop(400)],
    2000,
    {
      hooks: (box) => ({
        update: () => ({
          out: () =>
            to(box, {
              x: 100,
              duration: 1000,
              ease: 'linear',
              iterations: Infinity,
            }),
          in: () =>
            fromTo(box, { y: 20 }, { y: 0, duration: 300, ease: 'linear' }),
        }),
        takeout: () =>
          fromTo(
            box,
            { opacity: 1 },
            { opacity: 0, duration: 400, ease: 'linear' }
          ),
      }),
    },
  ],
  // Patches of different fields: the first alone refused by prepare(), and
  // the merge too. Data only the merging plan shows.
  'merged: other fields, prepare() refuses the first and the merge': [
    [play(10), upd(310, { text: 'X' }), upd(350, { hold: 5 }), stop(1505)],
    2400,
    {
      statuses: [200, 400, 400, 200],
      hooks: () => ({
        prepare: async (data) => {
          if (data.text === 'X') throw new UnsupportedError('No X');
          return data.text;
        },
      }),
    },
  ],
  // The first alone accepted, the second alone refused, the merge accepted.
  'merged: update() refuses the second alone, accepts the merge': [
    [play(10), upd(310, { text: 'B' }), upd(350, { hold: 5 }), stop(1505)],
    2400,
    {
      hooks: () => ({
        update: (prev, next) => {
          if (prev.text === next.text) throw new UnsupportedError('Same text');
          return undefined;
        },
      }),
    },
  ],
  // A call at an animation's end.
  'tie: an update at the take end, nothing waits': [
    [play(10), upd(510, { text: 'B' }), stop(1805)],
    2600,
  ],
  'tie: a stop at the take end': [[play(10), stop(510)], 1600],
  'tie: a play at the take end (steps)': [
    [play(10), play(510), play(660)],
    2000,
    {
      stepCount: 4,
      hooks: (box) => ({
        step: () => to(box, { y: 10, duration: 150, ease: 'linear' }),
      }),
    },
  ],
  'tie: an update at the end of an update, one waiting': [
    [
      play(10),
      upd(610, { text: 'B' }),
      upd(700, { text: 'C' }),
      upd(1110, { text: 'D' }),
      stop(2505),
    ],
    3200,
  ],
  'tie: a stop at the end of an update, one waiting': [
    [play(10), upd(610, { text: 'B' }), upd(700, { text: 'C' }), stop(1110)],
    3200,
  ],
  'tie: an update at the end of an out()': [
    [play(10), upd(610, { text: 'B' }), upd(810, { text: 'C' }), stop(2505)],
    3200,
  ],
  'tie: two updates at the start of a waiting one': [
    [
      play(10),
      upd(310, { text: 'B' }),
      [
        510,
        (g) =>
          Promise.all([
            g.updateAction({ data: { text: 'C' } }),
            g.updateAction({ data: { text: 'D' } }),
          ]),
      ],
      stop(2505),
    ],
    3200,
  ],
  // A call at the hold's deadline.
  'tie: an update at the deadline, nothing waits': [
    [play(10), upd(1510, { text: 'B' })],
    2600,
    { stepCount: 0 },
  ],
  'tie: a stop at the deadline': [
    [play(10), stop(1510)],
    2600,
    { stepCount: 0 },
  ],
  'tie: a play at the deadline': [
    [play(10), play(1510)],
    4200,
    { stepCount: 0 },
  ],
  // An animation's end, the deadline and a call, all at 1510.
  'tie: an end, the deadline and an update at one time, one waiting': [
    [
      play(10),
      upd(1010, { text: 'B' }),
      upd(1100, { text: 'C' }),
      upd(1510, { text: 'D' }),
    ],
    3600,
    { stepCount: 0 },
  ],
  'tie: an end, the deadline and a stop at one time': [
    [play(10), upd(1010, { text: 'B' }), stop(1510)],
    3000,
    { stepCount: 0 },
  ],
  'tie: an end, the deadline and a play at one time, one waiting': [
    [play(10), upd(1010, { text: 'B' }), upd(1100, { text: 'C' }), play(1510)],
    4600,
    { stepCount: 0 },
  ],
  // A refused play ahead of the queued take-out.
  'hold: a refused play waits at the deadline, an update after it': [
    [play(10), upd(1405, { text: 'X' }), play(1450), upd(1600, { text: 'D' })],
    4200,
    { stepCount: 0, statuses: [200, 200, 400, 200], hooks: noXOut },
  ],
  'hold: a refused play waits at the deadline, updates on both sides': [
    [
      play(10),
      upd(1405, { text: 'X' }),
      play(1450),
      upd(1460, { text: 'C' }),
      upd(1600, { text: 'D' }),
    ],
    4200,
    { stepCount: 0, statuses: [200, 200, 400, 200, 200], hooks: noXOut },
  ],
  'hold: a refused play called at the deadline': [
    [play(10), upd(1405, { text: 'X' }), play(1510), upd(1600, { text: 'D' })],
    4200,
    { stepCount: 0, statuses: [200, 200, 400, 200], hooks: noXOut },
  ],
  'control: B, a stop later': [
    [play(10), B, stop(1505)],
    2400,
    { hooks: endlessIn },
  ],
  'a refused update waits there, a stop later': [
    [play(10), B, upd(705, { text: 'X' }), stop(1505)],
    2400,
    { statuses: [200, 200, 400, 200], hooks: endlessIn },
    true,
  ],
  'two updates wait there': [
    [play(10), B, upd(705, { text: 'C' }), upd(755, { hold: 5 }), stop(1505)],
    2400,
    { hooks: endlessIn },
  ],
  'a refused group, a stop waiting behind it': [
    [play(10), B, upd(705, { text: 'X' }), stop(755)],
    2000,
    { statuses: [200, 200, 400, 200], hooks: endlessIn },
  ],
  'a group of two refused merged': [
    [play(10), B, upd(705, { text: 'C' }), upd(755, { text: 'X' }), stop(1505)],
    2400,
    { statuses: [200, 200, 400, 400, 200], hooks: endlessIn },
    true,
  ],
  'a group whose first is refused alone, accepted merged': [
    [play(10), B, upd(705, { text: 'X' }), upd(755, { text: 'C' }), stop(1505)],
    2400,
    { hooks: endlessIn },
  ],
  'a refused group, then an update called while it plays': [
    [
      play(10),
      B,
      upd(705, { text: 'X' }),
      upd(1205, { text: 'C' }),
      stop(1705),
    ],
    2600,
    { statuses: [200, 200, 400, 200, 200], hooks: endlessIn },
  ],
  'a refused group, then a refused update called while it plays': [
    [
      play(10),
      B,
      upd(705, { text: 'X' }),
      upd(1205, { text: 'X' }),
      stop(1705),
    ],
    2600,
    { statuses: [200, 200, 400, 400, 200], hooks: endlessIn },
  ],
  'control: the hold take-out cuts the endless in(), nothing waiting': [
    [play(10), B, upd(1605, { text: 'C' })],
    2600,
    { hooks: endlessIn, stepCount: 0 },
  ],
  'a refused group, the hold take-out waiting behind it': [
    // stepCount 0, hold 1000: the deadline at 1510.
    [play(10), B, upd(705, { text: 'X' }), upd(1605, { text: 'C' })],
    2600,
    { statuses: [200, 200, 400, 200], hooks: endlessIn, stepCount: 0 },
  ],
  'an accepted group, a stop and an update behind it': [
    [play(10), B, upd(705, { text: 'C' }), stop(755), upd(765, { text: 'D' })],
    2400,
    { hooks: endlessIn },
  ],
  'a play waits there, an update behind it': [
    [play(10), B, play(705), upd(755, { text: 'C' }), stop(2505)],
    3400,
    { hooks: endlessIn },
  ],
  'a refused update behind a waiting stop': [
    [play(10), B, stop(705), upd(755, { text: 'X' })],
    2000,
    { hooks: endlessIn },
  ],
  'an update called at the endless start itself': [
    [play(10), B, upd(810, { text: 'C' }), stop(1505)],
    2400,
    { hooks: endlessIn },
  ],
  'a refused update called at the endless start itself': [
    [play(10), B, upd(810, { text: 'X' }), stop(1505)],
    2400,
    { statuses: [200, 200, 400, 200], hooks: endlessIn },
    true,
  ],
  'tie: one waiting, a refused one called at the endless start': [
    [play(10), B, upd(705, { hold: 5 }), upd(810, { text: 'X' }), stop(1505)],
    2400,
    { statuses: [200, 200, 200, 400, 200], hooks: endlessIn },
  ],
  'tie: a play that builds an endless take and a refused update, one tick': [
    [
      play(10),
      stop(610),
      [
        1105,
        (g) =>
          Promise.all([
            g.playAction({}),
            g.updateAction({ data: { text: 'X' } }),
          ]),
      ],
      stop(1905),
    ],
    2800,
    { statuses: [200, 200, 200, 400, 200], hooks: endlessTake },
  ],
  'tie: a play that builds an endless take and an update, one tick': [
    [
      play(10),
      stop(610),
      [
        1105,
        (g) =>
          Promise.all([
            g.playAction({}),
            g.updateAction({ data: { text: 'C' } }),
          ]),
      ],
      stop(1905),
    ],
    2800,
    { hooks: endlessTake },
  ],
  'an endless take built with a refused update waiting': [
    [play(10), stop(610), play(705), upd(805, { text: 'X' }), stop(1705)],
    2600,
    { statuses: [200, 200, 200, 400, 200], hooks: endlessTake },
  ],
  'an endless take built with two updates waiting': [
    [
      play(10),
      stop(610),
      play(705),
      upd(805, { text: 'C' }),
      upd(855, { hold: 5 }),
      stop(1705),
    ],
    2600,
    { hooks: endlessTake },
  ],

  'a refused synchronous preparation off air restores the old data for a waiting play':
    [
      [play(10), stop(210), upd(230, { text: 'X' }), play(250)],
      2000,
      {
        statuses: [200, 200, 400, 200],
        hooks: () => ({ prepare: (data) => noX(data) }),
      },
    ],
  'a refused replay take leaves the next play at the same pin': [
    [
      play(10),
      upd(310, { text: 'X' }),
      play(410),
      upd(430, { text: 'B' }),
      play(450),
    ],
    3200,
    {
      stepCount: 0,
      statuses: [200, 200, 400, 200, 200],
      hooks: (box) => ({
        take: (_, data) => {
          noX(data);
          return fromTo(box, { opacity: 0 }, { opacity: 1, duration: 500 });
        },
      }),
    },
  ],
  'the frame after a waiting group starts': [
    [play(10), upd(310, { text: 'B' }), upd(520, { text: 'C' }), stop(1805)],
    2600,
  ],
  'a synchronous retry after a refused render stays at the end of out': [
    [play(10), upd(310, { text: 'X' }), play(410)],
    1600,
    {
      statuses: [200, 400, 200],
      hooks: (box) => ({
        prepare: (data) => data.text,
        render: (data, prepared) => {
          noX(data);
          box.firstElementChild!.textContent = String(prepared ?? data.text);
        },
      }),
    },
  ],
  'synchronous prepare with no out starts at the pin': [
    [play(10), upd(310, { text: 'B' }), stop(410)],
    1600,
    {
      hooks: (box) => ({
        prepare: (data) => data.text,
        render: (_data, prepared) => {
          box.firstElementChild!.textContent = String(prepared);
        },
        update: () => ({
          in: () =>
            fromTo(box, { y: 20 }, { y: 0, duration: 300, ease: 'linear' }),
        }),
      }),
    },
  ],
};

describe.each([false, true])(
  'waiting actions, late timers %s',
  (lateTimers) => {
    for (const [name, [actions, end, options, stillSpinning]] of Object.entries(
      cases
    )) {
      test(name, async () => {
        const { frames } = await liveEqualsExport(actions, end, {
          ...options,
          lateTimers,
          whileAnimating: 'wait',
        });
        // Agreement alone could hide a cut in both modes (item 42).
        if (stillSpinning) {
          expect(frames.find(([t]) => t === 1400)?.[1]).toContain(
            'rotate: 53.1deg'
          );
        }
      });
    }
  }
);

// Live can start late where a promise stands between the pin and a
// build. Check the planned frame, then the actual delay on each clock.
const delayed: Record<
  string,
  [Action[], number, Parameters<typeof liveEqualsExport>[2], number]
> = {
  'prepare(), no out(): an update waits': [
    [play(10), upd(310, { text: 'B' }), stop(1505)],
    2400,
    {
      hooks: (box) => ({
        prepare: async (data) => data.text,
        update: () => ({
          in: () =>
            fromTo(box, { y: 20 }, { y: 0, duration: 300, ease: 'linear' }),
        }),
      }),
    },
    510,
  ],
  'prepare(): an update off air waits behind a stop, a play behind it': [
    [play(10), stop(210), upd(230, { text: 'B' }), play(250)],
    3000,
    { hooks: () => ({ prepare: async (data) => data.text }) },
    910,
  ],
  'prepare() refuses after out(), a stop and a play wait behind': [
    [play(10), upd(310, { text: 'X' }), stop(330), play(350)],
    3000,
    {
      statuses: [200, 400, 200, 200],
      hooks: () => ({
        prepare: async (data) => {
          if (data.text === 'X') throw new UnsupportedError('No X');
          return data.text;
        },
      }),
    },
    710,
  ],
  'merged: prepare() refuses the merge after out(), a play waits': [
    [play(10), upd(310, { text: 'B' }), upd(350, { text: 'X' }), play(400)],
    3000,
    {
      statuses: [200, 400, 400, 200],
      hooks: () => ({
        prepare: async (data) => {
          noX(data);
          return data.text;
        },
      }),
    },
    710,
  ],
};
for (const [name, [actions, end, options, start]] of Object.entries(delayed)) {
  test(name, async () => {
    const { frames, results } = await liveEqualsExport(actions, end, {
      ...options,
      whileAnimating: 'wait',
    });
    const live = makeGraphic({
      ...options,
      whileAnimating: 'wait',
      lateTimers: true,
    });
    hosts.push(live.host);
    await live.loaded;
    const late = new Map<number, string>();
    const painted = (t: number) => {
      late.set(t, live.styles());
    };
    const answers = [];
    for (const [at, call] of actions) {
      await live.clock.advance(at, painted, { holdFrame: true });
      answers.push(call(live.graphic));
    }
    await live.clock.advance(end, painted);
    expect(await Promise.all(answers)).toEqual(results);
    const diff = frames.filter(([t, f]) => late.get(t) !== f);
    expect(diff[0]?.[0]).toBe(start + 10);
    expect(diff.at(-1)![0]).toBeLessThanOrEqual(start + 510);
    expect(late.get(end)).toBe(frames.at(-1)![1]);
  });
}
