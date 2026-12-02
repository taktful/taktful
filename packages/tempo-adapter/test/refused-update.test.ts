// Issue 1, item 42, chained (tempo): an update that update() refuses while
// the running action's last animation plays leaves it alone, live as in
// export. Where the update would cut something that can still change (a
// first half, an action at the same time, a second half that starts at the
// update), it cuts as before, and is refused after the cut.
import { fromTo, to } from '@taktful/tempo';
import { describe, expect, test, vi } from 'vitest';
import { type GraphicController, UnsupportedError } from '@taktful/core';
import {
  at,
  exportOf,
  liveEqualsExport,
  liveFrames,
  mismatches,
  type O,
  type Step,
} from './support/probes.ts';

vi.setConfig({ testTimeout: 120_000 });

type G = GraphicController<any, any>;

const halves = (label: Element) => ({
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
});

/**
 * update() refuses data with the text BAD; other text swaps in place, a
 * new mode retakes.
 */
const refusing: O['hooks'] = (_box, g) => ({
  update: (prev, next) => {
    if (next.text.startsWith('BAD')) {
      throw new UnsupportedError(`No ${next.text}`);
    }
    if (prev.mode !== next.mode) return undefined;
    return halves(g.stage.querySelector('span')!);
  },
});

/** update() refuses from the page: while the box is not fully in. */
const pageReading: O['hooks'] = (box, g) => ({
  update: () => {
    const o = box.style.opacity;
    if (o !== '' && Number(o) < 1) {
      throw new UnsupportedError(`Not while the box is at ${o}`);
    }
    return halves(g.stage.querySelector('span')!);
  },
});

const play = (g: G) => g.playAction();
const stop = (g: G) => g.stopAction();
const bad = (g: G) => g.updateAction({ data: { text: 'BAD' } });
const bad2 = (g: G) => g.updateAction({ data: { text: 'BAD2' } });
const text = (t: string) => (g: G) => g.updateAction({ data: { text: t } });
const mode = (m: string) => (g: G) => g.updateAction({ data: { mode: m } });
const flash = (g: G) => g.customAction({ id: 'flash', payload: null });
/** Called in one tick, in this order. */
const both =
  (...calls: ((g: G) => Promise<unknown>)[]) =>
  (g: G) =>
    Promise.all(calls.map((call) => call(g)));

const frame = (frames: [number, string][], t: number) =>
  frames.find(([time]) => time === t)![1];

