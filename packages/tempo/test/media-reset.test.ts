import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  createPlayer,
  createProgram,
  drawTarget,
  drawVerdict,
  fromTo,
  repeat,
  set,
  type DrawTarget,
  type Player,
} from '../src/index.ts';
import { createMedia, mediaTime, type Media } from '../src/media.ts';
import { settleIndexSwitch } from '../src/player.ts';
import { FakeClock } from './support/fake-clock.ts';
import { FakeMedia, Frames, settle } from './support/fake-media.ts';

// A player's reset of a playing clip (§7's unbound turn, issue 1 item 213):
// the reset's draw carries `unbound`, and the turn ends in a stop at its last
// record's value, paused in the turn, at any distance.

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

const FPS = 25;
/** A frame's centre (s), where a seek to it lands. */
const at = (frame: number) => (frame + 0.5) / FPS;

interface Live {
  el: FakeMedia;
  media: Media;
  clock: FakeClock;
  player: Player;
  /** Display frames of 16 ms until `ms` more have passed. */
  run(ms: number): Promise<void>;
  /** `n` display frames, the last one's callbacks run and not painted. */
  intoWindow(n: number): Promise<void>;
}

async function live(
  o: {
    audible?: boolean;
    loop?: boolean;
    duration?: number;
    realTime?: boolean;
    baseline?: number;
  } = {}
): Promise<Live> {
  const el = new FakeMedia();
  el.muted = !o.audible;
  el.loop = o.loop ?? false;
  if (o.loop) el.nativeWrap = {};
  el.load({ duration: o.duration ?? 8 });
  await vi.advanceTimersByTimeAsync(0);
  const media = createMedia(el as unknown as HTMLMediaElement, {
    frameRate: FPS,
  });
  if (o.baseline !== undefined) media.time = o.baseline;
  const clock = new FakeClock();
  if (o.realTime === false) Object.assign(clock, { realTime: false });
  clock.t = Date.now();
  const player = createPlayer({ clock });
  const frame = async () => {
    await vi.advanceTimersByTimeAsync(16);
    el.checkWrap();
    clock.advance(Date.now());
    await settle();
  };
  const run = async (ms: number) => {
    for (let done = 0; done < ms; done += 16) {
      await frame();
      clock.tick(Date.now());
      await settle();
      frames.frame();
      await settle();
    }
  };
  const intoWindow = async (n: number) => {
    await run(16 * (n - 1));
    await frame();
    clock.frameOnly(Date.now());
  };
  // The initial seek (frame 0), done and taken off the log.
  await run(300);
  expect(el.seeks).toEqual([at(0)]);
  el.seeks.length = 0;
  return { el, media, clock, player, run, intoWindow };
}

function verdict(el: FakeMedia): Promise<unknown> {
  return (el as unknown as { [drawVerdict](): Promise<unknown> })[
    drawVerdict
  ]();
}

/** Whether a promise has settled, after the microtasks queued now. */
async function settled(p: Promise<unknown>): Promise<boolean> {
  let done = false;
  void p.then(() => (done = true));
  await settle();
  return done;
}

/** Runs frames until the promise settles (at most `ms`). */
async function until(l: Live, p: Promise<unknown>, ms = 1000): Promise<void> {
  for (let t = 0; t < ms && !(await settled(p)); t += 16) await l.run(16);
}

