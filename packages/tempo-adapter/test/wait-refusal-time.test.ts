import { UnsupportedError } from '@taktful/core';
import type { Clock } from '@taktful/tempo';
import { expect, test } from 'vitest';
import { seekAnswers } from './support/answers.ts';
import { hosts, makeGraphic } from './support/harness.ts';
import { at, liveEqualsExport, type O } from './support/probes.ts';

// Item 284. The patch's line names the call. The seek answers the
// refusal when live answers that call, after out() if it animated.
const data = (text: string) => ({ data: { text } });
const schedule = [
  at(10, 'playAction'),
  at(310, 'updateAction', data('X')),
  at(350, 'updateAction', data('Z')),
  at(1500, 'updateAction', data('Y')),
  at(2200, 'updateAction', data('X')),
];
// With no time given, the comparison allows 200 after a call that
// waits. Here either of the reported times would be a false match.
test('a comparison with a known refusal time catches early and late answers', () => {
  const ok = { statusCode: 200 };
  const no = { statusCode: 400, statusMessage: 'no Y' };
  const expected = seekAnswers([ok, ok, ok, no, ok], schedule, undefined, 1700);
  expect(expected(1500, no)).toEqual(ok);
  expect(expected(1700, ok)).toEqual(no);
});

for (const animated of [true, false]) {
  const refusedAt = animated ? 1700 : 1500;
  const options: O = {
    whileAnimating: 'wait',
    hooks: () => ({
      prepare(next) {
        if (next.text === 'Y') throw new UnsupportedError('no Y');
      },
      ...(!animated && { update: () => ({}) }),
    }),
  };
  test.each([false, true])(
    'live answers at ' + refusedAt + ' ms (late timers %s)',
    async (lateTimers) => {
      let answered: number | undefined;
      await liveEqualsExport(
        [
          [10, (g) => g.playAction({})],
          [310, (g) => g.updateAction(data('X'))],
          [350, (g) => g.updateAction(data('Z'))],
          [
            1500,
            async (g) => {
              const clock = (g.renderCharacteristics as { v_clock: Clock })
                .v_clock;
              const answer = await g.updateAction(data('Y'));
              answered = clock.now();
              return answer;
            },
          ],
          [2200, (g) => g.updateAction(data('X'))],
        ],
        2800,
        {
          ...options,
          lateTimers,
          refusedAt,
          statuses: [200, 200, 200, 400, 200],
        }
      );
      expect(answered).toBe(refusedAt);
    },
    60_000
  );

  // Also seek a millisecond before the refusal, between live paints.
  test.each([false, true])(
    'seeks answer from ' + refusedAt + ' ms (whole %s)',
    async (whole) => {
      const g = makeGraphic({
        ...options,
        renderType: 'non-realtime',
        characteristics: whole ? { v_tempoPlanning: 'whole' } : {},
      });
      hosts.push(g.host);
      await g.loaded;
      expect(
        (await g.graphic.setActionsSchedule({ schedule }))?.v_problems
      ).toEqual([
        'At 1500 ms: no Y; left out unless merged with a later update',
      ]);
      for (const timestamp of [
        1499,
        1500,
        refusedAt - 1,
        refusedAt,
        2199,
        2200,
        refusedAt - 1,
      ]) {
        expect(await g.graphic.goToTime({ timestamp })).toEqual(
          timestamp < refusedAt
            ? { statusCode: 200 }
            : { statusCode: 400, statusMessage: 'no Y' }
        );
      }
    }
  );
}
