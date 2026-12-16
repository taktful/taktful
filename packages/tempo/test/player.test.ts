import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { describe, expect, test, vi } from 'vitest';
import {
  at,
  createPlayer,
  fromTo,
  loop,
  marker,
  par,
  quantize,
  seq,
  hold,
  timeline,
  to,
  type Playback,
  type Player,
} from '../src/index.ts';
import { nextUp } from '../src/clock.ts';
import { effectiveQuiet, letGoSwitches } from '../src/evaluate.ts';
import type { Heap } from '../src/heap.ts';
import type { Placement } from '../src/model.ts';
import { FakeClock } from './support/fake-clock.ts';
import { rng } from './support/helpers.ts';
import {
  DIRECTED,
  letGoRun,
  lg,
  ONE_ULP,
  placedAt,
} from './support/letgo-run.ts';
import { exportFrames, live } from './support/live.ts';

const lin = { ease: 'linear' } as const;

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

describe('live player basics', () => {
  test('frames write the sample at the frame time', () => {
    const box = { x: 0 };
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    player.play(fromTo(box, { x: 0 }, { x: 100, duration: 1000, ...lin }));
    clock.advance(250);
    clock.tick();
    expect(box.x).toBe(25);
    clock.advance(1250);
    clock.tick();
    expect(box.x).toBe(100);
  });

  test('a command writes at once', () => {
    const box = { x: 0 };
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    clock.advance(100);
    player.play(fromTo(box, { x: 10 }, { x: 100, duration: 1000, ...lin }));
    expect(box.x).toBe(10);
  });

  test('finished settles once with the right outcome', async () => {
    const box = { x: 0 };
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const a = player.play(to(box, { x: 1, duration: 100 }));
    const b = player.play(to(box, { x: 2, duration: 100 }));
    const c = player.play(loop(to(box, { x: 3, duration: 100 })));
    const d = player.play(to(box, { x: 4, duration: 100 }));
    b.finish();
    d.cancel();
    expect(b.state).toBe('finished');
    clock.advance(50);
    c.finish();
    expect(c.state).toBe('cancelled');
    clock.advance(100);
    expect(a.state).toBe('ended');
    const outcomes = await Promise.all([
      a.finished,
      a.finished,
      b.finished,
      c.finished,
      d.finished,
    ]);
    expect(outcomes.map((o) => o.outcome)).toEqual([
      'ended',
      'ended',
      'finished',
      'cancelled',
      'cancelled',
    ]);
  });

  test('the end timer settles in a hidden document (no frames)', async () => {
    const box = { x: 0 };
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const pb = player.play(
      fromTo(box, { x: 0 }, { x: 100, duration: 500, ...lin })
    );
    clock.advance(2000);
    expect(pb.state).toBe('ended');
    expect(box.x).toBe(100);
    expect((await pb.finished).outcome).toBe('ended');
  });

  test('handles are not thenable', () => {
    const player = createPlayer({ clock: new FakeClock() });
    const pb = player.play(to({ x: 0 }, { x: 1 }));
    expect('then' in pb).toBe(false);
  });

  test('reset and dispose settle playbacks', async () => {
    const box = { x: 0 };
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const a = player.play(to(box, { x: 1, duration: 1000 }));
    clock.advance(10);
    player.reset();
    const b = player.play(to(box, { x: 1, duration: 1000 }));
    player.dispose();
    expect((await a.finished).outcome).toBe('cancelled');
    expect((await b.finished).outcome).toBe('cancelled');
  });
});

describe('after', () => {
  test('runs at the playback end with the time pinned there', async () => {
    const box = { x: 0 };
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const take = player.play(
      fromTo(box, { x: 0 }, { x: 100, duration: 300, ...lin })
    );
    const times: number[] = [];
    let second: Playback | undefined;
    const done = player.after(take, (t) => {
      times.push(t, player.write());
      second = player.play(to(box, { x: 0, duration: 100, ...lin }));
      return 'ok';
    });
    clock.advance(1000); // a stall: the timer reaches the end first
    expect(times).toEqual([300, 300]);
    expect(second!.at).toBe(300);
    expect(await done).toBe('ok');
  });

  test('two callbacks due at one time run one after the other', () => {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const log: string[] = [];
    player.after(100, () => {
      log.push('a start');
      player.play(to({ x: 0 }, { x: 1, duration: 0 }));
      log.push('a end');
    });
    player.after(100, () => log.push('b'));
    clock.advance(150);
    expect(log).toEqual(['a start', 'a end', 'b']);
  });

  test('a late registration runs at the command time', async () => {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const pb = player.play(to({ x: 0 }, { x: 1, duration: 10 }));
    clock.advance(50);
    expect(pb.state).toBe('ended');
    clock.advance(70);
    const t = await player.after(pb, (time) => time);
    expect(t).toBe(70);
  });

  test('a callback on a released playback is dropped', async () => {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const pb = player.play(to({ x: 0 }, { x: 1, duration: 100 }));
    const fn = vi.fn();
    const p = player.after(pb, fn);
    pb.release();
    clock.advance(500);
    expect(fn).not.toHaveBeenCalled();
    expect(await p).toBeUndefined();
  });
});

