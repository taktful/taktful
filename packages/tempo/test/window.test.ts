import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  createPlayer,
  defaultClock,
  fromTo,
  hold,
  marker,
  nextUp,
  quantize,
  seq,
  set,
  to,
  TempoError,
  type Clock,
  type Playback,
  type Player,
} from '../src/index.ts';
import { Core } from '../src/program.ts';
import { FakeClock } from './support/fake-clock.ts';
import { exportFrames, live } from './support/live.ts';

// §6.4: the frame window, `after`, the append floor and the command time.

const lin = { ease: 'linear' } as const;

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

function windowError(fn: () => unknown): void {
  let e: unknown;
  try {
    fn();
  } catch (x) {
    e = x;
  }
  expect(e).toBeInstanceOf(TempoError);
  expect((e as TempoError).code).toBe('window');
  expect((e as Error).message).toMatch(/outside\(\)/);
}

describe('deliveries come after the paint', () => {
  test("'frame', 'marker' and finished continuations wait for the window's end", async () => {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const log: string[] = [];
    player.on('frame', () => log.push('frame'));
    player.on('marker', (m) => log.push(`marker ${m.name}`));
    const pb = player.play(seq(hold(100), marker('m')));
    void pb.finished.then(() => log.push('finished'));
    clock.t = 150; // no timers: a frame reaches the end first
    clock.frameOnly();
    await flush();
    expect(log).toEqual([]);
    clock.paint();
    expect(log).toEqual(['marker m', 'frame']);
    await flush();
    expect(log).toEqual(['marker m', 'frame', 'finished']);
  });

  test('a command from a later rAF callback shows from the next frame', () => {
    const box = { x: 0 };
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    player.play(set(box, { x: 1 }));
    let issued = false;
    clock.frame(() => {
      if (!issued) {
        issued = true;
        player.play(set(box, { x: 5 }));
      }
    });
    clock.advance(16);
    clock.frameOnly();
    expect(box.x).toBe(1); // the painted frame stays
    clock.paint();
    clock.advance(32);
    clock.tick();
    expect(box.x).toBe(5);
  });

  test('update, a late after and a command reaching a pending after throw inside the window', () => {
    const box = { x: 0 };
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const pb = player.play(to(box, { x: 1, duration: 100 }));
    const ended = player.play(set(box, { x: 2 }));
    void player.after(pb, () => {});
    clock.advance(16);
    clock.frameOnly();
    windowError(() => player.update(() => {}));
    windowError(() => player.after(ended, () => {}));
    windowError(() => pb.finish());
    expect(pb.state).toBe('running');
    expect(player.write()).toBe(nextUp(16));
    clock.paint();
    expect(() => player.update(() => {})).not.toThrow();
  });

  test('the next frame callback ends the window: deliveries, outside functions, the drain, the frame', async () => {
    const box = { x: 0 };
    const clock = new FakeClock();
    const log: string[] = [];
    const player = createPlayer({ clock, draw: (t) => log.push(`draw ${t}`) });
    player.on('marker', (m) => log.push(`marker ${m.name}`));
    player.play(seq(hold(10), marker('m'), to(box, { x: 1, duration: 100 })));
    void player.after(25, (t) => log.push(`after ${t}`));
    clock.t = 16;
    clock.frameOnly(); // no paint, no afterFrame
    void player.outside(() => log.push('outside'));
    log.length = 0;
    clock.t = 33;
    clock.frameOnly();
    expect(log).toEqual([
      'marker m',
      'outside',
      'draw 25',
      'after 25',
      'draw 33',
    ]);
    await flush();
  });

  test('dispose inside the window delivers settlements and drops outside functions', async () => {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const pb = player.play(to({ x: 0 }, { x: 1, duration: 10 }));
    const markers: string[] = [];
    player.on('marker', (m) => markers.push(m.name));
    player.play(seq(hold(5), marker('late')));
    clock.t = 20;
    clock.frameOnly();
    const out = player.outside(() => 'ran');
    player.dispose();
    expect(await out).toBeUndefined();
    expect((await pb.finished).outcome).toBe('ended');
    expect(markers).toEqual([]);
  });

  test('dispose in a held marker handler stops the other held deliveries', async () => {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const log: string[] = [];
    player.on('marker', (m) => {
      log.push(`marker ${m.name}`);
      player.dispose();
    });
    player.on('frame', () => log.push('frame'));
    const pb = player.play(seq(hold(100), marker('a'), marker('b')));
    const long = player.play(to({ x: 0 }, { x: 1, duration: 1000 }));
    clock.moveTo(150);
    clock.frameOnly();
    const out = player.outside(() => log.push('outside'));
    clock.paint();
    expect(log).toEqual(['marker a']);
    expect(await out).toBeUndefined();
    expect((await pb.finished).outcome).toBe('ended');
    expect((await long.finished).outcome).toBe('cancelled');
  });

  test('a failed bind and a reset inside the window leave the painted frame', () => {
    const box = { x: 0 };
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    player.play(fromTo(box, { x: 0 }, { x: 100, duration: 100, ...lin }));
    clock.advance(50);
    clock.frameOnly();
    expect(box.x).toBe(50);
    expect(() => player.play(to(box, { nope: 1 }))).toThrow();
    expect(box.x).toBe(50);
    player.reset();
    expect(box.x).toBe(50);
    clock.paint();
    clock.advance(60);
    clock.tick();
    expect(box.x).toBe(0);
  });

  test('an end timer between the frame write and the window end runs its after after the window', () => {
    const box = { x: 0 };
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const log: string[] = [];
    player.on('frame', () => log.push('frame delivered'));
    const pb = player.play(to(box, { x: 1, duration: 100 }));
    void player.after(pb, () => {
      log.push('after');
      player.update(() => log.push('render'));
    });
    clock.t = 90;
    clock.frameOnly();
    clock.advance(100); // the end timer ends the window first
    expect(log).toEqual(['frame delivered', 'after', 'render']);
  });
});

