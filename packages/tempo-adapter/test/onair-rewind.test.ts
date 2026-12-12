// The rewind and its misses (§5.6, §7): misses and drops, binds
// and steps that throw or refuse in the rewound step, a step that throws in
// a build, the stage watch, rewinds across resets, and forward export.
import { defineGraphic, gdd } from '@taktful/schema';
import { fromTo, set, timeline, to } from '@taktful/tempo';
import { describe, expect, test, vi } from 'vitest';
import { type ScheduledAction, UnsupportedError } from '@taktful/core';
import type { TempoProbe } from '../src/tempo.ts';
import { flush, hosts, makeGraphic } from './support/harness.ts';
import {
  buildSteps,
  createTempoGraphic,
  resetCounts,
} from './support/onair.ts';
import {
  at,
  compare,
  counts,
  type Data,
  exportOf,
  fromLoad,
  keyedRowsR3,
  liveEqualsExport,
  log,
  type O,
  play,
  r3Schedule,
  stop,
  upd,
} from './support/probes.ts';

// A live-equals-export test draws every live frame four ways in non-real
// time, each time on a fresh graphic once: seconds, more under load. One
// that takes 3 to 3.5 s alone ran past 60 s in a full run at a load average
// of 15 to 31, when a worker can stall for seconds. The limit only catches
// a hang, so it leaves room (item 209).
vi.setConfig({ testTimeout: 240_000 });

// The collector, to see that a mark is gone: Node's, reached without its
// types (this package has none).
const nodeModule = (name: string) => import(/* @vite-ignore */ `node:${name}`);
const { setFlagsFromString } = (await nodeModule('v8')) as {
  setFlagsFromString(flags: string): void;
};
const { runInNewContext } = (await nodeModule('vm')) as {
  runInNewContext(code: string): unknown;
};
setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc') as () => void;

/** The marks `refs` holds that are still alive after a few collections. */
const alive = async (refs: WeakRef<object>[]) => {
  for (let i = 0; i < 6; i++) {
    await flush();
    gc();
  }
  return refs.filter((r) => r.deref()).length;
};

/** Keyed rows dropped when their letter goes; in() animates the rows. */
const dropRows: O['hooks'] = (box) => {
  const rows = new Map<string, HTMLElement>();
  const order = (data: Data) => [...new Set(data.text.split(''))].sort();
  return {
    render(data: Data) {
      const letters = order(data);
      for (const [k, el] of rows) {
        if (!letters.includes(k)) {
          el.remove();
          rows.delete(k);
        }
      }
      for (const k of letters) {
        let el = rows.get(k);
        if (!el) {
          el = document.createElement('i');
          el.dataset.k = k;
          rows.set(k, el);
        }
        el.textContent = k;
      }
      box.replaceChildren(...letters.map((k) => rows.get(k)!));
      box.dataset.n = String(data.text.length);
    },
    take: (_step: number, data: Data) =>
      fromTo(
        order(data).map((k) => rows.get(k)!),
        { opacity: 0 },
        { opacity: 1, duration: 100, ease: 'linear' }
      ),
    update: (_prev: Data, next: Data) => ({
      out: () =>
        fromTo(
          box,
          { y: 0 },
          { y: -10, duration: 100, ease: 'linear', fill: 'none' }
        ),
      in: () =>
        fromTo(
          order(next).map((k) => rows.get(k)!),
          { x: 10 },
          { x: 0, duration: 100, ease: 'linear' }
        ),
    }),
  };
};

/** Fable r2, P2: plain objects keyed by letter, never made again. */
const objectsP2: O['hooks'] = (box) => {
  const bars = new Map<string, { v: number }>();
  const order = (data: Data) => [...new Set(data.text.split(''))].sort();
  return {
    render(data: Data) {
      const letters = order(data);
      for (const k of letters) if (!bars.has(k)) bars.set(k, { v: 0 });
      box.dataset.bars = letters.map((k) => `${k}${bars.get(k)!.v}`).join(',');
      box.dataset.n = String(data.text.length);
    },
    take: (_step: number, data: Data) =>
      fromTo(
        order(data).map((k) => bars.get(k)!),
        { v: 0 },
        { v: 1, duration: 100, ease: 'linear' }
      ),
    update: () => ({
      out: () =>
        fromTo(
          box,
          { y: 0 },
          { y: -10, duration: 100, ease: 'linear', fill: 'none' }
        ),
      in: () =>
        fromTo(
          box,
          { y: 10 },
          { y: 0, duration: 100, ease: 'linear', fill: 'backwards' }
        ),
    }),
  };
};

/** Fable r2, P2: rows kept for ever in a Map, put back when their letter returns. */
const foreverP2: O['hooks'] = (box) => {
  const rows = new Map<string, HTMLElement>();
  const order = (data: Data) => [...new Set(data.text.split(''))].sort();
  return {
    render(data: Data) {
      const letters = order(data);
      for (const [k, el] of rows) if (!letters.includes(k)) el.remove();
      for (const k of letters) {
        let el = rows.get(k);
        if (!el) {
          el = document.createElement('i');
          el.dataset.k = k;
          rows.set(k, el);
        }
        el.textContent = k;
      }
      box.replaceChildren(...letters.map((k) => rows.get(k)!));
      box.dataset.n = String(data.text.length);
    },
    take: (_step: number, data: Data) =>
      fromTo(
        order(data).map((k) => rows.get(k)!),
        { opacity: 0 },
        { opacity: 1, duration: 100, ease: 'linear' }
      ),
    update: () => ({
      out: () =>
        fromTo(
          box,
          { y: 0 },
          { y: -10, duration: 100, ease: 'linear', fill: 'none' }
        ),
      in: () =>
        fromTo(
          box,
          { y: 10 },
          { y: 0, duration: 100, ease: 'linear', fill: 'backwards' }
        ),
    }),
  };
};

/**
 * Fable r3 P2: Opus r1c's graphic (update() keeps the rows shown before the
 * render that the new data keeps, decided from the data; in() binds them,
 * as the read sentence allows), with a function value that reads its own
 * target's parent. After seeks 4500 and 2250, the rewound step binds row
 * B of the marking history, which the rewound page lacks: the bind throws
 * (finding 2), a miss, not a drop.
 */
const bindReadsParent =
  (fn: boolean): O['hooks'] =>
  (box) => {
    const rows = new Map<string, HTMLElement>();
    const letters = (d: Data) => [...new Set(d.text.split(''))].sort();
    return {
      render(data: Data) {
        const ls = letters(data);
        for (const [k, el] of [...rows])
          if (!ls.includes(k)) {
            el.remove();
            rows.delete(k);
          }
        for (const k of ls) {
          if (!rows.has(k)) {
            const el = document.createElement('i');
            el.dataset.k = k;
            el.textContent = k;
            rows.set(k, el);
          }
        }
        box.replaceChildren(...ls.map((k) => rows.get(k)!));
      },
      take: () =>
        fromTo(
          box,
          { opacity: 0 },
          { opacity: 1, duration: 200, ease: 'linear' }
        ),
      update: (_prev: Data, next: Data) => {
        const old = ([...box.children] as HTMLElement[]).filter((el) =>
          next.text.includes(el.dataset.k!)
        );
        return {
          out: () =>
            fromTo(
              box,
              { y: 0 },
              { y: -10, duration: 100, ease: 'linear', fill: 'none' }
            ),
          in: () =>
            fromTo(
              old,
              {
                x: fn
                  ? (((el: HTMLElement) =>
                      -10 * el.parentElement!.children.length) as never)
                  : -20,
              },
              { x: 0, duration: 400, ease: 'linear' }
            ),
        };
      },
    };
  };

