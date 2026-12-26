import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { drawFailure, drawTarget, drawVerdict } from '../src/index.ts';
import { createMedia, type Media } from '../src/media.ts';
import { FakeMedia, Frames, settle } from './support/fake-media.ts';

// What a seek that fails leaves behind: the verdict a capture gives, and
// `media.failure`. A jump's, a stop's and a seek-mode draw's seek has a
// verdict of its own; a live fallback's or the watchdog's has none. A later
// seek that shows its frame ends the failure, with no draw, and a failed
// standing verdict gives way to that seek's, whichever kind it is. Data that
// comes with no seek queued or running starts one. An element error ends when
// the source changes.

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

/** A target with `timeoutMs` 100, and records drawn on it by hand. */
class Rig {
  readonly el = new FakeMedia();
  readonly media: Media;
  /** The last record's value and time (ms). */
  value = 0;
  time = 0;

  constructor() {
    this.el.muted = true;
    this.media = createMedia(this.el as unknown as HTMLMediaElement, {
      frameRate: FPS,
      timeoutMs: 100,
    });
  }

  /** A target whose initial seek is done and off the log. */
  static async loaded(): Promise<Rig> {
    const rig = new Rig();
    rig.el.load({ duration: 40 });
    await run(300);
    expect(rig.el.seeks).toEqual([centre(0)]);
    rig.el.seeks.length = 0;
    return rig;
  }

  /** A target whose clip plays, started by 1× records. */
  static async playing(): Promise<Rig> {
    const rig = await Rig.loaded();
    await rig.draw(0, 0);
    await rig.records(1, 3);
    expect(rig.el.paused).toBe(false);
    expect(await state(rig.verdict())).toBe(undefined);
    return rig;
  }

  /** A playing clip taken into the fallback by records at 2×. */
  static async fallback(): Promise<Rig> {
    const rig = await Rig.playing();
    await rig.records(2, 5);
    rig.expectFallback();
    return rig;
  }

  expectFallback(): void {
    expect(warnings.join('\n')).toMatch(/seeks each frame/);
    expect(this.el.paused).toBe(true);
  }

  verdict(): Promise<unknown> {
    return (this.el as unknown as { [drawVerdict](): Promise<unknown> })[
      drawVerdict
    ]();
  }

  /** The failure outstanding, the same by `media.failure` and the element. */
  failure(): Error | undefined {
    const failure = this.media.failure;
    expect((this.el as unknown as Record<symbol, unknown>)[drawFailure]).toBe(
      failure
    );
    return failure;
  }

  /**
   * A record, acted on; a capture before and after gives one promise (unless
   * it starts a play the element refuses, which is published at once).
   */
  async draw(value: number, time: number, realTime = true): Promise<void> {
    this.value = value;
    this.time = time;
    this.#idle = 0;
    this.media.time = value;
    (this.media as unknown as { [drawTarget](i: unknown): void })[drawTarget]({
      time,
      realTime,
    });
    const before = this.verdict();
    const refused = /refused/.test(this.failure()?.message ?? '');
    await settle();
    if (this.el.refusePlay && !refused) return;
    expect(this.verdict()).toBe(before);
  }

  /** Time passed with no record: the next record's interval includes it. */
  #idle = 0;

  async idle(ms: number): Promise<void> {
    await run(ms);
    this.#idle += ms;
  }

  /** `count` records, 16 ms apart, moving the clip at `rate`. */
  async records(
    rate: number,
    count: number,
    each: () => void = () => {}
  ): Promise<void> {
    for (let i = 0; i < count; i++) {
      await this.idle(16);
      const dt = this.#idle;
      await this.draw(this.value + dt * rate, this.time + dt);
      each();
    }
  }

  /**
   * One more fallback record at `rate`, once no seek runs: its seek is sent
   * and takes `ms` to reach seeked; those after it take 10 ms.
   */
  async slowSeek(rate: number, ms: number): Promise<void> {
    await this.idle(208);
    const sent = this.el.seeks.length;
    this.el.seekMs = ms;
    await this.records(rate, 1);
    await this.idle(16);
    expect(this.el.seeks.length).toBe(sent + 1);
    this.el.seekMs = 10;
  }

  /** From a play, a jump to 8000 ms whose seek is sent and takes `ms`. */
  async jump(ms: number): Promise<void> {
    const play = this.verdict();
    this.el.seekMs = ms;
    await this.idle(16);
    await this.draw(8000, this.time + 16);
    expect(this.verdict()).not.toBe(play);
    await this.idle(48);
    expect(this.el.seeks).toEqual([centre(200)]);
    this.el.seekMs = 10;
  }

  /**
   * Records at `rate` until the standing verdict, which fails or has failed,
   * gives way to that of a later seek that showed its frame. Before that, each
   * record finds the failed verdict standing and `media.failure` clear.
   */
  async recover(rate: number): Promise<void> {
    const own = this.verdict();
    let failed = 0;
    for (let i = 0; i < 40 && this.verdict() === own; i++) {
      await this.records(rate, 1);
      if (this.verdict() !== own) break;
      if ((await state(own)) !== 'pending') failed++;
      expect(this.failure()).toBe(undefined);
    }
    expect(failed).toBeGreaterThan(0);
    // The capture taken before keeps its error.
    expect(await state(own)).toBeInstanceOf(Error);
    expect(this.verdict()).not.toBe(own);
    expect(await state(this.verdict())).toBe(undefined);
    expect(this.failure()).toBe(undefined);
  }
}

const LATE = /did not reach seeked within 100 ms/;

