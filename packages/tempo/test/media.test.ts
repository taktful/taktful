import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  createProgram,
  drawFailure,
  drawTarget,
  drawVerdict,
  set,
  TempoError,
  timeline,
} from '../src/index.ts';
import { createMedia, mediaTime, type Media } from '../src/media.ts';
import { FakeMedia, Frames, settle } from './support/fake-media.ts';

// The media target in seek mode (§2, §3, §5, §6 of the stage 2 design): the
// target, its refusals, the two-frame rule, the deadlines, latest-wins
// seeks, verdicts owned by work, failures and disposal, on a fake element.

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
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const FPS = 25;
const FRAME = 1000 / FPS;

/** A seek's target for frame `f` at 25 fps (s). */
const centre = (f: number) => (f + 0.5) / FPS;

/** Runs `ms` of fake time with an animation frame every `every` ms. */
async function run(ms: number, every = 16): Promise<void> {
  for (let done = 0; done < ms; done += every) {
    await vi.advanceTimersByTimeAsync(Math.min(every, ms - done));
    frames.frame();
    await settle();
  }
}

/** Runs `ms` of fake time with no animation frame. */
async function runWithoutFrames(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await settle();
}

/**
 * A loaded element (4 s, 100 frames at 25 fps) and its target, quiet: its
 * initial seek (frame 0, made once data is there and the load's wait has
 * passed) done and taken off the element's log of seeks.
 */
async function loaded(
  options: Parameters<typeof createMedia>[1] = {},
  duration = 4
): Promise<{ el: FakeMedia; media: Media }> {
  const el = new FakeMedia();
  el.load({ duration });
  await runWithoutFrames(0);
  const media = createMedia(el as unknown as HTMLMediaElement, {
    frameRate: FPS,
    ...options,
  });
  await run(300);
  expect(el.seeks).toEqual([centre(0)]);
  el.seeks.length = 0;
  return { el, media };
}

/** A seek-mode draw of `time`. */
function draw(media: Media, time: number, at = 0): void {
  media.time = time;
  (media as unknown as { [drawTarget](i: unknown): void })[drawTarget]({
    time: at,
    realTime: false,
  });
}

function verdict(el: FakeMedia): Promise<TempoError | undefined> {
  return (
    el as unknown as { [drawVerdict](): Promise<TempoError | undefined> }
  )[drawVerdict]();
}

/** Whether the promise has settled, and how. */
async function state(p: Promise<unknown>): Promise<unknown> {
  const pending = Symbol('pending');
  const v = await Promise.race([p, settle().then(() => pending)]);
  return v === pending ? 'pending' : v;
}

describe('createMedia: what it refuses', () => {
  const el = () => new FakeMedia() as unknown as HTMLMediaElement;

  test('an element that is not a <video> or an <audio>', () => {
    expect(() =>
      createMedia({} as HTMLMediaElement, { frameRate: 25 })
    ).toThrow('createMedia: the element must be a <video> or an <audio>');
  });

  test('autoplay', () => {
    const e = new FakeMedia();
    e.autoplay = true;
    expect(() =>
      createMedia(e as unknown as HTMLMediaElement, { frameRate: 25 })
    ).toThrow(/autoplay, which plays it on its own clock/);
  });

  test('a <video> without a positive finite frameRate; an <audio> without one is on a 50 fps grid', () => {
    for (const frameRate of [undefined, 0, -1, NaN, Infinity]) {
      expect(() => createMedia(el(), { frameRate })).toThrow(
        /frameRate must be a finite number of frames per second above 0 for a <video>/
      );
    }
    const audio = new FakeMedia('audio');
    audio.load({ duration: 2 });
    const media = createMedia(audio as unknown as HTMLMediaElement);
    media.dispose();
  });

  test('frames that is not a whole number above 0', () => {
    for (const frames of [0, -3, 2.5, NaN]) {
      expect(() => createMedia(el(), { frameRate: 25, frames })).toThrow(
        /frames must be a whole number above 0/
      );
    }
  });

  test('an unknown option, sync and timeouts out of range', () => {
    expect(() => createMedia(el(), { frameRate: 25, fps: 1 } as never)).toThrow(
      TempoError
    );
    expect(() =>
      createMedia(el(), { frameRate: 25, sync: 'fast' as never })
    ).toThrow(/sync must be 'auto', 'catch-up' or 'none'/);
    expect(() => createMedia(el(), { frameRate: 25, timeoutMs: 0 })).toThrow(
      /timeoutMs must be a finite number of ms above 0/
    );
  });

  test('a timeoutMs longer than a timer keeps, before the element gets a target', () => {
    const e = el();
    for (const [timeoutMs, shown] of [
      [2 ** 31 - 0.5, '2147483647.5'],
      [2 ** 31, '2147483648'],
      [1e300, '1e+300'],
      [Infinity, 'Infinity'],
    ] as const) {
      let error: unknown;
      try {
        createMedia(e, { frameRate: 25, timeoutMs });
      } catch (thrown) {
        error = thrown;
      }
      expect(error).toBeInstanceOf(TempoError);
      expect((error as TempoError).code).toBe('build');
      expect((error as TempoError).message).toBe(
        `createMedia: timeoutMs must be a finite number of ms above 0 and at most 2147483647, got ${shown}`
      );
      expect(drawVerdict in e).toBe(false);
      expect(drawFailure in e).toBe(false);
    }
    // The same element takes a target after the refusals.
    createMedia(e, { frameRate: 25, timeoutMs: 1000 }).dispose();
  });

  test('renderTimeoutMs has no maximum, but is finite', () => {
    expect(() =>
      createMedia(el(), { frameRate: 25, renderTimeoutMs: Infinity })
    ).toThrow(
      'createMedia: renderTimeoutMs must be a finite number of ms above 0, got Infinity'
    );
    createMedia(el(), { frameRate: 25, renderTimeoutMs: 2 ** 31 }).dispose();
  });

  test('an element that already has a target, until that one is disposed', () => {
    const e = el();
    const first = createMedia(e, { frameRate: 25 });
    expect(() => createMedia(e, { frameRate: 25 })).toThrow(
      'createMedia: the element already has a target; dispose() it first'
    );
    first.dispose();
    createMedia(e, { frameRate: 25 }).dispose();
  });

  test('a stream: a duration that is not finite once metadata is there', async () => {
    const e = new FakeMedia();
    e.load({ duration: Infinity });
    expect(() =>
      createMedia(e as unknown as HTMLMediaElement, { frameRate: 25 })
    ).toThrow(/duration is Infinity: a stream/);
    expect(drawVerdict in e).toBe(false);
    // Metadata later: a failure that stands.
    const later = new FakeMedia();
    const media = createMedia(later as unknown as HTMLMediaElement, {
      frameRate: 25,
    });
    later.load({ duration: Infinity });
    expect(media.failure?.message).toMatch(/a stream, which has no frames/);
  });

  test('a value check at bind: any property but time, and a time that is not a finite number', () => {
    const media = createMedia(el(), { frameRate: 25 });
    Object.assign(media, { volume: 1 });
    const prog = createProgram();
    expect(() =>
      prog.place(set(media, { volume: 0 } as never), { at: 0 })
    ).toThrow(/a media target animates only time, not volume/);
    expect(() =>
      prog.place(set(media, { time: 'x' } as never), { at: 0 })
    ).toThrow(/time must be a finite number of ms/);
    media.dispose();
  });

  test('writes no attribute or style on a real element', async () => {
    const video = document.createElement('video');
    const before = video.outerHTML;
    const media = createMedia(video, { frameRate: 25 });
    const prog = createProgram();
    prog.place(set(media, { time: 400 }), { at: 0 });
    prog.update(0);
    await run(50);
    expect(video.outerHTML).toBe(before);
    expect(video.getAttribute('style')).toBe(null);
    media.dispose();
  });
});

