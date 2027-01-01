import { gsap } from 'gsap';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { timelineHandle, type GsapHooks } from '../src/gsap.ts';
import { element } from './failed-load.ts';

/**
 * A callback of a take that repeats calls an action with skipAnimation, so that
 * core calls finish() on its handle while GSAP draws it, and then cuts its
 * repeats or changes its yoyo (item 440). The take stays where it ended, as when
 * the same calls come between two frames: each case is run both ways.
 */

/** GSAP's clock, moved on by hand: its own frames never come. */
const { tick } = vi.hoisted(() => {
  let now = Date.now();
  Date.now = () => now;
  vi.stubGlobal('requestAnimationFrame', () => 0);
  return {
    tick: (ms = 20) => {
      now += ms;
      gsap.ticker.tick();
    },
  };
});
/** What reached the page. */
let page: string[] = [];
beforeEach(() => {
  page = [];
  vi.stubGlobal('reportError', (error: Error) => page.push(error.message));
  gsap.globalTimeline.clear().resume();
  gsap.ticker.wake();
  tick();
});

/** A turn of the event loop. A setTimeout() takes 1 ms, too long for them all. */
const settle = () =>
  new Promise<void>((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(0);
  });
const onRoot = () => gsap.globalTimeline.getChildren(false).length;

type From = 'child' | 'call' | 'onRepeat';
type Change = (
  take: gsap.core.Timeline,
  added: { v: number },
  finish: () => void
) => void;
interface Take {
  repeat: number;
  yoyo?: boolean;
  repeatDelay?: number;
  /** Its first tween is in a timeline in it, a yoyo that ends where it began. */
  nested?: boolean;
  /** Which callback finishes it. */
  from: From;
  /** The length of every third frame. */
  stall: number;
  /** The length of the others, 20 ms if not given. */
  frame?: number;
  /** In another timeline, with this smoothChildTiming. */
  host?: boolean;
  /** That one ends with it. */
  hostEnds?: boolean;
  /** Backwards from its end. */
  back?: boolean;
  repeatRefresh?: boolean;
  /** With a call() at its end. */
  endCall?: boolean;
  /** An ordinary call on the take, 30 frames later. */
  then?: Change;
  /** That one as the frame of the callback has returned. */
  soon?: boolean;
  /** The change is made in its own onComplete, as finish() ends it. */
  onEnd?: boolean;
  /** What the callback does before finish(). */
  before?: (take: gsap.core.Timeline, added: { v: number }) => unknown;
}

const add = (take: gsap.core.Timeline, x: object, at?: number) =>
  take.to(x, { v: 5, duration: 0.1, ease: 'none' }, at);
const addLater: Take['then'] = (take, x) =>
  void take.to(x, { v: 9, duration: 0.1, ease: 'none' });
const cuts: Record<string, Change> = {
  'repeat(0)': (take) => take.repeat(0),
  'repeat(0), .to()': (take, x) => add(take.repeat(0), x),
  'repeat(1)': (take) => take.repeat(1),
  'repeat(1), .to()': (take, x) => add(take.repeat(1), x),
  'yoyo(false)': (take) => take.yoyo(false),
  'repeat(1), yoyo(false)': (take) => take.repeat(1).yoyo(false),
  'yoyo(true)': (take) => take.yoyo(true),
  // At its end it would make every round longer.
  'yoyo(false), .to() at 0': (take, x) => add(take.yoyo(false), x, 0),
};

/** Every take with these, by each callback, in 20 ms frames and with a stall. */
const takes = (
  repeats: number[],
  {
    yoyos = [true, false],
    delays = [0, 0.1],
    host,
  }: {
    yoyos?: boolean[];
    delays?: number[];
    host?: boolean;
  } = {}
) => {
  const all: Take[] = [];
  for (const repeat of repeats)
    for (const yoyo of yoyos)
      for (const repeatDelay of delays)
        for (const nested of [false, true])
          for (const from of ['child', 'call', 'onRepeat'] as const)
            for (const stall of [20, 350])
              all.push({
                repeat,
                yoyo,
                repeatDelay,
                nested,
                from,
                stall,
                host,
              });
  return all;
};

/**
 * Plays the take until the callback, and calls finish() and `change` there, or
 * as that frame has returned.
 */
const played = async (how: Take, change: Change, inside: boolean) => {
  gsap.globalTimeline.clear();
  const x = [{ v: 0 }, { v: 0 }, { v: 0 }] as const;
  let [ends, called, first, handle, then] = [0, false, false, false, false];
  let longer = false;
  let inEnd: (() => void) | undefined;
  const act = () => {
    how.before?.(timeline, x[2]);
    const before = timeline.totalDuration();
    const go = () => change(timeline, x[2], () => state.finish());
    if (how.onEnd) inEnd = go;
    state.finish();
    if (!how.onEnd) go();
    longer = timeline.totalDuration() > before + 1e-6;
    void timelineHandle(timeline).finished.then(() => (handle = true));
    void timeline.then(() => void (then = true));
  };
  const by = (from: From) => () => {
    if (from !== how.from || called) return;
    called = true;
    if (inside) act();
  };
  const { repeat, yoyo, repeatDelay, repeatRefresh } = how;
  const timeline: gsap.core.Timeline = gsap.timeline({
    repeat,
    yoyo,
    repeatDelay,
    repeatRefresh,
    onRepeat: by('onRepeat'),
    onComplete: () => {
      ends++;
      const go = inEnd;
      inEnd = undefined;
      go?.();
    },
    onReverseComplete: () => void ends++,
  });
  const from = { v: 2 };
  const to = { v: 1, ease: 'none', immediateRender: false };
  const child = {
    ...to,
    onComplete: by('child'),
    onReverseComplete: by('child'),
  };
  timeline.fromTo(x[0], from, { ...to, duration: 0.3 });
  timeline.add(
    how.nested
      ? gsap
          .timeline({ repeat: 1, yoyo: true })
          .fromTo(x[1], from, { ...child, duration: 0.15 })
      : gsap.fromTo(x[1], from, { ...child, duration: 0.2 }),
    0
  );
  timeline.call(by('call'), [], 0.14);
  if (how.endCall) timeline.call(() => {});
  if (how.back) timeline.totalProgress(1, true).reverse();
  if (how.host !== undefined) {
    const host = gsap.timeline({ smoothChildTiming: how.host }).add(timeline);
    if (!how.hostEnds) host.to({}, { duration: 9 });
  }
  const state = timelineHandle(timeline);
  void state.finished.then(() => (first = true));
  const picture = () => x.map(({ v }) => +v.toFixed(3)).join(' ');
  for (let i = 0; i < 250 && !called; i++)
    tick(i % 3 === 1 ? how.stall : how.frame);
  if (!inside) act();
  const frame = picture();
  for (let i = 0; i < (how.soon ? 0 : 30); i++) {
    tick(how.frame);
    if (i % 10 === 0) await settle();
  }
  await settle();
  const got = { frame, later: picture(), ends, onRoot: onRoot() };
  const all = { ...got, settled: [first, handle, then], longer, called };
  if (!how.then) return { ...all, after: '', afterEnds: 0, onRootAfter: 0 };
  how.then(timeline, x[2], () => state.finish());
  for (let i = 0; i < 30; i++) tick(how.frame);
  return {
    ...all,
    after: picture(),
    afterEnds: ends,
    onRootAfter: onRoot(),
  };
};

/** Both ways, and which case it is, for the message. */
const both = async (how: Take, change: Change) => {
  const [inside, outside] = [
    await played(how, change, true),
    await played(how, change, false),
  ];
  expect([inside.called, outside.called]).toEqual([true, true]);
  return { inside, outside, name: JSON.stringify(how) };
};

// Made longer. To read the length of the one around it there would move it, and
// the seek of that finish() would end the take without callbacks. First here, as
// only rounding says so: it doesn't happen once GSAP's clock has counted on.
test('in a timeline with smoothChildTiming, yoyo(false), .to(), and finish() as the frame has returned: from its onRepeat it ends as often as outside a draw', async () => {
  const finish = (take: gsap.core.Timeline) => timelineHandle(take).finish();
  for (const take of takes([1, 3], {
    yoyos: [true],
    delays: [0, 0.05],
    host: true,
  })) {
    if (take.from !== 'onRepeat') continue;
    for (const frame of [16.7, 20]) {
      const how = { ...take, frame, then: finish, soon: true };
      const { inside, outside, name } = await both(how, (take, x) =>
        add(take.yoyo(false), x)
      );
      const { after, afterEnds } = outside;
      expect(inside, name).toMatchObject({ after, afterEnds });
    }
  }
});

// Nor for a shorter one: that would move the one around it too. Here for the same
// reason.
test.each<[string, boolean, Change, Take['then']]>([
  [
    'in a timeline with smoothChildTiming, yoyo(false), and reverse()',
    false,
    (take) => take.yoyo(false),
    (take) => void take.reverse(),
  ],
  [
    'in a timeline that ends with it, a later startTime(), another yoyo, and finish()',
    true,
    (take) => take.startTime(take.startTime() + 0.05).yoyo(!take.yoyo()),
    (take) => void timelineHandle(take).finish(),
  ],
])(
  '%s as the frame has returned: as outside a draw',
  async (_, hostEnds, change, then) => {
    for (const take of takes([1, 2, 3, 4], { host: true })) {
      const how = { ...take, hostEnds, then, soon: true };
      const { inside, outside, name } = await both(how, change);
      if (hostEnds) expect(inside.onRootAfter, name).toBe(outside.onRootAfter);
      else expect(inside.after, name).toBe(outside.after);
    }
  }
);