describe('a live seek with no verdict of its own that times out', () => {
  test("the fallback: the play's verdict stays, and media.failure has the timeout until the next record", async () => {
    const rig = await Rig.fallback();
    const play = rig.verdict();
    await rig.slowSeek(2, 150);
    await rig.idle(112);
    expect(rig.failure()?.message).toMatch(LATE);
    expect(rig.verdict()).toBe(play);
    await rig.records(2, 1);
    expect(rig.failure()).toBe(undefined);
    const sent = rig.el.seeks.length;
    await rig.records(2, 30, () => {
      expect(rig.verdict()).toBe(play);
      expect(rig.failure()).toBe(undefined);
    });
    expect(rig.el.seeks.length).toBeGreaterThan(sent);
    expect(await state(play)).toBe(undefined);
    rig.media.dispose();
  });

  test("the watchdog: the play's verdict stays, and a later 1× plays again", async () => {
    const rig = await Rig.playing();
    const play = rig.verdict();
    rig.el.seekMs = 150;
    // The writer stops: the watchdog pauses the clip and seeks.
    for (let i = 0; i < 20 && rig.el.seeks.length === 0; i++) {
      await rig.idle(16);
    }
    expect(rig.el.paused).toBe(true);
    expect(rig.el.seeks.length).toBe(1);
    rig.el.seekMs = 10;
    await rig.idle(112);
    expect(rig.failure()?.message).toMatch(LATE);
    expect(rig.verdict()).toBe(play);
    expect(await state(play)).toBe(undefined);
    await rig.records(1, 30);
    expect(rig.el.plays).toBe(2);
    expect(rig.failure()).toBe(undefined);
    expect(await state(rig.verdict())).toBe(undefined);
    rig.media.dispose();
  });

  test("after a refused play(): the refusal's verdict stays, and the next record shows the refusal again", async () => {
    const rig = await Rig.loaded();
    rig.el.refusePlay = true;
    await rig.draw(0, 0);
    await rig.records(1, 5);
    const refusal = rig.verdict();
    const refused = rig.failure();
    expect(refused?.message).toMatch(/play\(\) was refused/);
    expect(await state(refusal)).toBe(refused);
    await rig.slowSeek(1, 150);
    await rig.idle(112);
    expect(rig.failure()?.message).toMatch(LATE);
    expect(rig.verdict()).toBe(refusal);
    await rig.records(1, 30, () => {
      expect(rig.verdict()).toBe(refusal);
      expect(rig.failure()).toBe(refused);
    });
    rig.media.dispose();
  });

  test("a fallback that starts during a jump's seek shares the jump's verdict, and keeps it when a later seek times out", async () => {
    const rig = await Rig.playing();
    await rig.jump(90);
    const jump = rig.verdict();
    await rig.records(2, 3, () => expect(rig.verdict()).toBe(jump));
    rig.expectFallback();
    expect(await state(jump)).toBe('pending');
    await rig.records(2, 10, () => expect(rig.verdict()).toBe(jump));
    expect(await state(jump)).toBe(undefined);
    await rig.slowSeek(2, 150);
    await rig.idle(112);
    expect(rig.failure()?.message).toMatch(LATE);
    expect(rig.verdict()).toBe(jump);
    rig.media.dispose();
  });

  test("a stop that takes over the fallback's seek reports its timeout", async () => {
    const rig = await Rig.fallback();
    const play = rig.verdict();
    await rig.slowSeek(2, 150);
    const sent = rig.el.seeks.length;
    await rig.records(0, 1);
    const stop = rig.verdict();
    expect(stop).not.toBe(play);
    expect(await state(stop)).toBe('pending');
    await rig.idle(112);
    const failure = rig.failure();
    expect(failure?.message).toMatch(LATE);
    expect(await state(stop)).toBe(failure);
    expect(rig.verdict()).toBe(stop);
    // One native seek served both.
    expect(rig.el.seeks.length).toBe(sent);
    expect(await state(play)).toBe(undefined);
    rig.media.dispose();
  });
});

test.each([
  ['draws off real time', false],
  ['live jumps', true],
])(
  "two %s: the first one's seek times out, and the verdict stays the second's",
  async (_, realTime) => {
    const rig = await Rig.loaded();
    if (realTime) await rig.records(0, 1);
    await run(16);
    rig.el.seekMs = 150;
    await rig.draw(4000, 32, realTime);
    const first = rig.verdict();
    await run(48);
    rig.el.seekMs = 10;
    await rig.draw(8000, 80, realTime);
    const second = rig.verdict();
    expect(second).not.toBe(first);
    await run(64);
    expect(String(await state(first))).toMatch(LATE);
    expect(rig.failure()).toBe(await first);
    expect(rig.verdict()).toBe(second);
    expect(await state(second)).toBe('pending');
    await run(300);
    expect(await state(second)).toBe(undefined);
    expect(rig.verdict()).toBe(second);
    expect(rig.el.seeks.at(-1)).toBe(centre(200));
    rig.media.dispose();
  }
);

/**
 * Two seeks of the page's, the second before the target has sought again; near
 * the last value, so the next records don't jump.
 */
async function loseTwice(rig: Rig): Promise<void> {
  for (const d of [10, 20]) {
    rig.el.pageSeek((rig.value + d) / 1000);
    await vi.advanceTimersByTimeAsync(0);
  }
  expect(rig.failure()?.message).toMatch(/was lost twice/);
}