describe('the target', () => {
  test('time is its one own property; element, duration and failure read through', async () => {
    const { el, media } = await loaded();
    expect(Object.keys(media)).toEqual(['time']);
    expect(media.element).toBe(el);
    expect(media.duration).toBe(4000);
    expect(media.failure).toBe(undefined);
    media.dispose();
  });

  test('duration is frames / frameRate × 1000 with frames, before any metadata', () => {
    const el = new FakeMedia();
    const media = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: 25,
      frames: 60,
    });
    expect(media.duration).toBe(2400);
    media.dispose();
  });

  test('drawVerdict and drawFailure are on the element, and on the target', async () => {
    const { el, media } = await loaded();
    const keyed = el as unknown as Record<symbol, unknown>;
    expect(typeof keyed[drawVerdict]).toBe('function');
    expect(drawFailure in el).toBe(true);
    expect(verdict(el)).toBe(
      (media as unknown as { [drawVerdict](): unknown })[drawVerdict]()
    );
    media.dispose();
  });

  test("the target's drawVerdict is its element's own key while it owns the element: a host tells a disposed target by it", async () => {
    const { el, media } = await loaded();
    const key = (t: object) => (t as Record<symbol, unknown>)[drawVerdict];
    expect(key(media)).toBe(key(el));
    expect(key(media)).toBe(key(media));
    media.dispose();
    expect(key(el)).toBe(undefined);
    const next = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: FPS,
    });
    expect(key(next)).toBe(key(el));
    expect(key(media)).not.toBe(key(el));
    next.dispose();
  });
});

describe('seek mode: the frame', () => {
  test('a draw seeks the centre of the frame floor(time × frameRate / 1000)', async () => {
    const { el, media } = await loaded();
    draw(media, 1000);
    await run(100);
    expect(el.seeks).toEqual([centre(25)]);
    draw(media, 1039.99);
    await run(100);
    expect(el.seeks).toEqual([centre(25)]);
    draw(media, 1040);
    await run(100);
    expect(el.seeks).toEqual([centre(25), centre(26)]);
    media.dispose();
  });

  test('a time a hair under a frame boundary is that frame (the ε)', async () => {
    const { el, media } = await loaded();
    draw(media, 3 * FRAME - 1e-9);
    await run(100);
    expect(el.seeks).toEqual([centre(3)]);
    media.dispose();
  });

  test('clamped to 0 and to the last frame: round(duration × frameRate) - 1, or frames - 1', async () => {
    const { el, media } = await loaded();
    draw(media, -500);
    await run(100);
    draw(media, 99_999);
    await run(100);
    expect(el.seeks).toEqual([centre(99)]);
    media.dispose();
    const withFrames = await loaded({ frames: 50 });
    draw(withFrames.media, 99_999);
    await run(100);
    expect(withFrames.el.seeks).toEqual([centre(49)]);
    withFrames.media.dispose();
  });

  test('a duration that is not a whole number of frames warns at metadata; with frames it does not', async () => {
    await loaded({}, 4.02);
    expect(warnings.join('\n')).toMatch(
      /4020 ms\) is 100\.50 frames at 25 fps, not a whole number; its last frame is taken as 99/
    );
    warnings.length = 0;
    await loaded({ frames: 100 }, 4.02);
    expect(warnings).toEqual([]);
    // Within 0.25 of a whole number: no warning.
    await loaded({}, 4.008);
    expect(warnings).toEqual([]);
  });

  test('a loop whose duration and frames / frameRate differ by more than half a frame warns; seek mode wraps at frames / frameRate', async () => {
    const el = new FakeMedia();
    el.loop = true;
    el.load({ duration: 4.1 });
    const media = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: FPS,
      frames: 100,
    });
    expect(warnings.join('\n')).toMatch(
      /loops by its duration \(4100 ms\), 102\.50 frames, while frames says 100/
    );
    await run(300);
    draw(media, 4000 + 2 * FRAME);
    await run(100);
    expect(el.seeks).toEqual([centre(0), centre(2)]);
    media.dispose();
  });
});

