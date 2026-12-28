// A takeout() that animates a media target fails the seeks in an export and
// is no failed start (items 363 and 370). A target whose media brand, or its
// element, throws as it is read is no media target: live never reads either.
import { drawTarget, timeline, type DrawInfo } from '@taktful/tempo';
import { createMedia, mediaTime } from '@taktful/tempo/media';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { at, exportOf, liveOf, type O, type Step } from './support/probes.ts';

vi.setConfig({ testTimeout: 60_000 });

let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const schedule = (steps: Step[]) => steps.map(([t, type, p]) => at(t, type, p));
const stop: Step[] = [
  [10, 'playAction'],
  [1000, 'stopAction'],
  [1700, 'playAction'],
];

describe.each([
  ['default', {}],
  ['whole', { v_tempoPlanning: 'whole' }],
])('%s planning', (_planning, characteristics) => {
  test.each<[string, O, Step[], number]>([
    ['a stop', {}, stop, 1000],
    [
      'a skipped stop',
      {},
      [stop[0]!, [1000, 'stopAction', { skipAnimation: true }], stop[2]!],
      1000,
    ],
    [
      'a retake',
      {},
      [
        stop[0]!,
        [1000, 'updateAction', { data: { mode: 'b', text: 'New' } }],
        stop[2]!,
      ],
      1000,
    ],
    [
      'a stepCount 0 replay',
      { stepCount: 0, data: { hold: 5000 } },
      [stop[0]!, [1000, 'playAction']],
      1000,
    ],
    [
      'an automatic takeout',
      { stepCount: 0, data: { hold: 500 } },
      [stop[0]!, stop[2]!],
      1010,
    ],
  ])('%s: the media error, and no cut', async (_what, more, steps, cut) => {
    const draws: DrawInfo[] = [];
    const { nrt } = await exportOf(
      {
        ...more,
        characteristics,
        hooks: () => ({
          takeout: () => {
            const media = createMedia(document.createElement('video'), {
              frameRate: 25,
              frames: 100,
            });
            Object.assign(media, {
              [drawTarget]: (info: DrawInfo) => void draws.push({ ...info }),
            });
            return mediaTime(media);
          },
        }),
      },
      schedule(steps),
      undefined
    );
    for (const t of [cut - 1, cut, 2200, cut - 1, cut])
      expect(await nrt.graphic.goToTime({ timestamp: t }), `${t}`).toEqual(
        t < cut
          ? { statusCode: 200 }
          : {
              statusCode: 500,
              statusMessage: expect.stringContaining(
                `tempo: at ${cut} ms "tempo-test" animates a media target on <video>`
              ),
            }
      );
    expect(
      logged.mock.calls.filter((call: unknown[]) =>
        String(call[0]).includes('could not start')
      )
    ).toEqual([]);
    expect(draws).toEqual([]);
  });

  const unread = (): never => {
    throw new Error('media read');
  };
  test.each<[string, () => { x: number }]>([
    [
      'a brand',
      () => ({
        x: 0,
        get [Symbol.for('tempo.media')](): true {
          return unread();
        },
      }),
    ],
    [
      "a branded target's element",
      () => ({
        x: 0,
        [Symbol.for('tempo.media')]: true,
        get element(): Element {
          return unread();
        },
      }),
    ],
  ])(
    '%s that throws as it is read: every frame as live',
    async (_what, odd) => {
      const options: O = {
        characteristics,
        hooks: (box) => ({
          takeout: () =>
            timeline()
              .to(box, { opacity: 0, duration: 400, ease: 'linear' })
              .to(odd(), { x: 1, duration: 400 }, 0),
        }),
      };
      const live = await liveOf(options, stop, 2300);
      expect(live.statuses).toEqual([200, 200, 200]);
      const { nrt } = await exportOf(options, schedule(stop), undefined);
      for (const t of [980, 1000, 1200, 1600, 2200, 1200]) {
        expect(await nrt.graphic.goToTime({ timestamp: t })).toEqual({
          statusCode: 200,
        });
        expect(nrt.styles(), `${t}`).toBe(live.want(t));
      }
      expect(logged).not.toHaveBeenCalled();
    }
  );
});
