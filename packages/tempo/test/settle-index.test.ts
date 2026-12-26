import { describe, expect, test } from 'vitest';
import { createPlayer, marker, seq, to, type Playback } from '../src/index.ts';
import { settleIndexSwitch } from '../src/player.ts';
import type { Writer } from '../src/writer.ts';
import { cpuMs } from './support/cpu-clock.ts';
import { FakeClock } from './support/fake-clock.ts';
import { genAnim, genTween, int, pick, world } from './support/gen.ts';
import { rng } from './support/helpers.ts';
import { snapshot } from './support/live.ts';

// Issue 1, item 197: a write settles the playbacks that ended from a heap
// by natural end, not by looking at every running playback, so n plays
// before the player's first frame no longer take about n²/2 looks. With
// the heap and without it (`settleIndexSwitch`) a player gives the same
// events in the same order, the same page, record and check().
// `LETGO_N` scales the fuzz.

const N = Number(process.env.LETGO_N ?? 300);

const lin = { ease: 'linear' } as const;

/** Runs `fn` with the heap on or off. */
async function heaped<T>(on: boolean, fn: () => Promise<T>): Promise<T> {
  const saved = settleIndexSwitch.on;
  settleIndexSwitch.on = on;
  try {
    return await fn();
  } finally {
    settleIndexSwitch.on = saved;
  }
}

function recordOf(writer: Writer, ids: Map<object, string>): string {
  const snap = writer.snapshot();
  writer.dropSnapshot();
  const out: string[] = [];
  for (const [t, m] of snap.record)
    for (const [k, w] of m)
      out.push(
        `${ids.get(t) ?? '?'}.${k}=${typeof w.value === 'symbol' ? 'removed' : String(w.value)}`
      );
  return out.sort().join(' ');
}

/** Lets the queued deliveries and the `.then`s on them run. */
async function flush(): Promise<void> {
  for (let i = 0; i < 4; i++) await Promise.resolve();
}

/**
 * Plays, finishes, cancels, releases and resets, in and out of the frame
 * window, `after` callbacks on playbacks and times, timers run between
 * frames: every settlement, marker, frame event and callback, in the order
 * they come, and each frame's page, record and check().
 */
