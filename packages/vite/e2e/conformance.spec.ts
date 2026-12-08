import { ografConformance } from '@taktful/vite/conformance';
import { expect, test } from '@playwright/test';

const outDir = 'e2e/fixture/dist';

// The suite against graphics that keep to their manifests.
ografConformance(test, expect, 'board', {
  outDir,
  updateData: { score: 3 },
  customPayloads: { flash: { team: 'away' } },
});
// The banner is built from a nested folder, src/promo/banner.
ografConformance(test, expect, 'banner', { outDir });
ografConformance(test, expect, 'slate', { outDir });

/** The titles declared as expected to fail, as they were declared. */
const declared: string[] = [];

/** A check, by its title, and what it must fail with on the liar. */
type Lie = [title: RegExp, reason: RegExp];

/**
 * `test`, with the checks meant to catch a lie declared as expected to
 * fail, for that reason only: the run goes red if one passes (it stopped
 * catching its lie), or fails for another reason (another lie hides it).
 */
const failing = (lies: Lie[]): typeof test =>
  new Proxy(test, {
    apply(target, self, args: Parameters<typeof test>) {
      // The suite declares each check with its profile's tag.
      const [title, details, body] = args as unknown as [
        string,
        { tag?: string | string[] },
        (fixtures: object, info: unknown) => Promise<void>,
      ];
      const lie = lies.find(([pattern]) => pattern.test(title));
      if (!lie) return Reflect.apply(target, self, args);
      declared.push(title);
      return target.fail(title, details, async ({ page }, info) => {
        try {
          await body({ page }, info);
        } catch (error) {
          // The lie's own failure; any other passes, which a fail() reports.
          if (lie[1].test(String((error as Error)?.message ?? error))) {
            throw error;
          }
        }
      });
    },
  });

// The liar's lies, each one a check must catch (see its manifest.ts).
ografConformance(
  failing([
    [/action payloads have only the keys/, /customAction types/],
    [/playAction to step 1 takes/, /declared 100 ms/],
    [/updateAction with .* takes/, /expected 100 ms/],
    [/customAction wave takes/, /declared 100 ms/],
  ]),
  expect,
  'liar',
  { outDir, updateDurations: [{ data: { text: 'Lie' }, duration: 100 }] }
);

// A take whose length depends on the data, declared -1: each entry's data
// loaded and its take timed. The last entry is a lie the check must catch.
ografConformance(
  failing([
    [/playAction with \{"text":"A long lie"\} takes/, /expected 100 ms/],
  ]),
  expect,
  'reel',
  {
    outDir,
    playDurations: [
      { data: { text: 'Hi' }, duration: 200 },
      { data: { text: 'Hello, world' }, duration: 1200 },
      // 1000 ms, past the tolerance.
      { data: { text: 'A long lie' }, duration: 100 },
    ],
  }
);

// An update refused on air, scheduled in the non-real-time checks: a seek
// at or after it may answer the refusal live's updateAction() gave.
ografConformance(test, expect, 'veto', { outDir, updateData: { count: 1 } });
// A tempo graphic that refuses the update only while its take is under way,
// as it is at 1000 ms in the schedule (a take at 200 ms, 2000 ms long):
// live's answer is learned in that state, on a manual clock.
ografConformance(test, expect, 'drift', { outDir, updateData: { count: 1 } });
// With a take that runs past the walk's 60 s on the clock: live's answer is
// the update's own, without waiting for the take. Only the two checks that
// ask live, since the others play the take in real time.
const asksLive = /non-real-time frames depend|a new schedule redraws/;
test.describe('a take longer than the walk on the clock', () => {
  ografConformance(
    new Proxy(test, {
      apply(target, self, args: Parameters<typeof test>) {
        if (asksLive.test(args[0] as unknown as string)) {
          return Reflect.apply(target, self, args);
        }
      },
    }),
    expect,
    'drift',
    {
      outDir,
      data: { count: 0, takeMs: 62_000 },
      updateData: { count: 1, takeMs: 62_000 },
    }
  );
});

// The count 2 is refused with the render type in the message, so export's
// refusal is not live's: the seeks after it fail, naming the time live
// refused it at. Only those checks are declared, under a title of their own.
const refusals: Lie[] = [
  [
    /non-real-time frames depend only on the time/,
    /goToTime\(1500\).*live refused the update at 1000 ms/,
  ],
  [
    /a new schedule redraws the frame/,
    /goToTime\(1500\).*live refused the update at 1000 ms/,
  ],
];
test.describe('a refusal export answers otherwise', () => {
  ografConformance(
    new Proxy(failing(refusals), {
      apply(target, self, args: Parameters<typeof test>) {
        const title = args[0] as unknown as string;
        if (refusals.some(([pattern]) => pattern.test(title))) {
          return Reflect.apply(target, self, args);
        }
      },
    }),
    expect,
    'veto',
    { outDir, updateData: { count: 2 } }
  );
});

// And a check that disappears altogether shows too.
test('the suite has a check for each lie', () => {
  expect(declared).toEqual([
    'action payloads have only the keys the spec allows',
    'playAction to step 1 takes the declared 100 ms',
    'updateAction with {"text":"Lie"} takes 100 ms',
    'customAction wave takes the declared 100 ms',
    'playAction with {"text":"A long lie"} takes 100 ms',
    'non-real-time frames depend only on the time',
    'a new schedule redraws the frame at the time last sought (DevTool)',
  ]);
});

test('updateDurations must agree with a fixed declared duration', () => {
  // The board declares its update as 0 ms.
  expect(() =>
    ografConformance(test, expect, 'board', {
      outDir,
      updateDurations: [{ data: { score: 1 }, duration: 999 }],
    })
  ).toThrow(
    'ografConformance: "board" declares updateAction 0 ms, but updateDurations gives 999 ms for {"score":1}'
  );
});

test('playDurations must agree with a fixed declared duration', () => {
  // The board declares its take as 300 ms.
  expect(() =>
    ografConformance(test, expect, 'board', {
      outDir,
      playDurations: [{ data: { score: 1 }, duration: 999 }],
    })
  ).toThrow(
    'ografConformance: "board" declares playAction 300 ms, but playDurations gives 999 ms for {"score":1}'
  );
});