describe('seek mode: the two-frame rule', () => {
  test('after a load (a making on an element with data counts as one): no seek for four animation frames and 70 ms', async () => {
    const el = new FakeMedia();
    el.load({ duration: 4 });
    await runWithoutFrames(0);
    const media = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: FPS,
    });
    frames.frame();
    await settle();
    draw(media, 400);
    await settle();
    for (let i = 0; i < 3; i++) {
      frames.frame();
      await settle();
    }
    // Four frames, but not 70 ms.
    expect(el.seeks).toEqual([]);
    await runWithoutFrames(69);
    frames.frame();
    await settle();
    expect(el.seeks).toEqual([]);
    await runWithoutFrames(1);
    frames.frame();
    await settle();
    expect(el.seeks).toEqual([centre(10)]);
    media.dispose();
  });

  test('70 ms but not four frames: no seek', async () => {
    const el = new FakeMedia();
    el.load({ duration: 4 });
    await runWithoutFrames(0);
    const media = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: FPS,
    });
    // The making's own answer: the picture is rendered.
    frames.frame();
    await settle();
    draw(media, 400);
    await runWithoutFrames(500);
    frames.frame();
    frames.frame();
    await settle();
    expect(el.seeks).toEqual([]);
    frames.frame();
    await settle();
    expect(el.seeks).toEqual([centre(10)]);
    media.dispose();
  });

  test('made and first drawn in one task: the first record can be a showing, and with area waits eight frames from it', async () => {
    const el = new FakeMedia();
    el.load({ duration: 4 });
    await runWithoutFrames(0);
    const media = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: FPS,
    });
    draw(media, 400);
    await runWithoutFrames(500);
    for (let i = 0; i < 7; i++) frames.frame();
    await settle();
    expect(el.seeks).toEqual([]);
    frames.frame();
    await settle();
    expect(el.seeks).toEqual([centre(10)]);
    media.dispose();
  });

  test('a seek asked for before loadeddata waits for it, then for the load wait', async () => {
    const el = new FakeMedia();
    const media = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: FPS,
    });
    el.duration = 4;
    el.readyState = 1;
    el.dispatchEvent(new Event('loadedmetadata'));
    draw(media, 400);
    await run(200);
    expect(el.seeks).toEqual([]);
    el.readyState = 2;
    el.dispatchEvent(new Event('loadeddata'));
    await settle();
    for (let i = 0; i < 4; i++) frames.frame();
    await settle();
    expect(el.seeks).toEqual([]);
    await run(100);
    expect(el.seeks).toEqual([centre(10)]);
    media.dispose();
  });

  test('a source change (emptied, then loadeddata) is a load: four frames and 70 ms again', async () => {
    const { el, media } = await loaded();
    draw(media, 400);
    await run(200);
    el.empty();
    el.load({ duration: 4 });
    await settle();
    for (let i = 0; i < 3; i++) frames.frame();
    await settle();
    expect(el.seeks).toEqual([centre(10)]);
    await run(100);
    expect(el.seeks).toEqual([centre(10), centre(10)]);
    media.dispose();
  });

  test('the initial time is sought once data is there and the load wait has passed, frame 0 too: a load confirms no frame by itself', async () => {
    const el = new FakeMedia();
    el.load({ duration: 4 });
    const media = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: FPS,
    });
    // Four frames and 70 ms after the making (its load), not before.
    for (let i = 0; i < 4; i++) {
      frames.frame();
      await settle();
    }
    expect(el.seeks).toEqual([]);
    await run(300);
    expect(el.seeks).toEqual([centre(0)]);
    // A record of frame 0 then starts no work: the seek showed it.
    draw(media, 10);
    const v = verdict(el);
    await run(100);
    expect(el.seeks).toEqual([centre(0)]);
    expect(await v).toBe(undefined);
    media.dispose();
  });

  test('the initial time of a target made before data is sought after loadeddata', async () => {
    const el = new FakeMedia();
    const media = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: FPS,
    });
    media.time = 400;
    await run(200);
    expect(el.seeks).toEqual([]);
    el.load({ duration: 4 });
    await run(300);
    expect(el.seeks).toEqual([centre(10)]);
    media.dispose();
  });

  test('a verdict resolves two animation frames after seeked, not before', async () => {
    const { el, media } = await loaded();
    draw(media, 400);
    const v = verdict(el);
    await runWithoutFrames(el.seekMs);
    expect(el.seeking).toBe(false);
    expect(await state(v)).toBe('pending');
    frames.frame();
    await settle();
    expect(await state(v)).toBe('pending');
    frames.frame();
    await settle();
    expect(await state(v)).toBe(undefined);
    media.dispose();
  });

  test('a seek two animation frames after the last seeked starts at once', async () => {
    const { el, media } = await loaded();
    draw(media, 400);
    await runWithoutFrames(el.seekMs);
    frames.frame();
    frames.frame();
    await settle();
    draw(media, 800);
    await settle();
    expect(el.seeks).toEqual([centre(10), centre(20)]);
    media.dispose();
  });

  test("no seek within two animation frames of the element's last pause", async () => {
    const { el, media } = await loaded();
    await el.play();
    el.pause();
    await runWithoutFrames(0);
    draw(media, 400);
    await settle();
    expect(el.seeks).toEqual([]);
    frames.frame();
    await settle();
    expect(el.seeks).toEqual([]);
    frames.frame();
    await settle();
    expect(el.seeks).toEqual([centre(10)]);
    media.dispose();
  });

  test('a seek-mode draw on a playing clip pauses it first, then waits two frames', async () => {
    const { el, media } = await loaded();
    await el.play();
    draw(media, 400);
    await settle();
    expect(el.paused).toBe(true);
    expect(el.seeks).toEqual([]);
    await run(50);
    expect(el.seeks).toEqual([centre(10)]);
    media.dispose();
  });
});

describe('a showing', () => {
  /** A loaded target whose element was hidden at its last record. */
  async function hiddenThenShown() {
    const { el, media } = await loaded();
    draw(media, 400);
    await run(300);
    el.visible = false;
    draw(media, 400);
    await run(100);
    el.visible = true;
    return { el, media };
  }

  test('checkVisibility is read with checkOpacity and checkVisibilityCSS', async () => {
    const { el, media } = await loaded();
    draw(media, 400);
    await settle();
    expect(el.visibilityOptions).toEqual({
      checkOpacity: true,
      checkVisibilityCSS: true,
    });
    media.dispose();
  });

  test('a record that can be a showing holds its seek until its own answer; with area, eight frames and 70 ms from the record', async () => {
    const { el, media } = await hiddenThenShown();
    frames.hold = true;
    draw(media, 800);
    await settle();
    for (let i = 0; i < 12; i++) frames.frame();
    await runWithoutFrames(100);
    // No answer yet: no seek, however many frames.
    expect(el.seeks).toEqual([centre(10)]);
    frames.hold = false;
    frames.release();
    await settle();
    // The answer has area: a showing counted from the record, long past.
    frames.frame();
    await settle();
    expect(el.seeks).toEqual([centre(10), centre(20)]);
    media.dispose();
  });

  test('a showing counts eight frames from its record', async () => {
    const { el, media } = await hiddenThenShown();
    draw(media, 800);
    await runWithoutFrames(100);
    for (let i = 0; i < 7; i++) {
      frames.frame();
      await settle();
    }
    expect(el.seeks).toEqual([centre(10)]);
    frames.frame();
    await settle();
    expect(el.seeks).toEqual([centre(10), centre(20)]);
    media.dispose();
  });

  test('an answer with no area releases the seek with no showing wait', async () => {
    const { el, media } = await hiddenThenShown();
    el.area = false;
    draw(media, 800);
    await runWithoutFrames(100);
    frames.frame();
    await settle();
    expect(el.seeks).toEqual([centre(10), centre(20)]);
    media.dispose();
  });

  test('an older answer arriving late does not settle a newer record', async () => {
    const { el, media } = await hiddenThenShown();
    frames.hold = true;
    draw(media, 800);
    await settle();
    frames.frame();
    await settle();
    await runWithoutFrames(5);
    // A newer record before the older answer: it asks anew.
    draw(media, 1200);
    await settle();
    frames.release();
    frames.hold = false;
    await runWithoutFrames(200);
    expect(el.seeks).toEqual([centre(10)]);
    frames.frame();
    await settle();
    // Its own answer has come: a showing counted from it.
    for (let i = 0; i < 8; i++) {
      frames.frame();
      await settle();
    }
    expect(el.seeks).toEqual([centre(10), centre(30)]);
    media.dispose();
  });

  test('a record after a rendered one seeks without waiting for its answer', async () => {
    const { el, media } = await loaded();
    draw(media, 400);
    await run(300);
    frames.hold = true;
    draw(media, 800);
    await settle();
    expect(el.seeks).toEqual([centre(10), centre(20)]);
    frames.hold = false;
    media.dispose();
  });

  test('a record while hidden does not wait, and a showing with no seek holds no verdict and voids nothing', async () => {
    const { el, media } = await loaded();
    el.visible = false;
    draw(media, 400);
    const v = verdict(el);
    await run(300);
    expect(await v).toBe(undefined);
    el.visible = true;
    draw(media, 400);
    expect(verdict(el)).toBe(v);
    await run(300);
    expect(el.seeks).toEqual([centre(10)]);
    media.dispose();
  });

  test('a detached element is not rendered: no wait for an answer', async () => {
    const { el, media } = await loaded();
    el.isConnected = false;
    draw(media, 400);
    await run(100);
    expect(el.seeks).toEqual([centre(10)]);
    expect(frames.observing).toBe(0);
    media.dispose();
  });

  test('a holding record without an answer fails under renderTimeoutMs, naming the wait before the seek', async () => {
    const { el, media } = await loaded({ renderTimeoutMs: 400 });
    el.visible = false;
    draw(media, 400);
    await run(300);
    el.visible = true;
    frames.hold = true;
    draw(media, 800);
    const v = verdict(el);
    await runWithoutFrames(500);
    expect((await v)?.message).toBe(
      'media: no animation frame came for 400 ms while waiting before the seek'
    );
    frames.hold = false;
    media.dispose();
  });
});

