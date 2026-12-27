import { describe, expect, test } from 'vitest';
import { Follower, type FollowPort } from '../src/media-follow.ts';

// A playing clip that drifts from its line where no rate correction can act
// (`sync: 'none'`, an audible clip under 'auto', the wait after a give-up) is
// paused and sought (item 332): how far off, what it is counted from, which
// checks it takes, where it isn't done, how often, and that a prediction and
// its record decide alike.

interface Options {
  /** Whether the rate may be corrected; not unless given. */
  allowed?: boolean;
  silent?: boolean;
  loop?: number;
  /** Where the clip ends (ms), without `loop`. */
  end?: number;
  frameMs?: number;
}

interface At {
  /** How late the position is read (ms). */
  late?: number;
  judge?: boolean;
  /** The value, when it isn't `t`. */
  v?: number;
}

/**
 * A play whose value is the time, playing from 20 on. Its first check is the
 * first `at()`.
 */
function playing(o: Options = {}) {
  const log = {
    plays: 0,
    pauses: 0,
    seeks: [] as string[],
    rates: [] as number[],
    warns: [] as string[],
  };
  const state = {
    pos: 0,
    allowed: o.allowed ?? false,
    silent: o.silent ?? true,
    ended: false,
    toJudge: false,
    /** The frame a seek leaves pending. */
    pending: undefined as number | undefined,
    slow: false,
    end: o.end,
    loop: o.loop,
  };
  const F = o.frameMs ?? 20;
  const end = o.end;
  const last = end === undefined ? Infinity : Math.round(end / F) - 1;
  const inLoop = (x: number) => {
    const L = state.loop;
    return L ? ((x % L) + L) % L : x;
  };
  const port: FollowPort = {
    frameMs: F,
    loopMs: () => state.loop,
    frameOf: (v) =>
      Math.min(last, Math.max(0, Math.floor(inLoop(v) / F + 1e-6))),
    position: () => state.pos,
    atEnd: () => state.ended,
    endMs: () => state.end,
    silent: () => state.silent,
    toJudge: () => state.toJudge,
    pendingSeek: () => state.pending,
    correctionAllowed: () => state.allowed,
    pause: () => void log.pauses++,
    play: () => void log.plays++,
    seek: (f, kind) => {
      log.seeks.push(`${kind} ${f}`);
      state.pos = (f + 0.5) * F;
      if (state.slow) state.pending = f;
    },
    rate: (r) => void log.rates.push(r),
    warn: (m) => void log.warns.push(m),
  };
  const f = new Follower(port);
  f.record(0, 0);
  state.pos = 20;
  f.record(20, 20);
  expect(log.plays).toBe(1);
  /** A record at `t` with the clip read `off` ms behind its value. */
  const at = (t: number, off: number, { late, judge, v = t }: At = {}) => {
    state.pos = inLoop(v - off);
    f.record(v, t, judge, late === undefined ? undefined : () => t + late);
  };
  /** Checks each 20 ms from `from` to `to`, at `off` from the line. */
  const keep = (from: number, to: number, off: number) => {
    for (let t = from; t <= to; t += 20) at(t, off);
  };
  /** The checks up to 140, where the landing `off` is read. */
  const land = (off = 0) => keep(40, 140, off);
  return { f, log, state, at, keep, land };
}

