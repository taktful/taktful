// Item 150: an update that keeps the whileOnAir() loop, whose render()
// takes every element the loop animates out of the page, leaves the loop
// animating elements no one sees. In export's test mode ('check', and
// 'watch', which a non-real-time mount() sets) a seek to T fails when an
// update before T kept the loop, none of its elements is in the page, and at
// T the loop has a contribution on one of them. No value is compared.
// Outside the test mode, and live, nothing is reported.
import type { Program } from '@taktful/tempo';
import {
  absent,
  at as shift,
  fromTo,
  loop,
  par,
  reverse,
  set,
  to,
  warp,
  type Animation,
} from '@taktful/tempo';
import { describe, expect, test, vi } from 'vitest';
import { hosts, makeGraphic } from './support/harness.ts';
import {
  at,
  type Data,
  liveOf,
  type O,
  play,
  stop,
  upd,
} from './support/probes.ts';

vi.setConfig({ testTimeout: 300_000 });

type Mode = 'check' | 'watch' | undefined;
const MODES = ['check', 'watch', undefined] as const;
const TEST_MODES = ['check', 'watch'] as const;
type Entry = ReturnType<typeof at>;

const linear = { ease: 'linear', fill: 'none' } as const;
/** The span's opacity, 0 to 1, with no fill. */
const fade = (span: Element, vars: Record<string, unknown> = {}) =>
  fromTo(span, { opacity: 0 }, {
    opacity: 1,
    duration: 400,
    ...linear,
    ...vars,
  } as never);
/** An endless pulse of 400 ms. */
const pulse = (span: Element) => fade(span, { iterations: Infinity });

/** A render that puts a new span in the box for every new text. */
const replaceSpan = (box: HTMLDivElement, data: Data) => {
  const span = document.createElement('span');
  span.textContent = data.text;
  box.replaceChildren(span);
};

/**
 * A graphic whose loop (`loopOf`, over the box's span) every update keeps
 * and whose render replaces the span; a takeout of 100 ms.
 */
const kept =
  (
    loopOf: (span: Element, box: HTMLDivElement) => Animation,
    extra: Partial<ReturnType<NonNullable<O['hooks']>>> = {}
  ): O['hooks'] =>
  (box) => ({
    render: (data: Data) => replaceSpan(box, data),
    whileOnAir: () => loopOf(box.firstElementChild!, box),
    update: () => ({ whileOnAir: 'keep' as const }),
    takeout: () => to(box, { opacity: 0, duration: 100 }),
    ...extra,
  });

const at610: Entry[] = [play(10), upd(610, 'B')];

/** Each seek's status code, in order, on one graphic for export. */
async function seeks(
  hooks: O['hooks'],
  mode: Mode,
  times: number[],
  entries: Entry[] = at610,
  more: Record<string, unknown> = {}
) {
  const nrt = makeGraphic({
    hooks,
    renderType: 'non-realtime',
    characteristics: { ...(mode ? { v_tempoCheckpoints: mode } : {}), ...more },
  });
  hosts.push(nrt.host);
  expect(await nrt.loaded).toEqual({ statusCode: 200 });
  await nrt.graphic.setActionsSchedule({ schedule: entries });
  const answers: { statusCode: number; statusMessage?: string }[] = [];
  for (const timestamp of times) {
    answers.push(
      (await nrt.graphic.goToTime({ timestamp })) as {
        statusCode: number;
        statusMessage?: string;
      }
    );
  }
  return answers;
}

/**
 * `[time, status]` pairs, sought in the order given and again in the
 * reverse order, on a fresh graphic each time: in the test mode each time
 * answers as listed, and outside it every one answers 200.
 */
async function expectSeeks(
  hooks: O['hooks'],
  list: [number, number][],
  entries: Entry[] = at610
) {
  const times = list.map(([t]) => t);
  for (const mode of MODES) {
    const want = list.map(([, code]) => (mode ? code : 200));
    for (const order of ['given', 'reversed'] as const) {
      const ts = order === 'given' ? times : [...times].reverse();
      const w = order === 'given' ? want : [...want].reverse();
      const got = (await seeks(hooks, mode, ts, entries)).map(
        (a) => a.statusCode
      );
      expect(
        ts.map((t, i) => [t, got[i]]),
        `${mode ?? 'outside the test mode'}, ${order}`
      ).toEqual(ts.map((t, i) => [t, w[i]]));
    }
  }
}

