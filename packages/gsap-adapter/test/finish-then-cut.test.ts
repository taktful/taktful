import { gsap } from 'gsap';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { timelineHandle, type GsapHooks } from '../src/gsap.ts';
import { element } from './failed-load.ts';

/**
 * A callback of a take that repeats calls an action, so core calls finish() on
 * the take's handle while GSAP draws it, and then gives it fewer repeats or
 * another yoyo (item 440). Between two frames the same calls leave the take
 * where it ended. In the callback it is drawn at its new end: a known limit,
 * documented in gsap.html. Each case has the picture it should give, as an
 * expected fail, and the one it gives today. The way round, in the second part,
 * is to make the cut once the action has answered.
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
beforeEach(() => {
  gsap.globalTimeline.clear().resume();
  gsap.ticker.wake();
  tick();
});

type Cut = (take: gsap.core.Timeline) => unknown;
interface Case {
  vars: gsap.TimelineVars;
  cut: Cut;
  /** A .to() on the take, ten frames later. */
  later?: boolean;
  /** The cut comes before finish(). */
  cutFirst?: boolean;
}

/**
 * Plays a take from 0 to 1, 0.3 s a round, with a stall over the end of its
 * first round. finish() and the cut come in the onComplete of its tween, or as
 * that frame has returned. Gives the values shown from that frame on, without
 * repeats, what the later .to() reached, and how often the take ended.
 */
const played = (
  { vars, cut, later = false, cutFirst = false }: Case,
  inside: boolean
) => {
  const x = { v: 0 };
  const y = { v: 0 };
  let [called, ends] = [false, 0];
  const act = () => {
    if (cutFirst) cut(take);
    handle.finish();
    if (!cutFirst) cut(take);
  };
  const take: gsap.core.Timeline = gsap
    .timeline({ ...vars, onComplete: () => void ends++ })
    .fromTo(
      x,
      { v: 0 },
      {
        v: 1,
        duration: 0.3,
        ease: 'none',
        immediateRender: false,
        onComplete() {
          if (called) return;
          called = true;
          if (inside) act();
        },
      }
    );
  const handle = timelineHandle(take);
  for (let i = 0; i < 6; i++) tick();
  tick(350);
  expect(called).toBe(true);
  if (!inside) act();

  const shown: number[] = [];
  const show = () => {
    const value = +x.v.toFixed(2);
    if (value !== shown.at(-1)) shown.push(value);
  };
  const run = (frames: number) => {
    for (let i = 0; i < frames; i++) {
      tick();
      show();
    }
  };
  show();
  run(10);
  if (later) take.to(y, { v: 5, duration: 0.1, ease: 'none' });
  run(30);
  return { shown, added: y.v, ends };
};
type Played = ReturnType<typeof played>;

const noYoyo: Case = {
  vars: { repeat: 1, yoyo: true },
  cut: (take) => take.yoyo(false),
};
const fewer: Case = {
  vars: { repeat: 2, yoyo: true },
  cut: (take) => take.repeat(1),
};
const noYoyoLater: Case = { ...noYoyo, later: true };
/** Without a yoyo: with one, the .to() isn't played either way. */
const fewerLater: Case = {
  vars: { repeat: 2 },
  cut: fewer.cut,
  later: true,
};
/** The end of the last round, and then what was added. */
const again = [1, 0.73, 0.8, 0.87, 0.93, 1];

describe('finish() and then a cut, by a callback of the take (item 440)', () => {
  describe.each<[string, Case, Played, Played]>([
    [
      'repeat: 1 and yoyo, yoyo(false)',
      noYoyo,
      { shown: [0], added: 0, ends: 1 },
      { shown: [1], added: 0, ends: 1 },
    ],
    [
      'repeat: 2 and yoyo, repeat(1)',
      fewer,
      { shown: [1], added: 0, ends: 1 },
      { shown: [0], added: 0, ends: 1 },
    ],
    [
      'repeat: 1 and yoyo, yoyo(false), and a later .to()',
      noYoyoLater,
      { shown: [0], added: 0, ends: 1 },
      { shown: again, added: 5, ends: 2 },
    ],
    [
      'repeat: 2, repeat(1), and a later .to()',
      fewerLater,
      { shown: [1], added: 0, ends: 1 },
      { shown: again, added: 5, ends: 2 },
    ],
  ])('%s', (_, how, outside, today) => {
    test('between two frames: it stays where it ended', () => {
      expect(played(how, false)).toEqual(outside);
    });
    test.fails('in the callback: the same', () => {
      expect(played(how, true)).toEqual(outside);
    });
    test('in the callback, today: it is drawn at its new end', () => {
      expect(played(how, true)).toEqual(today);
    });
  });

  // So the other order is no way round: it gives the picture of the fault.
  test.each<[string, Case, number]>([
    ['repeat: 1 and yoyo, yoyo(false)', noYoyo, 1],
    ['repeat: 2 and yoyo, repeat(1)', fewer, 0],
  ])(
    '%s before finish(): at its new end, in the callback or not',
    (_, how, end) => {
      for (const inside of [true, false]) {
        expect(played({ ...how, cutFirst: true }, inside)).toEqual({
          shown: [end],
          added: 0,
          ends: 1,
        });
      }
    }
  );
});