describe('how far off', () => {
  test.each([
    ['silent, behind', true, 1, 500],
    ['silent, ahead', true, -1, 500],
    ['audible, behind', false, 1, 1000],
    ['audible, ahead', false, -1, 1000],
  ])('%s', (_, silent, side, limit) => {
    // Landed 30 ms off on that side.
    const at = playing({ silent });
    at.land(30 * side);
    at.keep(1600, 3000, (30 + limit) * side);
    expect(at.log.seeks).toEqual([]);
    const over = playing({ silent });
    over.land(30 * side);
    over.at(1600, (31 + limit) * side);
    expect(over.log.seeks).toEqual([]);
    over.at(1620, (31 + limit) * side);
    // The second check's own frame.
    expect(over.log.seeks).toEqual(['jump 81']);
    expect(over.log.pauses).toBe(1);
    expect(over.log.rates).toEqual([]);
    expect(over.log.warns).toEqual([
      `media: the clip was ${31 + limit} ms ${side > 0 ? 'behind' : 'ahead of'} the timeline, with no rate correction to bring it back; it is paused and sought, at most once in 10 s`,
    ]);
  });

  test('a lead is taken at the record’s time, a lag as read', () => {
    const late = { late: 40 };
    const lead = playing();
    lead.land();
    lead.at(1600, -540, late);
    lead.at(1620, -540, late);
    expect(lead.log.seeks).toEqual([]);
    lead.at(1640, -541, late);
    lead.at(1660, -541, late);
    expect(lead.log.seeks).toHaveLength(1);
    const lag = playing();
    lag.land();
    lag.at(1600, 501, late);
    lag.at(1620, 501, late);
    expect(lag.log.seeks).toHaveLength(1);
  });

  test.each([
    [400, true, 800],
    [600, false, 1200],
  ])(
    'never less than two frames: %i ms a frame, silent %s: %i ms',
    (frameMs, silent, limit) => {
      const p = playing({ frameMs, silent });
      p.land();
      p.keep(2000, 2400, limit);
      expect(p.log.seeks).toEqual([]);
      p.at(2420, limit + 1);
      p.at(2440, limit + 1);
      expect(p.log.seeks).toHaveLength(1);
    }
  );

  test('the limit is that of the element at the check', () => {
    const p = playing({ silent: false });
    p.land();
    p.keep(1600, 2000, 700);
    expect(p.log.seeks).toEqual([]);
    p.state.silent = true;
    p.f.volumeChanged();
    p.at(2020, 700);
    expect(p.log.seeks).toEqual([]);
    p.at(2040, 700);
    expect(p.log.seeks).toHaveLength(1);
    const unmuted = playing();
    unmuted.land();
    unmuted.at(1600, 700);
    unmuted.state.silent = false;
    unmuted.f.volumeChanged();
    unmuted.keep(1620, 2000, 700);
    expect(unmuted.log.seeks).toEqual([]);
  });
});

describe('the landing', () => {
  test('read 100 ms after the first check, not 99', () => {
    const early = playing();
    early.at(40, 0);
    early.at(139, 50);
    // Read here.
    early.at(160, 0);
    early.at(1600, 501);
    early.at(1620, 501);
    expect(early.log.seeks).toHaveLength(1);
    const read = playing();
    read.at(40, 0);
    read.at(140, 50);
    read.at(160, 0);
    read.keep(1600, 2000, 550);
    expect(read.log.seeks).toEqual([]);
    read.at(2020, 551);
    read.at(2040, 551);
    expect(read.log.seeks).toHaveLength(1);
  });

  test('a clip that hasn’t moved is read when it does: its slow start is no drift', () => {
    const p = playing();
    // It stands at 20, but for a creep of 1 ms, to 900.
    for (let t = 40; t <= 900; t += 20) p.at(t, t - (t < 500 ? 20 : 21));
    // Moving, 880 ms behind.
    p.keep(920, 3000, 880);
    p.keep(3020, 4000, 1380);
    expect(p.log.seeks).toEqual([]);
    p.at(4020, 1381);
    p.at(4040, 1381);
    expect(p.log.seeks).toHaveLength(1);
  });

  test('it stays for the play: coming closer lowers nothing, and it counts on the other side too', () => {
    const p = playing();
    p.land(300);
    p.keep(160, 1000, 0);
    p.keep(1020, 2000, 800);
    p.keep(2020, 3000, 0);
    p.keep(3020, 4000, -800);
    expect(p.log.seeks).toEqual([]);
    p.at(4020, -801);
    p.at(4040, -801);
    expect(p.log.seeks).toHaveLength(1);
  });

  test('it is read while a correction runs', () => {
    const p = playing({ allowed: true });
    p.land(300);
    expect(p.log.rates).toEqual([1.25]);
    p.state.allowed = false;
    p.f.volumeChanged();
    p.keep(160, 1000, 800);
    expect(p.log.seeks).toEqual([]);
    p.at(1020, 801);
    p.at(1040, 801);
    expect(p.log.seeks).toHaveLength(1);
  });

  test('a seek that lands further behind is the next play’s: no further seek, until it loses more', () => {
    const p = playing();
    p.land();
    p.at(1600, 600);
    p.at(1620, 600);
    expect(p.log.seeks).toHaveLength(1);
    p.keep(1640, 60_000, 3000);
    expect(p.log.plays).toBe(2);
    p.keep(60_020, 61_000, 3490);
    expect(p.log.seeks).toHaveLength(1);
    // The jump's line is its frame's centre, 10 ms on from the value.
    p.keep(61_020, 61_040, 3511);
    expect(p.log.seeks).toHaveLength(2);
  });
});