const p2Schedule = [
  at(11, 'updateAction', { data: { text: 'A' } }),
  at(51, 'playAction'),
  at(1001, 'updateAction', { data: { text: 'AB' } }),
  at(2001, 'updateAction', { data: { text: 'ABC' } }),
  at(3001, 'updateAction', { data: { text: 'A' } }),
  at(4001, 'updateAction', { data: { text: 'AB' } }),
];

const actionsOfSchedule = (schedule: ScheduledAction[]) =>
  schedule.map(
    (s) =>
      [
        s.timestamp,
        (g: unknown) =>
          (g as Record<string, (p: unknown) => unknown>)[s.action.type]!(
            s.action.params
          ),
      ] as never
  );

async function runSeeks(
  hooks: O['hooks'],
  schedule: ScheduledAction[],
  seeks: number[],
  mode?: 'load' | 'check'
) {
  resetCounts();
  const entered: NonNullable<TempoProbe['entered']>[] = [];
  const drops: unknown[] = [];
  const g = await exportOf({ hooks }, schedule, mode, drops, entered);
  const frames: string[] = [];
  const t0 = performance.now();
  for (const t of seeks) frames.push(await g(t));
  const ms = Math.round(performance.now() - t0);
  expect(drops, 'drops').toEqual([]);
  return { ms, frames, counts: { ...counts() }, entered };
}

const crossHooks: O['hooks'] = (box, g) => {
  const host = (g.stage.getRootNode() as ShadowRoot).host as HTMLElement;
  host.style.setProperty('--capture', '0');
  const row = document.createElement('i');
  box.replaceChildren(row);
  return {
    render(d: Data) {
      row.textContent = d.text;
      // This channel's first bind in a period follows that period's take.
      // Rewinds must discard later periods' captures and baselines.
      row.style.setProperty('--base', String(d.text.length * 10));
      box.dataset.mode = d.mode;
    },
    take: () =>
      fromTo(box, { opacity: 0 }, { opacity: 1, duration: 60, ease: 'linear' }),
    takeout: () => to(box, { opacity: 0, duration: 100, ease: 'linear' }),
    update: (prev: Data, next: Data) =>
      prev.mode === next.mode
        ? {
            out: () =>
              fromTo(
                row,
                { x: 0 },
                { x: 20, duration: 40, fill: 'none', ease: 'linear' }
              ),
            in: () =>
              timeline()
                .to(host, {
                  '--capture': next.text.length,
                  duration: 120,
                  ease: 'linear',
                })
                .fromTo(
                  row,
                  { y: 0 },
                  {
                    y: next.text.length * 10,
                    duration: 80,
                    fill: 'none',
                    ease: 'linear',
                  },
                  30
                ),
          }
        : undefined,
    whileOnAir: () =>
      fromTo(
        host,
        { '--loop': 0 },
        { '--loop': 1, duration: 130, iterations: Infinity, ease: 'linear' }
      ),
    actions: {
      flash: () =>
        to(row, { '--base': 90, duration: 90, ease: 'linear', fill: 'none' }),
      nothing: () => undefined,
    },
  };
};

const rowsHooks =
  (capacity: number): O['hooks'] =>
  (box) => {
    let active = new Map<string, HTMLElement>();
    const cache = new Map<string, HTMLElement>();
    return {
      render(d: Data) {
        const next = new Map<string, HTMLElement>();
        for (const k of new Set(d.text)) {
          const row =
            active.get(k) ?? cache.get(k) ?? document.createElement('i');
          cache.delete(k);
          row.textContent = k;
          next.set(k, row);
        }
        for (const [k, row] of active)
          if (!next.has(k)) {
            cache.delete(k);
            cache.set(k, row);
            while (cache.size > capacity)
              cache.delete(cache.keys().next().value!);
          }
        active = next;
        box.replaceChildren(...next.values());
        box.dataset.length = String(d.text.length);
      },
      take: () =>
        fromTo(
          [...active.values()],
          { opacity: 0 },
          { opacity: 1, duration: 50, ease: 'linear' }
        ),
      takeout: () =>
        to(box, { opacity: 0, duration: 100, ease: 'linear', fill: 'none' }),
      update: () => ({
        out: () =>
          fromTo(
            box,
            { x: 0 },
            { x: 10, duration: 30, fill: 'none', ease: 'linear' }
          ),
        in: () =>
          fromTo(
            [...active.values()],
            { y: 0 },
            { y: 20, duration: 60, fill: 'none', ease: 'linear' }
          ),
      }),
      actions: { flash: () => set(box, { x: 1 }), nothing: () => undefined },
    };
  };

// A1: taken again with the data it shows, after an off-air detour to other
// rows (XY), then back to the data shown. The take's render is skipped,
// so the walk's first render after the reset is an update on air.
const a1 = [
  upd(5, 'ABC'),
  play(55),
  upd(1005, 'ABCC'),
  upd(2005, 'AABC'),
  upd(3005, 'ABBC'),
  stop(3600),
  upd(4300, 'XY'),
  upd(4400, 'ABBC'),
  play(4600),
  upd(5605, 'ABCCC'),
  upd(6605, 'AABBC'),
  upd(7605, 'ABC'),
];

// A2: the same with new data at the retake.
const a2 = a1.map((a) => (a.timestamp === 4400 ? upd(4400, 'ABBBC') : a));

// ------------------------------------------------------------------------
// The on-air checkpoint implementation's review, round 1, as
// regression tests: a thrown build step drops its unfinished mark (Sol); the
// stage watch's error in the step a rewind entered fails the seek and is
// never a miss (Astra).

describe('a build step that throws drops its unfinished mark (§7)', () => {
  for (const mode of [undefined, 'check'] as const) {
    test(`play at 55, update B at 1005, stop at 2005; seek 600, then B's in() throws at a seek to 1500 (${mode ?? 'export'})`, async () => {
      let armed = false;
      const refs: WeakRef<object>[] = [];
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const g = makeGraphic({
        renderType: 'non-realtime',
        hooks: (box) =>
          ({
            hold: () => undefined,
            update: () => ({
              in: () => {
                if (armed) throw new Error('in failed');
                return fromTo(box, { x: 10 }, { x: 0, duration: 100 });
              },
            }),
          }) as never,
        characteristics: {
          v_tempoCheckpoints: mode,
          v_tempoProbe: (p: TempoProbe) => {
            if (!p.program) return;
            // Every mark the armed seek takes, held weakly.
            const program = p.program;
            const real = program.mark.bind(program);
            program.mark = () => {
              const mark = real();
              if (armed) refs.push(new WeakRef(mark));
              return mark;
            };
          },
        },
      });
      hosts.push(g.host);
      try {
        await g.loaded;
        await g.graphic.setActionsSchedule({
          schedule: [
            at(55, 'playAction'),
            at(1005, 'updateAction', { data: { text: 'B' } }),
            at(2005, 'stopAction'),
          ],
        });
        expect(await g.graphic.goToTime({ timestamp: 600 })).toEqual({
          statusCode: 200,
        });
        armed = true;
        const answer = await g.graphic.goToTime({ timestamp: 1500 });
        expect(answer.statusCode).toBe(500);
        expect(answer.statusMessage).toContain('in failed');
        expect(refs.length).toBeGreaterThan(0);
        for (let i = 0; i < 6; i++) {
          await flush();
          gc();
        }
        // Without the drop in a finally, B's mark stays in the plan's marks.
        expect(refs.filter((r) => r.deref()).length).toBe(0);
      } finally {
        error.mockRestore();
      }
    });
  }
});

