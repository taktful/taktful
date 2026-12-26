import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { drawFailure, drawTarget, drawVerdict } from '../src/index.ts';
import { createMedia, type Media } from '../src/media.ts';
import { FakeMedia, Frames, settle } from './support/fake-media.ts';

// A new load (`src`, `srcObject`, `load()`) sets the element's `error` and
// `readyState` back at once and fires `emptied` in a later task. The target
// sees it at the next draw or capture, or at `emptied`, whichever is first:
// the old source's error ends, nothing is sought before the new one's data,
// and the `emptied` that follows is the same change, not a second loss.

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
/** A seek's target for frame `f` (s). */
const centre = (f: number) => (f + 0.5) / FPS;

const NO_DATA = /no data \(loadeddata\) within 100 ms/;
const LOST_TWICE = /was lost twice/;

/** Runs `ms` of fake time with an animation frame every 16 ms. */
async function run(ms: number): Promise<void> {
  for (let done = 0; done < ms; done += 16) {
    await vi.advanceTimersByTimeAsync(16);
    frames.frame();
    await settle();
  }
}

/** Whether the promise has settled, and how. */
async function state(p: Promise<unknown>): Promise<unknown> {
  const pending = Symbol('pending');
  const v = await Promise.race([p, settle().then(() => pending)]);
  return v === pending ? 'pending' : v;
}

/** A target with `timeoutMs` 100; `write()` draws without acting on it yet. */
class Rig {
  readonly el = new FakeMedia();
  readonly media: Media;
  time = 0;

  constructor(framesOption?: number) {
    this.el.muted = true;
    this.media = createMedia(this.el as unknown as HTMLMediaElement, {
      frameRate: FPS,
      timeoutMs: 100,
      ...(framesOption === undefined ? {} : { frames: framesOption }),
    });
  }

  /** A target that shows frame 25 (1000 ms), its seeks so far off the log. */
  static async shown(framesOption?: number): Promise<Rig> {
    const rig = new Rig(framesOption);
    rig.el.load({ duration: 40 });
    await run(300);
    await rig.draw(1000);
    await run(300);
    expect(rig.el.seeks.at(-1)).toBe(centre(25));
    expect(await state(rig.verdict())).toBe(undefined);
    rig.el.seeks.length = 0;
    return rig;
  }

  /** A target whose clip plays, started by 1× records. */
  static async playing(): Promise<Rig> {
    const rig = new Rig();
    rig.el.load({ duration: 40 });
    await run(300);
    for (let i = 0; i < 6; i++) {
      await rig.draw(i * 16, true);
      await run(16);
    }
    expect(rig.el.paused).toBe(false);
    rig.el.seeks.length = 0;
    return rig;
  }

  /** A record: acted on in a microtask, as a draw's is. */
  write(value: number, realTime = false): void {
    this.time += 16;
    this.media.time = value;
    (this.media as unknown as { [drawTarget](i: unknown): void })[drawTarget]({
      time: this.time,
      realTime,
    });
  }

  async draw(value: number, realTime = false): Promise<void> {
    this.write(value, realTime);
    await settle();
  }

  verdict(): Promise<unknown> {
    return (this.el as unknown as { [drawVerdict](): Promise<unknown> })[
      drawVerdict
    ]();
  }

  failure(): Error | undefined {
    return (this.el as unknown as Record<symbol, Error | undefined>)[
      drawFailure
    ];
  }

  /** The data comes: one seek, to `frame`, and `verdict` is its. */
  async shows(verdict: Promise<unknown>, frame: number): Promise<void> {
    expect(this.verdict()).toBe(verdict);
    expect(await state(verdict)).toBe('pending');
    expect(this.el.seeks).toEqual([]);
    this.el.load({ duration: 40 });
    await run(300);
    expect(this.el.seeks).toEqual([centre(frame)]);
    expect(this.verdict()).toBe(verdict);
    expect(await state(verdict)).toBe(undefined);
    expect(this.failure()).toBe(undefined);
  }
}