describe("a failed seek's verdict stands until a later seek shows its frame", () => {
  test("a jump's, until a fallback seek; a cut after it adds none", async () => {
    const rig = await Rig.playing();
    await rig.jump(150);
    const jump = rig.verdict();
    await rig.recover(2);
    rig.expectFallback();
    expect(String(await state(jump))).toMatch(LATE);
    const shown = rig.verdict();
    await rig.records(2, 20, () => expect(rig.verdict()).toBe(shown));
    // A cut during the fallback is one more fallback seek, not a jump.
    await rig.draw(rig.value + 5000, rig.time + 16);
    await rig.records(2, 10, () => expect(rig.verdict()).toBe(shown));
    expect(rig.el.seeks.at(-1)).toBeGreaterThan(13);
    // The timeline stops.
    await rig.records(0, 1);
    const stop = rig.verdict();
    expect(stop).not.toBe(shown);
    await rig.idle(200);
    expect(await state(stop)).toBe(undefined);
    expect(rig.verdict()).toBe(stop);
    rig.media.dispose();
  });

  test("a draw's off real time, until a fallback seek", async () => {
    const rig = await Rig.loaded();
    rig.el.seekMs = 150;
    await rig.draw(4000, 0, false);
    const own = rig.verdict();
    await run(208);
    expect(rig.failure()?.message).toMatch(LATE);
    expect(await state(own)).toBe(rig.failure());
    rig.el.seekMs = 10;
    await rig.recover(2);
    rig.expectFallback();
    const shown = rig.verdict();
    await rig.records(2, 20, () => expect(rig.verdict()).toBe(shown));
    await rig.records(1, 20);
    expect(rig.el.paused).toBe(false);
    expect(rig.verdict()).not.toBe(shown);
    expect(await state(rig.verdict())).toBe(undefined);
    rig.media.dispose();
  });

  test("a stop's, until a fallback seek", async () => {
    const rig = await Rig.fallback();
    await rig.slowSeek(2, 150);
    await rig.records(0, 1);
    const stop = rig.verdict();
    await run(208);
    expect(String(await state(stop))).toMatch(LATE);
    expect(rig.verdict()).toBe(stop);
    await rig.recover(2);
    rig.media.dispose();
  });

  test("a frame's lost twice, until a fallback seek", async () => {
    const rig = await Rig.fallback();
    await loseTwice(rig);
    await rig.recover(2);
    rig.media.dispose();
  });

  test("a frame's lost twice to the page's seeks, at rest: the target seeks no more", async () => {
    const rig = await Rig.loaded();
    await loseTwice(rig);
    const lost = rig.verdict();
    const failure = rig.failure();
    await run(304);
    expect(rig.el.seeks).toEqual([]);
    expect(rig.verdict()).toBe(lost);
    expect(await state(lost)).toBe(failure);
    expect(rig.failure()).toBe(failure);
    rig.media.dispose();
  });

  test('for good when no later seek shows its frame', async () => {
    const rig = await Rig.playing();
    await rig.jump(150);
    const jump = rig.verdict();
    rig.el.seekMs = 1e6;
    await rig.records(2, 100, () => expect(rig.verdict()).toBe(jump));
    rig.expectFallback();
    expect(String(await state(jump))).toMatch(LATE);
    await rig.idle(300);
    expect(rig.verdict()).toBe(jump);
    expect(rig.failure()).toBeInstanceOf(Error);
    rig.media.dispose();
  });

  test('also when it was passed on to the running seek, which failed', async () => {
    const rig = await Rig.loaded();
    rig.el.seekMs = 160;
    await rig.idle(16);
    await rig.draw(400, 0);
    await rig.records(400 / 16, 1);
    const queued = rig.verdict();
    await rig.records(400 / 16, 1);
    // Back to the frame being sought: the queued seek isn't needed.
    await rig.records(-800 / 16, 1);
    expect(rig.value).toBe(400);
    expect(rig.verdict()).toBe(queued);
    await rig.idle(96);
    expect(rig.el.seeks).toEqual([centre(10)]);
    expect(rig.failure()?.message).toMatch(LATE);
    expect(await state(queued)).toBe(rig.failure());
    rig.el.seekMs = 10;
    await rig.draw(432, rig.time + 16);
    expect(rig.verdict()).toBe(queued);
    await rig.idle(300);
    expect(rig.verdict()).not.toBe(queued);
    expect(await state(rig.verdict())).toBe(undefined);
    expect(rig.failure()).toBe(undefined);
    rig.media.dispose();
  });

  test("also when a page's seek passed it on to the queued seek, which failed", async () => {
    const rig = await Rig.playing();
    await rig.jump(90);
    const jump = rig.verdict();
    await rig.records(2, 2);
    expect(await state(jump)).toBe('pending');
    rig.el.seekMs = 150;
    rig.el.pageSeek(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(rig.verdict()).toBe(jump);
    expect(await state(jump)).toBe('pending');
    await run(320);
    expect(rig.failure()).toBeInstanceOf(Error);
    expect(await state(jump)).toBe(rig.failure());
    expect(rig.verdict()).toBe(jump);
    rig.el.seekMs = 10;
    await rig.recover(2);
    rig.media.dispose();
  });

  test('a fallback seek that throws at once leaves it, and one that shows ends it', async () => {
    const rig = await Rig.playing();
    await rig.jump(150);
    const jump = rig.verdict();
    await rig.records(2, 6);
    rig.expectFallback();
    expect(String(await state(jump))).toMatch(LATE);
    let thrown = 0;
    Object.defineProperty(rig.el, 'currentTime', {
      configurable: true,
      get: () => 0,
      set: () => {
        thrown++;
        throw new Error('not now');
      },
    });
    await rig.records(2, 10, () => expect(rig.verdict()).toBe(jump));
    expect(thrown).toBeGreaterThan(1);
    delete (rig.el as { currentTime?: number }).currentTime;
    await rig.recover(2);
    rig.media.dispose();
  });

  test('a fallback seek that a hidden page fails leaves it, and one that shows ends it', async () => {
    const rig = await Rig.playing();
    await rig.jump(150);
    const jump = rig.verdict();
    await rig.records(2, 6);
    rig.expectFallback();
    expect(String(await state(jump))).toMatch(LATE);
    const page = Object.assign(new EventTarget(), {
      visibilityState: 'hidden',
    });
    vi.stubGlobal('document', page);
    let refused = 0;
    await rig.records(2, 10, () => {
      expect(rig.verdict()).toBe(jump);
      if (/the page is hidden/.test(rig.failure()?.message ?? '')) refused++;
    });
    expect(refused).toBeGreaterThan(1);
    page.visibilityState = 'visible';
    await rig.recover(2);
    rig.media.dispose();
  });

  test("once it has ended, a later fallback seek's timeout is only in media.failure", async () => {
    const rig = await Rig.playing();
    await rig.jump(150);
    await rig.recover(2);
    const shown = rig.verdict();
    await rig.slowSeek(2, 150);
    await rig.idle(112);
    expect(rig.failure()?.message).toMatch(LATE);
    expect(rig.verdict()).toBe(shown);
    await rig.records(2, 20, () => expect(rig.verdict()).toBe(shown));
    expect(rig.failure()).toBe(undefined);
    expect(await state(shown)).toBe(undefined);
    rig.media.dispose();
  });

  test.each([
    ['draws off real time', false],
    ['live jumps', true],
  ])(
    '%s: an older seek that shows leaves a newer pending verdict',
    async (_, realTime) => {
      const rig = await Rig.loaded();
      if (realTime) await rig.records(0, 1);
      await run(16);
      rig.el.seekMs = 150;
      await rig.draw(4000, 32, realTime);
      await run(48);
      rig.el.seekMs = 80;
      await rig.draw(8000, 80, realTime);
      for (let i = 0; i < 40 && rig.el.seeks.length < 2; i++) await run(16);
      expect(rig.failure()?.message).toMatch(LATE);
      await rig.draw(12000, 400, realTime);
      // During the fallback only a stop has a verdict of its own.
      if (realTime) await rig.records(0, 1);
      const newest = rig.verdict();
      for (let i = 0; i < 40 && rig.el.seeks.length < 3; i++) {
        expect(rig.verdict()).toBe(newest);
        expect(await state(newest)).toBe('pending');
        await run(16);
      }
      // The second seek has shown its frame, and the third is on its way.
      expect(rig.el.seeks).toEqual([centre(100), centre(200), centre(300)]);
      expect(rig.verdict()).toBe(newest);
      expect(await state(newest)).toBe('pending');
      await run(300);
      expect(rig.verdict()).toBe(newest);
      expect(await state(newest)).toBe(undefined);
      rig.media.dispose();
    }
  );
});

describe('a later seek that shows its frame ends the failure, with no draw after it', () => {
  test.each([
    ['draws off real time', false],
    ['live jumps', true],
  ])('two %s: the second one was queued', async (_, realTime) => {
    const rig = await Rig.loaded();
    if (realTime) await rig.records(0, 1);
    await run(16);
    rig.el.seekMs = 150;
    await rig.draw(4000, 32, realTime);
    const first = rig.verdict();
    await run(48);
    rig.el.seekMs = 10;
    await rig.draw(8000, 80, realTime);
    const second = rig.verdict();
    await run(64);
    const failure = rig.failure();
    expect(failure?.message).toMatch(LATE);
    await run(300);
    expect(rig.el.seeks).toEqual([centre(100), centre(200)]);
    expect(rig.failure()).toBe(undefined);
    // The first capture keeps its error.
    expect(await state(first)).toBe(failure);
    expect(rig.verdict()).toBe(second);
    expect(await state(second)).toBe(undefined);
    rig.media.dispose();
  });

  test("a stop queued behind the fallback's stuck seek", async () => {
    const rig = await Rig.fallback();
    await rig.slowSeek(2, 150);
    const sent = rig.el.seeks.length;
    await rig.records(2, 2);
    await rig.records(0, 1);
    const stop = rig.verdict();
    await rig.idle(64);
    expect(rig.failure()?.message).toMatch(LATE);
    expect(await state(stop)).toBe('pending');
    await rig.idle(300);
    expect(rig.el.seeks.length).toBe(sent + 1);
    expect(rig.el.seeks.at(-1)).not.toBe(rig.el.seeks.at(-2));
    expect(rig.failure()).toBe(undefined);
    expect(rig.verdict()).toBe(stop);
    expect(await state(stop)).toBe(undefined);
    rig.media.dispose();
  });

  test('a refused play() that still stands shows again', async () => {
    const rig = await Rig.loaded();
    rig.el.refusePlay = true;
    await rig.draw(0, 0);
    await rig.records(1, 5);
    const refusal = rig.verdict();
    const refused = rig.failure();
    expect(refused?.message).toMatch(/play\(\) was refused/);
    await rig.slowSeek(1, 150);
    const sent = rig.el.seeks.length;
    await rig.records(1, 4);
    expect(rig.failure()).toBe(refused);
    await rig.idle(48);
    expect(rig.failure()?.message).toMatch(LATE);
    await rig.idle(300);
    expect(rig.el.seeks.length).toBe(sent + 1);
    expect(rig.failure()).toBe(refused);
    expect(rig.verdict()).toBe(refusal);
    expect(await state(refusal)).toBe(refused);
    rig.media.dispose();
  });

  test.each([
    ['off real time', false],
    ['live', true],
  ])(
    "no data in time for a draw %s, then the late data's initial seek",
    async (_, realTime) => {
      const rig = new Rig();
      await rig.draw(1000, 0, realTime);
      const first = rig.verdict();
      await run(112);
      const failure = rig.failure();
      expect(failure?.message).toMatch(/no data \(loadeddata\) within 100 ms/);
      expect(rig.el.seeks).toEqual([]);
      rig.el.load({ duration: 40 });
      await run(300);
      expect(rig.el.seeks).toEqual([centre(25)]);
      expect(rig.failure()).toBe(undefined);
      expect(await state(first)).toBe(failure);
      rig.media.dispose();
    }
  );

  test("an element error, then a new source: the target's own seek", async () => {
    const rig = await Rig.loaded();
    await rig.draw(1000, 0, false);
    await run(200);
    expect(rig.failure()).toBe(undefined);
    rig.el.fail('decode');
    await settle();
    const failure = rig.failure();
    expect(failure?.message).toMatch(/the element failed: decode/);
    rig.el.error = null;
    rig.el.empty();
    rig.el.load({ duration: 40 });
    await run(300);
    expect(rig.el.seeks).toEqual([centre(25), centre(25)]);
    expect(rig.failure()).toBe(undefined);
    rig.media.dispose();
  });

  test("the fallback seek queued behind a jump's: the verdict and media.failure change together", async () => {
    const rig = await Rig.playing();
    await rig.jump(150);
    const jump = rig.verdict();
    await rig.records(2, 4);
    rig.expectFallback();
    expect(rig.failure()).toBe(undefined);
    await rig.idle(32);
    const failure = rig.failure();
    expect(failure?.message).toMatch(LATE);
    for (let i = 0; i < 40 && rig.failure(); i++) {
      expect(rig.verdict()).toBe(jump);
      await rig.idle(16);
    }
    expect(rig.failure()).toBe(undefined);
    expect(rig.el.seeks.length).toBe(2);
    expect(rig.verdict()).not.toBe(jump);
    expect(await state(rig.verdict())).toBe(undefined);
    // The first capture keeps its error.
    expect(await state(jump)).toBe(failure);
    rig.media.dispose();
  });
});

describe('data that comes with no seek queued or running: one seek of the last value', () => {
  const NO_DATA = /no data \(loadeddata\) within 100 ms/;

  /** The source changes and its data doesn't come in time. */
  async function lateSource(rig: Rig): Promise<Promise<unknown>> {
    rig.el.seeks.length = 0;
    rig.el.empty();
    const waited = rig.verdict();
    await run(112);
    expect(rig.failure()?.message).toMatch(NO_DATA);
    expect(await state(waited)).toBe(rig.failure());
    expect(rig.verdict()).toBe(waited);
    return waited;
  }

  /** The data comes: one seek to `frame`, with a verdict of its own. */
  async function expectOneSeek(rig: Rig, frame: number): Promise<void> {
    const before = rig.verdict();
    const failure = rig.failure();
    const plays = rig.el.plays;
    expect(failure).toBeInstanceOf(Error);
    rig.el.load({ duration: 40 });
    const own = rig.verdict();
    expect(own).not.toBe(before);
    expect(await state(own)).toBe('pending');
    await run(300);
    expect(rig.el.seeks).toEqual([centre(frame)]);
    expect(rig.verdict()).toBe(own);
    expect(await state(own)).toBe(undefined);
    expect(rig.failure()).toBe(undefined);
    // The earlier capture keeps its error.
    expect(await state(before)).toBe(failure);
    expect(rig.el.paused).toBe(true);
    expect(rig.el.plays).toBe(plays);
  }

  test.each([
    ['off real time', false],
    ['live', true],
  ])('a frame held %s', async (_, realTime) => {
    const rig = await Rig.loaded();
    await rig.draw(1000, 0, realTime);
    await run(208);
    await lateSource(rig);
    await expectOneSeek(rig, 25);
    // The frame shows, so the same value drawn again starts no seek.
    const shown = rig.verdict();
    await rig.draw(1000, 16, realTime);
    expect(rig.verdict()).toBe(shown);
    await run(208);
    expect(rig.el.seeks.length).toBe(1);
    rig.media.dispose();
  });

  test('after a stop: the clip stays paused', async () => {
    const rig = await Rig.playing();
    await rig.records(1, 20);
    await rig.records(0, 1);
    await run(208);
    const frame = Math.floor((rig.value * FPS) / 1000);
    await lateSource(rig);
    await expectOneSeek(rig, frame);
    rig.media.dispose();
  });

  test('after a jump that failed', async () => {
    const rig = await Rig.playing();
    await rig.jump(150);
    await run(208);
    expect(rig.failure()?.message).toMatch(LATE);
    await lateSource(rig);
    await expectOneSeek(rig, 200);
    rig.media.dispose();
  });

  test.each([
    ['with nothing between', 0],
    ['64 ms apart', 64],
  ])('two source changes %s: lost twice', async (_, gap) => {
    const rig = await Rig.loaded();
    await rig.draw(1000, 0, false);
    await run(208);
    rig.el.seeks.length = 0;
    rig.el.empty();
    await run(gap);
    rig.el.empty();
    expect(rig.failure()?.message).toMatch(/was lost twice/);
    // With no data the failure stands.
    await run(208);
    expect(rig.failure()?.message).toMatch(/was lost twice/);
    expect(rig.el.seeks).toEqual([]);
    await expectOneSeek(rig, 25);
    rig.media.dispose();
  });

  test('two source changes with a failed wait between: each has its own wait', async () => {
    const rig = await Rig.loaded();
    await rig.draw(1000, 0, false);
    await run(208);
    await lateSource(rig);
    const first = rig.verdict();
    const failure = rig.failure();
    expect(await state(first)).toBe(failure);
    rig.el.empty();
    const second = rig.verdict();
    expect(second).not.toBe(first);
    expect(await state(second)).toBe('pending');
    // No draw since: the first wait's failure stands until the second's.
    expect(rig.failure()).toBe(failure);
    await run(96);
    expect(await state(second)).toBe('pending');
    await run(16);
    expect(rig.failure()?.message).toMatch(NO_DATA);
    expect(rig.failure()).not.toBe(failure);
    expect(await state(second)).toBe(rig.failure());
    expect(rig.el.seeks).toEqual([]);
    await expectOneSeek(rig, 25);
    expect(await state(first)).toBe(failure);
    rig.media.dispose();
  });

  test('a draw after the failed wait outlives the second source change', async () => {
    const rig = await Rig.loaded();
    await rig.draw(1000, 0, false);
    await run(208);
    await lateSource(rig);
    await rig.draw(2000, 16, false);
    const own = rig.verdict();
    rig.el.empty();
    expect(rig.verdict()).toBe(own);
    expect(await state(own)).toBe('pending');
    expect(rig.failure()).toBe(undefined);
    await run(64);
    rig.el.load({ duration: 40 });
    await run(300);
    expect(rig.el.seeks).toEqual([centre(50)]);
    expect(rig.verdict()).toBe(own);
    expect(await state(own)).toBe(undefined);
    expect(rig.failure()).toBe(undefined);
    rig.media.dispose();
  });

  test('a third source change during the second wait is lost twice', async () => {
    const rig = await Rig.loaded();
    await rig.draw(1000, 0, false);
    await run(208);
    await lateSource(rig);
    rig.el.empty();
    const second = rig.verdict();
    await run(48);
    rig.el.empty();
    expect(rig.failure()?.message).toMatch(/was lost twice/);
    expect(await state(second)).toBe(rig.failure());
    rig.media.dispose();
  });

  test("a page seek's own seek that times out, then a source change: the draw behind it is shown", async () => {
    const rig = await Rig.loaded();
    await rig.draw(1000, 0, false);
    await run(208);
    rig.el.seeks.length = 0;
    rig.el.pageSeek(3);
    await vi.advanceTimersByTimeAsync(0);
    const again = rig.verdict();
    rig.el.seekMs = 150;
    while (rig.el.seeks.length === 0) await run(16);
    await rig.draw(2000, 16, false);
    const own = rig.verdict();
    expect(own).not.toBe(again);
    while ((await state(again)) === 'pending') await run(16);
    expect(rig.failure()?.message).toMatch(LATE);
    expect(await state(own)).toBe('pending');
    rig.el.empty();
    expect(rig.verdict()).toBe(own);
    expect(await state(own)).toBe('pending');
    await run(64);
    rig.el.seekMs = 30;
    rig.el.load({ duration: 40 });
    await run(300);
    expect(rig.el.seeks).toEqual([centre(25), centre(50)]);
    expect(await state(own)).toBe(undefined);
    expect(rig.failure()).toBe(undefined);
    rig.media.dispose();
  });

  test('a source that fails, then a good one', async () => {
    const rig = await Rig.loaded();
    await rig.draw(1000, 0, false);
    await run(208);
    rig.el.seeks.length = 0;
    rig.el.empty();
    rig.el.fail('not supported');
    expect(rig.failure()?.message).toMatch(/the element failed/);
    await run(112);
    rig.el.error = null;
    rig.el.empty();
    await run(112);
    await expectOneSeek(rig, 25);
    rig.media.dispose();
  });

  test('while an export waits: its draw fails, and the next draw shares the seek', async () => {
    const rig = await Rig.loaded();
    rig.el.seeks.length = 0;
    rig.el.empty();
    await rig.draw(2000, 0, false);
    const first = rig.verdict();
    await run(112);
    expect(String(await state(first))).toMatch(NO_DATA);
    rig.el.load({ duration: 40 });
    const own = rig.verdict();
    await run(32);
    await rig.draw(2000, 40, false);
    expect(rig.verdict()).toBe(own);
    expect(await state(own)).toBe('pending');
    await run(300);
    expect(await state(own)).toBe(undefined);
    expect(rig.el.seeks).toEqual([centre(50)]);
    expect(String(await state(first))).toMatch(NO_DATA);
    rig.media.dispose();
  });

  test('a draw before the seek is sent aims it anew', async () => {
    const rig = await Rig.loaded();
    await lateSource(rig);
    rig.el.load({ duration: 40 });
    const own = rig.verdict();
    await run(32);
    await rig.draw(3000, 0, false);
    expect(rig.verdict()).toBe(own);
    await run(300);
    expect(rig.el.seeks).toEqual([centre(75)]);
    expect(await state(own)).toBe(undefined);
    expect(rig.failure()).toBe(undefined);
    rig.media.dispose();
  });

  test('one that fails is not repeated', async () => {
    const rig = await Rig.loaded();
    await lateSource(rig);
    rig.el.seekMs = 150;
    rig.el.load({ duration: 40 });
    const own = rig.verdict();
    await run(500);
    const failure = rig.failure();
    expect(failure?.message).toMatch(LATE);
    expect(await state(own)).toBe(failure);
    rig.el.dispatchEvent(new Event('loadeddata'));
    await run(500);
    expect(rig.el.seeks.length).toBe(1);
    expect(rig.verdict()).toBe(own);
    expect(rig.failure()).toBe(failure);
    rig.media.dispose();
  });

  test('on a hidden page it fails, until the next draw', async () => {
    const rig = await Rig.loaded();
    await lateSource(rig);
    const page = Object.assign(new EventTarget(), {
      visibilityState: 'hidden',
    });
    vi.stubGlobal('document', page);
    rig.el.load({ duration: 40 });
    await settle();
    const own = rig.verdict();
    expect(rig.failure()?.message).toMatch(/the page is hidden/);
    expect(await state(own)).toBe(rig.failure());
    expect(rig.el.seeks).toEqual([]);
    page.visibilityState = 'visible';
    await rig.draw(0, 0, false);
    await run(300);
    expect(rig.el.seeks).toEqual([centre(0)]);
    expect(await state(rig.verdict())).toBe(undefined);
    expect(rig.failure()).toBe(undefined);
    rig.media.dispose();
  });

  test('none after dispose()', async () => {
    const rig = await Rig.loaded();
    await lateSource(rig);
    rig.media.dispose();
    rig.el.load({ duration: 40 });
    await run(300);
    expect(rig.el.seeks).toEqual([]);
  });

  test('a second loadeddata of the same load leaves a playing clip alone', async () => {
    const rig = await Rig.playing();
    const play = rig.verdict();
    rig.el.dispatchEvent(new Event('loadeddata'));
    expect(rig.el.paused).toBe(false);
    await rig.records(1, 20);
    expect(rig.el.seeks).toEqual([]);
    expect(rig.el.pauses).toBe(0);
    expect(rig.verdict()).toBe(play);
    rig.media.dispose();
  });
});

describe('an element error ends when the source changes: a draw waits for the new one', () => {
  const NO_DATA = /no data \(loadeddata\) within 100 ms/;
  const LOST = /was lost twice/;

  /** Frame 25 shown, then the element fails. */
  async function failed(realTime = false): Promise<Rig> {
    const rig = await Rig.loaded();
    await rig.draw(1000, 0, realTime);
    await run(208);
    rig.el.seeks.length = 0;
    rig.el.fail('decode');
    expect(rig.failure()?.message).toMatch(/the element failed: decode/);
    return rig;
  }

  /** The source is replaced: a load resets the element's error first. */
  function change(rig: Rig): void {
    rig.el.error = null;
    rig.el.empty();
  }

  /** The new source's data comes: one seek, to `frame`, ends `own`. */
  async function expectShown(
    rig: Rig,
    own: Promise<unknown>,
    frame: number
  ): Promise<void> {
    rig.el.load({ duration: 40 });
    expect(rig.verdict()).toBe(own);
    expect(await state(own)).toBe('pending');
    await run(300);
    expect(rig.el.seeks).toEqual([centre(frame)]);
    expect(rig.verdict()).toBe(own);
    expect(await state(own)).toBe(undefined);
    expect(rig.failure()).toBe(undefined);
  }

  test.each([
    ['off real time', false],
    ['live', true],
  ])(
    'a draw %s before the metadata: pending, then one seek of its frame',
    async (_, realTime) => {
      const rig = await failed(realTime);
      const before = rig.verdict();
      const failure = rig.failure();
      change(rig);
      await run(16);
      await rig.draw(2000, 16, realTime);
      const own = rig.verdict();
      expect(own).not.toBe(before);
      expect(await state(own)).toBe('pending');
      expect(rig.failure()).toBe(undefined);
      await expectShown(rig, own, 50);
      // The earlier capture keeps its error.
      expect(await state(before)).toBe(failure);
      rig.media.dispose();
    }
  );

  test('of several draws before the metadata the last one is sought', async () => {
    const rig = await failed();
    change(rig);
    await rig.draw(2000, 16, false);
    const own = rig.verdict();
    await run(16);
    await rig.draw(3000, 32, false);
    expect(rig.verdict()).toBe(own);
    await expectShown(rig, own, 75);
    rig.media.dispose();
  });

  test('no data in time fails the draw with that; late data seeks its frame', async () => {
    const rig = await failed();
    change(rig);
    await rig.draw(2000, 16, false);
    const own = rig.verdict();
    await run(96);
    expect(await state(own)).toBe('pending');
    await run(16);
    const late = rig.failure();
    expect(late?.message).toMatch(NO_DATA);
    expect(await state(own)).toBe(late);
    rig.el.load({ duration: 40 });
    await run(300);
    expect(rig.el.seeks).toEqual([centre(50)]);
    expect(rig.verdict()).not.toBe(own);
    expect(await state(rig.verdict())).toBe(undefined);
    expect(rig.failure()).toBe(undefined);
    expect(await state(own)).toBe(late);
    rig.media.dispose();
  });

  test('emptied with no source after it: each draw waits, then "no data"', async () => {
    const rig = await failed();
    change(rig);
    for (const [value, time] of [
      [2000, 16],
      [3000, 200],
    ] as const) {
      await rig.draw(value, time, false);
      const own = rig.verdict();
      await run(96);
      expect(await state(own)).toBe('pending');
      expect(rig.failure()).toBe(undefined);
      await run(16);
      expect(String(await state(own))).toMatch(NO_DATA);
      expect(rig.failure()).toBe(await own);
    }
    expect(rig.el.seeks).toEqual([]);
    rig.media.dispose();
  });

  const bad: [string, RegExp, (rig: Rig) => void][] = [
    ['fails', /not supported/, (rig) => rig.el.fail('not supported')],
    [
      'is a stream',
      /Infinity|stream|finite/,
      (rig) => rig.el.load({ duration: Infinity, data: false }),
    ],
  ];

  test.each(bad)(
    'a second source that %s, then a good one: not lost twice',
    async (_, message, spoil) => {
      const rig = await failed();
      change(rig);
      await rig.draw(2000, 16, false);
      const second = rig.verdict();
      spoil(rig);
      const failure = rig.failure();
      expect(failure?.message).toMatch(message);
      expect(await state(second)).toBe(failure);
      change(rig);
      // Before a draw: the last value waits, and the failure is the source's.
      const own = rig.verdict();
      expect(own).not.toBe(second);
      expect(await state(own)).toBe('pending');
      expect(rig.failure()).toBe(failure);
      await rig.draw(3000, 32, false);
      expect(rig.verdict()).toBe(own);
      expect(rig.failure()).toBe(undefined);
      await expectShown(rig, own, 75);
      expect(await state(second)).toBe(failure);
      rig.media.dispose();
    }
  );

  test('a second source that fails, then a good one, with no draw: the last value is sought', async () => {
    const rig = await failed();
    change(rig);
    rig.el.fail('not supported');
    change(rig);
    expect(rig.failure()?.message).toMatch(/not supported/);
    await expectShown(rig, rig.verdict(), 25);
    rig.media.dispose();
  });

  test('two source changes with nothing between are still a frame lost twice', async () => {
    const rig = await failed();
    change(rig);
    await rig.draw(2000, 16, false);
    const own = rig.verdict();
    change(rig);
    expect(rig.failure()?.message).toMatch(LOST);
    expect(await state(own)).toBe(rig.failure());
    rig.media.dispose();
  });

  test('with no source change it stands: a draw gets it at once, and no seek', async () => {
    const rig = await failed();
    const failure = rig.failure();
    for (const realTime of [false, true]) {
      await rig.draw(2000, 16, realTime);
      expect(await state(rig.verdict())).toBe(failure);
      expect(rig.failure()).toBe(failure);
    }
    await run(300);
    expect(rig.el.seeks).toEqual([]);
    rig.media.dispose();
  });
});

describe('each wait for data gets the full timeoutMs', () => {
  const NO_DATA = /no data \(loadeddata\) within 100 ms/;

  /** The standing verdict is pending 96 ms from now, and has failed at 112. */
  async function expectFullWait(rig: Rig): Promise<void> {
    const own = rig.verdict();
    await run(96);
    expect(await state(own)).toBe('pending');
    expect(rig.failure()).toBe(undefined);
    await run(16);
    expect(String(await state(own))).toMatch(NO_DATA);
    expect(rig.failure()).toBe(await own);
    rig.media.dispose();
  }

  test('a draw after two source changes 80 ms apart', async () => {
    const rig = await Rig.loaded();
    rig.el.empty();
    await run(80);
    rig.el.empty();
    await rig.draw(1000, 0, false);
    await expectFullWait(rig);
  });

  test('a source change while a draw waits for the first data', async () => {
    const rig = new Rig();
    await rig.draw(1000, 0, false);
    await run(80);
    rig.el.empty();
    await expectFullWait(rig);
  });

  test("a draw after a page's seek that lost a new source's frame again", async () => {
    const rig = await Rig.loaded();
    rig.el.empty();
    await run(16);
    rig.el.load({ duration: 40, data: false });
    await run(64);
    rig.el.pageSeek(3);
    await vi.advanceTimersByTimeAsync(0);
    expect(rig.failure()?.message).toMatch(/was lost twice/);
    await rig.draw(1000, 0, false);
    await expectFullWait(rig);
  });

  test("one more draw doesn't extend the wait", async () => {
    const rig = new Rig();
    await rig.draw(1000, 0, false);
    const first = rig.verdict();
    await run(64);
    await rig.draw(2000, 64, false);
    expect(rig.verdict()).toBe(first);
    await run(32);
    expect(await state(first)).toBe('pending');
    await run(16);
    expect(String(await state(first))).toMatch(NO_DATA);
    rig.media.dispose();
  });
});

describe("a page seek while the element's error stands: no seek, and the error stays", () => {
  const FAILED = /the element failed: decode error/;

  /** A clip that failed: `live` while it played, else after a seek. */
  async function failed(live: boolean): Promise<Rig> {
    const rig = live ? await Rig.playing() : await Rig.loaded();
    if (!live) {
      await rig.draw(1000, 0, false);
      await run(208);
    }
    rig.el.fail('decode error');
    expect(rig.failure()?.message).toMatch(FAILED);
    rig.el.seeks.length = 0;
    rig.el.plays = 0;
    return rig;
  }

  describe.each([
    ['live', true],
    ['off real time', false],
  ])('%s', (_, live) => {
    test.each([
      ['its seeked comes', 30],
      ['its seeked never comes', 1e6],
    ])('%s', async (_name, seekMs) => {
      const rig = await failed(live);
      const failure = rig.failure();
      const verdict = rig.verdict();
      rig.el.seekMs = seekMs;
      // Two of them: a frame that isn't shown can't be lost twice either.
      for (let i = 0; i < 2; i++) {
        rig.el.pageSeek(3 + i);
        await run(208);
        expect(rig.verdict()).toBe(verdict);
        expect(await state(verdict)).toBe(failure);
        expect(rig.failure()).toBe(failure);
      }
      await rig.draw(2000, 1000, live);
      expect(await state(rig.verdict())).toBe(failure);
      rig.el.pageSeek(5);
      await run(208);
      expect(await state(rig.verdict())).toBe(failure);
      expect(rig.el.seeks).toEqual([]);
      expect(rig.el.plays).toBe(0);

      // A new source: one wait and one seek, not a frame lost twice.
      rig.el.seekMs = 30;
      rig.el.setSource();
      await run(16);
      const own = rig.verdict();
      expect(await state(own)).toBe('pending');
      rig.el.load({ duration: 40 });
      await run(300);
      expect(rig.el.seeks).toEqual([centre(50)]);
      expect(rig.verdict()).toBe(own);
      expect(await state(own)).toBe(undefined);
      expect(rig.failure()).toBe(undefined);
      rig.media.dispose();
    });
  });

  test('a stream keeps its refusal', async () => {
    const rig = new Rig();
    rig.el.load({ duration: Infinity });
    const failure = rig.failure();
    expect(failure?.message).toMatch(/stream/);
    const verdict = rig.verdict();
    rig.el.pageSeek(3);
    await run(208);
    expect(rig.verdict()).toBe(verdict);
    expect(await state(verdict)).toBe(failure);
    expect(rig.failure()).toBe(failure);
    expect(rig.el.seeks).toEqual([]);
    rig.media.dispose();
  });
});