describe("the stage watch's error in the step a rewind entered fails the seek (§7)", () => {
  for (const mode of ['watch', 'check'] as const) {
    test(`play at 0, A at 1000, B at 2000 replacing the bound row; a first seek to 2500, where A's in() writes the stage with its kept row out of the page (${mode})`, async () => {
      const host = document.createElement('div');
      document.body.append(host);
      hosts.push(host);
      const entered: NonNullable<TempoProbe['entered']>[] = [];
      const drops: unknown[] = [];
      let writes = 0;
      const descriptor = defineGraphic({
        id: 'stage-watch-rewind',
        name: 'Stage watch in a rewound step',
        stepCount: 1,
        supportsNonRealTime: true,
        schema: gdd.object({ text: gdd.singleLine({ default: 'Hello' }) }),
      });
      const g = createTempoGraphic(host, descriptor, {
        url: 'https://renderer.example/stage-watch-rewind.mjs',
        setup(graphic) {
          const box = document.createElement('div');
          let row = document.createElement('span');
          box.append(row);
          graphic.stage.append(box);
          let group = false;
          return {
            render(data) {
              // B makes the row again: A's kept row leaves the page.
              const next = data.text === 'B';
              if (group !== next) {
                row = document.createElement('span');
                box.replaceChildren(row);
                group = next;
              }
              row.textContent = data.text;
              delete box.dataset.illegal;
            },
            take: () =>
              fromTo(row, { opacity: 0 }, { opacity: 1, duration: 100 }),
            update: (_prev, next) => {
              const target = row;
              return {
                in: () => {
                  // A contract break the watch reports: a hook's write.
                  if (next.text === 'A' && !target.isConnected) {
                    writes++;
                    box.dataset.illegal = 'hook wrote';
                  }
                  return fromTo(
                    target,
                    { opacity: 0 },
                    { opacity: 1, duration: 100 }
                  );
                },
              };
            },
          };
        },
      });
      try {
        expect(
          await g.load({
            renderType: 'non-realtime',
            renderCharacteristics: {
              v_tempoCheckpoints: mode,
              v_tempoProbe: (p: TempoProbe) => {
                if (p.entered) entered.push(p.entered);
                if (p.dropped) drops.push(p.dropped);
              },
            } as never,
          })
        ).toEqual({ statusCode: 200 });
        await g.setActionsSchedule({
          schedule: [
            at(0, 'playAction'),
            at(1000, 'updateAction', { data: { text: 'A' } }),
            at(2000, 'updateAction', { data: { text: 'B' } }),
          ],
        });
        const result = await g.goToTime({ timestamp: 2500 });
        expect(writes).toBe(1);
        expect(result.statusCode).toBe(500);
        // The watch's own message, not a refusal or a miss that wraps it.
        expect(result.statusMessage).toMatch(
          /^tempo: update\(\)\.in\(\) of "stage-watch-rewind" changed the stage \(data-illegal on div\)/
        );
        expect(drops).toEqual([]);
        expect(entered.some((e) => e.how === 'missed')).toBe(false);
      } finally {
        await g.dispose();
      }
    });
  }
});

// ------------------------------------------------------------------------
// The on-air checkpoint implementation's review, round 2, as
// regression tests: a step that throws in the test mode's replays drops its
// unfinished mark, in the rewind's replay (detourFrom's finally) and in the
// build from the load after a miss (Astra, Opus); and the test of a seek
// that threw, then a rewind to a mark before the throw (Fable).

describe("a step that throws in the test mode's replays drops its unfinished mark (§7)", () => {
  // Updates A, B, C; the seek to 1800 makes the test mode's rewind to A's
  // mark after B. B's in() throws in the rewind's replay ('replay'), or, in
  // the build from the load after a miss in that replay ('recovery'): A's
  // in() there binds a value that throws, a miss.
  for (const path of ['replay', 'recovery'] as const) {
    test(`B's in() throws in the ${path === 'replay' ? "rewind's replay" : 'build from the load after a miss'}: the marks it took before B are let go`, async () => {
      let phase: 'forward' | 'replay' | 'recovery' = 'forward';
      let shown = '';
      const refs: WeakRef<object>[] = [];
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const g = makeGraphic({
        renderType: 'non-realtime',
        hooks: (box) =>
          ({
            hold: () => undefined,
            render(data: { text: string }) {
              shown = data.text;
              box.querySelector('span')!.textContent = data.text;
            },
            update: (_prev: unknown, next: { text: string }) => ({
              in: () => {
                if (next.text === 'B' && phase === path) {
                  throw new Error(`B failed in the ${path}`);
                }
                if (
                  path === 'recovery' &&
                  next.text === 'A' &&
                  phase === 'replay'
                ) {
                  return fromTo(
                    box,
                    { opacity: 0 },
                    {
                      opacity: () => {
                        throw new Error('bind missed');
                      },
                      duration: 100,
                    }
                  );
                }
                return fromTo(box, { x: 10 }, { x: 0, duration: 100 });
              },
            }),
          }) as never,
        characteristics: {
          v_tempoCheckpoints: 'check',
          v_tempoProbe: (p: TempoProbe) => {
            const program = p.program;
            if (!program) return;
            const rewind = program.rewind.bind(program);
            program.rewind = (...a: Parameters<typeof rewind>) => {
              phase = 'replay';
              return rewind(...a);
            };
            const truncate = program.truncate.bind(program);
            program.truncate = (...a: Parameters<typeof truncate>) => {
              if (phase === 'replay') phase = 'recovery';
              return truncate(...a);
            };
            const mark = program.mark.bind(program);
            program.mark = () => {
              const m = mark();
              if (phase === path && shown === 'A') refs.push(new WeakRef(m));
              return m;
            };
          },
        },
      });
      hosts.push(g.host);
      try {
        expect(await g.loaded).toEqual({ statusCode: 200 });
        await g.graphic.setActionsSchedule({
          schedule: [
            at(55, 'playAction'),
            ...['A', 'B', 'C'].map((text, i) =>
              at(1005 + 500 * i, 'updateAction', { data: { text } })
            ),
          ],
        });
        const answer = await g.graphic.goToTime({ timestamp: 1800 });
        expect(answer.statusCode).toBe(500);
        expect(answer.statusMessage).toContain(`B failed in the ${path}`);
        expect(refs.length).toBeGreaterThan(0);
        // Without the finally, B's mark, taken in the replay, stays.
        expect(await alive(refs)).toBe(0);
      } finally {
        error.mockRestore();
        await g.graphic.dispose();
      }
    });
  }

  test("updates B to G, seek 600, then B's in() throws on its 4th call in a seek to 4000: of the marks that seek takes, only the one kept before the throw stays", async () => {
    let armed = false;
    let calls = 0;
    const refs: WeakRef<object>[] = [];
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const g = makeGraphic({
      renderType: 'non-realtime',
      hooks: (box) =>
        ({
          hold: () => undefined,
          update: () => ({
            in: () => {
              if (armed && ++calls === 4) throw new Error('in failed');
              return fromTo(box, { x: 10 }, { x: 0, duration: 100 });
            },
          }),
        }) as never,
      characteristics: {
        v_tempoCheckpoints: 'check',
        v_tempoProbe: (p: TempoProbe) => {
          const program = p.program;
          if (!program) return;
          const real = program.mark.bind(program);
          program.mark = () => {
            const mark = real();
            if (armed) refs.push(new WeakRef(mark));
            return mark;
          };
        },
      },
    });
    hosts.push(g.host);
    try {
      expect(await g.loaded).toEqual({ statusCode: 200 });
      await g.graphic.setActionsSchedule({
        schedule: [
          at(55, 'playAction'),
          ...['B', 'C', 'D', 'E', 'F', 'G'].map((text, i) =>
            at(1005 + 500 * i, 'updateAction', { data: { text } })
          ),
          at(5005, 'stopAction'),
        ],
      });
      expect(await g.graphic.goToTime({ timestamp: 600 })).toEqual({
        statusCode: 200,
      });
      armed = true;
      const answer = await g.graphic.goToTime({ timestamp: 4000 });
      expect(answer).toEqual({ statusCode: 500, statusMessage: 'in failed' });
      expect(refs.length).toBe(4);
      // The 4th call is the test mode's replay of C after its rewind to B's
      // mark: B's mark stays. Without detourFrom's finally, the replay's
      // unfinished mark at C stays too.
      expect(await alive(refs)).toBeLessThanOrEqual(1);
    } finally {
      error.mockRestore();
      await g.graphic.dispose();
    }
  });
});