describe('on the root', () => {
  test.each(Object.entries(cuts))(
    '%s: the same picture, ends and waiters as outside a draw',
    async (_, change) => {
      let compared = 0;
      for (const how of takes([1, 2, 3, 4])) {
        const { inside, outside, name } = await both(how, change);
        // It plays what was added: finish-in-draw.test.ts has those.
        if (outside.longer) continue;
        compared++;
        expect(inside, name).toEqual(outside);
        expect([inside.ends, inside.onRoot], name).toEqual([1, 0]);
        expect(inside.settled, name).toEqual([true, true, true]);
      }
      expect(compared).toBeGreaterThan(50);
      expect(page).toEqual([]);
    }
  );
});

describe('on the root, the picture', () => {
  const from = { repeat: 1, from: 'child', stall: 20 } satisfies Take;
  test.each<[string, Take, string, string]>([
    [
      'a yoyo that ended at its start',
      { ...from, yoyo: true },
      'repeat(0)',
      '2 2 0',
    ],
    [
      'the same with .to()',
      { ...from, yoyo: true },
      'repeat(0), .to()',
      '2 2 0',
    ],
    [
      'the same without its yoyo',
      { ...from, yoyo: true },
      'yoyo(false)',
      '2 2 0',
    ],
    [
      'a yoyo that ended at its end',
      { ...from, yoyo: true, repeat: 2, stall: 350 },
      'repeat(1)',
      '1 1 0',
    ],
    ['without a yoyo, one added', from, 'repeat(0), .to()', '1 1 0'],
  ])('%s', async (_, how, cut, picture) => {
    const { inside, outside } = await both(how, cuts[cut]!);
    for (const { frame, later } of [inside, outside]) {
      expect([frame, later]).toEqual([picture, picture]);
    }
  });
});

/** How often each of the takes ends in another timeline, by what cuts it. */
const endsWithSmooth = {
  'repeat(0)':
    '111122111122111122111122212122112122212122112122111122111122111111111111',
  'repeat(1)':
    '111111111111111111111111212111112111212111112111111111111111111111111111',
  'yoyo(false)':
    '111111111111111111111111222222122222222222122222111111111111111111111111',
  'repeat(0), finish()':
    '211133111133211133111133312133212133312133212133211133111133211122111122',
};
const endsWithout = {
  'repeat(0)':
    '212122212122212122212122212122212122212122212122212122212122212111212111',
  'repeat(1)':
    '222222222222222222222222222222222222222222222222222222222222222222222222',
  'yoyo(false)':
    '222222222222222222222222221222121222221222121222111111111111111111111111',
  'repeat(0), finish()':
    '212133212133212133212133313133313133313133313133212133212133212122212122',
};

// The one around it draws it in the next frame, at the end that it has then. It
// can end twice, as before.
describe.each([true, false])('in a timeline, smoothChildTiming %s', (host) => {
  test.each([
    'repeat(0)',
    'repeat(0), .to()',
    'repeat(1)',
    // Without smoothChildTiming it plays on, up to a frame apart.
    ...(host ? ['yoyo(false)'] : []),
  ])('%s: the same picture', async (cut) => {
    const delays = cut === 'yoyo(false)' ? [0] : [0, 0.1];
    for (const how of takes([1, 2, 3, 4], { host, delays })) {
      const { inside, outside, name } = await both(how, cuts[cut]!);
      const { later, onRoot, settled } = outside;
      expect(inside, name).toMatchObject({ later, onRoot, settled });
    }
    expect(page).toEqual([]);
  });

  test('its onComplete is called as often as before', async () => {
    const counted: Record<string, string> = {};
    const changes: Record<string, Change> = {
      'repeat(0)': (take) => take.repeat(0),
      'repeat(1)': (take) => take.repeat(1),
      'yoyo(false)': (take) => take.yoyo(false),
      'repeat(0), finish()': (take, _, finish) => {
        take.repeat(0);
        finish();
      },
    };
    for (const [name, change] of Object.entries(changes)) {
      counted[name] = '';
      for (const take of takes([1, 2, 3], { host, delays: [0] })) {
        // No frame lands on a repeat exactly, where rounding would decide.
        const how = { ...take, frame: 23.3 };
        counted[name] += (await played(how, change, true)).ends;
      }
    }
    expect(counted).toEqual(host ? endsWithSmooth : endsWithout);
  });
});

/** What was added before the cut plays, and a resume draws it at its new end. */
const drawnOn: Record<string, Change> = {
  '.to(), repeat(0)': (take, x) => add(take, x).repeat(0),
  '.to(), repeat(1)': (take, x) => add(take, x).repeat(1),
  '.to(), repeat(2)': (take, x) => add(take, x).repeat(2),
  'repeat(1), .to(), repeat(0)': (take, x) => add(take.repeat(1), x).repeat(0),
  'repeat(1), pause(), play()': (take) => take.repeat(1).pause().play(),
};
/** On the root this one is drawn at its new end: below. */
const drawnOnInHost: Record<string, Change> = {
  ...drawnOn,
  '.to(), repeat(0), pause(), play()': (take, x) =>
    add(take, x).repeat(0).pause().play(),
};

describe.each([
  ['on the root', undefined],
  ['in a timeline with smoothChildTiming', true],
])('%s', (_, host) => {
  test.each(Object.entries(host ? drawnOnInHost : drawnOn))(
    '%s: the same picture as outside a draw',
    async (cut, change) => {
      let added = 0;
      for (const how of takes([1, 2, 3, 4], { host })) {
        const { repeat, repeatDelay } = how;
        if (cut === '.to(), repeat(2)') {
          // More repeats: it plays them. As long as before: below.
          if (repeat === 1 || (host && repeat === 3 && !repeatDelay)) continue;
        }
        const { inside, outside, name } = await both(how, change);
        const { later, onRoot, settled, longer } = outside;
        expect(inside, name).toMatchObject({ later, onRoot });
        // Made longer, one from outside may not tell those that wait.
        if (!longer) expect(inside.settled, name).toEqual(settled);
        if (later.endsWith('5')) added++;
      }
      if (cut.includes('.to()')) expect(added).toBeGreaterThan(20);
      expect(page).toEqual([]);
    }
  );
});

// Its new place counts, not that something was added before it.
test('on the root, .to(), finish() again, repeat(0), .to(): the same picture', async () => {
  for (const how of takes([1, 2, 3, 4])) {
    const { inside, outside, name } = await both(how, (take, x, finish) => {
      add(take, x);
      finish();
      take.repeat(0).to(x, { v: 9, duration: 0.1, ease: 'none' });
    });
    const { later, onRoot } = outside;
    expect(inside, name).toMatchObject({ later, onRoot });
  }
});

// As long as at the first call, the second one draws nothing: the take is still
// where the first one left it.
describe.each([
  ['on the root', undefined],
  ['in a timeline with smoothChildTiming', true],
  ['in a timeline without smoothChildTiming', false],
])(
  '%s, finish() again with another yoyo, which is then put back',
  (_, host) => {
    test.each([true, false])('yoyo %s: as outside a draw', async (yoyo) => {
      const change: Change = (take, _, finish) => {
        take.yoyo(!yoyo);
        finish();
        take.yoyo(yoyo);
      };
      for (const take of takes([1, 2, 3, 4], { yoyos: [yoyo], host })) {
        const how = { ...take, then: addLater };
        const { inside, outside, name } = await both(how, change);
        const { frame, later, onRoot, settled, after } = outside;
        expect(inside, name).toMatchObject({ frame, onRoot, settled });
        // Without smoothChildTiming it can still play then, from another frame.
        if (host !== false)
          expect(inside, name).toMatchObject({ later, after });
        // In another timeline it can end twice, as before.
        if (host !== undefined) continue;
        const { ends, afterEnds } = outside;
        expect(inside, name).toMatchObject({ ends, afterEnds });
      }
      expect(page).toEqual([]);
    });
  }
);

// It has moved since the first call, or the second one moves it: its new place
// counts.
describe('on the root, finish() again: the picture as outside a draw', () => {
  test.each<[string, Parameters<typeof takes>, Change]>([
    [
      'yoyo(true), pause(), play(), finish(), yoyo(false)',
      [[1, 2, 3, 4], { yoyos: [false] }],
      (take, _, finish) => {
        take.yoyo(true).pause().play();
        finish();
        take.yoyo(false);
      },
    ],
    [
      'repeat(1), finish(), repeat(0)',
      [[1, 2, 3, 4], { yoyos: [true] }],
      (take, _, finish) => {
        take.repeat(1);
        finish();
        take.repeat(0);
      },
    ],
  ])('%s', async (_, which, change) => {
    for (const how of takes(...which)) {
      const { inside, outside, name } = await both(how, change);
      const { frame, later } = outside;
      expect(inside, name).toMatchObject({ frame, later });
    }
  });

  // Then it plays on, on main not as outside a draw either.
  test('reverse(), finish(), repeat(0), as the frame returns', async () => {
    for (const how of takes([1, 2, 3, 4])) {
      const { inside, outside, name } = await both(how, (take, _, finish) => {
        take.reverse();
        finish();
        take.repeat(0);
      });
      expect(inside.frame, name).toBe(outside.frame);
    }
  });

  // 3 rounds of 0.4 s are as long as 4 of 0.3 s. Outside a draw, only rounding
  // says whether it is at its end at once.
  test('.to(), repeat(2), finish(), .to(): at its end as the frame returns', async () => {
    for (const how of takes([3], { yoyos: [false], delays: [0] })) {
      const { inside, name } = await both(how, (take, x, finish) => {
        add(take, x).repeat(2);
        finish();
        add(take, x);
      });
      expect(inside.frame, name).toBe(how.nested ? '1 2 5' : '1 1 5');
    }
  });
});