describe('live equals export (§6.4)', () => {
  test('irregular frames, stalls and commands between frames', () => {
    const box = { x: 0, y: 0 };
    const load = () => Object.assign(box, { x: 0, y: 0 });
    const run = live(() => [box]);
    const { clock, player } = run;
    clock.advance(16);
    clock.tick();
    const take = player.play(
      timeline({ defaults: { ease: 'linear' } })
        .to(box, { x: 100, duration: 400 })
        .to(box, { y: 50, duration: 300 }, '<+=100')
        .add(seq(hold(100), to(box, { x: '+=10', duration: 200 })))
    );
    clock.advance(33);
    clock.tick();
    clock.advance(40);
    clock.tick(35); // stamped before the last command
    const pulse = player.play(
      loop(to(box, { y: '+=5', duration: 120, ...lin }), { yoyo: true })
    );
    clock.advance(3000); // a stall of several seconds
    clock.tick();
    take.finish();
    clock.advance(3100);
    clock.tick();
    pulse.release();
    player.play(to(box, { x: 0, duration: 200, ...lin }));
    for (let t = 3117; t < 3500; t += 17 + (t % 7)) {
      clock.advance(t);
      clock.tick();
    }
    for (const order of ['forward', 'shuffled', 'backward'] as const) {
      const { expected, actual } = exportFrames(run, load, () => [box], order);
      expect(actual).toEqual(expected);
    }
  });

  test('markers on frames, commands and the timer', async () => {
    const box = { x: 0 };
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const seen: string[] = [];
    player.on('marker', (m) =>
      seen.push(`${m.name}@${m.time}x${m.count}${m.skipped ? ' skipped' : ''}`)
    );
    player.play(
      timeline().marker('start').to(box, { x: 1, duration: 100 }).marker('end')
    );
    await flush();
    expect(seen).toEqual(['start@0x1']);
    clock.advance(500);
    await flush();
    expect(seen).toEqual(['start@0x1', 'end@100x1']);
    const beats = player.play(loop(seq(marker('beat'), hold(100))));
    await flush();
    expect(seen.slice(2)).toEqual(['beat@500x1']);
    clock.advance(1000);
    clock.tick(); // a stall: one report with a count
    expect(seen.slice(3)).toEqual(['beat@600x5']);
    const fin = player.play(
      timeline()
        .to(box, { x: 2, duration: 100 })
        .marker('a')
        .to(box, { x: 3, duration: 100 })
        .marker('b')
    );
    clock.advance(1150);
    fin.finish();
    await flush();
    expect(seen.slice(4)).toEqual([
      'beat@1100x1',
      'a@1100x1',
      'b@1200x1 skipped',
    ]);
    beats.cancel();
    clock.advance(3000);
    clock.tick();
    await flush();
    expect(seen.slice(7)).toEqual([]);
  });

  test('quantize passes grid times', () => {
    const box = { x: 0 };
    const raw = new FakeClock();
    const clock = quantize(raw, { rate: [50, 1] });
    const player = createPlayer({ clock });
    raw.advance(33);
    expect(clock.now()).toBe(20);
    player.play(fromTo(box, { x: 0 }, { x: 100, duration: 100, ...lin }));
    raw.advance(70);
    raw.tick();
    expect(box.x).toBe(40);
  });
});

// §6 item 20: spent placements (§5.7). Each argument as a directed case,
// every painted frame checked against export forward, shuffled and
// backward; then the queue of unstored captures, resets, and a live fuzz.

/** Runs `fn` with some of the skip and drop switches changed. */
async function switched<T>(
  patch: Partial<typeof letGoSwitches>,
  fn: () => T | Promise<T>
): Promise<T> {
  const saved = { ...letGoSwitches };
  Object.assign(letGoSwitches, patch);
  try {
    return await fn();
  } finally {
    Object.assign(letGoSwitches, saved);
  }
}

const nextDown = (x: number) => -nextUp(-x);
const places = (player: Player) =>
  player.core.entries.filter((e) => e.kind === 'place').length;

/** A box on a live player, with frames, and a check against export. */
function liveBox() {
  const box = { x: 0, y: 0 };
  const run = live(() => [box]);
  const load = () => Object.assign(box, { x: 0, y: 0 });
  const frame = (t: number) => {
    run.clock.advance(t);
    run.clock.tick(t);
  };
  const check = () => {
    run.player.dispose();
    for (const order of ['forward', 'shuffled', 'backward'] as const) {
      const { expected, actual } = exportFrames(run, load, () => [box], order);
      expect(actual).toEqual(expected);
    }
  };
  return { box, run, frame, check, player: run.player };
}

/** A 0 to x tween over d ms that lets go at its end. */
const letGo = (box: object, x: number, d = 100, extra = {}) =>
  fromTo(box, { x: 0 }, { x, duration: d, fill: 'none', ...lin, ...extra });

/** Counts the filters of a period's queue of unstored captures. */
function countFilters<T>(heap: Heap<T>): () => number {
  let n = 0;
  const filter = heap.filter.bind(heap);
  heap.filter = (keep) => {
    n++;
    filter(keep);
  };
  return () => n;
}