describe('a seek that threw, then a rewind to a mark before it (§7, Tests)', () => {
  // Play, updates U0 to U7 every 500 ms from 1005, stop at 5505. U4's in()
  // (at 3205, after its out()) throws in one seek's build. A rewind-entered
  // build that throws is a drop, which turns the candidates off; a build
  // from the load that throws is a seek that threw.
  const schedule = (): ScheduledAction[] => [
    at(55, 'playAction'),
    ...Array.from({ length: 8 }, (_, i) =>
      at(1005 + 500 * i, 'updateAction', { data: { text: `U${i}` } })
    ),
    at(5505, 'stopAction'),
  ];
  const make = async (
    checkpoints: boolean,
    fault = () => '',
    probe?: (p: TempoProbe) => void,
    planning?: 'whole'
  ) => {
    const entered: { how: string; at: number }[] = [];
    const g = makeGraphic({
      renderType: 'non-realtime',
      hooks: (box) =>
        ({
          hold: () => undefined,
          update: (_p: unknown, next: { text: string }) => ({
            out: () =>
              fromTo(
                box.querySelector('span')!,
                { opacity: 1 },
                { opacity: 0, duration: 200, ease: 'linear' }
              ),
            in: () => {
              if (fault() === next.text) throw new Error('in failed');
              return fromTo(
                box.querySelector('span')!,
                { opacity: 0, x: 20 },
                { opacity: 1, x: 0, duration: 300, ease: 'linear' }
              );
            },
          }),
          ...(checkpoints ? {} : { checkpoints: false }),
        }) as never,
      characteristics: {
        v_tempoPlanning: planning,
        v_tempoProbe: (p: TempoProbe) => {
          if (p.entered) entered.push({ how: p.entered.how, at: p.entered.at });
          probe?.(p);
        },
      },
    });
    hosts.push(g.host);
    expect(await g.loaded).toEqual({ statusCode: 200 });
    await g.graphic.setActionsSchedule({ schedule: schedule() });
    return { g, entered };
  };
  /** The frame at `t` of a fresh graphic with checkpoints off. */
  const reference = async (t: number) => {
    const { g } = await make(false);
    expect(await g.graphic.goToTime({ timestamp: t })).toEqual({
      statusCode: 200,
    });
    const frame = g.styles();
    await g.graphic.dispose();
    g.host.remove();
    return frame;
  };

  test("a whole plan; seek 600 builds from the load; U4's in() throws in a seek to 3600, which builds on; then seeks to 2700 and 1800 rewind to marks the thrown build took before U4, and every frame is the reference's", async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    let armed = false;
    try {
      const { g, entered } = await make(
        true,
        () => (armed ? 'U4' : ''),
        undefined,
        'whole'
      );
      entered.length = 0;
      expect(await g.graphic.goToTime({ timestamp: 600 })).toEqual({
        statusCode: 200,
      });
      expect(entered.map((e) => e.how)).toEqual(['load']);
      armed = true;
      entered.length = 0;
      const failed = await g.graphic.goToTime({ timestamp: 3600 });
      armed = false;
      // A build from the load that throws: no drop, the marks it took stay
      // (§7, "A seek that threw").
      expect(failed).toEqual({ statusCode: 500, statusMessage: 'in failed' });
      expect(entered).toEqual([]);
      for (const t of [2700, 1800]) {
        entered.length = 0;
        expect(await g.graphic.goToTime({ timestamp: t })).toEqual({
          statusCode: 200,
        });
        // Into a mark before U4's in() at 3205 (U2's at 2205, U1's at
        // 1705), over a program that still holds the thrown step's entries.
        expect(entered.map((e) => e.how)).toEqual(['rewind']);
        expect(entered[0]!.at).toBeLessThan(3205);
        expect(g.styles()).toBe(await reference(t));
      }
      // And on past the throw, building on: U4 performed again, its frames
      // the reference's.
      for (const t of [3300, 3600]) {
        expect(await g.graphic.goToTime({ timestamp: t })).toEqual({
          statusCode: 200,
        });
        expect(g.styles()).toBe(await reference(t));
      }
      await g.graphic.dispose();
    } finally {
      error.mockRestore();
    }
  });
});

// Fable, round 1, F3.
describe('forward export with seeks further apart than the updates', () => {
  for (const [n, gap] of [
    [800, 2500],
    [400, 40],
  ] as const) {
    test(`${n} updates, a seek every ${gap} ms: at most one miss, and the steps bounded`, async () => {
      const texts = ['ABC', 'AB', 'ABCD', 'ABD', 'ABCD', 'AC'];
      const schedule = [
        at(0, 'updateAction', { data: { text: 'ABCD' } }),
        at(50, 'playAction'),
      ];
      for (let i = 0; i < n; i++)
        schedule.push(
          at(1000 + i * 500, 'updateAction', {
            data: { text: texts[i % texts.length]! + 'A'.repeat(i % 7) },
          })
        );
      const end = 1000 + n * 500 + 1000;
      const run = async (mode: 'watch' | 'load') => {
        resetCounts();
        const g = await exportOf({ hooks: dropRows }, schedule, mode);
        const t0 = performance.now();
        for (let t = 0; t <= end; t += gap) await g(t);
        return { ms: performance.now() - t0, counts: { ...counts() } };
      };
      const load = await run('load');
      const watch = await run('watch');
      log(
        `F3 n=${n} gap=${gap}: checkpoints off ${Math.round(load.ms)} ms, steps ${load.counts.step}; on-air ${Math.round(watch.ms)} ms, ${JSON.stringify(watch.counts)}`
      );
      expect(watch.counts.miss ?? 0).toBeLessThanOrEqual(1);
      // Each step of the schedule is performed a bounded number of times.
      expect(buildSteps(watch.counts)).toBeLessThanOrEqual(
        3 * buildSteps(load.counts)
      );
    }, 600_000);
  }
});

// Opus, round 1b.
describe('refusals and skipped animations on air', () => {
  const run = async (
    hooks: O['hooks'],
    schedule: ScheduledAction[],
    orders: number[][]
  ) => {
    for (const order of orders)
      await compare({ hooks, loop: true }, schedule, order);
  };
  test('a render that refuses some data on air', async () => {
    const hooks: O['hooks'] = (box) => ({
      render(data: Data) {
        if (data.text === 'ZZ') throw new UnsupportedError('no ZZ');
        (box.firstElementChild as HTMLElement).textContent = data.text;
      },
    });
    const schedule = [
      at(50, 'playAction'),
      at(1000, 'updateAction', { data: { text: 'A' } }),
      at(2000, 'updateAction', { data: { text: 'ZZ' } }),
      at(3000, 'updateAction', { data: { text: 'B' } }),
      at(4000, 'updateAction', { data: { text: 'ZZ' } }),
      at(5000, 'updateAction', { data: { text: 'C' } }),
    ];
    // The refused updates answer an error live too; their frames compare.
    const orders = [
      [5500, 2500, 1500, 4500, 3500],
      [4500, 2100, 2300, 2050],
      [2300],
      [4300],
      [5800, 4300, 2300],
    ];
    for (const order of orders) {
      resetCounts();
      const g = await exportOf({ hooks, loop: true }, schedule, 'watch');
      for (const t of order) {
        const r = await g.nrt.graphic.goToTime({ timestamp: t });
        const ref = await exportOf({ hooks, loop: true }, schedule, 'load');
        const rr = await ref.nrt.graphic.goToTime({ timestamp: t });
        expect(JSON.stringify(r) + g.nrt.styles(), `${order} @${t}`).toBe(
          JSON.stringify(rr) + ref.nrt.styles()
        );
      }
    }
  });
  test('updates with skipAnimation and actions in between', async () => {
    const schedule = [
      at(50, 'playAction'),
      at(1000, 'updateAction', { data: { text: 'A' }, skipAnimation: true }),
      at(1100, 'customAction', { id: 'flash', payload: null }),
      at(2000, 'updateAction', { data: { text: 'B' } }),
      at(2100, 'updateAction', { data: { text: 'C' } }),
      at(2150, 'updateAction', { data: { text: 'D' }, skipAnimation: true }),
      at(3000, 'updateAction', { data: { text: 'E' } }),
    ];
    const ts = [1050, 1150, 2050, 2120, 2160, 2190, 2300, 3100, 3600];
    await run(undefined, schedule, [
      ts,
      [...ts].reverse(),
      [3600, 2120, 2300, 2160],
      [2190],
      [2120, 3100, 1150],
    ]);
  });
});

