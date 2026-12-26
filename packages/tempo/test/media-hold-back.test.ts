import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  createPlayer,
  drawTarget,
  fromTo,
  type DrawInfo,
} from '../src/index.ts';
import { createMedia, mediaTime, type MediaSync } from '../src/media.ts';
import { Follower, type FollowPort } from '../src/media-follow.ts';
import { FakeClock } from './support/fake-clock.ts';
import { FakeMedia, Frames, settle } from './support/fake-media.ts';

// A clip that runs ahead of the timeline is held back at 0.75× instead of
// being jumped (item 261): when it starts, what it reads, when it ends and
// when it gives up.

interface At {
  /** How late the position is read (ms); absent: no clock reader. */
  late?: number;
  judge?: boolean;
  /** The value, when it isn't the line's. */
  v?: number;
}

/** A play whose line is value = t, at 50 fps, on a 2000 ms loop. */
function playing(o: { allowed?: boolean; loop?: boolean } = {}) {
  const log = {
    plays: 0,
    pauses: 0,
    seeks: [] as string[],
    rates: [] as number[],
    warns: [] as string[],
    /** Reads of the position and of the clock, in order. */
    reads: [] as string[],
  };
  const state = { pos: 0, allowed: o.allowed ?? true };
  let pending: number | undefined;
  const port: FollowPort = {
    frameMs: 20,
    loopMs: () => (o.loop === false ? undefined : 2000),
    frameOf: (v) => Math.floor((((v % 2000) + 2000) % 2000) / 20 + 1e-6),
    position: () => {
      log.reads.push('position');
      return state.pos;
    },
    pendingSeek: () => pending,
    correctionAllowed: () => state.allowed,
    pause: () => void log.pauses++,
    play: () => void log.plays++,
    seek: (f, kind) => {
      log.seeks.push(`${kind} ${f}`);
      state.pos = (f + 0.5) * 20;
    },
    rate: (r) => void log.rates.push(r),
    warn: (m) => void log.warns.push(m),
  };
  const f = new Follower(port);
  f.record(0, 0);
  state.pos = 20;
  f.record(20, 20);
  expect(log.plays).toBe(1);
  log.reads.length = 0;
  /** A record at `t` with the clip read `lead` ms ahead of the line. */
  const at = (t: number, lead: number, { late, judge, v = t }: At = {}) => {
    state.pos = t + lead;
    const now =
      late === undefined
        ? undefined
        : () => {
            log.reads.push('now');
            return t + late;
          };
    f.record(v, t, judge, now);
  };
  /** Two records 60 ms ahead: the hold-back runs from `t + 20`. */
  const hold = (t = 40) => {
    at(t, 60);
    at(t + 20, 60);
    expect(log.rates.at(-1)).toBe(0.75);
  };
  const pend = (f: number | undefined) => void (pending = f);
  return { f, log, state, at, hold, pend };
}

const wrap = { judge: true };

describe('the start', () => {
  test('two 1× records in a row more than two frames ahead: 0.75×; exactly two frames is not enough', () => {
    const { log, at } = playing();
    at(40, 40);
    at(60, 40);
    at(80, 41);
    expect(log.rates).toEqual([]);
    at(100, 41);
    expect(log.rates).toEqual([0.75]);
    expect(log.seeks).toEqual([]);
    expect(log.pauses).toBe(0);
  });

  test('read 30 ms late: 70 ms ahead is two frames, 71 ms starts it', () => {
    const two = playing();
    two.at(40, 70, { late: 30 });
    two.at(60, 70, { late: 30 });
    two.at(80, 70, { late: 30 });
    expect(two.log.rates).toEqual([]);
    const over = playing();
    over.at(40, 71, { late: 30 });
    over.at(60, 71, { late: 30 });
    expect(over.log.rates).toEqual([0.75]);
  });

  test('a clip without loop is held back too', () => {
    const { log, at } = playing({ loop: false });
    at(3000, 60);
    at(3020, 60);
    expect(log.rates).toEqual([0.75]);
    expect(log.seeks).toEqual([]);
  });

  test('no correction allowed: no rate and no seek on ordinary records, a jump past two frames at a wrap, as read', () => {
    const { log, at } = playing({ allowed: false });
    at(40, 41, { late: 30 });
    at(60, 200);
    at(80, 200);
    expect(log.rates).toEqual([]);
    expect(log.seeks).toEqual([]);
    at(1000, 40, wrap);
    expect(log.seeks).toEqual([]);
    at(1020, 41, { judge: true, late: 30 });
    expect(log.seeks).toEqual(['jump 51']);
  });

  test('one sample per record: the position, then the clock', () => {
    const { log, at } = playing();
    at(40, 60, { late: 5, judge: true });
    expect(log.reads).toEqual(['position', 'now']);
    at(60, 60, { late: 5 });
    expect(log.reads).toEqual(['position', 'now', 'position', 'now']);
  });

  test('a clock read before the record’s time, or not a number, counts as no lateness', () => {
    for (const late of [-30, NaN]) {
      const { log, at } = playing();
      at(40, 41, { late });
      at(60, 41, { late });
      expect(log.rates).toEqual([0.75]);
    }
  });
});