describe('the window ends on every path', () => {
  let disarm = () => {};
  afterEach(() => {
    vi.unstubAllGlobals();
    disarm = () => {};
  });

  /** A target whose x setter throws once armed: the frame write throws. */
  function trap(): { x: number; armed: boolean } {
    let x = 0;
    return {
      armed: false,
      get x() {
        return x;
      },
      set x(v: number) {
        if (this.armed) throw new Error('setter');
        x = v;
      },
    };
  }

  const THROWS: [string, (clock: FakeClock) => Player][] = [
    [
      'a frame write that throws out of the frame callback',
      (clock) => {
        const box = trap();
        const player = createPlayer({ clock });
        player.play(to(box, { x: 1, duration: 100 }));
        box.armed = true;
        disarm = () => (box.armed = false);
        return player;
      },
    ],
    [
      "a 'frame' listener",
      (clock) => {
        const player = createPlayer({ clock });
        player.on('frame', () => {
          throw new Error('frame listener');
        });
        player.play(to({ x: 0 }, { x: 1, duration: 100 }));
        return player;
      },
    ],
    [
      "a 'marker' listener",
      (clock) => {
        const player = createPlayer({ clock });
        player.on('marker', () => {
          throw new Error('marker listener');
        });
        player.play(seq(hold(5), marker('m'), hold(100)));
        return player;
      },
    ],
    [
      'the host draw',
      (clock) => {
        const player = createPlayer({
          clock,
          draw: () => {
            throw new Error('draw');
          },
        });
        player.play(to({ x: 0 }, { x: 1, duration: 100 }));
        return player;
      },
    ],
    [
      'an after callback in the drain',
      (clock) => {
        const player = createPlayer({ clock });
        player.play(to({ x: 0 }, { x: 1, duration: 100 }));
        player
          .after(5, () => {
            throw new Error('after');
          })
          .catch(() => {});
        return player;
      },
    ],
    [
      'an outside function queued in the window',
      (clock) => {
        const player = createPlayer({ clock });
        player.play(to({ x: 0 }, { x: 1, duration: 100 }));
        player.on('frame', () => {});
        clock.frame(() => {
          player
            .outside(() => {
              throw new Error('outside');
            })
            .catch(() => {});
        });
        return player;
      },
    ],
  ];

  test.each(THROWS)(
    'a throw in %s: refused in the frame, update() runs after the paint',
    (_, make) => {
      vi.stubGlobal('reportError', () => {});
      const clock = new FakeClock();
      const player = make(clock);
      clock.t = 16;
      try {
        clock.frameOnly();
      } catch {
        // The frame write's throw goes out of the frame callback.
      }
      windowError(() => player.update(() => {}));
      disarm();
      clock.paint();
      expect(() => player.update(() => {})).not.toThrow();
      player.dispose();
    }
  );

  test('an afterFrame that throws is reported, and a task posted first ends the window', () => {
    const reported: unknown[] = [];
    vi.stubGlobal('reportError', (e: unknown) => reported.push(e));
    const posted: { cb: () => void; priority: string }[] = [];
    vi.stubGlobal('scheduler', {
      postTask(cb: () => void, o: { priority: string }) {
        posted.push({ cb, priority: o.priority });
        return Promise.resolve();
      },
    });
    const fake = new FakeClock();
    const clock: Clock = {
      now: () => fake.now(),
      frame: (cb) => fake.frame(cb),
      timeout: (at, cb) => fake.timeout(at, cb),
      afterFrame() {
        throw new Error('afterFrame');
      },
    };
    const player = createPlayer({ clock });
    player.play(to({ x: 0 }, { x: 1, duration: 100 }));
    fake.t = 16;
    fake.frameOnly();
    expect(reported.map((e) => (e as Error).message)).toEqual(['afterFrame']);
    windowError(() => player.update(() => {}));
    expect(posted.map((p) => p.priority)).toEqual(['user-blocking']);
    posted[0]!.cb();
    expect(() => player.update(() => {})).not.toThrow();
    player.dispose();
  });

  test('a clock without afterFrame ends the window in a user-blocking scheduler.postTask task', () => {
    const posted: { cb: () => void; priority: string }[] = [];
    vi.stubGlobal('scheduler', {
      postTask(cb: () => void, o: { priority: string }) {
        posted.push({ cb, priority: o.priority });
        return Promise.resolve();
      },
    });
    const fake = new FakeClock();
    const clock: Clock = {
      now: () => fake.now(),
      frame: (cb) => fake.frame(cb),
      timeout: (at, cb) => fake.timeout(at, cb),
    };
    const player = createPlayer({ clock });
    player.play(to({ x: 0 }, { x: 1, duration: 100 }));
    fake.t = 16;
    fake.frameOnly();
    windowError(() => player.update(() => {}));
    expect(posted.map((p) => p.priority)).toEqual(['user-blocking']);
    posted[0]!.cb();
    expect(() => player.update(() => {})).not.toThrow();
    player.dispose();
  });

  /** A stub MessageChannel: each posted message waits in `messages`. */
  function stubChannel(): (() => void)[] {
    const messages: (() => void)[] = [];
    vi.stubGlobal(
      'MessageChannel',
      class {
        port1 = { onmessage: null as (() => void) | null, close() {} };
        port2 = {
          postMessage: () => messages.push(() => this.port1.onmessage?.()),
        };
      }
    );
    return messages;
  }

  test("the default clock's afterFrame posts a user-blocking scheduler.postTask task where it exists", () => {
    const messages = stubChannel();
    const posted: { cb: () => void; priority: string }[] = [];
    vi.stubGlobal('scheduler', {
      postTask(cb: () => void, o: { priority: string }) {
        posted.push({ cb, priority: o.priority });
        return Promise.resolve();
      },
    });
    let ran = 0;
    defaultClock().afterFrame!(() => ran++);
    expect(posted.map((p) => p.priority)).toEqual(['user-blocking']);
    expect(messages).toHaveLength(0);
    expect(ran).toBe(0);
    posted[0]!.cb();
    expect(ran).toBe(1);
  });

  test("without scheduler.postTask, the default clock's afterFrame posts a MessageChannel message", () => {
    const messages = stubChannel();
    vi.stubGlobal('scheduler', undefined);
    let ran = 0;
    defaultClock().afterFrame!(() => ran++);
    expect(messages).toHaveLength(1);
    expect(ran).toBe(0);
    messages[0]!();
    expect(ran).toBe(1);
  });

  test('a scheduler.postTask that throws at the call falls back to the message, once', () => {
    const messages = stubChannel();
    vi.stubGlobal('scheduler', {
      postTask() {
        throw new Error('postTask');
      },
    });
    let ran = 0;
    defaultClock().afterFrame!(() => ran++);
    expect(messages).toHaveLength(1);
    messages[0]!();
    expect(ran).toBe(1);
  });

  test('a scheduler.postTask that rejects without running falls back to the message, once', async () => {
    const messages = stubChannel();
    const reported = vi.fn();
    vi.stubGlobal('reportError', reported);
    let late: (() => void) | undefined;
    vi.stubGlobal('scheduler', {
      postTask(cb: () => void) {
        late = cb;
        return Promise.reject(new Error('postTask'));
      },
    });
    let ran = 0;
    defaultClock().afterFrame!(() => ran++);
    expect(messages).toHaveLength(0);
    await Promise.resolve();
    await Promise.resolve();
    expect(messages).toHaveLength(1);
    messages[0]!();
    expect(ran).toBe(1);
    // A polyfill that runs the task after all: still once.
    late!();
    expect(ran).toBe(1);
    expect(reported).toHaveBeenCalled();
  });

  test('a scheduler.postTask that runs the task and then rejects posts no message and runs once', async () => {
    const messages = stubChannel();
    vi.stubGlobal('reportError', vi.fn());
    vi.stubGlobal('scheduler', {
      postTask(cb: () => void) {
        cb();
        cb();
        return Promise.reject(new Error('postTask'));
      },
    });
    let ran = 0;
    defaultClock().afterFrame!(() => ran++);
    await Promise.resolve();
    await Promise.resolve();
    expect(messages).toHaveLength(0);
    expect(ran).toBe(1);
  });

  test('a scheduler.postTask that runs the task and then throws runs it once', () => {
    const messages = stubChannel();
    vi.stubGlobal('scheduler', {
      postTask(cb: () => void) {
        cb();
        throw new Error('postTask');
      },
    });
    let ran = 0;
    defaultClock().afterFrame!(() => ran++);
    expect(ran).toBe(1);
    messages.forEach((m) => m());
    expect(ran).toBe(1);
  });
});