// Fable, round 2, P2.
describe('forward export when no mark is usable', () => {
  for (const [name, hooks, texts] of [
    ['targets that are not nodes', objectsP2, ['ABC', 'ABCC', 'ABCCC']],
    [
      'rows put back from a cache',
      foreverP2,
      ['ABC', 'AB', 'ABCD', 'ABD', 'ABCD', 'AC'],
    ],
  ] as const) {
    for (const [n, gap] of [
      [200, 2500],
      [800, 2500],
      [400, 40],
    ] as const) {
      test(`${name}: ${n} updates, a seek every ${gap} ms: the steps bounded`, async () => {
        const schedule = [
          at(0, 'updateAction', { data: { text: 'ABCD' } }),
          at(50, 'playAction'),
        ];
        for (let i = 0; i < n; i++)
          schedule.push(
            at(1000 + i * 500, 'updateAction', {
              data: { text: texts[i % texts.length]! + 'A'.repeat(i % 7) },
            })
          );
        const end = 1000 + n * 500 + 1000;
        const run = async (mode: 'watch' | 'load') => {
          resetCounts();
          const g = await exportOf({ hooks }, schedule, mode);
          const t0 = performance.now();
          for (let t = 0; t <= end; t += gap) await g(t);
          return { ms: performance.now() - t0, counts: { ...counts() } };
        };
        const load = await run('load');
        const watch = await run('watch');
        log(
          `Fable r2 P2 ${name} n=${n} gap=${gap}: checkpoints off ${Math.round(load.ms)} ms, steps ${load.counts.step}; on-air ${Math.round(watch.ms)} ms, ${JSON.stringify(watch.counts)}`
        );
        expect(watch.counts.miss ?? 0).toBeLessThanOrEqual(1);
        expect(buildSteps(watch.counts)).toBeLessThanOrEqual(
          3 * buildSteps(load.counts)
        );
      }, 900_000);
    }
  }
});

// Round 2, finding 3.
describe('a refusal in the rewound step over a row the rewound page lacks', () => {
  /**
   * Keyed rows the take fades in; a row whose key goes is dropped, and made
   * again when it comes back. in() refuses ABC unless row B, found in the
   * page at its call, shows at least half its opacity.
   */
  const hooks: O['hooks'] = (box) => {
    const rows = new Map<string, HTMLElement>();
    const keys = (d: Data) => [...new Set(d.text)].sort();
    return {
      render(data: Data) {
        const ks = keys(data);
        for (const [key, el] of rows)
          if (!ks.includes(key)) {
            el.remove();
            rows.delete(key);
          }
        for (const key of ks)
          if (!rows.has(key)) {
            const el = document.createElement('i');
            el.dataset.k = key;
            el.textContent = key;
            rows.set(key, el);
          }
        box.replaceChildren(...ks.map((key) => rows.get(key)!));
      },
      take: (_s: number, data: Data) =>
        fromTo(
          keys(data).map((k) => rows.get(k)!),
          { opacity: 0 },
          { opacity: 1, duration: 100, ease: 'linear' }
        ),
      update: (_prev: Data, next: Data) => ({
        out: () =>
          fromTo(
            box,
            { y: 0 },
            { y: -10, duration: 100, ease: 'linear', fill: 'none' }
          ),
        in: () => {
          const b = box.querySelector('[data-k=B]') as HTMLElement | null;
          if (next.text === 'ABC' && (!b || Number(b.style.opacity || 0) < 0.5))
            throw new UnsupportedError('row B is not shown');
          return fromTo(
            box,
            { y: 10 },
            { y: 0, duration: 100, ease: 'linear', fill: 'backwards' }
          );
        },
      }),
    };
  };
  const schedule = [
    at(10, 'updateAction', { data: { text: 'AB' } }),
    at(50, 'playAction'),
    at(1001, 'updateAction', { data: { text: 'ABC' } }),
    at(2001, 'updateAction', { data: { text: 'A' } }),
    at(3001, 'updateAction', { data: { text: 'AB' } }),
  ];
  test("seeks 3500, 1500: a miss (refused), not a drop; the frame the build's from the load", async () => {
    const r = await compare({ hooks }, schedule, [3500, 1500]);
    log('r2 finding 3', JSON.stringify(r.counts), JSON.stringify(r.entered));
    expect(r.counts.missRefused ?? 0).toBe(1);
  });
});

// ------------------------------------------------ the moot's probes (r3)
//
// Round 3's probes, as regression tests.

// Fable, round 3, P1 (finding 1).
describe('load data with other rows than the on-air data', () => {
  for (const [name, seeks] of [
    ['a first seek at 5500, then back', [5500, 3500, 2500, 4500, 1500]],
    [
      'forward every 500 ms',
      Array.from({ length: 20 }, (_, i) => 500 + i * 500),
    ],
    ['a render-farm chunk: first seek 8500, then on', [8500, 8700, 9500, 9900]],
  ] as [string, number[]][]) {
    for (const bindRows of [true, false]) {
      test(`${name}, rows bound by the take: ${bindRows}: no miss; a first seek on air is a rewind`, async () => {
        const r = await compare(
          { hooks: keyedRowsR3({ bindRows }) },
          r3Schedule,
          seeks
        );
        log(
          `r3 P1 ${name} bindRows=${bindRows}`,
          JSON.stringify(r.counts),
          JSON.stringify(r.entered)
        );
        expect(r.counts.miss ?? 0).toBe(0);
        expect(r.counts.rewind ?? 0).toBeGreaterThan(0);
        if (seeks[0]! > 1005) expect(r.entered[0]!.how).toBe('rewind');
      });
    }
  }
  test('the test mode, forward to 9900, names nothing', async () => {
    await compare(
      { hooks: keyedRowsR3() },
      r3Schedule,
      [2500, 5500, 9900],
      'check'
    );
  });
  // Round 4: only a checking render rendered it, and the marks went.
  test('off-air data replaced before the take: the walk renders it at its own time, no checking render, the first seek and the seeks back rewind, no miss', async () => {
    const schedule = [
      at(3, 'updateAction', { data: { text: 'XY' } }),
      ...r3Schedule,
    ];
    const r = await compare(
      { hooks: keyedRowsR3() },
      schedule,
      [5500, 3500, 2500]
    );
    log(
      'r3 P1 checking renders only',
      JSON.stringify(r.counts),
      JSON.stringify(r.entered)
    );
    expect(r.counts.miss ?? 0).toBe(0);
    expect(r.counts.checkTaint ?? 0).toBe(0);
    // The walk rendered XY at its own time (3 ms), off air.
    expect(r.counts['walk:3:update'] ?? 0).toBeGreaterThan(0);
    expect(r.entered.every((e) => e.how === 'rewind')).toBe(true);
  });
});