// Shorter, with as many repeats.
test('in a timeline with smoothChildTiming, yoyo(false) and a tween less: the same picture, and ends as before', async () => {
  let ends = '';
  for (const take of takes([1, 2, 3], { host: true, delays: [0] })) {
    const how = { ...take, frame: 23.3 };
    const { inside, outside, name } = await both(how, (take) => {
      const [first] = take.yoyo(false).getChildren(false);
      take.remove(first!);
    });
    const { later, onRoot, settled } = outside;
    expect(inside, name).toMatchObject({ later, onRoot, settled });
    ends += inside.ends;
  }
  expect(ends).toBe(
    '111122111111111111111111222222122222222222122222111122111111111111111111'
  );
});

// 4 rounds of 0.3 s are as long as 3 of 0.4 s. The one around it draws it at its
// end in the next frame, and most of these play what was added.
test.each<[string, Change]>([
  ['.to(), repeat(2)', (take, x) => add(take, x).repeat(2)],
  ['repeat(2), .to()', (take, x) => add(take.repeat(2), x)],
])(
  'in a timeline with smoothChildTiming, %s, which leaves it as long: as before',
  async (_, change) => {
    let [ends, added] = ['', ''];
    for (const how of takes([3], { host: true, delays: [0] })) {
      const inside = await played(how, change, true);
      ends += inside.ends;
      added += inside.later.at(-1);
    }
    expect([ends, added]).toEqual([
      '121211121211121222121222',
      '555500555500555555555555',
    ]);
  }
);

// The one around it draws it at its new end, its start, in the next frame. Left
// at the place where it ended, it would stay there, which is right for some of
// these and wrong for others.
test('in a timeline with smoothChildTiming, yoyo(true) with a repeatDelay: as before', async () => {
  let ends = '';
  for (const how of takes([1, 3], {
    host: true,
    yoyos: [false],
    delays: [0.1],
  })) {
    const inside = await played(how, cuts['yoyo(true)']!, true);
    expect(inside.later, JSON.stringify(how)).toBe('2 2 0');
    ends += inside.ends;
  }
  expect(ends).toBe('222211122211222211122211');
});

/** A seek to where it is, with more repeats. */
const sought = (take: gsap.core.Timeline) => {
  const at = take.totalTime();
  return take.repeat(9).totalTime(at);
};
const longerChild = (take: gsap.core.Timeline) => {
  take.getChildren(false)[0]!.duration(0.5);
  return take;
};

describe('on the root, a seek to where it is with more repeats', () => {
  test('it stays there', async () => {
    // Without a repeatDelay some of them play on, as before.
    for (const how of takes([1, 2, 3, 4], { delays: [0.1] })) {
      const { inside, outside, name } = await both(how, sought);
      const { later, onRoot } = outside;
      expect(inside, name).toMatchObject({ later, onRoot });
      expect(onRoot, name).toBe(0);
    }
  });

  test('and then none: the same picture, and it ends once', async () => {
    for (const how of takes([1, 2, 3, 4], { yoyos: [false] })) {
      const { inside, outside, name } = await both(how, (take) =>
        sought(take).repeat(0)
      );
      const { later, ends, onRoot } = outside;
      expect(inside, name).toMatchObject({ later, ends, onRoot });
      expect(ends, name).toBe(1);
    }
  });
});

describe('the same picture as outside a draw', () => {
  test.each<[string, true | undefined, Change]>([
    // As long as before, and it ends elsewhere.
    [
      'on the root, yoyo(true), pause(), play()',
      undefined,
      (take) => take.yoyo(true).pause().play(),
    ],
    [
      'in a timeline with smoothChildTiming, yoyo(true), pause(), play()',
      true,
      (take) => take.yoyo(true).pause().play(),
    ],
    // The root draws it again.
    [
      'on the root, yoyo(false), a later startTime()',
      undefined,
      (take) => take.yoyo(false).startTime(take.startTime() + 0.1),
    ],
  ])('%s', async (_, host, change) => {
    for (const how of takes([1, 2, 3, 4], { host })) {
      const { inside, outside, name } = await both(how, change);
      const { later, onRoot } = outside;
      expect(inside, name).toMatchObject({ later, onRoot });
    }
    expect(page).toEqual([]);
  });
});

// GSAP puts these back on the root, or ends them again in the next frame. Left at
// the place where they ended, they would end more or less often.
test.each<[string, true | undefined, Change, string]>([
  [
    'on the root, yoyo(false), reverse(), play()',
    undefined,
    (take) => take.yoyo(false).reverse().play(),
    '111111111111221111111111111111111111221111111111',
  ],
  [
    'in a timeline with smoothChildTiming, yoyo(false), invalidate()',
    true,
    (take) => take.yoyo(false).invalidate(),
    '222211222211111111221111212111212111111111221111',
  ],
])('%s: it ends as often as before', async (_, host, change, ends) => {
  let got = '';
  for (const how of takes([1, 3], { host, yoyos: [true] })) {
    got += (await played(how, change, true)).ends;
  }
  expect(got).toBe(ends);
});

// Each repeat reads its values again, so that its rounds don't look the same.
test.each<[string, true | undefined, Change, RegExp]>([
  [
    'in a timeline with smoothChildTiming, yoyo(true)',
    true,
    cuts['yoyo(true)']!,
    /^2 2 0$/,
  ],
  [
    'on the root, repeat(2), .to()',
    undefined,
    (take, x) => add(take.repeat(2), x),
    /5$/,
  ],
  [
    'on the root, .to(), repeat(0)',
    undefined,
    drawnOn['.to(), repeat(0)']!,
    /5$/,
  ],
])('with repeatRefresh, %s: as before', async (_, host, change, picture) => {
  for (const how of takes([3], { host, yoyos: [false], delays: [0] })) {
    const inside = await played({ ...how, repeatRefresh: true }, change, true);
    expect(inside.later, JSON.stringify(how)).toMatch(picture);
  }
});

const resume = (take: gsap.core.Timeline) => void take.pause().play();
const firstOf = (take: gsap.core.Timeline) => take.getChildren(false)[0]!;
const secondOf = (take: gsap.core.Timeline) => take.getChildren(false)[1]!;

// GSAP draws a take that is at its end at its new end as it is resumed.
describe('on the root, and a later pause(), play(): the picture as outside a draw', () => {
  test.each<[string, Change]>([
    ['repeat(1)', cuts['repeat(1)']!],
    ['yoyo(true)', cuts['yoyo(true)']!],
    ['without a yoyo, repeat(0), .to()', cuts['repeat(0), .to()']!],
    ['.set(), yoyo(true)', (take, x) => take.set(x, { v: 7 }).yoyo(true)],
    [
      'a shorter child, repeat(1)',
      (take) => {
        firstOf(take).duration(0.1);
        take.repeat(1);
      },
    ],
  ])('%s', async (title, change) => {
    const yoyos = title.startsWith('without') ? [false] : [true, false];
    for (const take of takes([1, 2, 3, 4], { yoyos })) {
      const { inside, outside, name } = await both(
        { ...take, then: resume },
        change
      );
      expect(inside.after, name).toBe(outside.after);
    }
    expect(page).toEqual([]);
  });
});

test.each<[string, Partial<Take>, Change, string]>([
  [
    'repeat(0)',
    { yoyo: true },
    cuts['repeat(0)']!,
    '111111111111221111111111111111111111221111111111',
  ],
  // The place where it ended is its end, where that call() is.
  [
    'yoyo(true) with a call() at its end',
    { yoyo: false, endCall: true },
    cuts['yoyo(true)']!,
    '111111111111212111112111111111111111212111112111',
  ],
  [
    '.set(), yoyo(true)',
    { yoyo: false },
    (take, x) => take.set(x, { v: 7 }).yoyo(true),
    '111122111122222222122222111111111111222222122222',
  ],
  [
    'a shorter child, repeat(1)',
    { yoyo: true, repeat: 2 },
    (take) => {
      firstOf(take).duration(0.1);
      take.repeat(1);
    },
    '211111111111211111111111',
  ],
  [
    'an invalidated child, yoyo(false)',
    { yoyo: true },
    (take) => {
      firstOf(take).invalidate();
      take.yoyo(false);
    },
    '222211222211221111221111212111212111221111221111',
  ],
  [
    'yoyo(false), invalidate()',
    { yoyo: true },
    (take) => take.yoyo(false).invalidate(),
    '222211222211111111221111212111212111111111221111',
  ],
])(
  'on the root, %s, and a later pause(), play(): it ends as often as before',
  async (_, which, change, ends) => {
    let got = '';
    for (const take of takes(which.repeat ? [which.repeat] : [1, 3], {
      yoyos: [false],
    })) {
      const it = await played(
        { ...take, ...which, then: resume },
        change,
        true
      );
      expect(it.ends, JSON.stringify(take)).toBe(1);
      got += it.afterEnds;
    }
    expect(got).toBe(ends);
  }
);