describe('seek mode: verdicts belong to work', () => {
  test('a draw of the frame shown starts no work and gives the standing promise: the same one frame after frame', async () => {
    const { el, media } = await loaded();
    draw(media, 400);
    const first = verdict(el);
    await run(100);
    expect(await first).toBe(undefined);
    for (let i = 0; i < 5; i++) {
      draw(media, 400 + i);
      expect(verdict(el)).toBe(first);
      await run(20);
    }
    expect(el.seeks).toEqual([centre(10)]);
    media.dispose();
  });

  test('repeated captures of one draw give the same promise; a capture starts nothing new', async () => {
    const { el, media } = await loaded();
    draw(media, 400);
    const a = verdict(el);
    expect(verdict(el)).toBe(a);
    expect(verdict(el)).toBe(a);
    await run(100);
    expect(el.seeks).toEqual([centre(10)]);
    media.dispose();
  });

  test('before the first draw: one promise, resolved with undefined', async () => {
    const { el, media } = await loaded();
    const a = verdict(el);
    expect(verdict(el)).toBe(a);
    expect(await a).toBe(undefined);
    media.dispose();
  });

  test('draws in one turn are one record: only the last is acted on', async () => {
    const { el, media } = await loaded();
    draw(media, 400);
    draw(media, 800);
    draw(media, 1200);
    await run(100);
    expect(el.seeks).toEqual([centre(30)]);
    media.dispose();
  });

  test('latest-wins: one seek in flight, at most one queued; a superseded queued draw settles with its replacement', async () => {
    const { el, media } = await loaded();
    el.seekMs = 200;
    draw(media, 400);
    const running = verdict(el);
    await run(40);
    draw(media, 800);
    const queued = verdict(el);
    await settle();
    draw(media, 1200);
    const replacement = verdict(el);
    expect(replacement).toBe(queued);
    await run(150);
    expect(await state(running)).toBe('pending');
    expect(await state(queued)).toBe('pending');
    await run(200);
    expect(await running).toBe(undefined);
    expect(await state(queued)).toBe('pending');
    await run(300);
    expect(await queued).toBe(undefined);
    expect(el.seeks).toEqual([centre(10), centre(30)]);
    media.dispose();
  });

  test('a superseded record whose replacement needs no seek: the frame the running seek fetches', async () => {
    const { el, media } = await loaded();
    el.seekMs = 200;
    draw(media, 400);
    const running = verdict(el);
    await run(40);
    draw(media, 800);
    const queued = verdict(el);
    expect(queued).not.toBe(running);
    await settle();
    draw(media, 400);
    expect(verdict(el)).toBe(running);
    await run(400);
    expect(await queued).toBe(undefined);
    expect(el.seeks).toEqual([centre(10)]);
    media.dispose();
  });

  test('a capture for a frame a running seek fetches settles with that seek', async () => {
    const { el, media } = await loaded();
    draw(media, 400);
    const a = verdict(el);
    await settle();
    draw(media, 401);
    expect(verdict(el)).toBe(a);
    await run(100);
    expect(await a).toBe(undefined);
    media.dispose();
  });

  test('a program: export-style draws, the verdict captured in the seek turn', async () => {
    const { el, media } = await loaded();
    const prog = createProgram();
    prog.place(mediaTime(media, { from: 0, to: 4000 }), { at: 0 });
    prog.update(1000);
    const v = verdict(el);
    await run(100);
    expect(await v).toBe(undefined);
    expect(el.seeks).toEqual([centre(25)]);
    prog.update(1000);
    expect(verdict(el)).toBe(v);
    media.dispose();
  });
});

describe('seek mode: before metadata', () => {
  test('a draw before metadata waits for it, then seeks', async () => {
    const el = new FakeMedia();
    const media = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: FPS,
    });
    draw(media, 400);
    const v = verdict(el);
    await run(100);
    expect(await state(v)).toBe('pending');
    el.load({ duration: 4 });
    await run(200);
    expect(await v).toBe(undefined);
    expect(el.seeks).toEqual([centre(10)]);
    media.dispose();
  });

  test('data that never comes fails the draw after timeoutMs', async () => {
    const el = new FakeMedia();
    const media = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: FPS,
      timeoutMs: 500,
    });
    draw(media, 400);
    const v = verdict(el);
    await run(480);
    expect(await state(v)).toBe('pending');
    await run(40);
    expect((await v)?.message).toBe(
      'media: no data (loadeddata) within 500 ms'
    );
    expect(media.failure).toBe(await v);
    media.dispose();
  });

  test('no draw and no metadata: nothing fails', async () => {
    const el = new FakeMedia();
    const media = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: FPS,
      timeoutMs: 500,
    });
    await run(1000);
    expect(media.failure).toBe(undefined);
    media.dispose();
  });
});

