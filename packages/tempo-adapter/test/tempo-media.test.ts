import { defineGraphic, gdd } from '@taktful/schema';
import {
  drawEachWrite,
  drawTarget,
  drawVerdict,
  type DrawInfo,
  fromTo,
  loop,
  set,
  timeline,
  to,
} from '@taktful/tempo';
import { createMedia, mediaTime, type Media } from '@taktful/tempo/media';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Graphic, GraphicController } from '@taktful/core';
import { createTempoGraphic } from '../src/tempo.ts';
import { manualClock } from './support/harness.ts';
import { at, exportOf, type Data, type O } from './support/probes.ts';

// An export plays no video or audio (item 370). A media target known at
// load refuses the load: one the rest animation binds, or one whose element
// stands on the stage after the load's render. One first bound later fails
// the step that binds it, and that refusal leaves the frames before the step
// alone. A refused placement never draws its clip, whichever frame is sought
// next.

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

/**
 * A <video> with data, 4 s, whose seeks reach seeked after 20 ms; with
 * `readyState` 0 one with no data, and with `seeked` false one whose seeks
 * never finish.
 */
function video({
  tag = 'video',
  readyState = 2,
  seeked = true,
} = {}): HTMLVideoElement & {
  seeks: number[];
} {
  const v = document.createElement(tag) as HTMLVideoElement & {
    seeks: number[];
  };
  let t = 0;
  v.seeks = [];
  Object.defineProperties(v, {
    readyState: { get: () => readyState },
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
        if (seeked) later('seeked', 20);
      },
    },
  });
  return v;
}

const schedule = (...actions: [number, string][]) =>
  ({
    schedule: actions.map(([timestamp, type]) => ({
      timestamp,
      action: { type, params: {} },
    })),
  }) as never;

/** What export tells the author to do about a media target. */
const remedy =
  "and an export plays no video or audio: set supportsNonRealTime: false in the manifest, or make no media target when graphic.renderType is 'non-realtime', and show a still image there (see https://taktful.github.io/taktful/#/loading/video-export)";

/**
 * `el`, with a getter of its own for `key` that throws from read `from` on.
 * happy-dom's own reads, where a browser has none, get the value.
 */
const broken = <E extends object>(el: E, key: string, from = 1): E => {
  const value: unknown = Reflect.get(el, key);
  let reads = 0;
  return Object.defineProperty(el, key, {
    get() {
      const caller = new Error().stack?.split('\n')[2];
      if (caller?.includes('/happy-dom/') || ++reads < from) return value;
      throw new Error(`broken ${key}`);
    },
  });
};
/** Reads of an element that the page can break. */
const breaks: [string, (el: HTMLVideoElement) => HTMLVideoElement][] = [
  ['id', (el) => broken(el, 'id')],
  ['localName', (el) => broken(el, 'localName')],
  ['localName, from its second read on,', (el) => broken(el, 'localName', 2)],
  ['nodeType', (el) => broken(el, 'nodeType')],
];

/** A graphic of `setup`, with its host in the page. */
function graphicOf(setup: (g: Graphic<typeof descriptor>) => object) {
  const host = document.createElement('div');
  document.body.append(host);
  const graphic = createTempoGraphic(host, descriptor, {
    url: 'https://renderer.example/media-test.mjs',
    setup: setup as never,
  });
  graphics.push(graphic as never);
  return graphic;
}

const clipOf = (el: HTMLMediaElement) =>
  createMedia(el, { frameRate: 25, frames: 100, timeoutMs: 100 });

/** Notes every draw the timeline asks of `media`, in `draws`. */
function spyDraws(media: Media, draws: DrawInfo[]) {
  const target = media as unknown as {
    [drawTarget](info: DrawInfo): void;
  };
  const draw = target[drawTarget].bind(media);
  target[drawTarget] = (info) => {
    draws.push({ ...info });
    draw(info);
  };
}