describe('what breaks the two in a row', () => {
  const cases: [string, (p: ReturnType<typeof playing>) => void][] = [
    ['a record within two frames ahead', (p) => p.at(60, 40)],
    ['a judged record within two frames', (p) => p.at(60, 30, wrap)],
    [
      'a judged record off only as read',
      (p) => p.at(60, 60, { judge: true, late: 30 }),
    ],
    ['a record that is behind', (p) => p.at(60, -10)],
    [
      'an unmute',
      (p) => {
        p.state.allowed = false;
        p.f.volumeChanged();
        p.state.allowed = true;
        p.f.volumeChanged();
      },
    ],
    ['a failed seek', (p) => p.f.seekFailed()],
  ];
  test.each(cases)('%s', (_, between) => {
    const p = playing();
    p.at(40, 60);
    between(p);
    p.at(80, 60);
    expect(p.log.rates).toEqual([]);
  });

  test('a judged record within two frames, then two more: started at the second', () => {
    const { log, at } = playing();
    at(40, 60);
    at(60, 30, wrap);
    at(80, 60);
    expect(log.rates).toEqual([]);
    at(100, 60);
    expect(log.rates).toEqual([0.75]);
  });

  test('an off-rate record: the count starts again at the 1× record after it', () => {
    const { log, at } = playing();
    at(40, 60);
    // 1.1× over 20 ms, then 1× on from there.
    at(60, 60, { v: 62 });
    at(80, 60, { v: 82 });
    expect(log.rates).toEqual([]);
    at(100, 60, { v: 102 });
    expect(log.rates).toEqual([0.75]);
  });

  test('a record with no time since the one before leaves the count', () => {
    const { log, at } = playing();
    at(40, 60);
    at(40.5, 60);
    expect(log.rates).toEqual([]);
    at(60, 60);
    expect(log.rates).toEqual([0.75]);
  });

  /** Each ends the play; the next one starts its count from none. */
  const ends: [string, (p: ReturnType<typeof playing>, v: number) => void][] = [
    // `v` is the last value written.
    ['a stop', (p, v) => p.at(60, 0, { v })],
    ['a cut', (p) => p.at(60, 0, { v: 1000 })],
    ['an unbound turn', (p) => p.f.end(60, 60)],
    ['a time that went back', (p) => p.f.record(20, 20)],
    ['a reset (seek mode)', (p) => p.f.reset()],
    ['an interruption', (p) => p.f.interrupted()],
    ['a refused play()', (p) => p.f.playRefused()],
    ['the watchdog', (p) => p.f.watchdog()],
    [
      'the fallback',
      (p) => {
        for (const t of [60, 80, 100]) p.at(t, 0, { v: 40 + (t - 40) * 1.2 });
        expect(p.f.inFallback).toBe(true);
      },
    ],
  ];
  test.each(ends)('%s clears it, and ends a running hold-back', (_, end) => {
    const once = playing();
    once.at(40, 60);
    end(once, 40);
    expect(once.f.mode).toBe('paused');
    expect(once.log.rates).toEqual([]);
    // A new play, by an unchanged value and two 1× records.
    once.f.record(200, 200);
    once.f.record(200, 220);
    once.state.pos = 240;
    once.f.record(220, 240);
    if (once.f.mode === 'paused') once.f.record(240, 260);
    expect(once.f.mode).toBe('playing');
    const line = once.state.pos;
    once.state.pos = line + 20 + 60;
    once.f.record(260, 280);
    expect(once.log.rates).toEqual([]);

    const held = playing();
    held.hold(30);
    held.log.rates.length = 0;
    end(held, 50);
    expect(held.f.mode).toBe('paused');
    expect(held.log.rates).toEqual([1]);
    expect(held.log.warns.filter((w) => /0\.75/.test(w))).toEqual([]);
  });
});