// Fable, round 3, P2 (finding 2).
describe('a bind that throws in the rewound step', () => {
  for (const fn of [false, true]) {
    test(`seeks 4500, 2250, a function value: ${fn}: a miss (${fn ? 'refused: the bind threw' : 'at the place check'}), no drop, the frames the build's from the load`, async () => {
      const r = await compare(
        { hooks: bindReadsParent(fn) },
        p2Schedule,
        [4500, 2250]
      );
      log(
        `r3 P2 fn=${fn}`,
        JSON.stringify(r.counts),
        JSON.stringify(r.entered)
      );
      expect(r.counts.miss ?? 0).toBe(1);
      expect(r.counts[fn ? 'missRefused' : 'missAt'] ?? 0).toBe(1);
      const miss = r.entered.find((e) => e.how === 'missed')!;
      // finding 10: the candidate's time, not the time sought
      expect(miss.at).toBe(2101);
    });
    test(`live equals export, a function value: ${fn}`, async () => {
      await liveEqualsExport(actionsOfSchedule(p2Schedule), 4620, {
        hooks: bindReadsParent(fn),
      });
    });
  }
  test('the test mode, forward to 4500, names nothing', async () => {
    const g = await exportOf(
      { hooks: bindReadsParent(true) },
      p2Schedule,
      'check'
    );
    for (const t of [500, 1500, 2500, 3120, 3500, 4500]) {
      expect(await g.nrt.graphic.goToTime({ timestamp: t }), `${t}`).toEqual({
        statusCode: 200,
      });
    }
  });
});

// Opus, round 3 (finding 2).
describe('a refused or throwing whileOnAir bind in the rewound step is a miss', () => {
  /**
   * Keyed rows the take fades in, dropped when their key goes and made
   * again when it comes back (finding 3's graphic of round 2). The loop
   * finds row B in the page at its call (as the contract allows) and binds
   * it with a function value that refuses, or throws, for ABC unless the
   * row shows the take's opacity.
   */
  const hooks =
    (how: 'refuses' | 'throws'): O['hooks'] =>
    (box) => {
      const rows = new Map<string, HTMLElement>();
      const keys = (d: Data) => [...new Set(d.text)].sort();
      return {
        render(data: Data) {
          const ks = keys(data);
          for (const [key, el] of rows)
            if (!ks.includes(key)) {
              el.remove();
              rows.delete(key);
            }
          for (const key of ks)
            if (!rows.has(key)) {
              const el = document.createElement('i');
              el.dataset.k = key;
              el.textContent = key;
              rows.set(key, el);
            }
          box.replaceChildren(...ks.map((key) => rows.get(key)!));
        },
        take: (_s: number, data: Data) =>
          fromTo(
            keys(data).map((k) => rows.get(k)!),
            { opacity: 0 },
            { opacity: 1, duration: 100, ease: 'linear' }
          ),
        update: () => ({
          out: () =>
            fromTo(
              box,
              { y: 0 },
              { y: -10, duration: 100, ease: 'linear', fill: 'none' }
            ),
          in: () =>
            fromTo(
              box,
              { y: 10 },
              { y: 0, duration: 100, ease: 'linear', fill: 'backwards' }
            ),
        }),
        whileOnAir: (data: Data) => {
          const b = box.querySelector('[data-k=B]') as HTMLElement | null;
          if (data.text !== 'ABC' || !b)
            return to(box, {
              scale: 1.1,
              duration: 200,
              iterations: Infinity,
              ease: 'linear',
            });
          return to(b, {
            scale: ((el: HTMLElement) => {
              if (Number(el.style.opacity || 0) < 0.5) {
                if (how === 'refuses')
                  throw new UnsupportedError('row B is not shown');
                throw new TypeError('row B is not shown');
              }
              return 1.1;
            }) as never,
            duration: 200,
            iterations: Infinity,
            ease: 'linear',
          });
        },
      };
    };
  const schedule = [
    at(10, 'updateAction', { data: { text: 'AB' } }),
    at(50, 'playAction'),
    at(1001, 'updateAction', { data: { text: 'ABC' } }),
    at(2001, 'updateAction', { data: { text: 'A' } }),
    at(3001, 'updateAction', { data: { text: 'AB' } }),
  ];
  for (const how of ['refuses', 'throws'] as const) {
    test(`seeks 3500, 1500, the loop's bind ${how}: a miss (refused), no drop; the frames the build's from the load`, async () => {
      const r = await compare({ hooks: hooks(how) }, schedule, [3500, 1500]);
      log(
        `r3 loop bind ${how}`,
        JSON.stringify(r.counts),
        JSON.stringify(r.entered)
      );
      expect(r.counts.missRefused ?? 0).toBe(1);
    });
  }
});

// Fable, round 4, P4 (finding 1).
describe('forward export over periods that end with a stop', () => {
  const texts = ['ABC', 'ABCC', 'AABC', 'ABBC', 'ABCCC', 'AABBC'];
  const scheduleOf = (periods: number, updates: number, sameData: boolean) => {
    const s: ScheduledAction[] = [];
    let t = 5;
    for (let p = 0; p < periods; p++) {
      if (!sameData || p === 0)
        s.push(
          at(t, 'updateAction', {
            data: { text: sameData ? 'ABC' : `ABC${'C'.repeat(p + 6)}` },
          })
        );
      t += 50;
      s.push(at(t, 'playAction'));
      for (let i = 0; i < updates; i++) {
        t += 1000;
        s.push(
          at(t, 'updateAction', {
            data: { text: texts[(i + 1) % texts.length] },
          })
        );
      }
      if (sameData) {
        t += 1000;
        s.push(at(t, 'updateAction', { data: { text: 'ABC' } }));
      }
      t += 3000;
      s.push(at(t, 'stopAction'));
      t += 2000;
    }
    return { s, end: t };
  };
  for (const [periods, updates, sameData, every] of [
    [1, 200, false, 2500],
    [1, 200, false, 500],
    [4, 50, false, 2500],
    [4, 50, false, 500],
    [4, 50, true, 2500],
    [4, 50, true, 500],
  ] as [number, number, boolean, number][]) {
    test(`${periods} periods of ${updates} updates, a seek every ${every} ms, taken again with ${sameData ? 'the data shown' : 'new data'}`, async () => {
      const { s, end } = scheduleOf(periods, updates, sameData);
      const seeks = Array.from(
        { length: Math.floor(end / every) },
        (_, i) => every + i * every
      );
      const off = await runSeeks(keyedRowsR3(), s, seeks, 'load');
      const on = await runSeeks(keyedRowsR3(), s, seeks);
      log(
        `r4 P4 periods=${periods} updates=${updates} every=${every} same=${sameData}: steps on ${on.counts.step} off ${off.counts.step} (${(on.counts.step! / off.counts.step!).toFixed(2)}x), ${on.ms} ms on, ${off.ms} ms off`,
        JSON.stringify(on.counts)
      );
      expect(on.frames).toEqual(off.frames);
      expect(on.counts.miss ?? 0).toBe(0);
      expect(buildSteps(on.counts)).toBeLessThanOrEqual(buildSteps(off.counts));
    });
  }
});