describe('a load refused for its media (item 370)', () => {
  const onStage = '"media-test" has a media target on';

  test('a target on the stage: 400, naming the element and what to do instead', async () => {
    const teardown = vi.fn();
    const graphic = graphicOf((g) => {
      const el = video();
      el.id = 'clip';
      g.stage.append(el);
      const media = clipOf(el);
      return {
        render() {},
        take: () => mediaTime(media),
        teardown() {
          media.dispose();
          teardown();
        },
      };
    });
    expect(await graphic.load(nonRealTime)).toEqual({
      statusCode: 400,
      statusMessage: `tempo: ${onStage} <video#clip>, ${remedy}`,
    });
    // Nothing of it is left to seek.
    const schedule200 = await graphic
      .setActionsSchedule(schedule([0, 'playAction']))
      .then(
        () => 200,
        () => 'refused'
      );
    expect(schedule200).toBe('refused');
    await graphic.dispose();
    expect(teardown).toHaveBeenCalledTimes(1);
  });

  test('a target the first render makes', async () => {
    const graphic = graphicOf((g) => ({
      render() {
        const el = video();
        g.stage.replaceChildren(el);
        clipOf(el);
      },
      take: () => undefined,
    }));
    expect(await graphic.load(nonRealTime)).toEqual({
      statusCode: 400,
      statusMessage: `tempo: ${onStage} <video>, ${remedy}`,
    });
  });

  test('a target the rest animation binds, its element off the stage', async () => {
    const graphic = graphicOf(() => {
      const el = video();
      const media = clipOf(el);
      return {
        render() {},
        rest: () => set(media, { time: 400 }),
        take: () => undefined,
      };
    });
    expect(await graphic.load(nonRealTime)).toEqual({
      statusCode: 400,
      statusMessage: `tempo: rest() of "media-test" animates a media target on <video>, ${remedy}`,
    });
  });

  test('an <audio> on the stage: 400, named', async () => {
    const graphic = graphicOf((g) => {
      const el = video({ tag: 'audio' });
      el.id = 'sting';
      g.stage.append(el);
      clipOf(el);
      return { render() {}, take: () => undefined };
    });
    expect(await graphic.load(nonRealTime)).toEqual({
      statusCode: 400,
      statusMessage: `tempo: ${onStage} <audio#sting>, ${remedy}`,
    });
  });

  for (const [where, says] of [
    ['on the stage', `${onStage} <video>`],
    [
      'bound by rest()',
      'rest() of "media-test" animates a media target on <video>',
    ],
  ] as const) {
    test.each(breaks)(
      `an element whose %s throws, ${where}: 400 with the bare tag`,
      async (_key, breakIt) => {
        const graphic = graphicOf((g) => {
          const el = video();
          const media = clipOf(el);
          if (where === 'on the stage') g.stage.append(el);
          breakIt(el);
          return {
            render() {},
            rest: () =>
              where === 'on the stage' ? undefined : set(media, { time: 400 }),
            take: () => undefined,
          };
        });
        expect(await graphic.load(nonRealTime)).toEqual({
          statusCode: 400,
          statusMessage: `tempo: ${says}, ${remedy}`,
        });
      }
    );
  }

  // Its seeks aren't checked, so nothing refuses a target made later.
  test('a graphic with a seek() of its own: 400 for a target on the stage, 200 for one its seek() makes', async () => {
    let media: Media | undefined;
    const make = (g: Graphic<typeof descriptor>, late: boolean) => {
      const el = video();
      g.stage.append(el);
      media = late ? undefined : clipOf(el);
      return {
        render() {},
        seek: () => void (media ??= clipOf(el)),
        take: () => undefined,
      };
    };
    expect(await graphicOf((g) => make(g, false)).load(nonRealTime)).toEqual({
      statusCode: 400,
      statusMessage: `tempo: ${onStage} <video>, ${remedy}`,
    });
    const graphic = graphicOf((g) => make(g, true));
    expect(await graphic.load(nonRealTime)).toEqual({ statusCode: 200 });
    expect(media).toBeUndefined();
    await graphic.setActionsSchedule(schedule([200, 'playAction']));
    for (const timestamp of [300, 100]) {
      expect(await graphic.goToTime({ timestamp } as never)).toEqual({
        statusCode: 200,
      });
      expect(media).toBeDefined();
    }
  });

  test('a target the rest animation binds is refused before build()', async () => {
    const build = vi.fn();
    const render = vi.fn();
    const graphic = graphicOf(() => {
      const media = clipOf(video());
      return {
        build,
        render,
        rest: () => set(media, { time: 400 }),
        take: () => undefined,
      };
    });
    expect((await graphic.load(nonRealTime)).statusCode).toBe(400);
    expect(build).not.toHaveBeenCalled();
    expect(render).not.toHaveBeenCalled();
  });

  test('a video without a target, and one whose target setup() disposed: 200', async () => {
    const graphic = graphicOf((g) => {
      const plain = video();
      const disposed = video();
      g.stage.append(plain, disposed);
      clipOf(disposed).dispose();
      return { render() {}, take: () => undefined };
    });
    expect(await graphic.load(nonRealTime)).toEqual({ statusCode: 200 });
    await graphic.setActionsSchedule(schedule([0, 'playAction']));
    expect(await graphic.goToTime({ timestamp: 100 } as never)).toEqual({
      statusCode: 200,
    });
  });
});

