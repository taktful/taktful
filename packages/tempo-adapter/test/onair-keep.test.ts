// Item 43: an in-place update's result says what plays on air through it.
// `whileOnAir: 'keep'` leaves the hook's loop running; `onAir()` adds the
// update's own animation, which no later update cuts and which is let go of
// with the loop at the takeout's end. Live against export throughout (all
// orders, the test mode, each frame as a fresh graphic's first seek), and
// seeks back across kept stretches against builds from the load.
import {
  createPlayer,
  drawTarget,
  type DrawInfo,
  fromTo,
  timeline,
  to,
} from '@taktful/tempo';
import { UnsupportedError } from '@taktful/core';
import { describe, expect, test, vi } from 'vitest';
import { tempoHandle } from '../src/tempo.ts';
import { hosts, makeGraphic, manualClock } from './support/harness.ts';
import {
  at,
  compare,
  type Data,
  exportOf,
  liveEqualsExport,
  type O,
  play,
  stop,
  upd,
} from './support/probes.ts';

vi.setConfig({ testTimeout: 300_000 });

/** The box's inline declarations in a frame, by property. */
const boxOf = (frame: string) => {
  const css = /^div\[[^\]]*\]\{([^}]*)\}/.exec(frame)?.[1] ?? '-';
  return new Map(
    css === '-'
      ? []
      : css.split('; ').map((d) => {
          const i = d.indexOf(':');
          return [d.slice(0, i).trim(), d.slice(i + 1).trim()] as const;
        })
  );
};
/** The box's translate, x and y in px (NaN without one). */
const translateOf = (frame: string) => {
  const t = boxOf(frame).get('translate');
  if (t === undefined) return { x: NaN, y: NaN };
  const [x, y = '0px'] = t.split(' ');
  return { x: parseFloat(x!), y: parseFloat(y) };
};
const frameAt = (frames: [number, string][], t: number) => {
  const found = frames.find(([x]) => x === t);
  if (!found) throw new Error(`no frame at ${t}`);
  return found[1];
};

