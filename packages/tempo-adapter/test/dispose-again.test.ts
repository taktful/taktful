// taktful#148 item 378, with tempo: see core's dispose-again.test.ts.
import { expect, test, vi } from 'vitest';
import { hosts, makeGraphic } from './support/harness.ts';
import { at } from './support/probes.ts';

test.each(['realtime', 'non-realtime'] as const)(
  "dispose() again from a listener of build()'s signal shares the first (%s)",
  async (renderType) => {
    const teardown = vi.fn();
    const inner: Promise<unknown>[] = [];
    const { graphic, host, loaded } = makeGraphic({
      renderType,
      hooks: () => ({
        build: (signal) =>
          signal.addEventListener(
            'abort',
            () => void inner.push(graphic.dispose())
          ),
        teardown,
      }),
    });
    hosts.push(host);
    expect(await loaded).toEqual({ statusCode: 200 });
    if (renderType === 'realtime') {
      await graphic.playAction({ skipAnimation: true });
    } else {
      await graphic.setActionsSchedule({ schedule: [at(0, 'playAction')] });
      await graphic.goToTime({ timestamp: 250 });
    }
    const outer = graphic.dispose();
    expect(inner).toHaveLength(1);
    expect(inner[0]).toBe(outer);
    expect(await outer).toEqual({ statusCode: 200 });
    expect(graphic.dispose()).toBe(outer);
    expect(teardown).toHaveBeenCalledTimes(1);
  }
);