describe('a step that binds a media target fails (item 370)', () => {
  /** A clip whose element the load's check does not find. */
  type Where = 'off the stage' | 'in a shadow root of its own';
  const hidden = (box: HTMLElement, where: Where) => {
    const el = video();
    if (where === 'in a shadow root of its own') {
      const inner = document.createElement('div');
      box.append(inner);
      inner.attachShadow({ mode: 'open' }).append(el);
    }
    return { el, media: clipOf(el) };
  };
  const fade = (box: HTMLElement, duration = 100) =>
    fromTo(box, { opacity: 0 }, { opacity: 1, duration, ease: 'linear' });

  /** The same timeline each time: play 10, update 610 to B, stop 1210. */
  const actions = [
    at(10, 'playAction'),
    at(610, 'updateAction', { data: { text: 'B' } }),
    at(810, 'customAction', { id: 'flash' }),
    at(1210, 'stopAction'),
  ];
  type Bind = (
    media: Media,
    box: HTMLElement
  ) => ReturnType<NonNullable<O['hooks']>>;
  const cases: { what: string; failsAt: number; hooks: Bind }[] = [
    {
      what: 'the take',
      failsAt: 10,
      hooks: (media) => ({ take: () => mediaTime(media) }),
    },
    {
      what: 'a later child of the take, a set() hold',
      failsAt: 10,
      hooks: (media, box) => ({
        take: () =>
          timeline()
            .add(fade(box))
            .add(set(media, { time: 2000 }), 900),
      }),
    },
    {
      what: 'whileOnAir()',
      failsAt: 10,
      hooks: (media) => ({ whileOnAir: () => loop(mediaTime(media)) }),
    },
    {
      what: 'whileOnAir() of new data',
      failsAt: 610,
      hooks: (media, box) => ({
        whileOnAir: (data: Data) =>
          data.text === 'B' ? loop(mediaTime(media)) : loop(fade(box, 300)),
        update: () => ({}),
      }),
    },
    {
      what: "an update's out()",
      failsAt: 610,
      hooks: (media) => ({ update: () => ({ out: () => mediaTime(media) }) }),
    },
    {
      what: "an update's in()",
      failsAt: 610,
      hooks: (media) => ({ update: () => ({ in: () => mediaTime(media) }) }),
    },
    {
      what: "an update's onAir()",
      failsAt: 610,
      hooks: (media) => ({
        update: () => ({ onAir: () => mediaTime(media) }),
      }),
    },
    {
      what: 'a custom action',
      failsAt: 810,
      hooks: (media) => ({
        actions: { flash: () => mediaTime(media), nothing: () => undefined },
      }),
    },
    {
      what: 'the takeout, which is no cut',
      failsAt: 1210,
      hooks: (media) => ({ takeout: () => mediaTime(media) }),
    },
  ];

  for (const where of [
    'off the stage',
    'in a shadow root of its own',
  ] as const) {
    test.each(cases)(
      `$what, its element ${where}: 500 from the step on, 200 before it, in any order`,
      async ({ hooks, failsAt }) => {
        for (const mode of ['check', 'watch', 'load', undefined] as const) {
          for (const order of [
            [5, failsAt - 1, failsAt, 2000, failsAt - 1, 5, failsAt],
            [2000, failsAt - 1, 5, 2000],
          ]) {
            const drops: unknown[] = [];
            const clips: ReturnType<typeof hidden>[] = [];
            const draws: DrawInfo[] = [];
            const g = await exportOf(
              {
                hooks: (box) => {
                  const clip = hidden(box, where);
                  clips.push(clip);
                  spyDraws(clip.media, draws);
                  return hooks(clip.media, box);
                },
              },
              actions,
              mode,
              drops
            );
            const made = [...clips[0]!.el.seeks];
            for (const t of order) {
              expect(
                await g.nrt.graphic.goToTime({ timestamp: t }),
                `${mode}: ${t} of ${order.join(', ')}`
              ).toEqual(
                t < failsAt
                  ? { statusCode: 200 }
                  : {
                      statusCode: 500,
                      statusMessage: `tempo: at ${failsAt} ms "tempo-test" animates a media target on <video>, ${remedy}`,
                    }
              );
            }
            expect(drops, `${mode}: drops`).toEqual([]);
            // The clip is never drawn: no seek but the making's own.
            expect(draws, `${mode}: draws`).toEqual([]);
            for (const x of clips[0]!.el.seeks) expect(x).toBe(0.02);
            expect(made.length).toBeLessThanOrEqual(1);
          }
        }
      }
    );
  }

  test('the frames before the step are those of the graphic without the clip', async () => {
    const hooks =
      (clip: boolean): O['hooks'] =>
      (box) => ({
        whileOnAir: (data: Data) =>
          clip && data.text === 'B'
            ? loop(mediaTime(hidden(box, 'off the stage').media))
            : loop(fade(box, 300)),
        update: () => ({}),
      });
    const list = [
      at(10, 'playAction'),
      at(400, 'updateAction', { data: { text: 'C' } }),
      at(800, 'updateAction', { data: { text: 'D' } }),
      at(1200, 'updateAction', { data: { text: 'B' } }),
    ];
    const g = await exportOf({ hooks: hooks(true) }, list, 'watch');
    const still = await exportOf({ hooks: hooks(false) }, list, 'load');
    for (const t of [1100, 1500, 900, 450, 1199, 1200, 850, 100]) {
      const answer = await g.nrt.graphic.goToTime({ timestamp: t });
      expect(answer.statusCode, `${t}`).toBe(t < 1200 ? 200 : 500);
      if (t < 1200) expect(g.nrt.styles(), `${t}`).toBe(await still(t));
    }
  });
});