/** The label swapped out and in, as the harness's own update does. */
const swap = (label: HTMLElement) => ({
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

// Item 10: the clock reads the time of the frame, even when an update
// restarts its tween. The manual clock and the schedule start at the same date.
test('a clock shows the time of day through a restarted loop and a kept one', async () => {
  const epoch = Date.UTC(2026, 10, 26, 12) + 30;
  const { frames } = await liveEqualsExport(
    [
      [10, (g) => g.playAction({})],
      [610, (g) => g.updateAction({ data: { text: 'restart' } })],
      [1210, (g) => g.updateAction({ data: { text: 'keep' } })],
      [1810, (g) => g.stopAction({})],
    ],
    2210,
    {
      realTime: false,
      data: { epoch },
      hooks: (box) => {
        const clock = (data: { epoch?: number }) => ({
          tick: 0,
          [drawTarget](info: DrawInfo) {
            const now =
              info.realTime || data.epoch === undefined
                ? Date.now()
                : data.epoch + info.time;
            box.dataset.clock = String(now);
          },
        });
        return {
          take: (_, data) =>
            timeline().fromTo(
              box,
              { opacity: 0 },
              { opacity: 1, duration: 500 }
            ),
          whileOnAir: (data) =>
            fromTo(
              clock(data),
              { tick: 0 },
              {
                tick: 1,
                duration: 1000,
                ease: 'linear',
                iterations: Infinity,
              }
            ),
          update: (_, next) => ({
            ...swap(box.firstElementChild as HTMLElement),
            whileOnAir: next.text === 'keep' ? 'keep' : undefined,
          }),
        };
      },
    }
  );
  for (const [time, frame] of frames)
    expect(frame, `frame at ${time}`).toContain(`data-clock=${epoch + time}`);
});

test.each([undefined, 'wait'] as const)(
  "whileOnAir: 'stop' releases the loop at the render until a restart or another take (%s)",
  checkStop
);

async function checkStop(whileAnimating?: 'wait') {
  const builds = new Set<string>();
  const hooks: O['hooks'] = (box) => ({
    whileOnAir: (data) => {
      builds.add(data.text);
      return fromTo(
        box,
        { x: 0 },
        { x: 100, duration: 1000, ease: 'linear', iterations: Infinity }
      );
    },
    update: (prev, next) => {
      if (prev.mode !== next.mode) return undefined;
      return {
        ...swap(box.firstElementChild as HTMLElement),
        whileOnAir: next.text.startsWith('stop')
          ? 'stop'
          : next.text === 'restart'
            ? undefined
            : 'keep',
        onAir:
          next.text === 'first'
            ? () =>
                fromTo(
                  box,
                  { scale: 1 },
                  { scale: 5, duration: 4000, ease: 'linear' }
                )
            : undefined,
      };
    },
  });
  const { frames } = await liveEqualsExport(
    [
      [10, (g) => g.playAction({})],
      [610, (g) => g.updateAction({ data: { text: 'first' } })],
      [1110, (g) => g.updateAction({ data: { text: 'stop' } })],
      [1610, (g) => g.updateAction({ data: { text: 'keep' } })],
      [2110, (g) => g.updateAction({ data: { text: 'stop again' } })],
      [2610, (g) => g.updateAction({ data: { text: 'restart' } })],
      [3110, (g) => g.updateAction({ data: { text: 'stop once more' } })],
      [3610, (g) => g.updateAction({ data: { text: 'retake', mode: 'b' } })],
      [4210, (g) => g.updateAction({ data: { text: 'stop last' } })],
      [4710, (g) => g.stopAction({})],
      [5210, (g) => g.playAction({})],
    ],
    whileAnimating ? 6000 : 5800,
    { hooks, whileAnimating }
  );
  // Still running through out(), gone at the render (1310), even after
  // another keep or stop. The default restarts at its render (2810).
  const x = (t: number) => translateOf(frameAt(frames, t)).x;
  expect(x(1300)).toBeCloseTo(29, 3);
  for (const t of [
    1320,
    1900,
    2400,
    2800,
    3320,
    4000,
    whileAnimating ? 4720 : 4420,
    5000,
  ]) {
    expect(boxOf(frameAt(frames, t)).has('translate'), String(t)).toBe(false);
  }
  expect(x(2900)).toBeCloseTo(9, 3);
  expect(x(4100)).toBeCloseTo(9, 3);
  // With wait, the retake runs to 4510, the update to 5010 and
  // the stop to 5410. The last take and its loop start there.
  expect(x(whileAnimating ? 5500 : 5300)).toBeCloseTo(9, 3);
  expect(builds).toEqual(new Set(['Hello', 'restart', 'retake', 'stop last']));
  // The first update's own animation plays from 810 through the takeout.
  for (const t of [1320, 1900, 2400, 2900, 3400, 4000]) {
    expect(
      parseFloat(boxOf(frameAt(frames, t)).get('scale')!),
      String(t)
    ).toBeCloseTo(1 + (t - 810) / 1000, 3);
  }
  expect(boxOf(frameAt(frames, 4100)).has('scale')).toBe(false);
}

describe("whileOnAir: 'keep'", () => {
  /** A one-off swap 5 s after the take, played once and held. */
  const oneOff =
    (keep: boolean): O['hooks'] =>
    (box) => ({
      whileOnAir: () =>
        timeline().to(
          box,
          { x: 100, duration: 400, ease: 'linear', fill: 'forwards' },
          5000
        ),
      update: (prev: Data, next: Data) =>
        prev.mode === next.mode
          ? {
              ...swap(box.firstElementChild as HTMLElement),
              whileOnAir: keep ? ('keep' as const) : undefined,
            }
          : undefined,
    });

  test('a one-off swap 5 s after the take does not run again after a keeping update, before or after it', async () => {
    const { frames } = await liveEqualsExport(
      [
        [10, (g) => g.playAction({})],
        [2010, (g) => g.updateAction({ data: { text: 'B' } })],
        [5810, (g) => g.updateAction({ data: { text: 'C' } })],
      ],
      6400,
      { hooks: oneOff(true) }
    );
    // The take's swap: half way at 5210, done at 5410, and still done
    // after both updates (restarted, it would start again at 7010).
    expect(boxOf(frameAt(frames, 5000)).has('translate')).toBe(false);
    expect(translateOf(frameAt(frames, 5200)).x).toBeCloseTo(47.5, 3);
    expect(translateOf(frameAt(frames, 5600)).x).toBe(100);
    expect(translateOf(frameAt(frames, 6400)).x).toBe(100);
  });

  /** An endless loop on x; every update keeps it. */
  const endless: O['hooks'] = (box) => ({
    whileOnAir: () =>
      fromTo(
        box,
        { x: 0 },
        { x: 100, duration: 1000, ease: 'linear', iterations: Infinity }
      ),
    update: (prev: Data, next: Data) =>
      prev.mode === next.mode
        ? {
            ...swap(box.firstElementChild as HTMLElement),
            whileOnAir: 'keep' as const,
          }
        : undefined,
  });

  test('a loop kept through updates that overlap: its phase and its values as the take placed it', async () => {
    const { frames } = await liveEqualsExport(
      [
        [10, (g) => g.playAction({})],
        [410, (g) => g.updateAction({ data: { text: 'B' } })],
        // During B's out().
        [510, (g) => g.updateAction({ data: { text: 'C' } })],
        // During C's in().
        [810, (g) => g.updateAction({ data: { text: 'D' } })],
        [2410, (g) => g.stopAction({})],
      ],
      3000,
      { hooks: endless }
    );
    // Placed at the take's start, 10, and never again: x is the phase
    // since then, through every update and the takeout.
    for (const [t, frame] of frames) {
      if (t < 20 || t >= 2810) continue;
      expect(translateOf(frame).x, `x at ${t}`).toBeCloseTo(
        ((t - 10) % 1000) / 10,
        3
      );
    }
    // Let go of at the takeout's end.
    expect(boxOf(frameAt(frames, 2900)).has('translate')).toBe(false);
  });

  test('a retake builds the loop again; a later keeping update keeps that one', async () => {
    const { frames } = await liveEqualsExport(
      [
        [10, (g) => g.playAction({})],
        [410, (g) => g.updateAction({ data: { text: 'B' } })],
        // A retake: takeout 400, then a take at 1010, the loop with it.
        [610, (g) => g.updateAction({ data: { text: 'E', mode: 'b' } })],
        [1610, (g) => g.updateAction({ data: { text: 'F', mode: 'b' } })],
        [2410, (g) => g.stopAction({})],
      ],
      3000,
      { hooks: endless }
    );
    for (const t of [700, 1000]) {
      expect(translateOf(frameAt(frames, t)).x).toBeCloseTo(
        ((t - 10) % 1000) / 10,
        3
      );
    }
    for (const t of [1100, 1700, 2300, 2700]) {
      expect(translateOf(frameAt(frames, t)).x).toBeCloseTo(
        ((t - 1010) % 1000) / 10,
        3
      );
    }
  });

  /**
   * The loop writes its own data into `--d` (10 per letter, a 5 wide ramp
   * on it); a text starting with R restarts the loop, any other keeps it.
   */
  const ownData: O['hooks'] = (box) => ({
    whileOnAir: (data: Data) =>
      fromTo(
        box,
        { '--d': data.text.length * 10 },
        {
          '--d': data.text.length * 10 + 5,
          duration: 700,
          ease: 'linear',
          iterations: Infinity,
        }
      ),
    update: (prev: Data, next: Data) =>
      prev.mode === next.mode
        ? {
            ...swap(box.firstElementChild as HTMLElement),
            whileOnAir: next.text.startsWith('R')
              ? ('restart' as const)
              : ('keep' as const),
          }
        : undefined,
  });
  const dOf = (frame: string) => parseFloat(boxOf(frame).get('--d') ?? 'NaN');

  test('a kept loop is built again with its own data, never the data shown, live and in export', async () => {
    const { frames } = await liveEqualsExport(
      [
        [10, (g) => g.playAction({})],
        [610, (g) => g.updateAction({ data: { text: 'BBB' } })],
        [1210, (g) => g.updateAction({ data: { text: 'RRRRR' } })],
        [1810, (g) => g.updateAction({ data: { text: 'CC' } })],
        [2410, (g) => g.stopAction({})],
      ],
      3000,
      { hooks: ownData }
    );
    // The take's data, Hello (50), until the restart; then RRRRR's (50
    // too, from its second half at 1410), never BBB's (30) or CC's (20).
    const d = (t: number) => dOf(frameAt(frames, t));
    expect(d(1000)).toBeCloseTo(50 + ((1000 - 10) % 700) / 140, 3);
    expect(d(1400)).toBeCloseTo(50 + ((1400 - 10) % 700) / 140, 3);
    expect(d(1600)).toBeCloseTo(50 + ((1600 - 1410) % 700) / 140, 3);
    expect(d(2300)).toBeCloseTo(50 + ((2300 - 1410) % 700) / 140, 3);
  });

  test('seeks back across kept stretches whose data changed, against builds from the load', async () => {
    const schedule = [
      at(10, 'updateAction', { data: { text: 'A' } }),
      play(50),
      upd(1001, 'BB'),
      upd(2001, 'CCC'),
      upd(3001, 'RRRR'),
      upd(4001, 'D'),
      upd(4101, 'EEEEEE'),
      stop(5001),
    ];
    const seeks = [4500, 1500, 3500, 2500, 1200, 4150, 3100, 5600, 2100, 4050];
    for (const mode of ['watch', 'check'] as const) {
      await compare({ hooks: ownData }, schedule, seeks, mode);
    }
    // A's data (10) through BB and CCC, RRRR's (40, from its second half
    // at 3201) through D and EEEEEE.
    const seek = await exportOf({ hooks: ownData }, schedule, 'watch');
    for (const [t, base, from] of [
      [2500, 10, 50],
      [1500, 10, 50],
      [4500, 40, 3201],
      [3500, 40, 3201],
    ] as const) {
      expect(dOf(await seek(t)), `at ${t}`).toBeCloseTo(
        base + ((t - from) % 700) / 140,
        3
      );
    }
  });
});

describe('onAir()', () => {
  /**
   * The loop runs x. Each update adds a 1 s run of y to 40 per letter as
   * its own animation, unless its text ends with '-'. A text starting with
   * R restarts the loop, any other keeps it.
   */
  const mixed: O['hooks'] = (box) => ({
    whileOnAir: () =>
      fromTo(
        box,
        { x: 0 },
        { x: 100, duration: 1000, ease: 'linear', iterations: Infinity }
      ),
    update: (prev: Data, next: Data) =>
      prev.mode === next.mode
        ? {
            ...swap(box.firstElementChild as HTMLElement),
            whileOnAir: next.text.startsWith('R')
              ? ('restart' as const)
              : ('keep' as const),
            onAir: next.text.endsWith('-')
              ? undefined
              : () =>
                  to(box, {
                    y: next.text.length * 40,
                    duration: 1000,
                    ease: 'linear',
                  }),
          }
        : undefined,
  });

  test('a later keeping update and a later restarting one do not cut it', async () => {
    const { frames } = await liveEqualsExport(
      [
        [10, (g) => g.playAction({})],
        // BB's own: y 0 to 80 from 810 (its second half) to 1810.
        [610, (g) => g.updateAction({ data: { text: 'BB' } })],
        // 300 ms into it: a keeping update, then a restarting one.
        [1110, (g) => g.updateAction({ data: { text: 'K-' } })],
        [1410, (g) => g.updateAction({ data: { text: 'R-' } })],
        [2610, (g) => g.stopAction({})],
      ],
      3200,
      { hooks: mixed }
    );
    for (const [t, frame] of frames) {
      if (t < 820 || t >= 3010) continue;
      expect(translateOf(frame).y, `y at ${t}`).toBeCloseTo(
        Math.min(1, (t - 810) / 1000) * 80,
        3
      );
    }
    // The restart placed the loop again at R-'s second half (1610).
    expect(translateOf(frameAt(frames, 1700)).x).toBeCloseTo(9, 3);
    // Let go of with the loop at the takeout's end.
    expect(boxOf(frameAt(frames, 3100)).has('translate')).toBe(false);
  });

  test("Terra's case: a 1 s animation, and a restarting update 300 ms later, with no out()", async () => {
    const noOut: O['hooks'] = (box, g) => ({
      ...mixed!(box, g),
      update: (prev: Data, next: Data) =>
        prev.mode === next.mode
          ? {
              in: swap(box.firstElementChild as HTMLElement).in,
              whileOnAir: next.text.startsWith('R')
                ? ('restart' as const)
                : ('keep' as const),
              onAir: next.text.endsWith('-')
                ? undefined
                : () =>
                    to(box, {
                      y: next.text.length * 40,
                      duration: 1000,
                      ease: 'linear',
                    }),
            }
          : undefined,
    });
    const { frames } = await liveEqualsExport(
      [
        [10, (g) => g.playAction({})],
        [610, (g) => g.updateAction({ data: { text: 'BB' } })],
        [910, (g) => g.updateAction({ data: { text: 'R-' } })],
        [2010, (g) => g.stopAction({})],
      ],
      2600,
      { hooks: noOut }
    );
    for (const t of [700, 900, 1000, 1200, 1600, 1800]) {
      expect(translateOf(frameAt(frames, t)).y, `y at ${t}`).toBeCloseTo(
        Math.min(1, (t - 610) / 1000) * 80,
        3
      );
    }
  });

  test('a second update during the first one’s out(), a retake, a stop, a skipped update', async () => {
    const { frames } = await liveEqualsExport(
      [
        [10, (g) => g.playAction({})],
        [610, (g) => g.updateAction({ data: { text: 'BB' } })],
        // During BB's out(): BB's second half comes at once (its in()
        // finished), its own placed there and not finished.
        [710, (g) => g.updateAction({ data: { text: 'R' } })],
        // During R's in().
        [1010, (g) => g.updateAction({ data: { text: 'DDD' } })],
        // Skipped: out(), in() and its own at their ends (item 149).
        [
          1610,
          (g) =>
            g.updateAction({ data: { text: 'EEEE' }, skipAnimation: true }),
        ],
        // A retake during EEEE's own: let go of, with the loop.
        [2010, (g) => g.updateAction({ data: { text: 'F', mode: 'b' } })],
        [3210, (g) => g.updateAction({ data: { text: 'GG', mode: 'b' } })],
        [3410, (g) => g.stopAction({})],
        [4210, (g) => g.playAction({})],
      ],
      5000,
      { hooks: mixed }
    );
    // BB's own from 710 (its second half, at the supersede), not finished:
    // 0 to 80 over 1 s, until R's own (to 40, from R's second half at 910)
    // captures it and ranks above.
    const y = (t: number) => translateOf(frameAt(frames, t)).y;
    expect(y(900)).toBeCloseTo(((900 - 710) / 1000) * 80, 3);
    expect(y(1000)).toBeCloseTo(16 + ((1000 - 910) / 1000) * (40 - 16), 3);
    // EEEE's own (to 160 over 1 s from 1610), skipped: at its end at once
    // (item 149), until the retake's takeout ends (2410).
    for (const t of [1700, 1900, 2300]) expect(y(t), `y at ${t}`).toBe(160);
    // Let go of at the retake's takeout end: only the new take's loop on x.
    expect(y(2500)).toBe(0);
  });

  test('a finished onAir() that fills forwards stays through a restart and is let go of at the takeout’s end', async () => {
    const filling: O['hooks'] = (box) => ({
      whileOnAir: () =>
        fromTo(
          box,
          { x: 0 },
          { x: 100, duration: 1000, ease: 'linear', iterations: Infinity }
        ),
      update: (prev: Data, next: Data) =>
        prev.mode === next.mode
          ? {
              whileOnAir: next.text.startsWith('R')
                ? ('restart' as const)
                : ('keep' as const),
              onAir: next.text.startsWith('R')
                ? undefined
                : () =>
                    fromTo(
                      box,
                      { scale: 1 },
                      {
                        scale: 2,
                        duration: 200,
                        ease: 'linear',
                        fill: 'forwards',
                      }
                    ),
            }
          : undefined,
    });
    const { frames } = await liveEqualsExport(
      [
        [10, (g) => g.playAction({})],
        [610, (g) => g.updateAction({ data: { text: 'B' } })],
        [1210, (g) => g.updateAction({ data: { text: 'R' } })],
        [1610, (g) => g.stopAction({})],
      ],
      2600,
      { hooks: filling }
    );
    expect(boxOf(frameAt(frames, 700)).get('scale')).toBe('1.45 1.45');
    // Ended at 810, held through the restart and the takeout.
    expect(boxOf(frameAt(frames, 1500)).get('scale')).toBe('2 2');
    expect(boxOf(frameAt(frames, 1980)).get('scale')).toBe('2 2');
    // Gone at the takeout's end (2010): the reset there clears it. Whether
    // the controller kept its handle (holds()) only saves memory.
    expect(boxOf(frameAt(frames, 2100)).has('scale')).toBe(false);
  });
});

describe('order and hook calls', () => {
  test('in() ranks above onAir() where both write a property: onAir() is placed first', async () => {
    const both: O['hooks'] = (box) => ({
      update: (prev: Data, next: Data) =>
        prev.mode === next.mode
          ? {
              whileOnAir: 'keep' as const,
              onAir: () =>
                fromTo(
                  box.firstElementChild as HTMLElement,
                  { opacity: 0.2 },
                  { opacity: 0.4, duration: 1000, ease: 'linear' }
                ),
              in: () =>
                fromTo(
                  box.firstElementChild as HTMLElement,
                  { opacity: 0.5 },
                  { opacity: 1, duration: 300, ease: 'linear', fill: 'none' }
                ),
            }
          : undefined,
    });
    const { frames } = await liveEqualsExport(
      [
        [10, (g) => g.playAction({})],
        [610, (g) => g.updateAction({ data: { text: 'B' } })],
        [1810, (g) => g.stopAction({})],
      ],
      2400,
      { hooks: both }
    );
    const labelOpacity = (t: number) =>
      parseFloat(
        /\|span\[[^\]]*\]\{[^}]*opacity: ([\d.]+)/.exec(
          frameAt(frames, t)
        )?.[1] ?? 'NaN'
      );
    // in()'s, not onAir()'s (0.2 to 0.4 over 1 s), while both run; then
    // onAir()'s, once in() lets go.
    expect(labelOpacity(760)).toBeCloseTo(0.75, 3);
    expect(labelOpacity(1000)).toBeCloseTo(0.2 + (390 / 1000) * 0.2, 3);
  });

  test("export doesn't call whileOnAir() for a keeping update, building or seeking back", async () => {
    const calls: string[] = [];
    const counting: O['hooks'] = (box) => ({
      whileOnAir: (data: Data) => {
        calls.push(data.text);
        return fromTo(
          box,
          { x: 0 },
          { x: 100, duration: 1000, ease: 'linear', iterations: Infinity }
        );
      },
      update: (prev: Data, next: Data) =>
        prev.mode === next.mode
          ? {
              ...swap(box.firstElementChild as HTMLElement),
              whileOnAir: next.text.startsWith('R')
                ? ('restart' as const)
                : ('keep' as const),
            }
          : undefined,
    });
    const schedule = [
      at(10, 'updateAction', { data: { text: 'A' } }),
      play(50),
      upd(1001, 'BB'),
      upd(2001, 'CCC'),
      upd(3001, 'RRRR'),
      upd(4001, 'D'),
      stop(5001),
    ];
    for (const mode of ['watch', 'check', 'load'] as const) {
      const seek = await exportOf({ hooks: counting }, schedule, mode);
      calls.length = 0;
      for (const t of [4500, 1500, 3500, 2500, 1200, 4200, 2100]) await seek(t);
      // Only the take's data and the restarting update's.
      expect(new Set(calls), mode).toEqual(new Set(['A', 'RRRR']));
    }
  });

  test('the stage watch watches onAir(): a write to the stage there fails the seek', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const writing: O['hooks'] = (box) => ({
      update: () => ({
        whileOnAir: 'keep' as const,
        onAir: () => {
          box.setAttribute('data-own', 'yes');
          return to(box, { x: 10, duration: 100 });
        },
      }),
    });
    const nrt = makeGraphic({
      hooks: writing,
      renderType: 'non-realtime',
      characteristics: { v_tempoCheckpoints: 'watch' },
    });
    hosts.push(nrt.host);
    await nrt.loaded;
    await nrt.graphic.setActionsSchedule({
      schedule: [play(10), upd(610, 'B')],
    });
    const sought = (await nrt.graphic.goToTime({ timestamp: 1000 })) as {
      statusCode: number;
      statusMessage?: string;
    };
    expect(sought.statusCode).toBe(500);
    expect(sought.statusMessage).toMatch(
      /update\(\)\.onAir\(\) of "tempo-test" changed the stage/
    );
    errors.mockRestore();
  });
});

