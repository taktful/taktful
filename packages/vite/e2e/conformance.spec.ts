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
// A clip looped on air with whileOnAir(), with no workaround for a reset,
// and the same with a rest animation that binds the clip (issue 1, item
// 213): overlapping calls end with it paused on its first frame.
ografConformance(test, expect, 'spool', { outDir });
ografConformance(test, expect, 'bobbin', { outDir });

/** The titles declared as expected to fail, as they were declared. */
const declared: string[] = [];

/** A check, by its title, and what it must fail with on the liar. */
type Lie = [title: RegExp, reason: RegExp];

/**
 * `test`, with the checks meant to catch a lie declared as expected to
 * fail, for that reason only: the run goes red if one passes (it stopped
 * catching its lie), or fails for another reason (another lie hides it).
 */
const failing = (lies: Lie[], titles = declared): typeof test =>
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
      titles.push(title);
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
// Only the frame check, which asks live and seeks in three orders.
const framesOnly = new Proxy(test, {
  apply(target, self, args: Parameters<typeof test>) {
    if (String(args[0]).startsWith('non-real-time frames depend')) {
      return Reflect.apply(target, self, args);
    }
  },
});

test.describe('slow export preparation', () => {
  // The update's prepare() in non-real time, which setActionsSchedule()
  // waits for, takes longer than this suite's timeout. The rest of the test
  // takes about a second.
  test.describe.configure({ timeout: 3000 });
  ografConformance(framesOnly, expect, 'lag', {
    outDir,
    updateData: { text: 'Slow', exportMs: 3500 },
    timeout: 30_000,
  });
});

test.describe('slow prepare on the manual clock', () => {
  // The refusal names how far the manual clock moved during prepare().
  // The answer learned live must match export's zero.
  ografConformance(framesOnly, expect, 'lag', {
    outDir,
    updateData: { text: 'Refused', prepareMs: 500 },
  });
});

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

/** `failing(lies)`, declaring only the checks the lies name. */
const only = (lies: Lie[], titles = declared): typeof test =>
  new Proxy(failing(lies, titles), {
    apply(target, self, args: Parameters<typeof test>) {
      const title = args[0] as unknown as string;
      if (lies.some(([pattern]) => pattern.test(title))) {
        return Reflect.apply(target, self, args);
      }
    },
  });

test.describe('a prepare that never ends with the default timeouts', () => {
  const titles: string[] = [];
  ografConformance(
    only(
      [
        [
          /non-real-time frames depend/,
          /ografConformance: "lag": a prepare\(\) started by the updateAction at 1000 ms was still running after \d+ ms/,
        ],
      ],
      titles
    ),
    expect,
    'lag',
    { outDir, updateData: { text: 'Later', prepareMs: -1 } }
  );
  expect(titles).toHaveLength(1);
});

test.describe('a prepare past the manual clock wait', () => {
  // A shorter wait than the prepare: fail with the action and its time.
  const titles: string[] = [];
  ografConformance(
    only(
      [
        [
          /non-real-time frames depend/,
          /ografConformance: "lag": a prepare\(\) started by the updateAction at 1000 ms was still running after 50 ms/,
        ],
      ],
      titles
    ),
    expect,
    'lag',
    {
      outDir,
      updateData: { text: 'Later', prepareMs: 500 },
      prepareWait: 50,
    }
  );
  expect(titles).toHaveLength(1);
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
  ografConformance(only(refusals), expect, 'veto', {
    outDir,
    updateData: { count: 2 },
  });
});

// A graphic without real time that refuses its update has no live answer:
// the test declares the refusal a seek at or after the update may answer.
ografConformance(test, expect, 'hush', {
  outDir,
  updateData: { count: 1 },
  updateRefusal: { statusCode: 400, statusMessage: 'No new count' },
});
// Without it, or with another refusal declared, the seeks after the update
// fail. Only those checks, under titles of their own.
const undeclared: Lie[] = [
  [
    /non-real-time frames depend only on the time/,
    /goToTime\(1500\).*updateRefusal declares no refusal/,
  ],
  [
    /a new schedule redraws the frame/,
    /goToTime\(1500\).*updateRefusal declares no refusal/,
  ],
];
test.describe('a refused update without real time, not declared', () => {
  ografConformance(only(undeclared), expect, 'hush', {
    outDir,
    updateData: { count: 1 },
  });
});
const misdeclared: Lie[] = [
  [
    /non-real-time frames depend only on the time/,
    /goToTime\(1500\).*updateRefusal declares the update at 1000 ms refused with \{"statusCode":400,"statusMessage":"No new score"\}/,
  ],
  [
    /a new schedule redraws the frame/,
    /goToTime\(1500\).*updateRefusal declares the update at 1000 ms refused with \{"statusCode":400,"statusMessage":"No new score"\}/,
  ],
];
test.describe('a refused update without real time, declared otherwise', () => {
  ografConformance(only(misdeclared), expect, 'hush', {
    outDir,
    updateData: { count: 1 },
    updateRefusal: { statusCode: 400, statusMessage: 'No new score' },
  });
});

// A fixed update duration, with updateData refused on air: updateDurations
// times the declared 300 ms with data the graphic takes, and the
// non-real-time checks take live's refusal of updateData.
ografConformance(test, expect, 'tally', {
  outDir,
  updateData: { count: 1 },
  updateDurations: [{ data: { count: 2 }, duration: 300 }],
});
// Without updateDurations, the declared duration is timed with updateData,
// which is refused. Only that check, under a title of its own.
const untimed: Lie[] = [
  [
    /updateAction takes the declared 300 ms/,
    /updateAction with updateData answered \{"statusCode":400.*give it in updateDurations/,
  ],
];
test.describe('a fixed update duration timed with refused data', () => {
  ografConformance(only(untimed), expect, 'tally', {
    outDir,
    updateData: { count: 1 },
  });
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
    'non-real-time frames depend only on the time',
    'a new schedule redraws the frame at the time last sought (DevTool)',
    'non-real-time frames depend only on the time',
    'a new schedule redraws the frame at the time last sought (DevTool)',
    'updateAction takes the declared 300 ms',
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