describe('seek mode: deadlines', () => {
  test('the longest timeoutMs keeps a draw waiting for data', async () => {
    const el = new FakeMedia();
    const media = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: FPS,
      timeoutMs: 2 ** 31 - 1,
    });
    draw(media, 400);
    const v = verdict(el);
    await run(1000);
    expect(await state(v)).toBe('pending');
    expect(media.failure).toBe(undefined);
    el.load({ duration: 4 });
    await run(300);
    expect(await v).toBe(undefined);
    media.dispose();
  });

  test('a renderTimeoutMs of 2 ** 31 waits out ticks without a frame, and the seek shows', async () => {
    const { el, media } = await loaded({ renderTimeoutMs: 2 ** 31 });
    draw(media, 400);
    const v = verdict(el);
    await runWithoutFrames(500);
    expect(await state(v)).toBe('pending');
    await run(100);
    expect(await v).toBe(undefined);
    media.dispose();
  });

  test('a seek that does not reach seeked within timeoutMs fails, naming it', async () => {
    const { el, media } = await loaded({ timeoutMs: 300 });
    el.seekMs = 10_000;
    draw(media, 400);
    const v = verdict(el);
    await run(320);
    const failure = await v;
    expect(failure?.code).toBe('draw');
    expect(failure?.message).toBe(
      'media: the seek to frame 10 did not reach seeked within 300 ms'
    );
    expect(media.failure).toBe(failure);
    expect((el as unknown as Record<symbol, unknown>)[drawFailure]).toBe(
      failure
    );
    media.dispose();
  });

  test('no animation frame for renderTimeoutMs, in 50 ms ticks, after seeked: a failure naming that wait', async () => {
    const { el, media } = await loaded({ renderTimeoutMs: 400 });
    draw(media, 400);
    const v = verdict(el);
    await runWithoutFrames(380);
    expect(await state(v)).toBe('pending');
    await runWithoutFrames(100);
    expect((await v)?.message).toBe(
      'media: no animation frame came for 400 ms while waiting after seeked'
    );
    media.dispose();
  });

  test('before the seek: the wait that ran out is named', async () => {
    const { el, media } = await loaded({ renderTimeoutMs: 400 });
    await el.play();
    el.pause();
    await runWithoutFrames(0);
    draw(media, 400);
    const v = verdict(el);
    await runWithoutFrames(500);
    expect((await v)?.message).toBe(
      'media: no animation frame came for 400 ms while waiting before the seek'
    );
    expect(el.seeks).toEqual([]);
    media.dispose();
  });

  test('each animation frame starts the count again: slow frames are no failure', async () => {
    const { el, media } = await loaded({ renderTimeoutMs: 400 });
    el.seekMs = 30;
    draw(media, 400);
    const v = verdict(el);
    await run(1000, 300);
    expect(await v).toBe(undefined);
    media.dispose();
  });

  test('a hidden page fails a wait at once', async () => {
    const { el, media } = await loaded();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    draw(media, 400);
    const v = verdict(el);
    await runWithoutFrames(el.seekMs + 1);
    expect((await v)?.message).toBe(
      'media: the page is hidden, so no animation frame comes after seeked'
    );
    media.dispose();
  });

  test('timers are cancelled on completion and on disposal', async () => {
    const { el, media } = await loaded();
    draw(media, 400);
    await run(200);
    expect(vi.getTimerCount()).toBe(0);
    el.seekMs = 5000;
    draw(media, 800);
    await run(100);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    media.dispose();
    expect(frames.waiting).toBe(0);
    // The element's own seeked is still to come; nothing of the target's.
    await runWithoutFrames(5000);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('seek mode: failures', () => {
  test.each([
    [Object.create(null), 'a thrown object whose message cannot be read'],
    [undefined, 'undefined'],
    [new DOMException('busy', 'InvalidStateError'), 'InvalidStateError: busy'],
    [new Error(), 'Error'],
    [Object.assign(new Error('busy'), { name: '' }), 'busy'],
    [Object.assign(new Error('busy'), { toString: () => 'custom' }), 'custom'],
  ])(
    'a seek that throws keeps the thrown value as the cause (case %#)',
    async (cause, message) => {
      const { el, media } = await loaded();
      vi.spyOn(el, 'currentTime', 'set').mockImplementation(() => {
        throw cause;
      });
      await el.play();
      draw(media, 400);
      const v = verdict(el);
      await run(100);
      const failure = media.failure;
      expect(failure?.code).toBe('draw');
      expect(failure?.message).toBe(
        `media: the seek to frame 10 threw: ${message}`
      );
      expect(Object.hasOwn(failure!, 'cause')).toBe(true);
      expect(failure?.cause).toBe(cause);
      expect(await v).toBe(failure);
      media.dispose();
    }
  );

  test('a failed seek is not queued again by itself; its failure stands until the next record', async () => {
    const { el, media } = await loaded({ timeoutMs: 300 });
    el.seekMs = 10_000;
    draw(media, 400);
    const v = verdict(el);
    await run(320);
    const failure = await v;
    expect(failure).toBeInstanceOf(TempoError);
    await run(1000);
    expect(el.seeks).toEqual([centre(10)]);
    expect(verdict(el)).toBe(v);
    expect(media.failure).toBe(failure);
    // The element's own seek ends at last; then the next record seeks.
    await run(9000);
    el.seekMs = 30;
    draw(media, 400);
    const next = verdict(el);
    expect(next).not.toBe(v);
    // Acted on in the turn's microtask: the failure stood until then.
    await settle();
    expect(media.failure).toBe(undefined);
    await run(10_000);
    expect(await next).toBe(undefined);
    media.dispose();
  });

  test('an error event publishes the failure and never queues the record again', async () => {
    const { el, media } = await loaded();
    el.seekMs = 200;
    draw(media, 400);
    const v = verdict(el);
    await run(50);
    el.fail('decode failed');
    expect((await v)?.message).toBe('media: the element failed: decode failed');
    expect(media.failure).toBe(await v);
    await run(500);
    expect(el.seeks).toEqual([centre(10)]);
    media.dispose();
  });

  test('emptied (a source change) queues the last record once', async () => {
    const { el, media } = await loaded();
    draw(media, 400);
    await run(100);
    el.empty();
    const v = verdict(el);
    await run(100);
    expect(await state(v)).toBe('pending');
    el.load({ duration: 4 });
    await run(200);
    expect(await v).toBe(undefined);
    expect(el.seeks).toEqual([centre(10), centre(10)]);
    media.dispose();
  });

  test('a seeking the target did not make queues the last record once', async () => {
    const { el, media } = await loaded();
    draw(media, 400);
    await run(100);
    el.foreignSeek(3);
    await run(200);
    expect(el.seeks).toEqual([centre(10), centre(10)]);
    expect(media.failure).toBe(undefined);
    media.dispose();
  });

  test('a seek the target did not make, with readyState dropping during it, is followed by its own seek', async () => {
    const { el, media } = await loaded();
    draw(media, 400);
    await run(200);
    el.readyState = 1;
    el.foreignSeek(3);
    await run(10);
    el.readyState = 2;
    await run(300);
    expect(el.seeks).toEqual([centre(10), centre(10)]);
    media.dispose();
  });

  test('a second void before that seek confirms publishes the failure', async () => {
    const { el, media } = await loaded();
    draw(media, 400);
    await run(100);
    el.seekMs = 200;
    el.foreignSeek(3);
    await run(20);
    el.foreignSeek(2);
    await run(20);
    expect(media.failure?.message).toMatch(
      /the frame shown was lost twice before a seek showed it again: a seek the target did not make/
    );
    media.dispose();
  });

  test('a void during a seek, with a newer record queued: the queued record is sought, the running seek forwards to it', async () => {
    const { el, media } = await loaded();
    el.seekMs = 200;
    draw(media, 400);
    const running = verdict(el);
    await run(40);
    draw(media, 800);
    const queued = verdict(el);
    await settle();
    el.empty();
    el.load({ duration: 4 });
    await run(1000);
    expect(await running).toBe(undefined);
    expect(await queued).toBe(undefined);
    expect(el.seeks.at(-1)).toBe(centre(20));
    media.dispose();
  });

  test('a void during a seek with none queued: the running seek is made again for the last record', async () => {
    const { el, media } = await loaded();
    el.seekMs = 200;
    draw(media, 400);
    const running = verdict(el);
    await run(40);
    el.empty();
    el.load({ duration: 4 });
    await run(1000);
    expect(await running).toBe(undefined);
    expect(el.seeks).toEqual([centre(10), centre(10)]);
    media.dispose();
  });
});

describe('disposal', () => {
  test('takes the keys off the element; pending work resolves as a failure; later captures give one promise resolved undefined', async () => {
    const { el, media } = await loaded();
    el.seekMs = 500;
    draw(media, 400);
    const pending = verdict(el);
    await run(40);
    const own = media as unknown as { [drawVerdict](): Promise<unknown> };
    media.dispose();
    expect((await pending)?.message).toBe(
      'media: the target was disposed before its seek showed'
    );
    expect(drawVerdict in el).toBe(false);
    expect(drawFailure in el).toBe(false);
    const after = own[drawVerdict]();
    expect(own[drawVerdict]()).toBe(after);
    expect(await after).toBe(undefined);
    expect(media.failure).toBe(undefined);
    media.dispose();
  });

  test("an old owner's late seeked does not touch a later owner", async () => {
    const { el, media } = await loaded();
    el.seekMs = 300;
    draw(media, 400);
    await run(40);
    media.dispose();
    const next = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: FPS,
    });
    draw(next, 800);
    const v = verdict(el);
    await run(1000);
    expect(await v).toBe(undefined);
    expect(next.failure).toBe(undefined);
    expect(el.seeks).toEqual([centre(10), centre(20)]);
    next.dispose();
  });

  test('a draw after disposal does nothing', async () => {
    const { el, media } = await loaded();
    media.dispose();
    draw(media, 400);
    await run(100);
    expect(el.seeks).toEqual([]);
  });
});

