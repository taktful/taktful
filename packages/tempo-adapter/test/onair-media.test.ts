// On-air checkpoints and an object of a media target's shape (§7, "Memory").
// A graphic for export binds no media target (item 370, tempo-media.test.ts),
// so what the marks do with a target judged by its element is tested with a
// shader (onair-shader.test.ts).
import {
  drawEachWrite,
  drawTarget,
  drawVerdict,
  fromTo,
  loop,
} from '@taktful/tempo';
import { describe, expect, test, vi } from 'vitest';
import { resetCounts } from './support/onair.ts';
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
