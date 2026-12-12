import { defineGraphic, gdd } from '@taktful/schema';
import { set } from '@taktful/tempo';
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