async function playerRun(seed: number): Promise<string[]> {
  const r = rng(seed);
  const w = world();
  const ids = new Map<object, string>([
    [w.A, 'A'],
    [w.B, 'B'],
  ]);
  const clock = new FakeClock();
  const player = createPlayer({ clock });
  const out: string[] = [];
  player.on('marker', (m) => out.push(`marker ${m.name} ${m.time}`));
  player.on('frame', (f) => out.push(`frame ${f.time}`));
  player.on('error', (e) => out.push(`error ${String(e)}`));
  player.on('warning', (m) => out.push(`warning ${m}`));
  const played: Playback[] = [];
  const attempt = (fn: () => void) => {
    try {
      fn();
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (!code) throw e;
      out.push(`throws ${code}: ${(e as Error).message}`);
    }
  };
  const play = () =>
    attempt(() => {
      const i = played.length;
      const u = r();
      const target = pick(r, [w.A, w.B]);
      const prop = pick(r, ['x', 'y'] as const);
      const anim =
        u < 0.3
          ? genAnim(r, w, 2)
          : u < 0.5
            ? genTween(r, w)
            : to(target, {
                [prop]: int(r, -50, 50),
                duration: pick(r, [0, 0, 5, 16, 40, 200]),
                ...lin,
              });
      const pb = player.play(anim);
      played.push(pb);
      out.push(`play ${i} ${pb.state} ${pb.at}..${pb.end}`);
      void pb.finished.then(({ outcome }) =>
        out.push(`settled ${i} ${outcome}`)
      );
    });
  const command = () => {
    const u = r();
    if (u < 0.55 || played.length === 0) play();
    else if (u < 0.85) {
      const i = int(r, 0, played.length - 1);
      const kind = pick(r, ['finish', 'cancel', 'release'] as const);
      attempt(() => played[i]![kind]());
      out.push(`${kind} ${i}`);
    } else if (u < 0.92) {
      const i = int(r, 0, played.length - 1);
      const on = r() < 0.7 ? played[i]! : clock.t + pick(r, [0, 10, 30]);
      attempt(() => {
        const p = player.after(on, (t) => {
          out.push(`after ${i} at ${t}`);
          if (r() < 0.3) play();
          return t;
        });
        void p.then(
          (v) => out.push(`after ${i} resolved ${String(v)}`),
          (e) => out.push(`after ${i} rejected ${String(e)}`)
        );
      });
    } else if (u < 0.93) {
      attempt(() => player.reset());
      out.push('reset');
    } else if (u < 0.95) {
      burst();
    } else {
      // Sometimes the clock first moves past several ends with no timer
      // run, as a busy event loop does: the write settles them all.
      if (r() < 0.5) clock.moveTo(clock.t + pick(r, [30, 120, 250]));
      attempt(() => player.write());
      out.push(`write ${clock.t}`);
    }
  };
  // A burst of plays, most of them cancelled at once, so the heap's left
  // entries pass half of it and are filtered out.
  const burst = () =>
    attempt(() => {
      const first = played.length;
      for (let k = int(r, 34, 45); k > 0; k--) {
        const i = played.length;
        const pb = player.play(
          to(pick(r, [w.A, w.B]), {
            [pick(r, ['x', 'y'] as const)]: int(r, -50, 50),
            duration: pick(r, [60, 200, 1000]),
            ...lin,
          })
        );
        played.push(pb);
        void pb.finished.then(({ outcome }) =>
          out.push(`settled ${i} ${outcome}`)
        );
      }
      out.push(`burst ${first}..${played.length - 1}`);
      for (let i = first; i < played.length; i++)
        if (r() < 0.85) played[i]!.cancel();
    });
  let t = 0;
  const frames = int(r, 20, 70);
  // Sometimes many plays before the first frame.
  if (r() < 0.5) for (let i = int(r, 0, 30); i > 0; i--) command();
  await flush();
  for (let f = 0; f < frames; f++) {
    for (let k = int(r, 0, 4); k > 0; k--) command();
    await flush();
    t = Math.max(t, clock.t) + pick(r, [4, 16, 16, 33]);
    if (r() < 0.2) {
      // The clock moves past several ends with no timer run, as a busy
      // event loop does: the frame settles them all.
      t += pick(r, [60, 150]);
      clock.moveTo(t);
    } else {
      if (r() < 0.3) {
        // A timer due between frames.
        clock.advance(t - int(r, 1, 3));
        await flush();
      }
      clock.advance(t);
    }
    clock.frameOnly(t);
    // Commands in the frame window.
    for (let k = r() < 0.4 ? int(r, 1, 3) : 0; k > 0; k--) command();
    clock.paint();
    await flush();
    out.push(
      `${t} ${snapshot([w.A, w.B])} ${recordOf(player.core.writer, ids)} ${JSON.stringify(player.check().map((v) => v.channel))} ${player.core.entries.length} ${played.map((pb) => pb.state[0]).join('')}`
    );
  }
  player.dispose();
  await flush();
  out.push(snapshot([w.A, w.B]));
  return out;
}

describe('settling the ended playbacks from a heap gives what looking at every running one gives (item 197)', () => {
  test('random runs of plays, finishes, cancels, releases, resets, afters and frames, with commands in the frame window: the same events, page, record and check()', async () => {
    const r = rng(19720261211);
    let settled = 0;
    let bursts = 0;
    for (let n = 0; n < N; n++) {
      const seed = Math.floor(r() * 1e9);
      const on = await heaped(true, () => playerRun(seed));
      const off = await heaped(false, () => playerRun(seed));
      expect(on, `seed ${seed}`).toEqual(off);
      settled += on.filter((s) => s.endsWith(' ended')).length;
      bursts += on.filter((s) => s.startsWith('burst ')).length;
    }
    expect(settled).toBeGreaterThan(5 * N);
    expect(bursts).toBeGreaterThan(N / 2);
  }, 120_000);
});