describe('holds()', () => {
  test('a tempo handle, once ended: true for a forward fill, a loop and a frozen value, false when every track let go', async () => {
    const { clock, advance } = manualClock();
    const player = createPlayer({ clock });
    const target = { a: 0, b: 0, c: 0, d: 0 };
    const play = async (anim: Parameters<typeof player.play>[0]) =>
      (await player.outside(() => tempoHandle(player, player.play(anim))))!;
    const filling = await play(
      to(target, { a: 1, duration: 100, fill: 'forwards' })
    );
    const none = await play(to(target, { b: 1, duration: 100, fill: 'none' }));
    const looping = await play(
      to(target, { c: 1, duration: 100, iterations: Infinity })
    );
    const frozen = await play(to(target, { d: 1, duration: 1000 }));
    await advance(200);
    await player.outside(() => undefined);
    frozen.cancel();
    await advance(220);
    await Promise.all([filling.finished, none.finished, frozen.finished]);
    expect([
      filling.holds(),
      none.holds(),
      looping.holds(),
      frozen.holds(),
    ]).toEqual([true, false, true, true]);
    player.dispose();
  });
});

describe('failures', () => {
  /** Live: the statuses, and the frame after; export: the seek's answer. */
  async function liveAndExport(
    hooks: O['hooks'],
    actions: [number, string, object?][],
    end: number,
    seekAt: number
  ) {
    const live = makeGraphic({ hooks });
    hosts.push(live.host);
    await live.loaded;
    const calls: Promise<unknown>[] = [];
    for (const [t, type, params] of actions) {
      await live.clock.advance(t);
      calls.push((live.graphic as any)[type](params ?? {}));
    }
    await live.clock.advance(end);
    const statuses = (await Promise.all(calls)) as {
      statusCode: number;
      statusMessage?: string;
    }[];
    const nrt = makeGraphic({ hooks, renderType: 'non-realtime' });
    hosts.push(nrt.host);
    await nrt.loaded;
    await nrt.graphic.setActionsSchedule({
      schedule: actions.map(([t, type, params]) => at(t, type, params)),
    });
    const sought = (await nrt.graphic.goToTime({ timestamp: seekAt })) as {
      statusCode: number;
      statusMessage?: string;
    };
    return { statuses, sought, live };
  }

  test('an onAir() whose build throws fails the update (500), live and in export', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const hooks: O['hooks'] = (box) => ({
      update: () => ({
        whileOnAir: 'keep' as const,
        onAir: () => {
          throw new Error('no onAir');
        },
      }),
    });
    const { statuses, sought, live } = await liveAndExport(
      hooks,
      [
        [10, 'playAction'],
        [610, 'updateAction', { data: { text: 'B' } }],
      ],
      1200,
      1000
    );
    expect(statuses.map((s) => s.statusCode)).toEqual([200, 500]);
    expect(statuses[1]!.statusMessage).toBe('no onAir');
    // Recovered: off air, the data it last showed.
    expect(live.graphic.onAir).toBe(false);
    expect(live.label.textContent).toBe('Hello');
    expect(sought).toEqual({ statusCode: 500, statusMessage: 'no onAir' });
    errors.mockRestore();
  });

  // Item 143: a refusal there is a failure live (500, "… refused: …"), and
  // the seek after it answers the same, not as a refusal (400).
  test.each([
    {
      what: 'an onAir() that refuses',
      message: 'update().onAir() refused: not now',
      hooks: (() => ({
        update: () => ({
          whileOnAir: 'keep' as const,
          onAir: () => {
            throw new UnsupportedError('not now');
          },
        }),
      })) as O['hooks'],
    },
    {
      what: 'an onAir() that tempo refuses to bind',
      message: /^update\(\)\.onAir\(\) refused: /,
      hooks: ((box) => ({
        update: () => ({
          whileOnAir: 'keep' as const,
          onAir: () => to(box, { x: 'wide', duration: 100 } as never),
        }),
      })) as O['hooks'],
    },
    {
      what: 'a whileOnAir() that refuses at an update',
      message: 'whileOnAir() refused: not now',
      hooks: (() => ({
        whileOnAir: (data: Data) => {
          if (data.text === 'B') throw new UnsupportedError('not now');
          return undefined;
        },
        update: () => ({}),
      })) as O['hooks'],
    },
    {
      what: 'a whileOnAir() that refuses at the take',
      message: 'whileOnAir() refused: not now',
      failing: 0,
      hooks: (() => ({
        whileOnAir: () => {
          throw new UnsupportedError('not now');
        },
      })) as O['hooks'],
    },
    {
      what: 'a whileOnAir() whose bind tempo refuses at the take',
      message: 'whileOnAir() refused: <div> x: "wide" is not a length',
      failing: 0,
      hooks: ((box) => ({
        whileOnAir: () => to(box, { x: 'wide', duration: 100 } as never),
      })) as O['hooks'],
    },
  ])(
    '$what fails its action (500), live and in a seek after it',
    async ({ hooks, message, failing = 1 }) => {
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      const actions: [number, string, object?][] = [
        [10, 'playAction'],
        [610, 'updateAction', { data: { text: 'B' } }],
      ];
      const { statuses, sought, live } = await liveAndExport(
        hooks,
        actions,
        1200,
        1000
      );
      // The play fails at the take, and the update then renders off air;
      // or the play is taken and the update fails.
      expect(statuses.map((s) => s.statusCode)).toEqual(
        failing === 0 ? [500, 200] : [200, 500]
      );
      expect(statuses[failing]!.statusMessage).toMatch(message);
      expect(live.graphic.onAir).toBe(false);
      expect(sought).toEqual(statuses[failing]);
      errors.mockRestore();
    }
  );

  test('an invalid whileOnAir fails the update before out(), live and in export', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const outs: number[] = [];
    const hooks: O['hooks'] = (box) => ({
      update: () =>
        ({
          out: () => {
            outs.push(1);
            return to(box, { x: 10, duration: 100 });
          },
          whileOnAir: 'kept',
        }) as never,
    });
    const { statuses, sought } = await liveAndExport(
      hooks,
      [
        [10, 'playAction'],
        [610, 'updateAction', { data: { text: 'B' } }],
      ],
      1200,
      1000
    );
    const message = `update() of "tempo-test" returned whileOnAir: 'kept'; it is 'restart', 'keep', 'stop' or left out`;
    expect(statuses.map((s) => s.statusCode)).toEqual([200, 500]);
    expect(statuses[1]!.statusMessage).toBe(message);
    expect(sought).toEqual({ statusCode: 500, statusMessage: message });
    expect(outs).toEqual([]);
    errors.mockRestore();
  });
});
