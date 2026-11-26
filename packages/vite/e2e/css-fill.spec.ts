import { mount } from '@taktful/vite/testing';
import { expect, test } from '@playwright/test';

const outDir = 'e2e/fixture/dist';

// CSS animations a hook returns keep the fill their CSS declares
// (animation-fill-mode): the animator gives a fill only to the animations
// it plays, never to the CSS's. The fills graphic's take starts one on each
// of four boxes, opacity 0.25 to 0.75 after a delay of 1 s, over a box at
// opacity 1, one for each fill.

type Mounted = Awaited<ReturnType<typeof mount>>;

/** In the delay: a backwards fill shows the first keyframe. */
const inDelay = { none: 1, forwards: 1, backwards: 0.25, both: 0.25 };
/** After the end: a forwards fill shows the last keyframe. */
const afterEnd = { none: 1, forwards: 0.75, backwards: 1, both: 0.75 };

/**
 * Each box, by its fill: its opacity, live, and the fill, name and play
 * state of each animation the take returned for it (kept by the box, since
 * a finished one without a forwards fill drops out of getAnimations()).
 */
const boxes = (g: Mounted) =>
  g.host((el) =>
    Object.fromEntries(
      [...el.shadowRoot!.querySelectorAll('.box')].map((box) => {
        const returned = (box as unknown as { returned: CSSAnimation[] })
          .returned;
        return [
          box.textContent!,
          {
            opacity: Number(getComputedStyle(box).opacity),
            css: getComputedStyle(box).animationFillMode,
            returned: returned.map((a) => ({
              name: a.animationName,
              fill: a.effect!.getTiming().fill,
              playState: a.playState,
            })),
          },
        ];
      })
    )
  );

const opacities = (read: Awaited<ReturnType<typeof boxes>>) =>
  Object.fromEntries(Object.entries(read).map(([k, v]) => [k, v.opacity]));

const frames = (g: Mounted) =>
  g.host(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );

/**
 * One CSS animation returned for each box, in the given play state, its
 * fill the CSS's, as declared.
 */
const expectCssFills = (
  read: Awaited<ReturnType<typeof boxes>>,
  playState: AnimationPlayState
) => {
  expect(Object.keys(read)).toEqual(['none', 'forwards', 'backwards', 'both']);
  for (const [fill, box] of Object.entries(read)) {
    expect(box, fill).toEqual({
      opacity: box.opacity,
      css: fill,
      returned: [{ name: 'fade', fill, playState }],
    });
  }
};

test('CSS animations returned from a take keep their CSS fill, played and skipped', async ({
  page,
}) => {
  const g = await mount(page, 'fills', { outDir });
  await g.begin('playAction');
  await frames(g);
  // Running, in their delay.
  const delay = await boxes(g);
  expectCssFills(delay, 'running');
  expect(opacities(delay)).toEqual(inDelay);
  // Waited for, to their end.
  expect(await g.settled()).toMatchObject([{ statusCode: 200 }]);
  await frames(g);
  const ended = await boxes(g);
  expectCssFills(ended, 'finished');
  expect(opacities(ended)).toEqual(afterEnd);

  // Skipped: finished at once, from their delay, and the same fills show.
  await g.stop();
  const { ms } = await g.timed('playAction', { skipAnimation: true });
  expect(ms).toBeLessThan(500);
  await frames(g);
  const skipped = await boxes(g);
  expectCssFills(skipped, 'finished');
  expect(opacities(skipped)).toEqual(afterEnd);
});

test('in non-real time, CSS animations returned from a take run on the clock with their CSS fill', async ({
  page,
}) => {
  const warnings: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'warning') warnings.push(m.text());
  });
  const g = await mount(page, 'fills', { outDir, renderType: 'non-realtime' });
  await g.schedule([
    { timestamp: 1000, action: { type: 'playAction', params: {} } },
  ]);
  await g.goToTime(2000);
  // Not drawn by the replay: started by the take, in their delay on the
  // page's clock.
  const delay = await boxes(g);
  expectCssFills(delay, 'running');
  expect(opacities(delay)).toEqual(inDelay);
  expect(warnings.join('\n')).toContain(
    'non-real time draws only animations made with element.animate()'
  );
  // Run to their end on the clock.
  await g.host((el) =>
    Promise.all(
      [...el.shadowRoot!.querySelectorAll('.box')].flatMap((box) =>
        (box as unknown as { returned: Animation[] }).returned.map(
          (a) => a.finished
        )
      )
    ).then(() => undefined)
  );
  await frames(g);
  const ended = await boxes(g);
  expectCssFills(ended, 'finished');
  expect(opacities(ended)).toEqual(afterEnd);
});