const message = (T: number, u: number, list = 'span') =>
  `tempo: at ${T} ms the whileOnAir() loop of "tempo-test" is animating ${list}, and none of the elements it animates is in the page: the update in place at ${u} ms kept the loop (whileOnAir: 'keep'), and after its render() none of them was in the page. ` +
  "Leave whileOnAir out (or 'restart') to build the loop again over the new elements, or have render() keep those elements. " +
  'See https://taktful.github.io/taktful/#/tempo-graphics/stage-watch.';

describe('a kept loop whose elements a render took out of the page (item 150)', () => {
  test('the test mode fails the seek after the update, with the times and the elements', async () => {
    for (const mode of TEST_MODES) {
      expect(await seeks(kept(pulse), mode, [300, 1000]), mode).toEqual([
        { statusCode: 200 },
        { statusCode: 500, statusMessage: message(1000, 610) },
      ]);
    }
    expect(await seeks(kept(pulse), undefined, [300, 1000])).toEqual([
      { statusCode: 200 },
      { statusCode: 200 },
    ]);
  });

  // A non-real-time mount() with tempo: { stageWatch: false } leaves the
  // test mode out and asks for the check alone (v_tempoKeptLoops).
  test("the check alone (v_tempoKeptLoops: 'check'), with no test mode and no stage watch", async () => {
    const alone = { v_tempoKeptLoops: 'check' };
    const answers = await seeks(
      kept(pulse),
      undefined,
      [300, 700, 1000, 610, 300],
      at610,
      alone
    );
    expect(answers).toEqual([
      { statusCode: 200 },
      { statusCode: 500, statusMessage: message(700, 610) },
      { statusCode: 500, statusMessage: message(1000, 610) },
      { statusCode: 200 },
      { statusCode: 200 },
    ]);
    // A loop whose span stays is not reported there either.
    const staying: O['hooks'] = (box) => ({
      render(data: Data) {
        if (!box.firstElementChild) box.append(document.createElement('span'));
        box.firstElementChild!.textContent = data.text;
      },
      whileOnAir: () => pulse(box.firstElementChild!),
      update: () => ({ whileOnAir: 'keep' as const }),
    });
    expect(
      (await seeks(staying, undefined, [1000], at610, alone)).map(
        (a) => a.statusCode
      )
    ).toEqual([200]);
  });

  test('a loop on an element never in the page, kept by an update: reported', async () => {
    const hooks: O['hooks'] = (box) => {
      const loose = document.createElement('b');
      return {
        render(data: Data) {
          if (!box.firstElementChild)
            box.append(document.createElement('span'));
          box.firstElementChild!.textContent = data.text;
        },
        whileOnAir: () => pulse(loose),
        update: () => ({ whileOnAir: 'keep' as const }),
      };
    };
    await expectSeeks(hooks, [
      [300, 200],
      [1000, 500],
    ]);
    for (const mode of TEST_MODES) {
      expect((await seeks(hooks, mode, [1000]))[0]).toEqual({
        statusCode: 500,
        statusMessage: message(1000, 610, 'b'),
      });
    }
  });

  test('live answers every action 200', async () => {
    for (const hooks of [
      kept(pulse),
      kept((s) => fade(s, { duration: 100 })),
    ]) {
      const live = await liveOf(
        { hooks },
        [
          [10, 'playAction'],
          [610, 'updateAction', { data: { text: 'B' } }],
          [900, 'stopAction'],
        ],
        1200
      );
      expect(live.statuses).toEqual([200, 200, 200]);
    }
  });

  // The design's probe 4: play at 10, update at 610 unless said.
  test('an endless pulse, its span replaced at 610', async () => {
    await expectSeeks(kept(pulse), [
      [300, 200],
      [609, 200],
      [610, 200],
      [610.5, 500],
      [1000, 500],
      [5000, 500],
      [611, 500],
    ]);
  });

  test('a one-off ending at 611', async () => {
    await expectSeeks(
      kept((s) => fade(s, { duration: 601 })),
      [
        [300, 200],
        [610, 200],
        [610.5, 500],
        [611, 500],
        [611.5, 200],
        [1000, 200],
      ]
    );
  });

  test.each([
    ['a one-off of 600 ms', { duration: 600 }],
    ['three iterations of 200 ms', { duration: 200, iterations: 3 }],
  ] as const)(
    '%s, ending exactly at the update: not reported',
    async (_, vars) => {
      await expectSeeks(
        kept((s) => fade(s, vars)),
        [
          [300, 200],
          [610, 200],
          [610.5, 200],
          [611, 200],
          [1000, 200],
        ]
      );
    }
  );

  test('a one-off delayed past the update, to 1010..1110', async () => {
    await expectSeeks(
      kept((s) => fade(s, { delay: 1000, duration: 100 })),
      [
        [300, 200],
        [700, 200],
        [1009, 200],
        [1050, 500],
        [1110, 500],
        [1111, 200],
        [2000, 200],
      ]
    );
  });

  test('a 50 ms loop with a gap of 1000 ms', async () => {
    await expectSeeks(
      kept((s) => loop(fade(s, { duration: 50 }), { gap: 1000 })),
      [
        [40, 200],
        [700, 200],
        [1000, 200],
        [1080, 500],
        [1500, 200],
        [2130, 500],
      ]
    );
  });

  test('replaced at 610 (kept), restarted at 900', async () => {
    const hooks = kept(pulse, {
      update: (_prev: Data, next: Data) =>
        next.text === 'C' ? {} : { whileOnAir: 'keep' as const },
    });
    await expectSeeks(
      hooks,
      [
        [300, 200],
        [700, 500],
        [899, 500],
        [900, 200],
        [1000, 200],
      ],
      [...at610, upd(900, 'C')]
    );
  });

  test('kept at 610 with the span staying, replaced at 900 (kept)', async () => {
    const hooks: O['hooks'] = (box) => ({
      render(data: Data) {
        if (data.text === 'C' || !box.firstElementChild) replaceSpan(box, data);
        else box.firstElementChild.textContent = data.text;
      },
      whileOnAir: () => pulse(box.firstElementChild!),
      update: () => ({ whileOnAir: 'keep' as const }),
    });
    await expectSeeks(
      hooks,
      [
        [300, 200],
        [700, 200],
        [899, 200],
        [900, 200],
        [901, 500],
        [1000, 500],
      ],
      [...at610, upd(900, 'C')]
    );
    for (const mode of TEST_MODES) {
      expect(
        (await seeks(hooks, mode, [1000], [...at610, upd(900, 'C')]))[0]
      ).toEqual({ statusCode: 500, statusMessage: message(1000, 900) });
    }
  });

  test('replaced at 610 (kept), a takeout at 900 that lets the loop go at 1000', async () => {
    await expectSeeks(
      kept(pulse),
      [
        [700, 500],
        [950, 500],
        [1000, 200],
        [1001, 200],
        [1500, 200],
      ],
      [...at610, stop(900)]
    );
  });

  test('a render that takes the span out and a later one that puts the same node back: reported between', async () => {
    const hooks: O['hooks'] = (box) => {
      let first: Element | undefined;
      return {
        render(data: Data) {
          if (!first) {
            first = document.createElement('span');
            box.append(first);
          }
          first.textContent = data.text;
          if (data.text === 'B')
            box.replaceChildren(document.createElement('i'));
          else box.replaceChildren(first);
        },
        whileOnAir: () => pulse(box.firstElementChild!),
        update: () => ({ whileOnAir: 'keep' as const }),
      };
    };
    await expectSeeks(
      hooks,
      [
        [300, 200],
        [700, 500],
        [899, 500],
        [900, 200],
        [1000, 200],
      ],
      [...at610, upd(900, 'C')]
    );
  });

  describe('reported', () => {
    test('a constant loop: 1 -> 1 over a rendered 1', async () => {
      const constant: O['hooks'] = (box) => ({
        render(data: Data) {
          const span = document.createElement('span');
          span.style.opacity = '1';
          span.textContent = data.text;
          box.replaceChildren(span);
        },
        whileOnAir: () =>
          fromTo(
            box.firstElementChild!,
            { opacity: 1 },
            { opacity: 1, duration: 400, iterations: Infinity }
          ),
        update: () => ({ whileOnAir: 'keep' as const }),
      });
      await expectSeeks(constant, [
        [300, 200],
        [610, 200],
        [1000, 500],
      ]);
    });

    test('a set of absent over no attribute', async () => {
      await expectSeeks(
        kept((s) => set(s, { 'attr:hidden': absent })),
        [
          [300, 200],
          [610, 200],
          [1000, 500],
        ]
      );
    });

    test("a kept loop under an update's out() that fills forwards over its property", async () => {
      const hooks: O['hooks'] = (box) => ({
        render: (data: Data) => replaceSpan(box, data),
        whileOnAir: () => pulse(box.firstElementChild!),
        update: () => ({
          out: () =>
            to(box.firstElementChild!, {
              opacity: 0.5,
              duration: 100,
              fill: 'forwards',
            }),
          whileOnAir: 'keep' as const,
        }),
      });
      await expectSeeks(hooks, [
        [300, 200],
        [700, 200],
        [710, 200],
        [1000, 500],
      ]);
      for (const mode of TEST_MODES) {
        expect((await seeks(hooks, mode, [1000]))[0]).toEqual({
          statusCode: 500,
          statusMessage: message(1000, 710),
        });
      }
    });
  });

  describe('not reported', () => {
    test('a kept loop whose span stays', async () => {
      const hooks: O['hooks'] = (box) => ({
        render(data: Data) {
          if (!box.firstElementChild)
            box.append(document.createElement('span'));
          box.firstElementChild!.textContent = data.text;
        },
        whileOnAir: () => pulse(box.firstElementChild!),
        update: () => ({ whileOnAir: 'keep' as const }),
      });
      await expectSeeks(hooks, [
        [300, 200],
        [700, 200],
        [1000, 200],
      ]);
    });

    test('a kept loop over two spans, one of which stays', async () => {
      const hooks: O['hooks'] = (box) => {
        const stays = document.createElement('b');
        return {
          render(data: Data) {
            const span = document.createElement('span');
            span.textContent = data.text;
            box.replaceChildren(stays, span);
          },
          whileOnAir: () => par(pulse(box.children[1]!), pulse(stays)),
          update: () => ({ whileOnAir: 'keep' as const }),
        };
      };
      await expectSeeks(hooks, [
        [300, 200],
        [700, 200],
        [1000, 200],
      ]);
    });

    test('a kept loop that writes an object too', async () => {
      const counter = { n: 0 };
      await expectSeeks(
        kept((s) =>
          par(
            pulse(s),
            to(counter, { n: 10, duration: 400, iterations: Infinity })
          )
        ),
        [
          [300, 200],
          [700, 200],
          [1000, 200],
        ]
      );
    });

    test("a kept loop that writes an ancestor's custom property too", async () => {
      await expectSeeks(
        kept((s, box) =>
          par(
            pulse(s),
            fromTo(
              box.parentElement!,
              { '--glow': 0 },
              { '--glow': 1, duration: 400, iterations: Infinity }
            )
          )
        ),
        [
          [300, 200],
          [700, 200],
          [1000, 200],
        ]
      );
    });

    test('a restarted loop', async () => {
      await expectSeeks(kept(pulse, { update: () => ({}) }), [
        [300, 200],
        [700, 200],
        [1000, 200],
      ]);
    });

    test('a spent one-off', async () => {
      await expectSeeks(
        kept((s) => fade(s, { duration: 100 })),
        [
          [300, 200],
          [700, 200],
          [1000, 200],
        ]
      );
    });

    test('a one-off ending exactly at the update, at u, u + 0.5, u + 1', async () => {
      await expectSeeks(
        kept((s) => fade(s, { duration: 600 })),
        [
          [610, 200],
          [610.5, 200],
          [611, 200],
        ]
      );
    });
  });

  // The rule stated without its implementation: two graphics that differ
  // only in render(), one replacing the span, one keeping it. The seek on
  // the replacing one fails exactly when, on the keeping one, the program's
  // sample at the same time has a value other than the baseline for the
  // span's opacity. The loop animates opacity only when first built (the
  // take's text, 'Hello'); a restarted one animates x, so the span's opacity is the kept
  // loop's alone.
  describe('equivalence with the keeping graphic', () => {
    const shapes: [string, (span: Element) => Animation, Entry[]][] = [
      ['a one-off', (s) => fade(s, { duration: 700 }), at610],
      ['a repeat', (s) => fade(s, { duration: 300, iterations: 3 }), at610],
      [
        'a loop with a gap',
        (s) => loop(fade(s, { duration: 50 }), { gap: 200 }),
        at610,
      ],
      ['a delay', (s) => fade(s, { duration: 100, delay: 800 }), at610],
      ['a reverse', (s) => reverse(fade(s, { duration: 1000 })), at610],
      [
        'a warp',
        (s) => warp(fade(s, { duration: 600 }), 900, 'inOutCubic'),
        at610,
      ],
      ['a start cut', (s) => shift(-300, fade(s, { duration: 1000 })), at610],
      ['fill: none', (s) => fade(s, { duration: 700, fill: 'none' }), at610],
      [
        'fill: forwards',
        (s) => fade(s, { duration: 700, fill: 'forwards' }),
        at610,
      ],
      [
        'fill: backwards',
        (s) => fade(s, { duration: 700, fill: 'backwards', delay: 600 }),
        at610,
      ],
      ['fill: both', (s) => fade(s, { duration: 700, fill: 'both' }), at610],
      ['a restart', pulse, [...at610, upd(900, 'C')]],
      ['a takeout', pulse, [...at610, stop(900)]],
    ];
    const grid = [
      610.5, 611, 650, 700, 709.5, 710, 710.5, 800, 860, 900, 901, 950, 1000,
      1001, 1010, 1100, 1300, 1500, 2000, 5000,
    ];

    const graphicOf = (
      replace: boolean,
      loopOf: (span: Element) => Animation,
      rendered?: (span: Element) => void
    ) => {
      const hooks: O['hooks'] = (box) => ({
        render(data: Data) {
          if (replace || !box.firstElementChild) replaceSpan(box, data);
          else box.firstElementChild.textContent = data.text;
          rendered?.(box.firstElementChild!);
        },
        whileOnAir: (data: Data) =>
          data.text === 'Hello'
            ? loopOf(box.firstElementChild!)
            : fromTo(
                box.firstElementChild!,
                { x: 0 },
                { x: 10, duration: 400, iterations: Infinity }
              ),
        update: (_prev: Data, next: Data) =>
          next.text === 'C' ? {} : { whileOnAir: 'keep' as const },
        takeout: () => to(box, { opacity: 0, duration: 100 }),
      });
      return hooks;
    };

    test.each(shapes)('%s', async (_, loopOf, entries) => {
      for (const mode of TEST_MODES) {
        // The keeping graphic: its program sampled at each time.
        let program: Program | undefined;
        let span: Element | undefined;
        const keeping = makeGraphic({
          hooks: graphicOf(false, loopOf, (el) => (span = el)),
          renderType: 'non-realtime',
          characteristics: {
            v_tempoCheckpoints: mode,
            v_tempoProbe: (made: { program?: Program }) => {
              if (made.program) program = made.program;
            },
          },
        });
        hosts.push(keeping.host);
        await keeping.loaded;
        await keeping.graphic.setActionsSchedule({ schedule: entries });
        const drawn: boolean[] = [];
        for (const timestamp of grid) {
          expect(await keeping.graphic.goToTime({ timestamp })).toEqual({
            statusCode: 200,
          });
          const v = program!.sample(timestamp).get(span!)?.get('opacity');
          drawn.push(v !== undefined && v !== 'baseline');
        }
        // The replacing graphic, sought in the reverse order too.
        const replacing = graphicOf(true, loopOf);
        for (const ts of [grid, [...grid].reverse()]) {
          const got = await seeks(replacing, mode, ts, entries);
          const failed = new Map(
            ts.map((t, i) => [t, got[i]!.statusCode === 500])
          );
          expect(
            grid.map((t) => [t, failed.get(t)]),
            mode
          ).toEqual(grid.map((t, i) => [t, drawn[i]]));
        }
        // The loop shows at some time of the grid, so a seek fails there.
        expect(drawn.some((d) => d)).toBe(true);
      }
    });
  });
});