describe('two checks in a row, the clip moving between them', () => {
  test('a check within the limit, or past it on the other side, starts the count again', () => {
    const p = playing();
    p.land();
    p.at(1600, 501);
    p.at(1620, 499);
    p.at(1640, 501);
    p.at(1660, -501);
    p.at(1680, 499);
    p.at(1700, -501);
    expect(p.log.seeks).toEqual([]);
    p.at(1720, -501);
    expect(p.log.seeks).toHaveLength(1);
  });

  test('a clip that stands is not sought, however far off; it is at the first check that finds it moving', () => {
    const p = playing();
    p.land();
    // It stands at 140, creeping 1 ms once.
    for (let t = 160; t <= 5000; t += 20) p.at(t, t - (t < 3000 ? 140 : 141));
    expect(p.log.seeks).toEqual([]);
    p.at(5020, 5020 - 142.5);
    expect(p.log.seeks).toEqual(['jump 251']);
  });

  test('a clip that went back hasn’t moved on', () => {
    const p = playing();
    p.land();
    p.at(1600, 600);
    p.at(1620, 700);
    expect(p.log.seeks).toEqual([]);
    p.at(1640, 700);
    expect(p.log.seeks).toHaveLength(1);
  });

  test('a record with no time since the one before is no check', () => {
    const p = playing();
    p.land();
    p.at(1600, 600);
    p.at(1600.5, 600);
    expect(p.log.seeks).toEqual([]);
  });
});

describe('a loop', () => {
  test('its distance and its movement are modulo the loop', () => {
    const p = playing({ loop: 4000 });
    p.land();
    p.keep(160, 4580, 0);
    // 3990 in the file, then 10 in its next lap.
    p.at(4590, 600);
    p.at(4610, 600);
    expect(p.log.seeks).toEqual(['jump 30']);
  });

  test('it is sought in its last second too', () => {
    const p = playing({ loop: 4000 });
    p.land();
    p.keep(160, 3880, 0);
    p.at(3900, 600);
    p.at(3920, 600);
    expect(p.log.seeks).toEqual(['jump 196']);
  });

  test('one of a second is never half a second off', () => {
    const p = playing({ loop: 1000 });
    p.land();
    for (let t = 160; t < 5000; t += 20) p.at(t, t - 140 - (t % 40) / 10);
    expect(p.log.seeks).toEqual([]);
  });

  test('a wrap keeps its own judgement, which takes nothing of the 10 s', () => {
    const p = playing({ loop: 4000 });
    p.land();
    p.at(1600, 600);
    p.at(1620, 600, { judge: true });
    expect(p.log.seeks).toEqual(['jump 81']);
    expect(p.log.warns).toEqual([]);
    p.land();
    p.keep(1640, 1800, 0);
    p.at(2000, 600);
    p.at(2020, 600);
    expect(p.log.seeks).toEqual(['jump 81', 'jump 101']);
    expect(p.log.warns).toHaveLength(1);
  });

  test('while a wrap’s seek runs there is none: the record after it judges', () => {
    const p = playing({ loop: 4000 });
    p.land();
    p.state.toJudge = true;
    p.keep(1600, 1700, 600);
    expect(p.log.seeks).toEqual([]);
    p.state.toJudge = false;
    p.at(1720, 30, { judge: true });
    p.at(1740, 600);
    expect(p.log.seeks).toEqual([]);
    p.at(1760, 600);
    expect(p.log.seeks).toHaveLength(1);
  });
});