/** The ways an element's error comes to stand. */
const FAILED: [string, (rig: Rig) => Promise<void> | void][] = [
  ['a decode error', (rig) => rig.el.fail('decode error')],
  [
    'a file not found, which never had metadata',
    async (rig) => {
      rig.el.setSource();
      await run(16);
      rig.el.error = { code: 4, message: 'not found' };
      rig.el.dispatchEvent(new Event('error'));
      expect(rig.el.readyState).toBe(0);
    },
  ],
  [
    'a refused stream',
    async (rig) => {
      rig.el.setSource();
      await run(16);
      rig.el.load({ duration: Infinity });
      expect(rig.el.error).toBe(null);
    },
  ],
];

const CLOCKS: [string, boolean][] = [
  ['live', true],
  ['off real time', false],
];

describe.each(FAILED)('%s', (_name, fail) => {
  test.each(CLOCKS)(
    'a new source and a draw in one task, %s: the draw waits for its frame',
    async (_clock, realTime) => {
      const rig = await Rig.shown();
      await fail(rig);
      const failure = rig.failure();
      const old = rig.verdict();
      expect(failure).toBeInstanceOf(Error);
      expect(await state(old)).toBe(failure);
      rig.el.setSource();
      rig.write(2000, realTime);
      const own = rig.verdict();
      expect(own).not.toBe(old);
      await settle();
      expect(rig.verdict()).toBe(own);
      expect(rig.failure()).toBe(undefined);
      // `emptied` comes, and is not a second loss.
      await run(48);
      expect(rig.failure()).toBe(undefined);
      await rig.shows(own, 50);
      expect(await state(old)).toBe(failure);
      rig.media.dispose();
    }
  );

  test('a new source and a capture, with no draw', async () => {
    const rig = await Rig.shown();
    await fail(rig);
    const old = rig.verdict();
    rig.el.setSource();
    const own = rig.verdict();
    expect(own).not.toBe(old);
    expect(rig.verdict()).toBe(own);
    expect(await state(own)).toBe('pending');
    await run(48);
    await rig.shows(own, 25);
    rig.media.dispose();
  });

  test('a new source and a capture, then a draw in the same task', async () => {
    const rig = await Rig.shown();
    await fail(rig);
    rig.el.setSource();
    const own = rig.verdict();
    rig.write(2000);
    expect(rig.verdict()).toBe(own);
    await run(48);
    await rig.shows(own, 50);
    rig.media.dispose();
  });

  test('draws with no new source keep the error, and nothing is sought', async () => {
    const rig = await Rig.shown();
    await fail(rig);
    const failure = rig.failure();
    for (const realTime of [false, true, false]) {
      await rig.draw(2000 + rig.time, realTime);
      expect(rig.failure()).toBe(failure);
      expect(await state(rig.verdict())).toBe(failure);
      await run(208);
      expect(rig.failure()).toBe(failure);
      expect(await state(rig.verdict())).toBe(failure);
    }
    expect(rig.el.seeks).toEqual([]);
    expect(rig.el.paused).toBe(true);
    rig.media.dispose();
  });

  test('a new source that fails too, then a good one', async () => {
    const rig = await Rig.shown();
    await fail(rig);
    rig.el.setSource();
    rig.write(2000);
    const second = rig.verdict();
    await run(16);
    rig.el.fail('the second');
    expect((await state(second)) as Error).toBe(rig.failure());
    expect(rig.failure()?.message).toMatch(/the second/);
    rig.el.setSource();
    rig.write(3000);
    const third = rig.verdict();
    await run(48);
    await rig.shows(third, 75);
    rig.media.dispose();
  });
});