describe('after', () => {
  test('reached by a frame, by a command and by the timer', () => {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const times: string[] = [];
    const a = player.play(to({ x: 0 }, { x: 1, duration: 100 }));
    void player.after(a, (t) => times.push(`frame ${t}`));
    clock.t = 120;
    clock.tick();
    const b = player.play(to({ x: 0 }, { x: 1, duration: 50 }));
    void player.after(b, (t) => times.push(`command ${t}`));
    clock.t = 200;
    player.play(set({ x: 0 }, { x: 1 }));
    const c = player.play(to({ x: 0 }, { x: 1, duration: 30 }));
    void player.after(c, (t) => times.push(`timer ${t}`));
    clock.advance(1000);
    void player.after(1500, (t) => times.push(`time ${t}`));
    clock.advance(2000);
    expect(times).toEqual([
      'frame 100',
      `command ${nextUp(120) + 50}`,
      'timer 230',
      'time 1500',
    ]);
  });

  test('a zero-length playback chained inside after runs in the same drain', () => {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const log: number[] = [];
    const a = player.play(to({ x: 0 }, { x: 1, duration: 100 }));
    void player.after(a, () => {
      const z = player.play(set({ y: 0 }, { y: 1 }));
      void player.after(z, (t) => log.push(t));
    });
    clock.t = 300;
    clock.tick();
    expect(log).toEqual([100]);
  });

  test('a callback that resets another playback and then throws keeps what it appended', async () => {
    const box = { x: 0 };
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const a = player.play(to({ y: 0 }, { y: 1, duration: 100 }));
    const other = player.play(
      fromTo(box, { x: 0 }, { x: 100, duration: 1000, ...lin })
    );
    const done = player.after(a, () => {
      player.reset();
      throw new Error('refused');
    });
    clock.advance(500);
    await expect(done).rejects.toThrow('refused');
    expect((await other.finished).outcome).toBe('cancelled');
    clock.tick();
    expect(box.x).toBe(0);
  });

  test('a stalled frame reaching an end before its timer: the render runs in the drain and the frame shows the new placement', () => {
    const box = { x: 0 };
    const label = { text: '' };
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const take = player.play(
      fromTo(box, { x: 0 }, { x: 100, duration: 100, ...lin })
    );
    void player.after(take, (t) => {
      const { time } = player.update(
        () => (label.text = `rendered at ${t} with x=${box.x}`)
      );
      player.play(to(box, { x: 0, duration: 1000, ...lin }), { at: time });
    });
    clock.t = 600; // a stall; no timers run
    clock.tick();
    expect(label.text).toBe('rendered at 100 with x=100');
    expect(box.x).toBe(50);
  });

  test('an auto-out deadline: a supersede that finishes early does not bring the takeout forward', () => {
    const box = { x: 0 };
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    let token = 0;
    let takeoutAt: number | undefined;
    let running: Playback | null = null;
    const takeout = () => {
      takeoutAt = player.write();
      player.play(to(box, { x: 0, duration: 100 }));
    };
    const take = player.play(fromTo(box, { x: 0 }, { x: 100, duration: 500 }));
    running = take;
    let deadline = Infinity;
    const id = ++token;
    void player.after(take, (t) => {
      running = null;
      deadline = t + 1000;
      void player.after(deadline, () => {
        if (token === id && running === null) takeout();
      });
    });
    clock.advance(800);
    const update = player.play(to(box, { x: 50, duration: 600 }));
    running = update;
    void player.after(update, (t) => {
      running = null;
      if (t >= deadline && token === id) takeout();
    });
    clock.advance(1000);
    update.finish(); // superseded early, at 1000
    clock.advance(3000);
    expect(takeoutAt).toBe(1500);
  });

  test('a takeout whose cleanup is in after(takeout): no frame shows the reset early or late', () => {
    const el = document.createElement('div');
    el.style.opacity = '0.5';
    document.body.append(el);
    const run = live(() => [el]);
    const { clock, player } = run;
    player.play(fromTo(el, { opacity: 0 }, { opacity: 1, duration: 100 }));
    clock.advance(200);
    clock.tick();
    const out = player.play(to(el, { opacity: 0.2, duration: 100, ...lin }));
    void player.after(out, () => player.reset());
    for (const t of [250, 299, 300, 301, 350]) {
      clock.t = t;
      clock.tick();
    }
    const shown = run.frames.map(
      (f) => `${f.time} ${JSON.parse(f.state)[0].style.join(',')}`
    );
    expect(shown).toEqual([
      '200 opacity:1',
      '250 opacity:0.6',
      '299 opacity:0.208',
      '300 opacity:0.5',
      '301 opacity:0.5',
      '350 opacity:0.5',
    ]);
    const load = () => {
      el.removeAttribute('style');
      el.style.opacity = '0.5';
    };
    const { expected, actual } = exportFrames(run, load, () => [el]);
    expect(actual).toEqual(expected);
    el.remove();
  });
});