// GSAP marks what it is to draw again as something is added, unless it is paused.
test.each<[string, Change, Take['then'], boolean]>([
  [
    'pause(), .to(), repeat(1), play(), and a later pause(), play()',
    (take, x) => add(take.pause(), x).repeat(1).play(),
    resume,
    false,
  ],
  [
    '.to() at 0, yoyo(true), and finish() as the frame has returned',
    (take, x) => add(take, x, 0).yoyo(true),
    (_take, _, finish) => finish(),
    true,
  ],
])(
  'on the root, %s: the picture and the ends as outside a draw',
  async (_, change, then, soon) => {
    for (const take of takes([1, 2, 3, 4], { yoyos: [false] })) {
      // In others only rounding says whether a resume() ends it once more.
      if (!soon && (take.from !== 'onRepeat' || take.repeatDelay)) continue;
      // With an even number the yoyo cuts nothing, and the nested one can have
      // been at its end already there.
      if (soon && take.repeat % 2 === 0) continue;
      if (soon && take.nested && take.stall > 20) continue;
      for (const frame of soon ? [20, 23.3] : [20]) {
        const how = { ...take, frame, then, soon };
        const { inside, outside, name } = await both(how, change);
        if (outside.longer) continue;
        const { later, ends, after, afterEnds } = outside;
        expect(inside, name).toMatchObject({ later, ends, after, afterEnds });
      }
    }
  }
);

// Paused with something added, it is drawn at its new end, as before: a later call
// could draw it there, for some lengths of the frames.
test('on the root, repeat(0), .to(), pause(), and a later resume(): drawn at its new end, as before', async () => {
  for (const take of takes([2, 4], { delays: [0.1] })) {
    if (take.from !== 'child' || !take.nested || take.stall > 20) continue;
    const how = { ...take, then: resume };
    const { inside, name } = await both(how, (take, x) =>
      add(take.repeat(0), x).pause()
    );
    expect([inside.later, inside.after], name).toEqual(['1 2 5', '1 2 5']);
  }
});

// It is as long as the longest child that is left, and nothing was cut.
test('on the root, a child less, and a later .to(): it plays', async () => {
  for (const take of takes([1, 2, 3, 4])) {
    const how = { ...take, then: addLater };
    const { inside, outside, name } = await both(how, (take) =>
      take.remove(firstOf(take))
    );
    const { later, after, ends, onRoot } = outside;
    expect(inside, name).toMatchObject({ later, after, ends, onRoot });
    // A yoyo that ends at its start stays there.
    const back = take.yoyo && take.repeat % 2 === 1;
    expect(after, name).toMatch(back ? /^2 2 0$/ : / 9$/);
  }
});

// Outside a draw it has ended, and GSAP doesn't tell it that a child lasts
// otherwise. A later call finds that out, and can end it once more.
test.each<[string, Change]>([
  ['a longer child, repeat(0)', (take) => longerChild(take).repeat(0)],
  ['repeat(0), a longer child', (take) => longerChild(take.repeat(0))],
  [
    'a slower child, repeat(0)',
    (take) => {
      firstOf(take).timeScale(0.5);
      take.repeat(0);
    },
  ],
  [
    'shorter children, repeat(0)',
    (take) => {
      secondOf(take).duration(0.1);
      firstOf(take).timeScale(2);
      take.repeat(0);
    },
  ],
])('on the root, %s: drawn at its new end, as before', async (_, change) => {
  for (const how of takes([2, 4], { yoyos: [true] })) {
    const { later, longer } = await played(how, change, true);
    // The nested yoyo ends where it began.
    const end = how.nested ? '1 2 0' : '1 1 0';
    if (!longer) expect(later, JSON.stringify(how)).toBe(end);
  }
});

/** With this length, past the old end of every take here, or within some. */
const addLong: Take['then'] = (take, x) =>
  void take.to(x, { v: 9, duration: 0.6, ease: 'none' });

// Something was added past the place where it stays. It isn't at its end there,
// so a later .to() doesn't have it play on.
describe('on the root, a cut, .to(), and a later .to(): as outside a draw', () => {
  test.each<[string, Change]>([
    ['repeat(0), .to()', cuts['repeat(0), .to()']!],
    ['repeat(1), .to()', cuts['repeat(1), .to()']!],
  ])('%s', async (_, change) => {
    for (const take of takes([1, 2, 3, 4])) {
      // It can have been at its end already there, and then it plays on.
      if (take.nested && take.from === 'child' && take.stall === 350) continue;
      for (const then of [addLater, addLong]) {
        const how = { ...take, then };
        const { inside, outside, name } = await both(how, change);
        if (outside.longer) continue;
        const { later, ends, after, afterEnds } = outside;
        expect(inside, name).toMatchObject({ later, ends, after, afterEnds });
      }
    }
  });
});

// GSAP puts it on the root again as it is played, and takes it off: not as one
// that a callback put there, on which a later .to() is to play.
describe('on the root, one that was also paused and played: as outside a draw', () => {
  test.each<[string, Change]>([
    [
      '.to(), repeat(0), pause(), play()',
      (take, x) => add(take, x).repeat(0).pause().play(),
    ],
    [
      'pause(), .to(), repeat(0), play()',
      (take, x) => add(take.pause(), x).repeat(0).play(),
    ],
  ])('%s', async (_, change) => {
    for (const take of takes([1, 3], { yoyos: [true], delays: [0] })) {
      if (take.nested || take.from === 'onRepeat' || take.stall > 20) continue;
      const how = { ...take, then: addLater };
      const { inside, outside, name } = await both(how, change);
      expect(inside, name).toEqual(outside);
      expect([inside.later, inside.after], name).toEqual(['2 2 0', '2 2 0']);
    }
  });
});

describe('on the root, a yoyo cut, and a later .to()', () => {
  /** The picture and the calls of onComplete, before that .to() and after it. */
  type Got = [string, number, string, number];
  const which = { yoyos: [true], delays: [0] };
  const got = (take: Take, it: Awaited<ReturnType<typeof played>>): Got => {
    // The nested yoyo ends where it began.
    const plain = (picture: string) =>
      take.nested ? picture.replace(/^1 2/, '1 1') : picture;
    return [plain(it.later), it.ends, plain(it.after), it.afterEnds];
  };

  // The second finish() draws it at its end, which ends it once more outside a
  // draw. In one it doesn't, as before (item 440). The later .to() adds nothing,
  // here as there. Before the cut was kept the take was at its end then, and
  // that .to() played and ended it.
  test.each<[string, number[], Change]>([
    [
      '.to(), finish(), repeat(0)',
      [1, 3],
      (take, x, finish) => {
        add(take, x);
        finish();
        take.repeat(0);
      },
    ],
    [
      'repeat(1), finish(), repeat(0)',
      [2, 4],
      (take, _, finish) => {
        take.repeat(1);
        finish();
        take.repeat(0);
      },
    ],
  ])(
    '%s: the picture as outside a draw, where it ends once more before that .to()',
    async (_, repeats, change) => {
      for (const take of takes(repeats, which)) {
        if (take.from === 'onRepeat' || take.stall !== 350) continue;
        for (const frame of [20, 23.3]) {
          const how = { ...take, frame, then: addLater };
          const { inside, outside, name } = await both(how, change);
          expect([got(take, inside), got(take, outside)], name).toEqual([
            ['2 2 0', 1, '2 2 0', 1],
            ['2 2 0', 2, '2 2 0', 2],
          ]);
        }
      }
    }
  );

  // There it is drawn at its new end, as before the cut was kept: GSAP plays what
  // is added to it later only from there.
  // After repeat(0), one outside a draw ends once more.
  test.each<[string, (take: gsap.core.Timeline) => void, number]>([
    ['yoyo(false)', (take) => take.yoyo(false), 2],
    ['repeat(0)', (take) => take.repeat(0), 3],
  ])('%s, put on the root again: it plays', async (_, cut, ends) => {
    for (const take of takes([1, 3], which)) {
      if (take.from === 'onRepeat') continue;
      for (const frame of [20, 23.3]) {
        const how = { ...take, frame, then: addLater };
        const { inside, outside, name } = await both(how, (take) => {
          cut(take);
          gsap.globalTimeline.add(take, take.startTime());
        });
        expect(got(take, inside), name).toEqual(['1 1 0', 1, '1 1 9', 2]);
        expect(got(take, outside).slice(2), name).toEqual(['1 1 9', ends]);
      }
    }
  });
});

// Played to its end, or there since an earlier finish().
describe.each([
  ['on the root', undefined],
  ['in a timeline with smoothChildTiming', true],
  ['in a timeline without smoothChildTiming', false],
])('%s, finish() in the onComplete of a take at its end', (_, host) => {
  test.each([true, false])(
    'yoyo %s, with another yoyo, which is then put back: it stays there',
    async (yoyo) => {
      for (const repeat of [1, 3]) {
        for (const ahead of [false, true]) {
          gsap.globalTimeline.clear();
          const x = { v: 0 };
          let called = 0;
          const take = gsap.timeline({
            repeat,
            yoyo,
            onComplete: () => {
              if (called++) return;
              take.yoyo(!yoyo);
              state.finish();
              take.yoyo(yoyo);
            },
          });
          take.fromTo(x, { v: 2 }, { v: 1, duration: 0.3, ease: 'none' });
          if (host !== undefined) {
            const timeline = gsap.timeline({ smoothChildTiming: host });
            timeline.add(take).to({}, { duration: 9 });
          }
          const state = timelineHandle(take);
          tick();
          if (ahead) state.finish();
          for (let i = 0; i < 90; i++) tick();
          expect(x.v, `${repeat} ${ahead}`).toBe(yoyo ? 2 : 1);
          // Without smoothChildTiming it can come to its end again.
          if (host !== false) expect(called, `${repeat} ${ahead}`).toBe(1);
        }
      }
    }
  );
});