describe('a reset of a playing clip', () => {
  test('two frames in: paused in its turn, rests on the baseline frame, and its verdict is pending until that frame shows', async () => {
    const l = await live();
    l.player.play(mediaTime(l.media, { to: 4000 }));
    await l.run(32);
    expect(l.el.paused).toBe(false);
    const playing = verdict(l.el);
    l.player.reset();
    const v = verdict(l.el);
    // A capture in the reset's turn: the stop's seek's, not the play's.
    expect(v).not.toBe(playing);
    await settle();
    expect(l.el.paused).toBe(true);
    expect(await settled(v)).toBe(false);
    await until(l, v);
    expect(await v).toBe(undefined);
    expect(l.el.seeks).toEqual([at(0)]);
    expect(l.el.currentTime).toBe(at(0));
    await l.run(500);
    expect(l.el.paused).toBe(true);
    expect(l.el.plays).toBe(1);
    expect(l.el.seeks).toEqual([at(0)]);
    l.media.dispose();
  });

  test('on a loop clip within two frames of its start, modulo the loop: the same', async () => {
    const l = await live({ loop: true, duration: 2 });
    l.player.play(mediaTime(l.media, { to: 6000 }));
    // One lap and two frames: the timeline at about 2032, the clip at 32 ms.
    await l.run(2032);
    expect(l.el.wraps).toBe(1);
    expect(l.el.paused).toBe(false);
    l.player.reset();
    const v = verdict(l.el);
    await settle();
    expect(l.el.paused).toBe(true);
    expect(await settled(v)).toBe(false);
    await until(l, v);
    expect(await v).toBe(undefined);
    expect(l.el.seeks).toEqual([at(0)]);
    expect(l.el.currentTime).toBe(at(0));
    l.media.dispose();
  });

  test('a repeated play of the clip (two laps) reset two frames into its second lap: the same stop', async () => {
    const l = await live({ loop: true, duration: 2 });
    l.player.play(repeat(mediaTime(l.media, { to: 2000 }), { iterations: 2 }));
    await l.run(2048);
    expect(l.el.paused).toBe(false);
    l.player.reset();
    await settle();
    expect(l.el.paused).toBe(true);
    await l.run(500);
    expect(l.el.currentTime).toBe(at(0));
    l.media.dispose();
  });

  test('far into a play: one seek, to the baseline', async () => {
    const l = await live();
    l.player.play(mediaTime(l.media, { to: 4000 }));
    await l.run(1000);
    l.player.reset();
    await settle();
    expect(l.el.paused).toBe(true);
    await l.run(500);
    expect(l.el.seeks).toEqual([at(0)]);
    expect(l.el.paused).toBe(true);
    l.media.dispose();
  });

  test('a nonzero baseline, two frames off: rests on its frame', async () => {
    const l = await live({ baseline: 2000 });
    // 1968 at 496 ms: 32 ms short of the baseline.
    l.player.play(
      fromTo(
        l.media,
        { time: 1472 },
        { time: 5472, duration: 4000, ease: 'linear' }
      )
    );
    await l.run(496);
    expect(l.el.paused).toBe(false);
    l.el.seeks.length = 0;
    l.player.reset();
    expect(l.media.time).toBe(2000);
    await settle();
    expect(l.el.paused).toBe(true);
    await l.run(500);
    expect(l.el.seeks).toEqual([at(50)]);
    expect(l.el.currentTime).toBe(at(50));
    l.media.dispose();
  });

  test('a reset that leaves time unchanged, drawn by the put-back: paused in its turn', async () => {
    const l = await live({ baseline: 2000 });
    // The value reaches 2000, the baseline, 496 ms in.
    l.player.play(
      fromTo(
        l.media,
        { time: 1504 },
        { time: 5504, duration: 4000, ease: 'linear' }
      )
    );
    await l.run(496);
    expect(Math.abs(l.media.time - 2000)).toBeLessThan(1e-3);
    expect(l.el.paused).toBe(false);
    l.el.seeks.length = 0;
    l.player.reset();
    await settle();
    expect(l.el.paused).toBe(true);
    await l.run(500);
    expect(l.el.paused).toBe(true);
    expect(l.el.seeks.at(-1)).toBe(at(50));
    l.media.dispose();
  });

  test('a reset that leaves time unchanged, drawn by the extra draw (a released placement): paused in its turn', async () => {
    const l = await live({ baseline: 2000 });
    // 2000, the baseline, at 496 ms.
    const pb = l.player.play(
      fromTo(
        l.media,
        { time: 1504 },
        { time: 5504, duration: 4000, ease: 'linear' }
      )
    );
    await l.run(496);
    expect(l.el.paused).toBe(false);
    l.el.seeks.length = 0;
    // In one task: the release puts the baseline back (a bound record),
    // and the reset has nothing to put back.
    pb.release();
    l.player.reset();
    await settle();
    expect(l.el.paused).toBe(true);
    await l.run(500);
    expect(l.el.paused).toBe(true);
    expect(l.el.seeks).toEqual([at(50)]);
    expect(l.el.currentTime).toBe(at(50));
    l.media.dispose();
  });
});