describe('a healthy element: no seek before the new source has data', () => {
  describe.each([
    ['frames from the duration', undefined],
    ['frames given', 1000],
  ])('%s', (_n, framesOption) => {
    test.each([
      ['another frame', 2000, 50],
      ['the frame shown', 1000, 25],
    ])('a new source and a draw of %s', async (_f, value, frame) => {
      const rig = await Rig.shown(framesOption);
      const old = rig.verdict();
      rig.el.setSource();
      rig.write(value);
      const own = rig.verdict();
      expect(own).not.toBe(old);
      await settle();
      await run(48);
      await rig.shows(own, frame);
      rig.media.dispose();
    });
  });

  test('a draw, then the new source, in one task', async () => {
    const rig = await Rig.shown();
    rig.write(2000);
    rig.el.setSource();
    const own = rig.verdict();
    await run(48);
    await rig.shows(own, 50);
    rig.media.dispose();
  });

  test('a new source and a capture, with no draw', async () => {
    const rig = await Rig.shown();
    rig.el.setSource();
    const own = rig.verdict();
    expect(await state(own)).toBe('pending');
    await run(48);
    await rig.shows(own, 25);
    rig.media.dispose();
  });

  test('a playing clip, drawn live', async () => {
    const rig = await Rig.playing();
    const plays = rig.el.plays;
    rig.el.setSource();
    rig.write(2000, true);
    const own = rig.verdict();
    await run(48);
    await rig.shows(own, 50);
    expect(rig.el.plays).toBe(plays);
    rig.media.dispose();
  });

  test('a source with metadata that has shown no frame', async () => {
    const rig = new Rig();
    rig.el.load({ duration: 40, data: false });
    rig.write(1000);
    const own = rig.verdict();
    await settle();
    rig.el.setSource();
    rig.write(2000);
    // The first draw's seek waits on, aimed anew.
    expect(rig.verdict()).toBe(own);
    await run(48);
    await rig.shows(own, 50);
    rig.media.dispose();
  });

  test("no data: the draw's wait ends at timeoutMs, counted from the draw", async () => {
    const rig = await Rig.shown();
    rig.el.setSource();
    rig.write(2000);
    const own = rig.verdict();
    await run(96);
    expect(await state(own)).toBe('pending');
    await run(16);
    expect(rig.failure()?.message).toMatch(NO_DATA);
    expect(await state(own)).toBe(rig.failure());
    rig.media.dispose();
  });

  test('a play the load interrupts is no refusal', async () => {
    const rig = new Rig();
    rig.el.load({ duration: 40 });
    await run(300);
    // The play is still to start when the load comes, which rejects it. The
    // fake rejects before `emptied`, and this guards against that order. In a
    // browser `emptied` comes first, and pauses the clip, so the rejection is
    // already dropped as an older play's.
    let reject!: (e: unknown) => void;
    vi.spyOn(rig.el, 'play').mockImplementation(
      () => new Promise<void>((_, r) => (reject = r))
    );
    for (let i = 0; i < 4; i++) {
      await rig.draw(i * 16, true);
      await run(16);
    }
    expect(rig.el.play).toHaveBeenCalledTimes(1);
    rig.el.seeks.length = 0;
    rig.el.setSource();
    reject(new DOMException('interrupted by a new load', 'AbortError'));
    rig.write(2000, true);
    const own = rig.verdict();
    await run(48);
    expect(rig.failure()).toBe(undefined);
    expect(warnings).toEqual([]);
    await rig.shows(own, 50);
    rig.media.dispose();
  });
});