// It ends at its start now, and is drawn there as something is added later.
test('on the root, a yoyo that ended at its end, .to() at 0, repeat(1), and a later .to(): the picture as outside a draw', async () => {
  const which = { yoyos: [true], delays: [0] };
  for (const how of takes([2, 4], which)) {
    const take = { ...how, then: addLater };
    const change: Change = (take, x) => add(take, x, 0).repeat(1);
    const { inside, outside, name } = await both(take, change);
    expect(inside.after, name).toBe(outside.after);
    expect(inside.afterEnds, name).toBe(1);
  }
});

test('in a timeline, yoyo(false), put on the root, and a later .to(): it plays', async () => {
  const change: Change = (take) =>
    gsap.globalTimeline.add(take.yoyo(false), take.startTime());
  const which = { yoyos: [true], delays: [0] };
  for (const host of [true, false]) {
    for (const how of takes([1, 3], { ...which, host })) {
      if (how.from === 'onRepeat') continue;
      const take = { ...how, then: addLater };
      const { inside, outside, name } = await both(take, change);
      expect(inside.after, name).toBe(outside.after);
      expect(inside.afterEnds, name).toBe(2);
    }
  }
});

// Most of what is in it is drawn again in the same frame, the call() isn't.
test('on the root, its onRepeat calls yoyo(true), invalidate(), and a later .to(): it ends as often as before', async () => {
  for (const how of takes([1, 3], { yoyos: [false] })) {
    if (how.from !== 'onRepeat') continue;
    const take = { ...how, then: addLater };
    const change: Change = (take) => take.yoyo(true).invalidate();
    const { ends, afterEnds } = await played(take, change, true);
    expect([ends, afterEnds], JSON.stringify(take)).toEqual([1, 1]);
  }
});

// Outside a draw it plays in some of these and not in others, by rounding.
test('in a timeline that ends with it, a yoyo that ended at its start, yoyo(false), and a later .to(): it plays', async () => {
  for (const how of takes([1, 3], { yoyos: [true], host: true })) {
    // By the others it doesn't play in every take, as before.
    if (how.from !== 'child') continue;
    for (const frame of [20, 23.3]) {
      const take = { ...how, frame, hostEnds: true, then: addLater };
      const it = await played(take, cuts['yoyo(false)']!, true);
      expect(it.after, JSON.stringify(take)).toMatch(/ 9$/);
    }
  }
});

test('in a timeline that ends with it, one that ended at its end, yoyo(true): the same picture as outside a draw', async () => {
  const which = { yoyos: [false], delays: [0], host: true };
  for (const how of takes([1, 3], which)) {
    const take = { ...how, hostEnds: true };
    const { inside, outside, name } = await both(take, cuts['yoyo(true)']!);
    expect(inside.later, name).toBe(outside.later);
  }
});

// What was added has the one around it draw it again in the next frame, at its
// new end.
test.each<[string, Change]>([
  ['.set(), yoyo(true)', (take, x) => take.set(x, { v: 7 }).yoyo(true)],
  ['yoyo(true), .call()', (take) => take.yoyo(true).call(() => {})],
  ['.to() at 0, yoyo(true)', (take, x) => add(take, x, 0).yoyo(true)],
])(
  'in a timeline with smoothChildTiming, %s: the same picture as outside a draw',
  async (_, change) => {
    for (const how of takes([1, 2, 3, 4], { host: true })) {
      const { inside, outside, name } = await both(how, change);
      expect(inside.later, name).toBe(outside.later);
    }
  }
);

// It was never off that timeline, so nothing is put back on the root.
test('in a timeline with smoothChildTiming, yoyo(true), reverse(), play(): the same picture as outside a draw', async () => {
  const which = { yoyos: [false], delays: [0], host: true };
  for (const how of takes([1, 3], which)) {
    const { inside, outside, name } = await both(how, (take) =>
      take.yoyo(true).reverse().play()
    );
    expect(inside.later, name).toBe(outside.later);
  }
});

// With as many rounds as before, a later .to() doesn't draw it again.
test('on the root, something added within its length, yoyo(true): the same picture as outside a draw', async () => {
  for (const how of takes([1, 2, 3, 4], { yoyos: [false] })) {
    const { inside, outside, name } = await both(how, (take, x) =>
      add(take, x, 0).yoyo(true)
    );
    expect(inside.later, name).toBe(outside.later);
    expect(inside.ends, name).toBe(1);
  }
});

// Its start is at its end, so at the new end of the take it is at its start.
test.each<[string, Change]>([
  [
    'turned round, yoyo(false)',
    (take) => {
      firstOf(take).reverse();
      take.yoyo(false);
    },
  ],
  [
    'turned round, repeat(0)',
    (take) => {
      firstOf(take).reverse();
      take.repeat(0);
    },
  ],
  [
    'longer and turned round, repeat(0)',
    (take) => {
      longerChild(take);
      firstOf(take).reverse();
      take.repeat(0);
    },
  ],
  [
    'repeat(0), longer and turned round',
    (take) => {
      longerChild(take.repeat(0));
      firstOf(take).reverse();
    },
  ],
  [
    'timeScale(-0.5), repeat(0)',
    (take) => {
      firstOf(take).timeScale(-0.5);
      take.repeat(0);
    },
  ],
])(
  'on the root, a child that runs backwards, %s: the same picture as outside a draw',
  async (_, change) => {
    for (const how of takes([1, 3], { yoyos: [true] })) {
      // Without one in it, main's picture is another: as before.
      if (!how.nested) continue;
      const { inside, outside, name } = await both(how, change);
      expect(outside.later, name).toBe('2 2 0');
      expect(inside, name).toMatchObject({ frame: '2 2 0', later: '2 2 0' });
    }
  }
);

// The root draws it again. Its seek puts its startTime() back.
test('on the root, a later startTime(), a seek to its end, repeat(0): the same picture as outside a draw', async () => {
  for (const how of takes([1, 2, 3, 4])) {
    const { inside, outside, name } = await both(how, (take) => {
      take.startTime(take.startTime() + 0.1);
      take.totalTime(take.totalDuration());
      take.repeat(0);
    });
    const { later, onRoot, settled } = outside;
    expect(inside, name).toMatchObject({ later, onRoot, settled });
  }
});

// Untyped code may return one. It has no getChildren() or recent().
test.each<[string, (tween: gsap.core.Tween) => void, number]>([
  ['yoyo(false)', (tween) => tween.yoyo(false), 2],
  ['repeat(0)', (tween) => tween.repeat(0), 2],
  ['yoyo(true)', (tween) => tween.yoyo(true), 1],
])('a tween, %s: it stays where it ended', async (name, change, value) => {
  for (const host of [false, true]) {
    gsap.globalTimeline.clear();
    const x = { v: 0 };
    let [ends, called] = [0, false];
    const tween = gsap.fromTo(
      x,
      { v: 2 },
      {
        v: 1,
        duration: 0.3,
        ease: 'none',
        repeat: 1,
        yoyo: name !== 'yoyo(true)',
        onRepeat() {
          if (called) return;
          called = true;
          state.finish();
          change(tween);
        },
        onComplete: () => void ends++,
      }
    );
    if (host) {
      gsap
        .timeline({ smoothChildTiming: true })
        .add(tween)
        .to({}, { duration: 9 });
    }
    const state = timelineHandle(tween as unknown as gsap.core.Timeline);
    while (!called) tick();
    expect(x.v).toBe(value);
    for (let i = 0; i < 30; i++) tick();
    await settle();
    expect([x.v, page]).toEqual([value, []]);
    if (!host) expect(ends).toBe(1);
  }
});

/** Put on GSAP's root again, where it is. */
const putBack = (take: gsap.core.Timeline) =>
  gsap.globalTimeline.add(take, take.startTime());
const finishLater: Take['then'] = (_take, _x, finish) => finish();
const killFirst = (take: gsap.core.Timeline) =>
  gsap.killTweensOf((firstOf(take) as gsap.core.Tween).targets());
/** How often a later call ends it. */
const endsLater = (it: Awaited<ReturnType<typeof played>>) =>
  it.afterEnds - it.ends;

// Most are drawn at their new end, as before, also if they aren't there outside a
// draw. Left where they ended, the later call would end them more or less often.
describe('a later call ends it as often as outside a draw', () => {
  const one = { repeat: 1, yoyo: true, from: 'child', stall: 20 } as const;
  test.each<[string, Take, Change, Take['then'], string]>([
    [
      'repeat(1), .to(), put on the root again, in an onRepeat, and .to()',
      { repeat: 3, from: 'onRepeat', stall: 20 },
      (take, x) => putBack(add(take.repeat(1), x)),
      addLater,
      '1 1 9',
    ],
    [
      'the same in a slow frame, by a child',
      { repeat: 3, from: 'child', stall: 350 },
      (take, x) => putBack(add(take.repeat(1), x)),
      addLater,
      '1 1 9',
    ],
    // Its length is still the old one outside a draw: GSAP doesn't tell it.
    [
      'shorter children, yoyo(false), and finish()',
      one,
      (take) => {
        firstOf(take).timeScale(2);
        secondOf(take).duration(0.1);
        take.yoyo(false);
      },
      finishLater,
      '1 1 0',
    ],
    [
      'killTweensOf(), yoyo(false), and finish()',
      one,
      (take) => {
        killFirst(take);
        take.yoyo(false);
      },
      finishLater,
      '2 1 0',
    ],
    [
      'overwrite: true, yoyo(false), and finish()',
      one,
      (take) => {
        const [target] = (firstOf(take) as gsap.core.Tween).targets();
        gsap.to(target!, { v: 8, duration: 0.1, overwrite: true });
        take.yoyo(false);
      },
      finishLater,
      '8 1 0',
    ],
    [
      'pause(), repeat(1), and pause(), play(), with a nested yoyo',
      { ...one, repeat: 2, nested: true },
      (take) => take.pause().repeat(1),
      resume,
      '2 2 0',
    ],
    [
      'the same startTime(), yoyo(false), and .to()',
      one,
      (take) => take.startTime(take.startTime()).yoyo(false),
      addLater,
      '1 1 9',
    ],
    [
      'invalidate(), yoyo(true), in a slow frame, and .to()',
      { repeat: 1, from: 'child', stall: 350 },
      (take) => take.invalidate().yoyo(true),
      addLater,
      '2 2 0',
    ],
  ])('on the root, %s', async (_, how, change, then, after) => {
    const { inside, outside } = await both({ ...how, then }, change);
    expect(endsLater(inside)).toBe(endsLater(outside));
    expect(inside.after).toBe(after);
  });
});