describe('a reset and a command in the same task', () => {
  test('a reset, then a hold: paused, one seek, no play', async () => {
    const l = await live();
    l.player.play(mediaTime(l.media, { to: 4000 }));
    await l.run(48);
    l.player.reset();
    l.player.play(set(l.media, { time: 0 }));
    await settle();
    expect(l.el.paused).toBe(true);
    await l.run(500);
    expect(l.el.paused).toBe(true);
    expect(l.el.plays).toBe(1);
    expect(l.el.seeks).toEqual([at(0)]);
    l.media.dispose();
  });

  test('a reset, then a retake: paused in the turn, then the retake plays after the stop’s seek', async () => {
    const l = await live();
    l.player.play(mediaTime(l.media, { to: 4000 }));
    await l.run(48);
    l.player.reset();
    l.player.play(mediaTime(l.media, { to: 4000 }));
    await settle();
    expect(l.el.paused).toBe(true);
    await l.run(800);
    expect(l.el.paused).toBe(false);
    expect(l.el.plays).toBe(2);
    expect(l.el.seeks).toEqual([at(0)]);
    // Within the restart's cost (§8): behind by at most the stop's wait.
    const behind = l.media.time - l.el.currentTime * 1000;
    expect(behind).toBeGreaterThanOrEqual(0);
    expect(behind).toBeLessThan(200);
    l.media.dispose();
  });

  test('a reset, a hold, then a take two frames later: one play from the stop', async () => {
    const l = await live();
    l.player.play(mediaTime(l.media, { to: 4000 }));
    await l.run(48);
    l.player.reset();
    l.player.play(set(l.media, { time: 0 }));
    await settle();
    expect(l.el.paused).toBe(true);
    await l.run(32);
    expect(l.el.plays).toBe(1);
    l.player.play(mediaTime(l.media, { to: 4000 }));
    await l.run(800);
    expect(l.el.paused).toBe(false);
    expect(l.el.plays).toBe(2);
    expect(l.el.seeks).toEqual([at(0)]);
    l.media.dispose();
  });
});

describe('the old play', () => {
  test('a reset while its start still waits for a seek: the start is cancelled', async () => {
    const l = await live();
    l.el.seekMs = 300;
    // A jump to 3000, then 1× intervals: the play waits for the jump's seek.
    l.player.play(
      fromTo(
        l.media,
        { time: 3000 },
        { time: 7000, duration: 4000, ease: 'linear' }
      )
    );
    await l.run(48);
    expect(l.el.seeks).toEqual([at(75)]);
    expect(l.el.plays).toBe(0);
    l.player.reset();
    await settle();
    await l.run(1000);
    expect(l.el.plays).toBe(0);
    expect(l.el.paused).toBe(true);
    expect(l.el.seeks.at(-1)).toBe(at(0));
    expect(l.el.currentTime).toBe(at(0));
    l.media.dispose();
  });

  test('a play() refused after the reset’s stop is ignored: the retake plays, its verdict no failure', async () => {
    const l = await live({ audible: true });
    const real = l.el.play.bind(l.el);
    let first = true;
    let rejected = 0;
    l.el.play = () => {
      if (!first) return real();
      first = false;
      void real();
      return new Promise<void>((_, reject) =>
        setTimeout(() => {
          rejected++;
          reject(new DOMException('refused late', 'NotAllowedError'));
        }, 100)
      );
    };
    l.player.play(mediaTime(l.media, { to: 4000 }));
    await l.run(48);
    l.player.reset();
    l.player.play(mediaTime(l.media, { to: 4000 }));
    await settle();
    expect(l.el.paused).toBe(true);
    await l.run(800);
    expect(rejected).toBe(1);
    expect(l.el.paused).toBe(false);
    expect(l.media.failure).toBe(undefined);
    expect(await verdict(l.el)).toBe(undefined);
    l.media.dispose();
  });

  test('a captured verdict and a stale play promise: the play’s stays settled, the reset’s is new and pending', async () => {
    const l = await live();
    l.player.play(mediaTime(l.media, { to: 4000 }));
    await l.run(48);
    const playing = verdict(l.el);
    expect(await settled(playing)).toBe(true);
    l.player.reset();
    const v = verdict(l.el);
    expect(verdict(l.el)).toBe(v);
    expect(v).not.toBe(playing);
    expect(await settled(v)).toBe(false);
    expect(await playing).toBe(undefined);
    await until(l, v);
    expect(await v).toBe(undefined);
    expect(l.el.currentTime).toBe(at(0));
    l.media.dispose();
  });
});