describe('a target made while the element is seeking', () => {
  test("made on an element whose seek dropped readyState to 1: the data comes at that seek's seeked, then the load wait, then the target's seek", async () => {
    const el = new FakeMedia();
    el.seekDropsData = true;
    el.seekMs = 100;
    el.load({ duration: 4 });
    await runWithoutFrames(0);
    el.pageSeek(1);
    expect(el.readyState).toBe(1);
    const media = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: FPS,
    });
    draw(media, 400);
    const v = verdict(el);
    // The page's seeked comes at 100 ms; four frames and 70 ms after it.
    await run(150);
    expect(el.seeks).toEqual([]);
    await run(250);
    expect(el.seeks).toEqual([centre(10)]);
    expect(await state(v)).toBe(undefined);
    expect(media.failure).toBe(undefined);
    media.dispose();
  });

  test("a dispose and a make in one task while the old target's seek is in flight (an export's rewind): the new target's seek follows it", async () => {
    const { el, media } = await loaded();
    el.seekDropsData = true;
    el.seekMs = 100;
    draw(media, 400);
    await run(40);
    expect(el.seeking).toBe(true);
    expect(el.readyState).toBe(1);
    media.dispose();
    const next = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: FPS,
    });
    draw(next, 800);
    const v = verdict(el);
    await run(1000);
    expect(await state(v)).toBe(undefined);
    expect(next.failure).toBe(undefined);
    expect(el.seeks).toEqual([centre(10), centre(20)]);
    next.dispose();
  });

  test("the seeking of a seek in flight at the making comes after it: no loss, so a page's seek after it is a first loss, not a failure", async () => {
    const { el, media } = await loaded();
    el.seekDropsData = true;
    el.seekMs = 100;
    draw(media, 400);
    await settle();
    // The old target's seek is set; its seeking is still to come.
    expect(el.seeks).toEqual([centre(10)]);
    media.dispose();
    const next = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: FPS,
    });
    draw(next, 800);
    const v = verdict(el);
    await run(120);
    el.foreignSeek(2);
    await run(1000);
    expect(next.failure).toBe(undefined);
    expect(await state(v)).toBe(undefined);
    expect(el.seeks.at(-1)).toBe(centre(20));
    next.dispose();
  });

  test("the exemption ends at that seek's seeked: a page's seek after the target's frame has shown is a loss, and the target seeks its frame again", async () => {
    const { el, media } = await loaded();
    el.seekDropsData = true;
    el.seekMs = 100;
    draw(media, 400);
    await settle();
    expect(el.seeks).toEqual([centre(10)]);
    media.dispose();
    const next = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: FPS,
    });
    draw(next, 800);
    await run(1000);
    expect(el.seeks).toEqual([centre(10), centre(20)]);
    expect(await state(verdict(el))).toBe(undefined);
    // Frame 20 is shown and settled; the page moves the element away.
    el.foreignSeek(2);
    await run(1000);
    expect(el.seeks).toEqual([centre(10), centre(20), centre(20)]);
    expect(next.failure).toBe(undefined);
    next.dispose();
  });

  test('a seek in flight at the making that never reaches seeked fails the draw after timeoutMs, naming it', async () => {
    const el = new FakeMedia();
    el.seekDropsData = true;
    el.seekMs = 60_000;
    el.load({ duration: 4 });
    await runWithoutFrames(0);
    el.pageSeek(1);
    const media = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: FPS,
      timeoutMs: 1000,
    });
    draw(media, 400);
    const v = verdict(el);
    await runWithoutFrames(1100);
    expect((await v)?.message).toBe(
      "media: no data within 1000 ms: the element's seek in flight did not reach seeked"
    );
    media.dispose();
  });
});

