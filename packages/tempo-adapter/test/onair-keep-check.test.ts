// Item 150: an update that keeps the whileOnAir() loop, whose render()
// takes every element the loop animates out of the stage, leaves the loop
// writing elements no one sees. Export's test mode ('check', and 'watch',
// which a non-real-time mount() sets) fails the seek, as the stage watch
// does; outside it, and live, nothing is reported.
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
} from '@taktful/tempo';
import { describe, expect, test, vi } from 'vitest';
import { hosts, makeGraphic } from './support/harness.ts';
import { at, type Data, liveOf, type O, type Step } from './support/probes.ts';

vi.setConfig({ testTimeout: 300_000 });

/** The span's opacity, looping from the take on. */
const pulse = (span: Element) =>
  fromTo(
    span,
    { opacity: 0 },
    { opacity: 1, duration: 400, ease: 'linear', iterations: Infinity }
  );

/** A render that replaces the box's span with a new one. */
const replacing: O['hooks'] = (box) => ({
  render(data: Data) {
    const span = document.createElement('span');
    span.textContent = data.text;
    box.replaceChildren(span);
  },
  whileOnAir: () => pulse(box.firstElementChild!),
  update: () => ({ whileOnAir: 'keep' as const }),
});

/** A render that writes the span's text: the loop's target stays. */
const keeping: O['hooks'] = (box) => ({
  render(data: Data) {
    if (!box.firstElementChild) box.append(document.createElement('span'));
    box.firstElementChild!.textContent = data.text;
  },
  whileOnAir: () => pulse(box.firstElementChild!),
  update: () => ({ whileOnAir: 'keep' as const }),
});

/** As `replacing`, but the loop writes an object too, which may draw. */
const replacingWithObject: O['hooks'] = (box) => {
  const counter = { n: 0 };
  return {
    render(data: Data) {
      const span = document.createElement('span');
      span.textContent = data.text;
      box.replaceChildren(span);
    },
    whileOnAir: () =>
      par(
        pulse(box.firstElementChild!),
        to(counter, { n: 10, duration: 400, iterations: Infinity })
      ),
    update: () => ({ whileOnAir: 'keep' as const }),
  };
};

/**
 * A one-off of 100 ms with no fill, kept by the update, whose render
 * replaces its span: spent by then, so nothing is lost (Sol, round 1).
 */
const spent: O['hooks'] = (box) => ({
  render(data: Data) {
    const span = document.createElement('span');
    span.textContent = data.text;
    box.replaceChildren(span);
  },
  whileOnAir: () =>
    fromTo(
      box.firstElementChild!,
      { opacity: 0 },
      { opacity: 1, duration: 100, fill: 'none' }
    ),
  update: () => ({ whileOnAir: 'keep' as const }),
});

/** As `replacing`, but the update restarts the loop over the new span. */
const restarting: O['hooks'] = (box) => ({
  render(data: Data) {
    const span = document.createElement('span');
    span.textContent = data.text;
    box.replaceChildren(span);
  },
  whileOnAir: () => pulse(box.firstElementChild!),
  update: () => ({}),
});

const actions: Step[] = [
  [10, 'playAction'],
  [610, 'updateAction', { data: { text: 'B' } }],
];
const schedule = actions.map(([t, type, params]) => at(t, type, params));