// Drawn at the place where it ended, before that child, it would put back what
// was there before the child's fromTo(): 0.
test('on the root, a child that starts later, repeat(0): it is drawn at its end, as before', async () => {
  for (const how of takes([1, 3], { yoyos: [true], delays: [0] })) {
    if (how.from === 'onRepeat') continue;
    const { later } = await played(
      how,
      (take) => {
        secondOf(take).startTime(0.15);
        take.repeat(0);
      },
      true
    );
    expect(later, JSON.stringify(how)).toBe(how.nested ? '1 2 0' : '1 1 0');
  }
});

// Outside a draw these calls before finish() draw it at its end, where finish()
// then does nothing, or end it there. So it is drawn at its new end, as before. The
// last number: how often the later call ends it, where that is as before too.
test.each<[string, Take, Change, string, number?]>([
  [
    'put on the root from a timeline with smoothChildTiming, finish(), repeat(0), and a later .to()',
    {
      ...{ repeat: 1, yoyo: true, from: 'child', stall: 20, host: true },
      before: putBack,
      then: addLater,
    },
    (take) => take.repeat(0),
    '1 1 9',
  ],
  [
    'drawn at its end, finish(), repeat(0), and a later .to()',
    {
      ...{ repeat: 1, yoyo: true, from: 'child', stall: 20 },
      before: (take) => take.totalTime(take.totalDuration()),
      then: addLater,
    },
    (take) => take.repeat(0),
    '1 1 9',
  ],
  [
    'invalidate(), finish(), repeat(1), .to(), in a slow frame, and a later .to()',
    {
      ...{ repeat: 2, from: 'child', stall: 350 },
      before: (take) => take.invalidate(),
      then: addLater,
    },
    (take, x) => add(take.repeat(1), x),
    '1 1 9',
  ],
  [
    'invalidate() of a child, finish(), yoyo(false), and a later pause(), play()',
    {
      ...{ repeat: 1, yoyo: true, repeatDelay: 0.1, nested: true },
      ...{ from: 'child', stall: 20 },
      before: (take) => firstOf(take).invalidate(),
      then: resume,
    },
    (take) => take.yoyo(false),
    '1 2 0',
    0,
  ],
  [
    // Set up again as a seek draws it.
    'invalidate() of a child, timeScale(2), finish(), yoyo(true), and a later pause(), play()',
    {
      ...{ repeat: 1, yoyo: false, nested: false, host: false },
      ...{ from: 'child', stall: 350 },
      before: (take) => (firstOf(take).invalidate(), take.timeScale(2)),
      then: resume,
    },
    (take) => take.yoyo(true),
    '2 2 0',
  ],
  [
    'children that end sooner, finish(), in a slow frame, and a later finish()',
    {
      ...{ repeat: 1, yoyo: true, from: 'child', stall: 350 },
      before: (take) => {
        secondOf(take).duration(0.1);
        firstOf(take).timeScale(2);
      },
      then: finishLater,
    },
    () => {},
    '2 2 0',
  ],
])('%s: as outside a draw', async (_, how, change, after, ends) => {
  const { inside, outside } = await both(how, change);
  expect([inside.after, outside.after]).toEqual([after, after]);
  expect(endsLater(inside)).toBe(ends ?? endsLater(outside));
});

// The same, for what is called after finish().
test.each<[string, Take, Change, string, number?]>([
  [
    'yoyo(true), invalidate() of a child, repeat(1), and progress(0.5) of that child, in its own onComplete, and a later .to()',
    {
      ...{ repeat: 2, yoyo: true, from: 'child', stall: 20 },
      ...{ onEnd: true, then: addLater },
    },
    (take) => {
      firstOf(take).invalidate();
      take.repeat(1);
      firstOf(take).progress(0.5);
    },
    '2 2 0',
    0,
  ],
  [
    // The start that from() draws at once isn't drawn again over the second one.
    'repeat(0), .from(), and a .to() before it, in a slow frame',
    { repeat: 1, from: 'child', stall: 350, soon: true },
    (take, x) => {
      take.repeat(0).from(x, { v: 6, duration: 0.1 });
      add(take, x, 0);
    },
    '1 1 5',
  ],
  [
    // By rounding, progress(1) leaves it a hair before its end.
    'finish(), progress(1), finish(), repeat(1), in a slow frame, and a later finish()',
    { repeat: 2, yoyo: true, from: 'child', stall: 350, then: finishLater },
    (take, _, finish) => {
      finish();
      take.progress(1);
      finish();
      take.repeat(1);
    },
    '2 2 0',
  ],
  [
    'another yoyo, pause(), and finish() in the next call',
    {
      ...{ repeat: 1, yoyo: false, repeatDelay: 0.05, from: 'child' },
      ...{ stall: 120, then: finishLater, soon: true },
    },
    (take, x) => add(take, x, 0).yoyo(true).pause(),
    '2 2 0',
    0,
  ],
  [
    // A child that lasts otherwise than at the first finish().
    'a child with a repeat, yoyo(false), a faster child, finish(), yoyo(true), in a slow frame',
    {
      ...{ repeat: 1, yoyo: true, repeatDelay: 0.05, from: 'child' },
      ...{ stall: 350, frame: 23.3, soon: true },
      before: (take) => (firstOf(take) as gsap.core.Tween).repeat(1),
    },
    (take, _, finish) => {
      firstOf(take.yoyo(false)).timeScale(2);
      finish();
      take.yoyo(true);
    },
    '2 2 0',
  ],
  [
    'a child less, invalidate(), a child with a repeat, yoyo(true), and a later .to()',
    {
      ...{ repeat: 1, yoyo: false, nested: true, from: 'child', stall: 20 },
      before: (take, x) => add(take, x).remove(firstOf(take)),
      then: addLater,
    },
    (take) => {
      (firstOf(take.invalidate()) as gsap.core.Tween).repeat(1);
      take.yoyo(true);
    },
    '1.467 2 5',
    0,
  ],
])(
  'on the root, %s: as outside a draw',
  async (_, how, change, picture, ends) => {
    const { inside, outside } = await both(how, change);
    const last = ({ after, later }: typeof inside) =>
      how.then ? after : later;
    expect([last(inside), last(outside)]).toEqual([picture, picture]);
    expect(endsLater(inside)).toBe(ends ?? endsLater(outside));
  }
);

const from1 = { repeat: 1, from: 'child', stall: 20 } as const;
/** A seek to where it is. */
const seekThere = (take: gsap.core.Timeline) =>
  take.totalTime(take.totalTime());
/** Something longer than what add() adds, in a timeline of its own. */
const addNested = (take: gsap.core.Timeline, x: object) =>
  take.add(gsap.timeline().to(x, { v: 4, duration: 0.2 }), 0.05);