describe('a refused placement leaves the program (item 370)', () => {
  const refused = (t: number) => ({
    statusCode: 500,
    statusMessage: `tempo: at ${t} ms "media-test" animates a media target on <video>, ${remedy}`,
  });
  const fade = (el: HTMLElement, duration = 1000) =>
    fromTo(el, { opacity: 0 }, { opacity: 1, duration, ease: 'linear' });

  // The take makes its target, on a video the stage holds, at 1600 ms: a
  // draw of it would seek the video to 1.62 s.
  const takes = {
    'the clip alone': (media: Media) => mediaTime(media),
    'the clip beside another track': (media: Media, label: HTMLElement) =>
      timeline().add(fade(label), 0).add(mediaTime(media), 0),
  };
  for (const [what, take] of Object.entries(takes)) {
    for (const readyState of [2, 0]) {
      for (const order of [
        [100, 300, 0, 200, 199],
        [300, 100, 200, 0, 1000, 199],
      ]) {
        test(`${what}, ${readyState ? 'loaded' : 'with no data'}, seeks ${order.join(', ')}: its target is never drawn`, async () => {
          const draws: DrawInfo[] = [];
          const el = video({ readyState });
          let label!: HTMLElement;
          let media: Media | undefined;
          const graphic = graphicOf((g) => {
            label = document.createElement('p');
            g.stage.append(el, label);
            return {
              render() {},
              take: () => {
                if (!media) {
                  media = clipOf(el);
                  media.time = 1600;
                  spyDraws(media, draws);
                }
                return take(media, label);
              },
              teardown: () => media?.dispose(),
            };
          });
          expect(await graphic.load(nonRealTime)).toEqual({ statusCode: 200 });
          await graphic.setActionsSchedule(schedule([200, 'playAction']));
          for (const timestamp of order) {
            expect(
              await graphic.goToTime({ timestamp } as never),
              `${timestamp}`
            ).toEqual(timestamp < 200 ? { statusCode: 200 } : refused(200));
            if (timestamp < 200) {
              expect(label.style.opacity, `${timestamp}`).toBe('');
            }
          }
          expect(media!.time).toBe(1600);
          await graphic.dispose();
          expect(draws).toEqual([]);
          expect(el.seeks.filter((x) => x !== 0.02)).toEqual([]);
        });
      }
    }
  }

  test('one over earlier animations: they go on as if it had not been placed', async () => {
    const seen = async (withClip: boolean) => {
      const draws: DrawInfo[] = [];
      let label!: HTMLElement;
      const graphic = graphicOf((g) => {
        label = document.createElement('p');
        g.stage.append(label);
        const media = withClip ? clipOf(video()) : undefined;
        if (media) spyDraws(media, draws);
        return {
          render() {},
          take: () => fade(label),
          takeout: () => {
            const out = to(label, {
              opacity: 0,
              duration: 400,
              ease: 'linear',
            });
            return media
              ? timeline().add(out, 0).add(mediaTime(media), 0)
              : out;
          },
        };
      });
      expect(await graphic.load(nonRealTime)).toEqual({ statusCode: 200 });
      await graphic.setActionsSchedule(
        schedule([200, 'playAction'], [1500, 'stopAction'])
      );
      const frames: [number, string][] = [];
      for (const timestamp of [700, 1600, 450, 1499, 0, 1500, 700]) {
        const answer = await graphic.goToTime({ timestamp } as never);
        if (withClip && timestamp >= 1500)
          expect(answer).toEqual(refused(1500));
        else expect(answer).toEqual({ statusCode: 200 });
        if (timestamp < 1500) frames.push([timestamp, label.style.opacity]);
      }
      expect(draws).toEqual([]);
      return frames;
    };
    const frames = await seen(true);
    expect(frames).toEqual(await seen(false));
    expect(frames[0]).toEqual([700, '0.5']);
  });

  test('one another target fails to draw under: refused for its media, never drawn', async () => {
    const draws: DrawInfo[] = [];
    const graphic = graphicOf(() => {
      const media = clipOf(video());
      spyDraws(media, draws);
      // Fails its second draw at the takeout's time: the one place() makes
      // before it binds, after the write before the hook.
      let at600 = 0;
      const other = {
        x: 0,
        [drawEachWrite]: true as const,
        [drawTarget](info: DrawInfo) {
          if (info.time === 600 && ++at600 === 2) throw new Error('no context');
        },
      };
      return {
        render() {},
        take: () => fromTo(other, { x: 0 }, { x: 1, duration: 100 }),
        takeout: () => mediaTime(media),
      };
    });
    expect(await graphic.load(nonRealTime)).toEqual({ statusCode: 200 });
    await graphic.setActionsSchedule(
      schedule([200, 'playAction'], [600, 'stopAction'])
    );
    expect(await graphic.goToTime({ timestamp: 700 } as never)).toEqual(
      refused(600)
    );
    expect(await graphic.goToTime({ timestamp: 300 } as never)).toEqual({
      statusCode: 200,
    });
    expect(draws).toEqual([]);
  });

  test('a rest animation that first binds one after a takeout: seeks fail from the reset on', async () => {
    const graphic = graphicOf((g) => {
      const label = document.createElement('p');
      g.stage.append(label);
      let media: Media | undefined;
      return {
        render() {},
        rest: () => media && set(media, { time: 400 }),
        take: () => fade(label, 100),
        takeout: () => {
          media ??= clipOf(video());
          return fade(label, 100);
        },
      };
    });
    expect(await graphic.load(nonRealTime)).toEqual({ statusCode: 200 });
    await graphic.setActionsSchedule(
      schedule([200, 'playAction'], [600, 'stopAction'])
    );
    expect(await graphic.goToTime({ timestamp: 800 } as never)).toEqual({
      statusCode: 500,
      statusMessage: `tempo: rest() of "media-test", after the reset at 700 ms, animates a media target on <video>, ${remedy}`,
    });
  });

  // The search for a media target passes over a target it can't read, here a
  // proxy whose prototype throws once it is animated. An error there would
  // replace the refusal, or cut the takeout. A failed pre-bind draw that survives
  // replay stops the seek before the media check (item 367).
  describe.each([
    ['default', {}],
    ['whole', { v_tempoPlanning: 'whole' }],
  ])(
    'a takeout of a target that breaks instanceof, %s planning',
    (planning, more) => {
      test.each([
        { clip: true, drawFails: true },
        { clip: true, drawFails: false },
        { clip: false, drawFails: true },
        { clip: false, drawFails: false },
        { clip: true, drawFails: 'always' },
        { clip: false, drawFails: 'always' },
      ])(
        'with a clip: $clip, another target fails to draw: $drawFails',
        async ({ clip, drawFails }) => {
          const draws: DrawInfo[] = [];
          let built = false;
          const odd = new Proxy(
            { x: 0 },
            {
              getPrototypeOf(t) {
                if (built) throw new Error('prototype');
                return Reflect.getPrototypeOf(t);
              },
            }
          );
          // Fails the one draw place() makes before it binds, or each from then.
          let armed = false;
          const other = {
            x: 0,
            [drawEachWrite]: true as const,
            [drawTarget](info: DrawInfo) {
              if (!armed) return;
              if (drawFails !== 'always') {
                if (info.time !== 500) return;
                armed = false;
              }
              throw new Error('no context');
            },
          };
          const graphic = graphicOf(() => {
            const out = timeline().to(odd, { x: 1, duration: 200 }, 0);
            if (clip) {
              const media = clipOf(video());
              spyDraws(media, draws);
              out.add(mediaTime(media), 0);
            }
            built = true;
            return {
              render() {},
              take: () => fromTo(other, { x: 0 }, { x: 1, duration: 100 }),
              takeout: () => {
                armed = drawFails !== false;
                return out;
              },
            };
          });
          expect(
            await graphic.load({
              renderType: 'non-realtime',
              renderCharacteristics: more,
            } as never)
          ).toEqual({ statusCode: 200 });
          await graphic.setActionsSchedule(
            schedule([200, 'playAction'], [500, 'stopAction'])
          );
          // By default a seek plans no further: nothing is armed yet.
          let sought = planning === 'whole';
          for (const timestamp of [300, 500, 550, 300, 800]) {
            expect(
              await graphic.goToTime({ timestamp } as never),
              `${timestamp}`
            ).toEqual(
              drawFails === 'always' && (sought || timestamp >= 500)
                ? {
                    statusCode: 500,
                    statusMessage: expect.stringContaining('draw: no context'),
                  }
                : clip && timestamp >= 500
                  ? refused(500)
                  : { statusCode: 200 }
            );
            sought = true;
          }
          // A failure drawn past is logged, once.
          if (!clip && drawFails === true) {
            const { calls } = vi.mocked(console.error).mock;
            expect(
              calls.filter(
                ([message, error]) =>
                  String(message).includes('failed to draw') &&
                  String(error).includes('no context')
              )
            ).toHaveLength(1);
          }
          expect(draws).toEqual([]);
          expect(errors.map(String).join()).not.toContain('could not start');
        }
      );
    }
  );

  // The message reads the element, whose properties may be getters of the
  // page's.
  for (const where of ['take', 'takeout'] as const) {
    test.each(breaks)(
      `an element whose %s throws, in the ${where}: refused with the bare tag, and never drawn`,
      async (_key, breakIt) => {
        const draws: DrawInfo[] = [];
        const graphic = graphicOf(() => {
          let media: Media | undefined;
          const play = () => {
            if (!media) {
              const el = video();
              media = clipOf(el);
              breakIt(el);
              spyDraws(media, draws);
            }
            return mediaTime(media);
          };
          return {
            render() {},
            take: () => (where === 'take' ? play() : undefined),
            takeout: () => (where === 'takeout' ? play() : undefined),
            teardown: () => media?.dispose(),
          };
        });
        expect(await graphic.load(nonRealTime)).toEqual({ statusCode: 200 });
        await graphic.setActionsSchedule(
          schedule([200, 'playAction'], [500, 'stopAction'])
        );
        const from = where === 'take' ? 200 : 500;
        for (const timestamp of [100, 200, 100, 500, 0]) {
          expect(
            await graphic.goToTime({ timestamp } as never),
            `${timestamp}`
          ).toEqual(timestamp < from ? { statusCode: 200 } : refused(from));
        }
        expect(draws).toEqual([]);
        expect(errors.map(String).join()).not.toContain('could not start');
      }
    );
  }

  test('an object createMedia() takes for a video, whose name can no longer be read: refused, and never drawn', async () => {
    const draws: DrawInfo[] = [];
    const graphic = graphicOf(() => {
      const el = Object.assign(new EventTarget(), {
        localName: 'video',
        readyState: 0,
        play: () => Promise.resolve(),
        pause() {},
      });
      const media = clipOf(el as unknown as HTMLVideoElement);
      broken(el, 'localName');
      spyDraws(media, draws);
      return { render() {}, take: () => mediaTime(media) };
    });
    expect(await graphic.load(nonRealTime)).toEqual({ statusCode: 200 });
    await graphic.setActionsSchedule(schedule([200, 'playAction']));
    for (const timestamp of [100, 300, 0]) {
      expect(await graphic.goToTime({ timestamp } as never)).toEqual(
        timestamp < 200
          ? { statusCode: 200 }
          : {
              statusCode: 500,
              statusMessage: `tempo: at 200 ms "media-test" animates a media target on <video or audio>, ${remedy}`,
            }
      );
    }
    expect(draws).toEqual([]);
  });

  test('a custom element whose own localName says video: refused, and never drawn', async () => {
    const draws: DrawInfo[] = [];
    const graphic = graphicOf(() => {
      const el = Object.assign(
        Object.defineProperty(
          document.createElement('hls-video'),
          'localName',
          {
            value: 'video',
          }
        ),
        { readyState: 0, play: () => Promise.resolve(), pause() {} }
      );
      const media = clipOf(el as unknown as HTMLVideoElement);
      spyDraws(media, draws);
      return { render() {}, take: () => mediaTime(media) };
    });
    expect(await graphic.load(nonRealTime)).toEqual({ statusCode: 200 });
    await graphic.setActionsSchedule(schedule([200, 'playAction']));
    for (const timestamp of [100, 300, 0]) {
      expect(await graphic.goToTime({ timestamp } as never)).toEqual(
        timestamp < 200
          ? { statusCode: 200 }
          : {
              statusCode: 500,
              statusMessage: `tempo: at 200 ms "media-test" animates a media target on <hls-video>, ${remedy}`,
            }
      );
    }
    expect(draws).toEqual([]);
  });

  for (const where of ['build', 'render'] as const) {
    test(`a rest animation that first binds one made in ${where}(): the load answers 200, every seek 500, naming rest()`, async () => {
      const draws: DrawInfo[] = [];
      const graphic = graphicOf(() => {
        let media: Media | undefined;
        const make = () => {
          if (media) return;
          media = clipOf(video());
          spyDraws(media, draws);
        };
        return {
          build: () => where === 'build' && make(),
          render: () => void (where === 'render' && make()),
          rest: () => media && set(media, { time: 400 }),
          take: () => undefined,
        };
      });
      expect(await graphic.load(nonRealTime)).toEqual({ statusCode: 200 });
      await graphic.setActionsSchedule(schedule([200, 'playAction']));
      for (const timestamp of [0, 300, 100]) {
        expect(await graphic.goToTime({ timestamp } as never)).toEqual({
          statusCode: 500,
          statusMessage: `tempo: rest() of "media-test", before the first scheduled action, animates a media target on <video>, ${remedy}`,
        });
      }
      expect(draws).toEqual([]);
    });
  }

  test('a schedule set after a seek is rejected with the message, and the earlier one keeps answering', async () => {
    const graphic = graphicOf((g) => {
      const label = document.createElement('p');
      g.stage.append(label);
      const media = clipOf(video());
      return {
        render() {},
        take: () => fade(label),
        takeout: () => mediaTime(media),
      };
    });
    expect(await graphic.load(nonRealTime)).toEqual({ statusCode: 200 });
    await graphic.setActionsSchedule(schedule([200, 'playAction']));
    expect(await graphic.goToTime({ timestamp: 1000 } as never)).toEqual({
      statusCode: 200,
    });
    await expect(
      graphic.setActionsSchedule(
        schedule([200, 'playAction'], [600, 'stopAction'])
      )
    ).rejects.toThrow(refused(600).statusMessage);
    for (const timestamp of [1000, 100]) {
      expect(await graphic.goToTime({ timestamp } as never)).toEqual({
        statusCode: 200,
      });
    }
  });
});