/** A fake clock that runs a hook once, the next time it is called. */
class HookClock extends FakeClock {
  hook: { on: 'cancel timer' | 'now'; run: () => void } | null = null;

  #fire(on: 'cancel timer' | 'now'): void {
    const hook = this.hook;
    if (hook?.on !== on) return;
    this.hook = null;
    hook.run();
  }

  override now(): number {
    this.#fire('now');
    return super.now();
  }

  override timeout(at: number, cb: () => void): () => void {
    const cancel = super.timeout(at, cb);
    return () => {
      cancel();
      this.#fire('cancel timer');
    };
  }
}

const HOOKS = [
  'cancel timer',
  'now',
  'draw',
  'marker',
  'frame',
  'finished',
  'after on a playback',
  'after at a time',
] as const;
const ACTIONS = [
  'reset',
  'play of no duration',
  'play',
  'finish',
  'cancel',
  'release',
  'write',
  'dispose',
] as const;

/**
 * At 0 A plays for 100 and B for 50; at 30 C plays for 40 (to 70) and D,
 * with markers, for 50 (to 80). The clock moves to 200 with no timer run,
 * and a write() or a frame there settles all four. The first time user
 * code runs after that (`hook`), it runs `action`.
 */
async function reentrant(
  hook: (typeof HOOKS)[number],
  action: (typeof ACTIONS)[number],
  by: 'write' | 'frame'
): Promise<string[]> {
  const clock = new HookClock();
  let armed = false;
  const fire = () => {
    if (!armed) return;
    armed = false;
    run();
  };
  const player = createPlayer({
    clock,
    draw: () => {
      if (hook === 'draw') fire();
    },
  });
  const box = { x: 0, y: 0 };
  const out: string[] = [];
  player.on('marker', (m) => {
    out.push(`marker ${m.name} ${m.time}`);
    if (hook === 'marker') fire();
  });
  player.on('frame', (f) => {
    out.push(`frame ${f.time}`);
    if (hook === 'frame') fire();
  });
  player.on('error', (e) => out.push(`error ${String(e)}`));
  player.on('warning', (m) => out.push(`warning ${m}`));
  const played: Playback[] = [];
  const play = (name: string, anim: Parameters<typeof player.play>[0]) => {
    const pb = player.play(anim);
    played.push(pb);
    out.push(`play ${name} ${pb.at}..${pb.end}`);
    void pb.finished.then(({ outcome }) => {
      out.push(`${name} ${outcome}`);
      if (hook === 'finished') fire();
    });
    return pb;
  };
  const attempt = (what: string, fn: () => void) => {
    try {
      fn();
      out.push(what);
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (!code) throw e;
      out.push(`${what} throws ${code}`);
    }
  };
  const run = () => {
    const c = played[2]!;
    if (action === 'reset') attempt('reset', () => player.reset());
    else if (action === 'play of no duration')
      attempt('play E', () => play('E', to(box, { y: 2, duration: 0 })));
    else if (action === 'play')
      attempt('play E', () => play('E', to(box, { y: 3, duration: 30 })));
    else if (action === 'write') attempt('write', () => player.write());
    else if (action === 'dispose') attempt('dispose', () => player.dispose());
    else attempt(`${action} C`, () => c[action]());
  };
  play('A', to(box, { x: 1, duration: 100, ...lin }));
  play('B', to(box, { y: 1, duration: 50, ...lin }));
  clock.moveTo(30);
  play('C', to(box, { x: 2, duration: 40, ...lin }));
  play('D', seq(marker('d0'), to(box, { y: 4, duration: 50 }), marker('d1')));
  if (hook === 'after on a playback')
    void player.after(played[1]!, () => fire());
  if (hook === 'after at a time') void player.after(60, () => fire());
  await flush();
  armed = true;
  if (hook === 'cancel timer' || hook === 'now')
    clock.hook = { on: hook, run: fire };
  clock.moveTo(200);
  if (by === 'write') attempt('write at 200', () => player.write());
  else clock.tick(200);
  out.push(`states ${played.map((pb) => pb.state).join(' ')}`);
  await flush();
  out.push(`after ${snapshot([box])} ${armed ? 'not run' : 'ran'}`);
  clock.hook = null;
  if (!armed) player.dispose();
  await flush();
  return out;
}