// A second finish(), a seek to its end, or a child that lasts otherwise. Outside a
// draw these can end it once more, at its new end, and so can the later call. The
// numbers: how often that one ends it.
test.each<[string, Take, Change, string, number]>([
  [
    'in its own onComplete, .to() at 0, yoyo(true), finish(), and a later .to()',
    { ...from1, yoyo: false, onEnd: true, then: addLater },
    (take, x, finish) => {
      add(take, x, 0).yoyo(true);
      finish();
    },
    '2 2 0',
    0,
  ],
  [
    'yoyo(false), a faster child, .to(), finish(), and a later .to()',
    { ...from1, yoyo: true, then: addLater },
    (take, x, finish) => {
      firstOf(take.yoyo(false)).timeScale(2);
      add(take, x);
      finish();
    },
    '1 1 9',
    1,
  ],
  [
    'a faster child, .from(), yoyo(false), a seek to where it is, finish(), and a later .to()',
    { ...from1, yoyo: true, then: addLater },
    (take, x, finish) => {
      firstOf(take).timeScale(2);
      seekThere(take.from(x, { v: 6, duration: 0.1 }).yoyo(false));
      finish();
    },
    '1 1 9',
    1,
  ],
  [
    'in its own onComplete, a longer child, two seeks to where it is, finish(), and a later finish()',
    { ...from1, repeat: 2, yoyo: true, onEnd: true, then: finishLater },
    (take, _, finish) => {
      firstOf(take).duration(0.45);
      seekThere(seekThere(take)).yoyo(true);
      finish();
    },
    '1 1 0',
    0,
  ],
  [
    'a longer child, a seek to where it is, a child that starts later, and a later .to()',
    { ...from1, repeat: 2, yoyo: true, then: addLater },
    (take) => {
      firstOf(take).duration(0.45);
      seekThere(take);
      secondOf(take).startTime(0.15);
    },
    '1 1 9',
    1,
  ],
  [
    'in its own onComplete in a timeline that ends with it, a child elsewhere, pause(), yoyo(true), and a later .to()',
    {
      ...{ ...from1, yoyo: false, onEnd: true },
      ...{ host: true, hostEnds: true, then: addLater },
    },
    (take) => {
      firstOf(take).progress(0.5);
      take.pause().yoyo(true);
    },
    '2 2 0',
    0,
  ],
  [
    'yoyo(false), a faster child, .to(), and a later pause(), play(), .to()',
    {
      ...{ ...from1, yoyo: true },
      then: (take, x, finish) => {
        resume(take);
        addLater(take, x, finish);
      },
    },
    (take, x) => {
      firstOf(take.yoyo(false)).timeScale(2);
      add(take, x);
    },
    '1 1 9',
    1,
  ],
  [
    '.to() at 0, finish(), yoyo(true), and a later pause(), play()',
    { ...from1, yoyo: false, repeatDelay: 0.1, nested: true, then: resume },
    (take, x, finish) => {
      add(take, x, 0);
      finish();
      take.yoyo(true);
    },
    '2 2 0',
    0,
  ],
  [
    'a faster child, finish(), something longer, progress(1), yoyo(true), and a later pause(), play()',
    { ...from1, yoyo: false, repeatDelay: 0.1, nested: true, then: resume },
    (take, x, finish) => {
      firstOf(take).timeScale(2);
      finish();
      addNested(take, x).progress(1).yoyo(true);
    },
    '2 2 0',
    0,
  ],
  [
    'in its own onComplete in a timeline with smoothChildTiming, yoyo(true), finish(), .from(), and a later finish()',
    {
      ...{ ...from1, from: 'onRepeat', yoyo: false, repeatDelay: 0.05 },
      ...{ frame: 16.7, onEnd: true, host: true, then: finishLater },
    },
    (take, x, finish) => {
      take.yoyo(true);
      finish();
      take.from(x, { v: 6, duration: 0.1 });
    },
    '2 2 6',
    0,
  ],
  [
    // Added during a seek, which hasn't drawn it.
    'in its own onComplete, yoyo(true), .to() at 0, and a later finish()',
    {
      ...{ ...from1, yoyo: false, repeatDelay: 0.1, nested: true },
      ...{ onEnd: true, then: finishLater },
    },
    (take, x) => add(take.yoyo(true), x, 0),
    '2 2 0',
    1,
  ],
  [
    // finish() has it play again, so that its start moves.
    'pause(), finish(), yoyo(false), and a later .to()',
    {
      ...{ ...from1, yoyo: true },
      ...{ before: (take) => take.pause(), then: addLater },
    },
    (take) => take.yoyo(false),
    '1 1 9',
    1,
  ],
  [
    // Two children less: one before finish() and one after.
    'killTweensOf(), finish(), yoyo(true), a child killed, and a later pause(), play()',
    { ...from1, yoyo: false, before: killFirst, then: resume },
    (take) => {
      secondOf(take.yoyo(true)).kill();
    },
    '1.333 2 0',
    0,
  ],
  [
    // Its second finish() draws it at its end, where it was at once.
    'yoyo(false), progress(1), finish(), something added, in a slow frame, and a later pause(), play(), .to()',
    {
      ...{ repeat: 3, yoyo: true, repeatDelay: 0.05, nested: true },
      ...{ from: 'call', stall: 350, frame: 16.7, soon: true },
      then: (take, x, finish) => {
        resume(take);
        addLater(take, x, finish);
      },
    },
    (take, x, finish) => {
      take.yoyo(false).progress(1);
      finish();
      addNested(take, x);
    },
    '1 2 9',
    1,
  ],
  [
    'in a timeline with smoothChildTiming, something added, startTime(), yoyo(false), .to() at 0, and a later pause(), play()',
    { ...from1, yoyo: true, host: true, before: addNested, then: resume },
    (take, x) => {
      take.startTime(take.startTime() + 0.05).yoyo(false);
      add(take, x, 0);
    },
    '1 1 5',
    0,
  ],
])('%s: as outside a draw', async (_, how, change, picture, ends) => {
  const { inside, outside } = await both(how, change);
  expect([inside.after, outside.after]).toEqual([picture, picture]);
  expect([endsLater(inside), endsLater(outside)]).toEqual([ends, ends]);
});

// The picture is main's, which is another one than outside a draw.
test('on the root, .to() at 0, progress(1), yoyo(true), in a slow frame: a later finish() ends it as often as outside a draw', async () => {
  const how = { ...from1, yoyo: false, stall: 350, then: finishLater };
  const { inside, outside } = await both(how, (take, x) =>
    add(take, x, 0).progress(1).yoyo(true)
  );
  expect([endsLater(inside), endsLater(outside)]).toEqual([0, 0]);
});

// reverse() puts one that has ended on the root again, and play() leaves it there.
const notFlipped = { yoyos: [false], delays: [0] };
const flipped = { yoyos: [true], delays: [0] };
test.each<[string, Parameters<typeof takes>, Change, Take['then']]>([
  [
    'yoyo(false), reverse(), play(), and a later .to()',
    [[1, 3], flipped],
    (take) => take.yoyo(false).reverse().play(),
    addLater,
  ],
  [
    'reverse(), play(), repeat(0), and a later .to()',
    [[1, 3], flipped],
    (take) => take.reverse().play().repeat(0),
    addLater,
  ],
  // What is added to one that isn't held is drawn once more by the later call.
  [
    'pause(), play(), yoyo(true), .to() at 0, and a later finish()',
    [[1, 3], notFlipped],
    (take, x) => add(take.pause().play().yoyo(true), x, 0),
    finishLater,
  ],
  [
    'pause(), play(), repeat(0), .to(), and a later pause(), play()',
    [[1, 3], notFlipped],
    (take, x) => add(take.pause().play().repeat(0), x),
    resume,
  ],
])('on the root, %s: as outside a draw', async (_, which, change, then) => {
  for (const take of takes(...which)) {
    const { inside, outside, name } = await both({ ...take, then }, change);
    const { after, afterEnds, ends } = outside;
    expect([inside.after, inside.afterEnds - inside.ends], name).toEqual([
      after,
      afterEnds - ends,
    ]);
  }
});

// Outside a draw the second finish() goes on from where the first one ended it,
// and by rounding that is in the round before, for some numbers of repeats.
test.each([3, 5, 9])(
  'on the root, one more than repeat: %i, finish(), and one less: the same picture as outside a draw',
  async (repeat) => {
    for (const from of ['child', 'call'] as const) {
      const how: Take = { repeat, yoyo: true, from, stall: 350, then: resume };
      const { inside, outside, name } = await both(how, (take, _, finish) => {
        take.repeat(repeat + 1);
        finish();
        take.repeat(repeat);
      });
      const { frame, later, ends, after } = outside;
      expect(inside, name).toMatchObject({ frame, later, ends, after });
    }
  }
);

describe('on the root, in its own onComplete as finish() ends it', () => {
  const how: Take = {
    repeat: 1,
    yoyo: true,
    from: 'onRepeat',
    stall: 20,
    onEnd: true,
    then: addLater,
  };
  // It made it longer and drew it elsewhere since: that isn't where it ended.
  test('something added, a faster child, another yoyo, in short frames: the picture as outside a draw', async () => {
    const short = { ...how, from: 'child', frame: 16.7 } as const;
    for (const take of takes([1, 2, 3, 4])) {
      const { inside, outside, name } = await both(
        { ...take, ...short, repeat: take.repeat, yoyo: take.yoyo },
        (take, x) => {
          take.add(gsap.timeline().to(x, { v: 4, duration: 0.2 }), 0.05);
          take.from(x, { v: 6, duration: 0.1 });
          firstOf(take).timeScale(2);
          take.yoyo(!take.yoyo());
        }
      );
      if (outside.called) expect(inside.later, name).toBe(outside.later);
    }
  });
  // Between frames too, it is as before.
  test('finish(), a child elsewhere, repeat(0): at its new end, also outside a draw', async () => {
    const { inside, outside } = await both(how, (take, _, finish) => {
      finish();
      secondOf(take).progress(0.5);
      take.repeat(0);
    });
    for (const it of [inside, outside]) {
      expect([it.later, it.after]).toEqual(['1 1 0', '1 1 9']);
    }
  });
});

describe('what is as before', () => {
  test.each<[string, Change]>([
    ['nothing changed', () => {}],
    ['the same number of repeats', (take) => take.repeat(take.repeat())],
    ['a cut, and a seek into it', (take) => take.repeat(0).totalTime(0.12)],
    [
      'a cut, and a seek to its new end',
      (take) => take.repeat(0).totalTime(take.totalDuration()),
    ],
    ['a cut, and a restart', (take) => take.repeat(0).restart()],
  ])('%s', async (_, change) => {
    for (const host of [undefined, true]) {
      for (const how of takes([1, 2, 3, 4], { host, delays: [0] })) {
        const { inside, outside, name } = await both(how, change);
        const { later, onRoot, settled } = outside;
        expect(inside, name).toMatchObject({ later, onRoot, settled });
      }
    }
  });

  // finish-in-draw.test.ts has more of those that a callback makes longer.
  test('more repeats: it plays them', async () => {
    for (const how of takes([1], { delays: [0] })) {
      if (how.from === 'onRepeat') continue;
      const it = await played(how, (take) => take.repeat(9), true);
      expect(it, JSON.stringify(how)).toMatchObject({
        longer: true,
        onRoot: 1,
      });
    }
  });

  test('backwards: it is at its start', async () => {
    for (const [, change] of Object.entries(cuts)) {
      for (const how of takes([1, 2, 3])) {
        const { inside, name } = await both({ ...how, back: true }, change);
        expect(inside, name).toMatchObject({ later: '2 2 0', ends: 1 });
      }
    }
  });
});