describe('refused while the last animation plays: it plays on', () => {
  test('during the take', async () => {
    const { live, frames } = await liveEqualsExport(
      [
        [0, play],
        [210, bad],
      ],
      700,
      { hooks: refusing, statuses: [200, 400] }
    );
    // Still fading in at 220 ms, not cut to its end.
    expect(frame(frames, 220)).toContain('div[]{opacity: 0.44}');
    expect(live.graphic.data.text).toBe('Hello');
  });

  test('during the take, with a loop', async () => {
    const { frames } = await liveEqualsExport(
      [
        [0, play],
        [210, bad],
      ],
      1700,
      { hooks: refusing, loop: true, statuses: [200, 400] }
    );
    expect(frame(frames, 220)).toContain('opacity: 0.44');
  });

  test('during the take, the update with skipAnimation', async () => {
    const { frames } = await liveEqualsExport(
      [
        [0, play],
        [
          210,
          (g) => g.updateAction({ data: { text: 'BAD' }, skipAnimation: true }),
        ],
      ],
      700,
      { hooks: refusing, statuses: [200, 400] }
    );
    expect(frame(frames, 220)).toContain('opacity: 0.44');
  });

  test("during an in-place update's in", async () => {
    const { frames } = await liveEqualsExport(
      [
        [0, play],
        [610, text('B')],
        [910, bad],
      ],
      1300,
      { hooks: refusing, statuses: [200, 200, 400] }
    );
    // The in from 810 ms, 110 ms of 300 in.
    expect(frame(frames, 920)).toMatch(/span\[\]\{opacity: 0\.36/);
  });

  test("during a retake's take", async () => {
    const { frames } = await liveEqualsExport(
      [
        [0, play],
        [610, mode('b')],
        [1210, bad],
      ],
      1700,
      { hooks: refusing, statuses: [200, 200, 400] }
    );
    // The take from 1010 ms, 210 ms of 500 in.
    expect(frame(frames, 1220)).toContain('div[]{opacity: 0.42}');
  });

  test("during a custom action's animation", async () => {
    const { frames } = await liveEqualsExport(
      [
        [0, play],
        [610, flash],
        [650, bad],
      ],
      900,
      { hooks: refusing, statuses: [200, 200, 400] }
    );
    expect(frame(frames, 660)).toMatch(/scale: 1\.5/);
  });

  test('twice, then accepted, then refused again', async () => {
    const { frames } = await liveEqualsExport(
      [
        [0, play],
        [110, bad],
        [210, bad2],
        [310, text('B')],
        [410, bad],
        [700, bad],
      ],
      1300,
      { hooks: refusing, statuses: [200, 400, 400, 200, 400, 400] }
    );
    expect(frame(frames, 300)).toContain('div[]{opacity: 0.6}');
  });

  test('refused, then accepted, then a stop', async () => {
    const { live } = await liveEqualsExport(
      [
        [0, play],
        [210, bad],
        [330, text('B')],
        [710, stop],
      ],
      1300,
      { hooks: refusing, statuses: [200, 400, 200, 200] }
    );
    expect(live.graphic.data.text).toBe('B');
  });

  test('refused, then a stop, a play and a refusal, with a loop', async () => {
    await liveEqualsExport(
      [
        [0, play],
        [210, bad],
        [310, bad2],
        [410, stop],
        [610, play],
        [710, bad],
      ],
      1900,
      { hooks: refusing, loop: true, statuses: [200, 400, 400, 200, 200, 400] }
    );
  });

  test('update() reading the page: refused on the page at its time', async () => {
    const { frames } = await liveEqualsExport(
      [
        [0, play],
        [210, text('B')],
        [610, text('C')],
      ],
      1300,
      { hooks: pageReading, statuses: [200, 400, 200] }
    );
    expect(frame(frames, 220)).toContain('div[]{opacity: 0.44}');
  });
});

describe('accepted while the last animation plays: cut, asked again', () => {
  test('during the take: the take cut, the update runs', async () => {
    const { live, frames } = await liveEqualsExport(
      [
        [0, play],
        [210, text('B')],
      ],
      900,
      { hooks: refusing }
    );
    expect(frame(frames, 220)).toContain('div[]{opacity: 1}');
    expect(live.graphic.data.text).toBe('B');
  });

  test('update() asked once more live, its first answer dropped', async () => {
    const asked: string[] = [];
    const live = await liveFrames(
      (_box, g) => ({
        update: (prev, next) => {
          asked.push(`${prev.text}->${next.text}`);
          return halves(g.stage.querySelector('span')!);
        },
      }),
      [
        [0, 'playAction'],
        [210, 'updateAction', { data: { text: 'B' } }],
      ],
      900
    );
    expect(live.statuses).toEqual([200, 200]);
    expect(asked).toEqual(['Hello->B', 'Hello->B']);
  });

  test('accepted on the page at its time, refused after the cut', async () => {
    // Accepts while the box is still fading in; the cut takes it to its
    // end, where the second ask refuses: cut short, and refused.
    const { frames } = await liveEqualsExport(
      [
        [0, play],
        [210, text('B')],
      ],
      900,
      {
        hooks: (box, g) => ({
          update: () => {
            if (box.style.opacity === '1') {
              throw new UnsupportedError('Not once the box is in');
            }
            return halves(g.stage.querySelector('span')!);
          },
        }),
        statuses: [200, 400],
      }
    );
    expect(frame(frames, 220)).toContain('div[]{opacity: 1}');
  });

  test('an error before the cut, not a refusal, is not the answer', async () => {
    // Thrown by the first ask only: live and export ask again after the
    // cut, which accepts.
    const { live } = await liveEqualsExport(
      [
        [0, play],
        [210, text('B')],
      ],
      900,
      {
        hooks: (box, g) => ({
          update: () => {
            if (Number(box.style.opacity) < 1) {
              throw new Error('only before the cut');
            }
            return halves(g.stage.querySelector('span')!);
          },
        }),
      }
    );
    expect(live.graphic.data.text).toBe('B');
  });
});

describe('refused where it cuts as before', () => {
  test("during an in-place update's out", async () => {
    const { frames } = await liveEqualsExport(
      [
        [0, play],
        [610, text('B')],
        [710, bad],
      ],
      1300,
      { hooks: refusing, statuses: [200, 200, 400] }
    );
    // The out cut at 710 ms: the label shown at once.
    expect(frame(frames, 720)).toMatch(/span\[\]\{opacity: 1/);
  });

  test("at an in-place update's out's end: its in skipped", async () => {
    await liveEqualsExport(
      [
        [0, play],
        [610, text('B')],
        [810, bad],
      ],
      1300,
      { hooks: refusing, statuses: [200, 200, 400] }
    );
  });

  test("during a retake's takeout", async () => {
    await liveEqualsExport(
      [
        [0, play],
        [610, mode('b')],
        [830, bad],
      ],
      1700,
      { hooks: refusing, statuses: [200, 200, 400] }
    );
  });

  test("at a retake's takeout's end: its take skipped", async () => {
    await liveEqualsExport(
      [
        [0, play],
        [610, mode('b')],
        [1010, bad],
      ],
      1700,
      { hooks: refusing, statuses: [200, 200, 400] }
    );
  });

  test('behind a play called at the same time', async () => {
    const { frames } = await liveEqualsExport(
      [
        [0, play],
        [0, bad],
      ],
      700,
      { hooks: refusing, statuses: [200, 400] }
    );
    expect(frame(frames, 20)).toContain('div[]{opacity: 1}');
  });

  test('behind a play with skipAnimation at the same time', async () => {
    await liveEqualsExport(
      [
        [0, (g) => g.playAction({ skipAnimation: true })],
        [0, bad],
        [110, bad2],
      ],
      600,
      { hooks: refusing, statuses: [200, 400, 400] }
    );
  });

  test("at the take's end: nothing to cut", async () => {
    await liveEqualsExport(
      [
        [10, play],
        [510, bad],
      ],
      900,
      { hooks: refusing, statuses: [200, 400] }
    );
  });
});

describe('stepCount 0', () => {
  test('refused during the take: the deadline stays', async () => {
    const { frames } = await liveEqualsExport(
      [
        [0, play],
        [210, bad],
      ],
      2200,
      { hooks: refusing, stepCount: 0, statuses: [200, 400] }
    );
    expect(frame(frames, 220)).toContain('opacity: 0.44');
    // Out by itself 1000 ms after the take's full end.
    expect(frame(frames, 1500)).toContain('div[]{opacity: 1}');
    expect(frame(frames, 1700)).toContain('div[]{opacity: 0.5}');
  });

  test('played again, refused during its take', async () => {
    await liveEqualsExport(
      [
        [0, play],
        [710, play],
        [1210, bad],
        [1300, bad],
      ],
      3200,
      { hooks: refusing, stepCount: 0, statuses: [200, 200, 400, 400] }
    );
  });

  test('refused during an in past the hold deadline', async () => {
    await liveEqualsExport(
      [
        [0, play],
        [1410, text('B')],
        [1710, bad],
      ],
      2600,
      { hooks: refusing, stepCount: 0, statuses: [200, 200, 400] }
    );
  });

  test('at the deadline and during the auto-out: off air after it', async () => {
    // The auto-out comes first at its deadline: both updates wait for its
    // takeout, and change the data off air, where update() is not asked.
    const { live } = await liveEqualsExport(
      [
        [10, play],
        [1510, bad],
        [1610, bad2],
      ],
      2200,
      { hooks: refusing, stepCount: 0, statuses: [200, 200, 200] }
    );
    expect(live.graphic.data.text).toBe('BAD2');
  });

  test('refused during the take, accepted past the deadline', async () => {
    await liveEqualsExport(
      [
        [0, play],
        [210, bad],
        [1450, text('B')],
        [1710, bad],
        [1810, bad2],
      ],
      3000,
      { hooks: refusing, stepCount: 0, statuses: [200, 400, 200, 400, 400] }
    );
  });
});

describe('in one tick', () => {
  test('two refused during the take', async () => {
    const { frames } = await liveEqualsExport(
      [
        [0, play],
        [210, both(bad, bad2)],
      ],
      700,
      { hooks: refusing, statuses: [200, 400, 400] }
    );
    expect(frame(frames, 220)).toContain('opacity: 0.44');
  });

  test('two refused during the take, in a frame window', async () => {
    await liveEqualsExport(
      [
        [0, play],
        [210, both(bad, bad2), { inWindow: true }],
      ],
      700,
      { hooks: refusing, statuses: [200, 400, 400] }
    );
  });

  test('refused, then a play', async () => {
    await liveEqualsExport(
      [
        [0, play],
        [210, both(bad, play)],
      ],
      700,
      { hooks: refusing, statuses: [200, 400, 200] }
    );
  });

  test('refused, then accepted', async () => {
    await liveEqualsExport(
      [
        [0, play],
        [210, both(bad, text('B'))],
      ],
      900,
      { hooks: refusing, statuses: [200, 400, 200] }
    );
  });

  test('update() reading the page, then a play', async () => {
    await liveEqualsExport(
      [
        [0, play],
        [210, both(text('B'), play)],
      ],
      900,
      { hooks: pageReading, statuses: [200, 400, 200] }
    );
  });

  test('update() reading the page, two updates', async () => {
    await liveEqualsExport(
      [
        [0, play],
        [210, both(text('B'), text('C'))],
      ],
      900,
      { hooks: pageReading, statuses: [200, 400, 400] }
    );
  });
});

describe('delivered in a frame window, off the painted grid', () => {
  test('refused during the take, then in and out of an update', async () => {
    const { frames } = await liveEqualsExport(
      [
        [0, play],
        [210, bad, { inWindow: true }],
        [410, text('C'), { inWindow: true }],
        [710, bad2, { inWindow: true }],
        [1110, bad, { inWindow: true }],
      ],
      1500,
      { hooks: refusing, statuses: [200, 400, 200, 400, 400] }
    );
    expect(frame(frames, 220)).toContain('opacity: 0.44');
  });

  test('a custom action and a refused update in one window', async () => {
    await liveEqualsExport(
      [
        [0, (g) => g.playAction({ skipAnimation: true })],
        [310, flash, { inWindow: true }],
        [310, bad, { inWindow: true }],
        [350, bad2, { inWindow: true }],
      ],
      900,
      { hooks: refusing, statuses: [200, 200, 400, 400] }
    );
  });
});

// The planning walk meets the page at the update's time partway through a
// segment that keeps running: from the load, with checkpoints, planned
// whole, and in the test mode, in several seek orders.
describe('the four walk modes', () => {
  /** Refuses from the page (box not fully in) and from data (BAD). A loop. */
  const pageAndData: O['hooks'] = (box, g) => ({
    whileOnAir: () =>
      to(box, { x: 100, duration: 1000, ease: 'linear', iterations: Infinity }),
    update: (prev, next) => {
      if (next.text.startsWith('BAD')) throw new UnsupportedError('No BAD');
      const o = box.style.opacity;
      if (o !== '' && Number(o) < 1) throw new UnsupportedError(`At ${o}`);
      if (next.mode !== prev.mode) return undefined;
      return halves(g.stage.querySelector('span')!);
    },
  });
  const seekSets = [
    [220, 440, 300, 900, 1220],
    [1220, 900, 220],
    [1620, 240, 620, 720],
    [460],
  ];

  test('refused from the page, accepted, refused from data, a retake, a stop', async () => {
    const list: Step[] = [
      [0, 'playAction'],
      [210, 'updateAction', { data: { text: 'B' } }],
      [610, 'updateAction', { data: { text: 'C' } }],
      [700, 'updateAction', { data: { text: 'BAD' } }],
      [1100, 'updateAction', { data: { mode: 'x' } }],
      [1200, 'updateAction', { data: { text: 'BAD2' } }],
      [1600, 'stopAction'],
    ];
    const { statuses } = await liveFrames(pageAndData, list, 2200);
    expect(statuses).toEqual([200, 400, 200, 400, 200, 400, 200]);
    expect(await mismatches(pageAndData, list, 2200, seekSets, 2100)).toEqual(
      []
    );
  });

  test('a custom action refused during, a stop at the same time', async () => {
    const list: Step[] = [
      [0, 'playAction', { skipAnimation: true }],
      [100, 'customAction', { id: 'flash' }],
      [150, 'updateAction', { data: { text: 'BAD' } }],
      [150, 'stopAction'],
      [800, 'playAction'],
      [1000, 'updateAction', { data: { text: 'BAD3' } }],
    ];
    const { statuses } = await liveFrames(pageAndData, list, 1700);
    expect(statuses).toEqual([200, 200, 400, 200, 200, 400]);
    expect(await mismatches(pageAndData, list, 1700, seekSets, 1600)).toEqual(
      []
    );
  });
});

// Opus, review round 1: further paths that build the last animation (a
// step, an in-place update without an out, a stepCount 0 take after a
// prepare), a loop, frame windows, and rewinds in the four walk modes.
describe('more paths', () => {
  /** As `refusing`, with no `out`, or more hooks. */
  const refusingWith =
    (more: (box: HTMLDivElement) => object, out = true): O['hooks'] =>
    (box, g) => ({
      update: (prev, next) => {
        if (next.text.startsWith('BAD')) {
          throw new UnsupportedError(`No ${next.text}`);
        }
        if (prev.mode !== next.mode) return undefined;
        const label = g.stage.querySelector('span')!;
        return out ? halves(label) : { in: halves(label).in };
      },
      ...more(box),
    });

  test('a loop on air after the take: refused, accepted, refused during the in', async () => {
    await liveEqualsExport(
      [
        [0, play],
        [810, bad],
        [1210, text('B')],
        [1310, bad2],
        [1610, bad],
      ],
      2200,
      { hooks: refusing, loop: true, statuses: [200, 400, 200, 400, 400] }
    );
  });

  test('a loop: update() reading the page during the take, and after', async () => {
    await liveEqualsExport(
      [
        [0, play],
        [210, text('B')],
        [810, text('C')],
        [910, text('D')],
      ],
      1800,
      { hooks: pageReading, loop: true, statuses: [200, 400, 200, 200] }
    );
  });

  test('accepted during an out, refused during the in after it', async () => {
    const { frames } = await liveEqualsExport(
      [
        [0, play],
        [610, text('B')],
        [710, text('C')],
        [1010, bad],
      ],
      1500,
      { hooks: refusing, statuses: [200, 200, 200, 400] }
    );
    expect(frame(frames, 1020)).toMatch(/span\[\]\{opacity: 0\.3/);
  });

  test('in place without an out: refused during the in, and at its start', async () => {
    await liveEqualsExport(
      [
        [0, play],
        [610, text('B')],
        [710, bad],
        [1010, both(text('C'), bad2)],
      ],
      1600,
      {
        hooks: refusingWith(() => ({}), false),
        statuses: [200, 200, 400, 200, 400],
      }
    );
  });

  test('steps: refused during a step', async () => {
    await liveEqualsExport(
      [
        [0, play],
        [610, play],
        [730, bad],
        [810, text('B')],
        [1310, play],
        [1310, bad2],
      ],
      2000,
      {
        hooks: refusingWith((box) => ({
          step: (s: number) =>
            to(box, { x: 50 * s, duration: 300, ease: 'linear' }),
        })),
        stepCount: 3,
        statuses: [200, 200, 400, 200, 200, 400],
      }
    );
  });

  test('stepCount 0 with prepare: played again after a cut update, refused during its take', async () => {
    await liveEqualsExport(
      [
        [0, play],
        [1010, text('B')],
        [1110, play],
        [1710, bad],
        [2110, bad2],
      ],
      2800,
      {
        hooks: refusingWith(() => ({
          prepare: async (data: { text: string }) => data.text,
        })),
        stepCount: 0,
        statuses: [200, 200, 200, 400, 400],
      }
    );
  });

  test('update() reading the page, in frame windows', async () => {
    await liveEqualsExport(
      [
        [0, play],
        [210, text('B'), { inWindow: true }],
        [230, both(text('C'), flash), { inWindow: true }],
        [710, text('D'), { inWindow: true }],
      ],
      1500,
      { hooks: pageReading, statuses: [200, 400, 400, 200, 200] }
    );
  });

  test('refused, then a stop, in one frame window', async () => {
    await liveEqualsExport(
      [
        [0, play],
        [210, both(bad, stop), { inWindow: true }],
        [510, play],
        [610, both(bad2, bad), { inWindow: true }],
      ],
      1500,
      { hooks: refusing, statuses: [200, 400, 200, 200, 400, 400] }
    );
  });

  test('the four walk modes, with rewinds: refused during an in, a retake, a custom action', async () => {
    const hooks: O['hooks'] = (box, g) => ({
      whileOnAir: () =>
        to(box, {
          x: 100,
          duration: 1000,
          ease: 'linear',
          iterations: Infinity,
        }),
      update: (prev, next) => {
        if (next.text.startsWith('BAD')) throw new UnsupportedError('No BAD');
        const o = box.style.opacity;
        if (o !== '' && Number(o) < 1) throw new UnsupportedError(`At ${o}`);
        if (next.mode !== prev.mode) return undefined;
        return halves(g.stage.querySelector('span')!);
      },
    });
    const list: Step[] = [
      [0, 'playAction'],
      [230, 'updateAction', { data: { text: 'B' } }],
      [610, 'updateAction', { data: { text: 'C' } }],
      [910, 'updateAction', { data: { text: 'BAD' } }],
      [1310, 'updateAction', { data: { mode: 'x' } }],
      [1910, 'updateAction', { data: { text: 'BAD2' } }],
      [1950, 'updateAction', { data: { text: 'E' } }],
      [2410, 'customAction', { id: 'flash' }],
      [2450, 'updateAction', { data: { text: 'BAD3' } }],
      [2710, 'stopAction'],
    ];
    const { statuses } = await liveFrames(hooks, list, 3300);
    expect(statuses).toEqual([
      200, 400, 200, 400, 200, 400, 400, 200, 400, 200,
    ]);
    const seekSets = [
      [2460, 920, 1960, 240, 2720],
      [3120, 2460, 1920, 920, 240],
      [1960, 1940, 920, 2460],
      [920],
      [1940],
    ];
    expect(await mismatches(hooks, list, 3300, seekSets, 3200)).toEqual([]);
  });
});

// Opus, review round 1: the stage watch's error at the plan's early ask of
// update() fails the seek, as at the ask after the cut; it is not a hook's
// own error, which that ask leaves for the second.
describe("the stage watch at update()'s first ask", () => {
  /** update() writes the stage only while the box is still fading in. */
  const writesMidTake: O['hooks'] = (box, g) => ({
    update: () => {
      const o = box.style.opacity;
      if (o !== '' && Number(o) < 1) box.style.outline = '1px solid red';
      return halves(g.stage.querySelector('span')!);
    },
  });
  const schedule = [
    at(0, 'playAction'),
    at(210, 'updateAction', { data: { text: 'B' } }),
  ];

  for (const mode of ['watch', 'check'] as const) {
    test(`a write at the first ask only fails every seek (${mode})`, async () => {
      const seek = await exportOf({ hooks: writesMidTake }, schedule, mode);
      for (const t of [300, 900, 100, 600]) {
        const result = await seek.nrt.graphic.goToTime({ timestamp: t });
        expect(result, `goToTime(${t})`).toMatchObject({ statusCode: 500 });
        expect(result.statusMessage, `goToTime(${t})`).toMatch(/update/);
      }
    });
  }
});

// Sol, review round 2: 'check''s error for a key a hook added is the
// walk's too, so a key the plan's early ask of update() adds fails the
// seek, as a key the ask after the cut adds does.
describe("'check' and a key added at update()'s first ask", () => {
  test('a rest() added at the first ask only fails the seek', async () => {
    const hooks: O['hooks'] = (box, g, own) => ({
      update: () => {
        const o = box.style.opacity;
        if (o !== '' && Number(o) < 1) own!.rest = () => undefined;
        return halves(g.stage.querySelector('span')!);
      },
    });
    const schedule = [
      at(0, 'playAction'),
      at(210, 'updateAction', { data: { text: 'B' } }),
    ];
    const seek = await exportOf({ hooks }, schedule, 'check');
    // 'check' names a key in the call that adds it. The key then stays on
    // the hooks, so later seeks of this export see it as set before the
    // call and answer 200, at the ask after the cut too (the next test's
    // export answers 500, 200, 200 for 900, 300, 1200).
    const result = await seek.nrt.graphic.goToTime({ timestamp: 300 });
    expect(result).toMatchObject({ statusCode: 500 });
    expect(result.statusMessage).toMatch(/update\(\).*added a rest/);
  });

  // Sol, review round 3: the flag check 'check' makes there is the walk's
  // too, so a `checkpoints` that isn't false, set at the first ask only,
  // fails the seek, as at the ask after the cut.
  test('a checkpoints of 0 set at the first ask only fails the seek', async () => {
    // The getter reads the box when 'check' looks: 0 while the take still
    // fades in (the first ask's page), nothing after the cut.
    const hooks: O['hooks'] = (box, g, own) => ({
      update: () => {
        Object.defineProperty(own, 'checkpoints', {
          configurable: true,
          get: () => {
            const o = box.style.opacity;
            return o !== '' && Number(o) < 1 ? 0 : undefined;
          },
        });
        return halves(g.stage.querySelector('span')!);
      },
    });
    const schedule = [
      at(0, 'playAction'),
      at(210, 'updateAction', { data: { text: 'B' } }),
    ];
    const seek = await exportOf({ hooks }, schedule, 'check');
    const result = await seek.nrt.graphic.goToTime({ timestamp: 900 });
    expect(result).toMatchObject({ statusCode: 500 });
    expect(result.statusMessage).toContain('checkpoints must be false');
  });

  test('a rest() added at the ask after the cut fails the seek too', async () => {
    const hooks: O['hooks'] = (_box, g, own) => ({
      update: () => {
        own!.rest = () => undefined;
        return halves(g.stage.querySelector('span')!);
      },
    });
    const seek = await exportOf(
      { hooks },
      [at(0, 'playAction'), at(610, 'updateAction', { data: { text: 'B' } })],
      'check'
    );
    const result = await seek.nrt.graphic.goToTime({ timestamp: 900 });
    expect(result).toMatchObject({ statusCode: 500 });
    expect(result.statusMessage).toMatch(/update\(\).*added a rest/);
  });
});