describe('mediaTime', () => {
  test('a linear fromTo on time at 1×, its duration |to − from|', async () => {
    const { el, media } = await loaded();
    const anim = mediaTime(media, { from: 1000, to: 3000 });
    expect(anim.duration).toBe(2000);
    const back = mediaTime(media, { from: 3000, to: 1000 });
    expect(back.duration).toBe(2000);
    const prog = createProgram();
    prog.place(anim, { at: 0 });
    prog.update(500);
    expect(media.time).toBe(1500);
    media.dispose();
    void el;
  });

  test('equal ends are refused, pointing to set() for a hold', async () => {
    const { media } = await loaded();
    expect(() => mediaTime(media, { from: 400, to: 400 })).toThrow(
      'mediaTime: from and to are both 400 ms, which plays nothing; hold a frame with set(media, { time: 400 })'
    );
    media.dispose();
  });

  test('to defaults to the duration only when createMedia() was given frames', async () => {
    const { media } = await loaded({ frames: 50 });
    expect(mediaTime(media).duration).toBe(2000);
    media.dispose();
    const without = await loaded();
    expect(() => mediaTime(without.media)).toThrow(
      'mediaTime: to is required; it defaults to the duration only when createMedia() was given frames'
    );
    without.media.dispose();
  });

  test('in a timeline beside other tracks', async () => {
    const { media } = await loaded();
    const tl = timeline().add(mediaTime(media, { to: 2000 }));
    expect(tl.duration).toBe(2000);
    media.dispose();
  });
});

describe('verdicts and recovery (review, round 1)', () => {
  test('a record before data after a source change, with a seek queued, is the frame sought and its verdict', async () => {
    const el = new FakeMedia();
    el.seekMs = 200;
    el.load({ duration: 4 });
    const media = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: FPS,
    });
    await run(100);
    draw(media, 400);
    await run(150);
    draw(media, 800);
    await settle();
    el.empty();
    await run(50);
    draw(media, 1200);
    const v = verdict(el);
    await run(50);
    el.load({ duration: 4 });
    await run(1500);
    expect(await v).toBe(undefined);
    expect(el.seeks.at(-1)).toBe(centre(30));
    expect(el.currentTime).toBe(centre(30));
    media.dispose();
  });

  test('a re-queued record that needs no seek ends the first loss: a later source change is a first loss again', async () => {
    const { el, media } = await loaded();
    draw(media, 10);
    expect(await verdict(el)).toBe(undefined);
    for (let i = 0; i < 3; i++) {
      el.empty();
      await run(50);
      el.load({ duration: 4 });
      await run(400);
      expect(media.failure).toBe(undefined);
    }
    draw(media, 10);
    expect(await verdict(el)).toBe(undefined);
    media.dispose();
  });

  test('a stream found after the making fails a later capture at once', async () => {
    const el = new FakeMedia();
    const media = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: FPS,
      timeoutMs: 100,
      renderTimeoutMs: 100,
    });
    el.load({ duration: Infinity });
    draw(media, 400);
    const p = verdict(el);
    await run(200);
    expect((await p)?.message).toMatch(/a stream, which has no frames/);
    media.dispose();
  });

  test("a seek someone else makes that never reaches seeked: the re-queued record's verdict fails by timeoutMs", async () => {
    const { el, media } = await loaded({
      timeoutMs: 100,
      renderTimeoutMs: 100,
    });
    draw(media, 400);
    await run(200);
    el.seekMs = 10_000;
    el.foreignSeek(3);
    const p = verdict(el);
    await run(400);
    expect((await p)?.message).toMatch(
      /^media: the element's seek in flight did not reach seeked within 100 ms/
    );
    media.dispose();
  });

  test("a queued record behind the target's own seek that never reaches seeked fails by timeoutMs too", async () => {
    const { el, media } = await loaded({
      timeoutMs: 100,
      renderTimeoutMs: 100,
    });
    el.seekMs = 10_000;
    draw(media, 400);
    const p1 = verdict(el);
    await run(32);
    draw(media, 800);
    const p2 = verdict(el);
    await run(600);
    expect((await p1)?.message).toMatch(/did not reach seeked within 100 ms/);
    expect((await p2)?.message).toMatch(/seek in flight did not reach seeked/);
    media.dispose();
  });

  test("a capture in the draw's turn starts no seek, and only the turn's last record acts", async () => {
    const { el, media } = await loaded();
    draw(media, 400);
    const first = verdict(el);
    expect(el.seeks).toEqual([]);
    draw(media, 800);
    const last = verdict(el);
    expect(el.seeks).toEqual([]);
    expect(last).toBe(first);
    await run(300);
    expect(el.seeks).toEqual([centre(20)]);
    expect(await first).toBe(undefined);
    media.dispose();
  });

  test('a capture before the act gives the same promise as one after it', async () => {
    const { el, media } = await loaded();
    draw(media, 400);
    const before = verdict(el);
    await settle();
    expect(verdict(el)).toBe(before);
    expect(await state(before)).toBe('pending');
    await run(300);
    expect(await before).toBe(undefined);
    media.dispose();
  });

  test('a superseded queued verdict stays pending until the running seek that services it shows', async () => {
    const { el, media } = await loaded();
    el.seekMs = 200;
    draw(media, 400);
    const running = verdict(el);
    await run(40);
    draw(media, 800);
    const queued = verdict(el);
    await settle();
    draw(media, 400);
    expect(verdict(el)).toBe(running);
    await run(100);
    expect(await state(queued)).toBe('pending');
    expect(await state(running)).toBe('pending');
    await run(300);
    expect(await queued).toBe(undefined);
    media.dispose();
  });

  test("after a seek someone else makes, the target's seek waits for its seeked and two more frames", async () => {
    const { el, media } = await loaded();
    el.seekMs = 100;
    el.foreignSeek(3);
    await runWithoutFrames(0);
    // The void re-queues the last record (the initial time, frame 0); a new one asks for frame 10.
    draw(media, 400);
    await run(96);
    expect(el.seeks).toEqual([]);
    // The foreign seeked comes at 100 ms: two frames after it, not before.
    await runWithoutFrames(5);
    frames.frame();
    await settle();
    expect(el.seeks).toEqual([]);
    frames.frame();
    await settle();
    expect(el.seeks).toEqual([centre(10)]);
    media.dispose();
  });

  test('a seek-mode draw on a playing clip: the pause, two frames, then the seek', async () => {
    const { el, media } = await loaded();
    await el.play();
    draw(media, 400);
    await settle();
    expect(el.paused).toBe(true);
    frames.frame();
    await settle();
    expect(el.seeks).toEqual([]);
    frames.frame();
    await settle();
    expect(el.seeks).toEqual([centre(10)]);
    media.dispose();
  });

  test('an old answer cannot start a newer seek after its frame and ms waits have passed (Sol)', async () => {
    let answer!: (entries: unknown[]) => void;
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(cb: (entries: unknown[]) => void) {
          answer = cb;
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    const el = new FakeMedia();
    el.visible = false;
    el.load({ duration: 4 });
    const media = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: FPS,
    });
    await run(300);
    el.seeks.length = 0;
    draw(media, 400);
    await run(200);
    el.visible = true;
    draw(media, 800);
    await settle();
    const oldTime = performance.now() + 1;
    await runWithoutFrames(16);
    draw(media, 1200);
    await settle();
    await run(200);
    answer([
      {
        target: el,
        time: oldTime,
        isIntersecting: true,
        intersectionRect: { width: 10, height: 10 },
      },
    ]);
    await settle();
    expect(el.seeks).toEqual([centre(10)]);
    media.dispose();
  });

  test("an older answer with no area after a newer record does not release it: the newer one's own answer with area makes the showing", async () => {
    let answer!: (entries: unknown[]) => void;
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(cb: (entries: unknown[]) => void) {
          answer = cb;
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    const el = new FakeMedia();
    el.load({ duration: 4 });
    const media = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: FPS,
    });
    const entry = (time: number, area: boolean) => ({
      target: el,
      time,
      isIntersecting: area,
      intersectionRect: { width: area ? 10 : 0, height: area ? 10 : 0 },
    });
    answer([entry(performance.now(), true)]);
    await run(300);
    el.seeks.length = 0;
    el.visible = false;
    draw(media, 400);
    await run(200);
    el.visible = true;
    draw(media, 800);
    await settle();
    const older = performance.now();
    await runWithoutFrames(5);
    draw(media, 1200);
    await settle();
    // The older record's answer, without area: not the newer record's.
    answer([entry(older, false)]);
    await settle();
    frames.frame();
    await settle();
    frames.frame();
    await settle();
    expect(el.seeks).toEqual([centre(10)]);
    // The newer record's own answer, with area: eight frames from it.
    answer([entry(performance.now(), true)]);
    await runWithoutFrames(100);
    for (let i = 0; i < 5; i++) {
      frames.frame();
      await settle();
    }
    expect(el.seeks).toEqual([centre(10)]);
    frames.frame();
    await settle();
    expect(el.seeks).toEqual([centre(10), centre(30)]);
    media.dispose();
  });
});