describe('the target createMedia() was given an element of another window for (item 370)', () => {
  /**
   * A video no `instanceof` of this window's classes takes, as an iframe's
   * is; e2e/testing.spec.ts has a real one.
   */
  const foreign = () => {
    const el = video();
    const own = Object.getOwnPropertyDescriptor(Node, Symbol.hasInstance);
    Object.defineProperty(Node, Symbol.hasInstance, {
      configurable: true,
      value(this: object, x: unknown) {
        return x !== el && Function.prototype[Symbol.hasInstance].call(this, x);
      },
    });
    restoreNode = () => {
      if (own) Object.defineProperty(Node, Symbol.hasInstance, own);
      else
        delete (Node as unknown as Record<symbol, unknown>)[Symbol.hasInstance];
    };
    expect(el instanceof Element).toBe(false);
    return el;
  };
  let restoreNode = () => {};
  afterEach(() => restoreNode());

  test('rest() binds it: 400', async () => {
    const graphic = graphicOf(() => {
      const media = clipOf(foreign());
      return {
        render() {},
        rest: () => set(media, { time: 1200 }),
        take: () => undefined,
      };
    });
    expect(await graphic.load(nonRealTime)).toEqual({
      statusCode: 400,
      statusMessage: `tempo: rest() of "media-test" animates a media target on <video>, ${remedy}`,
    });
  });

  test('the take binds it: 500 from the take on', async () => {
    const graphic = graphicOf(() => {
      const media = clipOf(foreign());
      return { render() {}, take: () => mediaTime(media) };
    });
    expect(await graphic.load(nonRealTime)).toEqual({ statusCode: 200 });
    await graphic.setActionsSchedule(schedule([200, 'playAction']));
    for (const timestamp of [300, 100, 3000]) {
      const { statusCode } = await graphic.goToTime({ timestamp } as never);
      expect(statusCode, `${timestamp}`).toBe(timestamp < 200 ? 200 : 500);
    }
  });
});