describe('through a graphic', () => {
  /** Its take ends at 2, off air is 0, and cut it would end at 1. */
  const acted = async (action: 'update' | 'stop', from: From) => {
    const x = { v: 0 };
    const codes: string[] = [];
    let ends = 0;
    let done = false;
    const answered = (name: string, call: unknown) =>
      void Promise.resolve(call as { statusCode: number } | undefined).then(
        (got) => codes.push(`${name} ${got?.statusCode ?? 200} ${x.v}`)
      );
    const by = (which: From) => () => {
      if (which !== from || done) return;
      done = true;
      const skipAnimation = true;
      answered(
        action,
        action === 'stop'
          ? graphic.stopAction({ skipAnimation })
          : graphic.updateAction({ data: { a: 1 }, skipAnimation })
      );
      timeline.repeat(0);
    };
    let timeline: gsap.core.Timeline;
    const hooks = {
      render() {},
      take() {
        timeline = gsap
          .timeline({
            repeat: 1,
            yoyo: true,
            onRepeat: by('onRepeat'),
            onComplete: () => void ends++,
          })
          .fromTo(
            x,
            { v: 2 },
            {
              v: 1,
              duration: 0.3,
              ease: 'none',
              immediateRender: false,
              onComplete: by('child'),
            }
          )
          .call(by('call'), [], 0.14);
        return timeline;
      },
      takeout: () => gsap.timeline().to(x, { v: 0.5, duration: 0.1 }),
      reset: () => void (x.v = 0),
    } as unknown as GsapHooks<any, any>;
    const graphic = element(() => hooks, { supportsNonRealTime: false });
    await graphic.load({ renderType: 'realtime', renderCharacteristics: {} });
    answered('play', graphic.playAction({}));
    await settle();
    for (let i = 0; i < 40 && codes.length < 2; i++) {
      tick();
      await settle();
    }
    /** The value stays, with nothing left on the root, for 30 frames. */
    const stays = async (value: number) => {
      for (let i = 0; i < 30; i++) {
        expect([x.v, onRoot(), ends]).toEqual([value, 0, 1]);
        tick();
        await settle();
      }
    };
    return { graphic, codes: codes.sort(), stays };
  };

  test.each<From>(['child', 'call', 'onRepeat'])(
    'an action with skipAnimation by %s, and then the cut',
    async (from) => {
      const update = await acted('update', from);
      expect(update.codes).toEqual(['play 200 2', 'update 200 2']);
      await update.stays(2);
      await update.graphic.stopAction({ skipAnimation: true });
      await update.stays(0);

      const stop = await acted('stop', from);
      expect(stop.codes.map((code) => code.slice(0, 8))).toEqual([
        'play 200',
        'stop 200',
      ]);
      await stop.stays(0);
      expect(page).toEqual([]);
    }
  );
});

// These stay where they ended. The picture, and the one after a later call.
test.each<[string, Take, Change, string, string]>([
  [
    'in a timeline, startTime() at its start, yoyo(false)',
    { ...from1, yoyo: true, host: true, then: addLater },
    (take) => take.startTime(take.startTime()).yoyo(false),
    '2 2 0',
    '1 1 9',
  ],
  [
    'in a timeline, .to() at 0, a seek to where it is, yoyo(true), in a slow frame',
    { ...from1, yoyo: false, stall: 350, host: true, then: addLater },
    (take, x) => seekThere(add(take, x, 0)).yoyo(true),
    '1 1 5',
    '2 2 0',
  ],
  [
    'repeat(0), .to(), .to() at 0',
    { ...from1, yoyo: false, then: resume },
    (take, x) => add(add(take.repeat(0), x), { v: 0 }, 0),
    '1 1 0',
    '1 1 5',
  ],
  [
    'repeat(0), .from()',
    { ...from1, yoyo: false, then: resume },
    (take, x) => take.repeat(0).from(x, { v: 6, duration: 0.1 }),
    '1 1 6',
    '1 1 0',
  ],
])('%s: as outside a draw', async (_, how, change, picture, after) => {
  const { inside, outside } = await both(how, change);
  for (const it of [inside, outside]) {
    expect([it.frame, it.later, it.after]).toEqual([picture, picture, after]);
  }
});

// Held, a later .to() would play nothing of it.
test('with repeatRefresh, repeat(0), .to(), .to() at 0, in a slow frame: at its new end, as outside a draw', async () => {
  const how = { repeat: 2, yoyo: true, repeatRefresh: true, stall: 350 };
  const { inside, outside } = await both(
    { ...how, from: 'child', then: addLater },
    (take, x) => add(add(take.repeat(0), x), { v: 0 }, 0)
  );
  for (const it of [inside, outside]) {
    expect([it.later, it.after]).toEqual(['1 1 5', '1 1 9']);
  }
});

// It goes on from where the second one would end it, not from the first one's.
test('yoyo(true), finish(), .to(), in an onRepeat: the picture as before', async () => {
  const how = { repeat: 1, yoyo: false, from: 'onRepeat', stall: 20 } as const;
  const { inside, outside } = await both(how, (take, x, finish) => {
    take.yoyo(true);
    finish();
    add(take, x);
  });
  expect(inside.frame).toBe('2 2 0');
  expect([inside.later, outside.later]).toEqual(['2 2 0', '2 2 0']);
});

// The second one ends it once more, or the timeline it is in does.
test('in a timeline, repeat(1), a second finish(), yoyo(false), in a slow frame: at its new end, as outside a draw', async () => {
  const how = { repeat: 3, yoyo: true, repeatDelay: 0.05, stall: 350 };
  const { inside, outside } = await both(
    { ...how, from: 'child', host: true },
    (take, _, finish) => {
      take.repeat(1);
      finish();
      take.yoyo(false);
    }
  );
  expect([inside.later, outside.later]).toEqual(['1 1 0', '1 1 0']);
});

// Only a move in the draw that finishes it counts.
test.each([
  ['the frame before', () => tick(40)],
  ['a seek before that frame', (take) => take.totalTime(0.06)],
] satisfies [string, (take: gsap.core.Timeline) => unknown][])(
  'a callback has moved it in %s: it stays where it ended',
  async (_, go) => {
    const x = { v: 0 };
    let calls = 0;
    const take = gsap.timeline({ repeat: 1, yoyo: true });
    take.fromTo(x, { v: 2 }, { v: 1, duration: 0.3, ease: 'none' });
    take.call(() => void (calls++ || take.totalTime(0.1)), [], 0.04);
    const { finish } = timelineHandle(take);
    take.call(
      () => {
        if (calls > 1) return;
        calls++;
        finish();
        take.yoyo(false);
      },
      [],
      0.14
    );
    tick();
    go(take);
    expect(take.totalTime()).toBeCloseTo(0.1);
    tick(60);
    tick();
    expect(x.v).toBeCloseTo(2, 3);
  }
);

// Its rounds got longer before that seek, not in it.
test('longer rounds, and then a seek to its end that finishes it: it stays where it ended', () => {
  const x = { v: 0 };
  let called = false;
  const take = gsap.timeline({ repeat: 1 });
  take.fromTo(x, { v: 2 }, { v: 1, duration: 0.3, ease: 'none' });
  const { finish } = timelineHandle(take);
  take.call(
    () => {
      if (called) return;
      called = true;
      finish();
      take.yoyo(true);
    },
    [],
    0.14
  );
  tick();
  firstOf(take).duration(0.4);
  take.totalProgress(1);
  expect(called).toBe(true);
  tick();
  expect(x.v).toBeCloseTo(1, 3);
});

// It has no last round to stay in, and is drawn at its new end. Last in this file:
// its end moves GSAP's clock 1e10 s on, where times are 2 µs apart.
test('on the root, a take that repeated for ever, cut', async () => {
  for (const how of takes([-1])) {
    const { inside, outside, name } = await both(how, cuts['repeat(1)']!);
    expect(inside, name).toEqual(outside);
  }
  for (const how of takes([-1], { yoyos: [false] })) {
    const { inside, outside, name } = await both(how, cuts['repeat(0)']!);
    expect(inside, name).toEqual(outside);
  }
  // What was added is drawn too.
  for (const how of takes([-1], { yoyos: [false] })) {
    const { inside, outside, name } = await both(
      how,
      cuts['repeat(0), .to()']!
    );
    const [first, second] = outside.later.split(' ');
    expect(inside.later.split(' ').slice(0, 2), name).toEqual([first, second]);
  }
  // In some of these it is there a frame later.
  for (const cut of ['repeat(0)', 'repeat(0), .to()']) {
    const yoyos = cut === 'repeat(0)' ? [true, false] : [false];
    for (const how of takes([Infinity], { yoyos })) {
      const { inside, outside, name } = await both(how, cuts[cut]!);
      const { later, ends, onRoot, settled } = outside;
      expect(inside, name).toMatchObject({ later, ends, onRoot, settled });
    }
  }
});