/** Each seek's answer, in order, on one graphic for export. */
async function seeks(
  hooks: O['hooks'],
  mode: 'check' | 'watch' | undefined,
  times: number[],
  entries = schedule
) {
  const nrt = makeGraphic({
    hooks,
    renderType: 'non-realtime',
    characteristics: mode ? { v_tempoCheckpoints: mode } : {},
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
const seekAfter = async (
  hooks: O['hooks'],
  mode: 'check' | 'watch' | undefined
) => (await seeks(hooks, mode, [1000]))[0]!;

const message =
  `tempo: the update in place at 610 ms of "tempo-test" keeps the whileOnAir() loop (whileOnAir: 'keep'), but its render() took every element the loop animates out of the stage (span), so the loop draws nothing. ` +
  "Leave whileOnAir out (or 'restart') to build the loop again over the new elements, or have render() keep those elements. " +
  'See https://taktful.github.io/taktful/#/hooks/updates.';

describe('a kept loop whose targets a render took away (item 150)', () => {
  test('the test mode fails the seek, naming the update and the elements', async () => {
    for (const mode of ['check', 'watch'] as const) {
      const answer = await seekAfter(replacing, mode);
      expect(answer, mode).toEqual({ statusCode: 500, statusMessage: message });
    }
  });

  // Round 1 (Opus): as a step that fails (item 151), only the seeks at or
  // after the update fail; one before it draws, whether it comes first or
  // after a seek past the update.
  test('a seek before the update answers 200, one at or after it 500', async () => {
    const failed = { statusCode: 500, statusMessage: message };
    const ok = { statusCode: 200 };
    for (const mode of ['check', 'watch'] as const) {
      expect(await seeks(replacing, mode, [300]), mode).toEqual([ok]);
      expect(
        await seeks(replacing, mode, [300, 1000, 300, 600, 610]),
        mode
      ).toEqual([ok, failed, ok, ok, failed]);
    }
  });

  test('outside the test mode, and live, nothing is reported', async () => {
    for (const hooks of [replacing, spent]) {
      expect(await seekAfter(hooks, undefined)).toEqual({ statusCode: 200 });
      const live = await liveOf({ hooks }, actions, 1200);
      expect(live.statuses).toEqual([200, 200]);
    }
  });

  test.each([
    ['a kept loop whose target stays', keeping],
    ['a kept loop that writes an object too', replacingWithObject],
    ['a restarted loop', restarting],
    ['a kept one-off that ended before the update', spent],
  ] as const)('%s: not reported in the test mode', async (_, hooks) => {
    for (const mode of ['check', 'watch'] as const) {
      expect(await seekAfter(hooks, mode), mode).toEqual({ statusCode: 200 });
    }
  });

  // Round 2 (Sol, Opus): a loop that ends exactly at the update can show
  // nothing more, though tempo keeps it by a bound a few ulps later; one
  // that ends after it, fills, or loops on is still reported.
  const oneOff =
    (vars: {
      duration: number;
      iterations?: number;
      fill?: 'none' | 'forwards';
    }): O['hooks'] =>
    (box) => ({
      render(data: Data) {
        const span = document.createElement('span');
        span.textContent = data.text;
        box.replaceChildren(span);
      },
      whileOnAir: () =>
        fromTo(
          box.firstElementChild!,
          { opacity: 0 },
          { opacity: 1, fill: 'none', ...vars }
        ),
      update: () => ({ whileOnAir: 'keep' as const }),
    });
  const failed = { statusCode: 500, statusMessage: message };
  const ok = { statusCode: 200 };
  test.each([
    ['a one-off of 600 ms placed at 10', { duration: 600 }],
    [
      'three iterations of 200 ms placed at 10',
      { duration: 200, iterations: 3 },
    ],
  ] as const)(
    '%s, ending exactly at the update: not reported',
    async (_, vars) => {
      const hooks = oneOff(vars);
      for (const mode of ['check', 'watch', undefined] as const) {
        expect(await seeks(hooks, mode, [300, 610, 1000]), mode).toEqual([
          ok,
          ok,
          ok,
        ]);
      }
      const live = await liveOf({ hooks }, actions, 1200);
      expect(live.statuses).toEqual([200, 200]);
    }
  );
  test.each([
    ['a one-off ending 1 ms after the update', { duration: 601 }],
    ['a one-off that fills forwards', { duration: 100, fill: 'forwards' }],
    ['a loop that runs on', { duration: 100, iterations: Infinity }],
  ] as const)('%s: reported', async (_, vars) => {
    for (const mode of ['check', 'watch'] as const) {
      expect(await seeks(oneOff(vars), mode, [300, 610, 1000]), mode).toEqual([
        ok,
        failed,
        failed,
      ]);
    }
  });

  // Round 3 (Sol, Opus): the check reports only a loop that certainly
  // still draws after the update. A composition that ended, however tempo
  // bounds it, isn't reported; nor, as the check's limit, is a loop quiet
  // at the update that would show again later.
  const kept =
    (loop: (span: Element) => ReturnType<typeof fromTo>): O['hooks'] =>
    (box) => ({
      render(data: Data) {
        const span = document.createElement('span');
        span.textContent = data.text;
        box.replaceChildren(span);
      },
      whileOnAir: () => loop(box.firstElementChild!),
      update: () => ({ whileOnAir: 'keep' as const }),
    });
  const once600 = (span: Element) =>
    fromTo(span, { opacity: 0 }, { opacity: 1, duration: 600, fill: 'none' });
  test.each([
    [
      'the reverse of a start cut, lasting 10 ms, with an update at 110',
      kept((span) => reverse(shift(-590, once600(span)))),
      [at(10, 'playAction'), at(110, 'updateAction', { data: { text: 'B' } })],
      110,
    ],
    [
      'twenty nested reversals ending exactly at the update',
      kept((span) => {
        let anim = once600(span);
        for (let i = 0; i < 20; i++) anim = reverse(anim);
        return anim;
      }),
      schedule,
      610,
    ],
    [
      'a warp placed at 1234.5 ending exactly at the update',
      kept((span) => warp(once600(span), 600, 'inOutCubic')),
      [
        at(1234.5, 'playAction'),
        at(1834.5, 'updateAction', { data: { text: 'B' } }),
      ],
      1834.5,
    ],
    [
      "a one-off delayed past the update (the check's limit)",
      kept((span) =>
        fromTo(
          span,
          { opacity: 0 },
          { opacity: 1, delay: 1000, duration: 100, fill: 'none' }
        )
      ),
      schedule,
      610,
    ],
  ] as const)('%s: not reported', async (_, hooks, entries, update) => {
    for (const mode of ['check', 'watch', undefined] as const) {
      expect(
        await seeks(hooks, mode, [update - 50, update, 2000], [...entries]),
        mode
      ).toEqual([ok, ok, ok]);
    }
  });

  // Round 4 (Sol): reported only when the loop changes a value just after
  // the update. The render writes the span's opacity, which the loop's
  // binding reads as its base.
  const rendered =
    (
      opacity: string,
      loopOf: (span: Element) => ReturnType<typeof fromTo>
    ): O['hooks'] =>
    (box) => ({
      render(data: Data) {
        const span = document.createElement('span');
        span.style.opacity = opacity;
        span.textContent = data.text;
        box.replaceChildren(span);
      },
      whileOnAir: () => loopOf(box.firstElementChild!),
      update: () => ({ whileOnAir: 'keep' as const }),
    });
  const level = (span: Element, iterations: number) =>
    fromTo(
      span,
      { opacity: 1 },
      { opacity: 1, duration: 600, fill: 'none', iterations }
    );
  const at110 = [
    at(10, 'playAction'),
    at(110, 'updateAction', { data: { text: 'B' } }),
  ];
  test.each([
    [
      'an endless loop whose tween is cut away',
      rendered('1', (span) => loop(shift(-700, once600(span)), { gap: 100 })),
    ],
    ['a 1 -> 1 one-off over a rendered 1', rendered('1', (s) => level(s, 1))],
    [
      'a 1 -> 1 endless loop over a rendered 1',
      rendered('1', (s) => level(s, Infinity)),
    ],
    [
      "an endless loop in its gap at the update (the check's limit)",
      rendered('0', (span) =>
        loop(
          fromTo(
            span,
            { opacity: 0 },
            { opacity: 1, duration: 50, fill: 'none' }
          ),
          { gap: 1000 }
        )
      ),
    ],
  ] as const)('%s: not reported', async (_, hooks) => {
    for (const mode of ['check', 'watch', undefined] as const) {
      expect(await seeks(hooks, mode, [50, 110, 1000], at110), mode).toEqual([
        ok,
        ok,
        ok,
      ]);
    }
    const live = await liveOf(
      { hooks },
      [
        [10, 'playAction'],
        [110, 'updateAction', { data: { text: 'B' } }],
      ],
      1200
    );
    expect(live.statuses).toEqual([200, 200]);
  });
  test('a 0 -> 1 one-off over a rendered 0, drawing at the update: reported', async () => {
    const hooks = rendered('0', (span) => once600(span));
    const fails = {
      statusCode: 500,
      statusMessage: message.replace('at 610 ms', 'at 110 ms'),
    };
    for (const mode of ['check', 'watch'] as const) {
      expect(await seeks(hooks, mode, [50, 110, 1000], at110), mode).toEqual([
        ok,
        fails,
        fails,
      ]);
    }
  });

  // Round 5 (Sol, Opus): values are compared as values, not as spelled;
  // absent and a missing attribute are the same, '' isn't; a baseline that
  // can't be compared (kept as written) isn't reported.
  const onSpan =
    (
      prep: (span: HTMLElement) => void,
      loopOf: (span: Element) => ReturnType<typeof set>
    ): O['hooks'] =>
    (box) => ({
      render(data: Data) {
        const span = document.createElement('span');
        prep(span);
        span.textContent = data.text;
        box.replaceChildren(span);
      },
      whileOnAir: () => loopOf(box.firstElementChild!),
      update: () => ({ whileOnAir: 'keep' as const }),
    });
  const tween =
    (vars: Record<string, unknown>, from: Record<string, unknown>) =>
    (span: Element) =>
      fromTo(
        span,
        from as never,
        {
          ...vars,
          duration: 600,
          fill: 'none',
        } as never
      );
  // In sRGB: the test page doesn't accept oklab(). tempo's own test
  // compares an OKLab mix too.
  const toColor = (from: string, end: string) =>
    tween({ color: { to: end, space: 'srgb' } }, { color: from });
  const red = toColor('red', 'red');
  const reported = {
    statusCode: 500,
    statusMessage: message.replace('at 610 ms', 'at 110 ms'),
  };
  test.each([
    ['red to red over red', onSpan((s) => (s.style.color = 'red'), red)],
    [
      'red to red in sRGB over rgb(255, 0, 0)',
      onSpan((s) => (s.style.color = 'rgb(255, 0, 0)'), red),
    ],
    ['red to red over #f00', onSpan((s) => (s.style.color = '#f00'), red)],
    [
      'attr:hidden absent over no hidden attribute',
      onSpan(
        () => {},
        (span) => set(span, { 'attr:hidden': absent })
      ),
    ],
    ['x 0 to 0 over no translate', onSpan(() => {}, tween({ x: 0 }, { x: 0 }))],
    [
      'x 0 to 0 over translate: 0px',
      onSpan((s) => (s.style.translate = '0px'), tween({ x: 0 }, { x: 0 })),
    ],
    [
      'a number tween over an attribute kept as written (6e193002)',
      onSpan(
        (s) => s.setAttribute('data-n', '6e193002'),
        tween({ 'attr:data-n': 1 }, { 'attr:data-n': 0 })
      ),
    ],
  ] as const)('%s: not reported', async (_, hooks) => {
    for (const mode of ['check', 'watch', undefined] as const) {
      expect(await seeks(hooks, mode, [50, 110, 1000], at110), mode).toEqual([
        ok,
        ok,
        ok,
      ]);
    }
    const live = await liveOf(
      { hooks },
      [
        [10, 'playAction'],
        [110, 'updateAction', { data: { text: 'B' } }],
      ],
      1200
    );
    expect(live.statuses).toEqual([200, 200]);
  });
  test.each([
    [
      'red to blue over red',
      onSpan((s) => (s.style.color = 'red'), toColor('red', 'blue')),
    ],
    [
      'attr:hidden absent over hidden=""',
      onSpan(
        (s) => s.setAttribute('hidden', ''),
        (span) => set(span, { 'attr:hidden': absent })
      ),
    ],
  ] as const)('%s: reported', async (_, hooks) => {
    for (const mode of ['check', 'watch'] as const) {
      expect(await seeks(hooks, mode, [50, 110, 1000], at110), mode).toEqual([
        ok,
        reported,
        reported,
      ]);
    }
  });

  // Round 5 (Opus): the update's out() fills forwards over the property
  // the kept loop animates, above it: the loop changes nothing shown.
  test('a kept loop under an out() that fills forwards over its property: not reported', async () => {
    const hooks: O['hooks'] = (box) => ({
      render(data: Data) {
        const span = document.createElement('span');
        span.textContent = data.text;
        box.replaceChildren(span);
      },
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
    for (const mode of ['check', 'watch'] as const) {
      expect(await seeks(hooks, mode, [300, 710, 1000]), mode).toEqual([
        ok,
        ok,
        ok,
      ]);
    }
  });
});
