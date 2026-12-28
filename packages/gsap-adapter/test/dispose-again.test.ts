// taktful#148 item 378, with GSAP: see core's dispose-again.test.ts.
import type { OgrafGraphic } from '@taktful/core';
import { gsap } from 'gsap';
import { afterEach, expect, test, vi } from 'vitest';
import { element } from './failed-load.ts';

afterEach(() => document.body.replaceChildren());

test.each(['realtime', 'non-realtime'] as const)(
  "dispose() again from a listener of build()'s signal shares the first (%s)",
  async (renderType) => {
    const box = document.body.appendChild(document.createElement('div'));
    const teardown = vi.fn();
    const inner: Promise<unknown>[] = [];
    const graphic: OgrafGraphic<any> = element(() => ({
      build: (signal) =>
        signal.addEventListener(
          'abort',
          () => void inner.push(graphic.dispose({}))
        ),
      rest: () => [[box, { opacity: 0 }]],
      take: () => gsap.timeline().to(box, { opacity: 1, duration: 0.01 }),
      takeout: () => gsap.timeline(),
      teardown,
    }));
    expect(
      await graphic.load({ renderType, renderCharacteristics: {} })
    ).toEqual({ statusCode: 200 });
    if (renderType === 'realtime') await graphic.playAction({});
    else {
      await graphic.setActionsSchedule!({
        schedule: [
          { timestamp: 0, action: { type: 'playAction', params: {} } },
        ],
      });
      await graphic.goToTime!({ timestamp: 5 });
    }
    const outer = graphic.dispose({});
    expect(inner).toHaveLength(1);
    expect(inner[0]).toBe(outer);
    expect(await outer).toEqual({ statusCode: 200 });
    expect(graphic.dispose({})).toBe(outer);
    expect(teardown).toHaveBeenCalledTimes(1);
  }
);
