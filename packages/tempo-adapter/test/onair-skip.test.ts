// Issue 1, item 149: skipAnimation draws an update's finite onAir() at its
// end, as the update's own animations, live and in export; an endless one
// plays on.
import { fromTo, to } from '@taktful/tempo';
import { describe, expect, test, vi } from 'vitest';
import { flush, hosts, makeGraphic } from './support/harness.ts';
import { at, exportOf, liveEqualsExport, type O } from './support/probes.ts';

vi.setConfig({ testTimeout: 120_000 });

/** An update whose onAir() moves the box 100 px in 500 ms, or for ever. */
const moving =
  (endless: boolean): O['hooks'] =>
  (box) => ({
    update: () => ({
      whileOnAir: 'keep' as const,
      onAir: () =>
        to(box, {
          x: 100,
          duration: 500,
          ease: 'linear',
          ...(endless && { iterations: Infinity }),
        }),
      in: () =>
        fromTo(
          box.firstElementChild!,
          { opacity: 0 },
          { opacity: 1, duration: 300, ease: 'linear' }
        ),
    }),
  });

/**
 * An update whose onAir() moves the box 100 px in 500 ms, and whose in()
 * reads where the box is and moves the label 10 px past it: built before
 * the skip finishes onAir(), live, so it reads 0 (Sol, round 1).
 */
const reading: O['hooks'] = (box) => ({
  update: () => ({
    onAir: () =>
      fromTo(box, { x: 0 }, { x: 100, duration: 500, ease: 'linear' }),
    in: () => {
      const x = parseFloat(box.style.translate || '0');
      return fromTo(
        box.firstElementChild!,
        { x: 0 },
        { x: x + 10, duration: 100, ease: 'linear' }
      );
    },
  }),
});

/** Live: played, then updated with a skip at 1000 ms; the box's styles after. */
async function liveSkip(endless: boolean, hooks = moving(endless)) {
  const live = makeGraphic({ hooks });
  hosts.push(live.host);
  expect(await live.loaded).toEqual({ statusCode: 200 });
  await live.clock.advance(10);
  const playing = live.graphic.playAction({ skipAnimation: true });
  await flush();
  await live.clock.advance(20);
  expect(await playing).toMatchObject({ statusCode: 200 });
  await live.clock.advance(1000);
  const updating = live.graphic.updateAction({
    data: { text: 'B' },
    skipAnimation: true,
  });
  await flush();
  // Answered at once, before the next frame.
  expect(await updating).toEqual({ statusCode: 200 });
  return live;
}

describe('skipAnimation and an update’s onAir() (item 149)', () => {
  test('live: a finite onAir() shows its end right after the answer', async () => {
    const live = await liveSkip(false);
    expect(live.box.style.translate).toBe('100px 0px');
    // And stays there.
    await live.clock.advance(1400);
    expect(live.box.style.translate).toBe('100px 0px');
  });

  test('live: an endless onAir() keeps running', async () => {
    const live = await liveSkip(true);
    const now = live.clock.now;
    await live.clock.advance(now + 200);
    const a = live.box.style.translate;
    await live.clock.advance(now + 300);
    const b = live.box.style.translate;
    expect(a).not.toBe(b);
    expect(a).not.toBe('100px 0px');
  });

  test('export: a skipped update draws a finite onAir() at its end; an endless one runs on', async () => {
    const schedule = [
      at(10, 'playAction', { skipAnimation: true }),
      at(1000, 'updateAction', { data: { text: 'B' }, skipAnimation: true }),
    ];
    for (const mode of ['check', 'watch', 'load'] as const) {
      const finite = await exportOf({ hooks: moving(false) }, schedule, mode);
      for (const t of [1000, 1100, 1400, 1100]) {
        await finite(t);
        expect(finite.nrt.box.style.translate, `${mode} ${t}`).toBe(
          '100px 0px'
        );
      }
      const endless = await exportOf({ hooks: moving(true) }, schedule, mode);
      await endless(1200);
      const a = endless.nrt.box.style.translate;
      await endless(1300);
      expect(endless.nrt.box.style.translate, mode).not.toBe(a);
    }
  });

  test('in() is built before the skip finishes onAir(), live and in export', async () => {
    const live = await liveSkip(false, reading);
    const label = live.box.firstElementChild as HTMLElement;
    expect(label.style.translate).toBe('10px 0px');
    expect(live.box.style.translate).toBe('100px 0px');
    const schedule = [
      at(10, 'playAction', { skipAnimation: true }),
      at(1000, 'updateAction', { data: { text: 'B' }, skipAnimation: true }),
    ];
    for (const mode of ['check', 'watch', 'load'] as const) {
      const g = await exportOf({ hooks: reading }, schedule, mode);
      for (const t of [1020, 1400]) {
        await g(t);
        const box = g.nrt.box;
        expect(
          (box.firstElementChild as HTMLElement).style.translate,
          `${mode} ${t}`
        ).toBe('10px 0px');
        expect(box.style.translate, `${mode} ${t}`).toBe('100px 0px');
      }
    }
  });

  test.each([false, true])(
    'live equals export, onAir() endless: %s',
    async (endless) => {
      await liveEqualsExport(
        [
          [10, (g) => g.playAction({ skipAnimation: true })],
          [
            1010,
            (g) => g.updateAction({ data: { text: 'B' }, skipAnimation: true }),
          ],
          [1610, (g) => g.updateAction({ data: { text: 'C' } })],
          [2410, (g) => g.stopAction({})],
        ],
        3000,
        { hooks: moving(endless) }
      );
    }
  );
});