describe('user code run while the ended playbacks settle sees what it saw before (item 197)', () => {
  // A playback's settlement calls the clock's timer cancellation at once,
  // so a command from it runs while the others that ended are settling.
  test('a reset from the first timer cancellation: both playbacks end, as before', async () => {
    for (const on of [true, false]) {
      const out = await heaped(on, async () => {
        const clock = new HookClock();
        const player = createPlayer({ clock });
        const box = { x: 0 };
        const log: string[] = [];
        const a = player.play(to(box, { x: 1, duration: 100 }));
        const b = player.play(to(box, { x: 2, duration: 50 }));
        void a.finished.then(({ outcome }) => log.push(`A ${outcome}`));
        void b.finished.then(({ outcome }) => log.push(`B ${outcome}`));
        clock.hook = { on: 'cancel timer', run: () => player.reset() };
        clock.moveTo(100);
        player.write();
        await flush();
        player.dispose();
        return log;
      });
      expect(out, `heap ${on ? 'on' : 'off'}`).toEqual(['B ended', 'A ended']);
    }
  });

  test('a clock whose timer cancellation first runs the timers already due: the last playback to end writes and draws once, as before', async () => {
    // The Clock contract lets a cancel run the timers already due first; the
    // playback's end timer then runs while it settles, and must not find it
    // still due.
    class CatchUp extends FakeClock {
      armed = false;
      override timeout(at: number, cb: () => void): () => void {
        const c = super.timeout(at, cb);
        return () => {
          if (this.armed) {
            this.armed = false;
            this.advance(this.t);
          }
          c();
        };
      }
    }
    for (const frame of [false, true]) {
      const runs: string[][] = [];
      for (const on of [true, false]) {
        runs.push(
          await heaped(on, async () => {
            const clock = new CatchUp();
            const log: string[] = [];
            let draws = 0;
            const player = createPlayer({
              clock,
              draw: () => {
                draws++;
              },
            });
            player.on('marker', (m) => log.push(`marker ${m.name} ${m.time}`));
            player.on('frame', (f) => log.push(`frame ${f.time}`));
            const box = { x: 0 };
            const a = player.play(
              seq(marker('m0'), to(box, { x: 1, duration: 100 }), marker('m1'))
            );
            void a.finished.then(({ outcome }) => log.push(`A ${outcome}`));
            await flush();
            draws = 0;
            clock.moveTo(100);
            clock.armed = true;
            if (frame) clock.tick(100);
            else player.write();
            await flush();
            log.push(`draws ${draws}`);
            player.dispose();
            return log;
          })
        );
      }
      expect(runs[0], frame ? 'a frame' : 'a write').toEqual(runs[1]);
      if (!frame) expect(runs[1]!.at(-1)).toBe('draws 1');
    }
  });

  test('a timer cancellation that runs the due timers while another playback keeps running: one draw, as before', async () => {
    const runs: string[][] = [];
    for (const on of [true, false]) {
      runs.push(
        await heaped(on, async () => {
          const clock = new FakeClock();
          const timeout = clock.timeout.bind(clock);
          let onCancel: (() => void) | undefined;
          clock.timeout = (at, cb) => {
            const cancel = timeout(at, cb);
            return () => {
              const fn = onCancel;
              onCancel = undefined;
              fn?.();
              cancel();
            };
          };
          const out: string[] = [];
          const player = createPlayer({
            clock,
            draw: (t) => out.push(`draw ${t}`),
          });
          const a = player.play(to({ x: 0 }, { x: 1, duration: 100 }));
          player.play(to({ y: 0 }, { y: 1, duration: 1000 }));
          out.length = 0;
          onCancel = () => {
            out.push(`cancel ${a.state}`);
            clock.advance(100);
          };
          clock.moveTo(100);
          player.write();
          player.dispose();
          await flush();
          return out;
        })
      );
    }
    expect(runs[0]).toEqual(runs[1]);
    expect(runs[1]).toEqual(['cancel ended', 'draw 100']);
  });

  for (const cmd of ['cancel', 'finish', 'reset'] as const) {
    test(`a reset to an earlier time from the timer cancellation of a playback settling in ${cmd}'s own settle: it still sees that playback, as before`, async () => {
      const runs: string[][] = [];
      for (const on of [true, false]) {
        runs.push(
          await heaped(on, async () => {
            const clock = new FakeClock();
            const timeout = clock.timeout.bind(clock);
            let hook: (() => void) | null = null;
            clock.timeout = (at, cb) => {
              const cancel = timeout(at, cb);
              return () => {
                const h = hook;
                hook = null;
                h?.();
                cancel();
              };
            };
            const out: string[] = [];
            const player = createPlayer({
              clock,
              draw: (t) => out.push(`draw ${t}`),
            });
            const a = player.play(to({ x: 0 }, { x: 1, duration: 100 }));
            const b = player.play(to({ y: 0 }, { y: 1, duration: 1000 }));
            void a.finished.then(({ outcome }) => out.push(`A ${outcome}`));
            void b.finished.then(({ outcome }) => out.push(`B ${outcome}`));
            await flush();
            out.length = 0;
            clock.moveTo(150);
            hook = () => {
              out.push(`in cancel: A ${a.state}, A.end ${a.end}`);
              player.reset({ at: 50 });
              out.push(`after reset: A.end ${a.end}, B.end ${b.end}`);
            };
            try {
              if (cmd === 'cancel') b.cancel();
              else if (cmd === 'finish') b.finish();
              else player.reset();
            } catch (e) {
              out.push(`throws ${String(e)}`);
            }
            out.push(
              `A.end ${a.end}, B.end ${b.end}, A ${a.state}, B ${b.state}`
            );
            const after = player.after(a, (t) => `after A at ${t}`);
            clock.moveTo(400);
            player.write();
            out.push(String(await after));
            player.dispose();
            await flush();
            return out;
          })
        );
      }
      expect(runs[0]).toEqual(runs[1]);
    });
  }

  test("the due timers run from the first settling playback's cancellation, with another still due behind it: the same with the heap and without", async () => {
    class CatchUp extends FakeClock {
      armed = false;
      override timeout(at: number, cb: () => void): () => void {
        const c = super.timeout(at, cb);
        return () => {
          if (this.armed) {
            this.armed = false;
            this.advance(this.t);
          }
          c();
        };
      }
    }
    const runs: string[][] = [];
    for (const on of [true, false]) {
      runs.push(
        await heaped(on, async () => {
          const clock = new CatchUp();
          const log: string[] = [];
          const player = createPlayer({
            clock,
            draw: (t) => log.push(`draw ${t}`),
          });
          // A ends at 100, C at 120, B at 1000: at 150, A settles first and
          // its cancellation runs the due timers, with C due behind it.
          const a = player.play(to({ x: 0 }, { x: 1, duration: 100 }));
          const b = player.play(to({ y: 0 }, { y: 1, duration: 1000 }));
          const c = player.play(to({ z: 0 }, { z: 1, duration: 120 }));
          for (const [n, pb] of [
            ['A', a],
            ['B', b],
            ['C', c],
          ] as const)
            void pb.finished.then(({ outcome }) => log.push(`${n} ${outcome}`));
          await flush();
          log.length = 0;
          clock.moveTo(150);
          clock.armed = true;
          player.write();
          await flush();
          player.dispose();
          await flush();
          return log;
        })
      );
    }
    expect(runs[0]).toEqual(runs[1]);
    expect(runs[1]).toContain('C ended');
  });

  test('a play of no duration from the first timer cancellation: B, the play, then A settle, as before', async () => {
    for (const on of [true, false]) {
      const out = await heaped(on, async () => {
        const clock = new HookClock();
        const player = createPlayer({ clock });
        const box = { x: 0 };
        const log: string[] = [];
        const settled = (name: string, pb: Playback) =>
          void pb.finished.then(({ outcome }) =>
            log.push(`${name} ${outcome}`)
          );
        settled('A', player.play(to(box, { x: 1, duration: 100 })));
        settled('B', player.play(to(box, { x: 2, duration: 50 })));
        clock.hook = {
          on: 'cancel timer',
          run: () => settled('C', player.play(to(box, { x: 3, duration: 0 }))),
        };
        clock.moveTo(100);
        player.write();
        await flush();
        player.dispose();
        return log;
      });
      expect(out, `heap ${on ? 'on' : 'off'}`).toEqual([
        'B ended',
        'C ended',
        'A ended',
      ]);
    }
  });

  test('a command from each place user code runs in the write that settles several: the same with the heap and without', async () => {
    let ran = 0;
    for (const hook of HOOKS)
      for (const action of ACTIONS)
        for (const by of ['write', 'frame'] as const) {
          const on = await heaped(true, () => reentrant(hook, action, by));
          const off = await heaped(false, () => reentrant(hook, action, by));
          expect(on, `${hook}, ${action}, ${by}`).toEqual(off);
          if (on.some((s) => s.endsWith(' ran'))) ran++;
        }
    // Every hook runs in both cases but two: the frame event only with a
    // frame, and the clock's now() only with a write().
    expect(ran).toBe(ACTIONS.length * (2 * HOOKS.length - 2));
  });
});