describe('the emptied of a load already handled', () => {
  test('two loads and two draws in one task: one emptied, one wait', async () => {
    const rig = await Rig.shown();
    rig.el.fail('decode error');
    rig.el.setSource();
    await rig.draw(2000);
    const own = rig.verdict();
    rig.el.setSource();
    await rig.draw(3000);
    expect(rig.verdict()).toBe(own);
    await run(48);
    await rig.shows(own, 75);
    rig.media.dispose();
  });

  test('src and then load() in one task', async () => {
    const rig = await Rig.shown();
    rig.el.setSource();
    rig.el.setSource();
    await rig.draw(2000);
    const own = rig.verdict();
    await run(48);
    await rig.shows(own, 50);
    rig.media.dispose();
  });

  test('a second source change before the data is lost twice', async () => {
    const rig = await Rig.shown();
    rig.el.setSource();
    await rig.draw(2000);
    const own = rig.verdict();
    await run(16);
    expect(await state(own)).toBe('pending');
    rig.el.setSource();
    await run(16);
    expect(rig.failure()?.message).toMatch(LOST_TWICE);
    expect(await state(own)).toBe(rig.failure());
    // The data still brings the last value, as after any frame lost twice.
    rig.el.load({ duration: 40 });
    await run(300);
    expect(rig.el.seeks).toEqual([centre(50)]);
    expect(rig.failure()).toBe(undefined);
    rig.media.dispose();
  });

  test('a second source change once the first is shown is a first loss', async () => {
    const rig = await Rig.shown();
    rig.el.setSource();
    await rig.draw(2000);
    await run(16);
    rig.el.load({ duration: 40 });
    await run(300);
    rig.el.seeks.length = 0;
    rig.el.setSource();
    await run(16);
    const own = rig.verdict();
    await run(32);
    await rig.shows(own, 50);
    rig.media.dispose();
  });

  test.each([
    ['metadata', (rig: Rig) => rig.el.load({ duration: 40 })],
    ['an error', (rig: Rig) => rig.el.fail('the new source')],
  ])('one that never comes is not waited for after %s', async (_n, arrives) => {
    const rig = await Rig.shown();
    // The load's emptied is dropped here, so the next one is another load's.
    rig.el.readyState = 0;
    await rig.draw(2000);
    arrives(rig);
    await run(300);
    rig.el.seeks.length = 0;
    rig.el.setSource();
    await rig.draw(3000);
    const own = rig.verdict();
    await run(48);
    await rig.shows(own, 75);
    rig.media.dispose();
  });

  test('new metadata ends an error whose emptied never came', async () => {
    const rig = await Rig.shown();
    rig.el.fail('decode error');
    rig.el.error = null;
    rig.el.load({ duration: 40 });
    await rig.draw(2000);
    const own = rig.verdict();
    await run(300);
    expect(rig.el.seeks).toEqual([centre(50)]);
    expect(await state(own)).toBe(undefined);
    // The load isn't read again at each draw.
    await rig.draw(2000);
    expect(rig.verdict()).toBe(own);
    rig.media.dispose();
  });

  test("a page seek's frame still pending: the source change is a second loss, and the draw waits", async () => {
    const rig = await Rig.shown();
    rig.el.seekMs = 60;
    rig.el.pageSeek(3);
    await vi.advanceTimersByTimeAsync(0);
    const again = rig.verdict();
    expect(await state(again)).toBe('pending');
    rig.el.setSource();
    // Without a draw the capture is the seek that is lost.
    expect(rig.verdict()).toBe(again);
    rig.write(2000);
    const own = rig.verdict();
    expect(own).not.toBe(again);
    await settle();
    expect(((await state(again)) as Error).message).toMatch(LOST_TWICE);
    expect(rig.failure()).toBe(undefined);
    await run(48);
    await rig.shows(own, 50);
    rig.media.dispose();
  });
});