describe('what an export accepts (item 370)', () => {
  test('a disposed target a step binds: 200, and nothing is drawn', async () => {
    const el = video();
    const graphic = graphicOf(() => {
      const media = clipOf(el);
      return {
        render() {},
        take: () => {
          media.dispose();
          return mediaTime(media);
        },
      };
    });
    expect(await graphic.load(nonRealTime)).toEqual({ statusCode: 200 });
    await graphic.setActionsSchedule(schedule([200, 'playAction']));
    const made = el.seeks.length;
    for (const timestamp of [300, 100, 3000]) {
      expect(await graphic.goToTime({ timestamp } as never)).toEqual({
        statusCode: 200,
      });
    }
    expect(el.seeks.length).toBe(made);
  });

  // A known gap: the load has passed, and no animation binds the target.
  // The clip stands at its first frame, which the seek check waits for, so
  // the check's media listing is still reached (item 371).
  test('a target made on the stage after the load, that nothing animates: 200, its clip at the first frame', async () => {
    const el = video();
    let media: Media | undefined;
    const graphic = graphicOf((g) => {
      g.stage.append(el);
      return {
        render() {},
        take: () => {
          media ??= clipOf(el);
          return undefined;
        },
      };
    });
    expect(await graphic.load(nonRealTime)).toEqual({ statusCode: 200 });
    await graphic.setActionsSchedule(schedule([200, 'playAction']));
    for (const timestamp of [300, 100, 3000]) {
      expect(await graphic.goToTime({ timestamp } as never)).toEqual({
        statusCode: 200,
      });
    }
    expect(media).toBeDefined();
    expect(el.seeks).toEqual([0.02]);
  });

  // Planning runs the take, and so makes the target, before any frame is
  // answered. Every seek waits for the clip's own first one.
  for (const animated of [false, true]) {
    test(`such a target, ${animated ? 'animated' : 'that nothing animates'}, whose own first seek never finishes: an earlier frame fails too`, async () => {
      const el = video({ seeked: false });
      const graphic = graphicOf((g) => {
        g.stage.append(el);
        let media: Media | undefined;
        return {
          render() {},
          take: () => {
            media ??= clipOf(el);
            return animated ? mediaTime(media) : undefined;
          },
        };
      });
      expect(await graphic.load(nonRealTime)).toEqual({ statusCode: 200 });
      await graphic.setActionsSchedule(schedule([200, 'playAction']));
      for (const timestamp of [100, 300, 0]) {
        expect(
          await graphic.goToTime({ timestamp } as never),
          `${timestamp}`
        ).toEqual({
          statusCode: 500,
          statusMessage: expect.stringContaining(
            animated && timestamp >= 200
              ? 'at 200 ms "media-test" animates a media target on <video>'
              : 'the seek to frame 0 did not reach seeked within 100 ms'
          ),
        });
      }
    });
  }
});