describe('captures and the initial seek (review, round 2)', () => {
  test('a capture then dispose() in the same task: the reserved seek settles with the disposal failure', async () => {
    const { el, media } = await loaded();
    draw(media, 400);
    const v = verdict(el);
    media.dispose();
    await run(400);
    expect((await v)?.message).toBe(
      'media: the target was disposed before its seek showed'
    );
    expect(el.seeks).toEqual([]);
  });

  test('before data: a capture then dispose() in the same task settles too', async () => {
    const el = new FakeMedia();
    const media = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: FPS,
    });
    draw(media, 400);
    const v = verdict(el);
    media.dispose();
    await run(400);
    expect((await v)?.message).toMatch(/disposed/);
  });

  test('a capture before any draw gives the initial seek’s verdict, pending until it shows', async () => {
    const el = new FakeMedia();
    el.seekMs = 100;
    el.load({ duration: 4 });
    await runWithoutFrames(0);
    const media = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: FPS,
    });
    const v = verdict(el);
    expect(await state(v)).toBe('pending');
    await run(400);
    expect(await v).toBe(undefined);
    expect(el.seeks).toEqual([centre(0)]);
    expect(verdict(el)).toBe(v);
    media.dispose();
  });

  test('a re-queue before any draw seeks the initial time the author set', async () => {
    const el = new FakeMedia();
    const media = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: FPS,
    });
    media.time = 1000;
    el.load({ duration: 4 });
    await run(300);
    expect(el.seeks).toEqual([centre(25)]);
    el.empty();
    await run(50);
    el.load({ duration: 4 });
    await run(400);
    expect(el.seeks).toEqual([centre(25), centre(25)]);
    media.dispose();
  });

  test('a loadeddata listener added before the target that draws first: the initial seek is made all the same', async () => {
    const el = new FakeMedia();
    let media!: Media;
    let v!: Promise<TempoError | undefined>;
    el.addEventListener('loadeddata', () => {
      draw(media, 0);
      v = verdict(el);
    });
    media = createMedia(el as unknown as HTMLMediaElement, { frameRate: FPS });
    el.load({ duration: 4 });
    await run(400);
    expect(el.seeks).toEqual([centre(0)]);
    expect(await v).toBe(undefined);
    media.dispose();
  });

  test('with no IntersectionObserver, an older waiting seek can’t start ahead of a record’s own: its capture settles with its frame', async () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    const el = new FakeMedia();
    el.seekMs = 100;
    el.load({ duration: 4 });
    await runWithoutFrames(0);
    const media = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: FPS,
    });
    // The initial seek waits the load's four frames and 70 ms.
    await run(30, 5);
    await runWithoutFrames(50);
    draw(media, 1200);
    const v = verdict(el);
    await settle();
    expect(verdict(el)).toBe(v);
    for (let i = 0; i < 40; i++) {
      await run(16);
      if ((await state(v)) !== 'pending') break;
    }
    expect(await v).toBe(undefined);
    expect(el.currentTime).toBe(centre(30));
    expect(el.seeks).toEqual([centre(30)]);
    media.dispose();
  });

  test('while the element’s error stands, a record seeks nothing and its verdict is the error', async () => {
    const { el, media } = await loaded();
    el.fail('decode failed');
    draw(media, 400);
    const v = verdict(el);
    await run(400);
    expect(el.seeks).toEqual([]);
    expect((await v)?.message).toBe('media: the element failed: decode failed');
    expect(verdict(el)).toBe(v);
    media.dispose();
  });
});