describe('a wrap or a page seek', () => {
  test('exactly 250 ms ahead at the record’s time is left to the hold-back, more is a jump: at 1×', () => {
    const left = playing();
    left.at(1000, 280, { judge: true, late: 30 });
    expect(left.log.seeks).toEqual([]);
    const over = playing();
    over.at(1000, 281, { judge: true, late: 30 });
    expect(over.log.seeks).toEqual(['jump 50']);
  });

  test('during a hold-back the clip played at 0.75× since the record’s time', () => {
    const left = playing();
    left.hold();
    left.at(1000, 280, { judge: true, late: 40 });
    expect(left.log.seeks).toEqual([]);
    expect(left.log.rates).toEqual([0.75]);
    const over = playing();
    over.hold();
    over.at(1000, 281, { judge: true, late: 40 });
    expect(over.log.seeks).toEqual(['jump 50']);
    // The jump puts 1× back.
    expect(over.log.rates).toEqual([0.75, 1]);
  });

  test('during a catch-up it played at 1.25×: 250 ms ahead ends the catch-up with no seek, more is a jump', () => {
    const left = playing();
    left.at(40, -60);
    expect(left.log.rates).toEqual([1.25]);
    left.at(1000, 300, { judge: true, late: 40 });
    expect(left.log.seeks).toEqual([]);
    expect(left.log.rates).toEqual([1.25, 1]);
    const over = playing();
    over.at(40, -60);
    over.at(1000, 301, { judge: true, late: 40 });
    expect(over.log.seeks).toEqual(['jump 50']);
    expect(over.log.rates).toEqual([1.25, 1]);
  });

  test('600 ms ahead read 400 ms late is 200 ms ahead: held back, no jump', () => {
    const { log, at } = playing();
    at(1000, 600, { judge: true, late: 400 });
    at(1020, 600, { late: 400 });
    expect(log.seeks).toEqual([]);
    expect(log.rates).toEqual([0.75]);
  });

  test('the judged record is the first or the second of the two', () => {
    const first = playing();
    first.at(1000, 60, wrap);
    first.at(1020, 60);
    expect(first.log.rates).toEqual([0.75]);
    const second = playing();
    second.at(1000, 60);
    second.at(1020, 60, wrap);
    expect(second.log.rates).toEqual([0.75]);
  });

  test('ahead only as read: nothing at the wrap nor after it', () => {
    const { log, at } = playing();
    at(1000, 60, { judge: true, late: 30 });
    for (let t = 1020; t < 1200; t += 20) at(t, 60, { late: 30 });
    expect(log.seeks).toEqual([]);
    expect(log.rates).toEqual([]);
  });

  test('within two frames during a hold-back: it runs on, its progress not checked; the next record ends it', () => {
    const { log, at, hold } = playing();
    hold();
    at(600, 60);
    at(1100, 60, { late: 30, judge: true });
    expect(log.rates).toEqual([0.75]);
    at(1110, 10, wrap);
    expect(log.rates).toEqual([0.75]);
    at(1120, 10);
    expect(log.rates).toEqual([0.75, 1]);
    expect(log.warns).toEqual([]);
  });
});