// Fable, round 4, P5 (finding 1).
describe('forward export, taken again with the data it shows', () => {
  const texts = ['ABC', 'ABCC', 'AABC', 'ABBC', 'ABCCC', 'AABBC'];
  const scheduleOf = (periods: number, updates: number) => {
    const s: ScheduledAction[] = [
      at(5, 'updateAction', { data: { text: 'ABC' } }),
    ];
    let t = 55;
    let n = 0;
    for (let p = 0; p < periods; p++) {
      s.push(at(t, 'playAction'));
      for (let i = 0; i < updates; i++) {
        t += 1000;
        s.push(
          at(t, 'updateAction', { data: { text: texts[++n % texts.length] } })
        );
      }
      t += 3000;
      s.push(at(t, 'stopAction'));
      t += 2000;
    }
    return { s, end: t };
  };
  for (const [periods, updates] of [
    [4, 48],
    [8, 24],
    [16, 12],
    [32, 6],
    [24, 100],
  ] as [number, number][]) {
    test(`${periods} periods of ${updates} updates, a seek every 500 ms`, async () => {
      const { s, end } = scheduleOf(periods, updates);
      const seeks = Array.from(
        { length: Math.floor(end / 500) },
        (_, i) => 500 + i * 500
      );
      const off = await runSeeks(keyedRowsR3(), s, seeks, 'load');
      const on = await runSeeks(keyedRowsR3(), s, seeks);
      const so = on.entered.filter((e) => e.how !== 'rewind');
      log(
        `r4 P5 periods=${periods} updates=${updates}: steps on ${on.counts.step} off ${off.counts.step} (${(on.counts.step! / off.counts.step!).toFixed(2)}x), ${on.ms} ms on, ${off.ms} ms off, rewinds ${on.counts.rewind ?? 0}, miss ${on.counts.miss ?? 0}, start-overs ${so.length}`,
        JSON.stringify(on.counts)
      );
      expect(on.frames).toEqual(off.frames);
      expect(on.counts.miss ?? 0).toBe(0);
      expect(buildSteps(on.counts)).toBeLessThanOrEqual(buildSteps(off.counts));
    }, 120_000);
  }
});

// Fable, round 4, item 7.
describe('the stage alone bound, and a read before a miss', () => {
  test('only the stage bound: a throw in the rewound step with it in place is a drop, not a miss', async () => {
    // in() throws after a rewind (a contract break: a counter no render
    // rebuilds); the stage is the only bound target, at its place ''.
    const hooks: O['hooks'] = (box, g) => {
      let calls = 0;
      return {
        render(d: Data) {
          box.textContent = d.text;
        },
        take: () =>
          fromTo(
            g.stage,
            { opacity: 0 },
            { opacity: 1, duration: 100, ease: 'linear' }
          ),
        update: () => ({
          out: () =>
            fromTo(
              g.stage,
              { y: 0 },
              { y: -10, duration: 100, ease: 'linear', fill: 'none' }
            ),
          in: () => {
            if (++calls > 3) throw new UnsupportedError('in() called again');
            return fromTo(
              g.stage,
              { y: 10 },
              { y: 0, duration: 100, ease: 'linear' }
            );
          },
        }),
      };
    };
    const schedule = [
      at(5, 'updateAction', { data: { text: 'A' } }),
      at(55, 'playAction'),
      at(1005, 'updateAction', { data: { text: 'B' } }),
      at(2005, 'updateAction', { data: { text: 'C' } }),
      at(3005, 'updateAction', { data: { text: 'D' } }),
    ];
    resetCounts();
    const drops: unknown[] = [];
    const entered: NonNullable<TempoProbe['entered']>[] = [];
    const g = await exportOf({ hooks }, schedule, undefined, drops, entered);
    await g(3500);
    await g(1500);
    log(
      'r4 item 7 stage only',
      JSON.stringify(counts()),
      JSON.stringify(entered),
      drops.length
    );
    expect(counts().miss ?? 0).toBe(0);
    expect(drops.length).toBe(1);
  });
  test('a read of the plan in the rewound step, then a miss: the read wins, a drop, no ReadError out of the seek', async () => {
    // Keyed rows the take binds, dropped when their key goes: the mark at
    // 1105 is usable (C still in the page), C is dropped at 2105, so a
    // rewind to 1105 from after it makes C again and misses at the place
    // check. in() reads the plan when called again for the same update (a
    // break: it depends on more than the data), so the rewound step reads
    // the plan before the miss.
    const hooks: O['hooks'] = (box, g) => {
      const base = keyedRowsR3()!(box, g);
      const seen = new Set<string>();
      return {
        ...base,
        update: (prev: Data, next: Data) => ({
          out: () =>
            fromTo(
              box,
              { y: 0 },
              { y: -10, duration: 100, ease: 'linear', fill: 'none' }
            ),
          in: () => {
            const key = `${prev.text}>${next.text}`;
            if (seen.has(key))
              (g as unknown as { planned(o: object): unknown }).planned({});
            seen.add(key);
            return fromTo(
              box,
              { y: 10 },
              { y: 0, duration: 100, ease: 'linear', fill: 'backwards' }
            );
          },
        }),
      };
    };
    const schedule = [
      at(5, 'updateAction', { data: { text: 'ABC' } }),
      at(55, 'playAction'),
      at(1105, 'updateAction', { data: { text: 'ABCC' } }),
      at(2105, 'updateAction', { data: { text: 'AB' } }),
    ];
    resetCounts();
    const drops: unknown[] = [];
    const entered: NonNullable<TempoProbe['entered']>[] = [];
    const g = await exportOf({ hooks }, schedule, undefined, drops, entered);
    const a = await g(2500);
    const b = await g(1500);
    log(
      'r4 item 7 read then miss',
      JSON.stringify(counts()),
      JSON.stringify(entered),
      drops.length,
      String((drops[0] as { error?: Error })?.error ?? drops[0]).slice(0, 120)
    );
    expect([a, b]).toEqual(await fromLoad(hooks, schedule, [2500, 1500]));
    expect(entered.slice(0, 2).map((e) => e.how)).toEqual(['rewind', 'missed']);
    expect(drops.length).toBe(1);
  });
});

// Round 5, finding 1.
describe('a miss into an earlier period', () => {
  // Keyed rows the take binds, dropped when their key goes. Taken again
  // with the data it shows, so the first period's marks are kept across
  // the reset; the second period drops C at its first update and keeps it
  // out, so its marks are not usable. A seek in the second period rewinds
  // into the first period's last mark from a page without row C, and the
  // rewound render makes C again: a miss at the place check, across the
  // reset. The start-over it causes enters the first period's candidate
  // (ABC set off air at 5), so the miss is free.
  const schedule = [
    at(5, 'updateAction', { data: { text: 'ABC' } }),
    at(55, 'playAction'),
    at(1105, 'updateAction', { data: { text: 'ABCC' } }),
    at(2105, 'updateAction', { data: { text: 'ABC' } }),
    at(3105, 'stopAction'),
    at(4205, 'playAction'),
    at(5305, 'updateAction', { data: { text: 'AB' } }),
    at(6305, 'updateAction', { data: { text: 'ABB' } }),
  ];
  test('a free miss, the on-air candidates stay on, a later seek back rewinds', async () => {
    const seeks = [6800, 2700, 1700, 6900, 2600];
    const c = await compare({ hooks: keyedRowsR3() }, schedule, seeks);
    log(
      'r5 crossed miss',
      JSON.stringify(c.counts),
      c.entered.map((e) => `${e.how}@${e.at}`).join(',')
    );
    expect(c.counts.missFree).toBeGreaterThan(0);
    expect(c.counts.miss).toBe(c.counts.missFree);
    const afterMiss = c.entered.slice(
      c.entered.findIndex((e) => e.how === 'missed') + 1
    );
    expect(afterMiss.some((e) => e.how === 'rewind')).toBe(true);
  });
  test('the test mode, forward, names nothing', async () => {
    await compare(
      { hooks: keyedRowsR3() },
      schedule,
      [2700, 6800, 7900],
      'check'
    );
  });
});

// ------------------------------------------------------------------------
// Astra's round 5 probes, as regression tests. Per-event step counts are on for
// this file.

// Astra, round 5.
test('live equals export over resets, retakes, later-period channels, delayed captures and loop controls', async () => {
  await liveEqualsExport(
    [
      [1, (g) => g.playAction({})],
      [101, (g) => g.updateAction({ data: { text: 'AA' } })],
      [301, (g) => g.customAction({ id: 'flash', payload: null })],
      [451, (g) => g.stopAction({})],
      [601, (g) => g.playAction({})],
      [701, (g) => g.updateAction({ data: { text: 'BBBB' } })],
      [901, (g) => g.customAction({ id: 'flash', payload: null })],
      [1051, (g) => g.updateAction({ data: { text: 'CCC', mode: 'b' } })],
      [1251, (g) => g.updateAction({ data: { text: 'DDDDD' } })],
      [1451, (g) => g.stopAction({})],
    ],
    1600,
    { hooks: crossHooks }
  );
}, 120000);