describe('spent placements: when (§5.7, §6 item 20)', () => {
  test('dropped only after a write past E: a frame at its end keeps it, a frame stamped earlier draws it again, and a command at the end keeps it', () => {
    const { box, run, player, frame, check } = liveBox();
    player.play(fromTo(box, { y: 0 }, { y: 5, duration: 10, ...lin })); // fills forwards: kept
    player.play(letGo(box, 100));
    frame(50);
    expect(places(player)).toBe(2);
    frame(100); // it shows its end at 100, and a frame may come at 100 again
    expect(places(player)).toBe(2);
    expect(box.x).toBe(100);
    run.clock.tick(90); // stamped earlier: drawn at the latest written time
    expect(box.x).toBe(100);
    expect(places(player)).toBe(2);
    frame(101); // a write after the end
    expect(places(player)).toBe(1);
    expect(box.x).toBe(0);
    player.play(letGo(box, 100, 100, { fill: 'backwards' })); // 101 to 201
    frame(150);
    run.clock.moveTo(201);
    player.write(); // a command's write at its end
    expect(places(player)).toBe(2);
    expect(box.x).toBeCloseTo(100);
    frame(202);
    expect(places(player)).toBe(1);
    check();
  });

  test('E is the rule, not S + d: one ulp past S + d the one-ulp offsets still show, and the frame drawn again agrees', async () => {
    const { o1, o2, e } = ONE_ULP;
    const make = (b: object) => at(o1, at(o2, lg(b, e)));
    const { P, chan, program } = placedAt(make);
    const T = nextUp(P.at + P.duration);
    expect(program.core.evaluator.placementItems(P, chan, T)).toHaveLength(1);
    expect(effectiveQuiet(P, chan)).toBeGreaterThanOrEqual(T);
    for (const skip of [true, false])
      await switched({ skip }, () => {
        const { box, run, player, check } = liveBox();
        player.play(make(box));
        run.clock.moveTo(T);
        run.clock.tick(T);
        expect(box.x).toBe(100);
        expect(places(player)).toBe(1);
        run.clock.tick(P.at + P.duration); // stamped earlier
        expect(box.x).toBe(100);
        check();
      });
  });

  for (const c of DIRECTED) {
    test(`item 19's directed case in the player: ${c.name}`, async () => {
      for (const skip of [true, false])
        await switched({ skip }, () => {
          const { box, run, player, check } = liveBox();
          player.play(c.make(box));
          run.clock.moveTo(c.T);
          run.clock.tick(c.T);
          const first = box.x;
          expect(first).not.toBe(0);
          expect(places(player)).toBe(1);
          run.clock.tick(nextDown(c.T)); // stamped earlier: drawn at T again
          expect(box.x).toBe(first);
          check();
        });
      // In export, a cancel at T freezes the same value with and without
      // the skip, and a to() placed at T captures the same value.
      const cancelled = await Promise.all(
        [true, false].map((skip) =>
          switched({ skip }, () => {
            const { box, program, h, P, chan } = placedAt(c.make);
            program.cancel(h, { at: c.T });
            program.write(1000);
            expect(effectiveQuiet(P, chan)).toBe(Infinity);
            return box.x;
          })
        )
      );
      expect(cancelled[0]).toBe(cancelled[1]);
      expect(cancelled[0]).not.toBe(0);
      const captured = await Promise.all(
        [true, false].map((skip) =>
          switched({ skip }, () => {
            const { box, program } = placedAt(c.make);
            program.place(to(box, { x: 200, duration: 1, ...lin }), {
              at: c.T,
            });
            program.write(c.T + 0.5);
            return box.x;
          })
        )
      );
      expect(captured[0]).toBe(captured[1]);
    });
  }

  test('a finish before the end spends it at the finish, before S + q; a later cancel appends nothing, kept or dropped. A cancel before the end keeps it', async () => {
    const { program, h, P, chan } = placedAt((b) => lg(b, 100));
    program.finish(h, { at: 40 });
    expect(effectiveQuiet(P, chan)).toBe(40);
    for (const dropFirst of [false, true]) {
      const { box, player, frame, check } = liveBox();
      const pb = player.play(letGo(box, 100));
      frame(40);
      pb.finish();
      expect(places(player)).toBe(1); // its own write is at 40, not after it
      if (dropFirst) {
        frame(41);
        expect(places(player)).toBe(0);
        expect(box.x).toBe(0);
      }
      const n = player.core.entries.length;
      pb.cancel();
      expect(player.core.entries.length).toBe(n);
      expect(pb.state).toBe('finished');
      frame(60);
      check();
    }
    const { box, player, frame, check } = liveBox();
    const pb = player.play(letGo(box, 100));
    frame(40);
    pb.cancel();
    frame(500);
    expect(places(player)).toBe(1);
    expect(box.x).toBeCloseTo(40);
    check();
  });

  test('an add above a dropped placement adds to what is below it', () => {
    const { box, player, frame, check } = liveBox();
    player.play(fromTo(box, { x: 10 }, { x: 20, duration: 50, ...lin })); // fills forwards
    player.play(letGo(box, 100));
    frame(30);
    player.play(to(box, { x: 5, compose: 'add', duration: 300, ...lin }));
    frame(100);
    frame(110);
    expect(places(player)).toBe(2);
    expect(box.x).toBeCloseTo(20 + 5 * (80 / 300));
    check();
  });

  test('a capture with a moment before the end is stored before the drop and reads the placement; one after it reads the channel without it', () => {
    const { box, player, frame, check } = liveBox();
    player.play(letGo(box, 100));
    frame(10);
    // Captures at 80 (inside the letGo, at 80) and at 130 (after it: 0).
    player.play(to(box, { x: 200, duration: 100, delay: 70, ...lin }));
    player.play(to(box, { y: 50, duration: 10, delay: 120, ...lin }));
    frame(60);
    frame(100);
    expect(places(player)).toBe(3);
    frame(150);
    expect(places(player)).toBe(2);
    expect(box.x).toBeCloseTo(80 + 120 * 0.7);
    check();
  });

  test('markers up to the end are reported once, before the drop, and none after', async () => {
    const { box, run, player, frame, check } = liveBox();
    const seen: string[] = [];
    player.on('marker', (m) => seen.push(`${m.name}@${m.time}x${m.count}`));
    player.play(seq(marker('a'), letGo(box, 100), marker('b')));
    frame(100);
    await flush();
    expect(places(player)).toBe(1);
    frame(101);
    await flush();
    expect(places(player)).toBe(0);
    frame(200);
    await flush();
    expect(seen).toEqual(['a@0x1', 'b@100x1']);
    run.clock.moveTo(300);
    // Quiet after 400, but its playback runs to 450 with a marker there: the
    // end is in E, so it is kept while it runs.
    player.play(seq(letGo(box, 100), hold(50), marker('c')), { at: 300 });
    frame(420);
    expect(places(player)).toBe(1);
    frame(450);
    frame(451);
    await flush();
    expect(places(player)).toBe(0);
    expect(seen).toEqual(['a@0x1', 'b@100x1', 'c@450x1']);
    check();
  });

  test('after callbacks: one registered before the end runs at the end; one registered after the drop runs late, on an ended and on a finished playback', async () => {
    const { box, player, frame, check } = liveBox();
    const got: string[] = [];
    const pb = player.play(letGo(box, 100));
    void player.after(pb, (t) => got.push(`pending@${t}`));
    frame(100);
    frame(110);
    expect(places(player)).toBe(0);
    expect(await player.after(pb, (t) => (got.push(`late@${t}`), 1))).toBe(1);
    const fin = player.play(letGo(box, 50));
    frame(120);
    fin.finish();
    frame(130);
    expect(places(player)).toBe(0);
    expect(fin.state).toBe('finished');
    expect(await player.after(fin, (t) => (got.push(`late2@${t}`), 2))).toBe(2);
    // Late ones run at the command time, just after the last frame.
    expect(got.map((g) => g.replace(/\.\d+$/, ''))).toEqual([
      'pending@100',
      'late@110',
      'late2@130',
    ]);
    check();
  });

  test('a forward-filling placement covered by a later replace stays (§9.4)', () => {
    const { box, player, frame, check } = liveBox();
    player.play(fromTo(box, { x: 0 }, { x: 10, duration: 10, ...lin }));
    player.play(fromTo(box, { x: 0 }, { x: 20, duration: 10, ...lin }));
    frame(100);
    expect(places(player)).toBe(2);
    check();
  });

  test('an endless placement stays, even when its loop writes no channel', () => {
    const { box, player, frame, check } = liveBox();
    const beats: number[] = [];
    player.on('marker', (m) => beats.push(m.time));
    player.play(par(letGo(box, 100), loop(seq(marker('beat'), hold(100)))));
    frame(500);
    expect(places(player)).toBe(1);
    expect(beats.length).toBeGreaterThan(0);
    check();
  });
});