describe('the command time and the append floor', () => {
  test('on a clock that has not moved since the last frame', async () => {
    const box = { x: 0 };
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    clock.advance(100);
    clock.tick();
    const a = player.play(to(box, { x: 1, duration: 10 }));
    expect(a.at).toBe(nextUp(100));
    const { time } = player.update(() => {});
    const b = player.play(to(box, { x: 2, duration: 10 }), { at: time });
    expect(b.at).toBe(time);
    clock.advance(150);
    clock.tick();
    expect(await player.after(a, (t) => t)).toBe(nextUp(150));
  });

  test('an explicit at equal to the pinned time inside after on a quantized clock', async () => {
    const raw = new FakeClock();
    const clock = quantize(raw, { rate: [50, 1] });
    const player = createPlayer({ clock });
    const box = { x: 0 };
    raw.advance(20);
    const first = player.play(to(box, { x: 1, duration: 190, ...lin }));
    expect(first.end).toBe(210);
    raw.moveTo(200);
    raw.tick(200);
    const done = player.after(first, () => {
      const { time } = player.update(() => {});
      return player.play(to(box, { x: 2, duration: 100, ...lin }), {
        at: time,
      }).at;
    });
    raw.advance(210);
    expect(await done).toBe(210);
    // Outside after, an explicit at must still be after the last frame.
    raw.advance(240);
    raw.tick(240);
    expect(() =>
      player.play(to(box, { x: 3, duration: 10 }), { at: 240 })
    ).toThrow(TempoError);
  });

  test('a numeric after between a frame and the next grid time waits for its time (round 3, finding 2)', async () => {
    const raw = new FakeClock();
    const player = createPlayer({ clock: quantize(raw, { rate: [100, 1] }) });
    const box = { x: 0 };
    player.play(fromTo(box, { x: 0 }, { x: 100, duration: 100, ...lin }));
    raw.moveTo(10);
    raw.tick();
    let called: number | undefined;
    let seen: number | undefined;
    const done = player.after(15, (t) => {
      called = t;
      seen = box.x;
      return player.play(set(box, { x: -1 })).at;
    });
    expect(called).toBeUndefined();
    raw.advance(15);
    expect(called).toBe(15);
    expect(seen).toBe(15);
    expect(await done).toBe(15);
    player.dispose();
  });

  test('a numeric after registered in the frame window, after the frame, waits for its time (round 3, finding 2)', async () => {
    const raw = new FakeClock();
    const player = createPlayer({ clock: quantize(raw, { rate: [100, 1] }) });
    raw.moveTo(10);
    let done: Promise<number | undefined> | undefined;
    let called: number | undefined;
    raw.frame(() => {
      done ??= player.after(15, (t) => (called = t));
    });
    raw.tick();
    expect(called).toBeUndefined();
    raw.advance(15);
    expect(await done).toBe(15);
    // At or before the frame's time, it runs late, at the command time.
    expect(await player.after(10, (t) => t)).toBe(20);
    player.dispose();
  });

  test('a timer write on a quantized clock with frames stopped, then a command', () => {
    const raw = new FakeClock();
    const clock = quantize(raw, { rate: [50, 1] });
    const player = createPlayer({ clock });
    raw.advance(20);
    raw.tick();
    const pb = player.play(to({ x: 0 }, { x: 1, duration: 50 }));
    expect(pb.at).toBe(40); // the next frame's time
    raw.advance(95); // the end timer writes at 90; frames are stopped
    const next = player.play(to({ x: 0 }, { x: 1, duration: 50 }));
    expect(next.at).toBe(90);
  });

  test('a placement whose bind fails after its preliminary write, then an explicit at below that write', () => {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    clock.advance(100);
    expect(() => player.play(to({ x: 0 }, { nope: 1 }))).toThrow();
    expect(() => player.play(to({ x: 0 }, { x: 1 }), { at: 99 })).toThrow(
      /not allowed/
    );
    expect(() =>
      player.play(to({ x: 0 }, { x: 1 }), { at: 100 })
    ).not.toThrow();
  });

  test('frames never go back: a frame stamped before the last write samples the latest written time', () => {
    const box = { x: 0 };
    const run = live(() => [box]);
    const { clock, player } = run;
    clock.advance(100);
    player.play(fromTo(box, { x: 0 }, { x: 100, duration: 1000, ...lin }));
    clock.tick(80);
    expect(run.frames[0]!.time).toBe(100);
  });
});

