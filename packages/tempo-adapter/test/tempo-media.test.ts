import { defineGraphic, gdd } from '@taktful/schema';
import {
  drawEachWrite,
  drawTarget,
  drawVerdict,
  fromTo,
  loop,
  par,
  set,
} from '@taktful/tempo';
import { createMedia, mediaTime } from '@taktful/tempo/media';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { GraphicController } from '@taktful/core';
import { createTempoGraphic } from '../src/tempo.ts';

// A media target in export (§9 of the item 11 stage 2 design): the seek
// check waits for the verdict on the element, which it lists beside the
// canvases, and an element a media target draws that is not on the stage
// fails the seek, named from the program's targets.

const descriptor = defineGraphic({
  id: 'media-test',
  name: 'Media test',
  schema: gdd.object({}),
  supportsNonRealTime: true,
});

const nonRealTime = {
  renderType: 'non-realtime',
  renderCharacteristics: {},
} as never;

const graphics: GraphicController<typeof descriptor, unknown>[] = [];
/** The fake elements' seek timers, cancelled before the page is torn down. */
const timers = new Set<ReturnType<typeof setTimeout>>();
let errors: unknown[];
beforeEach(() => {
  errors = [];
  vi.spyOn(console, 'error').mockImplementation((e: unknown) => {
    errors.push(e);
  });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  // No observer: the reads at each record decide whether it is rendered.
  vi.stubGlobal('IntersectionObserver', undefined);
});
afterEach(async () => {
  for (const g of graphics.splice(0)) await g.dispose().catch(() => {});
  for (const id of timers) clearTimeout(id);
  timers.clear();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A <video> with data, 4 s, whose seeks reach seeked after 20 ms. */
function video(): HTMLVideoElement & { seeks: number[] } {
  const v = document.createElement('video') as HTMLVideoElement & {
    seeks: number[];
  };
  let t = 0;
  v.seeks = [];
  Object.defineProperties(v, {
    readyState: { get: () => 2 },
    duration: { get: () => 4 },
    paused: { get: () => true },
    seeking: { get: () => false },
    checkVisibility: { value: () => true },
    currentTime: {
      get: () => t,
      set(x: number) {
        t = x;
        v.seeks.push(x);
        const later = (type: string, ms: number) => {
          const id = setTimeout(() => {
            timers.delete(id);
            v.dispatchEvent(new Event(type));
          }, ms);
          timers.add(id);
        };
        later('seeking', 0);
        later('seeked', 20);
      },
    },
  });
  return v;
}

function make(onStage: boolean) {
  const host = document.createElement('div');
  document.body.append(host);
  const el = video();
  const graphic = createTempoGraphic(host, descriptor, {
    url: 'https://renderer.example/media-test.mjs',
    setup(g) {
      if (onStage) g.stage.append(el);
      else document.body.append(el);
      const media = createMedia(el, { frameRate: 25, frames: 100 });
      return {
        render() {},
        take: () => mediaTime(media),
        teardown: () => media.dispose(),
      } as never;
    },
  });
  graphics.push(graphic as never);
  return { graphic, el };
}

const schedule = (...actions: [number, string][]) =>
  ({
    schedule: actions.map(([timestamp, type]) => ({
      timestamp,
      action: { type, params: {} },
    })),
  }) as never;

describe('a media target in export', () => {
  test('the seek waits for the frame: it answers once the element is sought to the frame centre', async () => {
    const { graphic, el } = make(true);
    await graphic.load(nonRealTime);
    await graphic.setActionsSchedule(schedule([0, 'playAction']));
    const r = (await graphic.goToTime({ timestamp: 1000 } as never)) as {
      statusCode: number;
    };
    expect(r.statusCode).toBe(200);
    expect(el.seeks.at(-1)).toBe(25.5 / 25);
  });

  test('an element off the stage is named, not skipped', async () => {
    const { graphic } = make(false);
    await graphic.load(nonRealTime);
    await graphic.setActionsSchedule(schedule([0, 'playAction']));
    const r = (await graphic.goToTime({ timestamp: 1000 } as never)) as {
      statusCode: number;
      statusMessage?: string;
    };
    expect(r.statusCode).toBe(500);
    expect(r.statusMessage).toMatch(
      /tempo: a media target of "media-test" draws <video>, which is outside the graphic: export waits only for elements on the graphic's stage/
    );
  });

  test('a set() hold on the target in export', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const el = video();
    const graphic = createTempoGraphic(host, descriptor, {
      url: 'https://renderer.example/media-hold.mjs',
      setup(g) {
        g.stage.append(el);
        const media = createMedia(el, { frameRate: 25 });
        return {
          render() {},
          take: () => set(media, { time: 2000 }),
          teardown: () => media.dispose(),
        } as never;
      },
    });
    graphics.push(graphic as never);
    await graphic.load(nonRealTime);
    await graphic.setActionsSchedule(schedule([0, 'playAction']));
    const r = (await graphic.goToTime({ timestamp: 500 } as never)) as {
      statusCode: number;
    };
    expect(r.statusCode).toBe(200);
    expect(el.seeks.at(-1)).toBe(50.5 / 25);
  });
});

// Item 224: both export checks find a media target by its brand, not its
// shape.
describe('the export checks find a media target by its brand (item 224)', () => {
  test('an object of a media target’s shape off the stage is not named as a media target', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    // Drawn after every write, with an element off the stage that carries
    // a verdict key, and no brand.
    const el = document.createElement('div');
    const verdict = () => Promise.resolve(undefined);
    (el as unknown as Record<symbol, unknown>)[drawVerdict] = verdict;
    document.body.append(el);
    const target = {
      x: 0,
      element: el,
      [drawEachWrite]: true as const,
      [drawVerdict]: verdict,
      [drawTarget]() {
        el.textContent = String(Math.round(target.x));
      },
    };
    const graphic = createTempoGraphic(host, descriptor, {
      url: 'https://renderer.example/media-lookalike.mjs',
      setup() {
        return {
          render() {},
          take: () =>
            fromTo(
              target,
              { x: 0 },
              { x: 100, duration: 1000, ease: 'linear' }
            ),
        } as never;
      },
    });
    graphics.push(graphic as never);
    await graphic.load(nonRealTime);
    await graphic.setActionsSchedule(schedule([0, 'playAction']));
    const r = (await graphic.goToTime({ timestamp: 500 } as never)) as {
      statusCode: number;
    };
    expect(r.statusCode).toBe(200);
    expect(el.textContent).toBe('50');
  });

  const texted = defineGraphic({
    id: 'media-kept',
    name: 'Media kept',
    schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
    supportsNonRealTime: true,
  });

  /**
   * A clip timed by a whileOnAir() loop every update keeps; the render for
   * 'B' disposes the target, or takes its video out of the page. With
   * `box`, the loop also holds an attribute on an element the render for
   * 'B' takes out of the page.
   */
  async function keptOver(what: 'disposed' | 'out of the page', box = false) {
    const host = document.createElement('div');
    document.body.append(host);
    const el = video();
    const div = document.createElement('div');
    const graphic = createTempoGraphic(host, texted, {
      url: 'https://renderer.example/media-kept.mjs',
      setup(g) {
        g.stage.append(el, div);
        const media = createMedia(el, { frameRate: 25, frames: 100 });
        return {
          render(data: { text: string }) {
            // A render for 'A' puts the video and the box back: the plan's
            // walk may have performed the one for 'B' before a seek back.
            if (data.text !== 'B') g.stage.append(el, div);
            else {
              div.remove();
              if (what === 'disposed') media.dispose();
              else el.remove();
            }
          },
          whileOnAir: () =>
            box
              ? loop(
                  par(mediaTime(media), set(div, { 'attr:data-loop': 'on' }))
                )
              : loop(mediaTime(media)),
          update: () => ({ whileOnAir: 'keep' as const }),
          teardown: () => media.dispose(),
        } as never;
      },
    });
    graphics.push(graphic as never);
    await graphic.load({
      renderType: 'non-realtime',
      renderCharacteristics: { v_tempoKeptLoops: 'check' },
    } as never);
    await graphic.setActionsSchedule({
      schedule: [
        { timestamp: 10, action: { type: 'playAction', params: {} } },
        {
          timestamp: 610,
          action: { type: 'updateAction', params: { data: { text: 'B' } } },
        },
      ],
    } as never);
    const answers: { statusCode: number; statusMessage?: string }[] = [];
    for (const timestamp of [300, 1000]) {
      answers.push(
        (await graphic.goToTime({ timestamp } as never)) as {
          statusCode: number;
          statusMessage?: string;
        }
      );
    }
    return answers;
  }

  const kept = (list: string, box = false) =>
    `tempo: at 1000 ms the whileOnAir() loop of "media-kept" is animating ${list}, and none of its targets is shown: the update in place at 610 ms kept the loop (whileOnAir: 'keep'), and after its render() ${box ? 'each element it animates was out of the page, and ' : ''}each media target it animates was disposed or its element out of the page. ` +
    "Leave whileOnAir out (or 'restart') to build the loop again over the new targets, or have render() keep them. " +
    'See https://taktful.github.io/taktful/#/tempo-graphics/stage-watch.';

  test('a loop kept over a media target a render disposes is reported', async () => {
    expect(await keptOver('disposed')).toEqual([
      { statusCode: 200 },
      {
        statusCode: 500,
        statusMessage: kept('the media target of video (disposed)'),
      },
    ]);
  });

  test('a loop kept over a media target whose video a render takes out of the page is reported', async () => {
    expect(await keptOver('out of the page')).toEqual([
      { statusCode: 200 },
      { statusCode: 500, statusMessage: kept('the media target of video') },
    ]);
  });

  test('a loop kept over a media target and an element is reported with both', async () => {
    expect(await keptOver('disposed', true)).toEqual([
      { statusCode: 200 },
      {
        statusCode: 500,
        statusMessage: kept('the media target of video (disposed), div', true),
      },
    ]);
  });
});
