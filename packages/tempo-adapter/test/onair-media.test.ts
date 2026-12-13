// On-air checkpoints with a media target (§7, "Memory"): the target is not
// a node, and the marks judge it by its element, or as gone once disposed,
// so a graphic that times a clip keeps its rewinds. Each frame is compared
// with the build from the load (checkpoints off): the page, and the frame
// the clip was sought to.
import {
  drawEachWrite,
  drawTarget,
  drawVerdict,
  fromTo,
  loop,
  par,
  set,
} from '@taktful/tempo';
import { createMedia, mediaTime, type Media } from '@taktful/tempo/media';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { buildSteps, resetCounts } from './support/onair.ts';
import { at, counts, exportOf, type O } from './support/probes.ts';

vi.setConfig({ testTimeout: 120_000 });

/** The fake elements' seek timers, cancelled before the page is torn down. */
const timers = new Set<ReturnType<typeof setTimeout>>();
beforeEach(() => {
  // No observer: the reads at each record decide whether it is rendered.
  vi.stubGlobal('IntersectionObserver', undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  for (const id of timers) clearTimeout(id);
  timers.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A looping <video> with data, 4 s, whose seeks reach seeked after 5 ms. */
function video(): HTMLVideoElement {
  const v = document.createElement('video');
  let t = 0;
  Object.defineProperties(v, {
    readyState: { get: () => 2 },
    duration: { get: () => 4 },
    paused: { get: () => true },
    seeking: { get: () => false },
    loop: { get: () => true },
    checkVisibility: { value: () => true },
    currentTime: {
      get: () => t,
      set(x: number) {
        t = x;
        const later = (type: string, ms: number) => {
          const id = setTimeout(() => {
            timers.delete(id);
            v.dispatchEvent(new Event(type));
          }, ms);
          timers.add(id);
        };
        later('seeking', 0);
        later('seeked', 5);
      },
    },
  });
  return v;
}

/** The video of the graphic made last. */
let shown: HTMLVideoElement | undefined;

/**
 * A clip in the box timed by the whileOnAir() loop; `remake`: each render
 * disposes the target and makes a new one on the same element (an update
 * in place leaves the old one bound in the period, disposed), else one
 * target made with the graphic.
 */
const clip =
  (remake: boolean): O['hooks'] =>
  (box) => {
    const el = video();
    shown = el;
    box.append(el);
    let media: Media | undefined = remake
      ? undefined
      : createMedia(el, { frameRate: 25, frames: 100 });
    return {
      render() {
        if (!remake) return;
        media?.dispose();
        media = createMedia(el, { frameRate: 25, frames: 100 });
      },
      whileOnAir: () => loop(mediaTime(media!)),
    };
  };

const schedule = [at(0, 'playAction')];
for (let i = 0; i < 6; i++) {
  schedule.push(
    at(1000 + i * 1000, 'updateAction', { data: { text: 'ABCD'[i % 4]! } })
  );
}
/** Back across the updates in place, then forward again. */
const seeks = [6500, 5900, 4450, 3700, 2350, 1500, 6200, 3300];

/** Each seek's page and the time the clip was last sought to (s). */
async function frames(hooks: O['hooks'], mode: 'watch' | 'load' | 'check') {
  resetCounts();
  const seek = await exportOf({ loop: true, hooks }, schedule, mode);
  const out: [string, number][] = [];
  // No video: -1.
  for (const t of seeks) out.push([await seek(t), shown?.currentTime ?? -1]);
  return { out, counts: { ...counts() }, plan: seek.plan() };
}

/**
 * One target, made with the graphic, timed by a loop every update keeps;
 * the render for 'C' disposes it and makes a new one, which no loop times.
 * A history from after 'C' rewound to an update before it holds the old
 * target disposed, where the history that took the mark had it live. The
 * loop also holds an attribute on the box, which stays in the page, so the
 * kept-loop check doesn't report it (item 224).
 */
const keptOverDisposed: O['hooks'] = (box) => {
  const el = video();
  shown = el;
  box.append(el);
  let media = createMedia(el, { frameRate: 25, frames: 100 });
  return {
    render(data) {
      if (data.text !== 'C') return;
      media.dispose();
      media = createMedia(el, { frameRate: 25, frames: 100 });
    },
    whileOnAir: () =>
      loop(par(mediaTime(media), set(box, { 'attr:data-loop': 'on' }))),
    update: () => ({ whileOnAir: 'keep' as const }),
  };
};

/**
 * One target, made with the graphic, timed by a loop every update keeps;
 * the render for 'C' moves its video into another parent in the box. A
 * history from after 'C' rewound to an update before it has the video
 * where the history that took the mark did not: the target's place is its
 * video's, so the rewind must miss.
 */
const keptOverMoved: O['hooks'] = (box) => {
  const el = video();
  shown = el;
  box.append(el);
  const holder = document.createElement('div');
  box.append(holder);
  const media = createMedia(el, { frameRate: 25, frames: 100 });
  return {
    render(data) {
      if (data.text === 'C') holder.append(el);
    },
    whileOnAir: () => loop(mediaTime(media)),
    update: () => ({ whileOnAir: 'keep' as const }),
  };
};

/**
 * An object of a media target's shape that isn't one: drawn after every
 * write, with an `element` in the box and a verdict key of its own, which
 * the element doesn't carry. It is a target that is not a node, so no mark
 * is taken over it, as for any other.
 */
const lookalike: O['hooks'] = (box) => {
  const el = document.createElement('div');
  box.append(el);
  shown = undefined;
  const target = {
    x: 0,
    element: el,
    [drawEachWrite]: true as const,
    [drawVerdict]: () => Promise.resolve(undefined),
    [drawTarget]() {
      el.textContent = String(Math.round(target.x));
    },
  };
  return {
    whileOnAir: () =>
      loop(
        fromTo(target, { x: 0 }, { x: 100, duration: 1000, ease: 'linear' })
      ),
    update: () => ({ whileOnAir: 'keep' as const }),
  };
};

describe('a media target and the on-air checkpoints', () => {
  for (const remake of [true, false]) {
    test(`${remake ? 'a target each render makes again on the same element' : 'one target made with the graphic'}: the updates in place keep their marks, the seeks back rewind, and every frame is the build from the load's`, async () => {
      const load = await frames(clip(remake), 'load');
      const watch = await frames(clip(remake), 'watch');
      expect(watch.out).toEqual(load.out);
      expect(watch.plan.candidates).toHaveLength(6);
      expect(watch.counts.rewind).toBeGreaterThanOrEqual(5);
      expect(watch.counts.miss).toBe(0);
      expect(buildSteps(watch.counts)).toBeLessThan(buildSteps(load.counts));
      // The test mode compares the walk's marks and places with the builds'.
      const check = await frames(clip(remake), 'check');
      expect(check.out).toEqual(load.out);
    });
  }

  test('a loop kept over a target a later render disposes: a rewind from after the disposal to a mark before it misses, and every frame is the build from the load’s', async () => {
    const load = await frames(keptOverDisposed, 'load');
    const watch = await frames(keptOverDisposed, 'watch');
    expect(watch.out).toEqual(load.out);
    expect(watch.counts.miss).toBeGreaterThanOrEqual(1);
  });

  test('a loop kept over a render that moves the video: the target stands where its video does, so a rewind across the move misses, and every frame is the build from the load’s', async () => {
    const load = await frames(keptOverMoved, 'load');
    const watch = await frames(keptOverMoved, 'watch');
    expect(watch.out).toEqual(load.out);
    expect(watch.counts.miss).toBeGreaterThanOrEqual(1);
    expect(watch.counts.rewind).toBeGreaterThanOrEqual(1);
  });

  test('an object of a media target’s shape without its brand is a target that is not a node: no mark, and every frame is the build from the load’s', async () => {
    const load = await frames(lookalike, 'load');
    const watch = await frames(lookalike, 'watch');
    expect(watch.out).toEqual(load.out);
    expect(watch.counts.rewind ?? 0).toBe(0);
  });
});
