import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  createPlayer,
  createProgram,
  drawFailure,
  drawTarget,
  drawVerdict,
  fromTo,
  seq,
  speed,
  type Player,
} from '../src/index.ts';
import { createMedia, mediaTime, type Media } from '../src/media.ts';
import { FakeClock } from './support/fake-clock.ts';
import { FakeMedia, Frames, settle } from './support/fake-media.ts';

// Follow mode wired to the element (§7 of the stage 2 design): a player on
// a real clock plays the fake element, pauses and seeks it, and the verdicts
// a real-time host captures (§6).

let frames: Frames;
let warnings: string[];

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
  warnings = [];
  vi.spyOn(console, 'warn').mockImplementation((m: unknown) => {
    warnings.push(String(m));
  });
  vi.stubGlobal('reportError', () => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const FPS = 25;

interface Live {
  el: FakeMedia;
  media: Media;
  clock: FakeClock;
  player: Player;
  /** Display frames of `every` ms until `ms` more have passed. */
  run(ms: number, every?: number): Promise<void>;
}

async function live(
  options: Parameters<typeof createMedia>[1] = {}
): Promise<Live> {
  const el = new FakeMedia();
  el.muted = true;
  el.load({ duration: 8 });
  await vi.advanceTimersByTimeAsync(0);
  const media = createMedia(el as unknown as HTMLMediaElement, {
    frameRate: FPS,
    ...options,
  });
  const clock = new FakeClock();
  clock.t = Date.now();
  const player = createPlayer({ clock });
  const run = async (ms: number, every = 16) => {
    for (let done = 0; done < ms; done += every) {
      await vi.advanceTimersByTimeAsync(every);
      clock.advance(Date.now());
      await settle();
      clock.tick(Date.now());
      await settle();
      frames.frame();
      await settle();
    }
  };
  // The initial seek (frame 0), done and taken off the log.
  await run(300);
  expect(el.seeks).toEqual([0.5 / FPS]);
  el.seeks.length = 0;
  return { el, media, clock, player, run };
}

function verdict(el: FakeMedia): Promise<unknown> {
  return (el as unknown as { [drawVerdict](): Promise<unknown> })[
    drawVerdict
  ]();
}

describe('follow mode on the element', () => {
  test('a 1× play plays the element natively, with no seek; its end stops it on the exact frame', async () => {
    const l = await live();
    l.player.play(mediaTime(l.media, { to: 2000 }));
    await l.run(1000);
    expect(l.el.paused).toBe(false);
    expect(l.el.plays).toBe(1);
    expect(l.el.seeks).toEqual([]);
    await l.run(1500);
    expect(l.el.paused).toBe(true);
    // The end, 2000 ms, is frame 50 of the 8 s clip: its centre.
    expect(l.el.seeks.at(-1)).toBe((50 + 0.5) / FPS);
    l.media.dispose();
  });

  test('a seek-mode draw on a playing clip pauses it first', async () => {
    const l = await live();
    l.player.play(mediaTime(l.media, { to: 4000 }));
    await l.run(500);
    expect(l.el.paused).toBe(false);
    const prog = createProgram();
    prog.place(mediaTime(l.media, { to: 4000 }), { at: 0 });
    l.player.dispose();
    prog.update(1000);
    verdict(l.el);
    // Acted on in the turn's microtask.
    await settle();
    expect(l.el.paused).toBe(true);
    await l.run(300);
    expect(l.el.seeks.at(-1)).toBe((25 + 0.5) / FPS);
    l.media.dispose();
  });

  test('the play verdict: one settled promise while playing, the same frame after frame', async () => {
    const l = await live();
    l.player.play(mediaTime(l.media, { to: 4000 }));
    await l.run(300);
    const v = verdict(l.el);
    for (let i = 0; i < 10; i++) {
      await l.run(16);
      expect(verdict(l.el)).toBe(v);
    }
    expect(await v).toBe(undefined);
    l.media.dispose();
  });

  test("the thumbnail's real-time capture through the fallback: no new verdict per frame", async () => {
    const l = await live();
    l.player.play(
      seq(
        mediaTime(l.media, { to: 500 }),
        speed(mediaTime(l.media, { from: 500, to: 3000 }), 2)
      )
    );
    await l.run(900);
    expect(warnings.join('\n')).toMatch(/does not play; it seeks each frame/);
    const v = verdict(l.el);
    for (let i = 0; i < 8; i++) {
      await l.run(16);
      expect(verdict(l.el)).toBe(v);
    }
    expect(await v).toBe(undefined);
    l.media.dispose();
  });

  for (const mode of ['throws', 'rejects']) {
    test.each([Object.create(null), undefined])(
      `a play() that ${mode} keeps the value as the cause (case %#)`,
      async (cause) => {
        const l = await live();
        l.el.play = () => {
          if (mode === 'throws') throw cause;
          return Promise.reject(cause);
        };
        l.player.play(mediaTime(l.media, { to: 4000 }));
        await l.run(32);
        const failure = l.media.failure;
        expect(failure?.code).toBe('draw');
        const message =
          cause === undefined
            ? 'undefined'
            : 'a thrown object whose message cannot be read';
        expect(failure?.message).toBe(`media: play() was refused: ${message}`);
        expect(Object.hasOwn(failure!, 'cause')).toBe(true);
        expect(failure?.cause).toBe(cause);
        expect(await verdict(l.el)).toBe(failure);
        l.player.dispose();
        l.media.dispose();
      }
    );
  }

  test('a refused play() is published at once as the failure, with no later draw', async () => {
    const l = await live();
    l.el.refusePlay = true;
    l.player.play(mediaTime(l.media, { to: 4000 }));
    await l.run(32);
    // Let the refusal arrive without ticking the player's clock again.
    await settle();
    const failure = l.media.failure;
    expect(failure?.message).toMatch(
      /^media: play\(\) was refused: NotAllowedError/
    );
    expect((l.el as unknown as Record<symbol, unknown>)[drawFailure]).toBe(
      failure
    );
    expect(await verdict(l.el)).toBe(failure);
    l.media.dispose();
  });

  test("a player's dispose(): its draw pauses the clip and seeks the last record", async () => {
    const l = await live();
    l.player.play(mediaTime(l.media, { to: 4000 }));
    await l.run(600);
    expect(l.el.paused).toBe(false);
    l.player.dispose();
    await Promise.resolve();
    expect(l.el.paused).toBe(true);
    await l.run(200);
    expect(l.el.seeks.length).toBe(1);
    l.media.dispose();
  });

  test('catch-up on a muted clip that lags: 1.25×, back to 1×; unmuting ends it at once', async () => {
    const l = await live();
    l.player.play(mediaTime(l.media, { to: 8000 }));
    await l.run(300);
    // The element falls behind: a stall of 200 ms.
    l.el.stall(200);
    await l.run(48);
    expect(l.el.playbackRate).toBe(1.25);
    l.el.setVolume({ muted: false });
    expect(l.el.playbackRate).toBe(1);
    l.media.dispose();
  });

  test('a showing during the fallback on a real clock, under page load: the seek waits for its answer, the play verdict stands', async () => {
    const l = await live();
    l.player.play(speed(mediaTime(l.media, { to: 4000 }), 2));
    await l.run(400, 33);
    expect(warnings.join('\n')).toMatch(/seeks each frame/);
    l.el.visible = false;
    await l.run(99, 33);
    const seeks = l.el.seeks.length;
    const v = verdict(l.el);
    l.el.visible = true;
    frames.hold = true;
    await l.run(66, 33);
    // Shown, its answer held back: no seek.
    expect(l.el.seeks.length).toBe(seeks);
    expect(verdict(l.el)).toBe(v);
    frames.hold = false;
    frames.release();
    await l.run(33 * 12, 33);
    expect(l.el.seeks.length).toBeGreaterThan(seeks);
    expect(verdict(l.el)).toBe(v);
    expect(await v).toBe(undefined);
    l.media.dispose();
  });

  test('dispose() pauses a clip the target plays', async () => {
    const l = await live();
    l.player.play(mediaTime(l.media, { to: 4000 }));
    await l.run(300);
    expect(l.el.paused).toBe(false);
    l.media.dispose();
    expect(l.el.paused).toBe(true);
  });

  test('fromTo on time on a real clock reads as 1× like mediaTime', async () => {
    const l = await live();
    l.player.play(
      fromTo(
        l.media,
        { time: 0 },
        { time: 1000, duration: 1000, ease: 'linear' }
      )
    );
    await l.run(500);
    expect(l.el.plays).toBe(1);
    l.media.dispose();
  });
});

describe('follow mode, recovery and verdicts (review, round 1)', () => {
  const centre = (f: number) => (f + 0.5) / FPS;
  /** Display frames of 16 ms, with no player: records drawn by hand. */
  const run = async (ms: number) => {
    for (let t = 0; t < ms; t += 16) {
      await vi.advanceTimersByTimeAsync(16);
      frames.frame();
      await settle();
    }
  };
  const draw = (m: Media, value: number, time = 0, realTime = false) => {
    m.time = value;
    (m as unknown as { [drawTarget](i: unknown): void })[drawTarget]({
      time,
      realTime,
    });
  };
  const capture = (e: FakeMedia) =>
    (e as unknown as { [drawVerdict](): Promise<unknown> })[drawVerdict]();
  const pending = async (p: Promise<unknown>) => {
    let done = false;
    void p.then(() => (done = true));
    await settle();
    return !done;
  };
  /** A loaded, muted element and its target, its initial seek done. */
  const loaded = async (options: Parameters<typeof createMedia>[1] = {}) => {
    const e = new FakeMedia();
    e.muted = true;
    e.load({ duration: 4 });
    const m = createMedia(e as unknown as HTMLMediaElement, {
      frameRate: FPS,
      ...options,
    });
    await run(300);
    e.seeks.length = 0;
    return { e, m };
  };
  /** 1× records every 16 ms from `from` to `to`. */
  const oneX = async (m: Media, from: number, to: number) => {
    for (let t = from; t <= to; t += 16) {
      await run(16);
      draw(m, t, t, true);
      await settle();
    }
  };
  /** A native play started by two 1× records. */
  const playing = async (e: FakeMedia, m: Media) => {
    draw(m, 0, 0, true);
    await settle();
    await run(16);
    draw(m, 16, 16, true);
    await settle();
    expect(e.paused).toBe(false);
  };

  test('an error during native playback stands: the watchdog makes no seek, and a later record seeks nothing', async () => {
    const { e, m } = await loaded();
    await playing(e, m);
    e.pause();
    e.fail('decode failed');
    const count = e.seeks.length;
    await run(500);
    expect(e.seeks.length).toBe(count);
    draw(m, 2000, 600, true);
    const v = capture(e);
    await run(100);
    expect(e.seeks.length).toBe(count);
    expect(String(((await v) as Error)?.message)).toMatch(
      /media: the element failed: decode failed/
    );
    m.dispose();
  });

  test("repeated captures of a live jump keep one promise across the record's microtask, pending until the jump's seek shows", async () => {
    const { e, m } = await loaded();
    draw(m, 1000, 0, true);
    const before = capture(e);
    expect(e.seeks).toEqual([]);
    await settle();
    expect(capture(e)).toBe(before);
    expect(await pending(before)).toBe(true);
    await run(400);
    expect(e.seeks).toEqual([centre(25)]);
    expect(await before).toBe(undefined);
    m.dispose();
  });

  test('a native 1× start plays at playbackRate 1 whatever the element had', async () => {
    const e = new FakeMedia();
    e.playbackRate = 2;
    e.muted = true;
    e.load({ duration: 4 });
    const m = createMedia(e as unknown as HTMLMediaElement, {
      frameRate: FPS,
      sync: 'none',
    });
    await run(300);
    await playing(e, m);
    expect(e.playbackRate).toBe(1);
    m.dispose();
  });

  test('recovery after a seek someone else makes resumes the native 1× play', async () => {
    const { e, m } = await loaded({ sync: 'none' });
    await playing(e, m);
    e.foreignSeek(3);
    await oneX(m, 32, 640);
    // One seek, the re-queue, and the play resumed when it showed: no jump
    // after it.
    expect(e.seeks).toHaveLength(1);
    expect(e.plays).toBe(2);
    expect(e.paused).toBe(false);
    m.dispose();
  });

  test('recovery after a source change resumes the native 1× play', async () => {
    const { e, m } = await loaded({ sync: 'none' });
    await playing(e, m);
    await oneX(m, 32, 400);
    e.empty();
    e.load({ duration: 4 });
    await oneX(m, 416, 1040);
    // One seek, the re-queue, and the play resumed when it showed.
    expect(e.seeks).toHaveLength(1);
    expect(e.plays).toBe(2);
    expect(e.paused).toBe(false);
    m.dispose();
  });

  test('a native play armed during the initial seek starts when it shows', async () => {
    const e = new FakeMedia();
    e.muted = true;
    e.load({ duration: 4 });
    const m = createMedia(e as unknown as HTMLMediaElement, {
      frameRate: FPS,
      sync: 'none',
    });
    draw(m, 0, 0, true);
    await settle();
    await oneX(m, 16, 400);
    expect(e.plays).toBe(1);
    expect(e.paused).toBe(false);
    m.dispose();
  });

  test("a recovery's seek waits two frames after its pause", async () => {
    const { e, m } = await loaded({ sync: 'none' });
    await playing(e, m);
    let pausedAt: number | undefined;
    let soughtAt: number | undefined;
    const pause = e.pause.bind(e);
    e.pause = () => {
      pausedAt ??= frames.count;
      pause();
    };
    const push = e.seeks.push.bind(e.seeks);
    e.seeks.push = (...times: number[]) => {
      soughtAt ??= frames.count;
      return push(...times);
    };
    e.foreignSeek(3);
    await oneX(m, 32, 640);
    expect(pausedAt).toBeDefined();
    expect(soughtAt).toBeDefined();
    expect(soughtAt!).toBeGreaterThanOrEqual(pausedAt! + 2);
    m.dispose();
  });

  // Round 2: every captured verdict settles, and a live record that starts
  // no work keeps the standing promise.

  test('a live capture then dispose() in the same task settles with the disposal failure', async () => {
    const { e, m } = await loaded();
    draw(m, 400, 1000, true);
    const p = capture(e);
    m.dispose();
    await run(400);
    expect(String(((await p) as Error)?.message)).toMatch(/disposed/);
  });

  test('a seek-mode capture superseded in the same task by a live draw settles with the replacement', async () => {
    const { e, m } = await loaded();
    draw(m, 400);
    const p = capture(e);
    draw(m, 0, 0, true);
    const replacement = capture(e);
    await run(400);
    expect(await replacement).toBe(undefined);
    expect(await p).toBe(undefined);
  });

  test('a live capture superseded in the same task by a seek-mode draw settles with the replacement', async () => {
    const { e, m } = await loaded();
    draw(m, 400, 0, true);
    const p = capture(e);
    draw(m, 800);
    const replacement = capture(e);
    expect(replacement).toBe(p);
    await run(400);
    expect(await p).toBe(undefined);
    expect(e.seeks).toEqual([centre(20)]);
  });

  test('a live record captured before data that acts after data settles', async () => {
    const e = new FakeMedia();
    const m = createMedia(e as unknown as HTMLMediaElement, {
      frameRate: FPS,
      timeoutMs: 100,
    });
    draw(m, 0, 0, true);
    const p = capture(e);
    e.load({ duration: 4 });
    await run(400);
    expect(await p).toBe(undefined);
    m.dispose();
  });

  test('a live record that starts no work keeps the standing promise, captured before it acts', async () => {
    const { e, m } = await loaded();
    await playing(e, m);
    const standing = capture(e);
    for (let t = 32; t <= 160; t += 16) {
      await run(16);
      draw(m, t, t, true);
      expect(capture(e)).toBe(standing);
      await settle();
      expect(capture(e)).toBe(standing);
    }
  });

  test('through the fallback, a live record captured before it acts keeps the standing promise', async () => {
    const { e, m } = await loaded();
    // Records at 2×: the third interval sends the play to the fallback.
    for (let k = 0; k <= 4; k++) {
      await run(16);
      draw(m, 32 * k, 16 * k, true);
      await settle();
    }
    expect(warnings.join('\n')).toMatch(/seeks each frame/);
    const standing = capture(e);
    for (let k = 5; k <= 12; k++) {
      await run(16);
      draw(m, 32 * k, 16 * k, true);
      expect(capture(e)).toBe(standing);
      await settle();
    }
    expect(capture(e)).toBe(standing);
  });

  test('while the element’s error stands, live 1× records start no play and keep the failure', async () => {
    const { e, m } = await loaded();
    e.fail('decode failed');
    draw(m, 0, 0, true);
    await settle();
    await run(16);
    draw(m, 16, 16, true);
    const p = capture(e);
    await settle();
    await oneX(m, 32, 200);
    expect(e.plays).toBe(0);
    expect(m.failure?.message).toMatch(/decode failed/);
    expect(String(((await p) as Error)?.message)).toMatch(/decode failed/);
    expect(e.seeks).toEqual([]);
  });

  test('an error during a native play pauses the clip at once', async () => {
    const { e, m } = await loaded();
    await playing(e, m);
    e.fail('decode failed');
    expect(e.paused).toBe(true);
  });

  test('a live draw in a loadeddata listener added before the target: the initial seek is made all the same', async () => {
    const e = new FakeMedia();
    let m!: Media;
    let p!: Promise<unknown>;
    e.addEventListener('loadeddata', () => {
      draw(m, 0, 0, true);
      p = capture(e);
    });
    m = createMedia(e as unknown as HTMLMediaElement, {
      frameRate: FPS,
      timeoutMs: 100,
    });
    e.load({ duration: 4 });
    await run(400);
    expect(e.seeks).toEqual([centre(0)]);
    expect(await p).toBe(undefined);
    m.dispose();
  });
});