describe('a reset in a frame window', () => {
  test('paused in the turn, verdict pending; the same promise after the next frame; one seek, to the baseline, settled on frame 0', async () => {
    const l = await live();
    l.player.play(mediaTime(l.media, { to: 4000 }));
    // Three frames: the painted frame is frame 1 (48 ms).
    await l.intoWindow(3);
    expect(l.media.time).toBeGreaterThanOrEqual(40);
    l.player.reset();
    // The put-back: every target shows the painted frame until the next.
    expect(l.media.time).toBeGreaterThanOrEqual(40);
    const v = verdict(l.el);
    await settle();
    expect(l.el.paused).toBe(true);
    expect(await settled(v)).toBe(false);
    // The window closes; the next frame writes the baseline.
    l.clock.paint();
    await settle();
    frames.frame();
    await settle();
    await l.run(16);
    expect(l.media.time).toBe(0);
    expect(verdict(l.el)).toBe(v);
    await until(l, v);
    expect(await v).toBe(undefined);
    expect(l.el.seeks).toEqual([at(0)]);
    expect(l.el.currentTime).toBe(at(0));
    l.media.dispose();
  });

  test('a slow clock: the painted frame’s seek is sent before the next frame; the capture settles on it, and the baseline’s follows', async () => {
    const l = await live();
    l.player.play(mediaTime(l.media, { to: 4000 }));
    await l.intoWindow(3);
    const painted = l.media.time;
    l.player.reset();
    const v = verdict(l.el);
    await settle();
    expect(l.el.paused).toBe(true);
    l.clock.paint();
    await settle();
    // The target gets its frames; the player's clock none.
    let shown: number | undefined;
    void v.then(() => (shown = l.el.currentTime));
    for (let i = 0; i < 14; i++) {
      await vi.advanceTimersByTimeAsync(16);
      frames.frame();
      await settle();
    }
    const paintedFrame = Math.floor((painted * FPS) / 1000);
    expect(paintedFrame).toBe(1);
    expect(l.el.seeks).toEqual([at(1)]);
    expect(await settled(v)).toBe(true);
    expect(shown).toBe(at(1));
    // The next frame writes the baseline: a seek of its own.
    await l.run(16);
    const next = verdict(l.el);
    expect(next).not.toBe(v);
    await until(l, next);
    expect(l.el.seeks).toEqual([at(1), at(0)]);
    expect(l.el.currentTime).toBe(at(0));
    expect(l.el.paused).toBe(true);
    l.media.dispose();
  });
});

describe('writers that are not a player on a real clock', () => {
  test('a player on a manual clock across a reset: seek mode, never played, no stop from the flag', async () => {
    const l = await live({ realTime: false });
    l.player.play(mediaTime(l.media, { to: 4000 }));
    await l.run(500);
    expect(l.el.plays).toBe(0);
    l.player.reset();
    await l.run(500);
    expect(l.el.plays).toBe(0);
    expect(l.el.paused).toBe(true);
    expect(l.el.seeks.at(-1)).toBe(at(0));
    expect(l.el.currentTime).toBe(at(0));
    l.media.dispose();
  });

  test('a seek-mode record after the reset in its turn: seek mode acts, with no stop at the baseline', async () => {
    const l = await live();
    l.player.play(mediaTime(l.media, { to: 4000 }));
    await l.run(500);
    const prog = createProgram();
    prog.place(set(l.media, { time: 1000 }), { at: 0 });
    l.player.reset();
    prog.update(10);
    await settle();
    expect(l.el.paused).toBe(true);
    await l.run(500);
    expect(l.el.seeks).toEqual([at(25)]);
    l.media.dispose();
  });
});

