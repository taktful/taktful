import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  createPlayer,
  createProgram,
  drawVerdict,
  repeat,
  speed,
  type Playback,
  type Player,
} from '../src/index.ts';
import {
  createMedia,
  mediaTime,
  type Media,
  type MediaOptions,
} from '../src/media.ts';
import { FakeClock } from './support/fake-clock.ts';
import { FakeMedia, Frames, settle } from './support/fake-media.ts';

// A native loop's wrap and a page seek on a playing `loop` clip (§6, §9 of
// the stage 2 design): judged by their effect at the first record after
// their seeked, not voids. The fake element fires a wrap as a browser does:
// `seeking` with currentTime 0, then `seeked`.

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

interface Loop {
  el: FakeMedia;
  media: Media;
  player: Player;
  clock: FakeClock;
  /** Display frames of 16 ms; the element wraps when due. */
  run(ms: number): Promise<void>;
  /** Every playbackRate the target set. */
  rates: number[];
  play(laps: number): Playback;
}

/** A 2 s silent loop clip (25 fps, 50 frames unless `fps`), its target, a player. */
async function looping(
  o: {
    fps?: number;
    loop?: boolean;
    wrap?: FakeMedia['nativeWrap'];
  } & Omit<MediaOptions, 'frameRate' | 'frames'> = {}
): Promise<Loop> {
  const { fps = 25, loop = true, wrap = {}, ...options } = o;
  const el = new FakeMedia();
  el.loop = loop;
  el.muted = true;
  el.nativeWrap = wrap;
  el.load({ duration: 2 });
  await vi.advanceTimersByTimeAsync(0);
  const media = createMedia(el as unknown as HTMLMediaElement, {
    frameRate: fps,
    frames: 2 * fps,
    ...options,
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
  const clock = new FakeClock();
  clock.t = Date.now();
  const player = createPlayer({ clock });
  const run = async (ms: number) => {
    for (let done = 0; done < ms; done += 16) {
      await vi.advanceTimersByTimeAsync(16);
      el.checkWrap();
      clock.advance(Date.now());
      await settle();
      clock.tick(Date.now());
      await settle();
      frames.frame();
      await settle();
    }
  };
  await run(300);
  el.seeks.length = 0;
  const play = (laps: number) =>
    player.play(repeat(mediaTime(media), { iterations: laps }));
  return { el, media, player, clock, run, rates, play };
}

function verdict(el: FakeMedia): Promise<unknown> {
  return (el as unknown as { [drawVerdict](): Promise<unknown> })[
    drawVerdict
  ]();
}

/** Runs until the element has wrapped `n` more times, and a little after. */
async function untilWraps(l: Loop, n: number, after = 200): Promise<void> {
  await untilWrapped(l, l.el.wraps + n, after);
}

/** Runs until the element has wrapped `total` times in all, and `after` ms. */
async function untilWrapped(l: Loop, total: number, after = 200) {
  for (let i = 0; i < 2000 && l.el.wraps < total; i++) await l.run(16);
  await l.run(after);
}

describe("a native loop's wrap", () => {
  test('wraps of a silent clip are no void: one play(), the same verdict, no seek', async () => {
    const l = await looping();
    l.play(8);
    await l.run(500);
    const v = verdict(l.el);
    await untilWraps(l, 7);
    expect(l.el.wraps).toBeGreaterThanOrEqual(7);
    expect(l.el.plays).toBe(1);
    expect(l.el.pauses).toBe(0);
    expect(l.el.seeks).toEqual([]);
    expect(verdict(l.el)).toBe(v);
    expect(l.media.failure).toBe(undefined);
  });

  test('a wrap that loses time is caught up, with no seek', async () => {
    const l = await looping({ wrap: { loss: 120 } });
    l.play(4);
    await untilWraps(l, 1, 1500);
    expect(l.el.seeks).toEqual([]);
    expect(l.rates).toContain(1.25);
    expect(l.rates.at(-1)).toBe(1);
    expect(l.media.failure).toBe(undefined);
  });

  test('a wrap at most 250 ms ahead is held back to the timeline: 0.75×, then 1×, with no pause, seek or second play()', async () => {
    const l = await looping({ wrap: { early: 100 } });
    l.play(4);
    await l.run(500);
    const v = verdict(l.el);
    await untilWrapped(l, 1, 0);
    l.el.nativeWrap = {};
    await l.run(1000);
    expect(l.rates).toEqual([0.75, 1]);
    expect(l.el.seeks).toEqual([]);
    expect(l.el.pauses).toBe(0);
    expect(l.el.plays).toBe(1);
    expect(verdict(l.el)).toBe(v);
    expect(warnings).toEqual([]);
    expect(l.media.failure).toBe(undefined);
  });

  test('a wrap ahead by more than 250 ms is one jump of the record’s frame; the wrap after it is caught up', async () => {
    const l = await looping({ wrap: { early: 400 } });
    l.play(4);
    await untilWrapped(l, 1, 0);
    l.el.nativeWrap = { loss: 100 };
    await l.run(100);
    expect(l.el.seeks).toHaveLength(1);
    const frame = Math.floor(l.el.seeks[0]! * 25);
    expect(frame).toBeGreaterThanOrEqual(38);
    expect(l.el.pauses).toBe(1);
    // The next wrap lands behind, inside the catch-up's limit: no second jump.
    await untilWrapped(l, 2, 300);
    expect(l.el.plays).toBe(2);
    expect(l.el.seeks).toHaveLength(1);
    expect(l.rates).toContain(1.25);
  });

  test('the wrap after a jump with no catch-up is a second jump, and never a failure', async () => {
    const l = await looping({ wrap: { early: 100 }, sync: 'none' });
    l.play(4);
    await untilWrapped(l, 1, 0);
    l.el.nativeWrap = { loss: 100 };
    await l.run(100);
    expect(l.el.seeks).toHaveLength(1);
    await untilWrapped(l, 2, 300);
    expect(l.el.seeks).toHaveLength(2);
    expect(l.media.failure).toBe(undefined);
  });

  test('no catch-up: a jump at each wrap that lands more than two frames behind, and never a failure', async () => {
    const l = await looping({ wrap: { loss: 120 }, sync: 'none' });
    l.play(12);
    await untilWraps(l, 10);
    expect(l.el.seeks).toHaveLength(10);
    expect(l.media.failure).toBe(undefined);
    expect(warnings).toEqual([]);
  });

  test('a capture during a judgement’s jump gets the jump’s verdict', async () => {
    const l = await looping({ wrap: { early: 100 }, sync: 'none' });
    l.play(4);
    await untilWraps(l, 1, 0);
    // Through the wrap's seeked and the record that judges it.
    let v: Promise<unknown> | undefined;
    for (let i = 0; i < 20 && l.el.seeks.length === 0; i++) {
      await l.run(16);
      if (l.el.seeks.length > 0) v = verdict(l.el);
    }
    expect(v).toBeDefined();
    let done = false;
    void v!.then(() => (done = true));
    await settle();
    expect(done).toBe(false);
    await l.run(300);
    expect(done).toBe(true);
    expect(await v).toBe(undefined);
  });
});

describe('a page seek on a playing loop clip', () => {
  test('far off the line: nothing at its seeking, a jump of the record’s frame at the first record after its seeked', async () => {
    const l = await looping({ wrap: undefined });
    l.play(4);
    await l.run(700);
    l.el.foreignSeek(1.5);
    await l.run(16);
    expect(l.el.seeks).toEqual([]);
    await l.run(150);
    expect(l.el.seeks).toHaveLength(1);
    expect(l.el.pauses).toBe(1);
    await l.run(300);
    expect(l.el.plays).toBe(2);
    expect(l.media.failure).toBe(undefined);
  });

  test('within two frames of the line: nothing', async () => {
    const l = await looping({ wrap: undefined });
    l.play(4);
    await l.run(700);
    l.el.foreignSeek(l.el.currentTime + 0.01);
    await l.run(500);
    expect(l.el.seeks).toEqual([]);
    expect(l.el.plays).toBe(1);
    expect(l.el.pauses).toBe(0);
  });

  test('a second seeking before the judgement joins it: judged after the latest seeked', async () => {
    const l = await looping({ wrap: undefined });
    l.play(4);
    await l.run(700);
    const back = l.el.currentTime;
    l.el.foreignSeek(1.5);
    // Back where it was before the first seek's seeked: judged after this one.
    l.el.foreignSeek(back + 0.005);
    await l.run(500);
    expect(l.el.seeks).toEqual([]);
    expect(l.el.pauses).toBe(0);
  });

  test('a joined seeking keeps the first one’s timeoutMs: the void comes timeoutMs after the first', async () => {
    const l = await looping({ wrap: undefined, timeoutMs: 300 });
    l.play(4);
    await l.run(700);
    l.el.seekMs = 250;
    l.el.foreignSeek(1.5);
    await l.run(192);
    l.el.foreignSeek(1.6);
    await l.run(96);
    expect(l.el.paused).toBe(false);
    await l.run(32);
    expect(l.el.paused).toBe(true);
    expect(l.media.failure).toBe(undefined);
  });

  test('a stop before the judgement drops it: page seeks on the paused clip then are voids, the second “lost twice”', async () => {
    const l = await looping({ wrap: undefined });
    const pb = l.play(4);
    await l.run(700);
    l.el.wrap({ seekMs: 400 });
    await l.run(48);
    pb.cancel();
    await l.run(48);
    expect(l.el.paused).toBe(true);
    l.el.foreignSeek(0.5);
    expect(l.media.failure).toBe(undefined);
    l.el.foreignSeek(0.6);
    expect(l.media.failure?.message).toMatch(/lost twice/);
  });

  test('no seeked within timeoutMs of the first seeking: a void', async () => {
    const l = await looping({ wrap: undefined, timeoutMs: 300 });
    l.play(4);
    await l.run(700);
    l.el.seekMs = 10_000;
    l.el.foreignSeek(1.5);
    await l.run(256);
    expect(l.el.paused).toBe(false);
    await l.run(80);
    // The void: the play stops, the last record is queued again.
    expect(l.el.paused).toBe(true);
    expect(l.media.failure).toBe(undefined);
  });

  test('a stop before the judgement drops it: one seek, the stop’s', async () => {
    const l = await looping({ wrap: undefined });
    const pb = l.play(4);
    await l.run(700);
    l.el.wrap({ seekMs: 200 });
    await l.run(48);
    pb.cancel();
    await l.run(600);
    expect(l.el.seeks).toHaveLength(1);
    expect(l.el.pauses).toBe(1);
    expect(l.media.failure).toBe(undefined);
  });

  test('a wrap whose seeking comes after the target’s pause() is a void: the last record queued again, no failure', async () => {
    const l = await looping({ wrap: undefined });
    const pb = l.play(4);
    await l.run(700);
    pb.cancel();
    await l.run(300);
    expect(l.el.seeks).toHaveLength(1);
    l.el.wrap();
    await l.run(300);
    expect(l.el.seeks).toHaveLength(2);
    expect(l.el.seeks[1]).toBe(l.el.seeks[0]);
    expect(l.media.failure).toBe(undefined);
  });

  test('a judgement’s jump leaves the void count alone; a page seek after it has paused the clip is a void, and a second before that seek confirms fails “lost twice”', async () => {
    const l = await looping({ wrap: undefined });
    l.play(4);
    await l.run(700);
    l.el.foreignSeek(1.5);
    await l.run(80);
    expect(l.el.seeks).toHaveLength(1);
    expect(l.el.paused).toBe(true);
    // Paused by the jump: a void, the first.
    l.el.seekMs = 200;
    l.el.foreignSeek(0.3);
    await l.run(16);
    expect(l.media.failure).toBe(undefined);
    const v = verdict(l.el);
    l.el.foreignSeek(0.4);
    // Published at once; it stands until the next record.
    expect(l.media.failure?.message).toMatch(/lost twice/);
    expect(String(((await v) as Error)?.message)).toMatch(/lost twice/);
  });

  test('an emptied right after a judgement’s jump is a first void', async () => {
    const l = await looping({ wrap: undefined });
    l.play(4);
    await l.run(700);
    l.el.foreignSeek(1.5);
    await l.run(80);
    expect(l.el.seeks).toHaveLength(1);
    l.el.empty();
    l.el.load({ duration: 2 });
    await l.run(400);
    expect(l.media.failure).toBe(undefined);
  });
});

describe('the voids that stay voids', () => {
  /** A seeking the target didn't cause: a void re-queues the last record. */
  const voided = async (l: Loop) => {
    const before = l.el.seeks.length;
    l.el.foreignSeek(1.5);
    await l.run(400);
    return l.el.seeks.length - before;
  };

  test('a paused loop clip', async () => {
    const l = await looping({ wrap: undefined });
    expect(await voided(l)).toBe(1);
  });

  test('a loop clip in the fallback', async () => {
    const l = await looping({ wrap: undefined });
    l.player.play(speed(mediaTime(l.media), 2));
    await l.run(300);
    expect(warnings.join('\n')).toMatch(/seeks each frame/);
    l.el.seeks.length = 0;
    l.el.foreignSeek(1.9);
    await l.run(16);
    // The fallback seeks each record anyway; the void re-queued the last one.
    expect(l.el.paused).toBe(true);
    expect(l.media.failure).toBe(undefined);
  });

  test('a loop clip in seek mode', async () => {
    const l = await looping({ wrap: undefined });
    const prog = createProgram();
    prog.place(mediaTime(l.media), { at: 0 });
    prog.update(400);
    await l.run(300);
    const before = l.el.seeks.length;
    l.el.foreignSeek(1.5);
    await l.run(300);
    expect(l.el.seeks.length - before).toBe(1);
  });

  test('a playing clip without loop', async () => {
    const l = await looping({ wrap: undefined, loop: false });
    l.play(1);
    await l.run(500);
    expect(l.el.paused).toBe(false);
    l.el.foreignSeek(1.5);
    await l.run(16);
    expect(l.el.paused).toBe(true);
  });

  test('a loop clip waiting for a seek before it plays', async () => {
    const l = await looping({ wrap: undefined });
    l.el.seekMs = 300;
    l.player.play(mediaTime(l.media, { from: 1000, to: 4000 }));
    await l.run(48);
    // The take is a jump: the play waits for its seek.
    expect(l.el.paused).toBe(true);
    l.el.foreignSeek(0.2);
    await l.run(1000);
    expect(l.media.failure).toBe(undefined);
    // A void: the play's wait ends, the last record is queued again; the
    // next 1× records start the play from it.
    expect(l.el.paused).toBe(false);
  });
});