describe('spent placements: review cases (§5.4.6, §5.7)', () => {
  test('a finish spends a placement whose q is finite even when S + q rounds to Infinity', () => {
    const cases: [number, number, number][] = [
      [1, Number.MAX_VALUE, 2],
      [1e308, 1e308, 1.1e308],
    ];
    for (const [S, duration, later] of cases) {
      const clock = new FakeClock();
      clock.moveTo(S);
      const box = { x: 0 };
      const player = createPlayer({ clock });
      const pb = player.play(
        fromTo(box, { x: 0 }, { x: 10, duration, fill: 'none', ...lin })
      );
      const P = pb.placement;
      const chan = [...P.chans][0]!;
      pb.finish();
      expect(effectiveQuiet(P, chan)).toBe(S);
      clock.moveTo(later);
      clock.tick(later);
      expect(places(player)).toBe(0);
      expect(box.x).toBe(0);
      player.dispose();
    }
  });

  test('a later capture on the same channel reads the channel without the dropped placement', () => {
    const { box, player, frame, check } = liveBox();
    player.play(letGo(box, 100));
    frame(10);
    // Captures x at 130, after the letGo's end: the baseline, 0.
    player.play(to(box, { x: 200, duration: 100, delay: 120, ...lin }));
    frame(101);
    expect(places(player)).toBe(1);
    frame(180);
    expect(box.x).toBeCloseTo(100);
    check();
  });

  test('of two spent records, a write at one E drops only the one whose E it passed', () => {
    const { box, player, frame, check } = liveBox();
    player.play(letGo(box, 100)); // E = 100
    player.play(
      fromTo(box, { y: 0 }, { y: 5, duration: 150, fill: 'none', ...lin })
    ); // E = 150
    frame(150);
    expect(places(player)).toBe(1);
    frame(151);
    expect(places(player)).toBe(0);
    check();
  });
});

