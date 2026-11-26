import { mount } from '@taktful/vite/testing';
import { expect, test } from '@playwright/test';

const outDir = 'e2e/fixture/dist';

// What the board fixture puts on the page for these tests: the GSAP it
// plays on, timelineHandle(), and a delay for its take (see
// fixture/src/board/graphic.ts). Each test mounts a fresh page.
type BoardWindow = Window & {
  __board: {
    gsap: typeof import('gsap').gsap;
    timelineHandle: typeof import('@taktful/gsap-adapter').timelineHandle;
    takeDelay: number;
  };
  __graphics: (HTMLElement & {
    playAction(params: object): Promise<unknown>;
  })[];
};

// GSAP's clock moves on animation frames. A main-thread stall right
// before an action (a busy renderer) must not be cut from the animation:
// the board's take is 300 ms from the call, not 300 ms from the frame
// before the stall.
test('a stall before a play is not cut from its animation', async ({
  page,
}) => {
  await mount(page, 'board', { outDir });
  await page.waitForTimeout(100);
  const ms = await page.evaluate(async () => {
    const graphic = (
      window as unknown as {
        __graphics: Record<string, (p: unknown) => Promise<unknown>>[];
      }
    ).__graphics[0]!;
    const busyUntil = performance.now() + 250;
    while (performance.now() < busyUntil) {
      // Busy, as a renderer can be.
    }
    const start = performance.now();
    await graphic.playAction!({});
    return performance.now() - start;
  });
  expect(ms).toBeGreaterThan(270);
});

// The same with a delay on the take: 200 ms of delay, then 300 ms of take,
// both from the call. Cut, the delay would count from the frame before
// the stall, and the play would end about 250 ms after the call.
test('a stall before a delayed take is cut from neither', async ({ page }) => {
  await mount(page, 'board', { outDir });
  await page.waitForTimeout(100);
  const ms = await page.evaluate(async () => {
    const w = window as unknown as BoardWindow;
    w.__board.takeDelay = 0.2;
    const busyUntil = performance.now() + 250;
    while (performance.now() < busyUntil) {
      // Busy, as a renderer can be.
    }
    const start = performance.now();
    await w.__graphics[0]!.playAction({});
    return performance.now() - start;
  });
  expect(ms).toBeGreaterThan(470);
});

/**
 * Ms from a handover made in a GSAP ticker listener, on the first frame it
 * runs, to the end of what it handed over, after `inside` ms of stall in the
 * listener before the handover, or `before` ms of stall ahead of that frame
 * (a late frame). `via` is 'play' for the board's playAction(), 'handle'
 * for timelineHandle() on a 300 ms timeline made in the listener.
 */
