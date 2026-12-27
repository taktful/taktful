import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  createPlayer,
  drawTarget,
  drawVerdict,
  fromTo,
  repeat,
  type DrawInfo,
} from '../src/index.ts';
import { createMedia, mediaTime, type MediaSync } from '../src/media.ts';
import { Follower, type FollowPort } from '../src/media-follow.ts';
import { FakeClock } from './support/fake-clock.ts';
import { FakeMedia, Frames, settle } from './support/fake-media.ts';

// A clip that runs ahead of the timeline is held back at 0.75× instead of
// being jumped (item 261): when it starts, what it reads, when it ends and
// when it gives up. After a give-up, of either correction, the next is tried
// after a wait that doubles (item 328). A clip at its end isn't corrected
// (item 337). A catch-up that starts on a clip standing still gets a second
// from the clip's first move (item 336), and so does one whose clip stands
// later (item 339). A catch-up that hasn't stood and hardly comes closer goes
// on, and warns (item 341).

interface At {
  /** How late the position is read (ms); absent: no clock reader. */
  late?: number;
  judge?: boolean;
  /** The value, when it isn't the line's. */
  v?: number;
}

/** A play whose line is value = t, at 50 fps unless `frameMs` says, on a 2000 ms loop. */
function playing(
  o: { allowed?: boolean; loop?: boolean; frameMs?: number } = {}
) {
  const { frameMs = 20 } = o;
  const log = {
    plays: 0,
    pauses: 0,
    seeks: [] as string[],
    rates: [] as number[],
    warns: [] as string[],
    /** Reads of the position and of the clock, in order. */
    reads: [] as string[],
  };
  const state = {
    pos: 0,
    allowed: o.allowed ?? true,
    ended: false,
    end: undefined as number | undefined,
    silent: true,
    toJudge: false,
  };
  let pending: number | undefined;
  const port: FollowPort = {
    frameMs,
    loopMs: () => (o.loop === false ? undefined : 2000),
    frameOf: (v) => Math.floor((((v % 2000) + 2000) % 2000) / frameMs + 1e-6),
    position: () => {
      log.reads.push('position');
      return state.pos;
    },
    atEnd: () => state.ended,
    endMs: () => state.end,
    silent: () => state.silent,
    toJudge: () => state.toJudge,
    pendingSeek: () => pending,
    correctionAllowed: () => state.allowed,
    pause: () => void log.pauses++,
    play: () => void log.plays++,
    seek: (f, kind) => {
      log.seeks.push(`${kind} ${f}`);
      state.pos = (f + 0.5) * frameMs;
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
    '%s lead through a second at 0.75×: 1× with one warning; a wrap past two frames is then a jump',
    (_, lead) => {
      const { f, log, state, at } = playing();
      at(40, 60);
      for (let t = 60; t < 1060; t += 20) at(t, lead(t));
      expect(log.rates).toEqual([0.75]);
      for (let t = 1060; t < 1500; t += 20) at(t, lead(t));
      expect(log.rates).toEqual([0.75, 1]);
      expect(log.warns).toHaveLength(1);
      expect(log.warns[0]).toMatch(
        /no closer .* ahead.* 0\.75×.* again after 10 s/
      );
      // The catch-up waits with it.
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

describe('after a give-up', () => {
  /** Records 20 ms apart, on from the play's start. */
  function drive(o: { loop?: boolean } = {}) {
    const p = playing(o);
    const d = {
      ...p,
      t: 20,
      v: 20,
      /** The next 1× record, the clip `lead` ms ahead of its value. */
      step(lead: number, { late, judge }: At = {}) {
        d.t += 20;
        d.v += 20;
        p.state.pos = d.v + lead;
        const t = d.t;
        p.f.record(
          d.v,
          t,
          judge,
          late === undefined ? undefined : () => t + late
        );
      },
      /** Up to and with the record at `t`. */
      until(t: number, lead: number) {
        while (d.t < t) d.step(lead);
      },
      /** A correction that starts now and gives up; the time it does. */
      giveUp(kind: Kind): number {
        const [rate, off] = kinds[kind];
        const n = p.log.rates.length;
        if (kind === 'hold-back') d.step(off);
        d.step(off);
        expect(p.log.rates.slice(n)).toEqual([rate]);
        for (let i = 1; i < 50; i++) d.step(off * (1 + i / 1000));
        expect(p.log.rates.slice(n)).toEqual([rate]);
        d.step(off * 1.05);
        expect(p.log.rates.slice(n)).toEqual([rate, 1]);
        return d.t;
      },
      /** No correction until `wait` ms after `end`, however far off. */
      quiet(end: number, wait: number, kind: Kind) {
        const n = p.log.rates.length;
        d.until(end + wait - 20, kinds[kind][1]);
        expect(p.log.rates.length).toBe(n);
      },
    };
    return d;
  }
  type Kind = 'catch-up' | 'hold-back';
  const kinds: Record<Kind, [rate: number, lead: number]> = {
    'catch-up': [1.25, -100],
    'hold-back': [0.75, 100],
  };
  const each = (['catch-up', 'hold-back'] as const).flatMap((kind) =>
    [true, false].map((loop) => ({ kind, loop }))
  );

  test.each(each)(
    'a $kind (loop: $loop) is tried again after 10, 20 and 40 s, with one warning',
    ({ kind, loop }) => {
      const d = drive({ loop });
      for (const wait of [10_000, 20_000, 40_000]) {
        // From the second round this starts at the wait's last instant.
        d.quiet(d.giveUp(kind), wait, kind);
      }
      d.giveUp(kind);
      expect(d.log.warns).toHaveLength(1);
      expect(d.log.warns[0]).toMatch(/ again after 10 s, then after twice/);
      expect(d.log.seeks).toEqual([]);
      expect(d.log.pauses).toBe(0);
      expect(d.log.plays).toBe(1);
    }
  );

  test('not a millisecond before the 10 s', () => {
    const d = drive({ loop: false });
    d.quiet(d.giveUp('catch-up'), 10_000, 'catch-up');
    const { f, state, log, t, v } = d;
    const at = (dt: number) => {
      state.pos = v + dt - 100;
      f.record(v + dt, t + dt);
    };
    at(19);
    expect(log.rates).toEqual([1.25, 1]);
    at(20);
    expect(log.rates).toEqual([1.25, 1, 1.25]);
  });

  test('the wait stops the other correction too', () => {
    const d = drive();
    const end = d.giveUp('hold-back');
    d.quiet(end, 10_000, 'catch-up');
    d.step(-100);
    expect(d.log.rates).toEqual([0.75, 1, 1.25]);
  });

  const ends: [string, Kind, (d: ReturnType<typeof drive>) => void][] = [
    ['a catch-up less than a frame behind', 'catch-up', (d) => d.step(-19)],
    ['a hold-back less than a frame ahead', 'hold-back', (d) => d.step(19)],
    [
      'a hold-back not ahead at the record’s time',
      'hold-back',
      (d) => d.step(60, { late: 100 }),
    ],
  ];
  test.each(ends)(
    '%s ends normally: the next give-up waits 10 s again',
    (_, kind, end) => {
      const d = drive();
      d.quiet(d.giveUp(kind), 10_000, kind);
      d.quiet(d.giveUp(kind), 20_000, kind);
      if (kind === 'hold-back') d.step(100);
      d.step(kinds[kind][1]);
      expect(d.log.rates.at(-1)).toBe(kinds[kind][0]);
      end(d);
      expect(d.log.rates.at(-1)).toBe(1);
      d.quiet(d.giveUp(kind), 10_000, kind);
      d.giveUp(kind);
      expect(d.log.warns).toHaveLength(1);
    }
  );

  /**
   * Each ends the play. The warnings are those of a give-up before it and two
   * after; the wait is the next play's: a cut or a jump keeps the doubled one,
   * an end of the play goes back to the first.
   */
  const plays: [
    string,
    number,
    number,
    (d: ReturnType<typeof drive>) => void,
  ][] = [
    ['a cut', 1, 20_000, (d) => ((d.v += 1000), d.step(0))],
    ['a jump at a wrap', 1, 20_000, (d) => d.step(-100, { judge: true })],
    [
      'a failed seek, then a stop',
      2,
      10_000,
      (d) => (d.f.seekFailed(), d.f.record(d.v, (d.t += 20))),
    ],
    ['a stop', 2, 10_000, (d) => d.f.record(d.v, (d.t += 20))],
    [
      'the end of the play that drew it',
      2,
      10_000,
      (d) => d.f.end(d.v, (d.t += 20)),
    ],
    [
      'a time that went back',
      2,
      10_000,
      (d) => d.f.record((d.v -= 40), (d.t -= 40)),
    ],
    ['a reset (seek mode)', 2, 10_000, (d) => d.f.reset()],
    ['an interruption', 2, 10_000, (d) => d.f.interrupted()],
    ['the watchdog', 2, 10_000, (d) => d.f.watchdog()],
  ];
  test.each(plays)(
    '%s and a new play: corrected at once, warnings in all: %i, the wait %i ms',
    (_, warns, wait, end) => {
      const d = drive();
      d.quiet(d.giveUp('catch-up'), 5000, 'catch-up');
      end(d);
      expect(d.f.mode).toBe('paused');
      d.step(0);
      if (d.f.mode === 'paused') d.step(0);
      expect(d.f.mode).toBe('playing');
      d.quiet(d.giveUp('catch-up'), wait, 'catch-up');
      d.giveUp('catch-up');
      expect(d.log.warns).toHaveLength(warns);
      if (warns === 2) expect(d.log.warns[1]).toMatch(/ again after 10 s/);
    }
  );

  test('a wrap past two frames is a jump during the wait, measured as read; within two frames it changes nothing', () => {
    const over = drive();
    over.giveUp('hold-back');
    over.step(41, { judge: true, late: 30 });
    expect(over.log.seeks).toHaveLength(1);
    const within = drive();
    const end = within.giveUp('hold-back');
    within.step(40, { judge: true, late: 30 });
    within.step(-40, { judge: true });
    expect(within.log.seeks).toEqual([]);
    within.quiet(end, 10_000, 'hold-back');
    within.quiet(within.giveUp('hold-back'), 20_000, 'hold-back');
    expect(within.log.warns).toHaveLength(1);
  });

  test('a wrap past two frames is still a jump after the wait and during the next try', () => {
    const after = drive();
    after.quiet(after.giveUp('catch-up'), 10_000, 'catch-up');
    after.step(-100, { judge: true });
    expect(after.log.seeks).toHaveLength(1);
    expect(after.log.rates).toEqual([1.25, 1]);
    const during = drive();
    during.quiet(during.giveUp('catch-up'), 10_000, 'catch-up');
    during.step(-100);
    expect(during.log.rates).toEqual([1.25, 1, 1.25]);
    during.step(-100, { judge: true });
    expect(during.log.seeks).toHaveLength(1);
    expect(during.log.rates).toEqual([1.25, 1, 1.25, 1]);
    // The play after the jump leaves a wrap to the correction again.
    during.step(0);
    during.step(-100, { judge: true });
    expect(during.log.seeks).toHaveLength(1);
    expect(during.log.rates.at(-1)).toBe(1.25);
  });

  test('a wrap is left to the correction again once one has ended normally', () => {
    const d = drive();
    d.quiet(d.giveUp('catch-up'), 10_000, 'catch-up');
    d.step(-100);
    d.step(-10);
    d.step(-100, { judge: true });
    expect(d.log.seeks).toEqual([]);
    expect(d.log.rates).toEqual([1.25, 1, 1.25, 1, 1.25]);
  });

  test('an unmute and a mute leave the wait', () => {
    const d = drive();
    const end = d.giveUp('catch-up');
    d.quiet(end, 5000, 'catch-up');
    d.state.allowed = false;
    d.f.volumeChanged();
    d.state.allowed = true;
    d.f.volumeChanged();
    d.quiet(end, 10_000, 'catch-up');
    d.quiet(d.giveUp('catch-up'), 20_000, 'catch-up');
  });

  test('a lag that goes away on its own leaves the doubled wait', () => {
    const d = drive();
    const end = d.giveUp('catch-up');
    d.until(end + 15_000, 0);
    expect(d.log.rates).toEqual([1.25, 1]);
    d.quiet(d.giveUp('catch-up'), 20_000, 'catch-up');
  });

  test('a clip without loop that loses ground through two tries catches up at the third', () => {
    const d = drive({ loop: false });
    let pos = 20;
    // Under 500 ms in all, past which it is sought in the wait.
    const slow = (t: number) =>
      (t > 1000 && t <= 2500) || (t > 12_400 && t <= 13_500);
    for (let t = 40; t <= 100_000; t += 20) {
      pos += 20 * (slow(t) ? 0.9 : (d.log.rates.at(-1) ?? 1));
      d.step(pos - t);
    }
    expect(d.log.rates).toEqual([1.25, 1, 1.25, 1, 1.25, 1]);
    expect(Math.abs(pos - 100_000)).toBeLessThan(20);
    expect(d.log.warns).toHaveLength(1);
    expect(d.log.seeks).toEqual([]);
  });

  test.each([true, false])(
    'a host that ignores the rate (loop: %s): a lag that stays goes on at 1.25×, with no give-up',
    (loop) => {
      const d = drive({ loop });
      d.until(60_000, -100);
      expect(d.log.rates).toEqual([1.25]);
      expect(d.log.warns).toEqual([
        'media: the clip came no more than 20 ms closer to the timeline (100 ms) through a second at 1.25×; it stays at 1.25×, but the browser may ignore the rate, or only just keep up',
      ]);
    }
  );

  test('predict() leaves the wait, its doubling and the warning as they are', () => {
    const d = drive();
    const twin = drive();
    const both = (lead: number, judge = false) => {
      const t = d.t + 20;
      const v = d.v + 20;
      d.state.pos = v + lead;
      for (let i = 0; i < 3; i++) {
        d.f.predict(v, t, (x) => x);
        d.f.predict(v, t, (x) => x, true);
      }
      d.step(lead, { judge });
      twin.step(lead, { judge });
      expect(d.log.rates).toEqual(twin.log.rates);
    };
    // The lag grows throughout, but for a jump in the wait after the second
    // give-up and a normal end in the fourth try.
    while (d.t < 90_000) {
      const t = d.t + 20;
      both(t === 61_500 ? 0 : -100 - t / 1000, t === 20_000);
    }
    expect(d.log.rates).toEqual(Array(6).fill([1.25, 1]).flat());
    expect(d.log.warns).toHaveLength(1);
    expect(d.log.seeks).toHaveLength(1);
    expect({ ...d.log, reads: [] }).toEqual({ ...twin.log, reads: [] });
  });
});

describe('a clip at its end', () => {
  test.each([
    ['behind', -100],
    ['ahead', 100],
  ])('%s the line: no correction starts, and no lead is counted', (_, lead) => {
    const { log, state, at } = playing({ loop: false });
    at(40, 60);
    state.ended = true;
    for (let t = 60; t <= 3000; t += 20) at(t, lead);
    state.ended = false;
    at(3020, 60);
    expect(log.rates).toEqual([]);
    expect(log.warns).toEqual([]);
    expect(log.seeks).toEqual([]);
  });

  test.each([
    ['catch-up', -100, 1.25, 1040],
    ['hold-back', 100, 0.75, 1060],
  ])(
    'a %s ends at 1×, also at the check it would give up at, and the next may start at once',
    (_, lead, rate, check) => {
      for (const end of [500, check]) {
        const { log, state, at } = playing({ loop: false });
        at(40, lead);
        at(60, lead);
        for (let t = 80; t < end; t += 20) at(t, lead * (1 + t / 1000));
        expect(log.rates).toEqual([rate]);
        state.ended = true;
        at(end, lead * 3);
        expect(log.rates).toEqual([rate, 1]);
        for (let t = end + 20; t < 3000; t += 20) at(t, lead * 3);
        state.ended = false;
        at(3000, lead);
        at(3020, lead);
        expect(log.rates).toEqual([rate, 1, rate]);
        expect(log.warns).toEqual([]);
      }
    }
  );

  test('a retry that the end cuts short leaves the doubled wait and the one warning', () => {
    const { log, state, at } = playing({ loop: false });
    let t = 20;
    const until = (end: number, lead: () => number) => {
      while (t < end) at((t += 20), lead());
    };
    const growing = () => -100 - t / 1000;
    until(1040, growing);
    expect(log.rates).toEqual([1.25, 1]);
    until(11_100, growing);
    expect(log.rates).toEqual([1.25, 1, 1.25]);
    state.ended = true;
    until(11_200, growing);
    state.ended = false;
    // It starts at 11 220, gives up at 12 220 and waits 20 s.
    until(32_200, growing);
    expect(log.rates).toEqual([1.25, 1, 1.25, 1, 1.25, 1]);
    until(32_220, growing);
    expect(log.rates.at(-1)).toBe(1.25);
    expect(log.warns).toHaveLength(1);
  });

  test('predict() at the end writes no rate and leaves the correction', () => {
    const { f, log, state, at } = playing({ loop: false });
    at(40, -100);
    state.ended = true;
    state.pos = -40;
    expect(f.predict(60, 60, (x) => x)).toEqual([]);
    expect(log.rates).toEqual([1.25]);
    at(60, -100);
    expect(log.rates).toEqual([1.25, 1]);
  });
});

describe('a catch-up that starts on a clip standing still', () => {
  /**
   * The catch-up starts at 40, the clip 100 ms behind at -60, and it stands
   * there up to `moves`: the record that finds it 20 ms on, `lag` behind.
   */
  function resumed(moves: number, o: At = {}) {
    const p = playing({ loop: false });
    const stand = (to: number) => {
      for (let t = 40; t < to; t += 20) p.at(t, -60 - t);
    };
    stand(moves);
    const lag = moves + 40;
    p.at(moves, -lag, o);
    /** The same lag at each record from `from` up to `to`. */
    const keep = (from: number, to: number, by = lag) => {
      for (let t = from; t < to; t += 20) p.at(t, -by);
    };
    return { ...p, lag, keep };
  }

  const less =
    /came no more than 20 ms closer to the timeline .* 1\.25×; it plays at 1×/;

  test('one second from the first move; exactly 20 ms closer gives up, more goes on', () => {
    const exact = resumed(520);
    exact.keep(540, 1520);
    expect(exact.log.rates).toEqual([1.25]);
    exact.at(1520, -(exact.lag - 20));
    expect(exact.log.rates).toEqual([1.25, 1]);
    expect(exact.log.warns).toHaveLength(1);
    expect(exact.log.warns[0]).toBe(
      'media: the clip came no more than 20 ms closer to the timeline (540 ms) through a second at 1.25×; it plays at 1×, and may be corrected again after 10 s, then after twice as long each time that fails'
    );
    const more = resumed(520);
    more.keep(540, 1520);
    more.at(1520, -(more.lag - 20.5));
    expect(more.log.rates).toEqual([1.25]);
    expect(more.log.warns).toEqual([]);
  });

  test('the time from the record to the read counts at both ends', () => {
    // 560 behind at 520, read 10 ms late: 570 at the read.
    for (const [off, rates] of [
      [545, [1.25, 1]],
      [544, [1.25]],
    ] as const) {
      const p = resumed(520, { late: 10 });
      p.keep(540, 1520);
      p.at(1520, -off, { late: 5 });
      expect(p.log.rates).toEqual(rates);
    }
  });

  test('after a stand every second must bring it more than 20 ms closer', () => {
    const p = resumed(520);
    p.keep(540, 1520);
    p.keep(1520, 2520, 500);
    expect(p.log.rates).toEqual([1.25]);
    p.at(2520, -500);
    expect(p.log.rates).toEqual([1.25, 1]);
    expect(p.log.warns).toHaveLength(1);
    expect(p.log.warns[0]).toMatch(less);
  });

  test('the first move one record before the first check, or at it, gets the second; one record after is too late', () => {
    for (const moves of [1020, 1040]) {
      const p = resumed(moves);
      p.keep(moves + 20, moves + 1000);
      expect(p.log.rates).toEqual([1.25]);
      p.at(moves + 1000, -p.lag);
      expect(p.log.rates).toEqual([1.25, 1]);
      expect(p.log.warns[0]).toMatch(less);
    }
    const p = playing({ loop: false });
    for (let t = 40; t < 1040; t += 20) p.at(t, -60 - t);
    expect(p.log.rates).toEqual([1.25]);
    p.at(1040, -1100);
    expect(p.log.rates).toEqual([1.25, 1]);
    p.at(1060, -1080);
    expect(p.log.rates).toEqual([1.25, 1]);
    expect(p.log.warns).toHaveLength(1);
    expect(p.log.warns[0]).toContain('stalled or ran slow');
  });

  test('a first move back is part of the stand: the second starts at the move on after it', () => {
    const { log, at } = playing({ loop: false });
    for (let t = 40; t < 500; t += 20) at(t, -60 - t);
    at(500, -565);
    for (let t = 520; t < 1520; t += 20) at(t, -565);
    expect(log.rates).toEqual([1.25]);
    at(1520, -565);
    expect(log.rates).toEqual([1.25, 1]);
    expect(log.warns[0]).toMatch(less);
  });

  test('a clip that moved at once and stands later gets one too', () => {
    const { log, at } = playing({ loop: false });
    at(40, -100);
    at(60, -100);
    for (let t = 80; t < 600; t += 20) at(t, -20 - t);
    for (let t = 600; t < 1600; t += 20) at(t, -600);
    expect(log.rates).toEqual([1.25]);
    at(1600, -600);
    expect(log.rates).toEqual([1.25, 1]);
  });

  test('a first move that leaves less to make up than at the start earns none: the lag that stays goes on', () => {
    const { log, at } = playing({ loop: false });
    at(40, -100);
    at(60, -120);
    for (let t = 80; t < 3000; t += 20) at(t, -90);
    expect(log.rates).toEqual([1.25]);
    expect(log.warns).toEqual([
      'media: the clip came no more than 20 ms closer to the timeline (90 ms) through a second at 1.25×; it stays at 1.25×, but the browser may ignore the rate, or only just keep up',
    ]);
  });

  test('a clip that stands again within that second gets another', () => {
    const p = resumed(520);
    for (let t = 540; t < 1000; t += 20) p.at(t, -(t + 50));
    p.keep(1000, 2000, 1030);
    expect(p.log.rates).toEqual([1.25]);
    p.at(2000, -1030);
    expect(p.log.rates).toEqual([1.25, 1]);
    expect(p.log.warns[0]).toMatch(less);
  });

  test('its give-up waits 10 s, to the record', () => {
    const p = resumed(520);
    p.keep(540, 11_520);
    expect(p.log.rates).toEqual([1.25, 1]);
    p.at(11_520, -p.lag);
    expect(p.log.rates).toEqual([1.25, 1, 1.25]);
    expect(p.log.warns).toHaveLength(1);
  });

  test('the clip’s end at that second’s end is no give-up', () => {
    const p = resumed(520);
    p.keep(540, 1520);
    p.state.ended = true;
    p.keep(1520, 3000);
    expect(p.log.rates).toEqual([1.25, 1]);
    expect(p.log.warns).toEqual([]);
  });

  interface Clip {
    /** It stands from 20 up to this time. */
    until: number;
    /** Its speed at the rate written: that rate unless given. */
    speed?: (rate: number) => number;
    loop?: boolean;
    /** Where it starts to stand (ms). */
    from?: number;
    /** The time from the catch-up's first record to the next (ms); else 20. */
    gap?: number;
    /** What its position reads instead. */
    reads?: (position: number, i: number) => number;
    late?: (i: number) => number;
    predicts?: boolean;
  }
  /** A clip on a 1× line, a record each 20 ms, up to `to`. */
  function run(to: number, o: Clip) {
    const { from = 20, speed = (r: number) => r, reads = (x: number) => x } = o;
    const p = playing({ loop: o.loop ?? false });
    /** What it plays from `a` to `b`. */
    const played = (a: number, b: number) => {
      const s = speed(p.log.rates.at(-1) ?? 1);
      const before = Math.max(0, Math.min(b, from) - a);
      return before + s * Math.max(0, b - Math.max(a, o.until));
    };
    let pos = 20;
    let t = 20;
    /** When the rate was written. */
    const wrote: number[] = [];
    for (let i = 0; t < to; i++) {
      const next = t + (o.gap && t === from + 60 ? o.gap : 20);
      pos += played(t, next);
      t = next;
      const late = o.late?.(i);
      const at = reads(pos + (late ? played(t, t + late) : 0), i);
      p.state.pos = o.loop ? at % 2000 : at;
      const now = late === undefined ? undefined : () => t + late;
      if (o.predicts) {
        for (let k = 0; k < 3; k++) {
          p.f.predict(t, t, (f) => f, false, now);
          p.f.predict(t + 2000, t + 2000, (f) => f, false, now);
        }
      }
      p.f.record(t, t, false, now);
      while (wrote.length < p.log.rates.length) wrote.push(t);
    }
    return { ...p.log, wrote };
  }

  // The clip moves after 600: 620 is the first record on time to find it so.
  const noise = (x: number, i: number) => x + (i % 2 ? 0.1 : -0.1);
  // Not even: 0.1 closer at the check than at the move.
  const closer = (x: number, i: number) => x + (i < 40 ? -0.1 : 0.1);
  test.each<[string, number, Partial<Clip>]>([
    ['exact reads', 1620, {}],
    ['reads 0.1 ms to either side', 1620, { reads: noise }],
    ['a read 0.1 ms behind, then 0.1 ms ahead', 1620, { reads: closer }],
    ['a clip 50 ppm fast', 1620, { speed: () => 1.00005 }],
    ['reads 0 to 15 ms late', 1620, { late: (i) => (i * 7) % 16 }],
  ])(
    'a host that ignores the rate gives up a second after the move: %s',
    (_, end, o) => {
      const { rates, wrote, warns } = run(3000, {
        until: 600,
        speed: () => 1,
        ...o,
      });
      expect(rates).toEqual([1.25, 1]);
      expect(wrote[1]).toBe(end);
      expect(warns).toHaveLength(1);
      expect(warns[0]).toMatch(less);
    }
  );

  test.each<[string, Clip]>([
    ['a stand of 300 ms', { until: 320 }],
    ['a stand of 600 ms', { until: 620 }],
    ['a stand of 1000 ms', { until: 1020 }],
    [
      'a decoder that reaches 1.05×',
      { until: 320, speed: (r) => Math.min(r, 1.05) },
    ],
    ['late reads', { until: 620, late: (i) => (i * 7) % 16 }],
    [
      'a 0.3 ms step after a long gap, then a stand to 600 ms',
      { until: 620, gap: 200, reads: (x, i) => (i > 2 ? x + 0.3 : x) },
    ],
    [
      'positions in steps of 40 ms',
      { until: 620, reads: (x) => 40 * Math.floor(x / 40) },
    ],
    [
      'positions in steps of 100 ms',
      { until: 620, reads: (x) => 100 * Math.floor(x / 100) },
    ],
    [
      'a stand just before a loop’s seam',
      { from: 1990, until: 2500, loop: true },
    ],
  ])('a clip that obeys the rate is caught up: %s', (_, o) => {
    const { rates, warns, seeks } = run(12_000, o);
    expect(rates.slice(0, 2)).toEqual([1.25, 1]);
    // Steps of 100 ms start more than one; none gives up.
    expect(warns).toEqual([]);
    expect(seeks).toEqual([]);
    expect(rates.at(-1)).toBe(1);
  });

  test.each<[string, Clip]>([
    ['given up and retried', { until: 600, speed: () => 1 }],
    ['caught up', { until: 600 }],
    ['given up standing', { until: 1500, late: (i) => i % 9 }],
  ])('predict() leaves it as it is: %s', (_, o) => {
    const plain = run(14_000, o);
    const predicted = run(14_000, { ...o, predicts: true });
    expect(predicted).toEqual({ ...plain, reads: expect.anything() });
  });
});

describe('stands anywhere in a catch-up', () => {
  /**
   * A host that plays 1.25× at `fast`, a record each 20 ms, 80 ms late to
   * start. In the stands it plays at `slow` of its rate, and its clock steps by
   * `reads` ms.
   */
  function host(
    stands: [number, number][],
    fast: number,
    to: number,
    { L = 0, slow = 0, reads = 0, delay = 80 } = {}
  ) {
    const p = playing({ loop: L > 0 });
    let pos = 20;
    const wrote: number[] = [];
    for (let t = 20; t < to;) {
      const rate = p.log.rates.at(-1) ?? 1;
      const held = stands.some(([a, b]) => t >= a && t < b);
      const part = t < delay ? 0 : held ? slow : 1;
      pos += 20 * (rate === 1.25 ? fast : rate) * part;
      t += 20;
      const at = L ? pos % L : pos;
      p.state.pos = reads ? Math.floor(at / reads + 1e-6) * reads : at;
      p.f.record(t, t);
      while (wrote.length < p.log.rates.length) wrote.push(t);
    }
    return { ...p.log, wrote };
  }
  const every = (n: number): [number, number][] =>
    Array.from({ length: n }, (_, k) => [300 + 1000 * k, 600 + 1000 * k]);

  test.each<[string, [number, number][], number]>([
    ['one of 300 ms at 1.05×', [[300, 600]], 1.05],
    ['one of 600 ms', [[300, 900]], 1.25],
    [
      'three of 300 ms, 350 ms apart, at 1.05×',
      [
        [300, 600],
        [950, 1250],
        [1600, 1900],
      ],
      1.05,
    ],
    ['four of 300 ms, a second apart', every(4), 1.25],
  ])('a host that obeys the rate catches up: %s', (_, stands, fast) => {
    const { rates, warns, seeks } = host(stands, fast, 25_000);
    // The first stand may end one catch-up and start another.
    expect(rates.at(-1)).toBe(1);
    expect(warns).toEqual([]);
    expect(seeks).toEqual([]);
  });

  test.each<[string, [number, number][], number]>([
    ['one', [[300, 600]], 1620],
    [
      'one each second: past a second thrown away, they are taken out',
      every(9),
      2940,
    ],
  ])('a host that ignores the rate gives up: %s', (_, stands, end) => {
    const { wrote, warns } = host(stands, 1, 6000);
    expect(wrote[1]).toBe(end);
    // Another may follow: once given up, the clip is sought.
    expect(warns[0]).toContain('came no more than 20 ms closer');
    expect(warns[0]).toContain('it plays at 1×');
  });

  test('a host that loses more than it makes up gives up once it is a second further behind', () => {
    const { warns } = host(every(30), 1.25, 9000);
    expect(warns[0]).toContain('stalled or ran slow');
  });

  test.each([80, 100, 120, 140, 160, 180, 200])(
    'a clock that steps by 100 ms doesn’t make a start %i ms late a stand',
    (delay) => {
      const { warns } = host([], 1.05, 15_000, { reads: 100, delay });
      expect(warns).toEqual([]);
    }
  );

  test('in a loop, a clip that runs slow past half of it loses only what it loses', () => {
    // 900 ms in 2 s, while it moves 1100: under the bound.
    const { warns, seeks } = host([[300, 2300]], 1.25, 20_000, {
      L: 2000,
      slow: 0.55 / 1.25,
    });
    expect(warns).toEqual([]);
    expect(seeks).toEqual([]);
  });

  test('in a loop, a stand past half of it isn’t a lead while it lasts, and gives nothing up', () => {
    const { rates, warns, seeks } = host([[200, 1220]], 1.25, 12_000, {
      L: 2000,
    });
    // Once it moves, it is nearest as a lead, and held back.
    expect(rates).toEqual([1.25, 1, 0.75, 1]);
    expect(warns).toEqual([]);
    expect(seeks).toEqual([]);
  });

  test('in a loop, a clip that stands for good gives up once, a second further behind', () => {
    const { rates, wrote, warns } = host([[200, 1e9]], 1.25, 5000, {
      L: 2000,
    });
    expect(rates).toEqual([1.25, 1]);
    expect(wrote[1]).toBe(1240);
    expect(warns[0]).toContain('stalled or ran slow');
  });

  test('in a loop, noise in the reads of a clip that stood past half of it is no move', () => {
    const p = playing();
    const wrote: number[] = [];
    // Reads 12 ms apart, 4 ms under and over in turn: every other step is 8 in 12.
    for (let k = 0, t = 20, pos = 20; t < 3000; k++) {
      if (t < 200) pos += 12;
      t += 12;
      p.state.pos = pos + (t < 200 ? 0 : k % 2 ? 4 : -4);
      p.f.record(t, t);
      while (wrote.length < p.log.rates.length) wrote.push(t);
    }
    expect(p.log.rates.slice(0, 2)).toEqual([1.25, 1]);
    expect(wrote[1]).toBe(1256);
    expect(p.log.warns[0]).toContain('stalled or ran slow');
  });

  test('in a loop, a 9 ms step in 12 ms past half of it cannot end a stand alone', () => {
    const p = playing();
    for (let t = 40; t <= 300; t += 20) p.at(t, -950);
    for (let t = 320; t <= 400; t += 20) p.at(t, -650 - t);
    p.at(412, -641 - 412);
    expect(p.log.rates).toEqual([1.25]);
    for (let t = 420; t < 1300; t += 20) p.at(t, -650 - t);
    expect(p.log.rates).toEqual([1.25]);
    p.at(1300, -1950);
    expect(p.log.rates).toEqual([1.25, 1]);
    expect(p.log.warns[0]).toContain('stalled or ran slow');
  });

  test('in a loop, a clip that stood past half of it has moved at 15 ms, not at 14', () => {
    const stood = () => {
      const p = playing();
      for (let t = 40; t <= 300; t += 20) p.at(t, -950);
      for (let t = 320; t <= 400; t += 20) p.at(t, -650 - t);
      return p;
    };
    const noise = stood();
    noise.at(420, -636 - 420);
    for (let t = 440; t < 1300; t += 20) noise.at(t, -650 - t);
    expect(noise.log.rates).toEqual([1.25]);
    noise.at(1300, -1950);
    expect(noise.log.rates).toEqual([1.25, 1]);
    // Moving, it is a lead by the nearest way round: the catch-up ends.
    const move = stood();
    move.at(420, -635 - 420);
    expect(move.log.rates).toEqual([1.25, 1]);
    expect(move.log.warns).toEqual([]);
  });

  test('in a loop, a clip that ran slow past half of it is a lead at once when it speeds up', () => {
    // It is behind where it was a stand ago, by the nearest way round.
    const { rates, wrote } = host([[200, 2200]], 1.25, 7000, {
      L: 2000,
      slow: 0.4,
    });
    expect(rates).toEqual([1.25, 1, 0.75, 1]);
    expect(wrote[1]).toBe(2220);
  });

  /** A 24 fps clock read 25 times a second: once a second it repeats a value. */
  function beat(fast: number, to: number) {
    const p = playing({ loop: false });
    const wrote: number[] = [];
    for (let t = 40, pos = 20; t < to; t += 40) {
      const rate = p.log.rates.at(-1) ?? 1;
      if (t > 120) pos += 40 * (rate === 1.25 ? fast : rate);
      p.state.pos = Math.floor((pos * 24) / 1000 + 1e-6) * (1000 / 24);
      p.f.record(t, t);
      while (wrote.length < p.log.rates.length) wrote.push(t);
    }
    return { ...p.log, wrote };
  }

  test('a clock that repeats a value once a second doesn’t hide a host that ignores the rate', () => {
    const { wrote, warns } = beat(1, 6000);
    expect(wrote[1]).toBe(1680);
    expect(warns[0]).toContain('came no more than 20 ms closer');
    expect(warns[0]).toContain('it plays at 1×');
  });

  test('nor make a host that catches up at 1.05× give up', () => {
    expect(beat(1.05, 12_000).warns).toEqual([]);
  });

  test('a 25 fps clock read every 34 ms repeats a value, and that is no stand', () => {
    // 40 ms in two reads of 34 is 0.588 of the time: not slow. Were every
    // repeat a stand, each would start the second again, and the host that
    // ignores the rate would be given up 1224 ms later.
    const p = playing({ loop: false });
    const wrote: number[] = [];
    for (let t = 54, pos = 20; t < 3000; t += 34) {
      if (t > 120) pos += 34;
      p.state.pos = Math.floor(pos / 40) * 40;
      p.f.record(t, t);
      while (wrote.length < p.log.rates.length) wrote.push(t);
    }
    expect(p.log.rates).toEqual([1.25, 1]);
    expect(wrote[1]).toBe(1176);
    expect(p.log.warns[0]).toContain('came no more than 20 ms closer');
    expect(p.log.warns[0]).toContain('it plays at 1×');
  });

  test('a clip that moves 23 ms through two reads 20 ms apart stood', () => {
    // 23 in 40 is 0.575 of the time: slow, as at a seam that costs 17 ms.
    const p = playing({ loop: false });
    for (let t = 40; t <= 500; t += 20) p.at(t, -100);
    p.at(520, -117);
    for (let t = 540; t < 1540; t += 20) p.at(t, -117);
    // Not a stand, it would be 'fell further behind' at 1040.
    expect(p.log.rates).toEqual([1.25]);
    p.at(1540, -117);
    expect(p.log.rates).toEqual([1.25, 1]);
    expect(p.log.warns[0]).toContain('came no more than 20 ms closer');
    expect(p.log.warns[0]).toContain('it plays at 1×');
  });

  test('a 40 ms clock read 30 times a second moves 0.6 of the time at times, and that is no stand', () => {
    const p = playing({ loop: false });
    const step = 1000 / 30;
    const wrote: number[] = [];
    // It ignores the rate, starts 80 ms late, and stands once from 300 to 600.
    for (let k = 2, pos = 20; k * step < 4000; k++) {
      const t = k * step;
      const lost = Math.max(0, Math.min(t, 600) - Math.max(t - step, 300));
      if (t > 100) pos += step - lost;
      p.state.pos = Math.floor(pos / 40 + 1e-6) * 40;
      p.f.record(t, t);
      while (wrote.length < p.log.rates.length) wrote.push(Math.round(t));
    }
    expect(p.log.rates.slice(0, 2)).toEqual([1.25, 1]);
    expect(wrote[1]).toBe(1633);
    expect(p.log.warns[0]).toContain('came no more than 20 ms closer');
    expect(p.log.warns[0]).toContain('it plays at 1×');
  });

  test.each([
    [
      685,
      'no more than 15 ms closer than the stand before left it, stays in its second',
      [1.25, 1],
    ],
    [684, 'more than 15 ms closer, is taken out', [1.25]],
  ] as const)(
    'after two stands, a stand read once that leaves the clip %i ms behind, %s',
    (lag, _, rates) => {
      const p = playing({ loop: false });
      for (let t = 40; t <= 640; t += 20) p.at(t, -100);
      for (let t = 660; t <= 940; t += 20) p.at(t, 540 - t);
      for (let t = 960; t <= 1560; t += 20) p.at(t, -400);
      for (let t = 1580; t <= 1860; t += 20) p.at(t, 1160 - t);
      // The second stand, taken out, leaves it 700 behind: the second ends at 2280.
      p.at(1880, -700);
      for (let t = 1900; t < 1980; t += 20) p.at(t, 20 - lag);
      p.at(1980, -lag);
      for (let t = 2000; t < 2280; t += 20) p.at(t, -lag);
      expect(p.log.rates).toEqual([1.25]);
      // Taken out, the second ends 40 ms later, and is compared with 720.
      for (let t = 2280; t <= 2340; t += 20) p.at(t, -lag);
      expect(p.log.rates).toEqual(rates);
    }
  );

  test('after two stands, a repeated clock tick cannot pay for headway', () => {
    const p = playing({ loop: false });
    for (let t = 40; t <= 640; t += 20) p.at(t, -100);
    for (let t = 660; t <= 940; t += 20) p.at(t, 540 - t);
    for (let t = 960; t <= 1560; t += 20) p.at(t, -400);
    for (let t = 1580; t <= 1860; t += 20) p.at(t, 1160 - t);
    p.at(1880, -700);
    // The second stand was taken out of its second. Twice the clock repeats a
    // value, then makes up for it: no more is gained than noise.
    for (let t = 1900; t < 2280; t += 20) {
      const first = t === 1900 || t === 1920;
      const second = t === 1960 || t === 1980;
      p.at(t, first ? -720 : second ? -712 : -690);
    }
    expect(p.log.rates).toEqual([1.25]);
    p.at(2280, -690);
    expect(p.log.rates).toEqual([1.25, 1]);
    expect(p.log.warns[0]).toContain('came no more than 20 ms closer');
    expect(p.log.warns[0]).toContain('it plays at 1×');
  });

  test.each([30, 40])(
    'a file %i ms longer than its declared loop stands once a pass, and a host at 1.05× still catches up',
    (over) => {
      const p = playing();
      for (let t = 20, pos = 20; t < 14_000;) {
        const rate = p.log.rates.at(-1) ?? 1;
        const held = t < 80 || (t >= 300 && t < 500);
        if (!held) pos += 20 * (rate === 1.25 ? 1.05 : rate);
        t += 20;
        p.state.pos = pos % (2000 + over);
        p.f.record(t, t);
      }
      expect(p.log.warns).toEqual([]);
      expect(p.log.seeks).toEqual([]);
    }
  );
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
    expect(log.warns).toEqual([
      'media: the clip came no more than 20 ms closer to the timeline (60 ms) through a second at 1.25×; it stays at 1.25×, but the browser may ignore the rate, or only just keep up',
    ]);
  });
});

describe('a catch-up that hasn’t stood and hardly comes closer', () => {
  const stays = /it stays at 1\.25×/;
  const gaveUp = /it plays at 1×/;

  test('exactly 20 ms closer warns and goes on; more warns nothing', () => {
    for (const [closer, n] of [
      [20, 1],
      [20.5, 0],
    ] as const) {
      const { log, at } = playing({ loop: false });
      for (let t = 40; t < 1040; t += 20) at(t, -100);
      expect(log.warns).toEqual([]);
      at(1040, -(100 - closer));
      expect(log.rates).toEqual([1.25]);
      expect(log.warns).toHaveLength(n);
    }
  });

  test('a give-up after that warning says so too, and each comes once', () => {
    const { log, at } = playing({ loop: false });
    for (let t = 40; t <= 3040; t += 20) at(t, -60);
    expect(log.warns).toHaveLength(1);
    for (let t = 3060; t <= 30_000; t += 20) at(t, -60 - (t - 3040) / 100);
    expect(log.rates.slice(0, 4)).toEqual([1.25, 1, 1.25, 1]);
    expect(log.warns).toHaveLength(2);
    expect(log.warns[0]).toMatch(stays);
    expect(log.warns[1]).toMatch(/fell further behind .* it plays at 1×/);
  });

  test('a reset lets the next play give that warning again', () => {
    const { f, log, state } = playing({ loop: false });
    for (const start of [0, 5000]) {
      if (start) {
        f.reset();
        f.record(0, start);
        state.pos = 20;
        f.record(20, start + 20);
      }
      for (let v = 40; v <= 2040; v += 20) {
        state.pos = v - 60;
        f.record(v, start + v);
      }
    }
    expect(log.rates).toEqual([1.25, 1, 1.25]);
    expect(log.warns).toHaveLength(2);
    expect(log.warns[1]).toMatch(stays);
  });

  test.each<[string, (f: Follower, t: number) => void]>([
    ['the end of the play', (f, t) => f.end(t, t)],
    ['an interruption', (f) => f.interrupted()],
    ['the watchdog', (f) => f.watchdog()],
  ])('after %s the next play can give both warnings again', (_, stop) => {
    const { f, log, at } = playing();
    /** Records from `from`: 60 ms behind for two seconds, then further. */
    const both = (from: number) => {
      const n = log.warns.length;
      let t = from;
      for (; t <= from + 2000; t += 20) at(t, -60);
      expect(log.warns.slice(n)).toEqual([expect.stringMatching(stays)]);
      const flat = t - 20;
      for (; t <= flat + 1200; t += 20) at(t, -60 - (t - flat) / 50);
      expect(log.warns.slice(n + 1)).toEqual([expect.stringMatching(gaveUp)]);
      expect(log.rates.at(-1)).toBe(1);
      return t;
    };
    let t = both(40);
    stop(f, t);
    expect(f.mode).toBe('paused');
    while (f.mode !== 'playing') at((t += 20), 0);
    both(t + 20);
  });

  test('a clip that was caught up after it doesn’t warn so again in that play', () => {
    const { log, at } = playing({ loop: false });
    for (let t = 40; t <= 1100; t += 20) at(t, -60);
    expect(log.warns).toHaveLength(1);
    at(1120, -10);
    expect(log.rates).toEqual([1.25, 1]);
    for (let t = 1140; t <= 4000; t += 20) at(t, -70);
    expect(log.rates).toEqual([1.25, 1, 1.25]);
    expect(log.warns).toHaveLength(1);
    for (let t = 4020; t <= 5200; t += 20) at(t, -70 - (t - 4000) / 50);
    expect(log.rates).toEqual([1.25, 1, 1.25, 1]);
    expect(log.warns).toHaveLength(2);
    expect(log.warns[1]).toMatch(gaveUp);
  });

  test('it gives the distance at the record’s time, as the give-up does, when the read is late', () => {
    const { log, at } = playing({ loop: false });
    for (let t = 40; t <= 1040; t += 20) at(t, -60, { late: 30 });
    expect(log.rates).toEqual([1.25]);
    expect(log.warns).toHaveLength(1);
    expect(log.warns[0]).toContain('closer to the timeline (60 ms)');
  });

  test.each([false, true])(
    'a clip that gains 5 ms a second stays at 1.25× and is not sought (loop: %s)',
    (loop) => {
      const { log, at } = playing({ loop });
      for (let t = 40; t <= 8000; t += 20) {
        const v = loop ? t % 2000 : t;
        at(t, -60 + (t - 40) / 200, { v, judge: loop && v === 0 });
      }
      expect(log.rates).toEqual([1.25]);
      expect(log.seeks).toEqual([]);
      expect(log.warns).toEqual([expect.stringMatching(stays)]);
    }
  );

  test('at 25 fps with reads 2 ms to either side, an ignored rate always warns and 1.05× never does', () => {
    for (let seed = 1; seed <= 20; seed++) {
      for (const speed of [1, 1.05]) {
        const { log, at } = playing({ loop: false, frameMs: 40 });
        let x = seed;
        const noise = () => {
          x = (x * 48271) % 2147483647;
          return (x / 2147483647) * 4 - 2;
        };
        for (let t = 40; t <= 1080; t += 20) {
          at(t, -100 + (t - 40) * (speed - 1) + noise());
        }
        expect(log.rates[0]).toBe(1.25);
        expect(log.warns).toHaveLength(speed === 1 ? 1 : 0);
      }
    }
  });

  test('predict() before each record changes nothing, across both warnings', () => {
    const run = (predicts: boolean) => {
      const { f, log, at, state } = playing({ loop: false });
      for (let t = 40; t <= 30_000; t += 20) {
        const lead = -60 - Math.max(0, t - 3040) / 100;
        // A record uses the read of its first prediction.
        state.pos = t + lead;
        for (let i = 0; predicts && i < 3; i++) f.predict(t, t, (x) => x);
        at(t, lead);
      }
      return log;
    };
    const plain = run(false);
    expect(plain.warns).toEqual([
      expect.stringMatching(stays),
      expect.stringMatching(gaveUp),
    ]);
    expect(run(true)).toEqual({ ...plain, reads: expect.anything() });
  });

  test('after a give-up the other warning is not given', () => {
    const { log, at } = playing({ loop: false });
    for (let t = 40; t <= 1040; t += 20) at(t, -60 - t / 100);
    expect(log.rates).toEqual([1.25, 1]);
    for (let t = 1060; t <= 20_000; t += 20) at(t, -80);
    expect(log.rates).toEqual([1.25, 1, 1.25]);
    expect(log.warns).toHaveLength(1);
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

  /**
   * A clip at 50 fps, 10 s unless `seconds` says, played by a player whose
   * clock is `base` ms off the page's: for as long as its `frames`, or to `to`
   * (ms), `laps` times. `drawn` is called after each draw, before the target acts on it, and
   * `found` with the element before the target is made.
   */
  async function live(
    o: {
      sync?: MediaSync;
      muted?: boolean;
      base?: number;
      /** Draws carry no clock reader, as an older writer's. */
      noReader?: boolean;
      seconds?: number;
      frames?: number;
      to?: number;
      laps?: number;
      loop?: boolean;
      timeoutMs?: number;
      drawn?: () => void;
      found?: (el: FakeMedia) => void;
    } = {}
  ) {
    const seconds = o.seconds ?? 10;
    const el = new FakeMedia();
    el.muted = o.muted ?? true;
    el.loop = o.loop ?? false;
    el.load({ duration: seconds });
    await vi.advanceTimersByTimeAsync(0);
    o.found?.(el);
    const media = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: 50,
      frames: o.frames ?? seconds * 50,
      ...(o.sync ? { sync: o.sync } : {}),
      ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
    });
    const rates: number[] = [];
    const rate = Object.getOwnPropertyDescriptor(
      FakeMedia.prototype,
      'playbackRate'
    )!;
    Object.defineProperty(el, 'playbackRate', {
      configurable: true,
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
    if (o.drawn) {
      (media as any)[drawTarget] = (info: DrawInfo) => {
        draw(info);
        o.drawn!();
      };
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
    const clip = mediaTime(media, o.to === undefined ? {} : { to: o.to });
    player.play(o.laps ? repeat(clip, { iterations: o.laps }) : clip);
    await run(500);
    expect(el.plays).toBe(1);
    rates.length = el.seeks.length = 0;
    return { el, media, draw, clock, run, rates, work, player };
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

  test('a clip without loop that loses ground through a try: given up, then caught up 10 s later, with no seek or second play()', async () => {
    const l = await live({ seconds: 30 });
    const behind = () => l.media.time - l.el.currentTime * 1000;
    // Slow while the page runs: a part of each frame's time is taken from it.
    for (let ms = 0; ms < 3000 && l.rates.length < 2; ms += 16) {
      l.el.stall(6);
      await l.run(16);
    }
    expect(l.rates).toEqual([1.25, 1]);
    const lag = behind();
    expect(lag).toBeGreaterThan(200);
    expect(lag).toBeLessThan(500);
    await l.run(9000);
    expect(l.rates).toEqual([1.25, 1]);
    expect(Math.abs(behind() - lag)).toBeLessThan(20);
    await l.run(4000);
    expect(l.rates).toEqual([1.25, 1, 1.25, 1]);
    expect(Math.abs(behind())).toBeLessThan(40);
    expect(l.el.seeks).toEqual([]);
    expect(l.el.pauses).toBe(0);
    expect(l.el.plays).toBe(1);
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  test('a clip without loop that stands still 1.5 s: given up, then sought when it moves', async () => {
    const l = await live({ seconds: 30 });
    await freeze(l, 1504);
    expect(l.rates).toEqual([1.25, 1]);
    expect(l.media.time - l.el.currentTime * 1000).toBeGreaterThan(1000);
    expect(l.el.seeks).toEqual([]);
    await l.run(100);
    expect(l.el.seeks).toHaveLength(1);
    expect(l.el.pauses).toBe(1);
    expect(l.el.plays).toBe(2);
    expect(console.warn).toHaveBeenCalledTimes(2);
    await l.run(3000);
    expect(Math.abs(l.media.time - l.el.currentTime * 1000)).toBeLessThan(60);
    expect(l.el.seeks).toHaveLength(1);
    expect(l.el.plays).toBe(2);
    expect(console.warn).toHaveBeenCalledTimes(2);
  });

  /** The clip stands for `ms` while the page runs. */
  async function freeze(l: Awaited<ReturnType<typeof live>>, ms: number) {
    for (let done = 0; done < ms; done += 16) {
      l.el.stall(16);
      await l.run(16);
    }
  }

  test.each([300, 600, 1000])(
    'a clip that stands still %i ms is caught up at once: no warning, seek or second play()',
    async (ms) => {
      const l = await live({ seconds: 30 });
      await freeze(l, ms);
      expect(l.rates).toEqual([1.25]);
      await l.run(9000);
      expect(l.rates).toEqual([1.25, 1]);
      expect(Math.abs(l.media.time - l.el.currentTime * 1000)).toBeLessThan(40);
      expect(l.el.seeks).toEqual([]);
      expect(l.el.pauses).toBe(0);
      expect(l.el.plays).toBe(1);
      expect(console.warn).not.toHaveBeenCalled();
    }
  );

  test.each([
    [300, 0],
    [600, 1],
    [1000, 1],
  ])(
    'a clip that stands still %i ms on a host that ignores the rate: given up a second after it moves, then seeks: %i',
    async (ms, seeks) => {
      const l = await live({ seconds: 30 });
      Object.defineProperty(l.el, 'playbackRate', {
        get: () => 1,
        set: (r: number) => void l.rates.push(r),
      });
      await freeze(l, ms);
      await l.run(900);
      expect(l.rates).toEqual([1.25]);
      await l.run(200);
      expect(l.rates.slice(0, 2)).toEqual([1.25, 1]);
      expect(console.warn).toHaveBeenCalledTimes(1 + seeks);
      expect(l.el.seeks).toHaveLength(seeks);
      expect(l.el.plays).toBe(1 + seeks);
    }
  );

  test.each([
    [2, 100],
    [2.06, 100],
    [1.94, 100],
    [2, 90],
  ])(
    'a clip of %f s with frames: %i on a 5 s track: no rate, seek or second play() past its end, and no warning',
    async (seconds, count) => {
      const l = await live({ seconds, frames: count, to: 5000 });
      await l.run(4000);
      expect(l.media.time).toBeGreaterThan(4400);
      expect(l.el.currentTime).toBe(seconds);
      expect(l.rates).toEqual([]);
      expect(l.el.seeks).toEqual([]);
      expect(l.el.plays).toBe(1);
      expect(console.warn).not.toHaveBeenCalled();
    }
  );

  /** The clip stands at `at` (s) from there on, the element saying `says`. */
  test.each<
    [string, number, Partial<Record<keyof FakeMedia, unknown>>, number[]]
  >([
    ['ended short of its duration', 1.94, { ended: true }, []],
    ['at its duration, with ended to come', 2, { ended: false }, []],
    ['short of its duration and not ended', 1.94, { ended: false }, [1.25]],
    ['a loop at its duration', 2, { loop: true }, [1.25]],
    ['at its duration with a seek running', 2, { seeking: true }, [1.25]],
    ['no finite duration, not ended', 2, { duration: Infinity }, [1.25]],
  ])('%s: rates written %#', async (_, at, says, rates) => {
    const l = await live({ seconds: 2, to: 5000 });
    await l.run(900);
    Object.defineProperty(l.el, 'currentTime', {
      get: () => Math.min(at, l.media.time / 1000),
    });
    for (const [name, value] of Object.entries(says)) {
      Object.defineProperty(l.el, name, { value });
    }
    await l.run(900);
    expect(l.media.time).toBeGreaterThan(2200);
    expect(l.rates).toEqual(rates);
    expect(console.warn).not.toHaveBeenCalled();
  });

  test('a clip still behind when the track passes its end catches up to its end, then plays at 1×', async () => {
    const l = await live({ seconds: 2, to: 5000 });
    await l.run(1000);
    l.el.stall(300);
    await l.run(560);
    expect(l.media.time).toBeGreaterThan(2000);
    expect(l.el.currentTime).toBeLessThan(2);
    expect(l.rates).toEqual([1.25]);
    await l.run(2000);
    expect(l.rates).toEqual([1.25, 1]);
    expect(console.warn).not.toHaveBeenCalled();
  });

  test('a cut back from past the end plays the clip on, corrected again', async () => {
    const l = await live({ seconds: 2, to: 5000 });
    await l.run(3000);
    expect(l.rates).toEqual([]);
    l.player.play(mediaTime(l.media, { from: 200, to: 1900 }));
    // The seek's own time is made up at 1.25×.
    await l.run(1200);
    expect(l.el.seeks).toHaveLength(1);
    expect(l.el.plays).toBe(2);
    expect(l.rates).toEqual([1.25, 1]);
    expect(Math.abs(l.media.time - l.el.currentTime * 1000)).toBeLessThan(40);
    expect(console.warn).not.toHaveBeenCalled();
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

  test.each<[string, Parameters<typeof live>[0], number, number]>([
    ['none, silent', { sync: 'none' }, 450, 0],
    ['none, silent', { sync: 'none' }, 560, 1],
    ['none, audible', { sync: 'none', muted: false }, 950, 0],
    ['none, audible', { sync: 'none', muted: false }, 1060, 1],
    ['auto, audible', { muted: false }, 950, 0],
    ['auto, audible', { muted: false }, 1060, 1],
  ])(
    'no correction (%s, %o): %i ms lost gives %i seeks',
    async (_, o, ms, seeks) => {
      const l = await live(o);
      l.el.stall(ms);
      // Past the stall itself: the clip moves again.
      await l.run(ms + 1000);
      expect(l.el.seeks).toHaveLength(seeks);
      expect(l.el.pauses).toBe(seeks);
      expect(l.el.plays).toBe(1 + seeks);
      expect(console.warn).toHaveBeenCalledTimes(seeks);
      const off = Math.abs(l.media.time - l.el.currentTime * 1000);
      // The seek's own time stays: no correction makes it up.
      if (seeks) expect(off).toBeLessThan(100);
      else expect(Math.abs(off - ms)).toBeLessThan(40);
    }
  );

  test('a clip whose rate the page halves under none is sought once, and plays at 1× from there', async () => {
    const l = await live({ sync: 'none', seconds: 30 });
    l.el.playbackRate = 0.5;
    await l.run(1600);
    expect(l.el.seeks).toHaveLength(1);
    expect(l.el.playbackRate).toBe(1);
    await l.run(12_000);
    expect(l.el.seeks).toHaveLength(1);
    expect(l.el.pauses).toBe(1);
    expect(l.el.plays).toBe(2);
    expect(Math.abs(l.media.time - l.el.currentTime * 1000)).toBeLessThan(100);
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  // The clip loses it with the timeline at about 1.2 s.
  test.each<[string, Parameters<typeof live>[0], number]>([
    ['a 5 s file with 100 frames', { seconds: 5, frames: 100 }, 0],
    ['a 10 s file with 100 frames', { seconds: 10, frames: 100 }, 0],
    ['a 2 s file with 500 frames', { seconds: 2, frames: 500 }, 0],
    ['a 10 s file with 150 frames', { seconds: 10, frames: 150 }, 1],
    ['a 3 s file with 500 frames', { seconds: 3, frames: 500 }, 1],
    ['a loop of 2 s', { seconds: 2, loop: true }, 1],
  ])('600 ms lost near the end of %s (%o): %i seeks', async (_, o, seeks) => {
    const l = await live({ sync: 'none', to: 5000, ...o });
    await l.run(700);
    l.el.stall(600);
    await l.run(o!.loop ? 500 : 3300);
    expect(l.el.seeks).toHaveLength(seeks);
    expect(l.el.pauses).toBe(seeks);
    expect(l.el.plays).toBe(1 + seeks);
  });

  test('a page seek on a loop is judged as a wrap, not sought for drift while it runs', async () => {
    const l = await live({ sync: 'none', seconds: 3, loop: true });
    l.el.seekMs = 200;
    await l.run(1000);
    l.el.pageSeek(l.el.currentTime - 0.8);
    await l.run(160);
    expect(l.el.pauses).toBe(0);
    l.el.seekMs = 30;
    await l.run(500);
    expect(l.el.seeks).toHaveLength(1);
    expect(l.el.plays).toBe(2);
    // A wrap's jump gives no warning.
    expect(console.warn).not.toHaveBeenCalled();
  });

  test.each<[string, number, unknown]>([
    ['confirms', 30, undefined],
    ['times out', 1e6, expect.stringMatching(/seek/)],
  ])(
    'a verdict taken before the seek starts is the seek’s: it %s',
    async (_, seekMs, outcome) => {
      let el: FakeMedia | undefined;
      let before: Promise<unknown> | undefined;
      const verdict = (): Promise<unknown> => (el as any)[drawVerdict]();
      const l = await live({
        sync: 'none',
        timeoutMs: 300,
        drawn: () => {
          if (el) before = verdict();
        },
      });
      el = l.el;
      el.seekMs = seekMs;
      el.stall(600);
      const got: unknown[] = [];
      for (let ms = 0; ms < 2000 && !el.seeks.length; ms += 16) {
        await l.run(16);
      }
      expect(el.seeks).toHaveLength(1);
      expect(verdict()).toBe(before);
      void before!.then((e) => got.push(e instanceof Error ? e.message : e));
      await settle();
      expect(got).toEqual([]);
      await l.run(400);
      expect(got).toEqual([outcome]);
    }
  );

  describe('an event between a capture and its record', () => {
    /**
     * A play, and a page's listener for `type` from before the target's own:
     * once armed, it draws the timeline's next value and takes the verdict,
     * and only then does the target hear of the event, still before the record
     * is acted on.
     */
    async function early(type: string, o: Parameters<typeof live>[0]) {
      let armed: { v: number; t: number } | undefined;
      let captured: Promise<unknown> | undefined;
      const l = await live({
        timeoutMs: 300,
        ...o,
        found: (el) =>
          el.addEventListener(type, () => {
            if (!armed) return;
            l.media.time = armed.v + Date.now() - armed.t;
            armed = undefined;
            l.draw({ time: Date.now(), realTime: true, now: () => Date.now() });
            captured = verdict();
          }),
      });
      const verdict = (): Promise<unknown> => (l.el as any)[drawVerdict]();
      return {
        ...l,
        verdict,
        /** `event` comes `ms` after the last draw; the listener's verdict. */
        async during(event: () => void, ms = 16) {
          armed = { v: l.media.time, t: Date.now() };
          await vi.advanceTimersByTimeAsync(ms);
          event();
          await settle();
          expect(captured).toBeDefined();
          // In an object: a promise returned as it is would be waited for.
          return { captured: captured! };
        },
        /** The clip is `ms` further behind at once, and moves on. */
        lose(ms: number) {
          l.el.stall(ms);
          vi.setSystemTime(Date.now() + ms);
        },
      };
    }

    /** How a verdict ends, in a list that stays empty until it does. */
    function ends(p: Promise<unknown>): unknown[] {
      const got: unknown[] = [];
      void p.then((e) => got.push(e instanceof Error ? e.message : e));
      return got;
    }

    const outcomes: [string, number, unknown][] = [
      ['confirms', 30, undefined],
      ['times out', 1e6, expect.stringMatching(/did not reach seeked/)],
    ];

    test.each(outcomes)(
      'an unmute ends the catch-up at once; the seek comes at the next record, with a verdict of its own: it %s',
      async (_, seekMs, outcome) => {
        const l = await early('volumechange', { seconds: 30 });
        l.lose(1200);
        await l.run(48);
        expect(l.rates).toEqual([1.25]);
        l.el.seekMs = seekMs;
        const { captured } = await l.during(() =>
          l.el.setVolume({ muted: false })
        );
        expect(l.rates).toEqual([1.25, 1]);
        expect(l.el.pauses).toBe(0);
        expect(l.verdict()).toBe(captured);
        const first = ends(captured);
        await l.run(16);
        expect(first).toEqual([undefined]);
        expect(l.el.pauses).toBe(1);
        expect(l.verdict()).not.toBe(captured);
        const next = ends(l.verdict());
        await settle();
        expect(next).toEqual([]);
        await l.run(500);
        expect(l.el.seeks).toHaveLength(1);
        expect(next).toEqual([outcome]);
      }
    );

    test.each(outcomes)(
      'a mute starts no catch-up in place of the seek the verdict is for: it %s',
      async (_, seekMs, outcome) => {
        const l = await early('volumechange', { seconds: 30, muted: false });
        l.lose(1200);
        await l.run(16);
        expect(l.el.pauses).toBe(0);
        l.el.seekMs = seekMs;
        const { captured } = await l.during(() =>
          l.el.setVolume({ muted: true })
        );
        expect(l.el.pauses).toBe(1);
        expect(l.rates).toEqual([]);
        expect(l.verdict()).toBe(captured);
        const got = ends(captured);
        await settle();
        expect(got).toEqual([]);
        await l.run(500);
        expect(l.el.seeks).toHaveLength(1);
        expect(got).toEqual([outcome]);
      }
    );

    test.each(outcomes)(
      'a page seek on a loop doesn’t take the place of the drift’s: it %s',
      async (_, seekMs, outcome) => {
        const l = await early('seeking', {
          sync: 'none',
          seconds: 5,
          loop: true,
        });
        l.lose(700);
        await l.run(16);
        expect(l.el.pauses).toBe(0);
        // The page's own seek is quick.
        l.el.seekMs = 10;
        const { captured } = await l.during(() =>
          l.el.foreignSeek(l.el.currentTime + 0.01)
        );
        l.el.seekMs = seekMs;
        expect(l.el.pauses).toBe(1);
        expect(l.verdict()).toBe(captured);
        const got = ends(captured);
        await settle();
        expect(got).toEqual([]);
        await l.run(500);
        expect(l.el.seeks).toHaveLength(1);
        expect(got).toEqual([outcome]);
      }
    );

    test('a page seek that ends then is judged at the next record', async () => {
      const l = await early('seeked', { sync: 'none', seconds: 3, loop: true });
      l.el.seekMs = 8;
      l.el.foreignSeek(l.el.currentTime - 0.3);
      // Its `seeked` comes 8 ms after the last draw.
      const { captured } = await l.during(() => {}, 8);
      expect(l.el.pauses).toBe(0);
      expect(l.verdict()).toBe(captured);
      await l.run(16);
      expect(l.el.pauses).toBe(1);
      expect(l.verdict()).not.toBe(captured);
      await l.run(300);
      expect(l.el.seeks).toHaveLength(1);
      expect(l.media.failure).toBeUndefined();
    });

    test('a further page seek keeps the jump that the one before it led to', async () => {
      const l = await early('seeking', {
        sync: 'none',
        seconds: 3,
        loop: true,
      });
      l.el.seekMs = 8;
      l.el.foreignSeek(l.el.currentTime - 0.3);
      // Its `seeked` comes with no draw yet.
      const { captured } = await l.during(() =>
        l.el.foreignSeek(l.el.currentTime + 0.01)
      );
      expect(l.el.pauses).toBe(1);
      expect(l.verdict()).toBe(captured);
      const got = ends(captured);
      await settle();
      expect(got).toEqual([]);
      await l.run(300);
      expect(l.el.seeks).toHaveLength(1);
      expect(got).toEqual([undefined]);
    });

    test('a further page seek after one that left the clip in place is judged by a later record', async () => {
      const l = await early('seeking', {
        sync: 'none',
        seconds: 3,
        loop: true,
      });
      l.el.seekMs = 8;
      l.el.foreignSeek(l.el.currentTime + 0.01);
      const { captured } = await l.during(() =>
        // Read by the capture where it was.
        l.el.foreignSeek(l.el.currentTime)
      );
      expect(l.el.pauses).toBe(0);
      expect(l.verdict()).toBe(captured);
      l.el.stall(300);
      await l.run(32);
      expect(l.el.pauses).toBe(1);
    });
  });

  describe('`loop` taken off beside a capture', () => {
    /**
     * The player's next draw and a capture, `loop` taken off before or after
     * it, all before the record is acted on.
     */
    async function off(
      l: Awaited<ReturnType<typeof live>>,
      when: 'before' | 'after',
      seekMs: number
    ) {
      await vi.advanceTimersByTimeAsync(16);
      const { pauses } = l.el;
      l.clock.advance(Date.now());
      l.clock.tick(Date.now());
      if (when === 'before') l.el.loop = false;
      const captured = verdict(l.el);
      l.el.loop = false;
      l.el.seekMs = seekMs;
      expect(l.el.pauses).toBe(pauses);
      await settle();
      expect(verdict(l.el)).toBe(captured);
      // In an object: a promise returned as it is would be waited for.
      return { captured };
    }
    const verdict = (el: FakeMedia): Promise<unknown> =>
      (el as any)[drawVerdict]();
    function ends(p: Promise<unknown>): unknown[] {
      const got: unknown[] = [];
      void p.then((e) => got.push(e instanceof Error ? e.message : e));
      return got;
    }
    const outcomes: [string, number, unknown][] = [
      ['confirms', 30, undefined],
      ['times out', 1e6, expect.stringMatching(/did not reach seeked/)],
    ];
    const secondLap = async () => {
      const l = await live({
        sync: 'none',
        seconds: 3,
        loop: true,
        laps: 3,
        timeoutMs: 300,
      });
      await l.run(3000);
      expect(l.media.time).toBeLessThan(1000);
      expect(l.el.pauses).toBe(0);
      expect(l.el.seeks).toEqual([]);
      return l;
    };

    test.each(outcomes)(
      'after it, in a second lap: the record plays on as captured, and the next one seeks, with a verdict of its own: it %s',
      async (_, seekMs, outcome) => {
        const l = await secondLap();
        const { captured } = await off(l, 'after', seekMs);
        expect(l.el.pauses).toBe(0);
        const first = ends(captured);
        await l.run(16);
        expect(first).toEqual([undefined]);
        expect(l.el.pauses).toBe(1);
        expect(verdict(l.el)).not.toBe(captured);
        const next = ends(verdict(l.el));
        await settle();
        expect(next).toEqual([]);
        await l.run(500);
        expect(l.el.seeks.length).toBeGreaterThan(0);
        expect(next).toEqual([outcome]);
      }
    );

    test.each(outcomes)(
      'before it, in a second lap: the captured verdict is the seek’s: it %s',
      async (_, seekMs, outcome) => {
        const l = await secondLap();
        const { captured } = await off(l, 'before', seekMs);
        expect(l.el.pauses).toBe(1);
        const got = ends(captured);
        await settle();
        expect(got).toEqual([]);
        await l.run(500);
        expect(got).toEqual([outcome]);
      }
    );

    test.each(outcomes)(
      'after it, as a clip that drifted wraps: the seek captured is made: it %s',
      async (_, seekMs, outcome) => {
        const l = await live({
          sync: 'none',
          seconds: 5,
          loop: true,
          to: 10_000,
          timeoutMs: 300,
        });
        // The next draw finds the clip in this lap, the one after it wrapped.
        while (l.el.currentTime * 1000 + 32 < 5000) await l.run(16);
        l.el.stall(700);
        vi.setSystemTime(Date.now() + 700);
        await l.run(16);
        expect(l.el.pauses).toBe(0);
        expect(l.el.currentTime).toBeGreaterThan(4.9);
        expect(l.el.currentTime * 1000 + 16).toBeGreaterThanOrEqual(5000);
        const { captured } = await off(l, 'after', seekMs);
        expect(l.el.pauses).toBe(1);
        const got = ends(captured);
        await settle();
        expect(got).toEqual([]);
        await l.run(500);
        expect(got).toEqual([outcome]);
      }
    );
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