test('a late target whose clip fails, its element with a localName that throws: the seek names the element', async () => {
  const graphic = graphicOf((g) => {
    const el = video({ seeked: false });
    g.stage.append(el);
    let media: Media | undefined;
    return {
      render() {},
      take: () => {
        if (media) return;
        media = clipOf(el);
        broken(el, 'localName');
      },
    };
  });
  expect(await graphic.load(nonRealTime)).toEqual({ statusCode: 200 });
  await graphic.setActionsSchedule(schedule([200, 'playAction']));
  expect(await graphic.goToTime({ timestamp: 300 } as never)).toEqual({
    statusCode: 500,
    statusMessage: expect.stringContaining(
      'tempo: a <video> of "media-test" does not show its current frame: '
    ),
  });
});

describe('what an author does instead (item 370)', () => {
  test('supportsNonRealTime: false: 400 before setup()', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const setup = vi.fn();
    const graphic = createTempoGraphic(
      host,
      defineGraphic({
        id: 'media-live-only',
        name: 'Media, live only',
        schema: gdd.object({}),
        supportsNonRealTime: false,
      }),
      { url: 'https://renderer.example/media-live-only.mjs', setup }
    );
    graphics.push(graphic as never);
    expect(await graphic.load(nonRealTime)).toEqual({
      statusCode: 400,
      statusMessage: 'Non-real-time rendering not supported',
    });
    expect(setup).not.toHaveBeenCalled();
  });

  test('a renderType branch that shows a still: every seek answers 200, at the times the clip would give', async () => {
    let img: HTMLElement | undefined;
    const graphic = graphicOf((g) => {
      const still = g.renderType === 'non-realtime';
      const label = document.createElement('p');
      g.stage.append(label);
      let media: Media | undefined;
      if (still) g.stage.append((img = document.createElement('img')));
      else {
        const el = video();
        g.stage.append(el);
        media = clipOf(el);
      }
      return {
        render() {},
        take: () =>
          timeline()
            .add(media ? mediaTime(media) : set({ x: 0 }, { x: 0 }), 0)
            .fromTo(
              label,
              { opacity: 0 },
              { opacity: 1, duration: 1000, ease: 'linear' },
              3000
            ),
      };
    });
    expect(await graphic.load(nonRealTime)).toEqual({ statusCode: 200 });
    await graphic.setActionsSchedule(schedule([0, 'playAction']));
    for (const timestamp of [3500, 0, 5000, 3500]) {
      expect(await graphic.goToTime({ timestamp } as never)).toEqual({
        statusCode: 200,
      });
    }
    expect(graphic.stage.contains(img!)).toBe(true);
    expect(graphic.stage.querySelector('p')!.style.opacity).toBe('0.5');
  });
});

