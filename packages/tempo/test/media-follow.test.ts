import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  fromTo,
  hold,
  par,
  repeat,
  seq,
  set,
  speed,
  warp,
  type Animation,
} from '../src/index.ts';
import { Follower, type FollowPort } from '../src/media-follow.ts';
import { Sim, type SimOptions } from './support/follow-sim.ts';

// Follow mode's classification (§7 of the stage 2 design), on a modelled
// element driven by a real player: the named tests of §9 that concern it.

beforeEach(() => {
  vi.stubGlobal('reportError', () => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** The clip played at 1× from `a` to `b` (ms). */
function clip(sim: Sim, a: number, b: number): Animation {
  return fromTo(
    sim.target,
    { time: a },
    { time: b, duration: Math.abs(b - a), ease: 'linear' }
  );
}

/** A sim with a take at its first frame. */
function take(o: SimOptions, anim: (sim: Sim) => Animation): Sim {
  const sim = new Sim(o);
  sim.run(sim.t + 1000 / sim.display);
  sim.command((p) => p.play(anim(sim)));
  return sim;
}

/** How far the clip is from the timeline now (ms; positive is behind). */
function lag(sim: Sim): number {
  return sim.value - sim.pos;
}

const seeks = (sim: Sim, from = -Infinity) =>
  sim.events.filter(
    (e) =>
      e.t > from &&
      (e.kind === 'jump' ||
        e.kind === 'stop' ||
        e.kind === 'fallback' ||
        e.kind === 'watchdog')
  );

describe('ordinary play', () => {
  test.each([60, 50, 144])(
    'a 1× play at %i Hz plays once, with no seek, and keeps within a frame',
    (display) => {
      const sim = take({ display }, (s) => clip(s, 0, 4000));
      sim.run(3000);
      expect(sim.count('play')).toBe(1);
      expect(seeks(sim)).toEqual([]);
      // The start lag: up to one write interval (the line goes through
      // the frame shown at the record that starts the play).
      expect(Math.abs(lag(sim))).toBeLessThanOrEqual(2 * sim.frameMs);
    }
  );

  test('a clip without a write between: set() on a paused clip does not play', () => {
    const sim = take({}, (s) => set(s.target, { time: 1000 }));
    sim.run(1000);
    expect(sim.count('play')).toBe(0);
    expect(sim.events.filter((e) => e.kind === 'jump').length).toBe(1);
    expect(sim.paused).toBe(true);
    expect(sim.pos).toBe(1010);
  });
});

describe('stops', () => {
  test('an unchanged final value: a stop that pauses and seeks the exact frame', () => {
    const sim = take({}, (s) => clip(s, 0, 1000));
    sim.run(1500);
    expect(sim.paused).toBe(true);
    const stop = sim.events.find((e) => e.kind === 'stop');
    expect(stop?.value).toBe(50);
    // Within two frames of the end.
    expect(stop!.t - (1000 + 1000 / 60)).toBeLessThan(2 * sim.frameMs);
    expect(sim.pos).toBe(1010);
    expect(sim.count('play')).toBe(1);
  });

  test('an interior hold and its resume: a stop in the hold, a play after it, no fallback', () => {
    const sim = take({}, (s) =>
      seq(clip(s, 0, 1000), hold(300), clip(s, 1000, 2000))
    );
    sim.run(2500);
    expect(sim.count('warn')).toBe(0);
    expect(sim.count('play')).toBe(2);
    const stop = sim.events.find((e) => e.kind === 'stop');
    expect(stop).toBeDefined();
    expect(stop!.t).toBeLessThan(1000 + 1000 / 60 + 2 * sim.frameMs + 1);
    // Audio does not run on through the intentional hold.
    const pause = sim.events.find((e) => e.kind === 'pause');
    expect(pause!.t).toBeLessThan(1000 + 2 * sim.frameMs + 20);
  });

  test('repeat gaps: each gap stops, each repeat plays', () => {
    const sim = take({}, (s) =>
      repeat(clip(s, 0, 500), { iterations: 3, gap: 200 })
    );
    sim.run(2500);
    expect(sim.count('warn')).toBe(0);
    expect(sim.count('play')).toBe(3);
    expect(
      sim.events.filter((e) => e.kind === 'stop').length
    ).toBeGreaterThanOrEqual(3);
  });

  test('a value covered by a later track: the later one plays, the cover is a jump, no fallback', () => {
    const sim = take({}, (s) => clip(s, 0, 4000));
    sim.run(1000);
    sim.command((p) => p.play(clip(sim, 3000, 6000)));
    sim.run(2500);
    expect(sim.count('warn')).toBe(0);
    expect(sim.events.filter((e) => e.kind === 'jump').length).toBe(1);
    expect(sim.paused).toBe(false);
    expect(Math.abs(lag(sim))).toBeLessThan(2 * sim.frameMs + sim.seekMs + 100);
  });

  test('overlaps: two tracks on time, par, the later wins where they overlap', () => {
    const sim = take({}, (s) =>
      par(clip(s, 0, 2000), seq(hold(1000), clip(s, 1000, 2000)))
    );
    sim.run(2500);
    expect(sim.count('warn')).toBe(0);
    expect(sim.count('play')).toBe(1);
  });

  test('cancel, finish and release', () => {
    const cancel = take({}, (s) => clip(s, 0, 4000));
    cancel.run(500);
    let pb = cancel.player.play(clip(cancel, 500, 4000));
    cancel.flush();
    cancel.run(1000);
    cancel.command(() => pb.cancel());
    cancel.run(1300);
    expect(cancel.paused).toBe(true);

    const finish = take({}, (s) => clip(s, 0, 4000));
    finish.run(500);
    pb = finish.player.play(clip(finish, 500, 4000));
    finish.flush();
    finish.command(() => pb.finish());
    finish.run(1000);
    expect(finish.paused).toBe(true);
    expect(
      finish.events.some((e) => e.kind === 'jump' && e.value === 200)
    ).toBe(true);

    const release = take({}, (s) => clip(s, 0, 1000));
    release.run(500);
    pb = release.player.play(clip(release, 500, 1000));
    release.flush();
    release.command(() => pb.release());
    release.run(1500);
    expect(release.paused).toBe(true);
  });

  test('unchanged commands: a command that writes the same value does nothing', () => {
    const sim = take({}, (s) => clip(s, 0, 4000));
    sim.run(1000);
    const before = sim.events.length;
    sim.command((p) => p.play(set(sim.target, { time: sim.value })));
    sim.run(1200);
    // The set holds the value from then on: a stop, nothing before it.
    const after = sim.events.slice(before);
    expect(after.every((e) => e.kind !== 'jump')).toBe(true);
  });
});

describe('jumps', () => {
  test('a cut between seq tracks: one jump, then the clip plays from the jump', () => {
    const sim = take({}, (s) => seq(clip(s, 0, 1000), clip(s, 3000, 4000)));
    sim.run(2000);
    expect(sim.events.filter((e) => e.kind === 'jump').length).toBe(1);
    expect(sim.count('play')).toBe(2);
    expect(sim.paused).toBe(false);
  });

  test('a jump whose seek confirms before the next record (a 10p grid on 50 Hz, a quick seek)', () => {
    const sim = take({ display: 50, grid: [10, 1], seekMs: 5 }, (s) =>
      seq(clip(s, 0, 1000), clip(s, 3000, 6000))
    );
    sim.run(3500);
    expect(
      sim.events.filter((e) => e.kind === 'jump').length
    ).toBeLessThanOrEqual(2);
    expect(sim.paused).toBe(false);
  });

  test('a take arriving during the initial seek plays once the seek confirms', () => {
    const sim = new Sim({ seekMs: 300 });
    sim.run(20);
    // A jump's seek, running, as the target's first seek would be.
    sim.command((p) => p.play(set(sim.target, { time: 1000 })));
    sim.run(60);
    sim.command((p) => p.play(clip(sim, 1000, 4000)));
    sim.run(1500);
    expect(sim.paused).toBe(false);
    expect(sim.count('play')).toBe(1);
  });

  test('a retake inside the frame window, and a reset: the clip follows', () => {
    const sim = take({}, (s) => clip(s, 0, 4000));
    sim.run(1000);
    sim.command((p) => p.play(clip(sim, 0, 4000)));
    sim.run(2000);
    expect(sim.paused).toBe(false);
    expect(Math.abs(lag(sim))).toBeLessThan(2 * sim.frameMs + 200);
    const before = sim.events.length;
    sim.command((p) => p.reset());
    // The reset's draw is unbound: its turn stops the clip at the baseline
    // (0), paused at once; after it the target has no draws until bound
    // again.
    expect(sim.paused).toBe(true);
    sim.run(2500);
    expect(sim.paused).toBe(true);
    const after = sim.events.slice(before);
    expect(after.filter((e) => e.kind !== 'confirm')).toEqual([
      { t: expect.any(Number), kind: 'pause', value: undefined },
      { t: expect.any(Number), kind: 'stop', value: 0 },
    ]);
    expect(sim.pos).toBe(10);
    expect(sim.count('watchdog')).toBe(0);
  });

  test('reentrant commands: a play inside a marker-free command chain', () => {
    const sim = take({}, (s) => clip(s, 0, 4000));
    sim.run(500);
    sim.command((p) => {
      p.play(clip(sim, 2000, 4000));
      p.play(clip(sim, 500, 4000));
    });
    sim.run(1500);
    expect(sim.paused).toBe(false);
    expect(sim.events.filter((e) => e.kind === 'jump').length).toBe(0);
  });
});

describe('grid clocks', () => {
  const cases: [string, SimOptions][] = [
    ['25p on 50 Hz', { display: 50, grid: [25, 1] }],
    ['30p on 60 Hz', { display: 60, grid: [30, 1], fps: 60 }],
    ['every second vsync at 50 Hz', { display: 50, writeEvery: 2 }],
    ['12.5p on 50 Hz', { display: 50, grid: [25, 2] }],
  ];
  test.each(cases)(
    '%s: a play and a cut, each played after at most a few seeks',
    (_, o) => {
      const sim = take(o, (s) => seq(clip(s, 0, 1000), clip(s, 3000, 6000)));
      sim.run(3500);
      expect(sim.paused).toBe(false);
      expect(seeks(sim).length).toBeLessThanOrEqual(4);
    }
  );

  test('a jump and the fallback exit on a clock writing every second display frame', () => {
    const sim = take({ display: 60, writeEvery: 2 }, (s) =>
      seq(warp(clip(s, 0, 1000), 1000, 'inQuad'), clip(s, 1000, 5000))
    );
    sim.run(3000);
    expect(sim.count('warn')).toBe(1);
    expect(sim.paused).toBe(false);
  });
});

describe('the fallback', () => {
  test.each([
    [
      'inQuad into 1×',
      (s: Sim) =>
        seq(warp(clip(s, 0, 1000), 1000, 'inQuad'), clip(s, 1000, 5000)),
    ],
    [
      '2× into 1×',
      (s: Sim) => seq(speed(clip(s, 0, 1000), 2), clip(s, 1000, 5000)),
    ],
    [
      'outExpo into 1×',
      (s: Sim) =>
        seq(warp(clip(s, 0, 1000), 1000, 'outExpo'), clip(s, 1000, 5000)),
    ],
  ])('%s: one warning, then the clip plays again', (_, anim) => {
    const sim = take({}, anim);
    sim.run(2500);
    const at2500 = lag(sim);
    sim.run(3000);
    expect(sim.count('warn')).toBe(1);
    expect(sim.paused).toBe(false);
    // Behind by the exit's seek and the fallback seek it queued behind
    // (four display frames and the seek, each), and no further.
    const bound = 2 * sim.frameMs + 2 * ((4 * 1000) / 60 + sim.seekMs);
    expect(Math.abs(lag(sim))).toBeLessThan(bound);
    expect(Math.abs(lag(sim) - at2500)).toBeLessThan(1);
  });

  test('a steady off rate stays in the fallback, seeking every record', () => {
    const sim = take({}, (s) => speed(clip(s, 0, 4000), 2));
    sim.run(1500);
    expect(sim.count('warn')).toBe(1);
    expect(sim.count('play')).toBe(0);
    expect(sim.follower.inFallback).toBe(true);
  });
});

describe('drift and catch-up', () => {
  test.each([1.0005, 0.9995])(
    'speed %f over a long play: corrected by a few jumps; the clip never further off than two frames, a record, and a seek’s own lag',
    (f) => {
      const sim = take({ display: 60 }, (s) => speed(clip(s, 0, 200_000), f));
      let worst = 0;
      for (let t = 1000; t < 120_000; t += 1000) {
        sim.run(t);
        if (sim.mode === 'playing') {
          const line = sim.value;
          worst = Math.max(worst, Math.abs(line - sim.pos));
        }
      }
      const jumps = sim.events.filter((e) => e.kind === 'jump').length;
      expect(jumps).toBeGreaterThan(0);
      expect(jumps).toBeLessThan(6);
      expect(sim.count('warn')).toBe(0);
      // Two frames of displacement, observed up to a write late, plus the
      // seek's own time (four display frames and the seek) and the start's
      // write interval (§8).
      const display = 1000 / 60;
      const bound = 2 * sim.frameMs + 2 * display + (4 * display + sim.seekMs);
      expect(worst).toBeGreaterThan(sim.frameMs);
      expect(worst).toBeLessThanOrEqual(bound);
    }
  );

  test('a lagging clip with sibling tracks ending near frames: no false jump', () => {
    const sim = take({ clipRate: 0.955 }, (s) =>
      par(
        clip(s, 0, 4000),
        ...Array.from({ length: 10 }, (_, i) =>
          fromTo({ x: 0 }, { x: 0 }, { x: 1, duration: 200 + i * 333 + 0.4 })
        )
      )
    );
    sim.run(3800);
    expect(sim.events.filter((e) => e.kind === 'jump').length).toBe(0);
  });

  test('catch-up: 1.25× while more than two frames behind, back to 1× a frame early', () => {
    const sim = take({ clipRate: 0.97, catchUp: true }, (s) =>
      clip(s, 0, 8000)
    );
    sim.run(6000);
    const rates = sim.events
      .filter((e) => e.kind === 'rate')
      .map((e) => e.value);
    expect(rates[0]).toBe(1.25);
    expect(rates).toContain(1);
    expect(lag(sim)).toBeLessThan(2 * sim.frameMs + 20);
  });

  test('catch-up that cannot keep up: back to 1×, then a seek once it is 500 ms off, with a warning each', () => {
    const sim = take({ clipRate: 0.7, catchUp: true }, (s) => clip(s, 0, 8000));
    sim.run(1700);
    expect(sim.count('warn')).toBe(1);
    expect(sim.rate).toBe(1);
    expect(sim.count('jump')).toBe(0);
    sim.run(3300);
    expect(sim.count('warn')).toBe(2);
    expect(sim.count('jump')).toBe(1);
  });

  test('no catch-up when not allowed: the lag stays', () => {
    const sim = take({ clipRate: 0.97 }, (s) => clip(s, 0, 8000));
    sim.run(3000);
    expect(sim.count('rate')).toBe(0);
  });
});

describe('loops', () => {
  test("a loop's wrap is no jump", () => {
    const sim = take({ loopMs: 1000 }, (s) =>
      repeat(clip(s, 0, 1000), { iterations: 4 })
    );
    sim.run(3800);
    expect(sim.events.filter((e) => e.kind === 'jump').length).toBe(0);
    expect(sim.count('play')).toBe(1);
  });

  test("a loop's wrap while a play is pending (a resume inside a slow stop seek)", () => {
    const sim = take({ loopMs: 1000, seekMs: 450 }, (s) =>
      seq(
        clip(s, 0, 950),
        hold(60),
        repeat(clip(s, 950, 1000), { iterations: 1 }),
        repeat(clip(s, 0, 1000), { iterations: 3 })
      )
    );
    sim.run(4000);
    expect(
      sim.events.filter((e) => e.kind === 'jump').length
    ).toBeLessThanOrEqual(1);
    expect(sim.paused).toBe(false);
  });
});

describe('a slow stop seek', () => {
  test('ordinary progress during it is no jump (the pending line advances)', () => {
    const sim = take({ seekMs: 450 }, (s) =>
      seq(clip(s, 0, 1000), hold(60), clip(s, 1000, 5000))
    );
    sim.run(3000);
    expect(sim.events.filter((e) => e.kind === 'jump').length).toBe(0);
    expect(sim.paused).toBe(false);
  });

  test('a real cut during it replaces the seek, and the clip plays', () => {
    const sim = take({ seekMs: 450 }, (s) =>
      seq(clip(s, 0, 1000), hold(60), clip(s, 1000, 1100), clip(s, 2100, 6000))
    );
    sim.run(3500);
    expect(sim.events.filter((e) => e.kind === 'jump').length).toBe(1);
    expect(sim.paused).toBe(false);
  });
});

describe('the watchdog', () => {
  test("a player's dispose(): the clip pauses and seeks the last record", () => {
    const sim = take({}, (s) => clip(s, 0, 4000));
    sim.run(1000);
    const last = sim.value;
    sim.command((p) => p.dispose());
    expect(sim.paused).toBe(true);
    expect(sim.count('stop')).toBe(1);
    sim.run(1300);
    expect(sim.count('watchdog')).toBe(0);
    expect(Math.abs(sim.pos - last)).toBeLessThanOrEqual(sim.frameMs / 2);
  });

  test('a bend with no record after it: the watchdog', () => {
    const sim = take({}, (s) => clip(s, 0, 4000));
    sim.run(1000);
    // The writes stop (a stalled clock): no record at all.
    sim.follower.record(sim.value + 10, sim.t);
    sim.clock.tick = () => {};
    sim.run(1300);
    expect(sim.count('watchdog')).toBe(1);
  });

  test('not before 2 × the longest recent write interval', () => {
    const sim = take({ display: 60, writeEvery: 3 }, (s) => clip(s, 0, 4000));
    sim.run(2000);
    expect(sim.count('watchdog')).toBe(0);
  });
});

describe('a failed seek and a refused play', () => {
  test('a failed seek ends a wait without a play; the next record is judged from the frame shown', () => {
    const sim = take({ seekMs: 300 }, (s) =>
      seq(clip(s, 0, 500), clip(s, 2000, 4000))
    );
    sim.run(560);
    expect(sim.mode).not.toBe('playing');
    sim.follower.seekFailed();
    expect(sim.mode).toBe('paused');
  });

  test('a refused play() is retried only at the next start', () => {
    const sim = take({}, (s) => clip(s, 0, 4000));
    sim.run(100);
    sim.follower.playRefused();
    const plays = sim.count('play');
    sim.run(1000);
    expect(sim.count('play')).toBe(plays);
  });
});

describe('the classification, record by record, at exact rates', () => {
  /** A follower on a port that seeks at once; 50 fps (20 ms frames). */
  function follower() {
    const log = { plays: 0, pauses: 0, seeks: [] as number[], warns: 0 };
    let pos = 0;
    const port: FollowPort = {
      frameMs: 20,
      loopMs: () => undefined,
      frameOf: (v) => Math.max(0, Math.floor(v / 20 + 1e-6)),
      position: () => pos,
      atEnd: () => false,
      endMs: () => undefined,
      silent: () => true,
      toJudge: () => false,
      pendingSeek: () => undefined,
      correctionAllowed: () => false,
      pause: () => void log.pauses++,
      play: () => void log.plays++,
      seek: (f) => {
        log.seeks.push(f);
        pos = (f + 0.5) * 20;
      },
      rate: () => {},
      warn: () => void log.warns++,
    };
    return { f: new Follower(port), log };
  }
  /** Records (value, time) in turn. */
  const feed = (f: Follower, records: [number, number][]) => {
    for (const [v, t] of records) f.record(v, t);
  };

  test('a refusal seeks the latest frame and every change until a stop, then retries', () => {
    const { f, log } = follower();
    feed(f, [
      [0, 0],
      [20, 20],
      [40, 40],
    ]);
    f.playRefused();
    feed(f, [
      [60, 60],
      [80, 80],
      [100, 100],
    ]);
    expect(log.seeks).toEqual([2, 3, 4, 5]);
    expect(log.plays).toBe(1);
    feed(f, [
      [100, 120],
      [120, 140],
    ]);
    expect(log.plays).toBe(2);
  });

  test('two off-rate intervals and then 1×: no fallback; the third off-rate interval: the fallback, one warning', () => {
    const two = follower();
    feed(two.f, [
      [0, 0],
      [40, 20],
      [80, 40],
      [100, 60],
    ]);
    expect(two.log.warns).toBe(0);
    expect(two.f.inFallback).toBe(false);
    const three = follower();
    feed(three.f, [
      [0, 0],
      [40, 20],
      [80, 40],
    ]);
    expect(three.f.inFallback).toBe(false);
    feed(three.f, [[120, 60]]);
    expect(three.f.inFallback).toBe(true);
    expect(three.log.warns).toBe(1);
  });

  test('in the fallback: 1×, 1×, off-rate, 1×, 1×, 1× leaves it only at the last', () => {
    const { f } = follower();
    feed(f, [
      [0, 0],
      [40, 20],
      [80, 40],
      [120, 60],
    ]);
    expect(f.inFallback).toBe(true);
    const steps: [number, number][] = [
      [140, 80],
      [160, 100],
      [200, 120],
      [220, 140],
      [240, 160],
    ];
    for (const r of steps) {
      f.record(...r);
      expect(f.inFallback).toBe(true);
    }
    f.record(260, 180);
    expect(f.inFallback).toBe(false);
  });

  test('in the fallback: a cut, then one 1× interval, leaves it', () => {
    const { f } = follower();
    feed(f, [
      [0, 0],
      [40, 20],
      [80, 40],
      [120, 60],
      [1000, 80],
    ]);
    expect(f.inFallback).toBe(true);
    f.record(1020, 100);
    expect(f.inFallback).toBe(false);
  });

  test('1× is within 0.1 %: 1.0009 plays, 1.0011 does not', () => {
    const near = follower();
    feed(near.f, [
      [0, 0],
      [20 * 1.0009, 20],
    ]);
    expect(near.log.plays).toBe(1);
    const off = follower();
    feed(off.f, [
      [0, 0],
      [20 * 1.0011, 20],
    ]);
    expect(off.log.plays).toBe(0);
  });

  test('point 3: a record with no time since the reference, near the line, leaves the reference where it was', () => {
    const { f, log } = follower();
    feed(f, [
      [0, 0],
      [20, 20],
    ]);
    expect(log.plays).toBe(1);
    // Three times: a write 0.5 ms on with a small change, then a 1× one.
    for (let k = 1; k <= 3; k++) {
      const t = 20 + 20 * k;
      feed(f, [
        [t - 20 + 1, t - 20 + 0.5],
        [t, t],
      ]);
    }
    expect(log.warns).toBe(0);
    expect(f.inFallback).toBe(false);
    expect(f.mode).toBe('playing');
  });
});

describe("a loop's wrap or a page seek, judged at the first record after its seeked (§6)", () => {
  /** 50 fps (20 ms frames), a 2000 ms loop; position and catch-up set by the test. */
  function looping(catchUp = true) {
    const log = { plays: 0, pauses: 0, seeks: [] as number[], warns: 0 };
    const state = { pos: 0, catchUp };
    const port: FollowPort = {
      frameMs: 20,
      loopMs: () => 2000,
      frameOf: (v) => Math.floor((((v % 2000) + 2000) % 2000) / 20 + 1e-6),
      position: () => state.pos,
      atEnd: () => false,
      endMs: () => undefined,
      silent: () => true,
      toJudge: () => false,
      pendingSeek: () => undefined,
      correctionAllowed: () => state.catchUp,
      pause: () => void log.pauses++,
      play: () => void log.plays++,
      seek: (f) => {
        log.seeks.push(f);
        state.pos = (f + 0.5) * 20;
      },
      rate: () => {},
      warn: () => void log.warns++,
    };
    const f = new Follower(port);
    // Playing from 20 at t = 20: the line is value = t.
    f.record(0, 0);
    state.pos = 20;
    f.record(20, 20);
    expect(log.plays).toBe(1);
    return { f, log, state };
  }

  test('within two frames: nothing', () => {
    const { f, log, state } = looping();
    state.pos = 1000 - 35;
    f.record(1000, 1000, true);
    expect(log.seeks).toEqual([]);
    expect(f.mode).toBe('playing');
  });

  test('behind by more than two frames and at most 250 ms: left to the catch-up when allowed, a jump when not', () => {
    const left = looping(true);
    left.state.pos = 1000 - 250;
    left.f.record(1000, 1000, true);
    expect(left.log.seeks).toEqual([]);
    const over = looping(true);
    over.state.pos = 1000 - 251;
    over.f.record(1000, 1000, true);
    expect(over.log.seeks).toEqual([50]);
    const none = looping(false);
    none.state.pos = 1000 - 100;
    none.f.record(1000, 1000, true);
    expect(none.log.seeks).toEqual([50]);
  });

  test('ahead by more than 250 ms: a jump of the record’s frame, and the jump’s line governs the next records', () => {
    const { f, log, state } = looping();
    state.pos = 1010 + 251;
    f.record(1010, 1010, true);
    expect(log.seeks).toEqual([50]);
    expect(f.mode).toBe('paused');
    // 1× on from the jump: the play starts again, no further jump.
    f.record(1030, 1030);
    f.record(1050, 1050);
    expect(log.seeks).toEqual([50]);
    expect(log.plays).toBe(2);
  });

  test('modulo the loop: 5 ms against a line at 1990 ms is 15 ms ahead, not 1985 behind', () => {
    const { f, log, state } = looping(false);
    state.pos = 5;
    f.record(1990, 1990, true);
    expect(log.seeks).toEqual([]);
  });

  test('after a catch-up gave up, 100 ms behind at a wrap is a jump', () => {
    const { f, log, state } = looping(true);
    // The clip falls further behind through more than a second at 1.25×.
    for (let t = 40; t <= 1300; t += 20) {
      state.pos = t - 60 - (t - 40) * 0.1;
      f.record(t, t);
    }
    expect(log.warns).toBe(1);
    state.pos = 1320 - 100;
    f.record(1320, 1320, true);
    expect(log.seeks).toEqual([66]);
  });

  test('a record that is itself a stop or a jump drops the judgement; a follower not playing judges nothing', () => {
    const stop = looping();
    stop.state.pos = 500;
    stop.f.record(20, 1000, true);
    // The stop's seek only (the value held since 20 ms).
    expect(stop.log.seeks).toEqual([1]);
    const paused = new Follower({
      frameMs: 20,
      loopMs: () => 2000,
      frameOf: (v) => Math.floor(v / 20),
      position: () => 0,
      atEnd: () => false,
      endMs: () => undefined,
      silent: () => true,
      toJudge: () => false,
      pendingSeek: () => undefined,
      correctionAllowed: () => true,
      pause: () => {},
      play: () => {},
      seek: () => {
        throw new Error('no seek');
      },
      rate: () => {},
      warn: () => {},
    });
    paused.record(0, 0, true);
    expect(paused.mode).toBe('paused');
  });
});