describe('spent placements: a control on a dropped playback (§5.7, §6 item 20)', () => {
  test('a release, cancel and finish on a dropped playback append nothing, and its state and outcome stay ended', async () => {
    const { box, player, frame, check } = liveBox();
    const pb = player.play(letGo(box, 100));
    frame(100);
    frame(120);
    expect(places(player)).toBe(0);
    expect(pb.state).toBe('ended');
    const n = player.core.entries.length;
    pb.release();
    pb.cancel();
    pb.finish();
    expect(player.core.entries.length).toBe(n);
    expect(pb.state).toBe('ended');
    expect((await pb.finished).outcome).toBe('ended');
    frame(140);
    check();
  });

  /**
   * One control at 160 on a placement that ended at 100, with another
   * playback whose marker is at 105: with the placement kept, the command
   * draws at 160, delivers the marker and settles the other.
   */
  async function oneControl(
    drop: boolean,
    kind: 'cancel' | 'finish' | 'release'
  ) {
    const box = { x: 0, y: 0 };
    const clock = new FakeClock();
    let draws: number[] = [];
    const player = createPlayer({ clock, draw: (t) => draws.push(t) });
    const seen: string[] = [];
    player.on('marker', (m) => seen.push(`${m.name}@${m.time}`));
    const a = player.play(letGo(box, 100));
    const b = player.play(seq(hold(105), marker('m'), lg(box, 50)));
    const settled: string[] = [];
    void b.finished.then((o) => settled.push(`b:${o.outcome}`));
    void a.finished.then((o) => settled.push(`a:${o.outcome}`));
    const frame = (t: number) => {
      clock.moveTo(t);
      clock.tick(t);
    };
    frame(100);
    frame(101); // the drop, when on
    const dropped = places(player) === 1;
    clock.moveTo(160);
    await flush();
    draws = [];
    seen.length = 0;
    settled.length = 0;
    const journal: unknown[] = [];
    player.core.journal = journal as never;
    a[kind]();
    const appended = journal.length;
    await flush();
    const out = {
      draws,
      markers: [...seen],
      settled: [...settled],
      state: a.state,
      released: a.released,
      bState: b.state,
      x: box.x,
    };
    player.dispose();
    return { out, dropped, appended };
  }

  for (const kind of ['cancel', 'finish', 'release'] as const)
    test(`${kind}: the same draws, markers and settlements as with the placement kept`, async () => {
      const kept = await switched({ drop: false }, () =>
        oneControl(false, kind)
      );
      const dropped = await oneControl(true, kind);
      expect(kept.dropped).toBe(false);
      expect(dropped.dropped).toBe(true);
      expect(dropped.appended).toBe(0);
      expect(dropped.out).toEqual(kept.out);
      expect(kept.out.draws).toEqual([160]);
      expect(kept.out.markers).toEqual(['m@105']);
      expect(kept.out.settled).toEqual(['b:ended']);
      expect(kept.out.state).toBe('ended');
    });

  test('after a later reset, a control on a dropped spent playback does nothing, as on the kept one', async () => {
    const run = async (drop: boolean) =>
      switched({ drop }, async () => {
        const box = { x: 0 };
        const clock = new FakeClock();
        const draws: number[] = [];
        const player = createPlayer({ clock, draw: (t) => draws.push(t) });
        const a = player.play(letGo(box, 100));
        clock.advance(101);
        clock.tick(101);
        const dropped = places(player) === 0;
        clock.advance(110);
        player.reset();
        clock.advance(150);
        await flush();
        draws.length = 0;
        a.release();
        a.cancel();
        await flush();
        const out = { draws: [...draws], state: a.state, released: a.released };
        player.dispose();
        return { out, dropped };
      });
    const kept = await run(false);
    const dropped = await run(true);
    expect(kept.dropped).toBe(false);
    expect(dropped.dropped).toBe(true);
    expect(dropped.out).toEqual(kept.out);
    expect(kept.out).toEqual({ draws: [], state: 'ended', released: false });
  });

  type K = 'cancel' | 'finish' | 'release';
  const KINDS: K[] = ['cancel', 'finish', 'release'];

  /**
   * Two controls on a playback that ended at 100, with another playback
   * whose marker is at 150, kept or dropped. How they come:
   * - `direct`: the first at 130, the second at 160, each its own command;
   * - `drain`: an `after` at 140 issues the first, and the second command's
   *   drain, at 160, runs it before the second;
   * - `nested`: the first command's drain, at 130, runs an `after` at 125
   *   that issues the second, so the second comes first.
   */
  async function twoControls(
    mode: 'direct' | 'drain' | 'nested',
    first: K,
    second: K
  ) {
    const box = { x: 0 };
    const clock = new FakeClock();
    const log: string[] = [];
    const player = createPlayer({
      clock,
      draw: (t) => log.push(`draw ${t} x=${box.x}`),
    });
    player.on('marker', (m) =>
      log.push(`marker ${m.name}@${m.time} at ${clock.now()}`)
    );
    const a = player.play(letGo(box, 100));
    const b = player.play(seq(hold(150), marker('m'), hold(100)));
    void a.finished.then((o) => log.push(`a ${o.outcome}`));
    void b.finished.then((o) => log.push(`b ${o.outcome}`));
    const state = (when: string) =>
      log.push(`${when}: a ${a.state} released=${a.released} b ${b.state}`);
    const frame = (t: number) => {
      clock.moveTo(t);
      clock.tick(t);
    };
    frame(100);
    frame(101); // a write after E = 100: the drop, when on
    const dropped = places(player) === 1;
    frame(120);
    if (mode === 'direct') {
      clock.moveTo(130);
      await flush();
      a[first]();
      await flush();
      state('after the first');
      clock.moveTo(160);
      await flush();
      a[second]();
    } else if (mode === 'drain') {
      void player.after(140, () => {
        a[first]();
        state('in the drain');
      });
      clock.moveTo(160);
      await flush();
      a[second]();
    } else {
      void player.after(125, () => {
        a[second]();
        state('in the drain');
      });
      clock.moveTo(130);
      await flush();
      a[first]();
    }
    await flush();
    state('after the second');
    frame(170);
    frame(260);
    await flush();
    state('at the end');
    player.dispose();
    return { log, dropped };
  }

  for (const mode of ['direct', 'drain', 'nested'] as const)
    for (const first of KINDS)
      for (const second of KINDS)
        test(`successive controls, ${mode}: ${first} then ${second}, equal kept and dropped`, async () => {
          const kept = await switched({ drop: false }, () =>
            twoControls(mode, first, second)
          );
          const dropped = await twoControls(mode, first, second);
          expect(kept.dropped).toBe(false);
          expect(dropped.dropped).toBe(true);
          expect(dropped.log).toEqual(kept.log);
        });

  test('after a cancel at 130, a finish at 160 draws nothing, and the marker at 150 comes with the next frame', async () => {
    const { log } = await twoControls('direct', 'cancel', 'finish');
    const i = log.indexOf('after the first: a ended released=false b running');
    expect(i).toBeGreaterThan(0);
    expect(log[i + 1]).toBe(
      'after the second: a ended released=false b running'
    );
    expect(log).toContain('marker m@150 at 170');
  });

  test('after a cancel, a release leaves released false, kept and dropped', async () => {
    for (const drop of [false, true]) {
      const { log } = await switched({ drop }, () =>
        twoControls('direct', 'cancel', 'release')
      );
      expect(log).toContain('at the end: a ended released=false b ended');
    }
  });
});