const fromTicker = (
  page: import('@playwright/test').Page,
  options: {
    via: 'play' | 'handle';
    priority: boolean;
    inside?: number;
    before?: number;
  }
) =>
  page.evaluate(async ({ via, priority, inside = 0, before = 0 }) => {
    const w = window as unknown as BoardWindow;
    const { gsap, timelineHandle } = w.__board;
    const busy = (ms: number) => {
      const until = performance.now() + ms;
      while (performance.now() < until) {
        // Busy, as a renderer can be.
      }
    };
    // GSAP's ticker kept awake, as on air: a sleeping one wakes with a
    // fresh clock.
    const awake = gsap.to({ v: 0 }, { v: 1, duration: 100 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    try {
      return await new Promise<number>((resolve) => {
        let first = true;
        const listener = () => {
          if (!first) return;
          first = false;
          gsap.ticker.remove(listener);
          busy(inside);
          const start = performance.now();
          const done =
            via === 'play'
              ? w.__graphics[0]!.playAction({})
              : timelineHandle(
                  gsap.timeline().to({ v: 0 }, { v: 1, duration: 0.3 })
                ).finished;
          void done.then(() => resolve(performance.now() - start));
        };
        if (before === 0) gsap.ticker.add(listener, false, priority);
        else {
          requestAnimationFrame(() => {
            gsap.ticker.add(listener, false, priority);
            busy(before);
          });
        }
      });
    } finally {
      awake.kill();
    }
  }, options);

// A prioritized ticker listener runs ahead of GSAP's root, which renders
// the frame after it. A play called from one, after a stall in it, keeps
// the stall: the controller builds the take in a microtask, after the
// ticker's frame, so timelineHandle() sees a timeline made between frames
// and moves its start at the next one.
test('a play from a prioritized ticker listener keeps a stall in it', async ({
  page,
}) => {
  await mount(page, 'board', { outDir });
  expect(
    await fromTicker(page, { via: 'play', priority: true, inside: 250 })
  ).toBeGreaterThan(270);
});

// From a plain listener, which runs after the root: a timeline made there
// is moved at the next frame by the time since this one.
test('a handover from a ticker listener keeps a stall in it', async ({
  page,
}) => {
  await mount(page, 'board', { outDir });
  expect(
    await fromTicker(page, { via: 'handle', priority: false, inside: 250 })
  ).toBeGreaterThan(270);
});

// Known limit, issue #1: "A timeline handed over from a prioritized ticker
// callback, after a stall inside that callback, still loses the stall (the
// root renders it before the correction; plain GSAP does the same)". A
// timeline made in a prioritized listener starts at the root's last time,
// and the root renders it in the same frame, so the correction at the next
// frame finds it started and leaves it. Seen: the 300 ms timeline ends
// about 35 ms after the handover.
test.fail(
  'a handover from a prioritized ticker listener keeps a stall in it',
  async ({ page }) => {
    await mount(page, 'board', { outDir });
    expect(
      await fromTicker(page, { via: 'handle', priority: true, inside: 250 })
    ).toBeGreaterThan(270);
  }
);

// The same known limit (issue #1, above), from a stall before the frame
// rather than in the listener: the root's last time is the frame before the
// stall, so a late frame cuts the stall as well. Seen: the 300 ms timeline
// ends about 50 ms after the handover. A play (the test above) keeps it.
test.fail(
  'a handover from a prioritized ticker listener on a late frame keeps the stall',
  async ({ page }) => {
    await mount(page, 'board', { outDir });
    expect(
      await fromTicker(page, { via: 'handle', priority: true, before: 250 })
    ).toBeGreaterThan(270);
  }
);

/**
 * A 700 ms stall 50 ms into the board's take, past GSAP's default lag
 * smoothing threshold of 500 ms; then, at the first frame after it, how far
 * GSAP's clock moved over the stall (s) and the board's opacity, which
 * reaches 1 at the end of the take. `smoothing` turns lag smoothing back
 * on with GSAP's default, as a graphic could.
 */
const stallInTake = (
  page: import('@playwright/test').Page,
  smoothing: boolean
) =>
  page.evaluate(async (smoothing) => {
    const w = window as unknown as BoardWindow;
    const { gsap } = w.__board;
    const graphic = w.__graphics[0]!;
    const board = graphic.shadowRoot!.querySelector<HTMLElement>('.board')!;
    if (smoothing) gsap.ticker.lagSmoothing(500, 33);
    try {
      const played = graphic.playAction({});
      await new Promise((resolve) => setTimeout(resolve, 50));
      const before = gsap.ticker.time;
      const busyUntil = performance.now() + 700;
      while (performance.now() < busyUntil) {
        // Busy, as a renderer can be.
      }
      // A plain listener runs after the root has rendered the frame.
      const after = await new Promise<{ moved: number; opacity: number }>(
        (resolve) => {
          const listener = (time: number) => {
            gsap.ticker.remove(listener);
            resolve({
              moved: time - before,
              opacity: Number(getComputedStyle(board).opacity),
            });
          };
          gsap.ticker.add(listener);
        }
      );
      await played;
      return after;
    } finally {
      gsap.ticker.lagSmoothing(0);
    }
  }, smoothing);

// Importing @taktful/gsap-adapter turns lag smoothing off, so after a long
// stall GSAP's clock moves by the whole stall and the take is where the
// clock says: at its end, as it would have been without the stall.
test('lag smoothing is off: a long stall does not shift what follows', async ({
  page,
}) => {
  await mount(page, 'board', { outDir });
  await page.waitForTimeout(100);
  const { moved, opacity } = await stallInTake(page, false);
  expect(moved).toBeGreaterThan(0.69);
  expect(opacity).toBe(1);
});

// A graphic that turns it back on turns it on for the page's GSAP (README:
// the setting applies to all code using that copy), and a long stall then
// moves GSAP's clock by 33 ms: the take resumes where it was and ends late
// (docs/design.md: "a graphic would end later than its declared
// durations").
test('lag smoothing turned back on shifts what follows a long stall', async ({
  page,
}) => {
  await mount(page, 'board', { outDir });
  await page.waitForTimeout(100);
  const { moved, opacity } = await stallInTake(page, true);
  expect(moved).toBeLessThan(0.1);
  expect(opacity).toBeLessThan(1);
});