describe('a write that settles playbacks with different ends settles them in play order (item 197)', () => {
  test('A at 0 for 100, B at 30 for 40, C at 30 for 70, one frame at 200: A, B, C', async () => {
    for (const on of [true, false]) {
      const log = await heaped(on, async () => {
        const clock = new FakeClock();
        const player = createPlayer({ clock });
        const box = { x: 0, y: 0, z: 0 };
        const log: string[] = [];
        const settled = (name: string, pb: Playback) =>
          void pb.finished.then(({ outcome }) =>
            log.push(`${name} ${outcome}`)
          );
        settled('A', player.play(to(box, { x: 1, duration: 100 })));
        clock.tick(0);
        clock.moveTo(30);
        settled('B', player.play(to(box, { y: 1, duration: 40 })));
        settled('C', player.play(to(box, { z: 1, duration: 70 })));
        clock.moveTo(200);
        clock.tick(200);
        await flush();
        player.dispose();
        return log;
      });
      expect(log, `heap ${on ? 'on' : 'off'}`).toEqual([
        'A ended',
        'B ended',
        'C ended',
      ]);
    }
  });
});

describe('the heap lets go of the entries of playbacks that left (item 197)', () => {
  test('one 50 ms play and 40 of 1000 ms, 34 of them cancelled: the short one still ends, and so do the 6 long ones', async () => {
    for (const on of [true, false]) {
      const log = await heaped(on, async () => {
        const clock = new FakeClock();
        const player = createPlayer({ clock });
        const boxes = Array.from({ length: 41 }, () => ({ x: 0 }));
        const log: string[] = [];
        const short = player.play(to(boxes[0]!, { x: 1, duration: 50 }));
        void short.finished.then(({ outcome }) => log.push(`short ${outcome}`));
        const long = boxes
          .slice(1)
          .map((b) => player.play(to(b, { x: 1, duration: 1000 })));
        for (const pb of long.slice(0, 34)) pb.cancel();
        // The 33rd left entry is over 32 and over half the heap: the left
        // ones are filtered out, and the 34th stays.
        if (on) expect(player.settleIndexSize).toBe(8);
        clock.tick(16);
        clock.moveTo(100);
        clock.tick(100);
        await flush();
        clock.moveTo(1000);
        clock.tick(1000);
        await flush();
        log.push(long.map((pb) => pb.state[0]).join(''));
        player.dispose();
        return log;
      });
      expect(log, `heap ${on ? 'on' : 'off'}`).toEqual([
        'short ended',
        'c'.repeat(34) + 'e'.repeat(6),
      ]);
    }
  });

  test('dispose empties the heap', () => {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const box = { x: 0 };
    for (let i = 0; i < 50; i++)
      player.play(to(box, { x: i, duration: 100 + i }));
    expect(player.settleIndexSize).toBe(50);
    player.dispose();
    expect(player.settleIndexSize).toBe(0);
  });

  test('many plays, each cancelled, with one long play running: the heap stays small', () => {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const box = { x: 0, y: 0 };
    player.play(to(box, { y: 1, duration: 1e9 }));
    let most = 0;
    for (let i = 0; i < 2000; i++) {
      player.play(to(box, { x: i, duration: 1000 })).cancel();
      most = Math.max(most, player.settleIndexSize);
      if (i % 100 === 99) clock.tick(clock.t + 16);
    }
    expect(most).toBeLessThanOrEqual(34);
    player.dispose();
    // 1.4 s on a loaded machine, and once over the default 5 s.
  }, 60_000);
});