/** Lets what has settled be handled: an action goes on in promise jobs. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

interface Asked extends Case {
  action?: 'stop' | 'update';
  skipAnimation?: boolean;
  /** The frame that the first round ends in, in ms. */
  stall?: number;
  /** The timeline that repeats is in the one that take() returns. */
  nested?: boolean;
  /** It is in a timeline of the page, which plays on. */
  onPage?: boolean;
  /** The action's own animation, in seconds. */
  lasts?: number;
  /** That animates what the take does, to 0.5. */
  same?: boolean;
  /** The rest state has this for what the take animates. */
  rest?: number;
}
/** When the action is called, and the cut made. */
type When =
  | 'both between two frames'
  | 'both in the callback'
  | 'the cut once the action has answered';

/**
 * The same through a graphic, whose take calls its stopAction() or
 * updateAction(). Gives the value that the action's hook finds as well. Without
 * `same` and `rest`, nothing but the take writes that value, so the picture is
 * the take's in a stop too.
 */
const acted = async (
  {
    vars,
    cut,
    later = false,
    action = 'update',
    skipAnimation = false,
    stall = 350,
    nested = false,
    onPage = false,
    lasts = 0.1,
    same = false,
    rest,
  }: Asked,
  when: When
) => {
  const x = { v: 0 };
  const y = { v: 0 };
  const own = { v: 0 };
  let [called, ends] = [false, 0];
  let found: number | undefined;
  // An update without skipAnimation builds another.
  let mine!: gsap.core.Timeline;
  const codes: Record<string, number> = {};
  const answered = async (name: string, call: unknown) => {
    const answer = (await call) as { statusCode: number } | undefined;
    codes[name] = answer?.statusCode ?? 200;
  };
  let [cuts, settled] = [0, false];
  const change = () => {
    cuts++;
    return cut(mine);
  };
  const act = () => {
    const call = (
      action === 'stop'
        ? graphic.stopAction({ skipAnimation })
        : graphic.updateAction({ data: { text: 'B' }, skipAnimation })
    ) as Promise<unknown>;
    void answered(action, call);
    if (when === 'the cut once the action has answered') {
      // As on the page. Without the `void` the promise waits for the then() of
      // the timeline, and can stay pending.
      void call
        .then(() => void change())
        .then(() => {
          settled = true;
        });
    } else {
      change();
      settled = true;
    }
  };
  const animated = () => {
    found = x.v;
    return gsap
      .timeline()
      .to(same ? x : own, { v: 0.5, duration: lasts, ease: 'none' });
  };
  const hooks = {
    render() {},
    take() {
      const done = { onComplete: () => void ends++ };
      const timeline = gsap
        .timeline({ ...vars, ...(nested ? {} : done) })
        .fromTo(
          x,
          { v: 0 },
          {
            v: 1,
            duration: 0.3,
            ease: 'none',
            immediateRender: false,
            onComplete() {
              if (called) return;
              called = true;
              mine = timeline;
              if (when !== 'both between two frames') act();
            },
          }
        );
      if (onPage) gsap.timeline().to({}, { duration: 20 }).add(timeline, 0);
      return nested ? gsap.timeline(done).add(timeline) : timeline;
    },
    takeout: animated,
    update: animated,
    rest: () => [
      [own, { v: 0 }],
      ...(rest === undefined ? [] : [[x, { v: rest }]]),
    ],
  } as unknown as GsapHooks<any, any>;
  const graphic = element(() => hooks, { supportsNonRealTime: false });
  await graphic.load({ renderType: 'realtime', renderCharacteristics: {} });
  await settle();
  void answered('play', graphic.playAction({}));
  await settle();
  for (let i = 0; i < 30 && !called; i++) {
    tick(i === 6 ? stall : 20);
    if (called && when === 'both between two frames') act();
    await settle();
  }
  expect(called).toBe(true);

  const shown: number[] = [];
  const show = () => {
    const value = +x.v.toFixed(2);
    if (value !== shown.at(-1)) shown.push(value);
  };
  const run = async (frames: number) => {
    for (let i = 0; i < frames; i++) {
      tick();
      await settle();
      show();
    }
  };
  show();
  await run(10);
  if (later) mine.to(y, { v: 5, duration: 0.1, ease: 'none' });
  await run(30);
  expect(codes).toEqual({ play: 200, [action]: 200 });
  expect({ cuts, settled }).toEqual({ cuts: 1, settled: true });
  (graphic as unknown as HTMLElement).remove();
  return { found, shown, added: y.v, ends };
};
type Acted = Awaited<ReturnType<typeof acted>>;