describe('spent placements: the queue of unstored captures (§5.7, §6 item 20)', () => {
  for (const kind of ['finish', 'release'] as const)
    test(`600 delayed tweens, each ${kind === 'finish' ? 'finished' : 'released'} at once and followed by a frame: the queue is filtered and stays small`, () => {
      const box = { x: 0 };
      const clock = new FakeClock();
      const player = createPlayer({ clock });
      const core = player.core;
      const filters = countFilters(core.period.unstored);
      for (let i = 0; i < 600; i++) {
        player
          .play(to(box, { x: 100, duration: 100, delay: 1e9, fill: 'none' }))
          [kind]();
        clock.moveTo(i + 1);
        clock.tick(i + 1);
      }
      const items = core.period.unstored.items;
      const stale = items.filter((e) => core.entries[e.P.index] !== e.P);
      expect(filters()).toBeGreaterThan(0);
      expect(items.length).toBeLessThan(200);
      expect(stale.length).toBeLessThanOrEqual(Math.max(65, items.length / 2));
      expect(core.period.unstoredStale).toBe(stale.length);
      player.dispose();
    });

  test('100 delayed tweens on one channel queue at most 100 entries, and none once all are finished (or released) and a frame is drawn', () => {
    for (const kind of ['finish', 'release'] as const) {
      const clock = new FakeClock();
      const player = createPlayer({ clock });
      const core = player.core;
      const box = { x: 0 };
      const hs: Playback[] = [];
      for (let i = 0; i < 100; i++)
        hs.push(
          player.play(
            to(box, { x: i + 1, duration: 100, delay: 1e9, fill: 'none' })
          )
        );
      // Without the check of keys: n(n-1)/2 = 4950.
      expect(core.period.unstored.size).toBeLessThanOrEqual(100);
      const filters = countFilters(core.period.unstored);
      for (const pb of hs) pb[kind]();
      clock.moveTo(1);
      clock.tick(1);
      expect(core.entries).toHaveLength(0);
      expect(core.period.unstored.size).toBe(0);
      expect(core.period.unstoredStale).toBe(0);
      expect(filters()).toBe(1);
      player.dispose();
    }
  });

  /**
   * Overlapping delayed tweens on two channels, most far off and long, so
   * each append drops the captures after it and the next bind check takes
   * them again. Old ones are finished, released or cancelled between
   * frames. The queue is checked after every command and frame.
   */
  function overlap(seed: number, steps: number) {
    const r = rng(seed);
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const core = player.core;
    const filters = countFilters(core.period.unstored);
    const boxes = [{ x: 0 }, { x: 0 }];
    const running: Playback[] = [];
    const xs: number[] = [];
    let maxSize = 0;
    let maxKeys = 0;
    let over = -Infinity;
    const check = () => {
      const period = core.period;
      const items = period.unstored.items;
      const inProgram = new Set<Placement>();
      for (const e of core.entries) if (e.kind === 'place') inProgram.add(e);
      const stale = items.filter((e) => !inProgram.has(e.P)).length;
      // The count is exact.
      if (period.unstoredStale !== stale)
        throw new Error(`stale ${stale}, counted ${period.unstoredStale}`);
      let parts = 0;
      const perPart = new Map<unknown, number>();
      for (const e of items)
        perPart.set(e.part, (perPart.get(e.part) ?? 0) + 1);
      for (const P of inProgram) {
        parts += P.captureParts.length;
        for (const part of P.captureParts) {
          const n = perPart.get(part) ?? 0;
          if ((part.queued?.length ?? 0) !== n)
            throw new Error(`a part with ${n} entries records other keys`);
          maxKeys = Math.max(maxKeys, n);
        }
      }
      // At most two entries per part in the program, plus 64 or half.
      over = Math.max(
        over,
        items.length - (2 * parts + Math.max(64, items.length / 2))
      );
      maxSize = Math.max(maxSize, items.length);
    };
    let t = 0;
    for (let i = 0; i < steps; i++) {
      const box = boxes[Math.floor(r() * boxes.length)]!;
      const far = r() < 0.7;
      running.push(
        player.play(
          to(box, {
            x: 1 + Math.floor(r() * 100),
            duration: far ? 1e6 : 5 + Math.floor(r() * 20),
            delay: far ? 1e9 : Math.floor(r() * 30),
            fill: 'none',
          })
        )
      );
      check();
      while (running.length > 12 || (running.length && r() < 0.3)) {
        const pb = running.splice(
          Math.floor(r() * Math.min(4, running.length)),
          1
        )[0]!;
        const k = r();
        if (k < 0.55) pb.finish();
        else if (k < 0.95) pb.release();
        else pb.cancel();
        check();
      }
      t += 1 + Math.floor(r() * 3);
      clock.moveTo(t);
      clock.tick(t);
      check();
      xs.push(boxes[0]!.x, boxes[1]!.x);
    }
    player.dispose();
    return { xs, maxSize, maxKeys, over, filters: filters() };
  }

  test('overlapping delayed tweens captured again and again before the drop: at most two entries per part, an exact stale count, a bounded queue that is filtered, and the frames of the run without the drop', async () => {
    for (let seed = 1; seed <= 4; seed++) {
      const on = overlap(seed, 1500);
      const off = await switched({ drop: false }, () => overlap(seed, 1500));
      expect(on.xs).toEqual(off.xs);
      expect(on.maxKeys).toBeLessThanOrEqual(2);
      expect(on.over).toBeLessThanOrEqual(0);
      expect(on.filters).toBeGreaterThan(0);
    }
  }, 120_000);

  test('a failed bind among drops keeps the stale count exact', () => {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const core = player.core;
    const filters = countFilters(core.period.unstored);
    const good = { x: 0 };
    const bad = { x: 0, y: 'foo' };
    const stale = () =>
      core.period.unstored.items.filter((e) => !core.entries.includes(e.P))
        .length;
    let failed = 0;
    for (let i = 0; i < 200; i++) {
      const t = i * 10;
      clock.moveTo(t);
      try {
        player.play(
          to(bad, { x: 1, y: '1px', delay: 2, duration: 100, fill: 'none' })
        );
      } catch {
        failed++;
      }
      expect(core.period.unstoredStale).toBe(stale());
      player
        .play(to(good, { x: 1, delay: 1e9, duration: 100, fill: 'none' }))
        .finish();
      clock.moveTo(t + 1);
      clock.tick(t + 1);
      expect(core.period.unstoredStale).toBe(stale());
      clock.moveTo(t + 3);
      player.play(hold(0));
      clock.moveTo(t + 4);
      clock.tick(t + 4);
      expect(core.period.unstoredStale).toBe(stale());
    }
    expect(failed).toBe(200);
    expect(filters()).toBeGreaterThan(0);
    expect(stale()).toBeLessThan(65);
    player.dispose();
  });
});

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc') as () => void;
const collect = async () => {
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 0));
    gc();
  }
};