describe("a capture for the new load while the old source's work ends", () => {
  /** A load whose `emptied` is held back until `emptied()` is called. */
  function lateEmptied(rig: Rig): () => void {
    rig.el.setSource();
    vi.spyOn(rig.el, 'dispatchEvent').mockImplementationOnce(() => true);
    return () => {
      vi.mocked(rig.el.dispatchEvent).mockRestore();
      rig.el.dispatchEvent(new Event('emptied'));
    };
  }

  /** A seek to frame 50 in state `at`, then the load and a capture. */
  async function race(
    rig: Rig,
    ms: number
  ): Promise<{ own: Promise<unknown>; emptied: () => void }> {
    await rig.draw(2000);
    await run(ms);
    const emptied = lateEmptied(rig);
    const own = rig.verdict();
    expect(await state(own)).toBe('pending');
    return { own, emptied };
  }

  test('the seek has reached seeked and waits for its paint', async () => {
    const rig = await Rig.shown();
    let seeked = 0;
    rig.el.addEventListener('seeked', () => seeked++);
    await rig.draw(2000);
    while (seeked === 0) await vi.advanceTimersByTimeAsync(1);
    await settle();
    const emptied = lateEmptied(rig);
    const own = rig.verdict();
    // The paint rule's frames pass before the event.
    await run(64);
    expect(await state(own)).toBe('pending');
    emptied();
    expect(rig.failure()).toBe(undefined);
    rig.el.seeks.length = 0;
    await rig.shows(own, 50);
    rig.media.dispose();
  });

  test('the seek is near its timeout', async () => {
    const rig = await Rig.shown();
    rig.el.seekMs = 1e6;
    const { own, emptied } = await race(rig, 96);
    expect(rig.el.seeks).toEqual([centre(50)]);
    // The old seek's timer fires; the new load's wait is its own.
    await run(48);
    expect(await state(own)).toBe('pending');
    expect(rig.failure()).toBe(undefined);
    emptied();
    rig.el.seekMs = 30;
    rig.el.seeks.length = 0;
    await rig.shows(own, 50);
    rig.media.dispose();
  });

  test('the seek has not been sent', async () => {
    const rig = await Rig.shown();
    rig.el.pageSeek(3);
    await run(208);
    rig.el.seeks.length = 0;
    // pause() holds the next seek back two frames.
    rig.el.dispatchEvent(new Event('pause'));
    const { own, emptied } = await race(rig, 0);
    await run(64);
    expect(rig.el.seeks).toEqual([]);
    expect(await state(own)).toBe('pending');
    emptied();
    expect(rig.failure()).toBe(undefined);
    await rig.shows(own, 50);
    rig.media.dispose();
  });

  test('a fallback seek, which has no verdict of its own', async () => {
    const rig = await Rig.playing();
    const play = rig.verdict();
    rig.el.seekMs = 60;
    let value = 80;
    while (rig.el.seeks.length === 0) {
      value += 32;
      await rig.draw(value, true);
      await run(16);
    }
    expect(warnings.join('\n')).toMatch(/seeks each frame/);
    expect(rig.verdict()).toBe(play);
    rig.el.seeks.length = 0;
    rig.el.setSource();
    const own = rig.verdict();
    expect(own).not.toBe(play);
    await run(48);
    await rig.shows(own, Math.floor(value / 40));
    rig.media.dispose();
  });

  test.each([
    ['its fallback seek in flight', true],
    ['its fallback seek ended', false],
  ])(
    'a refused play, %s: the verdict is the new load, the failure stays the refusal',
    async (_name, inFlight) => {
      const rig = new Rig();
      rig.el.refusePlay = true;
      rig.el.load({ duration: 40 });
      await run(300);
      rig.el.seeks.length = 0;
      for (let i = 0; i < 6 || (inFlight && !rig.el.seeking); i++) {
        expect(i).toBeLessThan(20);
        await rig.draw(i * 16, true);
        await run(16);
      }
      if (!inFlight) await run(300);
      expect(rig.el.seeks.length).toBeGreaterThan(0);
      expect(rig.el.seeking).toBe(inFlight);
      const refusal = rig.failure();
      expect(refusal?.message).toMatch(/play\(\) was refused/);
      const old = rig.verdict();
      expect(await state(old)).toBe(refusal);
      const frame = Math.floor(rig.media.time / 40);
      rig.el.seeks.length = 0;
      // No draw and no capture until `emptied` has come.
      rig.el.setSource();
      await run(48);
      const own = rig.verdict();
      expect(own).not.toBe(old);
      expect(await state(own)).toBe('pending');
      expect(rig.failure()).toBe(refusal);
      expect(rig.el.seeks).toEqual([]);
      rig.el.load({ duration: 40 });
      await run(300);
      expect(rig.el.seeks).toEqual([centre(frame)]);
      expect(rig.verdict()).toBe(own);
      expect(await state(own)).toBe(undefined);
      expect(rig.failure()).toBe(refusal);
      expect(await state(old)).toBe(refusal);
      // A capture in the load's own task gives the same as one after it.
      rig.el.seeks.length = 0;
      rig.el.setSource();
      const early = rig.verdict();
      expect(await state(early)).toBe('pending');
      await run(48);
      expect(rig.verdict()).toBe(early);
      rig.el.load({ duration: 40 });
      await run(300);
      expect(await state(early)).toBe(undefined);
      expect(rig.failure()).toBe(refusal);
      // The next start ends the refusal.
      rig.el.refusePlay = false;
      for (let i = 0; i < 6; i++) {
        await rig.draw(2000 + i * 16, true);
        await run(16);
      }
      await run(300);
      expect(rig.el.plays).toBe(1);
      expect(rig.failure()).toBe(undefined);
      rig.media.dispose();
    }
  );

  test('a page seek on a playing loop, not judged within timeoutMs', async () => {
    const rig = await Rig.playing();
    rig.el.loop = true;
    rig.el.pageSeek(3);
    // No animation frames, so the watchdog doesn't pause the clip first.
    await vi.advanceTimersByTimeAsync(90);
    const emptied = lateEmptied(rig);
    const own = rig.verdict();
    await vi.advanceTimersByTimeAsync(20);
    expect(await state(own)).toBe('pending');
    emptied();
    expect(rig.failure()).toBe(undefined);
    await rig.shows(own, 2);
    rig.media.dispose();
  });

  test('the watchdog, with no writes since', async () => {
    const rig = await Rig.playing();
    const play = rig.verdict();
    const emptied = lateEmptied(rig);
    const own = rig.verdict();
    expect(own).not.toBe(play);
    await run(80);
    expect(await state(own)).toBe('pending');
    expect(rig.el.seeks).toEqual([]);
    emptied();
    await rig.shows(own, 2);
    rig.media.dispose();
  });
});