describe('draw (§5.7)', () => {
  test('a canvas drawn in draw shows the frame sample in the same paint, live and after program.write', () => {
    const dot = { x: 0 };
    const painted: string[] = [];
    const draw = (t: number) => painted.push(`${t}:${dot.x}`);
    const run = live(() => [dot], draw);
    const { clock, player } = run;
    player.play(fromTo(dot, { x: 0 }, { x: 100, duration: 100, ...lin }));
    clock.advance(30);
    clock.tick();
    clock.advance(70);
    clock.tick();
    expect(painted).toContain('30:30');
    expect(painted).toContain('70:70');
    const exported: string[] = [];
    const { expected, actual } = exportFrames(
      run,
      () => (dot.x = 0),
      () => [dot],
      'forward',
      (t) => exported.push(`${t}:${dot.x}`)
    );
    expect(actual).toEqual(expected);
    expect(exported).toContain('30:30');
    expect(exported).toContain('70:70');
  });

  test("draw errors on a player become 'error' events and frames go on", async () => {
    const clock = new FakeClock();
    const errors: unknown[] = [];
    let fail = true;
    const player = createPlayer({
      clock,
      draw: () => {
        if (fail) throw new Error('canvas');
      },
    });
    player.on('error', (e) => errors.push(e));
    player.play(to({ x: 0 }, { x: 1, duration: 100 }));
    await flush();
    fail = false;
    clock.advance(10);
    clock.tick();
    expect(errors.length).toBeGreaterThan(0);
  });
});