describe('near the end of a clip without loop', () => {
  test('sought while the value is more than a second from the end', () => {
    const p = playing({ end: 5000 });
    p.land();
    p.at(3979, 600);
    p.at(3999, 600);
    expect(p.log.seeks).toEqual(['jump 199']);
    const tail = playing({ end: 5000 });
    tail.land();
    tail.at(3980, 600);
    // At a second from it, and on past it while the clip plays its tail.
    for (let t = 4000; t < 5600; t += 20) tail.at(t, 600);
    expect(tail.log.seeks).toEqual([]);
    expect(tail.log.pauses).toBe(0);
  });

  test('a clip at its end is left alone', () => {
    const p = playing({ end: 9000 });
    p.land();
    p.state.ended = true;
    p.keep(1600, 5000, 600);
    expect(p.log.seeks).toEqual([]);
  });

  test('nor is a timeline before the clip’s start', () => {
    // Two frames are 800 ms, so a value of -700 keeps the play's line.
    const p = playing({ end: 9000, frameMs: 400 });
    const at = (t: number, ahead: number) => {
      p.state.pos = t + ahead;
      p.f.record(t - 740, t);
    };
    for (let t = 40; t <= 400; t += 20) at(t, 0);
    for (let t = 420; t < 740; t += 20) at(t, 900);
    expect(p.f.mode).toBe('playing');
    expect(p.log.seeks).toEqual([]);
    at(740, 900);
    expect(p.log.seeks).toEqual(['jump 0']);
  });
});

describe('a correction comes first', () => {
  test('one that may start or that runs is left to it, at any distance', () => {
    const p = playing({ allowed: true });
    p.land();
    p.keep(160, 5000, 2000);
    expect(p.log.rates).toEqual([1.25]);
    expect(p.log.seeks).toEqual([]);
  });

  test('the record of the give-up makes no seek, the next one does; the wait it doubled stays', () => {
    const p = playing({ allowed: true });
    p.land();
    for (let t = 160; t < 1160; t += 20) p.at(t, 600 + t / 100);
    p.at(1160, 615);
    expect(p.log.rates).toEqual([1.25, 1]);
    expect(p.log.warns).toHaveLength(1);
    expect(p.log.seeks).toEqual([]);
    p.at(1180, 615);
    expect(p.log.seeks).toEqual(['jump 59']);
    expect(p.log.warns).toHaveLength(2);
    // The next play is corrected at once, and its give-up waits 20 s.
    p.at(1200, 0);
    p.at(1220, 100);
    expect(p.log.rates).toEqual([1.25, 1, 1.25]);
    for (let t = 1240; t < 2220; t += 20) p.at(t, 100 + t / 1000);
    p.at(2220, 103);
    p.keep(2240, 22_200, 120);
    expect(p.log.rates).toEqual([1.25, 1, 1.25, 1]);
    p.at(22_220, 120);
    expect(p.log.rates).toEqual([1.25, 1, 1.25, 1, 1.25]);
    expect(p.log.seeks).toHaveLength(1);
  });

  test('at the end of its wait the correction is tried, not a seek', () => {
    const p = playing({ allowed: true });
    p.land();
    for (let t = 160; t < 1160; t += 20) p.at(t, 100 + t / 100);
    p.at(1160, 115);
    p.keep(1180, 11_120, 200);
    p.at(11_140, 600);
    p.at(11_160, 600);
    expect(p.log.rates).toEqual([1.25, 1, 1.25]);
    expect(p.log.seeks).toEqual([]);
  });

  test('the second a clip gets after it stood still is the correction’s', () => {
    const p = playing({ allowed: true });
    p.land();
    // It stands at 140 to 900; the catch-up has started meanwhile.
    for (let t = 160; t <= 900; t += 20) p.at(t, t - 140);
    expect(p.log.rates).toEqual([1.25]);
    p.keep(920, 1900, 760);
    expect(p.log.rates).toEqual([1.25]);
    expect(p.log.seeks).toEqual([]);
    p.at(1920, 760);
    expect(p.log.rates).toEqual([1.25, 1]);
    p.at(1940, 760);
    expect(p.log.seeks).toHaveLength(1);
  });

  test('an unmute ends it: the clip is sought past the audible limit', () => {
    const p = playing({ allowed: true });
    p.land();
    p.keep(160, 1000, 900);
    p.state.allowed = p.state.silent = false;
    p.f.volumeChanged();
    p.keep(1020, 1500, 900);
    expect(p.log.rates).toEqual([1.25, 1]);
    expect(p.log.seeks).toEqual([]);
    p.at(1520, 1001);
    p.at(1540, 1001);
    expect(p.log.seeks).toHaveLength(1);
  });
});