/**
 * n plays before the first frame, every other one of no duration, so each
 * play's write settles one; then one frame. The looks the writes take to
 * settle what ended, or the CPU time of the plays.
 */
function playsBeforeFrame(n: number, work?: { n: number }): number {
  const clock = new FakeClock();
  const player = createPlayer({ clock });
  player.settleWork = work;
  const boxes = Array.from({ length: 20 }, () => ({ x: 0 }));
  const t0 = cpuMs();
  for (let i = 0; i < n; i++)
    player.play(
      to(boxes[i % 20]!, { x: i, duration: i % 2 ? 500 : 0, ...lin })
    );
  const ms = cpuMs() - t0;
  clock.tick(16);
  player.dispose();
  return ms;
}

describe('settling ended playbacks grows with the plays, not their square (item 197)', () => {
  // Looking at every running playback, the writes of n plays took about
  // n²/2 looks here: four times the plays, sixteen times the looks.
  test('plays before the first frame: about linear in looks', async () => {
    const looks = (n: number) => {
      const work = { n: 0 };
      playsBeforeFrame(n, work);
      return work.n;
    };
    const a = looks(200);
    const b = looks(800);
    expect(a).toBeGreaterThan(0);
    expect(b / a).toBeLessThan(5);
    const [c, d] = await heaped(false, async () => [looks(200), looks(800)]);
    expect(d / c).toBeGreaterThan(14);
  });

  // The least time of each count, for up to six rounds, until one passes:
  // on a loaded machine a run can be slowed far past its own time, even on
  // the CPU clock. Three runs of the short count to one of the long, since
  // a slow short run would hide a scan of every running playback. Sixteen
  // times the plays took 14 to 19 times as long with the heap and 70 to 95
  // without it, so the bound is about twice the one and half the other
  // (items 259 and 289).
  test('plays before the first frame: about linear in CPU time', () => {
    let short = Infinity;
    let long = Infinity;
    for (let round = 0; round < 6 && !(long / short < 40); round++) {
      for (let i = 0; i < 3; i++)
        short = Math.min(short, playsBeforeFrame(2000));
      long = Math.min(long, playsBeforeFrame(32_000));
    }
    expect(long / short).toBeLessThan(40);
  }, 300_000);
});
