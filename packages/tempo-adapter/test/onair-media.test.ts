// On-air checkpoints and media targets (§7, "Memory"). A graphic for export
// binds no live media target (item 370, tempo-media.test.ts), so what the
// marks do with a target judged by its element is tested with a shader
// (onair-shader.test.ts). It can bind a disposed one, which draws nothing:
// that, and an object of a media target's shape, are tested here.
import { defineGraphic, gdd } from '@taktful/schema';
import {
  drawEachWrite,
  drawTarget,
  drawVerdict,
  fromTo,
  loop,
  par,
} from '@taktful/tempo';
import { createMedia, mediaTime, type Media } from '@taktful/tempo/media';
import { describe, expect, test, vi } from 'vitest';
import { hosts } from './support/harness.ts';
import { createTempoGraphic, resetCounts } from './support/onair.ts';
import { at, counts, exportOf, type O } from './support/probes.ts';

vi.setConfig({ testTimeout: 120_000 });

const schedule = [at(0, 'playAction')];
for (let i = 0; i < 6; i++) {
  schedule.push(
    at(1000 + i * 1000, 'updateAction', { data: { text: 'ABCD'[i % 4]! } })
  );
}
/** Back across the updates in place, then forward again. */
const seeks = [6500, 5900, 4450, 3700, 2350, 1500, 6200, 3300];

/** Each seek's page. */
async function frames(hooks: O['hooks'], mode: 'watch' | 'load') {
  resetCounts();
  const seek = await exportOf({ loop: true, hooks }, schedule, mode);
  const out: string[] = [];
  for (const t of seeks) out.push(await seek(t));
  return { out, counts: { ...counts() } };
}

/**
 * An object of a media target's shape that isn't one: drawn after every
 * write, with an `element` in the box and a verdict key of its own, which
 * the element doesn't carry. It is a target that is not a node, so no mark
 * is taken over it, as for any other.
 */
const lookalike: O['hooks'] = (box) => {
  const el = document.createElement('div');
  box.append(el);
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

describe('a media target is known by its brand (item 224)', () => {
  test('an object of a media target’s shape without its brand is a target that is not a node: no mark, and every frame is the build from the load’s', async () => {
    const load = await frames(lookalike, 'load');
    const watch = await frames(lookalike, 'watch');
    expect(watch.out).toEqual(load.out);
    expect(watch.counts.rewind ?? 0).toBe(0);
  });
});

/** A media target already disposed, on a `<video>` that is not in the page. */
function disposedMedia(): Media {
  const media = createMedia(document.createElement('video'), {
    frameRate: 25,
    frames: 100,
  });
  media.dispose();
  return media;
}

describe('a disposed media target (item 371)', () => {
  /**
   * A loop every update keeps, over a disposed target and the box's opacity;
   * the render for 'C' takes the target's element out of the page and every
   * other one puts it in. A disposed target stands nowhere, so each update
   * in place still counts as a candidate, wherever the element is.
   */
  const keptOverDisposed =
    (made: Media[]): O['hooks'] =>
    (box) => {
      const media = disposedMedia();
      made.push(media);
      return {
        render(data) {
          if (data.text === 'C') media.element.remove();
          else box.append(media.element);
        },
        whileOnAir: () =>
          loop(
            par(
              mediaTime(media),
              fromTo(
                box,
                { opacity: 0 },
                { opacity: 1, duration: 4000, ease: 'linear' }
              )
            )
          ),
        update: () => ({ whileOnAir: 'keep' as const }),
      };
    };

  /** Each seek's page and the target's time. */
  async function timed(mode: 'watch' | 'load' | 'check') {
    resetCounts();
    const made: Media[] = [];
    const seek = await exportOf(
      { loop: true, hooks: keptOverDisposed(made) },
      schedule,
      mode
    );
    const out: [string, number][] = [];
    for (const t of seeks) out.push([await seek(t), made[0]!.time]);
    expect(made).toHaveLength(1);
    return { out, counts: { ...counts() }, plan: seek.plan() };
  }

  // A media target is drawn after every write, so once one is bound, also
  // disposed, a seek back builds from the load and no rewind is used.
  test('a loop kept over one: every seek back gives the frame of the build from the load', async () => {
    const load = await timed('load');
    const watch = await timed('watch');
    expect(load.out.map(([, time]) => time)).toEqual(
      seeks.map((t) => t % 4000)
    );
    expect(watch.out).toEqual(load.out);
    expect(watch.plan.candidates).toHaveLength(6);
    expect(watch.counts.rewind).toBe(0);
    // The test mode compares the walk's marks and places with the builds'.
    expect((await timed('check')).out).toEqual(load.out);
  });

  test('a loop kept over nothing else is reported, wherever its element is', async () => {
    const descriptor = defineGraphic({
      id: 'media-kept',
      name: 'Media kept',
      schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
      supportsNonRealTime: true,
    });
    for (const inPage of [true, false]) {
      const host = document.createElement('div');
      document.body.append(host);
      hosts.push(host);
      const graphic = createTempoGraphic(host, descriptor, {
        url: 'https://renderer.example/media-kept.mjs',
        setup(g) {
          const media = disposedMedia();
          if (inPage) g.stage.append(media.element);
          return {
            render() {},
            whileOnAir: () => loop(mediaTime(media)),
            update: () => ({ whileOnAir: 'keep' as const }),
          } as never;
        },
      });
      await graphic.load({
        renderType: 'non-realtime',
        renderCharacteristics: { v_tempoKeptLoops: 'check' },
      } as never);
      await graphic.setActionsSchedule({
        schedule: [
          at(10, 'playAction'),
          at(610, 'updateAction', { data: { text: 'B' } }),
        ],
      } as never);
      expect(await graphic.goToTime({ timestamp: 300 })).toEqual({
        statusCode: 200,
      });
      expect(await graphic.goToTime({ timestamp: 1000 })).toEqual({
        statusCode: 500,
        statusMessage:
          'tempo: at 1000 ms the whileOnAir() loop of "media-kept" is animating the media target of video (disposed), and none of its targets is shown: the update in place at 610 ms kept the loop (whileOnAir: \'keep\'), and after its render() each media target it animates was disposed or its element out of the page. ' +
          "Leave whileOnAir out (or 'restart') to build the loop again over the new targets, or have render() keep them. " +
          'See https://taktful.github.io/taktful/#/tempo-graphics/stage-watch.',
      });
    }
  });
});