describe('spent placements: a reset drops the records (§5.7, §6 item 20)', () => {
  /** 200 cycles of placing a long let-go tween, a frame, and a reset. */
  async function cycles(make: () => ReturnType<typeof to>, advance: number) {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const refs: WeakRef<object>[] = [];
    let t = 0;
    for (let i = 0; i < 200; i++) {
      refs.push(new WeakRef(player.play(make()).placement));
      t += advance;
      clock.moveTo(t);
      clock.tick(t);
      player.reset();
    }
    const period = player.core.period;
    const old = player.spentRecords.filter((P) => P.period !== period).length;
    await collect();
    const alive = refs.filter((w) => w.deref() !== undefined).length;
    player.dispose();
    return { alive, old };
  }

  const shapes = [
    [
      'delay 1e9',
      () => to({ x: 0 }, { x: 100, delay: 1e9, duration: 100, fill: 'none' }),
      1,
    ],
    [
      'a duration of 1e9',
      () => to({ x: 0 }, { x: 100, duration: 1e9, fill: 'none' }),
      1,
    ],
    [
      '1e7 ms, reset at 10',
      () => fromTo({ x: 0 }, { x: 0 }, { x: 1, duration: 1e7, fill: 'none' }),
      10,
    ],
  ] as const;

  for (const [name, make, advance] of shapes)
    test(`a reset during a long let-go tween (${name}), 200 times: no spent-time record of an earlier period, and no more placements reachable after GC than with the drop off`, async () => {
      const off = await switched({ drop: false }, () => cycles(make, advance));
      const on = await cycles(make, advance);
      expect(on.old).toBe(0);
      expect(on.alive).toBeLessThanOrEqual(off.alive);
    });

  /**
   * Opus's reset-retain probe (let-go spec review, round 2) found one
   * placement of the period before the last reset reachable after GC. The
   * probe held it: its `Playback` was a block-scoped local of the async
   * test, and V8 keeps such a local in the suspended frame across `await`s,
   * so the last one placed stayed reachable through `Playback.placement`.
   * Placing in a sync helper keeps the handle out of the async frame.
   */
  function place(player: Player): WeakRef<Placement> {
    return new WeakRef(
      player.play(
        fromTo({ x: 0 }, { x: 0 }, { x: 1, duration: 1e7, fill: 'none' })
      ).placement
    );
  }

  for (const n of [1, 50])
    test(`a reset during a long let-go tween, then frames, ${n} time(s): no placement of an earlier period reachable after GC (Opus's reset-retain probe)`, async () => {
      const clock = new FakeClock();
      const player = createPlayer({ clock });
      const refs: WeakRef<Placement>[] = [];
      let t = 0;
      for (let i = 0; i < n; i++) {
        refs.push(place(player));
        clock.moveTo((t += 10));
        clock.tick(t);
        player.reset();
        for (let k = 0; k < 19; k++) {
          clock.moveTo((t += 20));
          clock.tick(t);
        }
      }
      await collect();
      expect(refs.filter((w) => w.deref() !== undefined).length).toBe(0);
      player.dispose();
    });
});

describe('a reset drops the periods before it, dormant targets included (§5.5 rule 4, §5.7, §6 item 20)', () => {
  /**
   * `n` cycles, as a lower third whose render makes its row again: a play
   * binding a row, a frame, the row out of the page and a write that finds
   * it detached (dormant), then the reset of the stop. Returns how many rows
   * are reachable after GC, and how often a play and a render after the
   * cycles read `isConnected` on a row of an earlier period.
   */
  async function cycles(n: number) {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const keep = document.createElement('i');
    document.body.append(keep);
    const refs: WeakRef<object>[] = [];
    let visits = 0;
    const get = Object.getOwnPropertyDescriptor(
      Node.prototype,
      'isConnected'
    )!.get!;
    let t = 0;
    for (let i = 0; i < n; i++) {
      const row = document.createElement('b');
      document.body.append(row);
      Object.defineProperty(row, 'isConnected', {
        get() {
          visits++;
          return get.call(this);
        },
      });
      refs.push(new WeakRef(row));
      player.play(
        fromTo([row, keep], { opacity: 0 }, { opacity: 1, duration: 1000 })
      );
      clock.moveTo((t += 10));
      clock.tick(t);
      player.update(() => row.remove());
      clock.moveTo((t += 10));
      clock.tick(t);
      player.reset();
    }
    visits = 0;
    clock.moveTo((t += 10));
    player.play(fromTo(keep, { opacity: 1 }, { opacity: 0.5, duration: 100 }));
    player.update(() => {});
    const later = visits;
    await collect();
    const alive = refs.filter((w) => w.deref() !== undefined).length;
    const held = player.core.periods.length;
    player.dispose();
    keep.remove();
    return { alive, later, held };
  }

  for (const n of [8, 512])
    test(`${n} resets after a dormant row each: no row of an earlier period reachable after GC, and a play and a render after them visit none (a cost flat in the resets)`, async () => {
      const out = await cycles(n);
      expect(out.held).toBe(1);
      expect(out.alive).toBeLessThanOrEqual(1);
      expect(out.later).toBe(0);
    }, 60_000);
});