describe('an action and then a cut, by a callback of the take (item 440)', () => {
  const still = (at: number): Acted => ({
    found: at,
    shown: [at],
    added: 0,
    ends: 1,
  });
  const replayed: Acted = { found: 1, shown: again, added: 5, ends: 2 };
  const both = (name: string, how: Case, outside: Acted, today: Acted) =>
    (['stop', 'update'] as const).flatMap((action) =>
      [false, true].map((skipAnimation): [string, Asked, Acted, Acted] => [
        `${name}, ${action}${skipAnimation ? ' with skipAnimation' : ''}`,
        { ...how, action, skipAnimation },
        outside,
        today,
      ])
    );

  describe.each<[string, Asked, Acted, Acted]>([
    ...both('repeat: 1 and yoyo, yoyo(false)', noYoyo, still(0), still(1)),
    ...both('repeat: 2 and yoyo, repeat(1)', fewer, still(1), still(0)),
    [
      'repeat: 1 and yoyo, yoyo(false), and a later .to()',
      { ...noYoyoLater, skipAnimation: true },
      still(0),
      replayed,
    ],
    [
      'repeat: 2, repeat(1), and a later .to()',
      { ...fewerLater, skipAnimation: true },
      still(1),
      replayed,
    ],
    ['20 ms frames', { ...noYoyo, stall: 20 }, still(0), still(1)],
    [
      'in the timeline of take()',
      { ...noYoyo, nested: true },
      still(0),
      still(1),
    ],
    [
      'a takeout of the same value starts from there',
      { ...noYoyo, action: 'stop', same: true },
      { ...still(0), shown: [0, 0.1, 0.2, 0.3, 0.4, 0.5] },
      { ...still(1), shown: [1, 0.9, 0.8, 0.7, 0.6, 0.5] },
    ],
  ])('%s', (_, how, outside, today) => {
    test('between two frames: it stays where it ended', async () => {
      expect(await acted(how, 'both between two frames')).toEqual(outside);
    });
    test.fails('in the callback: the same', async () => {
      expect(await acted(how, 'both in the callback')).toEqual(outside);
    });
    test('in the callback, today: it is drawn at its new end', async () => {
      expect(await acted(how, 'both in the callback')).toEqual(today);
    });
    test('the cut once the action has answered: it stays', async () => {
      expect(await acted(how, 'the cut once the action has answered')).toEqual(
        outside
      );
    });
  });

  // acted() checks that the promise of the cut settles. This is the case where
  // it doesn't if the cut's value is returned: the .to() leaves the timeline
  // short of its end, and it doesn't play on.
  test('a .to() before the action has answered, and yoyo(false): the promise settles', async () => {
    const how: Asked = { ...noYoyoLater, action: 'stop', lasts: 0.24 };
    expect(await acted(how, 'the cut once the action has answered')).toEqual(
      still(0)
    );
  });

  // Where the cut once the action has answered is no way round, as it is today.
  test.each<[string, Asked, Acted, Acted]>([
    [
      // A stop of 0.24 s, answered after the .to(): the take is played over
      // what the rest state has set.
      'a .to() made before that, and a rest state',
      { ...fewerLater, action: 'stop', lasts: 0.24, rest: -1 },
      { ...still(1), shown: [1, -1] },
      { found: 1, shown: [1, 0.4, -1, 1], added: 5, ends: 2 },
    ],
    [
      'a .to() made before that, with yoyo',
      { ...fewer, later: true, action: 'stop', lasts: 0.6 },
      still(1),
      {
        found: 1,
        shown: [1, 0.4, 0.47, 0.53, 0.6, 0.67, 0.73, 0.8, 0.87, 0.93, 1],
        added: 5,
        ends: 2,
      },
    ],
    [
      // It plays on there, as it does when both come between two frames, but
      // backwards until the stop has answered.
      'in a playing timeline of the page',
      { ...noYoyo, action: 'stop', onPage: true },
      {
        found: 0,
        shown: [0, 0.63, 0.7, 0.77, 0.83, 0.9, 0.97, 1],
        added: 0,
        ends: 2,
      },
      {
        found: 0,
        shown: [0, 0.37, 0.3, 0.23, 0.17, 0.1, 0.97, 1],
        added: 0,
        ends: 2,
      },
    ],
  ])(
    'the cut once the action has answered, not as between two frames: %s',
    async (_, how, outside, today) => {
      expect(await acted(how, 'both between two frames')).toEqual(outside);
      expect(await acted(how, 'the cut once the action has answered')).toEqual(
        today
      );
    }
  );
});