describe('no new load is seen', () => {
  test('an error event with no MediaError stands until readyState drops', async () => {
    const rig = await Rig.shown();
    rig.el.dispatchEvent(new Event('error'));
    const failure = rig.failure();
    await rig.draw(2000);
    expect(await state(rig.verdict())).toBe(failure);
    rig.el.setSource();
    rig.write(2000);
    const own = rig.verdict();
    await run(48);
    await rig.shows(own, 50);
    rig.media.dispose();
  });

  test('without metadata it stands until emptied', async () => {
    const rig = new Rig();
    rig.el.dispatchEvent(new Event('error'));
    const failure = rig.failure();
    rig.el.setSource();
    await rig.draw(2000);
    expect(await state(rig.verdict())).toBe(failure);
    await run(16);
    const own = rig.verdict();
    await run(32);
    expect(await state(own)).toBe('pending');
    rig.media.dispose();
  });

  test('an element that keeps its state until emptied keeps the old error until then', async () => {
    const rig = await Rig.shown();
    rig.el.fail('decode error');
    const failure = rig.failure();
    // No browser does this: nothing on the element tells of the load.
    setTimeout(() => {
      rig.el.error = null;
      rig.el.empty();
    }, 0);
    await rig.draw(2000);
    expect(await state(rig.verdict())).toBe(failure);
    expect(rig.failure()).toBe(failure);
    await run(16);
    const own = rig.verdict();
    await run(32);
    await rig.shows(own, 50);
    rig.media.dispose();
  });

  test('a seek that drops readyState to 1 is no load', async () => {
    const rig = await Rig.shown();
    rig.el.seekDropsData = true;
    await rig.draw(2000);
    const own = rig.verdict();
    while (rig.el.seeks.length === 0) await run(16);
    expect(rig.el.readyState).toBe(1);
    await rig.draw(2000);
    expect(rig.verdict()).toBe(own);
    await run(208);
    expect(rig.el.seeks).toEqual([centre(50)]);
    expect(await state(own)).toBe(undefined);
    rig.media.dispose();
  });

  test('a disposed target reads nothing', async () => {
    const rig = await Rig.shown();
    const capture = (
      rig.el as unknown as { [drawVerdict](): Promise<unknown> }
    )[drawVerdict];
    rig.el.setSource();
    const own = rig.verdict();
    rig.media.dispose();
    // The capture's promise ends, and a later one is the disposed target's.
    expect(await state(own)).toBeInstanceOf(Error);
    expect(await state(capture())).toBe(undefined);
    await run(208);
    expect(rig.el.seeks).toEqual([]);
  });
});