describe('the end', () => {
  test('less than one frame ahead as read: 20 ms goes on, 19 ms ends it', () => {
    const { log, at, hold } = playing();
    hold();
    at(80, 20);
    expect(log.rates).toEqual([0.75]);
    at(100, 19);
    expect(log.rates).toEqual([0.75, 1]);
    expect(log.warns).toEqual([]);
  });

  test('not ahead at the record’s time ends it, however far ahead it reads: no warning, and the next may start', () => {
    const { log, at, hold } = playing();
    hold();
    at(600, 60);
    // 0.75 × 100 ms of play since the record's time: 60 ms ahead is none.
    at(1100, 60, { late: 100 });
    expect(log.rates).toEqual([0.75, 1]);
    expect(log.warns).toEqual([]);
    at(1120, 60);
    at(1140, 60);
    expect(log.rates).toEqual([0.75, 1, 0.75]);
  });

  test('a clip now behind ends it at 1×; the next record starts the catch-up', () => {
    const { log, at, hold } = playing();
    hold();
    at(80, -100);
    expect(log.rates).toEqual([0.75, 1]);
    at(100, -100);
    expect(log.rates).toEqual([0.75, 1, 1.25]);
  });

  test('a catch-up overtaken by a wrap ends at 1×; two records later the hold-back starts', () => {
    const { log, at } = playing();
    at(40, -100);
    at(60, 100);
    expect(log.rates).toEqual([1.25, 1]);
    at(80, 100);
    expect(log.rates).toEqual([1.25, 1]);
    at(100, 100);
    expect(log.rates).toEqual([1.25, 1, 0.75]);
  });

  test('an unmute ends it at once', () => {
    const { f, log, state, hold } = playing();
    hold();
    state.allowed = false;
    f.volumeChanged();
    expect(log.rates).toEqual([0.75, 1]);
  });

  test.each([
    ['hold-back', 60, 0.75],
    ['catch-up', -60, 1.25],
  ])('a failed seek during a %s puts 1× back', (_, lead, rate) => {
    const { f, log, at } = playing();
    at(40, lead);
    at(60, lead);
    expect(log.rates).toEqual([rate]);
    f.seekFailed();
    expect(log.rates).toEqual([rate, 1]);
  });
});

describe('giving up', () => {
  test.each([
    ['an unchanged', () => 60],
    ['a growing', (t: number) => 60 + (t - 60) / 100],
  ])(
    '%s lead through a second at 0.75×: 1× with one warning for the rest of the play; a wrap past two frames is then a jump',
    (_, lead) => {
      const { f, log, state, at } = playing();
      at(40, 60);
      for (let t = 60; t < 1060; t += 20) at(t, lead(t));
      expect(log.rates).toEqual([0.75]);
      for (let t = 1060; t < 1500; t += 20) at(t, lead(t));
      expect(log.rates).toEqual([0.75, 1]);
      expect(log.warns).toHaveLength(1);
      expect(log.warns[0]).toMatch(/no closer .* ahead.* 0\.75×.*rest of this/);
      // The catch-up is given up with it.
      at(1500, -100);
      expect(log.rates).toEqual([0.75, 1]);
      at(1520, 41, { judge: true, late: 30 });
      expect(log.seeks).toEqual(['jump 76']);
      // A new play corrects again.
      f.record(1540, 1540);
      expect(log.plays).toBe(2);
      state.pos = 1560 + 80;
      f.record(1560, 1560);
      state.pos = 1580 + 80;
      f.record(1580, 1580);
      expect(log.rates).toEqual([0.75, 1, 0.75]);
      expect(log.warns).toHaveLength(1);
    }
  );

  test('a lead that shrank through the second renews it; the reading compared is the one as read', () => {
    const { log, at } = playing();
    // Read 30 ms late at the start, on time after it.
    at(40, 90, { late: 30 });
    at(60, 90, { late: 30 });
    for (let t = 80; t <= 1060; t += 20) at(t, 70);
    expect(log.rates).toEqual([0.75]);
    for (let t = 1080; t <= 2040; t += 20) at(t, 70);
    expect(log.warns).toEqual([]);
    at(2060, 70);
    expect(log.warns).toHaveLength(1);
  });
});

describe('the behind side is as it was', () => {
  test('30 ms behind read 20 ms late starts nothing; 41 ms behind as read starts the catch-up at its first record', () => {
    const { log, at } = playing();
    at(40, -30, { late: 20 });
    at(60, -30, { late: 20 });
    expect(log.rates).toEqual([]);
    at(80, -41, { late: 20 });
    expect(log.rates).toEqual([1.25]);
  });

  test('an unchanged lag through a second at 1.25× goes on; only a growing one gives up', () => {
    const { log, at } = playing();
    for (let t = 40; t < 2000; t += 20) at(t, -60);
    expect(log.rates).toEqual([1.25]);
    expect(log.warns).toEqual([]);
  });
});

// ---- the media target on a player ------------------------------------------

