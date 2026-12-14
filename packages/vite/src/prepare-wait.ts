import type { Page } from '@playwright/test';
import type { MountedGraphic } from './testing.ts';

export interface PrepareWindow {
  /** A manual-clock mount's prepares running, from `v_prepareProbe`. */
  __prepares?: Record<number, Set<Promise<unknown>>>;
}

/**
 * Whether the prepares running on mount `index` (a manual-clock mount) are
 * over within `waitMs` real ms: first a task, so an action just begun has
 * started its prepares, then each set running, and a task after each, for
 * what follows a prepare, which can start another.
 */
async function preparesOver(
  page: Page,
  index: number,
  waitMs: number
): Promise<boolean> {
  return page.evaluate(
    async ([i, ms]) => {
      const prepares = (window as PrepareWindow).__prepares?.[i];
      const task = () => new Promise((resolve) => setTimeout(resolve, 0));
      const deadline = performance.now() + ms;
      await task();
      while (prepares && prepares.size > 0) {
        const left = deadline - performance.now();
        if (left <= 0) return false;
        await Promise.race([
          Promise.allSettled([...prepares]),
          new Promise((resolve) => setTimeout(resolve, left)),
        ]);
        await task();
      }
      return true;
    },
    [index, waitMs] as const
  );
}

/**
 * Begin an action and keep the manual clock still until its prepares end.
 * Waiting for the action itself would block an animation on that clock.
 */
export async function beginAndWait(
  page: Page,
  live: MountedGraphic,
  suite: string,
  at: number,
  type: string,
  params: unknown,
  waitMs: number
): Promise<void> {
  await live.begin(type, params);
  if (await preparesOver(page, live.index, waitMs)) return;
  const { id } = live;
  throw new Error(
    `${suite}: "${id}": a prepare() started by the ${type} at ${at} ms was still running after ${waitMs} ms, with the clock standing still. Live, the action would start later than export draws it.`
  );
}
