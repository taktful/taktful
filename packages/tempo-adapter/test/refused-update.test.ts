// Issue 1, item 42, chained (tempo): an update that update() refuses still
// cuts short what runs ahead of it, live as in export.
import { fromTo } from '@taktful/tempo';
import { describe, expect, test, vi } from 'vitest';
import { UnsupportedError } from '@taktful/core';
import { liveEqualsExport, type O } from './support/probes.ts';

vi.setConfig({ testTimeout: 30_000 });

/** update() refuses data with the text BAD; other text swaps in place. */
const refusing: O['hooks'] = (_box, g) => ({
  update: (_prev, next) => {
    if (next.text.startsWith('BAD')) {
      throw new UnsupportedError(`No ${next.text}`);
    }
    const label = g.stage.querySelector('span')!;
    return {
      out: () =>
        fromTo(
          label,
          { opacity: 1 },
          { opacity: 0, duration: 200, ease: 'linear' }
        ),
      in: () =>
        fromTo(
          label,
          { opacity: 0 },
          { opacity: 1, duration: 300, ease: 'linear' }
        ),
    };
  },
});

describe('an update update() refuses, chained (tempo)', () => {
  // Tempo's plan supersedes as live does, and cuts the action ahead short
  // at every update, refused or not: live keeps to it (issue 1, item 42 is
  // fixed only for animators whose plan does not supersede).
  test('during the take: cuts it short, live as in export', async () => {
    const { live, frames } = await liveEqualsExport(
      [
        [0, (g) => g.playAction()],
        [210, (g) => g.updateAction({ data: { text: 'BAD' } })],
      ],
      700,
      { hooks: refusing, statuses: [200, 400] }
    );
    // At its end from 210 ms on, though the update was refused.
    expect(frames.find(([t]) => t === 220)![1]).toContain('opacity: 1');
    expect(live.graphic.data.text).toBe('Hello');
  });
});