describe('how often', () => {
  /** Sought at 1620 for the first time, and played on `off` ms off. */
  function sought() {
    const p = playing();
    p.land();
    p.at(1600, 600);
    p.at(1620, 600);
    expect(p.log.seeks).toHaveLength(1);
    return p;
  }

  test('no sooner than 10 s of record time after the last, however far off', () => {
    const p = sought();
    p.keep(1640, 2000, 0);
    p.keep(2020, 11_600, 5000);
    p.at(11_619, 5000);
    expect(p.log.seeks).toHaveLength(1);
    p.at(11_620, 5000);
    expect(p.log.seeks).toHaveLength(1);
    // 1 ms on it had only just moved.
    p.at(11_640, 5000);
    expect(p.log.seeks).toHaveLength(2);
    expect(p.log.warns).toHaveLength(1);
  });

  test('at 10 s to the millisecond', () => {
    const p = sought();
    p.keep(1640, 2000, 0);
    p.keep(2020, 11_600, 5000);
    p.at(11_620, 5000);
    expect(p.log.seeks).toHaveLength(2);
    // And 10 s from this one.
    p.keep(11_640, 12_000, 0);
    p.keep(12_020, 21_600, 5000);
    expect(p.log.seeks).toHaveLength(2);
    p.at(21_620, 5000);
    expect(p.log.seeks).toHaveLength(3);
    expect(p.log.warns).toHaveLength(1);
  });

  test('a seek that fails counts', () => {
    const p = playing();
    p.land();
    p.state.slow = true;
    p.at(1600, 600);
    p.at(1620, 600);
    p.at(1640, 0);
    expect(p.f.mode).toBe('waiting');
    p.state.slow = false;
    p.state.pending = undefined;
    p.f.seekFailed();
    // Played again from where it stands.
    p.keep(1660, 2000, 0);
    expect(p.f.mode).toBe('playing');
    const n = p.log.seeks.length;
    p.keep(2020, 11_600, 5000);
    expect(p.log.seeks).toHaveLength(n);
    p.at(11_620, 5000);
    expect(p.log.seeks).toHaveLength(n + 1);
  });

  /** What ends or moves the play at 5000; whether the 10 s and the warning stay. */
  const cases: [string, boolean, (p: ReturnType<typeof playing>) => void][] = [
    ['a cut', true, (p) => p.at(5020, 0, { v: 9020 })],
    ['a jump at a wrap', true, (p) => p.at(5020, 60, { judge: true })],
    ['a stop', false, (p) => p.at(5020, 0, { v: 5000 })],
    ['the end of the play that drew it', false, (p) => p.f.end(5020, 5020)],
    ['a reset (seek mode)', false, (p) => p.f.reset()],
    ['an interruption', false, (p) => p.f.interrupted()],
    ['the watchdog', false, (p) => p.f.watchdog()],
  ];
  test.each(cases)('%s keeps the 10 s and the warning: %s', (_, keeps, end) => {
    const p = sought();
    p.keep(1640, 5000, 0);
    end(p);
    const n = p.log.seeks.length;
    const shift = _ === 'a cut' ? 4000 : 0;
    const to = (from: number, until: number, off: number) => {
      for (let t = from; t <= until; t += 20) p.at(t, off, { v: t + shift });
    };
    to(5040, 5400, 0);
    expect(p.f.mode).toBe('playing');
    to(5420, 5460, 700);
    expect(p.log.seeks).toHaveLength(keeps ? n : n + 1);
    expect(p.log.warns).toHaveLength(keeps ? 1 : 2);
    if (!keeps) return;
    to(5480, 11_600, 700);
    expect(p.log.seeks).toHaveLength(n);
    to(11_620, 11_620, 700);
    expect(p.log.seeks).toHaveLength(n + 1);
    expect(p.log.warns).toHaveLength(1);
  });
});