describe("the window's snapshot is taken at its first command (§5.7)", () => {
  afterEach(() => vi.restoreAllMocks());

  // A player resting with 80 tweens written: the record a snapshot copies.
  function resting() {
    const snap = vi.spyOn(Core.prototype, 'snapshot');
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const boxes = Array.from({ length: 80 }, () => ({ x: 0, y: 0 }));
    for (const box of boxes)
      player.play(to(box, { x: 1, y: 1, duration: 100 }));
    clock.advance(200);
    clock.tick();
    snap.mockClear();
    return { snap, clock, player, boxes };
  }

  test('a frame with no command in its window copies nothing, playing or not', () => {
    const { snap, clock, player } = resting();
    for (let t = 216; t < 400; t += 16) {
      clock.advance(t);
      clock.tick();
    }
    const box = { x: 0 };
    player.play(to(box, { x: 1, duration: 1000 }));
    for (let t = 416; t < 600; t += 16) {
      clock.advance(t);
      clock.tick();
    }
    expect(box.x).toBeGreaterThan(0);
    expect(snap).not.toHaveBeenCalled();
  });

  test('an after registered in the window, and one run by the frame, take none', async () => {
    const { snap, clock, player } = resting();
    const box = { x: 0 };
    void player.after(250, () => player.play(set(box, { x: 5 })));
    clock.advance(216);
    clock.frameOnly();
    void player.after(260, (t) => t);
    clock.paint();
    clock.moveTo(270); // no timers: the frame's drain runs both
    clock.tick();
    await flush();
    expect(box.x).toBe(5);
    expect(snap).not.toHaveBeenCalled();
  });

  test('the first command takes it; later commands in the window put that one back', () => {
    const { snap, clock, player, boxes } = resting();
    clock.advance(216);
    clock.frameOnly();
    expect(snap).not.toHaveBeenCalled();
    player.play(set(boxes[0]!, { x: 9 }));
    expect(snap).toHaveBeenCalledTimes(1);
    expect(boxes[0]!.x).toBe(1);
    player.play(set(boxes[1]!, { x: 9 }));
    expect(() => player.play(to(boxes[2]!, { nope: 1 }))).toThrow();
    player.reset();
    expect(snap).toHaveBeenCalledTimes(1);
    expect(boxes.every((b) => b.x === 1 && b.y === 1)).toBe(true);
    clock.paint();
    // The next window takes its own, at its first command.
    clock.advance(232);
    clock.frameOnly();
    player.play(set(boxes[0]!, { x: 3 }));
    expect(snap).toHaveBeenCalledTimes(2);
    clock.paint();
  });

  test('a dispose inside the window, before or after a command, takes none of its own', async () => {
    const { snap, clock, player, boxes } = resting();
    clock.advance(216);
    clock.frameOnly();
    player.dispose();
    expect(snap).not.toHaveBeenCalled();
    clock.paint();
    const second = resting();
    second.clock.advance(216);
    second.clock.frameOnly();
    second.player.play(set(second.boxes[0]!, { x: 9 }));
    second.player.dispose();
    expect(second.snap).toHaveBeenCalledTimes(1);
    expect(second.boxes[0]!.x).toBe(1);
    await flush();
  });

  // What a command in the window puts back: the painted frame, each target
  // and the writer's record as at the frame write, after one command or
  // several, one that throws among them.
  test('commands in the window put back the painted frame and its record, on the page', () => {
    document.body.innerHTML =
      '<div id="a"></div><div id="b" style="opacity: 0.5"></div><div id="c"></div>';
    const [a, b, c] = ['a', 'b', 'c'].map(
      (id) => document.getElementById(id) as HTMLElement
    );
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    player.play(fromTo(a!, { x: 0 }, { x: 100, duration: 100, ...lin }));
    clock.advance(50);
    clock.frameOnly();
    // Each declaration, and whether each style attribute is there.
    const painted = () => [
      a!.style.translate,
      b!.style.opacity,
      c!.style.opacity,
      [a, b, c].map((el) => el!.hasAttribute('style')).join(),
    ];
    const frame = painted();
    expect(frame).toEqual(['50px 0px', '0.5', '', 'true,true,false']);
    player.play(set(b!, { opacity: 1 }));
    expect(painted()).toEqual(frame);
    player.play(set(c!, { opacity: 0.2 }));
    expect(painted()).toEqual(frame);
    player.play(set(a!, { x: 999 }));
    expect(painted()).toEqual(frame);
    expect(() => player.play(to(c!, { nope: 1 }))).toThrow();
    expect(painted()).toEqual(frame);
    clock.paint();
    // The record is the frame's: the next frame writes what the commands
    // placed, each of them, over the painted values.
    clock.advance(60);
    clock.tick();
    expect(painted()).toEqual(['999px 0px', '1', '0.2', 'true,true,true']);
    // A reset in the next window: put back; the frame after shows the
    // baselines, the style attributes as they were.
    clock.advance(76);
    clock.frameOnly();
    const second = painted();
    player.reset();
    expect(painted()).toEqual(second);
    clock.paint();
    clock.advance(92);
    clock.tick();
    expect(painted()).toEqual(['', '0.5', '', 'false,true,false']);
  });
});