describe.each([true, false])('disposing a player (item 220, heap %s)', (on) => {
  beforeEach(() => {
    const saved = settleIndexSwitch.on;
    settleIndexSwitch.on = on;
    return () => {
      settleIndexSwitch.on = saved;
    };
  });

  async function playing() {
    const l = await live({ audible: true });
    l.player.play(mediaTime(l.media, { to: 4000 }));
    await l.run(500);
    expect(l.el.paused).toBe(false);
    return l;
  }

  test('an audible clip pauses in one microtask and the capture waits for one seek to the last value', async () => {
    const l = await playing();
    const last = l.media.time;
    const play = verdict(l.el);
    l.player.dispose();
    const stop = verdict(l.el);
    await Promise.resolve();
    expect(l.el.paused).toBe(true);
    expect(l.media.time).toBe(last);
    expect(stop).not.toBe(play);
    // The clock can stall here. The pause needs no frame, the seek does.
    await vi.advanceTimersByTimeAsync(100);
    expect(l.el.seeks).toEqual([]);
    expect(await settled(stop)).toBe(false);
    await until(l, stop);
    expect(await stop).toBeUndefined();
    expect(l.el.seeks).toEqual([at(Math.floor((last * FPS) / 1000))]);
    expect(l.el.currentTime).toBe(l.el.seeks[0]);
    l.media.dispose();
  });

  test('disposal from an earlier setter seeks the media value left by that write', async () => {
    const l = await live({ audible: true });
    let x = 0;
    let armed = false;
    const trigger = {
      get x() {
        return x;
      },
      set x(value: number) {
        x = value;
        if (armed) l.player.dispose();
      },
    };
    l.player.play(
      fromTo(trigger, { x: 0 }, { x: 4000, duration: 4000, ease: 'linear' })
    );
    l.player.play(mediaTime(l.media, { to: 4000 }));
    await l.run(500);
    expect(l.el.paused).toBe(false);
    const before = l.media.time;
    armed = true;
    l.clock.moveTo(l.clock.t + 160);
    l.player.write();
    const last = l.media.time;
    expect(last).toBeCloseTo(before + 160);
    const stop = verdict(l.el);
    await Promise.resolve();
    expect(l.el.paused).toBe(true);
    await until(l, stop);
    expect(await stop).toBeUndefined();
    expect(l.el.currentTime).toBe(at(Math.floor((last * FPS) / 1000)));
    l.media.dispose();
  });

  test('on a hidden page the clip pauses without a frame and the capture reports the failed wait', async () => {
    const l = await playing();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    l.player.dispose();
    await Promise.resolve();
    expect(l.el.paused).toBe(true);
    expect(await verdict(l.el)).toMatchObject({
      message: expect.stringContaining('the page is hidden'),
    });
    await vi.advanceTimersByTimeAsync(3000);
    expect(l.el.paused).toBe(true);
    expect(l.el.seeks).toEqual([]);
    l.media.dispose();
  });

  test('a target disposed first ignores the final draw', async () => {
    const l = await playing();
    l.media.dispose();
    const draw = vi.spyOn(l.media as Media & DrawTarget, drawTarget);
    l.player.dispose();
    await l.run(300);
    expect(draw).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ unbound: true })
    );
    expect(l.el.paused).toBe(true);
    expect(l.el.plays).toBe(1);
    expect(l.el.seeks).toEqual([]);
  });

  test.each(['reset', 'dispose'] as const)(
    'one player’s %s stops a shared clip and the other plays it again at 1×',
    async (command) => {
      const l = await live({ audible: true });
      const second = createPlayer({ clock: l.clock });
      const first = l.player.play(mediaTime(l.media, { to: 1000 }));
      await l.run(1200);
      expect(first.state).toBe('ended');
      second.play(mediaTime(l.media, { from: 1000, to: 6000 }));
      await l.run(1000);
      expect(l.el.paused).toBe(false);
      const plays = l.el.plays;
      l.player[command]();
      const stop = verdict(l.el);
      await Promise.resolve();
      expect(l.el.paused).toBe(true);
      expect(await settled(stop)).toBe(false);
      await l.run(800);
      expect(await stop).toBeUndefined();
      expect(l.el.paused).toBe(false);
      expect(l.el.plays).toBe(plays + 1);
      l.media.dispose();
      second.dispose();
      l.player.dispose();
    }
  );
});