describe('live, a media target plays as before (item 370)', () => {
  test('on a manual clock the clip is sought to each frame, as a test reads it', async () => {
    // As taktful/testing's manual clock: not real time.
    const clock = manualClock({ realTime: false });
    const el = video();
    const play = vi.fn(() => Promise.resolve());
    Object.defineProperty(el, 'play', { value: play });
    const verdict = () =>
      (el as unknown as { [drawVerdict](): Promise<unknown> })[drawVerdict]();
    const graphic = graphicOf((g) => {
      g.stage.append(el);
      const media = clipOf(el);
      return {
        render() {},
        take: () => mediaTime(media),
        teardown: () => media.dispose(),
      };
    });
    expect(
      await graphic.load({
        renderType: 'realtime',
        renderCharacteristics: { v_clock: clock.clock },
      } as never)
    ).toEqual({ statusCode: 200 });
    void graphic.playAction({} as never);
    for (const [t, frame] of [
      [1000, 25],
      [2000, 50],
    ] as const) {
      await clock.advance(t);
      expect(await verdict(), `${t}`).toBeUndefined();
      expect(el.currentTime, `${t}`).toBe((frame + 0.5) / 25);
    }
    await clock.advance(5000);
    expect(play).not.toHaveBeenCalled();
  });
});

// Item 224: the media targets are found by their brand, not their shape.
describe('export finds a media target by its brand (item 224)', () => {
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
});