for (const capacity of [0, 1, 3])
  for (const corrections of [false, true]) {
    // Astra, round 5.
    test(`repeated misses across resets: cache ${capacity}, corrections ${corrections}`, async () => {
      const schedule: ScheduledAction[] = [];
      const seeks: number[] = [];
      for (let p = 0; p < 18; p++) {
        const t = p * 1400;
        if (p === 0 || corrections) {
          schedule.push(
            at(t + 1, 'updateAction', { data: { text: 'ABC' + 'C'.repeat(p) } })
          );
          if (corrections)
            schedule.push(
              at(t + 2, 'updateAction', {
                data: { text: 'ABC' + 'B'.repeat(p) },
              })
            );
        }
        schedule.push(at(t + 50, 'playAction'));
        schedule.push(
          at(t + 160, 'updateAction', { data: { text: p % 2 ? 'AB' : 'ABCC' } })
        );
        schedule.push(
          at(t + 340, 'updateAction', { data: { text: p % 2 ? 'ABB' : 'ABC' } })
        );
        schedule.push(at(t + 550, 'stopAction'));
        for (const d of [100, 200, 400, 580, 700, 1100]) seeks.push(t + d);
      }
      const off = await runSeeks(rowsHooks(capacity), schedule, seeks, 'load');
      const on = await runSeeks(rowsHooks(capacity), schedule, seeks);
      expect(on.frames).toEqual(off.frames);
      expect(buildSteps(on.counts)).toBeLessThanOrEqual(
        5 * buildSteps(off.counts)
      );
      for (const [event, n] of Object.entries(on.counts))
        if (event.startsWith('event:')) expect(n, event).toBeLessThanOrEqual(5);
      log(
        'astra r5 miss-bound',
        JSON.stringify({
          capacity,
          corrections,
          on: { ...on.counts },
          off: { step: off.counts.step },
        })
      );
      await compare(
        { hooks: rowsHooks(capacity) },
        schedule,
        [24800, 800, 2300, 15000, 1200, 25000]
      );
      let replayed = 0;
      let charged = 0;
      const checked = await exportOf(
        {
          hooks: rowsHooks(capacity),
          characteristics: {
            v_tempoProbe: (m: TempoProbe) => {
              if (m.testMode) {
                replayed = m.testMode.replayed;
                charged = m.testMode.charged;
              }
            },
          },
        },
        schedule,
        'check'
      );
      resetCounts();
      const frames = [];
      for (const t of seeks) frames.push(await checked(t));
      expect(frames).toEqual(off.frames);
      // The steps its builds performed forward: every build step, less the
      // steps its rewinds replayed.
      const built = counts().step - replayed;
      // Budget is relative to the test mode's own forward builds. Planning
      // stretches make check mode re-enter from the load; that is not replay.
      // What the budget charged (each rewind whole before it runs) bounds the
      // steps the rewinds performed (Astra, round 5, finding 7).
      expect(replayed).toBeLessThanOrEqual(charged);
      expect(charged).toBeLessThanOrEqual(3 * built + schedule.length * 5);
      log(
        'astra r5 check-budget',
        JSON.stringify({
          capacity,
          corrections,
          built,
          charged,
          replayed,
          steps: counts().step,
          skipped: counts().skipped,
        })
      );
    }, 120000);
  }

// ------------------------------------------------------------------------
// Opus's round 5 probes, as regression tests.

// Opus, round 5, A.
describe('across a reset, after a detour off air', () => {
  for (const [name, schedule] of [
    ['A1 data shown', a1],
    ['A2 new data', a2],
  ] as const) {
    for (const bindRows of [true, false]) {
      for (const [sname, seeks] of [
        [
          'first 7700 then back',
          [7700, 2500, 6000, 1500, 7100, 4500, 4650, 3700, 3900],
        ],
        ['forward 250', Array.from({ length: 33 }, (_, i) => 100 + i * 250)],
        ['chunk 5000..', [5000, 5200, 6900, 7900]],
      ] as [string, number[]][]) {
        test(`${name} bindRows=${bindRows} ${sname}`, async () => {
          const r = await compare(
            { hooks: keyedRowsR3({ bindRows }) },
            [...schedule],
            seeks
          );
          log(
            `A ${name} bindRows=${bindRows} ${sname}`,
            JSON.stringify(r.counts),
            JSON.stringify(r.entered)
          );
        });
      }
      test(`${name} bindRows=${bindRows} check mode`, async () => {
        const r = await compare(
          { hooks: keyedRowsR3({ bindRows }) },
          [...schedule],
          [2500, 7900, 4500, 7700],
          'check'
        );
        log(`A ${name} bindRows=${bindRows} check`, JSON.stringify(r.counts));
      });
    }
  }
});

// Issue 1, item 114.
describe("a seek back rebuilds an update's loop without calling its update() or out() again", () => {
  /**
   * out() keeps what it read in a closure for the next whileOnAir(); the
   * loop writes that, and the data it is called with, to the box.
   */
  const hooks =
    (calls: string[]): O['hooks'] =>
    (box) => {
      let fromOut = 'none';
      return {
        update: (_prev: Data, next: Data) => {
          calls.push(`update ${next.text}`);
          return {
            out: () => {
              calls.push(`out ${next.text}`);
              fromOut = next.text;
              return fromTo(
                box,
                { y: 0 },
                { y: -10, duration: 100, ease: 'linear', fill: 'none' }
              );
            },
            in: () => {
              calls.push(`in ${next.text}`);
              return fromTo(
                box,
                { y: 10 },
                { y: 0, duration: 100, ease: 'linear', fill: 'backwards' }
              );
            },
          };
        },
        whileOnAir: (data: Data) => {
          calls.push(`whileOnAir ${data.text}`);
          return set(box, {
            'attr:data-from-out': fromOut,
            'attr:data-from-data': data.text,
          });
        },
      };
    };
  const schedule = [
    at(10, 'updateAction', { data: { text: 'A' } }),
    play(50),
    upd(1001, 'B'),
    upd(2001, 'C'),
  ];

  test('seeks 2500, 1500: the loop over B gets the closure C left, and the data B', async () => {
    const calls: string[] = [];
    const entered: NonNullable<TempoProbe['entered']>[] = [];
    const seek = await exportOf(
      { hooks: hooks(calls) },
      schedule,
      undefined,
      [],
      entered
    );
    const loopAttrs = (styles: string) =>
      /data-from-data=(\w+) data-from-out=(\w+)/.exec(styles)?.slice(1);
    expect(loopAttrs(await seek(2500))).toEqual(['C', 'C']);
    entered.length = 0;
    calls.length = 0;
    const back = loopAttrs(await seek(1500));
    // A rewind to B's mark, not a build from the load.
    expect(entered.map((e) => e.how)).toEqual(['rewind']);
    expect(calls).toEqual(['whileOnAir B', 'in B']);
    expect(back).toEqual(['B', 'C']);
  });

  test('with checkpoints off, the seek back builds from the load and calls them again', async () => {
    const calls: string[] = [];
    const seek = await exportOf({ hooks: hooks(calls) }, schedule, 'load');
    const loopAttrs = (styles: string) =>
      /data-from-data=(\w+) data-from-out=(\w+)/.exec(styles)?.slice(1);
    expect(loopAttrs(await seek(2500))).toEqual(['C', 'C']);
    calls.length = 0;
    const back = loopAttrs(await seek(1500));
    expect(calls).toEqual(
      expect.arrayContaining(['update B', 'out B', 'whileOnAir B', 'in B'])
    );
    expect(back).toEqual(['B', 'B']);
  });
});