describe('a prediction', () => {
  const pends = (f: number) => f;

  test('says what the record will do, any number of times, and does nothing', () => {
    const p = playing();
    p.land();
    p.at(1600, 600);
    p.state.pos = 1020;
    const before = JSON.stringify(p.log);
    for (let i = 0; i < 3; i++) {
      expect(p.f.predict(1620, 1620, pends)).toEqual([
        { kind: 'seek', frame: 81, seek: 'jump' },
      ]);
    }
    expect(JSON.stringify(p.log)).toBe(before);
    p.f.record(1620, 1620);
    expect(p.log.seeks).toEqual(['jump 81']);
    expect(p.log.warns).toHaveLength(1);
  });

  // The clip or the clock moves on between a capture and the record: the
  // record goes by what the capture read.
  test('a lead just past the limit, read again 2 ms later: the seek predicted is made', () => {
    const p = playing();
    p.land();
    p.at(1600, -501, { late: 0 });
    let now = 1620;
    p.state.pos = 1620 + 501;
    expect(p.f.predict(1620, 1620, pends, false, () => now)).toHaveLength(1);
    now += 2;
    p.f.record(1620, 1620, false, () => now);
    expect(p.log.seeks).toEqual(['jump 81']);
  });

  test('a clip that moves on after the capture: no seek predicted, none made until the next record', () => {
    const p = playing();
    p.land();
    for (let t = 160; t <= 1200; t += 20) p.at(t, t - 140);
    expect(p.f.predict(1220, 1220, pends)).toEqual([]);
    p.state.pos = 142;
    expect(p.f.predict(1220, 1220, pends)).toEqual([]);
    p.f.record(1220, 1220);
    expect(p.log.seeks).toEqual([]);
    // Read afresh.
    p.state.pos = 162;
    p.f.record(1240, 1240);
    expect(p.log.seeks).toEqual(['jump 62']);
  });

  test('a mute after the capture leaves the limit the capture went by', () => {
    const p = playing({ silent: false });
    p.land();
    p.keep(1600, 1640, 700);
    p.state.silent = true;
    p.at(1660, 700);
    p.state.silent = false;
    p.state.pos = 1680 - 700;
    expect(p.f.predict(1680, 1680, pends)).toEqual([]);
    p.state.silent = true;
    p.f.record(1680, 1680);
    expect(p.log.seeks).toEqual([]);
  });

  test('an unmute after the capture ends the catch-up at once, and the seek waits for the next record', () => {
    const p = playing({ allowed: true });
    p.land();
    p.keep(1600, 1620, 1200);
    expect(p.log.rates).toEqual([1.25]);
    p.state.silent = false;
    p.state.pos = 1640 - 1200;
    expect(p.f.predict(1640, 1640, pends)).toEqual([]);
    p.state.allowed = false;
    p.f.volumeChanged();
    expect(p.log.rates).toEqual([1.25, 1]);
    p.f.record(1640, 1640);
    expect(p.log.seeks).toEqual([]);
    p.at(1660, 1200);
    expect(p.log.seeks).toEqual(['jump 83']);
    expect(p.log.rates).toEqual([1.25, 1]);
  });

  test('a mute after the capture starts no correction in place of the seek predicted', () => {
    const p = playing();
    p.land();
    p.at(1600, 600);
    p.state.pos = 1020;
    expect(p.f.predict(1620, 1620, pends)).toHaveLength(1);
    p.state.allowed = true;
    p.f.volumeChanged();
    p.f.record(1620, 1620);
    expect(p.log.seeks).toEqual(['jump 81']);
    expect(p.log.rates).toEqual([]);
  });

  // 200 ms off after a wrap: a correction's, when one is allowed.
  test.each([
    ['an unmute', true, []],
    ['a mute', false, ['jump 81']],
  ])(
    '%s after the capture leaves a wrap’s judgement as it was',
    (_, allowed, seeks) => {
      const p = playing({ loop: 4000, allowed });
      p.land();
      p.keep(160, 1600, 0);
      p.state.pos = 1620 - 200;
      expect(p.f.predict(1620, 1620, pends, true)).toHaveLength(seeks.length);
      p.state.allowed = !allowed;
      p.f.volumeChanged();
      p.f.record(1620, 1620, true);
      expect(p.log.seeks).toEqual(seeks);
      expect(p.log.rates).toEqual([]);
    }
  );

  test.each<[string, (s: ReturnType<typeof playing>['state']) => void]>([
    ['a seek to judge starts', (s) => (s.toJudge = true)],
    ['the clip turns out shorter', (s) => (s.end = 2000)],
  ])('%s after the capture: the seek predicted is made', (_, change) => {
    const p = playing({ end: 60_000 });
    p.land();
    p.at(1600, 600);
    p.state.pos = 1020;
    expect(p.f.predict(1620, 1620, pends)).toHaveLength(1);
    change(p.state);
    p.f.record(1620, 1620);
    expect(p.log.seeks).toEqual(['jump 81']);
  });

  test('`loop` taken off after the capture, as the clip wraps: the seek predicted is made, to its frame', () => {
    const p = playing({ loop: 5000 });
    p.land();
    p.keep(160, 5660, 0);
    p.at(5680, 700);
    expect(p.state.pos).toBe(4980);
    p.state.pos = 0;
    const seek = { kind: 'seek', frame: 35, seek: 'jump' };
    expect(p.f.predict(5700, 5700, pends)).toEqual([seek]);
    p.state.loop = undefined;
    p.f.record(5700, 5700);
    expect(p.log.seeks).toEqual(['jump 35']);
  });

  test('`loop` taken off after the capture, off its line by a lap: no seek predicted, none made until the next record', () => {
    const p = playing({ loop: 5000 });
    p.land();
    p.keep(160, 5000, 0);
    p.state.pos = 20;
    // The timeline starts its next lap from 0.
    expect(p.f.predict(20, 5020, pends)).toEqual([]);
    p.state.loop = undefined;
    p.f.record(20, 5020);
    expect(p.log.seeks).toEqual([]);
    p.f.record(40, 5040);
    expect(p.log.seeks).toEqual(['jump 2']);
  });

  test('of two values at one time, the second is read afresh', () => {
    const p = playing({ loop: 5000 });
    p.land();
    p.keep(160, 5000, 0);
    p.state.pos = 40;
    expect(p.f.predict(5020, 5020, pends)).toEqual([]);
    p.state.loop = undefined;
    p.f.record(20, 5020);
    expect(p.log.seeks).toEqual(['jump 1']);
  });

  // The value moves at 2× from 140 on, past the loop of 4 s, so the frame
  // shown on the loop (5 at 4100) isn't the one shown without it (205).
  test.each([
    ['a fallback’s seek', 0, 'paused', 1],
    ['the seek and play that end the fallback', 2, 'playing', 2],
  ])(
    '`loop` taken off after the capture: %s goes to the frame captured',
    (_, ones, mode, plays) => {
      const p = playing({ loop: 4000 });
      p.land();
      let t = 140;
      let v = 140;
      const step = (rate: number) => {
        t += 20;
        v += 20 * rate;
        p.at(t, 0, { v });
      };
      while (v < 4100 - 20 * ones) step(2);
      for (let i = 0; i < ones; i++) step(1);
      t += 20;
      v += 20;
      p.state.pos = v % 4000;
      const frame = Math.floor((v % 4000) / 20);
      const seek = { kind: 'seek', frame, seek: 'fallback' };
      expect(p.f.predict(v, t, pends)).toContainEqual(seek);
      p.state.loop = undefined;
      p.f.record(v, t);
      expect(p.log.seeks.at(-1)).toBe(`fallback ${frame}`);
      expect(p.f.mode).toBe(mode);
      expect(p.log.plays).toBe(plays);
    }
  );

  test('leaves the landing, the count, the 10 s and the warning as they are', () => {
    const off = (t: number) =>
      t < 1000 ? 30 : t % 7000 > 3000 && t % 7000 <= 3040 ? 600 : 0;
    const run = (predicts: boolean) => {
      const p = playing();
      for (let t = 40; t < 40_000; t += 20) {
        if (predicts) {
          p.state.pos = t - off(t);
          for (let i = 0; i < 2; i++) {
            p.f.predict(t, t, pends);
            // Another time than the record's.
            p.f.predict(t + 5000, t + 5000, pends);
          }
        }
        p.at(t, off(t));
      }
      return p.log;
    };
    const plain = run(false);
    // At 3, 17 and 31 s; not at 10, 24 and 38 s.
    expect(plain.seeks).toHaveLength(3);
    expect(plain.warns).toHaveLength(1);
    expect(run(true)).toEqual(plain);
  });
});