describe('through a player', () => {
  let frames: Frames;
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: [
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'Date',
        'performance',
      ],
    });
    frames = new Frames();
    frames.install();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('reportError', () => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** A 10 s clip at 50 fps without loop, played by a player whose clock is `base` ms off the page's. */
  async function live(
    o: {
      sync?: MediaSync;
      muted?: boolean;
      base?: number;
      /** Draws carry no clock reader, as an older writer's. */
      noReader?: boolean;
    } = {}
  ) {
    const el = new FakeMedia();
    el.muted = o.muted ?? true;
    el.load({ duration: 10 });
    await vi.advanceTimersByTimeAsync(0);
    const media = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: 50,
      frames: 500,
      ...(o.sync ? { sync: o.sync } : {}),
    });
    const rates: number[] = [];
    const rate = Object.getOwnPropertyDescriptor(
      FakeMedia.prototype,
      'playbackRate'
    )!;
    Object.defineProperty(el, 'playbackRate', {
      get: () => rate.get!.call(el),
      set: (r: number) => {
        rates.push(r);
        rate.set!.call(el, r);
      },
    });
    const base = o.base ?? 0;
    const clock = new FakeClock();
    clock.t = Date.now() + base;
    clock.now = () => Date.now() + base;
    const draw = (media as any)[drawTarget].bind(media);
    if (o.noReader) {
      (media as any)[drawTarget] = ({ now, ...info }: DrawInfo) => draw(info);
    }
    const player = createPlayer({ clock });
    const run = async (ms: number) => {
      for (let done = 0; done < ms; done += 16) {
        await vi.advanceTimersByTimeAsync(16);
        clock.advance(Date.now() + base);
        await settle();
        clock.tick(Date.now() + base);
        await settle();
        frames.frame();
        await settle();
      }
    };
    await run(300);
    // Drawn before the media target, taking `slow` ms of the page's time.
    const work = {
      x: 0,
      slow: 0,
      [drawTarget]() {
        vi.setSystemTime(Date.now() + work.slow);
      },
    };
    player.play(
      fromTo(work, { x: 0 }, { x: 1, duration: 10_000, ease: 'linear' })
    );
    player.play(mediaTime(media));
    await run(500);
    expect(el.plays).toBe(1);
    rates.length = el.seeks.length = 0;
    return { el, media, draw, clock, run, rates, work };
  }

  test('a clip whose own clock runs ahead is held back, with no seek, pause or second play()', async () => {
    const l = await live();
    l.el.stall(-120);
    await l.run(1000);
    expect(l.rates).toEqual([0.75, 1]);
    expect(l.el.seeks).toEqual([]);
    expect(l.el.pauses).toBe(0);
    expect(l.el.plays).toBe(1);
  });

  test.each<[MediaSync, boolean, number[]]>([
    ['auto', false, []],
    ['none', true, []],
    ['catch-up', false, [0.75, 1]],
  ])('sync %s, muted %s', async (sync, muted, rates) => {
    const l = await live({ sync, muted });
    l.el.stall(-120);
    await l.run(1000);
    expect(l.rates).toEqual(rates);
    expect(l.el.seeks).toEqual([]);
  });

  test.each([0, 30, -30, 5e6])(
    'a clock %i ms off the page’s own: the same hold-back',
    async (base) => {
      const near = await live({ base });
      near.el.stall(-30);
      await near.run(500);
      expect(near.rates).toEqual([]);
      const far = await live({ base });
      far.el.stall(-60);
      await far.run(1000);
      expect(far.rates).toEqual([0.75, 1]);
    }
  );

  test('work drawn before the clip in the same write counts as lateness; without a clock reader it reads as a lead', async () => {
    // 30 ms ahead, read 30 ms late.
    const known = await live();
    known.work.slow = 30;
    known.el.stall(-30);
    await known.run(500);
    expect(known.rates).toEqual([]);
    const unknown = await live({ noReader: true });
    unknown.work.slow = 30;
    unknown.el.stall(-30);
    await unknown.run(500);
    expect(unknown.rates[0]).toBe(0.75);
  });

  test('of two draws in one task the last one’s time and reader are used, once; a draw off real time ends a hold-back', async () => {
    const l = await live();
    l.el.stall(-120);
    await l.run(64);
    expect(l.rates).toEqual([0.75]);
    const first = vi.fn(() => l.clock.now());
    const last = vi.fn(() => l.clock.now());
    const time = l.clock.now();
    const value = l.media.time;
    l.media.time = value + 16;
    l.draw({ time: time + 16, realTime: true, now: first });
    l.media.time = value + 17;
    l.draw({ time: time + 17, realTime: true, now: last });
    await settle();
    expect(first).not.toHaveBeenCalled();
    expect(last).toHaveBeenCalledTimes(1);
    l.draw({ time: time + 18, realTime: false });
    await settle();
    expect(l.rates).toEqual([0.75, 1]);
    expect(l.el.paused).toBe(true);
  });
});