describe('spent placements: live equals export, fuzzed (§5.7, §6 item 20)', () => {
  test('random runs that mostly let go: every painted frame is what export draws, and the runs drop placements', () => {
    const r = rng(20261115);
    let spent = 0;
    for (let n = 0; n < 500; n++) {
      const seed = Math.floor(r() * 1e9);
      const run = letGoRun(seed);
      spent += run.spent;
      for (const order of ['forward', 'shuffled'] as const) {
        const { expected, actual } = exportFrames(
          run.run,
          run.load,
          run.targets,
          order
        );
        if (JSON.stringify(actual) !== JSON.stringify(expected))
          throw new Error(`seed ${seed} ${order}`);
      }
    }
    expect(spent).toBeGreaterThan(1000);
  }, 120_000);
});

describe('a frame at rest (issue 1, item 183)', () => {
  /**
   * A player with tweens finished on 80 plain objects and 4 elements, and
   * the channels the frame writes sample and the targets they write.
   */
  function resting() {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    // The objects the writes assign to.
    const assigned: object[] = [];
    const objs = Array.from(
      { length: 80 },
      () =>
        new Proxy(
          { x: 0, y: 0 },
          {
            set(o, k, v, proxy) {
              assigned.push(proxy);
              return Reflect.set(o, k, v);
            },
          }
        )
    );
    const els = Array.from({ length: 4 }, () => {
      const el = document.createElement('div');
      el.style.opacity = '1';
      document.body.append(el);
      return el;
    });
    for (const o of objs) player.play(to(o, { x: 100, y: 50, duration: 200 }));
    for (const el of els)
      player.play(to(el, { x: 100, opacity: 0.5, duration: 200 }));
    const core = player.core;
    const sampled: object[] = [];
    const composite = core.evaluator.composite.bind(core.evaluator);
    core.evaluator.composite = (chan, T, before) => {
      sampled.push(chan.target);
      return composite(chan, T, before);
    };
    const written: number[] = [];
    const write = core.writer.write.bind(core.writer);
    core.writer.write = (desired, only) => {
      written.push(desired.size);
      write(desired, only);
    };
    let t = 0;
    const frame = (k = 1) => {
      for (let i = 0; i < k; i++) {
        t += 16;
        clock.advance(t);
        clock.tick(t);
      }
    };
    const clear = () => {
      sampled.length = 0;
      written.length = 0;
      assigned.length = 0;
    };
    return { player, objs, els, frame, sampled, written, assigned, clear };
  }

  test('once every tween has ended, a frame samples no channel and writes no target', () => {
    const { objs, els, frame, sampled, written, clear } = resting();
    frame(20);
    clear();
    frame(30);
    expect(sampled).toEqual([]);
    expect(written).toEqual([]);
    expect(objs[7]).toEqual({ x: 100, y: 50 });
    expect(els[2]!.style.opacity).toBe('0.5');
  });

  test('resting frames reuse the sample map (item 189)', () => {
    const { player, frame } = resting();
    frame(20);
    const first = player.core.period.byChan.keys().next().value!;
    const set = vi.spyOn(Map.prototype, 'set');
    try {
      frame(3);
      const samples = set.mock.contexts.filter(
        (_, i) => set.mock.calls[i]![0] === first
      );
      expect(samples).toHaveLength(3);
      expect(new Set(samples).size).toBe(1);
    } finally {
      set.mockRestore();
    }
  });

  test('one tween played among them: the frames sample and write only its target, and at its end none again', () => {
    const { player, objs, frame, sampled, written, assigned, clear } =
      resting();
    frame(20);
    player.play(to(objs[3]!, { x: 0, duration: 100 }));
    // The frame after a command samples every channel once.
    frame(1);
    clear();
    frame(3);
    expect(new Set(sampled)).toEqual(new Set([objs[3]]));
    // The writer is given every target, the others from the values they
    // hold, and assigns only to the one that plays.
    expect(written).toEqual([84, 84, 84]);
    expect(new Set(assigned)).toEqual(new Set([objs[3]]));
    frame(10);
    clear();
    frame(5);
    expect(sampled).toEqual([]);
    expect(written).toEqual([]);
    expect(objs[3]).toEqual({ x: 0, y: 50 });
  });

  test('an invalidate or an outside edit: the next frame writes the target again, from the values it holds', () => {
    const { player, els, frame, sampled, written, clear } = resting();
    frame(20);
    els[1]!.style.opacity = '0.9';
    frame(2);
    expect(els[1]!.style.opacity).toBe('0.9');
    expect(player.check().map((v) => v.channel)).toEqual(['opacity']);
    clear();
    player.invalidate(els[1]!);
    frame(1);
    expect(els[1]!.style.opacity).toBe('0.5');
    expect(sampled).toEqual([]);
    expect(written).toEqual([84]);
    expect(player.check()).toEqual([]);
  });
});
